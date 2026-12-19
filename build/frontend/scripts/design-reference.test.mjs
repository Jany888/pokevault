import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { chromium } from 'playwright'
import { assignIds, classifyModuleVisibility, extractModule, routeInventory } from './design-reference/model.mjs'

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(frontend, '../..')
const output = resolve(root, 'build/docs/design-reference.html')
const index = JSON.parse(readFileSync(resolve(root, 'build/docs/design-reference.index.json'), 'utf8'))
const registry = JSON.parse(readFileSync(resolve(root, '.github/design-reference/ids.json'), 'utf8'))

test('source IDs survive line shifts, style edits, and inserted duplicate-label controls', () => {
  const first = extractModule('Example.jsx', 'export default function Example() { return <div><button className="old">Save</button><input aria-label="Name" /></div> }')
  const prior = assignIds([first])
  const save = first.elements.find(element => element.tag === 'button')
  const input = first.elements.find(element => element.tag === 'input')
  const shifted = extractModule('Example.jsx', '\n\nexport default function Example() { return <div><button className="new">Save</button><input aria-label="Name" /></div> }')
  assignIds([shifted], prior)
  assert.equal(shifted.elements.find(element => element.tag === 'button').id, save.id)
  assert.equal(shifted.elements.find(element => element.tag === 'input').id, input.id)
  const inserted = extractModule('Example.jsx', 'export default function Example() { return <div><button className="inserted">Save</button><button className="old">Save</button><input aria-label="Name" /></div> }')
  const next = assignIds([inserted], prior)
  assert.equal(inserted.elements.filter(element => element.tag === 'button')[1].id, save.id)
  assert.notEqual(inserted.elements.filter(element => element.tag === 'button')[0].id, save.id)
  assert.ok(next.next > prior.next)
  const empty = assignIds([], next)
  assert.ok(empty.entries.every(entry => !entry.active))
  assert.equal(empty.entries.length, next.entries.length)
})

test('known auth branches are classified without guessing data-dependent visibility', () => {
  const module = extractModule('Roles.jsx', 'export default function Roles() { return <div>{user?.role === "admin" && <button>Delete</button>}{!user && <a>Login</a>}{isAvailable && <span>Maybe</span>}</div> }')
  assert.deepEqual(module.elements.find(element => element.label === 'Delete').roles, ['admin'])
  assert.deepEqual(module.elements.find(element => element.label === 'Login').roles, ['guest'])
  assert.deepEqual(module.elements.find(element => element.label === 'Maybe').roles, ['admin', 'guest'])
})

test('extracted previews do not execute handlers, navigate, submit or fetch source images', () => {
  const module = extractModule('Safety.jsx', 'export default () => <form action="https://private.example"><button onClick={() => fetch("/api/delete")}>Delete</button><a href="https://private.example">Link</a><img src="https://private.example/image" /><script>bad</script></form>')
  const markup = module.elements[0].preview.admin
  assert.doesNotMatch(markup, /onClick|https:\/\/|\/api\/delete|<script|action=/i)
  assert.match(markup, /Artwork/)
})

test('index covers every non-test JSX module and retains unique, resolvable IDs', () => {
  function jsxFiles(directory) { return readdirSync(directory, { withFileTypes: true }).flatMap(item => item.isDirectory() ? jsxFiles(resolve(directory, item.name)) : item.name.endsWith('.jsx') && !item.name.includes('.test.') ? [resolve(directory, item.name)] : []) }
  assert.equal(index.modules.length, jsxFiles(resolve(frontend, 'src')).length)
  const elements = index.modules.flatMap(module => module.elements)
  const ids = [...index.fixtures, ...index.modules, ...elements, ...index.tokens].map(item => item.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(registry.entries.filter(entry => entry.active).length, elements.length)
  for (const module of index.modules) assert.ok(existsSync(resolve(frontend, 'src', module.file)))
  for (const fixture of index.fixtures) assert.ok(existsSync(resolve(frontend, fixture.file)))
  assert.ok(index.routes.some(route => route.path === '/settings' && route.roles.length === 1 && route.roles[0] === 'admin'))
  assert.ok(index.routes.some(route => route.path === '/collection' && route.roles.includes('guest')))
  assert.equal(index.themes.length, 9)
})

test('route inventory reads the admin guard and source imports instead of stale docs', () => {
  const routes = routeInventory("const Home = lazy(() => import('./pages/Home')); const Settings = lazy(() => import('./pages/Settings')); export default () => <Routes><Route index element={<Home />} /><Route element={<AdminRoutes />}><Route path='settings' element={<Settings />} /></Route></Routes>")
  assert.deepEqual(routes.find(route => route.path === '/settings').roles, ['admin'])
  assert.deepEqual(routes.find(route => route.path === '/').roles, ['admin', 'guest'])
})

test('guest visibility follows nested imports without treating every lazy route as shared', () => {
  const sources = new Map([
    ['pages/Home.jsx', "import Shared from '../components/Shared'; export default () => <Shared />"],
    ['pages/Settings.jsx', "import Private from '../components/Private'; export default () => <Private />"],
    ['components/Private.jsx', "import Shared from './Shared'; export default () => <Shared />"],
    ['components/Shared.jsx', 'export default () => <button>Shared</button>'],
    ['pages/Legacy.jsx', 'export default () => <div>Old</div>'],
    ['components/Layout.jsx', "import Guarded from './Guarded'; export default () => <div>{user && <Guarded />}</div>"],
    ['components/Guarded.jsx', 'export default () => <button>Admin tool</button>'],
  ])
  const modules = [...sources].map(([file, source]) => extractModule(file, source))
  const routes = [{ file: 'pages/Home.jsx', roles: ['admin', 'guest'] }, { file: 'pages/Settings.jsx', roles: ['admin'] }]
  classifyModuleVisibility(modules, routes, sources)
  assert.equal(modules.find(module => module.file.endsWith('/Private.jsx')).visibility, 'admin-only')
  assert.equal(modules.find(module => module.file.endsWith('/Shared.jsx')).visibility, 'guest-visible')
  assert.equal(modules.find(module => module.file.endsWith('/Legacy.jsx')).visibility, 'unrouted')
  assert.equal(modules.find(module => module.file.endsWith('/Guarded.jsx')).visibility, 'admin-only')
})

const executable = process.env.DESIGN_BROWSER_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)

test('offline scanner: virtual camera, one-card results, batch retakes and all themes', { timeout: 90000 }, async t => {
  let browser
  try { browser = await chromium.launch({ headless: true, ...(executable ? { executablePath: executable } : {}) }) }
  catch (error) { if (!process.env.CI && /Executable doesn't exist/.test(error.message)) { t.skip('Install Playwright Chromium or set DESIGN_BROWSER_PATH'); return } throw error }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const errors = [], requests = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
    await page.goto(pathToFileURL(output).href + '?role=admin&section=windows')
    for (const theme of index.themes) {
      await page.getByLabel('Preview style', { exact: true }).selectOption(theme.id)
      await page.locator('#DS-SCANNER-QUICK').getByRole('button', { name: /^Open scanner window/ }).click()
      await page.getByRole('button', { name: 'Quick scan', exact: true }).click()
      await page.getByRole('button', { name: 'Capture', exact: true }).waitFor({ state: 'visible' })
      await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
      await page.getByRole('button', { name: 'Capture', exact: true }).click()
      await page.getByRole('dialog', { name: 'Recognized card', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Continue scanning', exact: true }).click()
      assert.equal(await page.locator('video').count(), 1)
      await page.getByRole('button', { name: 'Done', exact: true }).click()
      await page.getByRole('button', { name: 'Close', exact: true }).click()
    }
    await page.locator('#DS-SCANNER-BATCH').getByRole('button', { name: /^Open batch review window/ }).click()
    const picker = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Retake photo 2', exact: true }).click()
    await (await picker).setFiles({ name: 'demo.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') })
    await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"] article')].filter(item => item.textContent.includes('Pikachu')).length === 2)
    assert.equal(await page.getByRole('button', { name: 'Retake photo 1', exact: true }).count(), 1)
    assert.deepEqual(errors, [])
    assert.deepEqual(requests, [])
  } finally { await browser.close() }
})

test('standalone browser: combined designs, fixed chrome, real offline windows and both roles/styles', { timeout: 90000 }, async t => {
  let browser
  try { browser = await chromium.launch({ headless: true, ...(executable ? { executablePath: executable } : {}) }) }
  catch (error) { if (!process.env.CI && /Executable doesn't exist/.test(error.message)) { t.skip('Install Playwright Chromium or set DESIGN_BROWSER_PATH'); return } throw error }
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { window.referenceCopiedText = value } } }) })
    const errors = [], externalRequests = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => { if (/^https?:/.test(request.url())) externalRequests.push(request.url()) })
    await page.goto(pathToFileURL(output).href, { waitUntil: 'load' })
    await page.getByRole('heading', { name: 'Your UI, in one place.' }).waitFor()
    assert.equal(await page.locator('#reference-section-title').textContent(), 'Combined designs')
    assert.equal(await page.getByRole('button', { name: /Raw JSX elements/ }).isVisible(), false)
    const combinedCount = Math.min(24, index.fixtures.filter(item => item.reviewGroup === 'combined').length)
    for (const role of ['admin', 'guest']) {
      await page.getByRole('button', { name: role === 'admin' ? 'Admin view' : 'Guest view', exact: true }).click()
      const colors = new Set()
      for (const theme of index.themes) {
        await page.getByLabel('Preview style', { exact: true }).selectOption(theme.id)
        colors.add(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-brand-red').trim()))
        assert.equal(await page.locator('#reference-results > .ref-design').count(), combinedCount)
        const borders = await page.locator('#DS-CARD-OWNERSHIP-STATES .checklist-card').evaluateAll(cards => cards.map(card => getComputedStyle(card).borderTopColor))
        assert.deepEqual(borders, ['rgba(239, 68, 68, 0.6)', 'rgba(249, 115, 22, 0.6)', 'rgba(34, 197, 94, 0.6)'])
      }
      assert.equal(colors.size, index.themes.length)
    }
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => scrollTo(0, 900))
      const chrome = await page.evaluate(() => ({ sidebar: document.querySelector('.ref-sidebar').getBoundingClientRect().top, topbar: document.querySelector('.ref-topbar').getBoundingClientRect().top, guest: document.querySelector('[data-role="guest"]').getBoundingClientRect().bottom, scroll: scrollY, overflow: document.documentElement.scrollWidth > innerWidth }))
      assert.equal(chrome.sidebar, 0, `sidebar lost at ${width}px`)
      assert.equal(chrome.topbar, width <= 700 ? 52 : 0, `topbar lost at ${width}px`)
      assert.ok(chrome.scroll > 0)
      assert.ok(chrome.guest > 0 && chrome.guest < 120, `fixed chrome too tall at ${width}px (${chrome.guest}px)`)
      assert.equal(chrome.overflow, false, `horizontal overflow at ${width}px`)
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: 'Admin view', exact: true }).click()
    await page.getByRole('button', { name: /Card windows/ }).click()
    await page.locator('#DS-WINDOW-VARIANT-PICKER').getByRole('button', { name: /Open variants window/ }).click()
    const adminDialog = page.getByRole('dialog', { name: 'Choose Pikachu variants', exact: true })
    await adminDialog.waitFor()
    assert.equal(await adminDialog.getByRole('group', { name: 'Holo variant', exact: true }).isVisible(), true)
    await adminDialog.getByRole('button', { name: 'Include Reverse Holo', exact: true }).click()
    assert.equal(await adminDialog.getByRole('button', { name: 'Include Reverse Holo', exact: true }).getAttribute('aria-pressed'), 'true')
    await adminDialog.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
    assert.match(await page.locator('#reference-toast').textContent(), /preview only/i)
    await adminDialog.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Guest view', exact: true }).click()
    assert.equal(await page.locator('#DS-WINDOW-VARIANT-PICKER .ref-visibility-tag[data-visibility="admin-only"]').count(), 1)
    assert.equal(await page.locator('#DS-WINDOW-VARIANT-PICKER [data-demo-window]').count(), 0)
    await page.locator('#DS-WINDOW-CARD-DETAILS').getByRole('button', { name: /Open card details window/ }).click()
    const guestDialog = page.getByRole('dialog', { name: 'Pikachu', exact: true })
    await guestDialog.waitFor()
    await guestDialog.getByRole('combobox', { name: /Card variant/ }).selectOption('reverse')
    assert.equal(await guestDialog.getByRole('combobox', { name: /Card variant/ }).inputValue(), 'reverse')
    assert.equal(await guestDialog.getByRole('button', { name: 'Add Selected Variants', exact: true }).count(), 0)
    await guestDialog.getByRole('button', { name: 'Close', exact: true }).focus()
    await page.keyboard.press('Escape')
    await guestDialog.waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 390, height: 900 })
    await page.locator('#DS-WINDOW-CARD-DETAILS').getByRole('button', { name: /Open card details window/ }).click()
    await guestDialog.waitFor()
    const sheet = await guestDialog.boundingBox()
    assert.ok(sheet.height <= 900 * 0.85 + 1 && sheet.width <= 390, 'mobile details should use the existing bounded bottom sheet')
    await guestDialog.getByRole('combobox', { name: /Card variant/ }).selectOption('holo')
    await guestDialog.getByRole('button', { name: 'Close', exact: true }).focus()
    await page.keyboard.press('Escape')
    await guestDialog.waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: /Modules & views/ }).click()
    await page.getByRole('searchbox', { name: 'Search design reference' }).fill('pages/Settings.jsx')
    assert.equal(await page.locator('#reference-results > .ref-design').count(), 1)
    assert.match(await page.locator('#reference-results .ref-visibility-tag').textContent(), /not visible to guests/)
    await page.getByRole('button', { name: 'Browse elements →', exact: true }).click()
    assert.match(await page.locator('#reference-section-title').textContent(), /Every source element/)
    await page.getByRole('searchbox', { name: 'Search design reference' }).fill('')
    await page.getByRole('button', { name: /Basic elements/ }).click()
    await page.getByRole('button', { name: 'Copy DS-BTN-PRIMARY', exact: true }).click()
    assert.equal(await page.evaluate(() => window.referenceCopiedText), 'DS-BTN-PRIMARY')
    await page.locator('[data-inspect="DS-BTN-PRIMARY"]').first().click()
    await page.getByRole('button', { name: 'Copy agent reference', exact: true }).click()
    assert.match(await page.evaluate(() => window.referenceCopiedText), /DS-BTN-PRIMARY[\s\S]*src\/index.css[\s\S]*guest/)
    await page.keyboard.press('Escape')
    const sourceControl = index.modules.find(module => module.file === 'components/ui/OwnershipButton.jsx').elements.find(element => element.tag === 'button')
    const deepLink = new URL(pathToFileURL(output)); deepLink.search = '?role=guest&theme=water'; deepLink.hash = sourceControl.id
    await page.goto(deepLink.href, { waitUntil: 'load' })
    assert.equal(await page.locator('#reference-detail').isVisible(), true)
    assert.match(await page.locator('#reference-detail .ref-source').getAttribute('href'), /OwnershipButton\.jsx#L/)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /Colors & styles/ }).click()
    await page.locator('[data-inspect="TOKEN-color-brand-red"]').click()
    await page.getByRole('button', { name: 'Copy direct link', exact: true }).click()
    assert.match(await page.evaluate(() => window.referenceCopiedText), /role=guest&theme=water&section=tokens#TOKEN-color-brand-red/)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /Combined designs/ }).click()
    await page.getByRole('searchbox', { name: 'Search design reference' }).fill('does-not-exist-demo-xyz')
    assert.equal(await page.getByRole('heading', { name: 'No matching designs' }).isVisible(), true)
    await page.getByRole('searchbox', { name: 'Search design reference' }).fill('')
    const duplicateIds = await page.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map(node => node.id); return ids.filter((id, i) => ids.indexOf(id) !== i) })
    assert.deepEqual(duplicateIds, [])
    assert.deepEqual(errors, [])
    assert.equal(await page.locator('[data-reference-render-error]').count(), 0)
    assert.deepEqual(externalRequests, [])
    if (process.env.DESIGN_SCREENSHOT_PATH) { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: process.env.DESIGN_SCREENSHOT_PATH, fullPage: false }) }
    await page.close()
  } finally { await browser.close() }
})

test('interactive pages and controls: Home tiles, binders/decks, custom entries, add cards and settings stay local', { timeout: 90000 }, async t => {
  let browser
  try { browser = await chromium.launch({ headless: true, ...(executable ? { executablePath: executable } : {}) }) }
  catch (error) { if (!process.env.CI && /Executable doesn't exist/.test(error.message)) { t.skip('Install Playwright Chromium or set DESIGN_BROWSER_PATH'); return } throw error }
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
    const errors = [], requests = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('request', request => { if (/^https?:/.test(request.url()) || /\/api\//.test(request.url())) requests.push(request.url()) })
    await page.goto(pathToFileURL(output).href, { waitUntil: 'load' })
    const ownership = page.locator('#DS-CARD-OWNERSHIP-STATES .checklist-card').first()
    const ownedCopies = ownership.getByRole('spinbutton', { name: 'missing owned copies', exact: true })
    await ownedCopies.fill('3'); await ownedCopies.press('Enter')
    await ownership.locator('xpath=self::*[@data-ownership="owned"]').waitFor()
    await page.getByRole('button', { name: /Basic elements/ }).click()
    const quantity = page.locator('#DS-INPUT-QUANTITY')
    await quantity.getByRole('button', { name: 'Increase Demo quantity', exact: true }).click()
    assert.equal(await quantity.getByRole('spinbutton', { name: 'Demo quantity', exact: true }).inputValue(), '3')
    await page.locator('#DS-BTN-SELECTION').getByRole('button', { name: 'Select', exact: true }).click()
    assert.equal(await page.locator('#DS-BTN-SELECTION').getByRole('button', { name: 'Select', exact: true }).getAttribute('aria-pressed'), 'true')
    await page.getByRole('button', { name: /Pages & flows/ }).click()
    assert.ok(await page.locator('#reference-results > .ref-design').count() >= 19, 'Pages & flows should include all active pages')
    await page.locator('.ref-topbar').getByRole('button', { name: '390px', exact: true }).click()
    assert.equal(await page.evaluate(() => document.body.dataset.previewViewport), 'phone')
    const phonePreviewWidth = await page.locator('#DS-VIEW-HOME .ref-page-preview').evaluate(el => el.getBoundingClientRect().width)
    assert.ok(phonePreviewWidth <= 392, `phone viewport frame should cap width near 390px, got ${phonePreviewWidth}`)
    await page.locator('.ref-topbar').getByRole('button', { name: 'Desktop', exact: true }).click()
    const home = page.locator('#DS-VIEW-HOME [data-reference-page]')
    for (const label of ['Binders', 'Decks', 'Custom Entries', 'Collections', 'Saved views', 'Shopping cart']) await home.getByRole('button', { name: label, exact: true }).waitFor()
    await page.locator('#DS-VIEW-HOME').getByRole('button', { name: 'Open page demo ↗', exact: true }).click()
    await page.locator('.ref-full-page').getByRole('button', { name: 'Decks', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Close page preview ×', exact: true }).click()
    await home.getByRole('button', { name: 'Binders', exact: true }).click()
    await home.getByRole('heading', { name: 'Binders', exact: true }).waitFor()
    assert.equal(await home.getAttribute('data-demo-route'), '/binders')
    const binders = page.locator('#DS-VIEW-BINDERS [data-reference-page]')
    await binders.getByRole('button', { name: 'Show Trade binder to guests', exact: true }).click()
    await binders.getByRole('button', { name: 'Hide Trade binder from guests', exact: true }).waitFor()
    await binders.getByRole('button', { name: 'New Binder', exact: true }).click()
    let dialog = page.getByRole('dialog', { name: 'New Binder', exact: true })
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Preview binder')
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await binders.getByRole('heading', { name: 'Preview binder', exact: true }).waitFor()
    await home.getByRole('heading', { name: 'Preview binder', exact: true }).waitFor()
    const decks = page.locator('#DS-VIEW-DECKS [data-reference-page]')
    await decks.getByRole('heading', { name: 'Lightning deck', exact: true }).waitFor()
    await decks.getByRole('button', { name: 'New Deck', exact: true }).click()
    dialog = page.getByRole('dialog', { name: 'New Deck', exact: true })
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Preview deck')
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await decks.getByRole('heading', { name: 'Preview deck', exact: true }).waitFor()
    const custom = page.locator('#DS-VIEW-CUSTOM-ENTRIES [data-reference-page]')
    await custom.getByRole('button', { name: 'New Custom Variant', exact: true }).click()
    dialog = page.getByRole('dialog', { name: 'Select Database Card', exact: true })
    await dialog.getByRole('button', { name: 'View Pikachu variants', exact: true }).click()
    dialog = page.getByRole('dialog', { name: 'New Custom Variant', exact: true })
    await dialog.getByRole('textbox', { name: 'Variant name', exact: true }).fill('Silver preview')
    await dialog.getByRole('spinbutton').fill('4.5')
    await dialog.getByRole('button', { name: 'Save Custom Variant', exact: true }).click()
    await custom.getByRole('heading', { name: 'Pikachu · Silver preview', exact: true }).waitFor()
    await binders.getByRole('button', { name: 'Favorite cards', exact: true }).click()
    await binders.getByRole('button', { name: 'Add Cards', exact: true }).click()
    dialog = page.getByRole('dialog', { name: 'Add Cards', exact: true })
    await dialog.getByRole('button', { name: /Eevee:.*variants/ }).click()
    dialog = page.getByRole('dialog', { name: 'Choose Eevee variants', exact: true })
    await dialog.getByRole('button', { name: 'Include Normal', exact: true }).click()
    await dialog.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('dialog', { name: 'Add Cards', exact: true }).getByRole('button', { name: 'Close', exact: true }).click()
    await binders.getByRole('button', { name: 'View Eevee Normal card details', exact: true }).waitFor()
    const settings = page.locator('#DS-VIEW-SETTINGS [data-reference-page]')
    await settings.getByRole('button', { name: 'Prefer my card photos', exact: true }).click()
    await settings.getByRole('button', { name: 'Prefer my card photos', exact: true, pressed: true }).waitFor()
    for (const tab of ['Scanner', 'Data & Sync', 'Schedules', 'Pricing', 'Card images', 'Cart history', 'Notifications', 'Account', 'General']) await settings.getByRole('button', { name: tab, exact: true }).click()
    await settings.getByRole('button', { name: /Water$/ }).click()
    assert.equal(await page.getByLabel('Preview style', { exact: true }).inputValue(), 'water')
    await page.getByRole('button', { name: 'Guest view', exact: true }).click()
    await home.getByRole('button', { name: 'Binders', exact: true }).waitFor()
    assert.equal(await home.getByRole('button', { name: 'Decks', exact: true }).count(), 0)
    assert.equal(await binders.getByRole('button', { name: 'New Binder', exact: true }).count(), 0)
    await binders.getByRole('heading', { name: 'Trade binder', exact: true }).waitFor()
    assert.equal(await binders.getByRole('heading', { name: 'Preview binder', exact: true }).count(), 0)
    assert.equal(await page.locator('#DS-VIEW-SETTINGS [data-reference-page]').count(), 0)
    await page.reload({ waitUntil: 'load' })
    await page.getByRole('button', { name: 'Admin view', exact: true }).click()
    await page.getByRole('button', { name: /Pages & flows/ }).click()
    await binders.getByRole('heading', { name: 'Favorite cards', exact: true }).waitFor()
    assert.equal(await binders.getByRole('heading', { name: 'Preview binder', exact: true }).count(), 0)
    assert.equal(await page.locator('[data-reference-render-error]').count(), 0)
    const duplicateIds = await page.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map(element => element.id); return ids.filter((id, i) => ids.indexOf(id) !== i) })
    assert.deepEqual(duplicateIds, [])
    assert.deepEqual(requests, [])
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})

test('role comparison stays on the same canvas, document position, route and nested scroll', { timeout: 90000 }, async t => {
  let browser
  try { browser = await chromium.launch({ headless: true, ...(executable ? { executablePath: executable } : {}) }) }
  catch (error) { if (!process.env.CI && /Executable doesn't exist/.test(error.message)) { t.skip('Install Playwright Chromium or set DESIGN_BROWSER_PATH'); return } throw error }
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const switchMain = role => page.locator('.ref-topbar').getByRole('button', { name: role === 'admin' ? 'Admin view' : 'Guest view', exact: true }).click()
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      await page.goto(pathToFileURL(output).href + '?role=guest&theme=default&section=windows', { waitUntil: 'load' })
      await page.evaluate(() => document.fonts.ready)
      const target = page.locator('#DS-WINDOW-VARIANT-PICKER')
      await target.scrollIntoViewIfNeeded()
      const metrics = () => target.evaluate(element => ({ y: scrollY, top: element.getBoundingClientRect().top, height: element.getBoundingClientRect().height }))
      const initial = await metrics()
      await page.evaluate(() => { window.comparedCanvas = document.getElementById('DS-WINDOW-VARIANT-PICKER') })
      for (const role of ['admin', 'guest', 'admin']) {
        await switchMain(role); await settle()
        const current = await metrics()
        assert.ok(Math.abs(current.y - initial.y) <= 1, `document jumped at ${width}px / ${role}`)
        assert.ok(Math.abs(current.top - initial.top) <= 1, `review target moved at ${width}px / ${role}`)
        assert.ok(Math.abs(current.height - initial.height) <= 1, `review canvas collapsed at ${width}px / ${role}`)
        assert.equal(await page.evaluate(() => window.comparedCanvas === document.getElementById('DS-WINDOW-VARIANT-PICKER')), true)
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: /Basic elements/ }).click()
    const quantity = page.locator('#DS-INPUT-QUANTITY').getByRole('spinbutton', { name: 'Demo quantity', exact: true })
    await quantity.fill('7'); await quantity.press('Enter')
    await switchMain('guest'); await settle()
    assert.equal(await quantity.inputValue(), '7')
    assert.equal(await quantity.isDisabled(), true)
    await switchMain('admin'); await settle()
    assert.equal(await quantity.inputValue(), '7')
    await page.getByRole('button', { name: /Pages & flows/ }).click()
    assert.ok(await page.locator('#reference-results > .ref-design').count() >= 19, 'Pages & flows should include all active pages')
    await page.locator('.ref-topbar').getByRole('button', { name: '390px', exact: true }).click()
    assert.equal(await page.evaluate(() => document.body.dataset.previewViewport), 'phone')
    const phonePreviewWidth = await page.locator('#DS-VIEW-HOME .ref-page-preview').evaluate(el => el.getBoundingClientRect().width)
    assert.ok(phonePreviewWidth <= 392, `phone viewport frame should cap width near 390px, got ${phonePreviewWidth}`)
    await page.locator('.ref-topbar').getByRole('button', { name: 'Desktop', exact: true }).click()
    const home = page.locator('#DS-VIEW-HOME [data-reference-page]')
    await home.getByRole('button', { name: 'Binders', exact: true }).click()
    await home.getByRole('button', { name: 'Favorite cards', exact: true }).click()
    const scroller = home.locator('.ref-page-content')
    await scroller.evaluate(element => { element.scrollTop = 180 })
    const previousScroll = await scroller.evaluate(element => element.scrollTop)
    const previousY = await page.evaluate(() => scrollY)
    await switchMain('guest'); await settle()
    assert.equal(await home.getAttribute('data-demo-route'), '/binders/1')
    assert.ok(Math.abs(await scroller.evaluate(element => element.scrollTop) - previousScroll) <= 1)
    assert.ok(Math.abs(await page.evaluate(() => scrollY) - previousY) <= 1)
    await switchMain('admin'); await settle()
    await page.locator('#DS-VIEW-HOME').getByRole('button', { name: /Open page demo/ }).click()
    const full = page.locator('.ref-full-page')
    await full.getByRole('button', { name: 'Home', exact: true }).click()
    await full.getByRole('button', { name: 'Decks', exact: true }).waitFor()
    await full.evaluate(element => { element.scrollTop = 200 })
    const fullTop = await full.evaluate(element => element.scrollTop)
    await full.getByRole('button', { name: 'Guest view', exact: true }).click(); await settle()
    assert.equal(await full.locator('[data-reference-page]').getAttribute('data-demo-route'), '/')
    assert.ok(Math.abs(await full.evaluate(element => element.scrollTop) - fullTop) <= 1)
    await full.getByRole('button', { name: 'Admin view', exact: true }).click(); await settle()
    assert.equal(await full.locator('[data-reference-page]').getAttribute('data-demo-route'), '/')
    assert.ok(Math.abs(await full.evaluate(element => element.scrollTop) - fullTop) <= 1)
    assert.equal(await page.locator('[data-reference-render-error]').count(), 0)
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})

test('phone viewport: Binder Planner and Add Cards windows render cleanly with uniform +- button sizes', { skip: !executable }, async () => {
  const browser = await chromium.launch({ executablePath: executable, headless: true })
  const errors = []
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(pathToFileURL(output).href)
    await page.getByRole('button', { name: /Card windows/ }).click()
    await page.locator('#DS-WINDOW-BINDER-PLANNER').getByRole('button', { name: /Open binder planner window/i }).click()
    await page.getByTestId('binder-flat-spread').waitFor()
    await page.getByRole('button', { name: '3D Book', exact: true }).click()
    await page.getByTestId('binder-flipbook').waitFor()
    await page.getByRole('button', { name: /Close preview/ }).click()

    // Open DS-WINDOW-ADD-CARDS on phone, open Variant Picker, include Normal, and verify +- button uniformity
    await page.locator('#DS-WINDOW-ADD-CARDS').getByRole('button', { name: /Open add cards window/i }).click()
    const addDialog = page.getByRole('dialog', { name: 'Add Cards', exact: true })
    await addDialog.getByRole('button', { name: /Eevee:.*variants/ }).click()
    const variantDialog = page.getByRole('dialog', { name: 'Choose Eevee variants', exact: true })
    await variantDialog.getByRole('button', { name: 'Include Normal', exact: true }).click()
    const variantInputs = variantDialog.locator('.quantity-input')
    await variantInputs.first().waitFor()
    const count = await variantInputs.count()
    assert.ok(count >= 2, `expected at least 2 quantity inputs in Variant Picker, got ${count}`)
    const heights = []
    for (let i = 0; i < count; i++) {
      const box = await variantInputs.nth(i).boundingBox()
      const btns = variantInputs.nth(i).locator('button')
      const minus = await btns.nth(0).boundingBox()
      const plus = await btns.nth(1).boundingBox()
      assert.ok(box && minus && plus)
      heights.push(box.height)
      assert.ok(Math.abs(minus.width - plus.width) <= 1, `variant minus/plus width mismatch: ${minus.width} vs ${plus.width}`)
      assert.ok(Math.abs(minus.height - plus.height) <= 1, `variant minus/plus height mismatch: ${minus.height} vs ${plus.height}`)
    }
    assert.ok(Math.abs(heights[0] - heights[1]) <= 1, `Copies vs Owned control height mismatch: ${heights[0]} vs ${heights[1]}`)
    assert.equal(await page.locator('[data-reference-render-error]').count(), 0)
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})
