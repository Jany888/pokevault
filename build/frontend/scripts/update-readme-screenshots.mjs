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
  // Core README screenshots (must stay referenced in README.md)
  { file: 'homepage.png', id: 'DS-VIEW-HOME', kind: 'page', role: 'admin', route: '/', width: 1440, height: 1000, fullPage: true, ready: '.home-portfolio-total', readme: true },
  { file: 'homepage-guest.png', id: 'DS-VIEW-HOME', kind: 'page', role: 'guest', route: '/', width: 1440, height: 1000, fullPage: true, ready: '.home-portfolio-total' },
  { file: 'binders.png', id: 'DS-VIEW-BINDERS', kind: 'page', role: 'admin', route: '/binders', width: 1440, height: 820, fullPage: false, ready: '.saved-list-tile', readme: true },
  { file: 'settings.png', id: 'DS-VIEW-SETTINGS', kind: 'page', role: 'admin', route: '/settings', width: 1440, height: 1040, fullPage: false, ready: 'select:not([disabled])', readme: true },

  // Collection, Deck, Binder, Custom Entries, Graded
  { file: 'decks.png', id: 'DS-VIEW-DECKS', kind: 'page', role: 'admin', route: '/decks', width: 1440, height: 820, fullPage: false, ready: '.saved-list-tile' },
  { file: 'binder-detail.png', id: 'DS-VIEW-COLLECTION', kind: 'page', role: 'admin', route: '/binders/1', width: 1440, height: 960, fullPage: false, ready: '.checklist-card' },
  { file: 'custom-entries.png', id: 'DS-VIEW-CUSTOM-ENTRIES', kind: 'page', role: 'admin', route: '/custom-entries', width: 1440, height: 820, fullPage: false, ready: 'button:has-text("New Custom Variant")' },
  { file: 'collections.png', id: 'DS-VIEW-COLLECTIONS', kind: 'page', role: 'admin', route: '/collection', width: 1440, height: 820, fullPage: false, ready: 'text=Demo collection' },
  { file: 'graded.png', id: 'DS-VIEW-GRADED', kind: 'page', role: 'admin', route: '/graded', width: 1440, height: 820, fullPage: false, ready: '.saved-list-tile' },

  // Tools (Shops, Single Shop, Proxy Generator)
  { file: 'shops.png', id: 'DS-VIEW-SHOPS', kind: 'page', role: 'admin', route: '/shops', width: 1440, height: 920, fullPage: false, ready: 'text=SpaceCardsKE' },
  { file: 'shop-detail.png', id: 'DS-VIEW-SHOP-DETAIL', kind: 'page', role: 'admin', route: '/shops/1', width: 1440, height: 960, fullPage: false, ready: 'text=Pikachu' },
  {
    file: 'proxies.png',
    id: 'DS-VIEW-PROXIES',
    kind: 'page',
    role: 'admin',
    route: '/proxies',
    width: 1440,
    height: 1120,
    fullPage: false,
    ready: 'text=Proxy Generator',
    afterOpen: async page => {
      // Load demo cards via Card Search so Step 2 + Step 3 preview look populated.
      const searchTab = page.locator('.ref-full-page button:has-text("Card Search")').first()
      await searchTab.click()
      const input = page.locator('.ref-full-page input[type="search"]').first()
      await input.fill('Pikachu')
      const addAllBtn = page.locator('.ref-full-page button:has-text("Add all")').first()
      await addAllBtn.waitFor({ timeout: 5000 })
      await addAllBtn.click()
      await page.locator('.ref-full-page button:has-text("Export decklist")').waitFor({ timeout: 5000 })
    },
  },

  // Browsing & Collection Tools (Saved Views, Cart, Card Search, Pokédex, Trades)
  { file: 'saved-views.png', id: 'DS-VIEW-SAVED-VIEWS', kind: 'page', role: 'admin', route: '/views', width: 1440, height: 900, fullPage: false, ready: 'text=Missing at SpaceCardsKE' },
  { file: 'cart.png', id: 'DS-VIEW-CART', kind: 'page', role: 'admin', route: '/cart', width: 1440, height: 960, fullPage: false, ready: 'text=Market estimate' },
  { file: 'card-search.png', id: 'DS-VIEW-SEARCH', kind: 'page', role: 'admin', route: '/search', width: 1440, height: 900, fullPage: false, ready: 'text=Pikachu' },
  { file: 'pokedex.png', id: 'DS-VIEW-POKEDEX', kind: 'page', role: 'admin', route: '/pokedex?generation=1', width: 1440, height: 960, fullPage: false, ready: 'text=Pikachu' },
  { file: 'trades.png', id: 'DS-VIEW-TRADES', kind: 'page', role: 'admin', route: '/trades', width: 1440, height: 960, fullPage: false, ready: 'text=Pikachu' },

  // Interactive Windows / Modals
  { file: 'binder-planner.png', id: 'DS-WINDOW-BINDER-PLANNER', kind: 'window', window: 'binder-planner', role: 'admin', route: 'window:binder-planner', width: 1440, height: 940, fullPage: false, ready: '[data-testid="binder-flipbook"]' },
  { file: 'add-cards.png', id: 'DS-WINDOW-ADD-CARDS', kind: 'window', window: 'catalogue', role: 'admin', route: 'window:catalogue', width: 1440, height: 920, fullPage: false, ready: '[role="dialog"]' },
  {
    file: 'quick-scanner.png',
    id: 'DS-SCANNER-QUICK',
    kind: 'window',
    window: 'scanner',
    role: 'admin',
    route: 'window:scanner',
    width: 1440,
    height: 920,
    fullPage: false,
    ready: 'button:has-text("Quick scan")',
    afterOpen: async page => {
      await page.getByRole('button', { name: 'Quick scan', exact: true }).click()
      await page.getByRole('button', { name: 'Capture', exact: true }).waitFor({ state: 'visible' })
      await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
    },
  },
  { file: 'card-details.png', id: 'DS-WINDOW-CARD-DETAILS', kind: 'window', window: 'details', role: 'admin', route: 'window:details', width: 1440, height: 920, fullPage: false, ready: '[role="dialog"]' },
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
    if (!record || !existsSync(file)) throw new Error(`Missing screenshot/manifest entry: ${capture.file}`)
    if (capture.readme && !readme.includes('build/docs/images/' + capture.file)) throw new Error(`Missing README screenshot reference: ${capture.file}`)
    const buffer = readFileSync(file), size = pngSize(buffer)
    const expectedRole = capture.role || 'admin'
    if (record.designId !== capture.id || record.route !== capture.route || (record.role || 'admin') !== expectedRole || record.fullPage !== capture.fullPage || size.width !== capture.width || !capture.fullPage && size.height !== capture.height) throw new Error(`Screenshot capture configuration differs: ${capture.file}`)
    if (sha(buffer) !== record.sha256 || size.width !== record.width || size.height !== record.height) throw new Error(`Screenshot changed outside the renderer: ${capture.file}`)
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
    console.log(`Verified ${captures.length} app screenshots against current UI source.`)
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
      const role = capture.role || 'admin'
      const context = await browser.newContext({ viewport: { width: capture.width, height: capture.height }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' })
      const page = await context.newPage()
      const errors = [], requests = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
      await page.route(/^https?:\/\//, route => { requests.push(route.request().url()); return route.abort() })
      page.on('request', request => { if (/\/api\//.test(request.url())) requests.push(request.url()) })
      try {
        const url = new URL(pathToFileURL(resolve(root, 'build/docs/design-reference.html')))
        url.search = `?role=${role}&theme=default&section=${capture.kind === 'window' ? 'windows' : 'pages'}`
        await page.goto(url.href, { waitUntil: 'load' })
        // Wait for React live-windows root to commit and attach its event listeners
        await page.locator(capture.kind === 'window' ? '#DS-WINDOW-CARD-DETAILS' : '#DS-VIEW-HOME [data-reference-page]').waitFor({ timeout: 15000 })
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

        if (capture.kind === 'window') {
          await page.evaluate(({ win, targetRole }) => {
            window.dispatchEvent(new CustomEvent('reference-open-window', { detail: { kind: win, role: targetRole } }))
          }, { win: capture.window, targetRole: role })
          await page.locator(capture.ready).first().waitFor({ timeout: 15000 })
          if (capture.afterOpen) await capture.afterOpen(page)
          await page.evaluate(async () => {
            await document.fonts.ready
            await Promise.all([...document.querySelectorAll('img')].map(image => image.decode().catch(() => undefined)))
            const style = document.createElement('style')
            style.textContent = '.ref-shell,.ref-sidebar,.ref-topbar,#reference-toast{display:none!important}html,body{background:var(--color-bg)!important;overflow:hidden!important}'
            document.head.append(style)
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          })
          if (await page.locator('[data-reference-render-error]').count()) throw new Error(`Window failed to render: ${capture.id}`)
          const buffer = await page.screenshot({ type: 'png', fullPage: false, animations: 'disabled', caret: 'hide' })
          if (errors.length || requests.length) throw new Error(`Cannot publish ${capture.file}: ${[...errors, ...requests].join('; ')}`)
          results.push({ capture, buffer, size: pngSize(buffer) })
        } else {
          await page.evaluate(({ route, targetRole }) => {
            window.dispatchEvent(new CustomEvent('reference-open-window', { detail: { kind: 'page', path: route, role: targetRole } }))
          }, { route: capture.route, targetRole: role })
          const content = page.locator('.ref-full-page .ref-page-content')
          await content.locator(capture.ready).first().waitFor({ timeout: 15000 })
          if (capture.afterOpen) await capture.afterOpen(page)
          await page.evaluate(async () => {
            await document.fonts.ready
            const node = document.querySelector('.ref-full-page .ref-page-content')
            await Promise.all([...node.querySelectorAll('img')].map(image => image.decode().catch(() => undefined)))
          })
          if (await page.locator('[data-reference-render-error]').count()) throw new Error(`Page failed to render: ${capture.id}`)
          // Move the settled real page content into a clean capture surface. Keep
          // the catalog/data nodes hidden, so its client adapters remain valid.
          await page.evaluate(() => {
            const node = document.querySelector('.ref-full-page .ref-page-content')
            const surface = document.createElement('main'); surface.id = 'readme-capture'; surface.append(node); document.body.append(surface)
            document.body.classList.add('ref-readme-capture')
            const style = document.createElement('style')
            style.textContent = 'html{height:auto!important;scrollbar-gutter:auto!important;overflow:visible!important}body.ref-readme-capture{height:auto!important;min-height:0!important;margin:0!important;padding:0!important;overflow:visible!important;background:var(--color-bg)!important}body.ref-readme-capture>:not(#readme-capture){display:none!important}#readme-capture{width:100%;margin:0;background:var(--color-bg)}#readme-capture .ref-page-content{padding:24px!important;height:auto!important;max-height:none!important;overflow:visible!important}#readme-capture .home-dashboard{min-height:0!important}'
            document.head.append(style); window.scrollTo(0, 0)
          })
          const buffer = await page.screenshot({ type: 'png', fullPage: capture.fullPage, animations: 'disabled', caret: 'hide' })
          if (errors.length || requests.length) throw new Error(`Cannot publish ${capture.file}: ${[...errors, ...requests].join('; ')}`)
          results.push({ capture, buffer, size: pngSize(buffer) })
        }
      } catch (err) {
        throw new Error(`Failed capturing ${capture.file} (${capture.route}, role=${role}): ${err.message}${errors.length ? ` | console/page errors: ${errors.join('; ')}` : ''}`)
      } finally { await context.close() }
    }
    // Nothing is written until all page/window renders have succeeded.
    mkdirSync(destination, { recursive: true })
    const manifest = { schema: 1, sourceHash: index.sourceHash, specHash, renderer: browser.version(), role: 'admin', style: 'default', data: 'offline demo fixtures', images: [] }
    for (const { capture, buffer, size } of results) {
      const file = resolve(destination, capture.file)
      if (!existsSync(file) || !readFileSync(file).equals(buffer)) writeFileSync(file, buffer)
      manifest.images.push({ file: capture.file, designId: capture.id, route: capture.route, role: capture.role || 'admin', ...size, fullPage: capture.fullPage, sha256: sha(buffer) })
    }
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    validate(manifest, index.sourceHash)
    console.log(`Updated ${results.length} app images: ${results.map(item => item.capture.file).join(', ')} (offline demo data; no application access).`)
  } finally { await browser.close() }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
