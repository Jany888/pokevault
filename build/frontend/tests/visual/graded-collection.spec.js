import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const user = { id: 1, username: 'Trainer', role: 'admin', must_change_password: false }
const card = { id: 'card_en', name: 'Card A', number: '1', lang: 'en', set_id: 'set', set_ref: { id: 'set_en', name: 'Official Set', release_date: '2026-10-01' } }
const variants = [{ key: 'normal', name: 'Normal', variant_id: 1 }, { key: 'reverse holo', name: 'Reverse Holo', variant_id: 2 }]
const quote = (value, label = 'RAW (ungraded)', extra = {}) => ({ amount: value, bank_buy: value, bank_sell: value, currency: 'USD', source_currency: 'USD', source_amount: value,
  ...(label !== 'Total' ? { source_url: 'https://www.pricecharting.com/game/pokemon-test/card-a-1', price_condition: label, history_condition: label === 'RAW (ungraded)' ? 'Ungraded' : label, history_card_id: 'card_en' } : {}),
  source: `PriceCharting · ${label}`, provider: 'SLSP', rate_label: 'Bank rates', ...extra,
  eur_quote: { amount: value * .9, bank_buy: value * .9, bank_sell: value * .9, currency: 'EUR', source_currency: 'USD', source_amount: value, source: `PriceCharting · ${label}`, provider: 'SLSP',
    ...(label !== 'Total' ? { source_url: 'https://www.pricecharting.com/game/pokemon-test/card-a-1', price_condition: label, history_condition: label === 'RAW (ungraded)' ? 'Ungraded' : label, history_card_id: 'card_en' } : {}) } })

async function fixture(page, { guest = false, review = false } = {}) {
  if (!guest) await page.addInitScript(user => {
    if (sessionStorage.getItem('graded-login-initialized')) return
    localStorage.setItem('token', 'graded-admin-token')
    localStorage.setItem('user', JSON.stringify(user))
    localStorage.setItem('app_language', 'en')
    sessionStorage.setItem('graded-login-initialized', 'true')
  }, user)
  const state = { lists: [], entries: {}, writes: [], requests: [], review, guideError: null }
  const amount = entry => entry.manual_price != null ? Number(entry.manual_price) : Number(entry.grade) === 10 ? ({ PSA: 100, CGC: 80, ACE: 70, BGS: 120, SGC: 65, TAG: 75 }[entry.company]) : 60
  const rows = id => (state.entries[id] || []).map(item => ({ ...item, card, variant: variants.find(value => value.key === item.variant_key)?.name || 'Normal', variant_id: item.variant_key === 'normal' ? 1 : 2,
    price: amount(item), price_is_manual: item.manual_price != null, price_quote: item.manual_price != null ? quote(amount(item), 'Manual graded card price') : quote(amount(item), Number(item.grade) === 10 ? `${item.company} 10` : 'Grade 9', { grade_estimate: Number(item.grade) !== 10 }), fetched_price_quote: quote(amount({ ...item, manual_price: null }), `${item.company} ${Number(item.grade)}`), raw_price_quote: quote(12) }))
  const summary = list => {
    const entries = rows(list.id)
    const count = entries.reduce((sum, item) => sum + item.quantity, 0)
    const total = entries.reduce((sum, item) => sum + item.quantity * item.price, 0)
    return { ...list, required_quantity: count, owned_quantity: count, entry_count: entries.length, owned_value: total,
      owned_value_quote: quote(total, 'Total'), unpriced_owned_quantity: 0, currency: 'USD' }
  }
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const authenticated = request.headers().authorization === 'Bearer graded-admin-token'
    state.requests.push({ path, method, authenticated, variant: url.searchParams.get('variant_key') })
    const json = request.headers()['content-type']?.includes('application/json') && request.postData() ? request.postDataJSON() : null
    if (method !== 'GET') state.writes.push({ path, method, json })
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: user })
    if (path === '/api/settings/' || path === '/api/settings/public-pricing') return route.fulfill({ json: { language: 'en', currency: 'USD', trainer_name: 'Trainer' } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/settings/scanner') return route.fulfill({ json: { provider: 'gemini', model: 'flash', providers: [] } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, jobs: { active: null, queue: [] } } })
    if (path.startsWith('/api/images/')) return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) })
    const photo = path.match(/^\/api\/graded\/lists\/(\d+)\/cards\/(\d+)\/photos\/(front|back)$/)
    if (photo) {
      const list = state.lists.find(item => item.id === Number(photo[1]))
      const entry = state.entries[photo[1]]?.find(item => item.id === Number(photo[2]))
      if (!entry || !authenticated && !list?.is_public) return route.fulfill({ status: 404, json: {} })
      if (method === 'GET') return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) })
      entry.slab_photos ||= {}
      if (method === 'DELETE') delete entry.slab_photos[photo[3]]
      else entry.slab_photos[photo[3]] = `${path}?v=${state.writes.length}`
      return route.fulfill({ json: { saved: true } })
    }
    const cover = path.match(/^\/api\/checklists\/lists\/(\d+)\/image$/)
    if (cover) {
      const list = state.lists.find(item => item.id === Number(cover[1]))
      if (!list || !authenticated && !list.is_public) return route.fulfill({ status: 404, json: {} })
      if (method === 'PUT') list.image_url = `${path}?v=${state.writes.length}`
      if (method === 'DELETE') list.image_url = null
      return method === 'GET' ? route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) }) : route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/checklists/summary') {
      const visible = state.lists.filter(list => authenticated || list.is_public)
      const owned = visible.flatMap(list => rows(list.id))
      const total = visible.reduce((sum, list) => sum + summary(list).owned_value, 0)
      return route.fulfill({ json: { total_value: total, total_cards: owned.reduce((sum, row) => sum + row.quantity, 0), unique_cards: owned.length ? 1 : 0, graded_value: total, graded_count: visible.length } })
    }
    if (path === '/api/checklists/collections/languages') return route.fulfill({ json: { languages: ['en'] } })
    if (path === '/api/checklists/collections') return route.fulfill({ json: [{ id: 'set_en', name: 'Official Set', lang: 'en' }] })
    if (path === '/api/checklists/catalogue' || path === '/api/checklists/cards/card_en') {
      const result = { ...card, variants: variants.map(item => ({ ...item, price: 12, price_quote: quote(12) })) }
      return route.fulfill({ json: path.endsWith('catalogue') ? { cards: [result], total: 1, page: 1 } : result })
    }
    if (path === '/api/checklists/lists') {
      if (method === 'POST') { const list = { id: state.lists.length + 1, ...json, created_at: '2026-11-20T12:00:00Z' }; state.lists.push(list); state.entries[list.id] = []; return route.fulfill({ json: summary(list) }) }
      return route.fulfill({ json: state.lists.filter(list => authenticated || list.is_public).map(summary) })
    }
    const detail = path.match(/^\/api\/checklists\/lists\/(\d+)$/)
    if (detail) {
      const list = state.lists.find(item => item.id === Number(detail[1]))
      if (!list || !authenticated && !list.is_public) return route.fulfill({ status: 404, json: {} })
      if (method === 'PUT') { Object.assign(list, json); return route.fulfill({ json: summary(list) }) }
      return route.fulfill({ json: { list: summary(list), entries: rows(list.id).map(row => authenticated ? row : { ...row, notes: '' }) } })
    }
    const manualPrice = path.match(/^\/api\/graded\/lists\/(\d+)\/cards\/(\d+)\/price$/)
    if (manualPrice && method === 'PATCH') {
      const entry = state.entries[Number(manualPrice[1])].find(item => item.id === Number(manualPrice[2]))
      if (json.amount == null) { delete entry.manual_price; delete entry.manual_currency }
      else { entry.manual_price = json.amount; entry.manual_currency = json.currency }
      return route.fulfill({ json: { saved: true } })
    }
    const graded = path.match(/^\/api\/graded\/lists\/(\d+)\/cards(?:\/(\d+))?$/)
    if (graded) {
      const id = Number(graded[1]), entryId = Number(graded[2])
      if (method === 'DELETE') state.entries[id] = state.entries[id].filter(item => item.id !== entryId)
      else if (method === 'PUT') Object.assign(state.entries[id].find(item => item.id === entryId), json)
      else state.entries[id].push({ id: state.entries[id].length + 1, ...json })
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/pricecharting/status') return route.fulfill({ json: { provider: 'PriceCharting', counts: { matched: 2, review: state.review ? 1 : 0 } } })
    if (path === '/api/pricecharting/sets') return route.fulfill({ json: { sets: [{ id: 'set_en', name: 'Official Set', lang: 'en', url: 'https://www.pricecharting.com/console/pokemon-test' }] } })
    if (path === '/api/pricecharting/reviews') return route.fulfill({ json: { items: state.review ? [{ card, variant: 'Reverse Holo', variant_key: 'reverse holo', reason: 'No unique PriceCharting product' }] : [], total: state.review ? 1 : 0 } })
    if (path === '/api/pricecharting/cards/card_en/mapping') { state.review = false; return route.fulfill({ json: { saved: true } }) }
    if (path === '/api/pricecharting/cards/card_en') return route.fulfill({ json: { variants, variant_key: url.searchParams.get('variant_key') || 'normal', status: 'matched', full: true, fetch_error: state.guideError,
      source_url: 'https://www.pricecharting.com/game/pokemon-test/card-a-1', prices: [
        { value: 'Ungraded', label: 'RAW (ungraded)', quote: quote(12) },
        ...['PSA', 'CGC', 'ACE', 'BGS', 'SGC', 'TAG'].map(company => ({ value: `${company} 10`, label: `${company} 10`, quote: quote(amount({ company, grade: '10' }), `${company} 10`) })),
        { value: 'Grade 9', label: 'Grade 9', quote: quote(60, 'Grade 9', { grade_estimate: true }) },
      ] } })
    return route.fulfill({ json: {} })
  })
  return state
}

async function createCollection(page) {
  await page.goto('/graded')
  await page.getByRole('button', { name: 'New Graded Collection', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'New Graded Collection', exact: true })
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('My slabs')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button').filter({ has: page.getByRole('heading', { name: 'My slabs', exact: true }) }).click()
  await expect(page).toHaveURL(/\/graded\/\d+$/)
  await expect(page.getByRole('heading', { name: 'My slabs', exact: true })).toBeVisible()
}

async function chooseCard(page) {
  await page.getByRole('button', { name: 'Add graded card', exact: true }).click()
  await page.getByRole('dialog', { name: 'Select Database Card', exact: true }).getByRole('button', { name: 'Select', exact: true }).click()
  return page.getByRole('dialog', { name: 'Add graded card', exact: true })
}

test('Graded Collection creates owned slabs with separate company grades and data only', async ({ page }) => {
  const state = await fixture(page)
  await createCollection(page)
  let editor = await chooseCard(page)
  await editor.getByRole('combobox', { name: 'Card variant', exact: true }).selectOption('reverse holo')
  await editor.getByRole('combobox', { name: 'Grading company', exact: true }).selectOption('CGC')
  await editor.getByRole('textbox', { name: 'Certificate number (optional)', exact: true }).fill('CGC123')
  await editor.getByRole('button', { name: 'Save graded card', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(1)
  await expect(page.locator('article').first()).toContainText('CGC 10')
  await expect(page.locator('article').first()).toContainText('Certificate CGC123')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await page.getByRole('button', { name: 'Edit Card A graded card', exact: true }).click()
  editor = page.getByRole('dialog', { name: 'Edit graded card', exact: true })
  await editor.getByRole('combobox', { name: 'Grade', exact: true }).selectOption('9')
  await editor.getByRole('button', { name: 'Save graded card', exact: true }).click()
  await expect(page.locator('article').first()).toContainText('CGC 9')
  await expect(page.locator('article').first()).not.toContainText('Grade estimate')
  await expect(page.locator('article').first()).not.toContainText('Includes grade estimates')
  editor = await chooseCard(page)
  await editor.getByRole('button', { name: 'Save graded card', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(2)
  await page.getByRole('combobox', { name: 'Sort graded cards', exact: true }).selectOption('price_desc')
  await expect(page.locator('article').first()).toContainText('PSA 10')
  await page.getByRole('textbox', { name: 'Search graded cards', exact: true }).fill('CGC123')
  await expect(page.locator('article')).toHaveCount(1)
  await page.getByRole('textbox', { name: 'Search graded cards', exact: true }).fill('')
  await page.getByRole('button', { name: 'Enlarge Card A PSA 10', exact: true }).click()
  await page.getByRole('dialog', { name: /Zoom image/ }).getByRole('button', { name: 'Close', exact: true }).click()
  expect(state.entries[1].map(item => `${item.company} ${item.grade}`)).toEqual(['CGC 9', 'PSA 10'])
  expect(state.writes.find(item => item.path === '/api/checklists/lists').json.type).toBe('graded')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.reload()
  await expect(page.locator('article')).toHaveCount(2)
})

test('Graded card information defaults to graded prices and exposes company-specific prices', async ({ page }) => {
  const state = await fixture(page)
  state.lists.push({ id: 1, name: 'My slabs', type: 'graded' })
  state.entries[1] = [{ id: 1, card_id: card.id, variant_key: 'normal', company: 'PSA', grade: '10', special: 'standard', quantity: 1 }]
  await page.goto('/graded/1')
  await page.getByRole('button', { name: 'Card A', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'Card A details', exact: true })
  const condition = details.getByRole('combobox', { name: 'Price condition', exact: true })
  await expect(condition).toHaveValue('PSA 10')
  await condition.selectOption('ACE 10')
  await expect(details.getByRole('region', { name: 'PriceCharting price guide' })).toContainText('70.00')
  await condition.selectOption('Grade 9')
  await expect(details.getByText('General grade estimate across grading companies.', { exact: true })).toBeVisible()
  await condition.selectOption('Ungraded')
  await expect(details.getByRole('region', { name: 'PriceCharting price guide' })).toContainText('12.00')
})

test('Graded card details start with the saved company and variant and explain failed refreshes', async ({ page }) => {
  const state = await fixture(page)
  state.lists.push({ id: 1, name: 'My slabs', type: 'graded' })
  state.entries[1] = [{ id: 1, card_id: card.id, variant_key: 'reverse holo', company: 'TAG', grade: '10', special: 'standard', quantity: 1 }]
  state.guideError = 'PriceCharting refused the request (403)'
  await page.goto('/graded/1')
  await page.getByRole('button', { name: 'Card A', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'Card A details', exact: true })
  const guide = details.getByRole('region', { name: 'PriceCharting price guide' })
  await expect(guide.getByRole('combobox', { name: 'Price guide variant', exact: true })).toHaveValue('reverse holo')
  await expect(guide.getByRole('combobox', { name: 'Price condition', exact: true })).toHaveValue('TAG 10')
  await expect(guide).toContainText('75.00')
  await expect(guide.getByRole('status')).toContainText('403')
  await expect(guide.getByRole('status')).toContainText('Showing the last saved price.')
  expect(state.requests.find(request => request.path === '/api/pricecharting/cards/card_en').variant).toBe('reverse holo')
  // Changing the printing retains the chosen grading condition.
  await guide.getByRole('combobox', { name: 'Price guide variant', exact: true }).selectOption('normal')
  await expect(guide.getByRole('combobox', { name: 'Price condition', exact: true })).toHaveValue('TAG 10')
  state.guideError = null
  await guide.getByRole('button', { name: 'Refresh PriceCharting prices', exact: true }).click()
  await expect(guide.getByRole('status')).toHaveCount(0)
})

test('An unfetched graded guide explains the source refusal without claiming a price is unpublished', async ({ page }) => {
  const state = await fixture(page)
  state.lists.push({ id: 1, name: 'My slabs', type: 'graded' })
  state.entries[1] = [{ id: 1, card_id: card.id, variant_key: 'normal', company: 'CGC', grade: '10', special: 'standard', quantity: 1 }]
  await page.route(url => url.pathname === '/api/pricecharting/cards/card_en', route => route.fulfill({ json: {
    variants, variant_key: 'normal', status: 'review', full: false, fetch_error: 'PriceCharting refused the request (403)',
    prices: [{ value: 'CGC 10', label: 'CGC 10', quote: null }],
  } }))
  await page.goto('/graded/1')
  await page.getByRole('button', { name: 'Card A', exact: true }).click()
  const guide = page.getByRole('region', { name: 'PriceCharting price guide' })
  await expect(guide.getByRole('combobox', { name: 'Price condition', exact: true })).toHaveValue('CGC 10')
  await expect(guide.getByRole('status')).toContainText('403')
  await expect(guide.getByRole('status')).toContainText('Use Refresh to retry later.')
  await expect(guide).not.toContainText('has no published price')
})

test('PriceCharting Settings reviews uncertain matches and links an exact product', async ({ page }) => {
  const state = await fixture(page, { review: true })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  await expect(page.getByRole('region', { name: 'PriceCharting pricing controls' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Variant artwork controls' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Pricing', exact: true }).click()
  const controls = page.getByRole('region', { name: 'PriceCharting pricing controls' })
  await expect(controls.getByRole('combobox', { name: 'Preferred RAW price source', exact: true })).toHaveValue('pricecharting')
  await controls.getByText('Match an entire set', { exact: true }).click()
  await controls.getByRole('combobox', { name: 'Pricing collection', exact: true }).selectOption('set_en')
  await expect(controls.getByRole('textbox', { name: 'PriceCharting pricing set URL', exact: true })).toHaveValue('https://www.pricecharting.com/console/pokemon-test')
  await controls.getByRole('button', { name: 'Save & fetch set prices', exact: true }).click()
  await expect.poll(() => state.writes.some(item => item.path === '/api/pricecharting/sets/set_en')).toBe(true)
  await controls.getByRole('button', { name: 'Review price guide', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Card A price matching', exact: true })
  await modal.getByRole('button', { name: 'Link exact product', exact: true }).click()
  await modal.getByRole('textbox', { name: 'Exact PriceCharting card URL', exact: true }).fill('https://www.pricecharting.com/game/pokemon-test/card-a-reverse-holo-1')
  await modal.getByRole('button', { name: 'Save product link', exact: true }).click()
  await expect.poll(() => state.review).toBe(false)
  expect(state.writes.find(item => item.path.endsWith('/mapping')).json.variant_key).toBe('reverse holo')
})

test('Pricing settings explain a provider block and show the retry time', async ({ page }) => {
  await fixture(page)
  await page.route(url => url.pathname === '/api/pricecharting/status', route => route.fulfill({ json: {
    counts: { matched: 2, review: 0 }, connection: { blocked: true, reason: 'cloudflare_challenge', http_status: 403,
      retry_at: '2026-11-22T10:00:00+00:00', retry_after_seconds: 3600, transport: 'curl_cffi',
      browser_helper_configured: true, browser_helper_last_result: 'failed', browser_helper_last_attempt: '2026-11-22T09:00:00+00:00' },
  } }))
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Pricing', exact: true }).click()
  const controls = page.getByRole('region', { name: 'PriceCharting pricing controls' })
  await expect(controls.getByRole('status')).toContainText('Cloudflare browser verification')
  await expect(controls.getByRole('status')).toContainText('Saved prices and images remain available.')
  await expect(controls.getByRole('status')).toContainText('22/11/2026')
  await expect(controls.getByLabel('PriceCharting browser helper')).toContainText('FlareSolverr is configured')
  await expect(controls.getByLabel('PriceCharting browser helper')).toContainText('Last browser attempt failed')
  await expect(controls.getByRole('link', { name: 'View fetch diagnostics' })).toHaveAttribute('href', '/fetch-logs')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Data and Sync shows waiting PriceCharting jobs with their retry deadline on phones', async ({ page }) => {
  await fixture(page)
  await page.route(url => url.pathname === '/api/sync/status', route => route.fulfill({ json: {
    jobs: { active: null, paused_until: 0, queue: [{ id: 'blocked-images', kind: 'variant_artwork', status: 'waiting',
      not_before: 1795341600, message: 'PriceCharting requires Cloudflare browser verification (HTTP 403)' }] },
  } }))
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  const queue = page.getByRole('list', { name: 'Queued sync jobs' })
  await expect(queue).toContainText('Waiting to retry after')
  await expect(queue).toContainText('Cloudflare browser verification')
  await expect(queue.getByRole('button', { name: 'Cancel queued Variant images' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Guests cannot access private Graded Collection or certificate details', async ({ page }) => {
  await fixture(page, { guest: true })
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Home navigation' }).getByRole('button', { name: 'Graded Collection', exact: true })).toBeVisible()
  await page.goto('/graded/1')
  await expect(page.getByRole('alert')).toHaveText('Graded Collection not found.')
  await page.goto('/graded')
  await expect(page.getByText('No graded collections have been published yet.')).toBeVisible()
})

test('Administrator publishes and hides a graded collection using the eye toggle', async ({ page }) => {
  const state = await fixture(page)
  await createCollection(page)
  expect(state.lists[0].is_public).toBeFalsy()
  const form = await chooseCard(page)
  await form.getByRole('textbox', { name: 'Notes (optional)', exact: true }).fill('Private purchase notes')
  await form.getByRole('button', { name: 'Save graded card', exact: true }).click()
  await page.getByRole('button', { name: 'Publish My slabs for guests', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Hide My slabs from guests', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(state.lists[0].is_public).toBe(true)
  await page.goto('/graded')
  await expect(page.getByRole('button', { name: 'Hide My slabs from guests', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Hide My slabs from guests', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Show My slabs to guests', exact: true })).toBeVisible()
  expect(state.lists[0].is_public).toBe(false)
  await page.getByRole('button', { name: 'Show My slabs to guests', exact: true }).click()
  await page.getByRole('button', { name: 'Logout', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Home navigation' }).getByRole('button', { name: 'Graded Collection', exact: true })).toBeVisible()
  await page.goto('/graded/1')
  await expect(page.getByRole('heading', { name: 'My slabs', exact: true })).toBeVisible()
  await expect(page.locator('article')).toHaveCount(1)
  await expect(page.getByText('Private purchase notes', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add graded card', exact: true })).toHaveCount(0)
})

test('Published graded cards use a compact guest grid with zoom, search, sort and share QR', async ({ page }, testInfo) => {
  const state = await fixture(page, { guest: true })
  state.lists.push({ id: 1, name: 'Published slabs', type: 'graded', is_public: true, image_url: '/api/checklists/lists/1/image?v=1' }, { id: 2, name: 'Private slabs', type: 'graded', is_public: false })
  state.entries[1] = ['PSA', 'CGC', 'ACE', 'BGS'].map((company, index) => ({ id: index + 1, card_id: card.id, variant_key: index === 0 ? 'reverse holo' : 'normal', company, grade: '10', special: 'standard', quantity: 1, certificate: `${company}123`, notes: 'Private purchase notes' }))
  state.entries[2] = [{ ...state.entries[1][0], certificate: 'PRIVATE-CERT' }]
  await page.goto('/graded')
  await expect(page.getByRole('heading', { name: 'Published slabs', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Private slabs', exact: true })).toHaveCount(0)
  await page.getByRole('button').filter({ has: page.getByRole('heading', { name: 'Published slabs', exact: true }) }).click()
  await expect(page.getByRole('heading', { name: 'Published slabs', level: 1, exact: true })).toBeVisible()
  const grid = page.getByTestId('graded-card-grid')
  await expect(grid.locator('article')).toHaveCount(4)
  const boxes = await grid.locator('article').evaluateAll(elements => elements.map(element => ({ x: element.getBoundingClientRect().x, y: element.getBoundingClientRect().y, height: element.getBoundingClientRect().height })))
  expect(boxes[1].x).toBeGreaterThan(boxes[0].x)
  expect(Math.abs(boxes[1].y - boxes[0].y)).toBeLessThan(2)
  expect(Math.max(...boxes.map(box => box.height)) - Math.min(...boxes.map(box => box.height))).toBeLessThan(2)
  await expect(grid.getByText('Certificate PSA123', { exact: true })).toBeVisible()
  await expect(page.getByText('Private purchase notes', { exact: true })).toHaveCount(0)
  await expect(page.getByText('PRIVATE-CERT', { exact: false })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Edit Card A|Remove Card A|Add graded card|Change Published slabs image|Publish Published slabs/ })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('published-graded-grid.png'), animations: 'disabled', fullPage: true })
  await grid.getByRole('button', { name: 'Enlarge Card A PSA 10', exact: true }).click()
  await page.getByRole('dialog', { name: /Zoom image/ }).getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('combobox', { name: 'Sort graded cards', exact: true }).selectOption('price_desc')
  await expect(grid.locator('article').first()).toContainText('BGS 10')
  await page.getByRole('textbox', { name: 'Search graded cards', exact: true }).fill('CGC')
  await expect(grid.locator('article')).toHaveCount(1)
  await page.getByRole('button', { name: 'Share link', exact: true }).click()
  const share = page.getByRole('dialog', { name: 'Share checklist', exact: true })
  await expect(share.getByRole('img', { name: 'QR code for Published slabs', exact: true })).toBeVisible()
  await expect(share.getByRole('textbox', { name: 'Share link', exact: true })).toHaveValue(/\/graded\/1\?card_q=CGC&card_sort=price_desc$/)
  await share.getByRole('button', { name: 'Close', exact: true }).click()
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Search graded cards', exact: true })).toHaveValue('CGC')
  await expect(grid.locator('article')).toHaveCount(1)
  expect(state.writes).toEqual([])
  expect(state.requests.some(request => request.path === '/api/pricecharting/cards/card_en' || request.path === '/api/checklists/cards/card_en')).toBe(false)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.goto('/graded/2')
  await expect(page.getByRole('alert')).toHaveText('Graded Collection not found.')
})

test('Graded Collection image is authenticated and appears in the gallery and details', async ({ page }, testInfo) => {
  const state = await fixture(page)
  await createCollection(page)
  await page.getByRole('button', { name: 'Set My slabs image', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Collection image', exact: true })
  await editor.getByLabel('Collection cover image').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64') })
  const request = page.waitForRequest(request => request.url().includes('/api/checklists/lists/1/image') && request.method() === 'GET')
  await editor.getByRole('button', { name: 'Save image', exact: true }).click()
  expect((await request).headers().authorization).toBe('Bearer graded-admin-token')
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'My slabs collection image', exact: true })).toBeVisible()
  await page.goto('/graded')
  await expect(page.getByRole('img', { name: 'My slabs collection image', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('graded-collection-cover.png'), animations: 'disabled' })
  await page.getByRole('button', { name: 'Edit My slabs', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'Edit Graded Collection', exact: true })
  await form.getByRole('button', { name: 'Change My slabs image', exact: true }).click()
  await expect(editor).toBeVisible()
  expect(state.entries[1]).toEqual([])
})

test('Graded card price graph requests its company condition instead of RAW', async ({ page }) => {
  await fixture(page)
  const requests = []
  await page.route(url => url.pathname === '/api/pricecharting/history', route => {
    const condition = new URL(route.request().url()).searchParams.get('condition')
    requests.push(condition)
    return route.fulfill({ json: { condition, currency: 'USD', title: 'Card A #1', points: [{ date: '2026-11-01', amount: 100, eur_amount: 90, usd: 100, origin: 'Recorded during sync' }] } })
  })
  await createCollection(page)
  const form = await chooseCard(page)
  await form.getByRole('button', { name: 'Save graded card', exact: true }).click()
  await page.getByRole('button', { name: 'View PSA 10 price history', exact: true }).first().click()
  const graph = page.getByRole('dialog', { name: 'Price history', exact: true })
  await expect(graph).toContainText('PSA 10')
  await expect(graph).toContainText('One observation so far')
  await graph.getByRole('button', { name: 'Close', exact: true }).click()
  expect(requests).toEqual(['PSA 10'])
})


test('Graded card bulk removal confirms and updates only this list', async ({ page }) => {
  const state = await fixture(page)
  state.lists.push({ id: 1, name: 'My slabs', type: 'graded' })
  state.entries[1] = [1, 2].map(id => ({ id, card_id: card.id, variant_key: id === 1 ? 'normal' : 'reverse holo', company: 'PSA', grade: '10', special: 'standard', quantity: 1 }))
  let calls = 0
  await page.route('**/api/graded/lists/1/cards/bulk-remove', route => {
    const ids = route.request().postDataJSON().entry_ids; calls++
    state.entries[1] = state.entries[1].filter(item => !ids.includes(item.id))
    return route.fulfill({ json: { removed: ids.length } })
  })
  await page.goto('/graded/1')
  await page.getByRole('button', { name: 'Select cards', exact: true }).click()
  await page.getByRole('button', { name: 'Select visible', exact: true }).click()
  await page.getByRole('button', { name: 'Remove selected', exact: true }).click()
  await page.getByRole('dialog', { name: 'Remove selected graded cards?', exact: true }).getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(0)
  expect(calls).toBe(1)
})


test('One graded card editor saves card and price, compares fetched values and restores them on save', async ({ page }, testInfo) => {
  const state = await fixture(page)
  state.lists.push({ id: 1, name: 'My slabs', type: 'graded' })
  state.entries[1] = [{ id: 1, card_id: card.id, variant_key: 'normal', company: 'PSA', grade: '10', special: 'standard', quantity: 2 }]
  await page.goto('/graded/1')
  const tile = page.locator('article').first()
  await expect(tile.getByRole('button', { name: 'Set Card A graded price', exact: true })).toHaveCount(0)
  await tile.getByRole('button', { name: 'Edit Card A graded card', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit graded card', exact: true })
  await expect(editor.getByRole('group', { name: 'Saved manual price', exact: true })).toContainText('Not set')
  await expect(editor.getByRole('group', { name: 'Fetched graded price', exact: true })).toContainText('$100.00')
  await editor.getByRole('textbox', { name: 'Manual price per graded card', exact: true }).fill('123.45')
  await editor.getByRole('combobox', { name: 'Price currency', exact: true }).selectOption('USD')
  await editor.getByRole('textbox', { name: 'Notes (optional)', exact: true }).fill('Bought at the card show')
  await editor.getByRole('button', { name: 'Save graded card', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(tile.getByText('Manual price', { exact: true })).toBeVisible()
  await expect(tile).toContainText('$123.45')
  await expect(page.getByText('$246.90', { exact: true })).toBeVisible()
  expect(state.entries[1][0].manual_price).toBe('123.45')
  expect(state.entries[1][0].notes).toBe('Bought at the card show')
  await page.reload()
  await expect(tile.getByText('Manual price', { exact: true })).toBeVisible()
  await tile.getByRole('button', { name: 'Edit Card A graded card', exact: true }).click()
  await expect(editor.getByRole('textbox', { name: 'Manual price per graded card', exact: true })).toHaveValue('123.45')
  await expect(editor.getByRole('group', { name: 'Saved manual price', exact: true })).toContainText('$123.45')
  await expect(editor.getByRole('group', { name: 'Saved manual price', exact: true })).toContainText('€111.11')
  await expect(editor.getByRole('group', { name: 'Fetched graded price', exact: true })).toContainText('$100.00')
  await expect(editor.getByRole('group', { name: 'Fetched graded price', exact: true })).toContainText('€90.00')
  await editor.getByRole('region', { name: 'Graded card pricing', exact: true }).screenshot({ path: testInfo.outputPath('graded-price-comparison.png') })
  expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await editor.getByRole('button', { name: 'Use fetched price', exact: true }).click()
  await expect(editor.getByRole('textbox', { name: 'Manual price per graded card', exact: true })).toHaveValue('')
  expect(state.entries[1][0].manual_price).toBe('123.45')
  await editor.getByRole('button', { name: 'Save graded card', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(tile.getByText('Manual price', { exact: true })).toHaveCount(0)
  await expect(tile).toContainText('$100.00')
  expect(state.writes.filter(write => write.path.endsWith('/price'))).toHaveLength(0)
  expect(state.writes.filter(write => write.path === '/api/graded/lists/1/cards/1' && write.method === 'PUT')).toHaveLength(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Graded editor keeps both prices when the guide fails and cancels price changes without saving', async ({ page }) => {
  const state = await fixture(page)
  state.lists.push({ id: 1, name: 'My slabs', type: 'graded' })
  state.entries[1] = [{ id: 1, card_id: card.id, variant_key: 'normal', company: 'PSA', grade: '10', special: 'standard', quantity: 1, manual_price: '125', manual_currency: 'USD' }]
  await page.route(url => url.pathname === '/api/pricecharting/cards/card_en', route => route.fulfill({ status: 503, json: { detail: 'Guide unavailable' } }))
  await page.goto('/graded/1')
  await page.getByRole('button', { name: 'Edit Card A graded card', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit graded card', exact: true })
  await expect(editor.getByRole('group', { name: 'Saved manual price', exact: true })).toContainText('$125.00')
  await expect(editor.getByRole('group', { name: 'Fetched graded price', exact: true })).toContainText('$100.00')
  await editor.getByRole('button', { name: 'Use fetched price', exact: true }).click()
  await editor.getByRole('button', { name: 'Close', exact: true }).click()
  expect(state.entries[1][0].manual_price).toBe('125')
  expect(state.writes).toHaveLength(0)
})


test('Graded detail navigation follows filtered entries, including slabs of the same card', async ({ page }) => {
  const state = await fixture(page)
  state.lists.push({ id: 1, name: 'My slabs', type: 'graded' })
  state.entries[1] = [
    { id: 1, card_id: card.id, variant_key: 'normal', company: 'PSA', grade: '10', special: 'standard', quantity: 1 },
    { id: 2, card_id: card.id, variant_key: 'normal', company: 'CGC', grade: '10', special: 'standard', quantity: 1 },
    { id: 3, card_id: card.id, variant_key: 'reverse holo', company: 'ACE', grade: '10', special: 'standard', quantity: 1 },
  ]
  await page.goto('/graded/1?card_sort=price_desc')
  await page.locator('article').first().getByRole('button', { name: 'Card A', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Card A details', exact: true })
  await expect(dialog.getByText('PSA 10', { exact: true }).first()).toBeVisible()
  await dialog.getByRole('button', { name: 'Next card', exact: true }).click()
  await expect(dialog.getByText('CGC 10', { exact: true }).first()).toBeVisible()
  await expect(dialog.getByRole('navigation', { name: 'Card detail navigation' })).toContainText('2 / 3')
  await dialog.getByRole('button', { name: 'Previous card', exact: true }).click()
  await expect(dialog.getByText('PSA 10', { exact: true }).first()).toBeVisible()
  expect(state.writes).toEqual([])
})


test('Graded records save private purchase cost and front/back photos without changing catalogue artwork', async ({ page }, testInfo) => {
  const state = await fixture(page)
  state.lists.push({ id: 1, name: 'My slabs', type: 'graded', is_public: true })
  state.entries[1] = [{ id: 1, card_id: card.id, variant_key: 'normal', company: 'PSA', grade: '10', special: 'standard', quantity: 1 }]
  await page.goto('/graded/1')
  await page.getByRole('button', { name: 'Edit Card A graded card', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Edit graded card', exact: true })
  await edit.getByRole('textbox', { name: 'Purchase cost per slab (private)', exact: true }).fill('45.50')
  await edit.getByRole('combobox', { name: 'Purchase currency', exact: true }).selectOption('USD')
  await edit.getByRole('button', { name: 'Save graded card', exact: true }).click()
  await expect(edit).toHaveCount(0)
  expect(Number(state.entries[1][0].purchase_cost)).toBe(45.5)
  await page.getByRole('button', { name: 'View Card A slab record', exact: true }).click()
  const detail = page.getByRole('dialog', { name: 'Card A details', exact: true })
  const catalogue = await detail.getByRole('img', { name: 'Card A', exact: true }).getAttribute('src')
  const file = { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=', 'base64') }
  await detail.getByLabel('Upload front slab photo', { exact: true }).setInputFiles(file)
  await expect(detail.getByRole('img', { name: 'front slab photo', exact: true })).toBeVisible()
  await detail.getByLabel('Upload back slab photo', { exact: true }).setInputFiles(file)
  await expect(detail.getByRole('img', { name: 'back slab photo', exact: true })).toBeVisible()
  await expect(detail.getByRole('img', { name: 'Card A', exact: true })).toHaveAttribute('src', catalogue)
  await detail.getByRole('button', { name: 'Enlarge back slab photo', exact: true }).click()
  const enlarged = page.getByRole('dialog', { name: /Zoom image.*back slab photo/ })
  await expect(enlarged).toBeVisible()
  await enlarged.getByRole('button', { name: 'Close', exact: true }).click()
  await detail.getByRole('button', { name: 'Delete front photo', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete slab photo?', exact: true }).getByRole('button', { name: 'Continue', exact: true }).click()
  const final = page.getByRole('dialog', { name: 'Permanently delete photo?', exact: true })
  await final.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(state.entries[1][0].slab_photos.front).toBeTruthy()
  await detail.getByRole('button', { name: 'Delete front photo', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete slab photo?', exact: true }).getByRole('button', { name: 'Continue', exact: true }).click()
  await final.getByRole('button', { name: 'Delete photo', exact: true }).click()
  await expect(detail.getByRole('img', { name: 'front slab photo', exact: true })).toHaveCount(0)
  expect(state.entries[1][0].slab_photos.back).toBeTruthy()
  expect(await detail.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await detail.screenshot({ path: testInfo.outputPath('graded-slab-record.png') })
})
