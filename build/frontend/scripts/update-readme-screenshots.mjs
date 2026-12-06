import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const script = fileURLToPath(import.meta.url)
const frontend = resolve(dirname(script), '..')
const root = resolve(frontend, '../..')
const destination = resolve(root, 'build/docs/images')
const manifestPath = resolve(destination, 'screenshots.json')
const check = process.argv.includes('--check')
if (process.argv.slice(2).some(argument => argument !== '--check')) throw new Error('Usage: node build/frontend/scripts/update-readme-screenshots.mjs [--check]')
const sha = value => createHash('sha256').update(value).digest('hex')
const captures = [
  { file: 'homepage.png', id: 'DS-VIEW-HOME', route: '/', width: 1440, height: 1000, fullPage: true, ready: '.home-portfolio-total' },
  { file: 'binders.png', id: 'DS-VIEW-BINDERS', route: '/binders', width: 1440, height: 820, fullPage: false, ready: '.saved-list-tile' },
  { file: 'settings.png', id: 'DS-VIEW-SETTINGS', route: '/settings', width: 1440, height: 1040, fullPage: false, ready: 'select:not([disabled])' },
]
const specHash = sha(readFileSync(script))

function runDesignReference() {
  const command = [resolve(frontend, 'scripts/generate-design-reference.mjs'), ...(check ? ['--check'] : [])]
  process.stdout.write(execFileSync(process.execPath, command, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }))
}
function pngSize(buffer) {
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Screenshot is not a PNG')
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}
function validate(manifest, sourceHash) {
  if (manifest.schema !== 1 || manifest.specHash !== specHash || manifest.sourceHash !== sourceHash || manifest.role !== 'admin' || manifest.style !== 'default') throw new Error('README screenshots are stale; run npm run docs:screenshots in build/frontend')
  const readme = readFileSync(resolve(root, 'README.md'), 'utf8')
  for (const capture of captures) {
    const record = manifest.images.find(image => image.file === capture.file)
    const file = resolve(destination, capture.file)
    if (!record || !existsSync(file) || !readme.includes('build/docs/images/' + capture.file)) throw new Error(`Missing README screenshot/reference: ${capture.file}`)
    const buffer = readFileSync(file), size = pngSize(buffer)
    if (record.designId !== capture.id || record.route !== capture.route || record.fullPage !== capture.fullPage || size.width !== capture.width || !capture.fullPage && size.height !== capture.height) throw new Error(`Screenshot capture configuration differs: ${capture.file}`)
    if (sha(buffer) !== record.sha256 || size.width !== record.width || size.height !== record.height) throw new Error(`README screenshot changed outside the renderer: ${capture.file}`)
  }
}

async function main() {
  // --check uses no browser, but still verifies that the design reference itself
  // matches source. Normal npm test reaches both freshness guards through here.
  runDesignReference()
  const index = JSON.parse(readFileSync(resolve(root, 'build/docs/design-reference.index.json'), 'utf8'))
  if (check) {
    if (!existsSync(manifestPath)) throw new Error('No README screenshot manifest; run npm run docs:screenshots')
    validate(JSON.parse(readFileSync(manifestPath, 'utf8')), index.sourceHash)
    console.log(`Verified ${captures.length} README screenshots against current UI source.`)
    return
  }
  const executablePath = process.env.DESIGN_BROWSER_PATH || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find(existsSync)
  let browser
  try { browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }) }
  catch (error) { throw new Error('A Chromium browser is required to capture screenshots. Install Playwright Chromium or set DESIGN_BROWSER_PATH. ' + error.message) }
  const results = []
  try {
    for (const capture of captures) {
      const context = await browser.newContext({ viewport: { width: capture.width, height: capture.height }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' })
      const page = await context.newPage()
      const errors = [], requests = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
      await page.route(/^https?:\/\//, route => { requests.push(route.request().url()); return route.abort() })
      page.on('request', request => { if (/\/api\//.test(request.url())) requests.push(request.url()) })
      try {
        const url = new URL(pathToFileURL(resolve(root, 'build/docs/design-reference.html')))
        url.search = '?role=admin&theme=default&section=pages'
        await page.goto(url.href, { waitUntil: 'load' })
        await page.locator(`#${capture.id} [data-reference-page]`).waitFor()
        await page.locator(`#${capture.id} [data-demo-page]`).click()
        const content = page.locator('.ref-full-page .ref-page-content')
        await content.locator(capture.ready).first().waitFor()
        await page.evaluate(async () => {
          await document.fonts.ready
          const content = document.querySelector('.ref-full-page .ref-page-content')
          await Promise.all([...content.querySelectorAll('img')].map(image => image.decode().catch(() => undefined)))
        })
        if (await page.locator('[data-reference-render-error]').count()) throw new Error(`Page failed to render: ${capture.id}`)
        // Move the settled real page content into a clean capture surface. Keep
        // the catalog/data nodes hidden, so its client adapters remain valid.
        await page.evaluate(() => {
          const content = document.querySelector('.ref-full-page .ref-page-content')
          const surface = document.createElement('main'); surface.id = 'readme-capture'; surface.append(content); document.body.append(surface)
          document.body.classList.add('ref-readme-capture')
          const style = document.createElement('style')
          style.textContent = 'html{height:auto!important;scrollbar-gutter:auto!important;overflow:visible!important}body.ref-readme-capture{height:auto!important;min-height:0!important;margin:0!important;padding:0!important;overflow:visible!important;background:var(--color-bg)!important}body.ref-readme-capture>:not(#readme-capture){display:none!important}#readme-capture{width:100%;margin:0;background:var(--color-bg)}#readme-capture .ref-page-content{padding:24px!important;height:auto!important;max-height:none!important;overflow:visible!important}#readme-capture .home-dashboard{min-height:0!important}'
          document.head.append(style); window.scrollTo(0, 0)
        })
        const buffer = await page.screenshot({ type: 'png', fullPage: capture.fullPage, animations: 'disabled', caret: 'hide' })
        if (errors.length || requests.length) throw new Error(`Cannot publish ${capture.file}: ${[...errors, ...requests].join('; ')}`)
        results.push({ capture, buffer, size: pngSize(buffer) })
      } finally { await context.close() }
    }
    // Nothing is written until all three actual page renders have succeeded.
    mkdirSync(destination, { recursive: true })
    const manifest = { schema: 1, sourceHash: index.sourceHash, specHash, renderer: browser.version(), role: 'admin', style: 'default', data: 'offline demo fixtures', images: [] }
    for (const { capture, buffer, size } of results) {
      const file = resolve(destination, capture.file)
      if (!existsSync(file) || !readFileSync(file).equals(buffer)) writeFileSync(file, buffer)
      manifest.images.push({ file: capture.file, designId: capture.id, route: capture.route, ...size, fullPage: capture.fullPage, sha256: sha(buffer) })
    }
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    validate(manifest, index.sourceHash)
    console.log(`Updated ${results.length} README images: ${results.map(item => item.capture.file).join(', ')} (offline demo data; no application access).`)
  } finally { await browser.close() }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
