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

const cliArgs = process.argv.slice(2)
let check = false
let strict = false
let force = false
let onlyRaw = null
let thresholdPercent = 0.5
for (const argument of cliArgs) {
  if (argument === '--check') check = true
  else if (argument === '--strict') strict = true
  else if (argument === '--force') force = true
  else if (argument.startsWith('--only=')) onlyRaw = argument.slice('--only='.length)
  else if (argument.startsWith('--threshold=')) {
    const parsed = Number(argument.slice('--threshold='.length))
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      throw new Error(`Invalid --threshold value: ${argument} (expected a percentage 0..100)`)
    }
    thresholdPercent = parsed
  } else {
    throw new Error('Usage: node build/frontend/scripts/update-readme-screenshots.mjs [--check] [--strict] [--only=name1,name2] [--threshold=0.5] [--force]')
  }
}
const sha = value => createHash('sha256').update(value).digest('hex')

const proxiesAfterOpen = async page => {
  // Load demo cards via Card Search so Step 2 + Step 3 preview look populated.
  const searchTab = page.locator('.ref-full-page button:has-text("Card Search")').first()
  await searchTab.click()
  const input = page.locator('.ref-full-page input[type="search"]').first()
  await input.fill('Pikachu')
  const addAllBtn = page.locator('.ref-full-page button:has-text("Add all")').first()
  await addAllBtn.waitFor({ timeout: 5000 })
  await addAllBtn.click()
  await page.locator('.ref-full-page button:has-text("Export decklist")').waitFor({ timeout: 5000 })
}

const scannerAfterOpen = async page => {
  const scope = page.locator('.ref-full-page')
  const captureBtn = scope.getByRole('button', { name: 'Capture', exact: true })
  await captureBtn.waitFor({ state: 'visible', timeout: 5000 })
  await page.waitForFunction(() => document.querySelector('.ref-full-page video')?.videoWidth > 0, { timeout: 5000 })
  await captureBtn.click()
  await scope.getByRole('button', { name: 'Add to proxies' }).first().waitFor({ state: 'visible', timeout: 5000 })
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('.ref-full-page img')]
    return imgs.length > 0 && imgs.every(img => img.complete && img.naturalWidth > 0 && getComputedStyle(img).opacity === '1')
  }, { timeout: 5000 })
}

const publicBinderPlannerAfterOpen = async page => {
  const scope = page.locator('.ref-full-page')
  await scope.getByRole('button', { name: '2D Flat' }).click()
  await scope.locator('[data-testid="binder-flat-spread"]').waitFor({ state: 'visible', timeout: 5000 })
}

const desktopPageCaptures = [
  // Core README screenshots (must stay referenced in README.md)
  { file: 'homepage.png', id: 'DS-VIEW-HOME', kind: 'page', role: 'admin', route: '/', width: 1440, height: 1000, fullPage: true, ready: '.home-portfolio-total', readme: true },
  { file: 'homepage-guest.png', id: 'DS-VIEW-HOME', kind: 'page', role: 'guest', route: '/', width: 1440, height: 1000, fullPage: true, ready: '.home-portfolio-total' },
  { file: 'binders.png', id: 'DS-VIEW-BINDERS', kind: 'page', role: 'admin', route: '/binders', width: 1440, height: 900, fullPage: true, ready: '.saved-list-tile', readme: true },
  { file: 'settings.png', id: 'DS-VIEW-SETTINGS', kind: 'page', role: 'admin', route: '/settings', width: 1440, height: 1040, fullPage: true, ready: 'select:not([disabled])', readme: true },

  // Collection, Deck, Binder, Custom Entries, Graded
  { file: 'decks.png', id: 'DS-VIEW-DECKS', kind: 'page', role: 'admin', route: '/decks', width: 1440, height: 900, fullPage: true, ready: '.saved-list-tile' },
  { file: 'binder-detail.png', id: 'DS-VIEW-COLLECTION', kind: 'page', role: 'admin', route: '/binders/1', width: 1440, height: 960, fullPage: true, ready: '.checklist-card' },
  { file: 'custom-entries.png', id: 'DS-VIEW-CUSTOM-ENTRIES', kind: 'page', role: 'admin', route: '/custom-entries', width: 1440, height: 900, fullPage: true, ready: 'button:has-text("New Custom Variant")' },
  { file: 'collections.png', id: 'DS-VIEW-COLLECTIONS', kind: 'page', role: 'admin', route: '/collection', width: 1440, height: 900, fullPage: true, ready: 'text=Demo collection' },
  { file: 'graded.png', id: 'DS-VIEW-GRADED', kind: 'page', role: 'admin', route: '/graded', width: 1440, height: 900, fullPage: true, ready: '.saved-list-tile' },

  // Tools (Shops, Single Shop, Proxy Generator, Card Scanner, Binder Planner, Trade Calculator, Logo Generator)
  { file: 'shops.png', id: 'DS-VIEW-SHOPS', kind: 'page', role: 'admin', route: '/shops', width: 1440, height: 920, fullPage: true, ready: 'text=SpaceCardsKE' },
  { file: 'shop-detail.png', id: 'DS-VIEW-SHOP-DETAIL', kind: 'page', role: 'admin', route: '/shops/1', width: 1440, height: 960, fullPage: true, ready: 'text=Pikachu' },
  { file: 'proxies.png', id: 'DS-VIEW-PROXIES', kind: 'page', role: 'admin', route: '/proxies', width: 1440, height: 1120, fullPage: true, ready: 'text=Proxy Generator', afterOpen: proxiesAfterOpen },
  { file: 'card-scanner.png', id: 'DS-VIEW-SCANNER', kind: 'page', role: 'guest', route: '/scanner', width: 1440, height: 980, fullPage: true, ready: 'text=Card Scanner', afterOpen: scannerAfterOpen },
  { file: 'public-binder-planner.png', id: 'DS-VIEW-PUBLIC-BINDER-PLANNER', kind: 'page', role: 'guest', route: '/binder-planner', width: 1440, height: 980, fullPage: true, ready: 'text=My Binder Plan', afterOpen: publicBinderPlannerAfterOpen },
  { file: 'trade-calculator.png', id: 'DS-VIEW-TRADE-CALCULATOR', kind: 'page', role: 'guest', route: '/trade-calculator', width: 1440, height: 980, fullPage: true, ready: 'text=Trade Value Calculator' },
  { file: 'logo-generator.png', id: 'DS-VIEW-LOGO-GENERATOR', kind: 'page', role: 'guest', route: '/logo-generator', width: 1440, height: 1020, fullPage: true, ready: '[data-testid="logo-preview-canvas"]' },

  // Browsing & Collection Tools (Saved Views, Cart, Card Search, Pokédex, Trades)
  { file: 'saved-views.png', id: 'DS-VIEW-SAVED-VIEWS', kind: 'page', role: 'admin', route: '/views', width: 1440, height: 900, fullPage: true, ready: 'text=Missing at SpaceCardsKE' },
  { file: 'cart.png', id: 'DS-VIEW-CART', kind: 'page', role: 'admin', route: '/cart', width: 1440, height: 960, fullPage: true, ready: 'text=Market estimate' },
  { file: 'card-search.png', id: 'DS-VIEW-SEARCH', kind: 'page', role: 'admin', route: '/search', width: 1440, height: 900, fullPage: true, ready: 'text=Pikachu' },
  { file: 'pokedex.png', id: 'DS-VIEW-POKEDEX', kind: 'page', role: 'admin', route: '/pokedex?generation=1', width: 1440, height: 960, fullPage: true, ready: 'text=Pikachu' },
  { file: 'trades.png', id: 'DS-VIEW-TRADES', kind: 'page', role: 'admin', route: '/trades', width: 1440, height: 960, fullPage: true, ready: 'text=Pikachu' },
]

// Full-height mobile (390px phone) captures for every page view.
const mobilePageCaptures = desktopPageCaptures.map(capture => ({
  ...capture,
  file: `mobile/${capture.file}`,
  width: 390,
  height: 844,
  fullPage: true,
  readme: false,
  mobile: true,
}))

const windowCaptures = [
  // Interactive Windows / Modals (taller desktop viewport so full dialogs & grids breathe)
  { file: 'binder-planner.png', id: 'DS-WINDOW-BINDER-PLANNER', kind: 'window', window: 'binder-planner', role: 'admin', route: 'window:binder-planner', width: 1440, height: 1080, fullPage: false, ready: '[data-testid="binder-flipbook"]' },
  { file: 'add-cards.png', id: 'DS-WINDOW-ADD-CARDS', kind: 'window', window: 'catalogue', role: 'admin', route: 'window:catalogue', width: 1440, height: 1080, fullPage: false, ready: '[role="dialog"]' },
  {
    file: 'quick-scanner.png',
    id: 'DS-SCANNER-QUICK',
    kind: 'window',
    window: 'scanner',
    role: 'admin',
    route: 'window:scanner',
    width: 1440,
    height: 1040,
    fullPage: false,
    ready: 'button:has-text("Quick scan")',
    afterOpen: async page => {
      await page.getByRole('button', { name: 'Quick scan', exact: true }).click()
      await page.getByRole('button', { name: 'Capture', exact: true }).waitFor({ state: 'visible' })
      await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
    },
  },
  { file: 'card-details.png', id: 'DS-WINDOW-CARD-DETAILS', kind: 'window', window: 'details', role: 'admin', route: 'window:details', width: 1440, height: 1040, fullPage: false, ready: '[role="dialog"]' },
]

const captures = [...desktopPageCaptures, ...windowCaptures, ...mobilePageCaptures]

const specHash = sha(readFileSync(script))

function runDesignReference() {
  const command = [resolve(frontend, 'scripts/generate-design-reference.mjs'), ...(check ? ['--check'] : [])]
  process.stdout.write(execFileSync(process.execPath, command, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }))
}
function pngSize(buffer) {
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Screenshot is not a PNG')
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}
function selectCaptures() {
  if (!onlyRaw) return captures
  const tokens = onlyRaw.split(',').map(item => item.trim().toLowerCase()).filter(Boolean)
  if (!tokens.length) throw new Error('--only requires at least one screenshot name (e.g. --only=homepage,mobile/homepage or --only=mobile)')
  const selected = []
  const seen = new Set()
  const add = item => {
    if (!seen.has(item.file)) {
      seen.add(item.file)
      selected.push(item)
    }
  }
  for (const token of tokens) {
    if (token === 'mobile' || token === 'phone') {
      captures.filter(c => c.mobile).forEach(add)
      continue
    }
    if (token === 'desktop') {
      captures.filter(c => !c.mobile).forEach(add)
      continue
    }
    const matches = captures.filter(capture => {
      const base = capture.file.toLowerCase()
      const stem = base.replace(/\.png$/, '')
      return token === base || token === stem || token === capture.id.toLowerCase()
    })
    if (!matches.length) {
      const valid = captures.map(item => item.file.replace(/\.png$/, '')).join(', ')
      throw new Error(`Unknown screenshot "${token}" in --only. Valid names: desktop, mobile, ${valid}`)
    }
    matches.forEach(add)
  }
  return selected
}

function validate(manifest, sourceHash) {
  if (manifest.schema !== 1 || manifest.role !== 'admin' || manifest.style !== 'default') {
    throw new Error('Invalid screenshot manifest schema; run npm run docs:screenshots in build/frontend')
  }
  if (strict && (manifest.specHash !== specHash || manifest.sourceHash !== sourceHash)) {
    throw new Error('README screenshots are stale under --strict; run npm run docs:screenshots in build/frontend')
  }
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

async function computePixelDiffPercent(diffPage, oldBuffer, newBuffer) {
  if (oldBuffer.equals(newBuffer)) return 0
  const oldSize = pngSize(oldBuffer)
  const newSize = pngSize(newBuffer)
  if (oldSize.width !== newSize.width || oldSize.height !== newSize.height) return 100
  return diffPage.evaluate(async ([aBase64, bBase64]) => {
    const loadImage = base64 => new Promise((resolveImg, rejectImg) => {
      const img = new Image()
      img.onload = () => resolveImg(img)
      img.onerror = rejectImg
      img.src = 'data:image/png;base64,' + base64
    })
    const [imgA, imgB] = await Promise.all([loadImage(aBase64), loadImage(bBase64)])
    const width = imgA.naturalWidth
    const height = imgA.naturalHeight
    const canvasA = document.createElement('canvas')
    const canvasB = document.createElement('canvas')
    canvasA.width = canvasB.width = width
    canvasA.height = canvasB.height = height
    const ctxA = canvasA.getContext('2d', { willReadFrequently: true })
    const ctxB = canvasB.getContext('2d', { willReadFrequently: true })
    ctxA.drawImage(imgA, 0, 0)
    ctxB.drawImage(imgB, 0, 0)
    const dataA = ctxA.getImageData(0, 0, width, height).data
    const dataB = ctxB.getImageData(0, 0, width, height).data
    let changed = 0
    const total = width * height
    // Ignore tiny per-channel rounding / subpixel anti-aliasing differences (<= 8/255).
    for (let i = 0; i < dataA.length; i += 4) {
      if (
        Math.abs(dataA[i] - dataB[i]) > 8 ||
        Math.abs(dataA[i + 1] - dataB[i + 1]) > 8 ||
        Math.abs(dataA[i + 2] - dataB[i + 2]) > 8 ||
        Math.abs(dataA[i + 3] - dataB[i + 3]) > 8
      ) {
        changed++
      }
    }
    return total ? (changed / total) * 100 : 0
  }, [oldBuffer.toString('base64'), newBuffer.toString('base64')])
}

async function main() {
  // --check uses no browser, verifies design-reference freshness, and ensures
  // all recorded screenshots exist and match screenshots.json without failing
  // on minor unrelated code edits unless --strict is explicitly passed.
  runDesignReference()
  const index = JSON.parse(readFileSync(resolve(root, 'build/docs/design-reference.index.json'), 'utf8'))
  if (check) {
    if (!existsSync(manifestPath)) throw new Error('No README screenshot manifest; run npm run docs:screenshots')
    validate(JSON.parse(readFileSync(manifestPath, 'utf8')), index.sourceHash)
    console.log(`Verified ${captures.length} app screenshots${strict ? ' (strict freshness)' : ''}.`)
    return
  }
  const targetCaptures = selectCaptures()
  const existingManifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null
  const executablePath = process.env.DESIGN_BROWSER_PATH || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find(existsSync)
  let browser
  try { browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }) }
  catch (error) { throw new Error('A Chromium browser is required to capture screenshots. Install Playwright Chromium or set DESIGN_BROWSER_PATH. ' + error.message) }
  const capturedByFile = new Map()
  const designRefHref = pathToFileURL(resolve(root, 'build/docs/design-reference.html')).href
  const concurrency = Math.min(4, targetCaptures.length || 1)
  let nextIndex = 0
  let completedCount = 0

  async function captureOne(capture) {
    const role = capture.role || 'admin'
    const context = await browser.newContext({ viewport: { width: capture.width, height: capture.height }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' })
    const page = await context.newPage()
    const errors = [], requests = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    await page.route(/^https?:\/\//, route => { requests.push(route.request().url()); return route.abort() })
    page.on('request', request => { if (/\/api\//.test(request.url())) requests.push(request.url()) })
    try {
      // Load the lightweight tokens section so zero unrelated background React
      // pages mount before we open the single target overlay window/page.
      const url = new URL(designRefHref)
      url.search = `?role=${role}&theme=default&section=tokens`
      await page.goto(url.href, { waitUntil: 'load' })
      await page.waitForFunction(() => document.body.dataset.referenceLiveReady === 'true', { timeout: 15000 })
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
        const size = pngSize(buffer)
        capturedByFile.set(capture.file, { capture, buffer, size })
        completedCount++
        console.log(`[${completedCount}/${targetCaptures.length}] ${capture.file} (${size.width}x${size.height})`)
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
          const imgs = [...node.querySelectorAll('img')]
          for (const image of imgs) {
            if (image.loading === 'lazy') image.loading = 'eager'
          }
          await Promise.all(imgs.map(image => Promise.race([
            image.decode().catch(() => undefined),
            new Promise(resolve => setTimeout(resolve, 2500)),
          ])))
        })
        if (await page.locator('[data-reference-render-error]').count()) throw new Error(`Page failed to render: ${capture.id}`)
        // Move the settled real page content into a clean capture surface. Keep
        // the catalog/data nodes hidden, so its client adapters remain valid.
        await page.evaluate(isMobile => {
          const node = document.querySelector('.ref-full-page .ref-page-content')
          const surface = document.createElement('main'); surface.id = 'readme-capture'; surface.append(node); document.body.append(surface)
          document.body.classList.add('ref-readme-capture')
          const contentPadding = isMobile ? '12px' : '24px'
          const style = document.createElement('style')
          style.textContent = `html{height:auto!important;scrollbar-gutter:auto!important;overflow:visible!important}body.ref-readme-capture{height:auto!important;min-height:0!important;margin:0!important;padding:0!important;overflow:visible!important;background:var(--color-bg)!important}body.ref-readme-capture>:not(#readme-capture){display:none!important}#readme-capture{width:100%;margin:0;background:var(--color-bg)}#readme-capture .ref-page-content{padding:${contentPadding}!important;height:auto!important;max-height:none!important;overflow:visible!important}#readme-capture .home-dashboard{min-height:0!important}`
          document.head.append(style); window.scrollTo(0, 0)
        }, Boolean(capture.mobile))
        const buffer = await page.screenshot({ type: 'png', fullPage: capture.fullPage, animations: 'disabled', caret: 'hide' })
        if (errors.length || requests.length) throw new Error(`Cannot publish ${capture.file}: ${[...errors, ...requests].join('; ')}`)
        const size = pngSize(buffer)
        capturedByFile.set(capture.file, { capture, buffer, size })
        completedCount++
        console.log(`[${completedCount}/${targetCaptures.length}] ${capture.file} (${size.width}x${size.height})`)
      }
    } catch (err) {
      throw new Error(`Failed capturing ${capture.file} (${capture.route}, role=${role}): ${err.message}${errors.length ? ` | console/page errors: ${errors.join('; ')}` : ''}`)
    } finally { await context.close() }
  }

  try {
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (nextIndex < targetCaptures.length) {
        const idx = nextIndex++
        await captureOne(targetCaptures[idx])
      }
    }))

    // Compare captured buffers against existing on-disk PNGs before writing so
    // tiny Chromium subpixel/anti-aliasing jitter never creates noisy git diffs.
    mkdirSync(destination, { recursive: true })
    const diffContext = await browser.newContext()
    const diffPage = await diffContext.newPage()
    const updatedFiles = []
    const skippedFiles = []
    const manifest = {
      schema: 1,
      sourceHash: index.sourceHash,
      specHash,
      renderer: browser.version(),
      role: 'admin',
      style: 'default',
      data: 'offline demo fixtures',
      images: [],
    }
    try {
      for (const capture of captures) {
        const file = resolve(destination, capture.file)
        const captured = capturedByFile.get(capture.file)
        if (!captured) {
          // Untouched capture (filtered out by --only): keep existing PNG and manifest entry.
          if (!existsSync(file)) {
            throw new Error(`Missing existing screenshot ${capture.file}; capture it first or omit --only`)
          }
          const existingRecord = existingManifest?.images?.find(image => image.file === capture.file)
          const existingBuffer = readFileSync(file)
          const size = pngSize(existingBuffer)
          manifest.images.push(existingRecord && existingRecord.sha256 === sha(existingBuffer)
            ? existingRecord
            : { file: capture.file, designId: capture.id, route: capture.route, role: capture.role || 'admin', ...size, fullPage: capture.fullPage, sha256: sha(existingBuffer) })
          continue
        }

        const { buffer, size } = captured
        let finalBuffer = buffer
        let finalSize = size
        if (existsSync(file)) {
          const existingBuffer = readFileSync(file)
          const diffPct = force ? 100 : await computePixelDiffPercent(diffPage, existingBuffer, buffer)
          if (!force && diffPct < thresholdPercent) {
            finalBuffer = existingBuffer
            finalSize = pngSize(existingBuffer)
            skippedFiles.push(`${capture.file} (${diffPct.toFixed(2)}%)`)
          } else {
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(file, buffer)
            updatedFiles.push(`${capture.file} (${force ? 'forced' : `${diffPct.toFixed(2)}%`})`)
          }
        } else {
          mkdirSync(dirname(file), { recursive: true })
          writeFileSync(file, buffer)
          updatedFiles.push(`${capture.file} (new)`)
        }
        manifest.images.push({
          file: capture.file,
          designId: capture.id,
          route: capture.route,
          role: capture.role || 'admin',
          ...finalSize,
          fullPage: capture.fullPage,
          sha256: sha(finalBuffer),
        })
      }
    } finally { await diffContext.close() }

    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    validate(manifest, index.sourceHash)
    if (updatedFiles.length) console.log(`Updated ${updatedFiles.length} screenshot(s): ${updatedFiles.join(', ')}`)
    if (skippedFiles.length) console.log(`Skipped ${skippedFiles.length} visually unchanged screenshot(s) (<${thresholdPercent}% pixel diff): ${skippedFiles.join(', ')}`)
    if (!updatedFiles.length && !skippedFiles.length) console.log('No screenshots selected.')
  } finally { await browser.close() }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
