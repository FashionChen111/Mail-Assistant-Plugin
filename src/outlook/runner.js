import { spawn } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isAbortError, throwIfAborted } from '../errors.js'
import { mapOutlookError } from './errors.js'

export const RESULT_START_MARKER = '__DSH_OUTLOOK_RES_START__'
export const RESULT_END_MARKER = '__DSH_OUTLOOK_RES_END__'

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_STDOUT_BYTES = 16 * 1024 * 1024 // 16 MiB
const DEFAULT_MAX_STDERR_BYTES = 64 * 1024 // 64 KiB
const DEFAULT_MAX_OUTPUT_FILE_BYTES = 105 * 1024 * 1024 // 105 MiB safety ceiling
const KILL_GRACE_MS = 200

const SAFE_ENV_KEYS = Object.freeze([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  '__CF_USER_TEXT_ENCODING',
])

function buildChildEnv(baseEnv, reqFilePath) {
  const out = {}
  for (const key of SAFE_ENV_KEYS) {
    if (typeof baseEnv?.[key] === 'string' && baseEnv[key].length > 0) {
      out[key] = baseEnv[key]
    }
  }
  if (!out.PATH) {
    out.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
  }
  out.DSH_OUTLOOK_REQ_FILE = reqFilePath
  return out
}

function skipAsciiWhitespace(text, startIdx) {
  let i = startIdx
  while (i < text.length) {
    const ch = text[i]
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
      break
    }
    i += 1
  }
  return i
}

function scanJsonObjectEnd(text, startIdx) {
  if (text[startIdx] !== '{') return -1
  const firstTokenIdx = skipAsciiWhitespace(text, startIdx + 1)
  if (firstTokenIdx >= text.length) return -1
  const firstToken = text[firstTokenIdx]
  if (firstToken !== '"' && firstToken !== '}') return -1

  let depth = 0
  let inString = false
  let escaped = false
  for (let i = startIdx; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (ch.charCodeAt(0) < 0x20) {
        return -1
      }
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return i + 1
      }
    }
  }
  return -1
}

function isValidBridgeEnvelope(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.ok === 'boolean'
  )
}

export function parseFramedResponse(stdoutText) {
  if (typeof stdoutText !== 'string' || !stdoutText) return null

  let matched = null
  let searchFrom = 0

  while (searchFrom < stdoutText.length) {
    const startIdx = stdoutText.indexOf(RESULT_START_MARKER, searchFrom)
    if (startIdx === -1) break

    const jsonStart = skipAsciiWhitespace(stdoutText, startIdx + RESULT_START_MARKER.length)
    const jsonEnd = scanJsonObjectEnd(stdoutText, jsonStart)
    if (jsonEnd !== -1) {
      const endMarkerIdx = skipAsciiWhitespace(stdoutText, jsonEnd)
      if (stdoutText.startsWith(RESULT_END_MARKER, endMarkerIdx)) {
        try {
          const parsed = JSON.parse(stdoutText.slice(jsonStart, jsonEnd))
          if (isValidBridgeEnvelope(parsed)) {
            matched = parsed
            searchFrom = endMarkerIdx + RESULT_END_MARKER.length
            continue
          }
        } catch {
          // Not a valid outer JSON envelope; continue scanning subsequent start markers.
        }
      }
    }

    searchFrom = startIdx + 1
  }

  return matched
}

function terminateChild(child) {
  if (!child || child.killed || child.exitCode !== null) return
  try {
    child.kill('SIGTERM')
  } catch {
    return
  }
  const killTimer = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill('SIGKILL')
      } catch {}
    }
  }, KILL_GRACE_MS)
  killTimer.unref?.()
}

export function createOsascriptRunner({
  bridgeScript = '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  platform = process.platform,
  osascriptPath = '/usr/bin/osascript',
  spawnFn = spawn,
  env = process.env,
  maxStdoutBytes = DEFAULT_MAX_STDOUT_BYTES,
  maxStderrBytes = DEFAULT_MAX_STDERR_BYTES,
  maxOutputFileBytes = DEFAULT_MAX_OUTPUT_FILE_BYTES,
} = {}) {
  const resolvedTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.trunc(Number(timeoutMs))
    : DEFAULT_TIMEOUT_MS
  const stdoutCap = Number.isFinite(Number(maxStdoutBytes)) && Number(maxStdoutBytes) > 0
    ? Math.trunc(Number(maxStdoutBytes))
    : DEFAULT_MAX_STDOUT_BYTES
  const stderrCap = Number.isFinite(Number(maxStderrBytes)) && Number(maxStderrBytes) > 0
    ? Math.trunc(Number(maxStderrBytes))
    : DEFAULT_MAX_STDERR_BYTES
  const defaultOutputCap = Number.isFinite(Number(maxOutputFileBytes)) && Number(maxOutputFileBytes) > 0
    ? Math.trunc(Number(maxOutputFileBytes))
    : DEFAULT_MAX_OUTPUT_FILE_BYTES

  return {
    async invoke(payload, opts = {}) {
      const signal = opts.signal
      throwIfAborted(signal)

      if (platform !== 'darwin') {
        throw mapOutlookError({ code: 'PLATFORM_UNSUPPORTED' }, { op: payload?.op })
      }

      const effectiveTimeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
        ? Math.trunc(Number(opts.timeoutMs))
        : resolvedTimeoutMs
      const effectiveOutputCap = Number.isFinite(Number(opts.maxOutputFileBytes)) && Number(opts.maxOutputFileBytes) > 0
        ? Math.trunc(Number(opts.maxOutputFileBytes))
        : defaultOutputCap

      const tempDir = await mkdtemp(join(tmpdir(), 'dsh-outlook-'))
      try {
        await chmod(tempDir, 0o700)
        throwIfAborted(signal)

        const reqFilePath = join(tempDir, 'request.json')
        const outputPath = opts.expectOutputFile ? join(tempDir, 'payload.bin') : undefined
        if (outputPath && opts.precreateOutputFile) {
          await writeFile(outputPath, '', { mode: 0o600 })
          await chmod(outputPath, 0o600)
        }

        const wirePayload = outputPath
          ? { ...payload, outputPath }
          : { ...payload }

        await writeFile(reqFilePath, JSON.stringify(wirePayload), { encoding: 'utf8', mode: 0o600 })
        await chmod(reqFilePath, 0o600)
        throwIfAborted(signal)

        const execResult = await new Promise((resolve, reject) => {
          let settled = false
          let timedOut = false
          let aborted = false
          let stdoutOverflow = false

          const stdoutChunks = []
          let stdoutBytes = 0
          const stderrChunks = []
          let stderrBytes = 0

          let child
          try {
            child = spawnFn(osascriptPath, ['-l', 'JavaScript', '-'], {
              shell: false,
              stdio: ['pipe', 'pipe', 'pipe'],
              env: buildChildEnv(env, reqFilePath),
            })
          } catch (spawnErr) {
            reject(mapOutlookError(spawnErr, { op: payload?.op }))
            return
          }

          let timeoutTimer = null

          const cleanupListeners = () => {
            if (timeoutTimer) {
              clearTimeout(timeoutTimer)
              timeoutTimer = null
            }
            if (signal) {
              signal.removeEventListener('abort', onAbort)
            }
          }

          const finishReject = (err) => {
            if (settled) return
            settled = true
            cleanupListeners()
            reject(err)
          }

          const finishResolve = (val) => {
            if (settled) return
            settled = true
            cleanupListeners()
            resolve(val)
          }

          const onAbort = () => {
            aborted = true
            terminateChild(child)
            const reason = signal?.reason !== undefined
              ? signal.reason
              : new DOMException('The operation was aborted', 'AbortError')
            finishReject(reason)
          }

          if (signal) {
            if (signal.aborted) {
              onAbort()
              return
            }
            signal.addEventListener('abort', onAbort, { once: true })
          }

          timeoutTimer = setTimeout(() => {
            timedOut = true
            terminateChild(child)
            finishReject(mapOutlookError({ code: 'TIMEOUT' }, { op: payload?.op }))
          }, effectiveTimeoutMs)
          timeoutTimer.unref?.()

          child.stdout?.on('data', (chunk) => {
            if (settled) return
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            stdoutBytes += buf.byteLength
            if (stdoutBytes > stdoutCap) {
              stdoutOverflow = true
              terminateChild(child)
              finishReject(mapOutlookError({ code: 'OUTPUT_TOO_LARGE' }, { op: payload?.op }))
              return
            }
            stdoutChunks.push(buf)
          })

          child.stderr?.on('data', (chunk) => {
            if (settled) return
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            if (stderrBytes < stderrCap) {
              const remaining = stderrCap - stderrBytes
              const slice = buf.byteLength > remaining ? buf.subarray(0, remaining) : buf
              stderrChunks.push(slice)
              stderrBytes += slice.byteLength
            }
          })

          child.on('error', (err) => {
            if (aborted) return
            finishReject(mapOutlookError(err, { op: payload?.op }))
          })

          child.on('close', (exitCode, exitSignal) => {
            if (settled || aborted || timedOut || stdoutOverflow) return
            const stdoutText = Buffer.concat(stdoutChunks, stdoutBytes).toString('utf8')
            const stderrText = Buffer.concat(stderrChunks, stderrBytes).toString('utf8')
            finishResolve({
              exitCode,
              exitSignal: exitSignal ?? null,
              stdoutText,
              stderrText,
            })
          })

          if (child.stdin) {
            child.stdin.on('error', () => {})
            child.stdin.end(String(bridgeScript ?? ''), 'utf8')
          }
        })

        throwIfAborted(signal)

        const processMeta = {
          op: payload?.op,
          ...(typeof execResult.exitCode === 'number' ? { exitCode: execResult.exitCode } : {}),
          ...(execResult.exitSignal ? { signal: execResult.exitSignal } : {}),
        }

        const parsed = parseFramedResponse(execResult.stdoutText)
        if (parsed && typeof parsed === 'object') {
          if (parsed.ok === false) {
            throw mapOutlookError(parsed.error ?? { code: 'BRIDGE_ERROR' }, {
              op: payload?.op,
              ...(typeof execResult.exitCode === 'number' && execResult.exitCode !== 0
                ? { exitCode: execResult.exitCode }
                : {}),
              ...(execResult.exitSignal ? { signal: execResult.exitSignal } : {}),
            })
          }
          if (parsed.ok === true && execResult.exitCode === 0 && !execResult.exitSignal) {
            if (!outputPath) {
              return { data: parsed.data }
            }
            await chmod(outputPath, 0o600).catch(() => {})
            let fileInfo
            try {
              fileInfo = await stat(outputPath)
            } catch {
              throw mapOutlookError(
                { code: opts.missingOutputCode || 'ATT_EXPORT_FAILED' },
                { op: payload?.op },
              )
            }
            if (fileInfo.size > effectiveOutputCap) {
              throw mapOutlookError(
                { code: opts.outputTooLargeCode || 'ATT_TOO_LARGE' },
                { op: payload?.op, size: fileInfo.size, limit_bytes: effectiveOutputCap },
              )
            }
            throwIfAborted(signal)
            const outputBuffer = await readFile(outputPath)
            if (outputBuffer.byteLength > effectiveOutputCap) {
              throw mapOutlookError(
                { code: opts.outputTooLargeCode || 'ATT_TOO_LARGE' },
                { op: payload?.op, size: outputBuffer.byteLength, limit_bytes: effectiveOutputCap },
              )
            }
            return { data: parsed.data, outputBuffer }
          }
        }

        throw mapOutlookError(
          { stderr: execResult.stderrText },
          processMeta,
        )
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
          if (signal?.aborted && signal.reason !== undefined) {
            throw signal.reason
          }
          throw err
        }
        throw mapOutlookError(err, { op: payload?.op })
      } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {})
      }
    },
  }
}
