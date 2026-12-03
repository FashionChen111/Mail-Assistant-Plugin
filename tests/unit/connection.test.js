import test from 'node:test'
import assert from 'node:assert/strict'

import { ExchangeError, ERROR_CODES } from '../../src/errors.js'
import {
  DEFAULT_RETRY_DELAYS_MS,
  formatNtlmUsername,
  mapEwsError,
  withRetry,
  createEwsTransport,
  escapeXmlText,
  plainTextToReplyHtml,
  buildReplyBodyPrefix,
  toEwsEmailAddress,
  buildSearchFilter,
  buildAqsQueryString,
} from '../../src/ews/connection.js'

test('formatNtlmUsername supports DOMAIN\\user, email login, and already-qualified names', () => {
  assert.equal(formatNtlmUsername({ domain: 'COMPANY', username: 'alice', email: 'alice@company.com' }), 'COMPANY\\alice')
  assert.equal(formatNtlmUsername({ domain: '', username: 'alice@company.com', email: 'alice@company.com' }), 'alice@company.com')
  assert.equal(formatNtlmUsername({ domain: 'OTHER', username: 'CORP\\bob', email: 'bob@company.com' }), 'CORP\\bob')
  assert.equal(formatNtlmUsername({ domain: '', username: '', email: 'carol@company.com' }), 'carol@company.com')
  assert.throws(
    () => formatNtlmUsername({ domain: '', username: '', email: '' }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001,
  )
})

test('createEwsTransport enforces HTTPS, requires password, and configures gzip:true + NTLM', () => {
  assert.throws(
    () => createEwsTransport({
      serverUrl: 'http://exchange.company.com/EWS/Exchange.asmx',
      email: 'alice@company.com',
      password: 'secret',
    }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.NET_001,
  )
  assert.throws(
    () => createEwsTransport({
      serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
      email: 'alice@company.com',
      password: '',
    }),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001,
  )

  const transport = createEwsTransport({
    serverUrl: 'https://exchange.company.com/EWS/Exchange.asmx',
    email: 'alice@company.com',
    domain: 'COMPANY',
    username: 'alice',
    password: 'secret-password',
    timeoutMs: 15000,
  })
  assert.equal(transport.loginUser, 'COMPANY\\alice')
  assert.equal(transport.xhrApi.requestOptions.gzip, true)
  assert.equal(transport.xhrApi.requestOptions.decompress, true)
  assert.equal(transport.xhrApi.requestOptions.timeout, 15000)
  assert.match(transport.xhrApi.apiName, /ntlm/i)
  assert.equal(transport.service.Url.AbsoluteUri, 'https://exchange.company.com/EWS/Exchange.asmx')
})

test('mapEwsError classifies auth, rate limit, not-found, and network failures distinctly', () => {
  assert.equal(mapEwsError({ status: 401, message: 'Unauthorized' }).code, ERROR_CODES.AUTH_001)
  assert.equal(mapEwsError({ status: 403, message: 'Forbidden' }).code, ERROR_CODES.AUTH_001)
  assert.equal(mapEwsError({ message: 'ErrorAccessDenied' }).code, ERROR_CODES.AUTH_001)

  assert.equal(mapEwsError({ status: 429, message: 'Too Many Requests' }).code, ERROR_CODES.RATE_001)
  assert.equal(mapEwsError({ status: 503, message: 'Service Unavailable' }).code, ERROR_CODES.RATE_001)
  assert.equal(mapEwsError({ message: 'ErrorServerBusy: try later' }).code, ERROR_CODES.RATE_001)

  assert.equal(mapEwsError({ message: 'ErrorItemNotFound' }).code, ERROR_CODES.EMAIL_001)
  assert.equal(mapEwsError({ message: 'The specified object was not found in the store.', ErrorCode: 249 }).code, ERROR_CODES.EMAIL_001)
  assert.equal(mapEwsError({ message: 'ErrorFolderNotFound' }).code, ERROR_CODES.EMAIL_001)
  assert.equal(mapEwsError({ message: 'ErrorInvalidIdMalformed' }).code, ERROR_CODES.EMAIL_001)

  const dnsErr = mapEwsError(Object.assign(new Error('getaddrinfo ENOTFOUND mail.corp'), { code: 'ENOTFOUND' }))
  assert.equal(dnsErr.code, ERROR_CODES.NET_001)
  assert.equal(dnsErr.details.category, 'dns')

  const tlsErr = mapEwsError(Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }))
  assert.equal(tlsErr.code, ERROR_CODES.NET_001)
  assert.equal(tlsErr.details.category, 'tls')

  const timeoutErr = mapEwsError(Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' }))
  assert.equal(timeoutErr.code, ERROR_CODES.NET_001)
  assert.equal(timeoutErr.details.category, 'timeout')

  const ntlmNoResp = mapEwsError(new TypeError("Cannot read properties of undefined (reading 'headers')"))
  assert.equal(ntlmNoResp.code, ERROR_CODES.NET_001)
  assert.equal(ntlmNoResp.details.category, 'connection')
})

test('withRetry retries 3 times on RATE_001 with 1s/2s/4s delays, never retries AUTH_001, and propagates AbortError', async () => {
  assert.deepEqual(DEFAULT_RETRY_DELAYS_MS, [1000, 2000, 4000])

  // 1. Retries 3 times then fails with RATE_001
  const recordedDelays = []
  let rateAttempts = 0
  await assert.rejects(
    () => withRetry(
      async () => {
        rateAttempts++
        throw new ExchangeError(ERROR_CODES.RATE_001, 'busy')
      },
      {
        delaysMs: [5, 10, 20],
        onRetry: (_err, attempt, delayMs) => recordedDelays.push({ attempt, delayMs }),
      },
    ),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.RATE_001,
  )
  assert.equal(rateAttempts, 4) // 1 initial + 3 retries
  assert.deepEqual(recordedDelays, [
    { attempt: 1, delayMs: 5 },
    { attempt: 2, delayMs: 10 },
    { attempt: 3, delayMs: 20 },
  ])

  // 2. Succeeds on 3rd attempt
  let transientAttempts = 0
  const ok = await withRetry(
    async () => {
      transientAttempts++
      if (transientAttempts < 3) throw { status: 503, message: 'ErrorServerBusy' }
      return 'recovered'
    },
    { delaysMs: [1, 2, 4] },
  )
  assert.equal(ok, 'recovered')
  assert.equal(transientAttempts, 3)

  // 3. NEVER retries AUTH_001
  let authAttempts = 0
  await assert.rejects(
    () => withRetry(
      async () => {
        authAttempts++
        throw { status: 401, message: 'Unauthorized' }
      },
      { delaysMs: [1, 2, 4] },
    ),
    (err) => err instanceof ExchangeError && err.code === ERROR_CODES.AUTH_001,
  )
  assert.equal(authAttempts, 1)

  // 4. Aborting during backoff sleep propagates raw AbortError immediately (Review Focus #5)
  const ac = new AbortController()
  const customAbort = new DOMException('user cancelled', 'AbortError')
  let abortAttempts = 0
  const promise = withRetry(
    async () => {
      abortAttempts++
      throw new ExchangeError(ERROR_CODES.RATE_001, 'busy')
    },
    {
      signal: ac.signal,
      delaysMs: [5000, 10000, 20000],
      onRetry: () => {
        setTimeout(() => ac.abort(customAbort), 10)
      },
    },
  )
  await assert.rejects(
    () => promise,
    (err) => err === customAbort && !(err instanceof ExchangeError),
  )
  assert.equal(abortAttempts, 1)

  // 5. Aborting an in-flight hung EWS request rejects immediately with raw AbortError
  const inflightAc = new AbortController()
  const inflightReason = new DOMException('inflight cancelled', 'AbortError')
  const t0 = Date.now()
  const inflightPromise = withRetry(
    () => new Promise(() => {}), // never settles
    { signal: inflightAc.signal, delaysMs: [10] },
  )
  setTimeout(() => inflightAc.abort(inflightReason), 15)
  await assert.rejects(
    () => inflightPromise,
    (err) => err === inflightReason && !(err instanceof ExchangeError),
  )
  assert.ok(Date.now() - t0 < 500, 'in-flight abort must settle promptly')
})

test('escapeXmlText, toEwsEmailAddress, buildSearchFilter, and buildAqsQueryString emit valid Exchange EWS primitives', () => {
  assert.equal(
    escapeXmlText(`A & B <c> "d" 'e'`),
    'A &amp; B &lt;c&gt; &quot;d&quot; &apos;e&apos;',
  )

  const named = toEwsEmailAddress('Alice & Bob <alice@corp.com>')
  assert.equal(named.Name, 'Alice &amp; Bob')
  assert.equal(named.Address, 'alice@corp.com')

  const quoted = toEwsEmailAddress('"PM, Cert" <pm@corp.com>')
  assert.equal(quoted.Name, 'PM, Cert')
  assert.equal(quoted.Address, 'pm@corp.com')

  const bare = toEwsEmailAddress('bob@corp.com')
  assert.equal(bare.Name, null)
  assert.equal(bare.Address, 'bob@corp.com')

  // buildSearchFilter must use string "High" for Importance and support unreadOrImportant, cc, and hasAttachments
  const impFilter = buildSearchFilter({ importantOnly: true })
  assert.equal(impFilter.Value, 'High')

  const orFilter = buildSearchFilter({ unreadOrImportant: true })
  assert.ok(orFilter && orFilter.Count === 2)

  const ccAttFilter = buildSearchFilter({ cc: 'bob@corp.com', hasAttachments: true })
  assert.ok(ccAttFilter && ccAttFilter.Count === 2)

  // buildAqsQueryString handles query, from, cc, quotes, flags, hasattachment, and date bounds cleanly
  const aqs = buildAqsQueryString({
    query: 'say "hello" & bye',
    from: 'alice@corp.com',
    to: 'pm@corp.com',
    cc: 'bob@corp.com',
    subject: 'Widevine',
    unreadOnly: true,
    importantOnly: true,
    hasAttachments: true,
    sinceIso: '2026-11-01T00:00:00.000Z',
    untilIso: '2026-11-25T23:59:59.999Z',
  })
  assert.ok(aqs.includes('from:&quot;alice@corp.com&quot;'))
  assert.ok(aqs.includes('to:&quot;pm@corp.com&quot;'))
  assert.ok(aqs.includes('cc:&quot;bob@corp.com&quot;'))
  assert.ok(aqs.includes('subject:&quot;Widevine&quot;'))
  assert.ok(aqs.includes('isread:false'))
  assert.ok(aqs.includes('importance:high'))
  assert.ok(aqs.includes('hasattachment:true'))
  assert.ok(aqs.includes('received&gt;=2026-11-01T00:00:00Z'))
  assert.ok(aqs.includes('received&lt;=2026-11-25T23:59:59Z'))
  assert.doesNotMatch(aqs, /"hello"/) // inner double quotes sanitized before AQS quoting
})

test('plainTextToReplyHtml and buildReplyBodyPrefix preserve HTML threads and XML-escape safely', () => {
  assert.equal(
    plainTextToReplyHtml('Hi <Team> & "All",\r\nLine 2\nLine 3'),
    '<div>Hi &lt;Team&gt; &amp; &quot;All&quot;,<br/>Line 2<br/>Line 3</div>',
  )

  // HTML original + plain body_text -> HTML BodyPrefix, XML-escaped once for EWS SOAP
  const htmlFromText = buildReplyBodyPrefix({
    bodyText: 'A & B\nC < D',
    originalIsHtml: true,
  })
  assert.equal(htmlFromText.bodyType, 0) // ews.BodyType.HTML === 0
  assert.equal(
    htmlFromText.xmlEscapedContent,
    '&lt;div&gt;A &amp;amp; B&lt;br/&gt;C &amp;lt; D&lt;/div&gt;',
  )

  // Plain-text original + plain body_text -> Text BodyPrefix, no HTML tags inserted
  const plainFromText = buildReplyBodyPrefix({
    bodyText: 'A & B\nC < D',
    originalIsHtml: false,
  })
  assert.equal(plainFromText.bodyType, 1) // ews.BodyType.Text === 1
  assert.equal(plainFromText.xmlEscapedContent, 'A &amp; B\nC &lt; D')

  // Explicit non-empty body_html takes precedence over body_text even on plain-text original
  const explicitHtml = buildReplyBodyPrefix({
    bodyText: 'ignored',
    bodyHtml: '<p>Hi &amp; thanks</p>',
    originalIsHtml: false,
  })
  assert.equal(explicitHtml.bodyType, 0)
  assert.equal(explicitHtml.xmlEscapedContent, '&lt;p&gt;Hi &amp;amp; thanks&lt;/p&gt;')
})
