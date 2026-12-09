import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const user = { id: 1, username: 'admin', role: 'admin', must_change_password: false }
const contacts = { discord: { value: 'trainer.name', visible: false }, email: { value: 'private@example.com', visible: false }, instagram: { value: 'trainer', visible: false } }
const card = { id: 'card_en', name: 'Ninetales', number: '8', lang: 'en', set_ref: { id: 'set_en', name: 'Dragon Frontiers' } }

async function fixture(page, { admin = true } = {}) {
  const state = { currentUser: { ...user }, settings: { language: 'en', currency: 'EUR', debug_mode: 'false' }, contacts: structuredClone(contacts), requests: [], writes: [], review: 'review', history: [], downloadError: false, backupError: false }
  if (admin) await page.addInitScript(user => { localStorage.setItem('token', 'settings-admin'); localStorage.setItem('user', JSON.stringify(user)) }, user)
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method()
    state.requests.push(path)
    if (method !== 'GET') state.writes.push({ path, method })
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: state.currentUser })
    if (path === '/api/auth/me/username') {
      state.currentUser.username = request.postDataJSON().username
      return route.fulfill({ json: state.currentUser })
    }
    if (path === '/api/auth/me/avatar') {
      state.currentUser.avatar_id = request.postDataJSON().avatar_id
      return route.fulfill({ json: state.currentUser })
    }
    if (path === '/api/settings/') {
      if (method === 'PUT') Object.assign(state.settings, request.postDataJSON())
      return route.fulfill({ json: state.settings })
    }
    if (path === '/api/settings/public-pricing') return route.fulfill({ json: { currency: 'EUR' } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/settings/scanner/mode') {
      if (method === 'PUT') Object.assign(state.settings, { scanner_enabled: 'true', scanner_engine: request.postDataJSON().engine })
      return route.fulfill({ json: { engine: state.settings.scanner_engine || 'ai', enabled: state.settings.scanner_enabled === 'true', engines: ['ai', 'image_hash'], language: 'en', languages: ['en'], minimum_match: 75, recommended_minimum_match: 75 } })
    }
    if (path === '/api/settings/scanner/image-hash/status') return route.fulfill({ json: { available: true, opencv_available: true, status: 'idle', indexed_cards: 123, indexed_images: 140, current: 0, total: 0, languages: ['en'] } })
    if (path === '/api/catalogue-transfer/exports') { state.exportPolls = 0; return route.fulfill({ json: { id: 'export-job', status: 'queued', percent: 0, phase: 'Queued' } }) }
    if (path === '/api/catalogue-transfer/exports/export-job') return route.fulfill({ json: state.downloadError ? { id: 'export-job', status: 'failed', error: 'Could not export catalogue' } : { id: 'export-job', status: ++state.exportPolls > 1 ? 'ready' : 'running', phase: 'cards', percent: 50, current: 500, total: 1000, bytes: 100 } })
    if (path === '/api/catalogue-transfer/exports/export-job/download') return route.fulfill({ contentType: 'application/vnd.sqlite3', body: Buffer.from('SQLite format 3\0catalogue') })
    if (path === '/api/settings/scanner') return route.fulfill({ json: { provider: 'gemini', model: 'gemini-flash-latest', status: 'ready', request_timeout_seconds: 30, providers: [{ id: 'gemini', label: 'Gemini', models: ['gemini-flash-latest'], selected_model: 'gemini-flash-latest', default_model: 'gemini-flash-latest', requires_api_key: true, api_key_configured: true }] } })
    if (path === '/api/settings/contacts') {
      if (method === 'PUT') state.contacts = request.postDataJSON()
      return route.fulfill({ json: state.contacts })
    }
    if (path === '/api/settings/public-contacts') return route.fulfill({ json: { contacts: Object.entries(state.contacts).filter(([, item]) => item.visible && item.value).map(([kind, item]) => ({ kind, value: item.value, href: kind === 'email' ? `mailto:${item.value}` : kind === 'instagram' ? `https://www.instagram.com/${item.value}/` : null })) } })
    if (path === '/api/pokedex/visibility') return route.fulfill({ json: { is_public: false } })
    if (path === '/api/cart') return route.fulfill({ json: { items: [], revision: 0 } })
    if (path === '/api/checklists/summary') return route.fulfill({ json: { total_value: 0 } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, jobs: { queue: [] } } })
    if (path === '/api/catalogue-transfer/download') return state.downloadError ? route.fulfill({ status: 500, json: { detail: 'Could not export catalogue' } }) : route.fulfill({ contentType: 'application/vnd.sqlite3', body: Buffer.from('SQLite format 3\0catalogue') })
    if (path === '/api/catalogue-transfer/import') return route.fulfill({ json: { imported: { cards: 123, card_variants: 200 }, message: 'Imported' } })
    if (path === '/api/export/checklists.csv') return route.fulfill({ contentType: 'text/csv', body: 'List,Required copies,Owned copies\nBinder,2,1' })
    if (path === '/api/backup/download') return state.backupError ? route.fulfill({ status: 500, json: { detail: 'Could not create SQLite backup' } }) : route.fulfill({ contentType: 'application/vnd.sqlite3', body: Buffer.from('SQLite format 3\0backup') })
    if (path === '/api/backup/restore') return route.fulfill({ json: { restart_required: true, message: 'Restart the container to apply the restore.' } })
    if (path === '/api/backup/clear-image-cache') return route.fulfill({ json: { deleted: 3 } })
    if (path === '/api/settings/debug-event') return route.fulfill({ json: { recorded: true } })
    if (path === '/api/variant-artwork/options') return route.fulfill({ json: { sets: [] } })
    if (path === '/api/variant-artwork/reviews') return route.fulfill({ json: { items: state.review === 'review' ? [{ card, variant_id: 1, variant: 'Reverse Holo', variant_key: 'reverse holo', status: 'review', reason: 'Check image' }] : [], total: state.review === 'review' ? 1 : 0, counts: { review: state.review === 'review' ? 1 : 0 }, page_size: 20 } })
    if (path === '/api/variant-artwork/reviews/1') {
      state.review = 'dismissed'
      state.history.unshift({ id: 'change-1', card_id: card.id, card_name: card.name, number: '8', variant: 'Reverse Holo', variant_id: 1, action: 'Confirm current image', created_at: '2026-11-21T12:00:00Z', images: { manual: true, downloaded: false } })
      return route.fulfill({ json: {} })
    }
    if (path === '/api/variant-artwork/history') return route.fulfill({ json: { items: state.history, total: state.history.length, page_size: 20 } })
    if (path === '/api/variant-artwork/history/change-1/restore') { state.review = 'review'; return route.fulfill({ json: { restored: true } }) }
    if (path.startsWith('/api/images/') || path.includes('/history/change-1/image/')) return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) })
    return route.fulfill({ json: {} })
  })
  return state
}

async function syncTab(page) {
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
}

test('Settings exposes disk image downloads with progress and independent retry controls', async ({ page }) => {
  await fixture(page)
  const queued = []
  await page.route(url => url.pathname === '/api/sync/jobs', async route => {
    queued.push(route.request().postDataJSON())
    await route.fulfill({ json: { status: 'queued', job_id: 'images' } })
  })
  await page.route(url => url.pathname === '/api/sync/status', route => route.fulfill({ json: {
    jobs: { queue: [], active: { id: 'images', kind: 'catalogue_images', current: 40, total: 100, downloaded: 12, cached: 25, copied: 2, failed: 1, message: 'Images on disk' } },
  } }))
  await syncTab(page)
  await expect(page.getByText('12 downloaded · 25 already on disk · 2 copied from database · 1 unavailable', { exact: true })).toBeVisible()
  await page.getByRole('combobox', { name: 'Sync data type' }).selectOption('catalogue_images')
  await page.getByRole('button', { name: 'Fetch / update selected data', exact: true }).click()
  await expect.poll(() => queued.length).toBe(1)
  expect(queued[0]).toMatchObject({ kind: 'catalogue_images', replace: false })
})

test('Trainer settings lead Account and save the username and avatar across reloads', async ({ page }) => {
  const state = await fixture(page)
  await page.route('https://raw.githubusercontent.com/PokeAPI/sprites/**', route => route.fulfill({
    contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)),
  }))
  await page.goto('/settings')
  await expect(page.getByRole('button', { name: 'Edit username', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Choose Pokemon Avatar', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  const trainer = page.getByRole('region', { name: 'Trainer', exact: true })
  const password = page.getByRole('button', { name: 'Change Password', exact: true })
  expect((await trainer.boundingBox()).y).toBeLessThan((await password.boundingBox()).y)
  await expect(trainer).toContainText('Your display and login name.')
  await trainer.getByRole('button', { name: 'Edit username', exact: true }).click()
  await trainer.getByRole('textbox', { name: 'Username', exact: true }).fill('new-trainer')
  await trainer.getByRole('button', { name: 'Save username', exact: true }).click()
  await expect(trainer.getByRole('button', { name: 'Edit username', exact: true })).toHaveText('new-trainer')
  expect(state.currentUser.username).toBe('new-trainer')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('user')).username)).toBe('new-trainer')
  await trainer.getByRole('button', { name: 'Choose Pokemon Avatar', exact: true }).click()
  await page.getByRole('dialog', { name: 'Choose Pokemon Avatar', exact: true }).getByRole('button', { name: 'Pokemon 25', exact: true }).click()
  await expect(trainer.getByRole('img', { name: 'new-trainer avatar', exact: true })).toHaveAttribute('src', /\/25\.gif$/)
  expect(state.currentUser.avatar_id).toBe(25)
  await page.reload()
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await expect(trainer.getByRole('button', { name: 'Edit username', exact: true })).toHaveText('new-trainer')
  await expect(trainer.getByRole('img', { name: 'new-trainer avatar', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Catalogue sharing explains exclusions, exports options, and imports without replacing personal lists', async ({ page }) => {
  const state = await fixture(page)
  await syncTab(page)
  const panel = page.getByRole('region', { name: 'Share card catalogue', exact: true })
  await panel.getByRole('button', { name: 'Catalogue export help', exact: true }).click()
  await expect(page.getByRole('tooltip')).toContainText('Pokédex preferences')
  await page.keyboard.press('Escape')
  const download = page.waitForEvent('download')
  await panel.getByRole('button', { name: 'Export catalogue', exact: true }).click()
  await expect(panel.getByRole('progressbar', { name: 'Catalogue export progress', exact: true })).toBeVisible()
  expect((await download).suggestedFilename()).toBe('pokevault-catalogue.sqlite3')
  await panel.getByLabel(/Include cached catalogue/).uncheck()
  await panel.getByLabel(/Include my uploaded corrections/).check()
  const request = page.waitForRequest(request => request.url().includes('/catalogue-transfer/exports') && request.method() === 'POST')
  await panel.getByRole('button', { name: 'Export catalogue', exact: true }).click()
  const url = new URL((await request).url())
  expect(url.searchParams.get('include_images')).toBe('false')
  expect(url.searchParams.get('include_uploads')).toBe('true')
  await panel.getByLabel('Card catalogue file').setInputFiles({ name: 'pokevault-catalogue.sqlite3', mimeType: 'application/vnd.sqlite3', buffer: Buffer.from('catalogue') })
  const confirm = page.getByRole('dialog', { name: 'Import card catalogue', exact: true })
  await expect(confirm).toContainText('Pokédex progress are preserved')
  await confirm.getByRole('button', { name: 'Import catalogue', exact: true }).click()
  await expect(page.getByText('123 cards and 200 variants added.', { exact: true })).toBeVisible()
  expect(state.writes.some(item => item.path === '/api/catalogue-transfer/import')).toBe(true)
  expect(state.writes.some(item => item.path === '/api/backup/restore')).toBe(false)
})

test('Settings downloads CSV and backups, confirms cache clearing and stages a backup restore', async ({ page }) => {
  const state = await fixture(page)
  await syncTab(page)
  const csv = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click()
  expect((await csv).suggestedFilename()).toBe('pokevault-lists.csv')
  const backup = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download Backup', exact: true }).click()
  expect((await backup).suggestedFilename()).toBe('pokevault-backup.sqlite3')
  await page.getByRole('button', { name: /^Clear image cache$/i }).click()
  const clear = page.getByRole('dialog', { name: /^Clear image cache$/i })
  await clear.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect.poll(() => state.writes.some(item => item.path === '/api/backup/clear-image-cache')).toBe(true)
  await page.locator('input[type="file"][accept=".sqlite3,.sqlite,.db"]').setInputFiles({ name: 'backup.sqlite3', mimeType: 'application/vnd.sqlite3', buffer: Buffer.from('backup') })
  const restore = page.getByRole('dialog', { name: 'Restore', exact: true })
  await restore.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect.poll(() => state.writes.some(item => item.path === '/api/backup/restore')).toBe(true)
  await expect(page.getByText('Backup staged. Restart the container to apply it.', { exact: true })).toBeVisible()
})

test('Failed catalogue and backup downloads show actionable errors and re-enable buttons', async ({ page }) => {
  const state = await fixture(page)
  state.downloadError = true; state.backupError = true
  await syncTab(page)
  await page.getByRole('button', { name: 'Export catalogue', exact: true }).click()
  await expect(page.getByText('Could not export catalogue', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Export catalogue', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: 'Download Backup', exact: true }).click()
  await expect(page.getByText('Could not create SQLite backup', { exact: true })).toBeVisible()
})

test('AI Scanner has its own tab and is absent from General', async ({ page }) => {
  await fixture(page)
  await page.goto('/settings')
  await expect(page.getByText('Card scanner', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()
  await page.getByRole('radio', { name: 'AI scanner', exact: true }).check()
  await expect(page.getByText('Card scanner', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'How the scanner works', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Contact eye buttons independently publish Home contacts and keep hidden email absent', async ({ page }, testInfo) => {
  const state = await fixture(page)
  await page.goto('/settings')
  const panel = page.getByRole('region', { name: 'Homepage contact information', exact: true })
  await expect(panel.getByRole('button', { name: 'Show Discord on Home', exact: true }).locator('svg')).toHaveClass(/text-red-500/)
  await panel.getByRole('button', { name: 'Show Discord on Home', exact: true }).click()
  await expect(panel.getByRole('button', { name: 'Hide Discord on Home', exact: true }).locator('svg')).toHaveClass(/text-green/)
  await panel.getByRole('button', { name: 'Show Instagram on Home', exact: true }).click()
  await panel.getByRole('button', { name: 'Save contacts', exact: true }).click()
  await expect(page.getByText('Contact information saved', { exact: true })).toBeVisible()
  await page.goto('/')
  const home = page.getByRole('region', { name: 'Contact the collector', exact: true })
  await expect(home).toContainText('trainer.name')
  await expect(home.locator('svg[data-icon="discord"]')).toBeVisible()
  await home.screenshot({ path: testInfo.outputPath('home-contacts-discord.png') })
  await expect(home.getByRole('link', { name: 'instagram: trainer', exact: true })).toHaveAttribute('href', 'https://www.instagram.com/trainer/')
  await expect(page.getByText('private@example.com', { exact: true })).toHaveCount(0)
  state.contacts.discord.visible = false; state.contacts.instagram.visible = false
  await page.reload()
  await expect(page.getByRole('region', { name: 'Contact the collector', exact: true })).toHaveCount(0)
})

test('Image review history previews and undoes a confirmation', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Card images', exact: true }).click()
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await expect(page.getByText('No card variants in this review view.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Image history', exact: true }).click()
  const history = page.getByRole('dialog', { name: 'Image review history', exact: true })
  await expect(history).toContainText('Confirm current image')
  await history.getByRole('button', { name: 'Preview previous image', exact: true }).click()
  const zoom = page.getByRole('dialog', { name: /Zoom image/ })
  await expect(zoom).toBeVisible()
  await zoom.getByRole('button', { name: 'Close', exact: true }).click()
  await history.getByRole('button', { name: 'Undo this change', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: 'Undo image change', exact: true })
  await confirm.getByRole('button', { name: 'Undo change', exact: true }).click()
  await expect.poll(() => state.review).toBe('review')
  await history.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(1)
})

test('Debug toggle activates browser diagnostics immediately and stops them when disabled', async ({ page }) => {
  const state = await fixture(page)
  await syncTab(page)
  await page.getByRole('button', { name: 'Debug Mode', exact: true }).click()
  await expect.poll(() => state.settings.debug_mode).toBe('true')
  await expect.poll(() => state.writes.some(item => item.path === '/api/settings/debug-event')).toBe(true)
  await page.getByRole('button', { name: 'Debug Mode', exact: true }).click()
  await expect.poll(() => state.settings.debug_mode).toBe('false')
})
