import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const user = { id: 1, username: 'Trainer', role: 'admin', must_change_password: false }
const normal = { key: 'normal', name: 'Normal', price: 5, price_quote: { amount: 5, currency: 'EUR' } }
const reverse = { key: 'reverse holo', name: 'Reverse Holo', price: 9, price_quote: { amount: 9, currency: 'EUR' } }
const source = (q = '') => ({ operation: 'source', sort: 'release_desc', source: { scope: 'catalogue', language: 'en', q, status: 'all', price_currency: 'EUR' } })
const identity = row => JSON.stringify([row.card_id, row.variant_key, row.kind, row.company, row.grade, row.special])

async function fixture(page, { admin = false, many = false } = {}) {
  if (admin) await page.addInitScript(user => {
    if (sessionStorage.getItem('views-login')) return
    localStorage.setItem('token', 'views-admin'); localStorage.setItem('user', JSON.stringify(user)); sessionStorage.setItem('views-login', '1')
  }, user)
  const cards = Array.from({ length: many ? 72 : 2 }, (_, index) => ({ id: `card${index + 1}_en`, name: many ? `Card ${String(index + 1).padStart(2, '0')}` : `Card ${index ? 'B' : 'A'}`, number: String(index + 1), lang: 'en', set_id: 'set', set_ref: { id: 'set_en', name: 'Official Set', release_date: '2026-11-01' }, variants: [normal, reverse] }))
  const rows = cards.flatMap(card => [many ? normal : normal, ...(many ? [] : [reverse])].map(variant => {
    const row = { card, card_id: card.id, variant: variant.name, variant_key: variant.key, variant_id: variant === normal ? 1 : 2, quantity: 1, kind: 'raw', company: 'PSA', grade: '10', special: 'standard', price: variant.price, price_quote: variant.price_quote, currency: 'EUR', owned_quantity: 0, required_quantity: 1 }
    return { ...row, key: identity(row) }
  }))
  const state = { views: [], rows, shares: {}, carts: {}, writes: [], requests: [], next: 0, preferences: [], adminCart: { items: [], revision: 0, buy_percent: 100 } }
  state.shares['S'.repeat(32)] = { name: 'Shared B cards', definition: source('Card B') }
  const match = definition => {
    if (definition.operation !== 'source') {
      const groups = definition.operands.map(match)
      return rows.filter(row => definition.operation === 'any' ? groups.some(group => group.some(item => item.key === row.key)) : groups.every(group => group.some(item => item.key === row.key)))
    }
    const filter = definition.source
    if (filter.scope === 'pokedex') return rows.filter(row => row.kind === 'raw' && row.variant_key === 'normal' && state.preferences.some(preference =>
      preference.card_id === row.card_id && preference.language === filter.language && (!filter.generation || preference.generation === filter.generation)
      && (!filter.q || row.card.name.toLowerCase().includes(filter.q.toLowerCase()))
      && (filter.status === 'all' || filter.status === 'owned' ? filter.status === 'all' || preference.owned : !preference.owned)))
    return rows.filter(row => (!filter.q || `${row.card.name} ${row.card.number}`.toLowerCase().includes(filter.q.toLowerCase())) && (!filter.variant || row.variant.toLowerCase().includes(filter.variant.toLowerCase())) && (filter.min_price == null || row.price >= Number(filter.min_price)) && (filter.max_price == null || row.price <= Number(filter.max_price)))
  }
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method()
    const body = request.postData() && request.headers()['content-type']?.includes('application/json') ? request.postDataJSON() : null
    state.requests.push({ path, method, body })
    if (!['GET', 'HEAD'].includes(method)) state.writes.push({ path, method, body })
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: user })
    if (path === '/api/settings/' || path === '/api/settings/public-pricing') return route.fulfill({ json: { currency: 'EUR', language: 'en' } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false } })
    if (path.startsWith('/api/images/')) return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) })
    if (path === '/api/checklists/collections/languages') return route.fulfill({ json: { languages: ['en', 'ja'] } })
    if (path === '/api/checklists/collections') return route.fulfill({ json: [{ id: 'set_en', name: 'Official Set', lang: 'en' }] })
    if (path === '/api/checklists/lists') return route.fulfill({ json: [] })
    if (path === '/api/pokedex/visibility') return route.fulfill({ json: { is_public: true } })
    if (path === '/api/pokedex') return route.fulfill({ json: { summary: { total: 3, owned: 1, missing: 2 }, entries: [1, 2, 3].map(dex => ({
      entry_id: String(dex), dex_id: dex, name_en: `Pokemon ${dex}`, generation: 1, region: 'Kanto', display_number: `#00${dex}`, types: ['grass'],
      preferred_card: cards.find(card => state.preferences.some(preference => preference.card_id === card.id && preference.language === url.searchParams.get('lang')) && card.number === String(dex)),
      available_printings: 2, owned: false, sprite_url: '/pokeball.svg', artwork_url: '/pokeball.svg',
    })) } })
    if (path === '/api/cart/catalogue' || path === '/api/checklists/catalogue') return route.fulfill({ json: { cards: cards.filter(card => !url.searchParams.get('q') || card.name.includes(url.searchParams.get('q'))), total: cards.length, page: 1, page_size: Number(url.searchParams.get('page_size') || 36) } })
    if (path.startsWith('/api/cart/cards/')) return route.fulfill({ json: cards.find(card => card.id === path.split('/').at(-1)) || cards[0] })
    if (path === '/api/cart') {
      if (method === 'PUT') state.adminCart = { ...body, revision: state.adminCart.revision + 1 }
      return route.fulfill({ json: state.adminCart })
    }
    if (path === '/api/cart/resolve-selection') return route.fulfill({ json: { items: body.items.map(item => ({ ...item, quantity: 1 })) } })
    if (path === '/api/cart/quote') return route.fulfill({ json: { items: body.items.map(item => ({ ...rows.find(row => row.card_id === item.card_id && row.variant_key === item.variant_key), ...item })), total_quote: normal.price_quote } })
    if (path.startsWith('/api/cart/shares/')) return route.fulfill({ json: state.carts[path.split('/').at(-1)] })
    if (path === '/api/saved-views') {
      if (method === 'POST') { const view = { ...body, id: String(++state.next).padStart(16, '0'), revision: 1, creator_type: 'admin', created_at: new Date().toISOString() }; state.views.push(view); return route.fulfill({ json: view }) }
      const views = request.headers().authorization ? state.views : state.views.filter(view => view.is_public !== false).map(view => ({ id: view.id, name: view.name, definition: view.definition, creator_type: 'admin', is_public: true }))
      return route.fulfill({ json: { views } })
    }
    if (path === '/api/saved-views/resolve') {
      let items = match(body.definition)
      if (body.availability !== 'all') items = items.filter(row => (body.available_keys || []).includes(row.key) === (body.availability === 'available'))
      const total = items.length, size = body.page_size || 36, current = body.page || 1
      return route.fulfill({ json: { items: items.slice((current - 1) * size, current * size), total, page: current, page_size: size, currency: 'EUR' } })
    }
    if (path === '/api/saved-views/summary') {
      if (state.summaryGate) await state.summaryGate
      const items = match(body.definition), priced = items.filter(row => row.price_quote?.amount != null)
      return route.fulfill({ json: { card_count: items.length, priced_count: priced.length, unpriced_count: items.length - priced.length,
        currency: 'EUR', total_quote: { currency: 'EUR', amount: items.length && !priced.length ? null : priced.reduce((total, row) => total + row.price_quote.amount, 0) } } })
    }
    if (path === '/api/saved-views/shares') { const token = 'L'.repeat(32); state.shares[token] = structuredClone(body); return route.fulfill({ json: { token, expires_at: null } }) }
    if (path.startsWith('/api/saved-views/shares/') && path.endsWith('/adopt')) {
      const share = state.shares[path.split('/').at(-2)]
      const view = { ...share, id: String(++state.next).padStart(16, '0'), creator_type: 'admin', revision: 1, is_public: true }
      state.views.push(view); Object.assign(share, { creator_type: 'admin', view_id: view.id, expires_at: null })
      return route.fulfill({ json: view })
    }
    if (path.startsWith('/api/saved-views/shares/')) return route.fulfill({ json: state.shares[path.split('/').at(-1)] })
    if (path === '/api/saved-views/cart-snapshot') {
      const token = 'C'.repeat(32)
      state.carts[token] = { items: match(body.definition).map(row => ({ card_id: row.card_id, variant_key: row.variant_key, quantity: 1, kind: row.kind, company: row.company, grade: row.grade, special: row.special })), buy_percent: 100 }
      return route.fulfill({ json: { token, expires_at: null } })
    }
    if (path === '/api/saved-views/cart-items') return route.fulfill({ json: { items: match(body.definition).map(row => ({ card_id: row.card_id, variant_key: row.variant_key, quantity: 1, kind: row.kind, company: row.company, grade: row.grade, special: row.special })) } })
    const viewPath = path.match(/^\/api\/saved-views\/([^/]+)$/)
    if (viewPath) {
      const view = state.views.find(view => view.id === viewPath[1])
      if (method === 'DELETE') { state.views = state.views.filter(item => item.id !== view.id); return route.fulfill({ json: { deleted: true } }) }
      Object.assign(view, body, { revision: view.revision + 1 }); return route.fulfill({ json: view })
    }
    return route.fulfill({ json: {} })
  })
  return state
}

test('Guests save current search filters for their session and can edit price and variant bounds', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/search')
  await page.getByRole('textbox', { name: 'Search database cards' }).fill('Card A')
  await expect(page.getByText('Updating cards', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Save view', exact: true }).click()
  const save = page.getByRole('dialog', { name: 'Save live view', exact: true })
  await save.getByRole('textbox', { name: 'View name', exact: true }).fill('My search')
  await save.getByRole('button', { name: 'Save live view', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'My search', exact: true })).toBeVisible()
  await expect(page.getByTestId('saved-view-grid').locator('article')).toHaveCount(2)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'My search', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Edit filters', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Edit saved view', exact: true })
  await edit.getByRole('textbox', { name: 'Variant contains' }).fill('Reverse')
  await edit.getByRole('textbox', { name: 'Maximum price' }).fill('10')
  await edit.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.getByTestId('saved-view-grid').locator('article')).toHaveCount(1)
  expect(state.writes.filter(row => row.path === '/api/saved-views')).toHaveLength(0)
  const stored = await page.evaluate(() => JSON.parse(sessionStorage.getItem('pokevault-saved-views-v1')))
  expect(stored[0].definition.source).toMatchObject({ q: 'Card A', variant: 'Reverse', max_price: '10' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Admin imports and merges a shared live view without modifying the original filters', async ({ page }) => {
  const state = await fixture(page, { admin: true })
  state.views.push({ id: 'A'.repeat(16), name: 'My A cards', revision: 1, definition: source('Card A') })
  await page.goto('/views/share/' + 'S'.repeat(32))
  await page.getByRole('button', { name: 'Import view', exact: true }).click()
  const imported = page.getByRole('dialog', { name: 'New live view', exact: true })
  await imported.getByRole('textbox', { name: 'View name', exact: true }).fill('Imported B')
  await imported.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Imported B', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Imported B', exact: true })).toBeVisible()
  await page.goto('/views/share/' + 'S'.repeat(32))
  await page.getByRole('button', { name: 'Merge view', exact: true }).click()
  const merge = page.getByRole('dialog', { name: 'Merge live views', exact: true })
  await expect(merge.getByRole('button', { name: 'Merge views', exact: true })).toBeDisabled()
  await merge.getByRole('combobox', { name: 'Merge with', exact: true }).selectOption('A'.repeat(16))
  await merge.getByRole('combobox', { name: 'Merge method', exact: true }).selectOption('any')
  await merge.getByRole('textbox', { name: 'Merged view name', exact: true }).fill('Combined cards')
  await merge.getByRole('button', { name: 'Merge views', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Combined cards', exact: true })).toBeVisible()
  await expect(page.getByTestId('saved-view-grid').locator('article')).toHaveCount(4)
  expect(state.views[0].definition.source.q).toBe('Card A')
  expect(state.shares['S'.repeat(32)].definition.source.q).toBe('Card B')
  expect(state.views.at(-1).definition.operation).toBe('any')
})

test('View counts and estimates cover every page, with cart actions and fixed snapshots', async ({ page }) => {
  const state = await fixture(page, { admin: true, many: true })
  state.views.push({ id: 'A'.repeat(16), name: 'All cards', revision: 1, definition: source() })
  await page.goto('/views/' + 'A'.repeat(16))
  const grid = page.getByTestId('saved-view-grid')
  await expect(grid.locator('article')).toHaveCount(36)
  const summary = page.getByLabel('View summary', { exact: true })
  await expect(summary.getByLabel('View card count', { exact: true })).toHaveText('72')
  await expect(summary.getByLabel('View estimated price', { exact: true })).toContainText('€360.00')
  await expect(page.getByRole('combobox', { name: 'Availability on this device', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /available here/i })).toHaveCount(0)
  await expect(page.getByText(/matching variants \/ conditions/)).toHaveCount(0)
  await expect(page.getByText(/Available here is a shopping mark/)).toHaveCount(0)
  await expect(page.getByText(/Live shares require published source/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Next page (top)', exact: true }).click()
  await expect(grid.getByRole('button', { name: 'Add Card 37 to cart', exact: true })).toBeVisible()
  await grid.getByRole('button', { name: 'Add Card 37 to cart', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Add to shopping cart', exact: true })
  await expect(editor.getByRole('combobox', { name: 'Card variant', exact: true })).toHaveValue('normal')
  await editor.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(summary.getByLabel('View card count', { exact: true })).toHaveText('72')
  await expect(summary.getByLabel('View estimated price', { exact: true })).toContainText('€360.00')
  await page.reload()
  await expect(grid.locator('article')).toHaveCount(36)
  await page.getByRole('button', { name: 'Share as cart', exact: true }).click()
  const share = page.getByRole('dialog', { name: 'Cart snapshot link & QR code', exact: true })
  await expect(share.getByRole('textbox', { name: 'Cart link', exact: true })).toHaveValue(/\/cart\/share\/C{32}$/)
  await expect(share.getByRole('img', { name: 'QR code for All cards', exact: true })).toBeVisible()
  const snapshot = state.carts['C'.repeat(32)].items
  expect(snapshot).toHaveLength(72)
  expect(snapshot.every(row => !Object.hasOwn(row, 'available') && !Object.hasOwn(row, 'owned_quantity'))).toBe(true)
  expect(state.writes.filter(row => row.path === '/api/cart')).toEqual([])
  state.rows.pop()
  expect(snapshot).toHaveLength(72)
})

test('A slow view estimate leaves the grid usable and excludes unknown prices', async ({ page }) => {
  const state = await fixture(page, { admin: true })
  state.views.push({ id: 'A'.repeat(16), name: 'All cards', revision: 1, definition: source() })
  state.rows[0].price_quote = null
  let release
  state.summaryGate = new Promise(resolve => { release = resolve })
  try {
    await page.goto('/views/' + 'A'.repeat(16))
    await expect(page.getByTestId('saved-view-grid').locator('article')).toHaveCount(4)
    await expect(page.getByLabel('View card count', { exact: true })).toHaveText('4')
    await expect(page.getByRole('status', { name: 'Calculating view estimate', exact: true })).toBeVisible()
    await expect(page.getByTestId('saved-view-grid').getByRole('button', { name: 'Add Card A to cart', exact: true }).first()).toBeEnabled()
  } finally { release() }
  await expect(page.getByLabel('View estimated price', { exact: true })).toContainText('€23.00')
  await expect(page.getByLabel('View estimated price', { exact: true })).toContainText('1 unpriced')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const admin of [false, true]) {
  test(`Add view to cart merges all pages and keeps existing prices and percentage (${admin ? 'admin' : 'guest'})`, async ({ page }) => {
    const state = await fixture(page, { admin, many: true })
    const existing = { card_id: 'card1_en', variant_key: 'normal', quantity: 2, kind: 'raw', company: 'PSA', grade: '10', special: 'standard', buy_price: '7.5', buy_currency: 'EUR' }
    if (admin) state.adminCart = { items: [existing], revision: 0, buy_percent: 85 }
    else await page.addInitScript(existing => {
      if (!sessionStorage.getItem('shopping-cart-session-v1')) sessionStorage.setItem('shopping-cart-session-v1', JSON.stringify({ items: [existing], buy_percent: 85 }))
    }, existing)
    state.views.push({ id: 'A'.repeat(16), name: 'All cards', revision: 1, definition: source() })
    if (!admin) await page.addInitScript(view => sessionStorage.setItem('pokevault-saved-views-v1', JSON.stringify([view])), state.views[0])
    await page.goto('/views/' + 'A'.repeat(16))
    await expect(page.getByTestId('saved-view-grid').locator('article')).toHaveCount(36)
    await page.getByRole('button', { name: 'Add view to cart', exact: true }).click()
    await expect(page.getByText('72 cards added to your cart', { exact: true })).toBeVisible()
    const result = admin ? state.adminCart : await page.evaluate(() => JSON.parse(sessionStorage.getItem('shopping-cart-session-v1')))
    expect(result.items).toHaveLength(72)
    expect(result.items.reduce((sum, row) => sum + row.quantity, 0)).toBe(74)
    expect(result.items.find(row => row.card_id === 'card1_en')).toMatchObject({ quantity: 3, buy_price: '7.5', buy_currency: 'EUR' })
    expect(result.buy_percent).toBe(85)
    expect(result.items.every(row => row.available === false && row.available_quantity === 0)).toBe(true)
    expect(state.writes.filter(write => write.path === '/api/cart' && write.method === 'PUT')).toHaveLength(admin ? 1 : 0)
    expect(state.writes.some(write => write.path === '/api/saved-views/cart-snapshot')).toBe(false)
    await expect(page.getByRole('button', { name: /available here/i })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test('A view that would exceed cart quantity limits leaves the entire cart untouched', async ({ page }) => {
  const state = await fixture(page, { admin: true })
  state.adminCart = { items: [{ card_id: 'card1_en', variant_key: 'normal', quantity: 99 }], revision: 0, buy_percent: 75 }
  state.views.push({ id: 'A'.repeat(16), name: 'All cards', revision: 1, definition: source() })
  const original = structuredClone(state.adminCart)
  await page.goto('/views/' + 'A'.repeat(16))
  await page.getByRole('button', { name: 'Add view to cart', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: '99 copies' })).toBeVisible()
  expect(state.adminCart).toEqual(original)
  expect(state.writes.some(write => write.path === '/api/cart' && write.method === 'PUT')).toBe(false)
})

for (const admin of [false, true]) {
  test(`View creator labels are visible while creation dates are admin-only (${admin ? 'admin' : 'guest'})`, async ({ page }) => {
    const state = await fixture(page, { admin })
    const created = '2026-11-20T13:05:00+00:00'
    // Deliberately return the private field even to a guest: the UI must still hide it.
    state.shares['S'.repeat(32)] = { name: 'Public shared view', definition: source(), creator_type: 'public', created_at: created }
    state.shares['A'.repeat(32)] = { name: 'Admin shared view', definition: source(), creator_type: 'admin', created_at: created }
    for (const [token, creator] of [['S', 'Public'], ['A', 'Admin']]) {
      await page.goto('/views/share/' + token.repeat(32))
      const header = page.locator('header').filter({ has: page.getByRole('heading', { name: `${creator} shared view`, exact: true }) })
      await expect(header.getByText(`Created by ${creator}`, { exact: true })).toBeVisible()
      if (admin) {
        await expect(header.getByLabel('View creation date', { exact: true })).toBeVisible()
        await expect(header.locator('time')).toHaveAttribute('datetime', created)
      } else {
        await expect(header.getByLabel('View creation date', { exact: true })).toHaveCount(0)
        await expect(header.locator('time')).toHaveCount(0)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    if (admin) {
      state.views.push({ id: 'B'.repeat(16), name: 'Legacy admin view', revision: 1, definition: source(), updated_at: created })
      await page.goto('/views/' + 'B'.repeat(16))
      const header = page.locator('header').filter({ has: page.getByRole('heading', { name: 'Legacy admin view', exact: true }) })
      await expect(header.getByText('Created by Admin', { exact: true })).toBeVisible()
      await expect(header.getByText('Creation date unavailable', { exact: true })).toBeVisible()
      await expect(header.locator('time')).toHaveCount(0)
      const tile = page.getByRole('region', { name: 'Your saved views', exact: true }).getByRole('link', { name: /Legacy admin view/ })
      await expect(tile.getByText('Created by Admin', { exact: true })).toBeVisible()
    } else {
      await page.getByRole('button', { name: 'New view', exact: true }).click()
      const editor = page.getByRole('dialog', { name: 'New live view', exact: true })
      await editor.getByRole('textbox', { name: 'View name', exact: true }).fill('My public view')
      await editor.getByRole('button', { name: 'Save view', exact: true }).click()
      const header = page.locator('header').filter({ has: page.getByRole('heading', { name: 'My public view', exact: true }) })
      await expect(header.getByText('Created by Public', { exact: true })).toBeVisible()
      await expect(page.getByLabel('View creation date', { exact: true })).toHaveCount(0)
      const stored = await page.evaluate(() => JSON.parse(sessionStorage.getItem('pokevault-saved-views-v1')))
      expect(stored[0].creator_type).toBe('public')
      const timestamp = stored[0].created_at
      expect(Number.isFinite(Date.parse(timestamp))).toBe(true)
      await page.getByRole('button', { name: 'Edit filters', exact: true }).click()
      const edit = page.getByRole('dialog', { name: 'Edit saved view', exact: true })
      await edit.getByRole('textbox', { name: 'View name', exact: true }).fill('Renamed public view')
      await edit.getByRole('button', { name: 'Save view', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Renamed public view', exact: true })).toBeVisible()
      expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('pokevault-saved-views-v1'))[0].created_at)).toBe(timestamp)
      expect(state.writes.filter(write => write.path === '/api/saved-views')).toEqual([])
    }
  })
}

for (const admin of [false, true]) {
  test(`Pokedex live views are created from Saved views with ownership filters and cart export (${admin ? 'admin' : 'guest'})`, async ({ page }) => {
    const state = await fixture(page, { admin })
    state.preferences.push({ card_id: 'card1_en', language: 'en', generation: 1, owned: false }, { card_id: 'card2_en', language: 'en', generation: 1, owned: true })
    await page.goto('/pokedex?lang=en&generation=1')
    await expect(page.getByRole('button', { name: 'Save view', exact: true })).toHaveCount(0)
    await page.goto('/views')
    await page.getByRole('button', { name: 'New view', exact: true }).click()
    const save = page.getByRole('dialog', { name: 'New live view', exact: true })
    await save.getByRole('textbox', { name: 'View name', exact: true }).fill('Missing Pokedex preferences')
    await save.getByRole('combobox', { name: 'Source', exact: true }).selectOption('pokedex')
    await save.getByRole('combobox', { name: 'Generation', exact: true }).selectOption('1')
    await save.getByRole('combobox', { name: 'Ownership in source', exact: true }).selectOption('missing')
    await save.getByRole('button', { name: 'Save view', exact: true }).click()
    const grid = page.getByTestId('saved-view-grid')
    await expect(grid.locator('article')).toHaveCount(1)
    await expect(grid).toContainText('Card A')
    const stored = admin ? state.views[0] : await page.evaluate(() => JSON.parse(sessionStorage.getItem('pokevault-saved-views-v1'))[0])
    expect(stored.definition.source).toMatchObject({ scope: 'pokedex', language: 'en', generation: 1, status: 'missing' })
    await page.getByRole('button', { name: 'Share as cart', exact: true }).click()
    const share = page.getByRole('dialog', { name: 'Cart snapshot link & QR code', exact: true })
    await expect(share.getByRole('textbox', { name: 'Cart link', exact: true })).toBeVisible()
    const snapshot = state.carts['C'.repeat(32)].items
    expect(snapshot).toHaveLength(1)
    expect(snapshot[0]).toMatchObject({ card_id: 'card1_en', variant_key: 'normal', quantity: 1 })
    await share.getByRole('button', { name: 'Close', exact: true }).click()
    // Reopening the view reevaluates current ownership; the exported cart stays fixed.
    state.preferences[0].owned = true
    await page.reload()
    await expect(grid.locator('article')).toHaveCount(0)
    await page.getByRole('button', { name: 'Edit filters', exact: true }).click()
    const edit = page.getByRole('dialog', { name: 'Edit saved view', exact: true })
    await expect(edit.getByRole('combobox', { name: 'Source', exact: true })).toHaveValue('pokedex')
    await expect(edit.getByRole('combobox', { name: 'Language', exact: true }).getByRole('option', { name: 'All enabled languages', exact: true })).toHaveCount(0)
    await expect(edit.getByRole('button', { name: 'Official set', exact: true })).toHaveCount(0)
    await edit.getByRole('combobox', { name: 'Ownership in source', exact: true }).selectOption('owned')
    await edit.getByRole('button', { name: 'Save view', exact: true }).click()
    await expect(grid.locator('article')).toHaveCount(2)
    expect(snapshot).toHaveLength(1)
    expect(state.writes.filter(write => write.path === '/api/cart')).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}


test('Admin visibility controls use the site colors and adopted public views become controllable', async ({ page }) => {
  const state = await fixture(page, { admin: true })
  const token = 'S'.repeat(32)
  state.shares[token].creator_type = 'public'
  await page.goto('/views/share/' + token)
  await expect(page.getByRole('button', { name: 'Hide view Shared B cards', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Adopt public view', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Adopt view', exact: true }).click()
  await expect(page).toHaveURL('/views/' + '1'.padStart(16, '0'))
  const actions = page.getByLabel('Saved view actions', { exact: true })
  const hide = actions.getByRole('button', { name: 'Hide view Shared B cards', exact: true })
  await expect(hide).toHaveClass(/text-green/)
  await hide.click()
  await expect.poll(() => state.views[0].is_public).toBe(false)
  const publish = actions.getByRole('button', { name: 'Publish view Shared B cards', exact: true })
  await expect(publish).toHaveClass(/text-red-500/)
  // The hidden icon must remain red even when the theme accent is green.
  await page.evaluate(() => document.documentElement.style.setProperty('--color-brand-red', '#00ff00'))
  await publish.hover()
  const [red, green, blue] = await publish.locator('svg').evaluate(icon => {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    context.fillStyle = getComputedStyle(icon).color
    context.fillRect(0, 0, 1, 1)
    return [...context.getImageData(0, 0, 1, 1).data]
  })
  expect(red).toBeGreaterThan(180)
  expect(green).toBeLessThan(120)
  expect(blue).toBeLessThan(120)
  await publish.click()
  await expect.poll(() => state.views[0].is_public).toBe(true)
  await expect(page.getByTestId('saved-view-grid').getByText(/^Owned /)).toHaveCount(0)
  expect(state.shares[token].view_id).toBe(state.views[0].id)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Published admin views remain visible after logout and guests can open and import them without editing the original', async ({ page }, testInfo) => {
  const state = await fixture(page, { admin: true })
  const id = 'V'.repeat(16)
  state.views.push({ id, name: 'Trainer wants', definition: source('Card A'), creator_type: 'admin', revision: 1, is_public: true, created_at: '2026-11-30T10:00:00Z' })
  state.views.push({ id: 'H'.repeat(16), name: 'Hidden admin filters', definition: source(), creator_type: 'admin', revision: 1, is_public: false })
  await page.goto('/views/' + id)
  await expect(page.getByRole('button', { name: 'Edit filters', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Logout', exact: true }).click()
  await page.goto('/views')
  const published = page.getByRole('region', { name: 'Published views', exact: true })
  await expect(published.getByRole('link', { name: /Trainer wants/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Hidden admin filters/ })).toHaveCount(0)
  await published.getByRole('link', { name: /Trainer wants/ }).click()
  await expect(page.getByRole('heading', { name: 'Trainer wants', exact: true })).toBeVisible()
  await expect(page.getByTestId('saved-view-grid').locator('article')).toHaveCount(2)
  await expect(page.getByLabel('Saved view actions').getByRole('button', { name: /Edit filters|Delete view|Hide view|Publish view/ })).toHaveCount(0)
  await expect(page.getByLabel('View creation date')).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId('saved-view-grid').locator('article')).toHaveCount(2)
  await page.screenshot({ path: testInfo.outputPath('published-view-guest.png'), animations: 'disabled' })
  await page.getByRole('button', { name: 'Import view', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'New live view', exact: true })
  await editor.getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Edit filters', exact: true })).toBeVisible()
  const own = await page.evaluate(() => JSON.parse(sessionStorage.getItem('pokevault-saved-views-v1')))
  expect(own).toHaveLength(1)
  expect(own[0].id).not.toBe(id)
  expect(state.views[0].name).toBe('Trainer wants')
  expect(state.requests.filter(request => ['PUT', 'DELETE'].includes(request.method) && request.path.startsWith('/api/saved-views/'))).toHaveLength(0)
  state.views[0].is_public = false
  await page.goto('/views/' + id)
  await expect(page.getByRole('alert')).toContainText('unavailable or hidden')
  await expect(page.getByTestId('saved-view-grid')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
