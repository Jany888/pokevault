/**
 * Playwright globalSetup: starts an in-process static SPA server for build/frontend/dist
 * and returns a clean async teardown callback (server.closeAllConnections) so Playwright
 * exits immediately on Windows, macOS, and Linux without dangling child processes.
 */

import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
}

export default async function globalSetup() {
  const scriptDir = dirname(fileURLToPath(import.meta.url))
  const frontendDir = resolve(scriptDir, '..')
  const distDir = resolve(frontendDir, 'dist')
  const port = Number(process.env.E2E_PORT || 4174)
  const host = '127.0.0.1'

  if (!existsSync(resolve(distDir, 'index.html'))) {
    execFileSync(process.execPath, [resolve(frontendDir, 'node_modules/vite/bin/vite.js'), 'build'], {
      cwd: frontendDir,
      stdio: 'inherit',
    })
  }

  const server = createServer((req, res) => {
    const pathname = (req.url || '/').split('?')[0]
    const safePath = normalize(decodeURIComponent(pathname)).replace(/^(\.\.(\/|\\|$))+/, '')
    let filePath = resolve(distDir, '.' + safePath)
    if (!filePath.startsWith(distDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = resolve(distDir, 'index.html')
    }
    const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' })
    createReadStream(filePath).pipe(res)
  })

  await new Promise((resolveReady, rejectReady) => {
    server.once('error', rejectReady)
    server.listen(port, host, () => resolveReady())
  })

  return async () => {
    server.closeAllConnections?.()
    await new Promise(done => server.close(() => done()))
  }
}
