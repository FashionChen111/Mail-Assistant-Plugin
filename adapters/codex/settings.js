import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolveConfig } from '../../src/config.js'
import { registerExchangeRoutes } from '../../src/routes.js'
import { createCodexStorage, mailDataDir } from './storage.js'

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Mail Assistant · Exchange</title>
  <style>html{color-scheme:light dark}body{margin:0 auto;padding:24px;max-width:960px;font-family:system-ui,sans-serif}</style>
  <script defer src="settings.js"></script>
</head>
<body><main id="mail-assistant"></main></body>
</html>`

export async function createSettingsServer({ dataDir = mailDataDir(), browserScript, clientFactory, idleTimeoutMs } = {}) {
  const host = '127.0.0.1'
  const basePath = `/${randomBytes(24).toString('hex')}/`
  const routes = new Map()
  let origin
  let idleTimer

  function refreshIdleTimer() {
    if (idleTimeoutMs == null) return
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => server.close(), idleTimeoutMs)
  }

  function requestRejection(req) {
    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) return 403
    if (!req.url.startsWith(basePath)) return 403
  }

  const unregister = registerExchangeRoutes({
    connection: { requestRejection },
    webServer: { register({ path, handler }) { routes.set(path, handler) } },
  }, {
    ...createCodexStorage(dataDir),
    config: resolveConfig({ data_dir: dataDir }),
    env: {},
    clientFactory,
  })

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'")
    const rejection = requestRejection(req)
    if (rejection) {
      res.writeHead(rejection).end()
      return
    }
    refreshIdleTimer()
    const path = new URL(req.url, origin).pathname.slice(basePath.length - 1)
    const handler = routes.get(path)
    try {
      if (handler) await handler(req, res)
      else if (req.method === 'GET' && path === '/') res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html)
      else if (req.method === 'GET' && path === '/settings.js') res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(browserScript)
      else res.writeHead(404).end()
    } catch {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
  server.listen(0, host)
  await once(server, 'listening')
  origin = `http://${host}:${server.address().port}`
  server.once('close', () => {
    clearTimeout(idleTimer)
    unregister()
  })
  refreshIdleTimer()
  return { url: `${origin}${basePath}`, close: () => new Promise(resolve => server.close(resolve)) }
}
