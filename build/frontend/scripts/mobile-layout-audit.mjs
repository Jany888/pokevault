/**
 * Automated Mobile Layout Audit (390x844 & 375x812) across all active PokeVault
 * routes AND build/docs/design-reference.html (320x844 & 390x844).
 *
 * Checks:
 *  - Zero document horizontal overflow (docOverflowX === 0)
 *  - Zero <main> horizontal overflow (mainOverflowX === 0)
 *  - Zero visible non-scrolling controls clipped past the viewport right edge
 *  - Zero squished wrapping buttons (e.g. letter-by-letter vertical wrap)
 *  - Zero uncaught page errors or console errors
 *  - Compact fixed mobile chrome (<= 120px) and non-clipped count in design-reference.html
 */

import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, normalize, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { installSampleApp } from '../tests/e2e/helpers/sampleServer.js'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const frontendDir = resolve(scriptDir, '..')
const rootDir = resolve(frontendDir, '../..')
const distDir = resolve(frontendDir, 'dist')
const designRefPath = resolve(rootDir, 'build/docs/design-reference.html')
const screenshotDir = resolve(rootDir, 'build/tmp/mobile-audit')
const SAVE_SCREENSHOTS = process.argv.includes('--screenshots')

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

const APP_ROUTES = [
  { path: '/', role: 'admin', label: 'Home (Admin)', ready: 'Explore your collection', shot: 'app-phone-home-admin.png' },
  { path: '/', role: 'guest', label: 'Home (Guest)', ready: 'Public view', shot: 'app-phone-home-guest.png' },
  { path: '/collection', role: 'guest', label: 'Official Collections', ready: 'Obsidian Flames', shot: 'app-phone-collections.png' },
  { path: '/binders', role: 'admin', label: 'Binders', ready: 'Favorite Cards', shot: 'app-phone-binders.png' },
  { path: '/binders/1', role: 'admin', label: 'Binder Detail', ready: 'Favorite Cards', shot: 'app-phone-binder-detail.png' },
  { path: '/decks', role: 'admin', label: 'Decks', ready: 'Decks', shot: 'app-phone-decks.png' },
  { path: '/graded', role: 'admin', label: 'Graded Collection', ready: 'Graded', shot: 'app-phone-graded.png' },
  { path: '/custom-entries', role: 'admin', label: 'Custom Entries', ready: 'Custom Entries', shot: 'app-phone-custom-entries.png' },
  { path: '/shops', role: 'admin', label: 'Shops Overview', ready: 'SpaceCardsKE', shot: 'app-phone-shops.png' },
  { path: '/shops/1', role: 'admin', label: 'Shop Detail', ready: 'SpaceCardsKE', shot: 'app-phone-shop-detail.png' },
  { path: '/proxies', role: 'guest', label: 'Proxy Generator', ready: 'Proxy Generator', shot: 'app-phone-proxies.png' },
  { path: '/scanner', role: 'guest', label: 'Card Scanner', ready: 'Card Scanner', shot: 'app-phone-scanner.png' },
  { path: '/binder-planner', role: 'guest', label: 'Public Binder Planner', ready: 'My Binder Plan', shot: 'app-phone-binder-planner.png' },
  { path: '/trade-calculator', role: 'guest', label: 'Trade Calculator', ready: 'Trade Value Calculator', shot: 'app-phone-trade-calculator.png' },
  { path: '/logo-generator', role: 'guest', label: 'Binder Logo Generator', ready: 'Binder Logo Generator', shot: 'app-phone-logo-generator.png' },
  { path: '/views', role: 'admin', label: 'Saved Views', ready: 'Missing at SpaceCardsKE', shot: 'app-phone-saved-views.png' },
  { path: '/cart', role: 'admin', label: 'Shopping Cart', ready: 'Shopping cart', shot: 'app-phone-cart.png' },
  { path: '/search', role: 'guest', label: 'Card Search', ready: 'Pikachu', shot: 'app-phone-search.png' },
  { path: '/pokedex', role: 'guest', label: 'Pokédex', ready: 'National Pokédex', shot: 'app-phone-pokedex.png' },
  { path: '/trades', role: 'admin', label: 'Admin Trades', ready: 'Trades', shot: 'app-phone-trades.png' },
  { path: '/settings', role: 'admin', label: 'Settings', ready: 'Settings', shot: 'app-phone-settings.png' },
]

const NARROW_SPOT_CHECK = new Set([
  '/',
  '/trade-calculator',
  '/binder-planner',
  '/shops/1',
  '/settings',
  '/trades',
  '/scanner',
  '/logo-generator',
])

function startStaticServer() {
  if (!existsSync(resolve(distDir, 'index.html'))) {
    console.log('Building frontend dist/ for mobile layout audit...')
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
  return new Promise((resolveReady, rejectReady) => {
    server.once('error', rejectReady)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolveReady({ server, baseUrl: `http://127.0.0.1:${addr.port}` })
    })
  })
}

async function inspectViewportMetrics(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth
    const docOverflowX = Math.max(0, Math.round(document.documentElement.scrollWidth - vw))
    const main = document.querySelector('main')
    const mainOverflowX = main ? Math.max(0, Math.round(main.scrollWidth - main.clientWidth)) : 0

    const isInsideHorizontalScroller = el => {
      let cur = el.parentElement
      while (cur && cur !== document.body) {
        const style = getComputedStyle(cur)
        if ((style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflowX === 'hidden') && cur.scrollWidth > cur.clientWidth + 1) {
          return true
        }
        cur = cur.parentElement
      }
      return false
    }

    const clippedControls = []
    const squishedButtons = []
    const unevenCheckboxes = []
    for (const el of document.querySelectorAll('button, a, input, select')) {
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      if (el.tagName === 'INPUT' && el.type === 'checkbox') {
        const w = Math.round(rect.width)
        const h = Math.round(rect.height)
        if (Math.abs(w - 20) > 1 || Math.abs(h - 20) > 1) {
          unevenCheckboxes.push({
            label: (el.getAttribute('aria-label') || el.closest('label')?.textContent || '').trim().slice(0, 40),
            width: w,
            height: h,
          })
        }
      }
      if (rect.right > vw + 2 && !isInsideHorizontalScroller(el)) {
        clippedControls.push({
          tag: el.tagName.toLowerCase(),
          text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40),
          right: Math.round(rect.right),
          vw,
        })
      }
      if (el.tagName === 'BUTTON') {
        const text = (el.textContent || '').trim()
        if (text.length >= 6 && rect.width < 48 && rect.height > 44) {
          squishedButtons.push({
            text: text.slice(0, 40),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          })
        }
      }
    }
    return { vw, docOverflowX, mainOverflowX, clippedControls, squishedButtons, unevenCheckboxes }
  })
}

async function main() {
  const executablePath = process.env.DESIGN_BROWSER_PATH || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find(existsSync)

  const { server, baseUrl } = await startStaticServer()
  let browser
  const failures = []
  const report = []
  let checkedCount = 0

  if (SAVE_SCREENSHOTS) {
    mkdirSync(screenshotDir, { recursive: true })
  }

  try {
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })

    const viewports = [
      { name: '390x844', width: 390, height: 844, full: true },
      { name: '375x812', width: 375, height: 812, full: false },
    ]

    for (const vp of viewports) {
      const routesForVp = vp.full ? APP_ROUTES : APP_ROUTES.filter(r => NARROW_SPOT_CHECK.has(r.path))
      for (const role of ['admin', 'guest']) {
        const roleRoutes = routesForVp.filter(r => r.role === role)
        if (!roleRoutes.length) continue
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, reducedMotion: 'reduce' })
        const page = await ctx.newPage()
        const harness = await installSampleApp(page, { role })
        const consoleErrors = []
        page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })

        for (const route of roleRoutes) {
          checkedCount++
          const prevErrCount = harness.pageErrors.length
          const prevConsoleCount = consoleErrors.length
          await page.goto(`${baseUrl}${route.path}`, { waitUntil: 'domcontentloaded' })
          await page.locator('main').getByText(route.ready, { exact: false }).first().waitFor({ timeout: 10000 })
          await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))

          const metrics = await inspectViewportMetrics(page)
          const routePageErrors = harness.pageErrors.slice(prevErrCount)
          const routeConsoleErrors = consoleErrors.slice(prevConsoleCount)
          const issues = []
          if (metrics.docOverflowX > 0) issues.push(`docOverflowX=${metrics.docOverflowX}px`)
          if (metrics.mainOverflowX > 0) issues.push(`mainOverflowX=${metrics.mainOverflowX}px`)
          if (metrics.clippedControls.length) issues.push(`clippedControls=${JSON.stringify(metrics.clippedControls.slice(0, 3))}`)
          if (metrics.squishedButtons.length) issues.push(`squishedButtons=${JSON.stringify(metrics.squishedButtons.slice(0, 3))}`)
          if (metrics.unevenCheckboxes.length) issues.push(`unevenCheckboxes=${JSON.stringify(metrics.unevenCheckboxes.slice(0, 3))}`)
          if (routePageErrors.length) issues.push(`pageErrors=${routePageErrors.join('; ')}`)
          if (routeConsoleErrors.length) issues.push(`consoleErrors=${routeConsoleErrors.join('; ')}`)

          if (issues.length) {
            failures.push(`[${vp.name}] ${route.label} (${route.path}, ${role}): ${issues.join(' | ')}`)
          }
          if (SAVE_SCREENSHOTS && vp.full && route.shot) {
            await page.screenshot({ path: resolve(screenshotDir, route.shot), fullPage: false, animations: 'disabled' })
            report.push({ viewport: vp.name, label: route.label, path: route.path, role, issues, screenshot: route.shot })
          }
        }
        await ctx.close()
      }
    }

    // Dedicated 3D Book Binder Front Cover horizontal-text & framing check on mobile (390x844)
    {
      checkedCount++
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
      const page = await ctx.newPage()
      await installSampleApp(page, { role: 'guest' })
      await page.goto(`${baseUrl}/binder-planner`, { waitUntil: 'domcontentloaded' })
      await page.locator('main').getByText('My Binder Plan', { exact: false }).first().waitFor({ timeout: 10000 })
      // Rename to a longer realistic title like "Demo Showcase Binder" to stress-test 3D cover wrapping on phones
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      const settingsDialog = page.getByRole('dialog', { name: 'Binder Settings', exact: true })
      await settingsDialog.getByLabel('Binder title').fill('Demo Showcase Binder')
      await settingsDialog.getByRole('button', { name: 'Close', exact: true }).click()
      // Explicitly switch to 3D Book mode and flip back to Front Cover (spread 0)
      await page.getByRole('button', { name: '3D Book', exact: true }).click()
      await page.getByRole('button', { name: 'Previous spread' }).click()
      await page.getByText('Front Cover', { exact: true }).waitFor({ timeout: 5000 })
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      await page.getByTestId('binder-flipbook').scrollIntoViewIfNeeded()
      const coverMetrics = await page.evaluate(() => {
        const cover = document.querySelector('[aria-label$="front cover"]')
        const heading = cover?.querySelector('.binder-cover-heading')
        const pill = cover?.querySelector('.binder-cover-pill')
        if (!cover || !heading) return { missing: true }
        const cRect = cover.getBoundingClientRect()
        const hRect = heading.getBoundingClientRect()
        const pRect = pill?.getBoundingClientRect()
        const hLineH = parseFloat(getComputedStyle(heading).lineHeight) || 18
        const lines = Math.round(hRect.height / Math.max(1, hLineH))
        return {
          missing: false,
          coverW: Math.round(cRect.width),
          headingW: Math.round(hRect.width),
          headingH: Math.round(hRect.height),
          lines,
          clippedBottom: Math.round(hRect.bottom - cRect.bottom),
          pillH: pRect ? Math.round(pRect.height) : 0,
        }
      })
      const coverIssues = []
      if (coverMetrics.missing) coverIssues.push('frontCoverMissing')
      else {
        if (coverMetrics.lines > 3) coverIssues.push(`coverHeadingTooManyLines=${coverMetrics.lines}`)
        if (coverMetrics.clippedBottom > 2) coverIssues.push(`coverHeadingClippedBottom=${coverMetrics.clippedBottom}px`)
        if (coverMetrics.pillH > 32) coverIssues.push(`coverPillWrappedVertically=${coverMetrics.pillH}px`)
      }
      if (coverIssues.length) {
        failures.push(`[390x844] 3D Binder Front Cover (/binder-planner): ${coverIssues.join(' | ')} (${JSON.stringify(coverMetrics)})`)
      }
      if (SAVE_SCREENSHOTS) {
        await page.screenshot({ path: resolve(screenshotDir, 'app-phone-admin-planner.png'), fullPage: false, animations: 'disabled' })
        report.push({ viewport: '390x844', label: '3D Binder Front Cover', path: '/binder-planner#3d-front-cover', role: 'guest', issues: coverIssues, coverMetrics, screenshot: 'app-phone-admin-planner.png' })
      }
      await ctx.close()
    }

    // Live 9-theme selector & persistence check via real Settings UI
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
      const page = await ctx.newPage()
      const harness = await installSampleApp(page, { role: 'admin' })
      const themeErrors = []
      page.on('console', msg => { if (msg.type() === 'error') themeErrors.push(msg.text()) })
      await page.goto(`${baseUrl}/settings`, { waitUntil: 'domcontentloaded' })
      await page.getByText('Settings', { exact: false }).first().waitFor({ timeout: 10000 })
      const themeNames = [
        ['default', 'Pokémon Red'],
        ['fire', 'Fire'],
        ['water', 'Water'],
        ['grass', 'Grass'],
        ['electric', 'Electric'],
        ['psychic', 'Psychic'],
        ['dragon', 'Dragon'],
        ['dark', 'Dark'],
        ['fairy', 'Fairy'],
      ]
      for (const [id, label] of themeNames) {
        checkedCount++
        await page.getByRole('button', { name: new RegExp(label, 'i') }).click()
        const state = await page.evaluate(() => {
          const rootStyle = getComputedStyle(document.documentElement)
          return {
            attr: document.documentElement.getAttribute('data-theme') || 'default',
            stored: localStorage.getItem('theme') || 'default',
            brand: rootStyle.getPropertyValue('--color-brand-red').trim(),
            contrast: rootStyle.getPropertyValue('--color-brand-contrast').trim(),
          }
        })
        if (state.attr !== id || state.stored !== id || !state.brand || !state.contrast) {
          failures.push(`[9-theme] ${id}: unexpected theme state ${JSON.stringify(state)}`)
        }
      }
      if (harness.pageErrors.length || themeErrors.length) {
        failures.push(`[9-theme] errors: ${[...harness.pageErrors, ...themeErrors].join('; ')}`)
      }
      await ctx.close()
    }

    // Audit standalone design-reference.html at 320px and 390px
    if (existsSync(designRefPath)) {
      for (const width of [320, 390]) {
        checkedCount++
        const ctx = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: 'reduce' })
        const page = await ctx.newPage()
        const errors = []
        page.on('pageerror', err => errors.push(err.message))
        await page.goto(pathToFileURL(designRefPath).href + '?role=admin&section=showcase', { waitUntil: 'load' })
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
        const refMetrics = await page.evaluate(() => {
          const vw = window.innerWidth
          const overflowX = Math.max(0, Math.round(document.documentElement.scrollWidth - vw))
          const topbarBottom = Math.round(document.querySelector('.ref-topbar')?.getBoundingClientRect().bottom || 0)
          const countRect = document.querySelector('#reference-count')?.getBoundingClientRect()
          const countClipped = countRect ? Math.max(0, Math.round(countRect.right - vw)) : 0
          return { overflowX, topbarBottom, countClipped }
        })
        const issues = []
        if (refMetrics.overflowX > 0) issues.push(`overflowX=${refMetrics.overflowX}px`)
        if (refMetrics.topbarBottom > 120) issues.push(`fixedChromeHeight=${refMetrics.topbarBottom}px (>120px)`)
        if (refMetrics.countClipped > 2) issues.push(`countClipped=${refMetrics.countClipped}px`)
        if (errors.length) issues.push(`pageErrors=${errors.join('; ')}`)
        if (issues.length) {
          failures.push(`[${width}x844] design-reference.html: ${issues.join(' | ')}`)
        }
        if (SAVE_SCREENSHOTS && width === 390) {
          for (const [sec, shot] of [
            ['showcase', 'design-ref-phone-combined.png'],
            ['pages', 'design-ref-phone-pages.png'],
            ['windows', 'design-ref-phone-windows.png'],
            ['basics', 'design-ref-phone-basics.png'],
          ]) {
            await page.goto(pathToFileURL(designRefPath).href + `?role=admin&section=${sec}`, { waitUntil: 'load' })
            await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
            await page.screenshot({ path: resolve(screenshotDir, shot), fullPage: false, animations: 'disabled' })
          }
        }
        await ctx.close()
      }
    }

    if (SAVE_SCREENSHOTS) {
      writeFileSync(resolve(screenshotDir, 'audit-report.json'), JSON.stringify({ generatedAt: new Date().toISOString(), checkedCount, failures, report }, null, 2))
    }

    if (failures.length) {
      console.error(`Mobile layout audit FAILED (${failures.length} issue(s) across ${checkedCount} checks):`)
      for (const line of failures) console.error('  ✗ ' + line)
      process.exitCode = 1
    } else {
      console.log(`Mobile layout audit PASSED (${checkedCount} mobile viewport checks: 0 overflow, 0 clipped controls, 0 squished buttons, 0 errors).`)
    }
  } finally {
    if (browser) await browser.close()
    server.closeAllConnections?.()
    await new Promise(done => server.close(() => done()))
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
