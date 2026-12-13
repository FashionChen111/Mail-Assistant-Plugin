import { ERROR_CODES, ExchangeError, isAbortError } from './errors.js'
import { createEwsClient, mapEwsError } from './ews/connection.js'
import {
  MAIL_SOURCES,
  getPassword,
  validateLocalEmail,
  validateMailSource,
  validateServerUrl,
} from './state.js'

export const NON_RETRYABLE_NET_REASONS = Object.freeze(new Set([
  'invalid_source',
  'unsupported_platform',
  'outlook_adapter_unavailable',
  'source_changed',
  'missing_local_email',
  'invalid_local_email',
]))

export function isLocalOutlookSupported(platform = process.platform) {
  return platform === 'darwin'
}

export function assertLocalOutlookSupported(platform = process.platform) {
  if (isLocalOutlookSupported(platform)) return true
  throw new ExchangeError(
    ERROR_CODES.NET_001,
    `本地 Outlook 模式仅支持 macOS（当前运行环境：${String(platform || 'unknown')}），请切换到联网 Exchange (EWS) 模式`,
    {
      source: MAIL_SOURCES.OUTLOOK_LOCAL,
      reason: 'unsupported_platform',
      platform: String(platform || 'unknown'),
    },
  )
}

export function cloneAccessSnapshot(access) {
  const src = access && typeof access === 'object' ? access : {}
  return {
    mode: src.mode === 'whitelist' ? 'whitelist' : 'blacklist',
    folders: Array.isArray(src.folders) ? [...src.folders] : [],
    emergencyLock: Boolean(src.emergencyLock),
  }
}

export function mapMailError(err, { source = MAIL_SOURCES.EWS, context = {} } = {}) {
  if (isAbortError(err)) {
    return err
  }
  if (err instanceof ExchangeError) {
    return err
  }
  if (source !== MAIL_SOURCES.OUTLOOK_LOCAL) {
    return mapEwsError(err, context)
  }

  const code = String(err?.code ?? err?.cause?.code ?? '')
  const rawMessage = typeof err?.message === 'string' ? err.message : ''

  if (
    /-1743|errAEEventNotPermitted|not authorized to send apple events|automation/i.test(rawMessage)
  ) {
    return new ExchangeError(
      ERROR_CODES.PERM_001,
      'macOS 未授予控制 Microsoft Outlook 的自动化权限，请前往「系统设置 → 隐私与安全性 → 自动化」开启授权后重试',
      { ...context, source: MAIL_SOURCES.OUTLOOK_LOCAL, reason: 'outlook_automation_denied' },
      { cause: err },
    )
  }

  if (
    /ETIMEDOUT|ECONNABORTED/i.test(code) ||
    /timeout|timed out/i.test(rawMessage)
  ) {
    return new ExchangeError(
      ERROR_CODES.NET_001,
      '读取本地 Microsoft Outlook 超时，请确认 Outlook 正在运行且未阻塞后重试',
      { ...context, source: MAIL_SOURCES.OUTLOOK_LOCAL, category: 'timeout' },
      { cause: err },
    )
  }

  return new ExchangeError(
    ERROR_CODES.NET_001,
    '读取本地 Microsoft Outlook 失败，请确认 macOS 版 Outlook 已打开、已授予自动化权限且目标 Exchange 账号已完成同步',
    { ...context, source: MAIL_SOURCES.OUTLOOK_LOCAL },
    { cause: err },
  )
}

async function loadDefaultOutlookClientFactory() {
  let mod
  try {
    mod = await import('./outlook/client.js')
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND' || /Cannot find module/i.test(String(err?.message ?? ''))) {
      throw new ExchangeError(
        ERROR_CODES.NET_001,
        '本地 Outlook 适配器模块尚未安装或不可用，请确认插件完整性后重试',
        { source: MAIL_SOURCES.OUTLOOK_LOCAL, reason: 'outlook_adapter_unavailable' },
        { cause: err },
      )
    }
    throw mapMailError(err, { source: MAIL_SOURCES.OUTLOOK_LOCAL })
  }

  if (typeof mod?.createOutlookClient !== 'function') {
    throw new ExchangeError(
      ERROR_CODES.NET_001,
      '本地 Outlook 适配器模块缺少 createOutlookClient 导出，请检查插件安装完整性',
      { source: MAIL_SOURCES.OUTLOOK_LOCAL, reason: 'outlook_adapter_unavailable' },
    )
  }
  return mod.createOutlookClient
}

/**
 * Validate source-specific connection prerequisites without touching credentials in local Outlook mode.
 */
export async function resolveMailClientConfig({
  ctx,
  env = process.env,
  account,
  submittedPassword,
  getPasswordFn = getPassword,
  platform = process.platform,
  requireEwsHttpsValidation = false,
  missingPasswordMessage = '未配置 Exchange 密码，请在 Mail Assistant 设置页设置密码或配置 DSH_EXCHANGE_PASSWORD',
} = {}) {
  const acct = account && typeof account === 'object' ? account : {}
  const source = validateMailSource(acct.source, { allowUndefined: true })

  if (source === MAIL_SOURCES.OUTLOOK_LOCAL) {
    assertLocalOutlookSupported(platform)
    const email = validateLocalEmail(acct.localEmail, { required: true })
    return {
      source,
      email,
    }
  }

  const rawUrl = typeof acct.serverUrl === 'string' ? acct.serverUrl.trim() : ''
  let serverUrl
  if (requireEwsHttpsValidation) {
    serverUrl = validateServerUrl(rawUrl)
  } else {
    if (!rawUrl) {
      throw new ExchangeError(
        ERROR_CODES.AUTH_001,
        '尚未配置 Exchange 账号信息，请先在 Mail Assistant 设置页填写 EWS 地址与账号',
      )
    }
    serverUrl = validateServerUrl(rawUrl)
  }

  const inlinePassword = typeof submittedPassword === 'string' && submittedPassword.length > 0
    ? submittedPassword
    : undefined
  const password = inlinePassword ?? (await getPasswordFn(ctx, env))
  if (typeof password !== 'string' || password.length === 0) {
    throw new ExchangeError(ERROR_CODES.AUTH_001, missingPasswordMessage)
  }

  return {
    source,
    serverUrl,
    email: typeof acct.email === 'string' ? acct.email.trim() : '',
    domain: typeof acct.domain === 'string' ? acct.domain.trim() : '',
    username: typeof acct.username === 'string' ? acct.username.trim() : '',
    password,
  }
}

/**
 * Instantiate the mail client for the configured source (EWS or local macOS Outlook).
 */
export async function createMailClient({
  ctx,
  env = process.env,
  state,
  account,
  access,
  submittedPassword,
  timeoutMs = 30000,
  ewsClientFactory = createEwsClient,
  outlookClientFactory,
  getPasswordFn = getPassword,
  platform = process.platform,
  requireEwsHttpsValidation = false,
  missingPasswordMessage,
} = {}) {
  const effectiveAccount = account ?? state?.account ?? {}
  const effectiveAccess = access ?? state?.access ?? {}

  const resolved = await resolveMailClientConfig({
    ctx,
    env,
    account: effectiveAccount,
    submittedPassword,
    getPasswordFn,
    platform,
    requireEwsHttpsValidation,
    missingPasswordMessage,
  })

  if (resolved.source === MAIL_SOURCES.OUTLOOK_LOCAL) {
    const factory = typeof outlookClientFactory === 'function'
      ? outlookClientFactory
      : await loadDefaultOutlookClientFactory()
    try {
      const client = factory({
        email: resolved.email,
        timeoutMs,
        access: cloneAccessSnapshot(effectiveAccess),
      })
      if (!client || typeof client !== 'object') {
        throw new ExchangeError(
          ERROR_CODES.NET_001,
          '本地 Outlook 客户端初始化失败，返回对象无效',
          { source: MAIL_SOURCES.OUTLOOK_LOCAL },
        )
      }
      return {
        source: MAIL_SOURCES.OUTLOOK_LOCAL,
        email: resolved.email,
        client,
      }
    } catch (err) {
      throw mapMailError(err, { source: MAIL_SOURCES.OUTLOOK_LOCAL })
    }
  }

  const client = ewsClientFactory({
    serverUrl: resolved.serverUrl,
    email: resolved.email,
    domain: resolved.domain,
    username: resolved.username,
    password: resolved.password,
    timeoutMs,
  })
  return {
    source: MAIL_SOURCES.EWS,
    email: resolved.email,
    client,
  }
}
