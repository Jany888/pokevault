import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import jsQR from 'jsqr'

const user = { id: 1, username: 'admin', role: 'admin', must_change_password: false }
const cards = [
  { id: 'card_en', name: 'Card A', number: '1', lang: 'en', set_id: 'set', set_ref: { id: 'set_en', name: 'Official Set', release_date: '2026-10-01' } },
  { id: 'card_ja', name: 'Card B', number: '2', lang: 'ja', set_id: 'set', set_ref: { id: 'set_ja', name: 'Japanese Set', release_date: '2026-11-01' } },
]
const item = (card_id = 'card_en', extra = {}) => ({ card_id, variant_key: 'normal', quantity: 1, kind: 'raw', company: 'PSA', grade: '10', special: 'standard', available: false, ...extra })
const key = row => JSON.stringify([row.card_id, row.variant_key, row.kind, row.company, row.grade, row.special])
const variants = [{ key: 'normal', name: 'Normal', is_custom: false }, { key: 'reverse holo', name: 'Reverse Holo', is_custom: false }]
const quote = (value, currency = 'USD', source = 'USD') => {
  const units = { USD: 1, EUR: .9, JPY: 150 }
  const amount = value * units[currency] / units[source], eur = value * .9 / units[source]
  return { amount, currency, source_amount: value, source_currency: source, bank_buy: amount, bank_sell: amount, provider: 'SLSP',
    ...(currency !== 'EUR' ? { eur_quote: { amount: eur, currency: 'EUR', bank_buy: eur, bank_sell: eur } } : {}) }
}

test('Removing a cart card requires confirmation and cancelling preserves it', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en', { quantity: 2 })] })
  await page.goto('/cart')
  const remove = page.getByRole('button', { name: 'Remove Card A from cart', exact: true })
  await remove.click()
  const confirmation = page.getByRole('dialog', { name: 'Remove cart card?', exact: true })
  await expect(confirmation).toContainText('2 copies')
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(1)
  expect(state.saved.items).toHaveLength(1)
  await remove.click()
  await confirmation.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(0)
  expect(state.saved.items).toEqual([])
})

async function fixture(page, { admin = false, initial = [], conflict = false, currency = 'USD', buyPercent = 100 } = {}) {
  if (admin) await page.addInitScript(user => {
    if (sessionStorage.getItem('cart-test-login')) return
    localStorage.setItem('token', 'cart-admin-token')
    localStorage.setItem('user', JSON.stringify(user))
    sessionStorage.setItem('cart-test-login', 'true')
  }, user)
  const state = { saved: { items: initial, revision: 0, buy_percent: buyPercent }, writes: [], requests: [], shares: {}, purchases: {}, conflicts: conflict, generated: 0, currency }
  state.shares['A'.repeat(32)] = { items: [item('card_ja', { variant_key: 'reverse holo', quantity: 2 })], expires_at: '2030-01-01' }
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method()
    const body = request.postData() && request.headers()['content-type']?.includes('application/json') ? request.postDataJSON() : null
    const authenticated = request.headers().authorization === 'Bearer cart-admin-token'
    state.requests.push({ path, method })
    if (!['GET', 'HEAD'].includes(method) && path !== '/api/cart/quote') state.writes.push({ path, method, body })
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: user })
    if (path === '/api/settings/' || path === '/api/settings/public-pricing') return route.fulfill({ json: { language: 'en', currency: state.currency, scanner_enabled: 'true' } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false } })
    if (path.startsWith('/api/images/')) return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) })
    if (path === '/api/cart') {
      if (!authenticated) return route.fulfill({ status: 401, json: {} })
      if (method === 'PUT') {
        if (state.conflicts) { state.conflicts = false; state.saved = { ...state.saved, items: [...state.saved.items, item('card_ja')], revision: state.saved.revision + 1 }; return route.fulfill({ status: 409, json: { detail: 'Cart changed' } }) }
        if (body.revision !== state.saved.revision) return route.fulfill({ status: 409, json: {} })
        state.saved = { items: body.items, revision: body.revision + 1, buy_percent: body.buy_percent ?? state.saved.buy_percent }
      }
      return route.fulfill({ json: state.saved })
    }
    if (path === '/api/cart/resolve-selection') {
      if (body.items.some(item => !cards.some(card => card.id === item.card_id))) return route.fulfill({ status: 404, json: { detail: 'A selected card is unavailable in the public catalogue' } })
      return route.fulfill({ json: { items: body.items.map(item => ({ ...item, quantity: 1 })) } })
    }
    if (path === '/api/cart/quote') {
      const rows = body.items.map(row => {
        const value = row.kind === 'raw' ? row.variant_key === 'reverse holo' ? 20 : 10 : row.company === 'ACE' ? null : Number(row.grade) < 10 ? 60 : 100
        return { ...row, key: key(row), card: cards.find(card => card.id === row.card_id), variant: variants.find(variant => variant.key === row.variant_key)?.name,
          price_quote: value == null ? null : quote(value, state.currency),
          buy_price_quote: row.buy_price != null ? quote(Number(row.buy_price), state.currency, row.buy_currency) : null,
          purchase_price_quote: row.buy_price != null ? quote(Number(row.buy_price), state.currency, row.buy_currency) : value != null ? quote(value * (body.buy_percent ?? 100) / 100, state.currency) : null }
      })
      const total = rows.reduce((sum, row) => sum + (row.price_quote?.amount || 0) * row.quantity, 0)
      const availableRows = rows.filter(row => (row.available_quantity ?? (row.available ? row.quantity : 0)) > 0).map(row => ({ ...row, quantity: row.available_quantity ?? row.quantity }))
      const available = availableRows.reduce((sum, row) => sum + (row.price_quote?.amount || 0) * row.quantity, 0)
      const buyTotal = selection => selection.some(row => row.buy_price != null) ? quote(selection.reduce((sum, row) => sum + (row.buy_price_quote?.amount || 0) * row.quantity, 0), state.currency, state.currency) : null
      const purchaseTotal = selection => selection.length ? quote(selection.reduce((sum, row) => sum + (row.purchase_price_quote?.amount || 0) * row.quantity, 0), state.currency, state.currency) : null
      return route.fulfill({ json: { items: rows, total_quote: quote(total, state.currency, state.currency), available_quote: quote(available, state.currency, state.currency),
        buy_percent: body.buy_percent ?? 100, buy_at_quote: quote(total * (body.buy_percent ?? 100) / 100, state.currency, state.currency), available_buy_at_quote: quote(available * (body.buy_percent ?? 100) / 100, state.currency, state.currency),
        buy_total_quote: buyTotal(rows), available_buy_quote: buyTotal(availableRows), buy_unset_quantity: rows.filter(row => row.buy_price == null).reduce((sum, row) => sum + row.quantity, 0),
        purchase_total_quote: purchaseTotal(rows), available_purchase_quote: purchaseTotal(availableRows), purchase_unpriced_quantity: rows.filter(row => !row.purchase_price_quote).reduce((sum, row) => sum + row.quantity, 0),
        unpriced_quantity: rows.filter(row => !row.price_quote).reduce((sum, row) => sum + row.quantity, 0) } })
    }
    if (path === '/api/cart/purchases') {
      if (method === 'POST') {
        if (!state.purchases[body.request_id]) {
          const selected = body.items.filter(row => !body.available_only || row.available).map(row => body.available_only ? { ...row, quantity: row.available_quantity ?? row.quantity } : row)
          const purchase = { id: body.request_id, created_at: '2026-11-22T14:00:00Z', revision: 0, currency: 'USD', buy_percent: body.buy_percent, available_only: body.available_only,
            quantity: selected.reduce((sum, row) => sum + row.quantity, 0), items: selected.map(row => ({ ...row, line_key: key(row), card: cards.find(card => card.id === row.card_id), variant: 'Normal',
              buy_price: row.buy_price ?? String(10 * body.buy_percent / 100), buy_currency: row.buy_currency || 'USD', price_quote: quote(10), buy_price_quote: quote(Number(row.buy_price ?? 10 * body.buy_percent / 100)), estimated: row.buy_price == null })) }
          purchase.paid_quote = quote(purchase.items.reduce((sum, row) => sum + Number(row.buy_price) * row.quantity, 0))
          state.purchases[purchase.id] = purchase
        }
        return route.fulfill({ json: state.purchases[body.request_id] })
      }
      return route.fulfill({ json: { purchases: Object.values(state.purchases), total: Object.keys(state.purchases).length, page: 1, page_size: 20 } })
    }
    const purchasePath = path.match(/^\/api\/cart\/purchases\/([^/]+)(\/(?:price|items))?$/)
    if (purchasePath) {
      const purchase = state.purchases[purchasePath[1]]
      if (!purchase) return route.fulfill({ status: 404, json: {} })
      if (method === 'DELETE' && !purchasePath[2]) {
        if (Number(url.searchParams.get('revision')) !== purchase.revision) return route.fulfill({ status: 409, json: {} })
        delete state.purchases[purchase.id]
        return route.fulfill({ json: { deleted: true, id: purchase.id } })
      }
      if (purchasePath[2]) {
        if (body.revision !== purchase.revision) return route.fulfill({ status: 409, json: {} })
        const row = purchase.items.find(row => row.line_key === body.line_key)
        if (purchasePath[2] === '/items' && method === 'DELETE') {
          purchase.items = purchase.items.filter(row => row.line_key !== body.line_key)
          if (!purchase.items.length) { delete state.purchases[purchase.id]; return route.fulfill({ json: { deleted: true, id: purchase.id } }) }
        } else if (purchasePath[2] === '/items') row.quantity = body.quantity
        else Object.assign(row, { buy_price: body.buy_price, buy_currency: body.buy_currency, estimated: false, buy_price_quote: quote(Number(body.buy_price)) })
        purchase.revision += 1
        purchase.quantity = purchase.items.reduce((sum, row) => sum + row.quantity, 0)
        purchase.paid_quote = quote(purchase.items.reduce((sum, row) => sum + Number(row.buy_price) * row.quantity, 0))
        if (method === 'DELETE') return route.fulfill({ json: { deleted: false, purchase } })
      }
      return route.fulfill({ json: purchase })
    }
    if (path === '/api/cart/catalogue') return route.fulfill({ json: { cards: cards.filter(card => card.lang === (url.searchParams.get('lang') || 'en')).map(card => ({ ...card, variants })), total: 1 } })
    if (path.startsWith('/api/cart/cards/')) return route.fulfill({ json: { ...cards.find(card => path.endsWith(card.id)), variants } })
    if (path === '/api/cart/shared-history') {
      if (!authenticated) return route.fulfill({ status: 401, json: {} })
      const sort = url.searchParams.get('sort') || 'newest', creator = url.searchParams.get('creator') || 'all', pageNumber = Number(url.searchParams.get('page') || 1)
      const rows = Object.entries(state.shares).map(([token, share]) => ({ token, editable: Boolean(share.editable), creator_type: share.creator_type || 'guest', creator_name: share.creator_name || 'Guest', created_at: share.created_at || '2026-12-01T10:00:00Z', expires_at: share.expires_at, expired: false, entry_count: share.items.length, quantity: share.items.reduce((sum, row) => sum + row.quantity, 0), storage_bytes: 800, buy_percent: share.buy_percent ?? 100 })).filter(row => creator === 'all' || row.creator_type === creator)
      rows.sort((a, b) => sort.startsWith('creator_') ? a.creator_name.localeCompare(b.creator_name) * (sort === 'creator_desc' ? -1 : 1) : a.created_at.localeCompare(b.created_at) * (sort === 'newest' ? -1 : 1))
      return route.fulfill({ json: { carts: rows.slice((pageNumber - 1) * 20, pageNumber * 20), total: rows.length, page: pageNumber, page_size: 20 } })
    }
    if (path.startsWith('/api/cart/shared-history/')) {
      const token = path.split('/').at(-1), shared = state.shares[token]
      if (!authenticated) return route.fulfill({ status: 401, json: {} })
      if (!shared) return route.fulfill({ status: 404, json: {} })
      if (method === 'DELETE') { delete state.shares[token]; return route.fulfill({ json: { deleted: true } }) }
      const rows = shared.items.map(row => ({ ...row, card: cards.find(card => card.id === row.card_id), variant: row.variant_key, price_quote: quote(10), purchase_price_quote: quote(10) }))
      return route.fulfill({ json: { items: rows, buy_percent: shared.buy_percent ?? 100, total_quote: quote(rows.reduce((sum, row) => sum + row.quantity * 10, 0)), purchase_total_quote: quote(20) } })
    }
    if (path === '/api/cart/shares') {
      const token = String(++state.generated).padStart(32, 'S')
      state.shares[token] = { items: structuredClone(body.items), buy_percent: body.buy_percent ?? 100, editable: Boolean(body.editable), availability_mode: body.availability_mode || 'device', revision: 0,
        created_at: '2026-12-05T10:00:00Z', creator_type: authenticated ? 'admin' : 'guest', creator_name: authenticated ? 'admin' : 'Guest', expires_at: authenticated ? null : '2030-01-01T00:00:00Z' }
      return route.fulfill({ json: { ...state.shares[token], token } })
    }
    if (path.startsWith('/api/cart/shares/')) {
      const shared = state.shares[path.split('/').at(-1)]
      if (shared && method === 'PUT') {
        if (!shared.editable) return route.fulfill({ status: 403, json: { detail: 'Snapshot' } })
        if (body.revision !== shared.revision) return route.fulfill({ status: 409, json: { detail: 'Cart changed' } })
        shared.items = structuredClone(body.items).map(row => shared.availability_mode === 'shared' ? row : { ...row, available: false, available_quantity: 0 })
        shared.buy_percent = body.buy_percent
        shared.revision += 1
      }
      return route.fulfill({ status: shared ? 200 : 404, json: shared || { detail: 'Expired' } })
    }
    if (path === '/api/checklists/collections/languages') return route.fulfill({ json: { languages: ['en', 'ja'] } })
    if (path === '/api/checklists/collections') return route.fulfill({ json: cards.filter(card => card.lang === url.searchParams.get('lang')).map(card => ({ ...card.set_ref, lang: card.lang })) })
    if (path === '/api/checklists/collections/set_en') return route.fulfill({ json: { list: { id: 4, type: 'collection', name: 'Official Set', required_quantity: 1, owned_quantity: 0 }, currency: 'USD', entries: [{ id: 1, card: cards[0], variant: 'Reverse Holo', variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 0, owned_value: 0, missing_value: 20, price_quote: quote(20) }] } })
    if (path === '/api/checklists/summary') return route.fulfill({ json: { total_value: 0, total_cards: 0, unique_cards: 0 } })
    if (path === '/api/checklists/lists') return route.fulfill({ json: [] })
    if (path === '/api/settings/scanner') return route.fulfill({ json: { provider: 'gemini', visual_verification: 'automatic', request_timeout_seconds: 60 } })
    const scan = { id: 7, total: 1, processed: 1, pending: 0, processing: 0, retrying: 0, failed: 0, attention: 1, active: 0,
      items: [{ id: 11, position: 0, status: 'done', resolved: false, has_image: false, recognized: { name: cards[0].name, language: 'en' },
        matches: [{ ...cards[0], catalogue_card_id: cards[0].id, can_add_to_cart: true, set: cards[0].set_ref.name, image: '/api/images/card/card_en/small', image_hd: '/api/images/card/card_en/large', price_quote: quote(10, state.currency) }] }] }
    if (path === '/api/cards/recognize/jobs') return route.fulfill({ json: method === 'POST' ? scan : { jobs: [scan] } })
    if (path === '/api/cards/recognize/jobs/7') return route.fulfill({ json: scan })
    return route.fulfill({ status: 404, json: { detail: path } })
  })
  return state
}

async function openCardEditor(page) {
  await page.goto('/collection/set_en')
  await page.getByRole('button', { name: 'Add Card A to cart', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Add to shopping cart', exact: true })
  await expect(editor.getByRole('combobox', { name: 'Card variant', exact: true })).toHaveValue('reverse holo')
  return editor
}

test('Purchase history edits quantities and confirms deletion of cards or whole purchases', async ({ page }, testInfo) => {
  const initial = [item('card_en', { quantity: 2, buy_price: '7', buy_currency: 'USD' }), item('card_ja', { buy_price: '5', buy_currency: 'USD' })]
  const state = await fixture(page, { admin: true, initial })
  await page.goto('/cart')
  const buy = async () => {
    await page.getByRole('button', { name: 'Buy', exact: true }).click()
    const confirm = page.getByRole('dialog', { name: 'Confirm purchase', exact: true })
    await confirm.getByRole('button', { name: 'Confirm purchase', exact: true }).click()
    await expect(confirm).toHaveCount(0)
  }
  await buy()
  await page.getByRole('button', { name: 'Purchases', exact: true }).click()
  const history = page.getByRole('dialog', { name: 'Purchase history', exact: true })
  await history.locator('button[aria-expanded="false"]').first().click()
  const quantity = history.getByRole('spinbutton', { name: 'Purchase 1 Card A quantity', exact: true })
  await quantity.fill('3')
  await quantity.press('Enter')
  await expect(history.getByText('$26.00', { exact: true })).toHaveCount(2)
  expect(state.saved.items[0].quantity).toBe(2)
  await history.getByRole('button', { name: 'Delete Card A from purchase', exact: true }).click()
  let confirmation = page.getByRole('dialog', { name: 'Delete card from purchase?', exact: true })
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(history.locator('article')).toHaveCount(2)
  await history.getByRole('button', { name: 'Delete Card A from purchase', exact: true }).click()
  confirmation = page.getByRole('dialog', { name: 'Delete card from purchase?', exact: true })
  await confirmation.getByRole('button', { name: 'Delete card', exact: true }).click()
  await expect(history.locator('article')).toHaveCount(1)
  await expect(history.getByText('$5.00', { exact: true })).toHaveCount(3)
  await page.screenshot({ path: testInfo.outputPath('purchase-card-actions.png'), animations: 'disabled' })
  await history.getByRole('button', { name: 'Delete Card B from purchase', exact: true }).click()
  confirmation = page.getByRole('dialog', { name: 'Delete card from purchase?', exact: true })
  await expect(confirmation).toContainText('last card')
  await confirmation.getByRole('button', { name: 'Delete card', exact: true }).click()
  await expect(history).toContainText('No purchases saved yet.')
  await history.getByRole('button', { name: 'Close', exact: true }).click()
  await buy()
  await page.getByRole('button', { name: 'Purchases', exact: true }).click()
  await history.getByRole('button', { name: 'Delete purchase', exact: true }).click()
  confirmation = page.getByRole('dialog', { name: 'Delete purchase?', exact: true })
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(history.locator('[data-purchase-id]')).toHaveCount(1)
  await history.getByRole('button', { name: 'Delete purchase', exact: true }).click()
  confirmation = page.getByRole('dialog', { name: 'Delete purchase?', exact: true })
  await confirmation.getByRole('button', { name: 'Delete purchase', exact: true }).click()
  await expect(history).toContainText('No purchases saved yet.')
  expect(state.saved.items).toHaveLength(2)
  expect(state.saved.items[0].quantity).toBe(2)
  expect(Object.keys(state.purchases)).toHaveLength(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Buy confirms a purchase, keeps the cart and lets the admin edit history prices', async ({ page }, testInfo) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en', { quantity: 2, buy_price: '7', buy_currency: 'USD' })] })
  await page.goto('/cart')
  await expect(page.getByRole('combobox', { name: 'Buy at percentage', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Card A available here', exact: true }).click()
  await page.getByRole('button', { name: 'Increase Card A available quantity', exact: true }).click()
  const inline = page.getByRole('textbox', { name: 'Card A buy price per card', exact: true })
  await inline.fill('-1')
  await page.getByRole('button', { name: 'Buy', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Confirm purchase', exact: true })).toHaveCount(0)
  await expect(inline).toHaveAttribute('aria-invalid', 'true')
  await inline.fill('8.5')
  // Clicking Buy also waits for the inline field's blur-save.
  await page.getByRole('button', { name: 'Buy', exact: true }).click()
  let confirmation = page.getByRole('dialog', { name: 'Confirm purchase', exact: true })
  await expect(confirmation).toContainText('$17.00')
  await expect(confirmation.getByRole('combobox', { name: 'Cards to record', exact: true })).toHaveValue('available')
  expect(Object.keys(state.purchases)).toHaveLength(0)
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(Object.keys(state.purchases)).toHaveLength(0)
  await page.getByRole('button', { name: 'Buy', exact: true }).click()
  confirmation = page.getByRole('dialog', { name: 'Confirm purchase', exact: true })
  await confirmation.getByRole('button', { name: 'Confirm purchase', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  expect(Object.keys(state.purchases)).toHaveLength(1)
  expect(state.saved.items).toHaveLength(1)
  expect(state.saved.items[0].buy_price).toBe('8.5')
  await page.getByRole('button', { name: 'Purchases', exact: true }).click()
  const history = page.getByRole('dialog', { name: 'Purchase history', exact: true })
  await history.locator('button[aria-expanded="false"]').first().click()
  const paid = history.getByRole('textbox', { name: 'Purchase 1 Card A buy price per card', exact: true })
  await expect(paid).toHaveValue('8.5')
  await paid.fill('9')
  await paid.press('Enter')
  await expect(history.getByText('$18.00', { exact: true })).toHaveCount(2)
  expect(state.saved.items[0].buy_price).toBe('8.5')
  await page.screenshot({ path: testInfo.outputPath('purchase-history.png'), animations: 'disabled' })
  await history.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(inline).toHaveValue('8.5')
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  expect(state.writes.every(write => write.path.startsWith('/api/cart'))).toBe(true)
})

test('Visible percentage picker and inline prices persist and share without an extra panel', async ({ page }) => {
  const state = await fixture(page)
  const editor = await openCardEditor(page)
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await page.getByRole('button', { name: 'Open shopping cart', exact: true }).click()
  const target = page.getByLabel('Cart buy totals', { exact: true })
  const picker = target.getByRole('combobox', { name: 'Buy at percentage', exact: true })
  await expect(picker).toHaveValue('100')
  await expect(picker).toBeVisible()
  await expect(page.getByRole('region', { name: 'Buy at market percentage', exact: true })).toHaveCount(0)
  await expect(picker.locator('option')).toHaveCount(7)
  await picker.selectOption('70')
  await expect(target).toContainText('$14.00')
  await expect(target).toContainText('€12.60')
  await page.getByRole('textbox', { name: 'Card A buy price per card', exact: true }).fill('5')
  await page.getByRole('textbox', { name: 'Card A buy price per card', exact: true }).press('Enter')
  await expect(page.getByLabel('Cart buy totals', { exact: true })).toContainText('$5.00')
  await page.getByRole('button', { name: 'Card A available here', exact: true }).click()
  await expect(target.getByText('$5.00', { exact: true })).toHaveCount(2)
  await page.reload()
  await expect(picker).toHaveValue('70')
  await expect(picker).toBeVisible()
  await page.getByRole('button', { name: 'Share / download QR', exact: true }).click()
  const shared = page.getByRole('dialog', { name: 'Cart link & QR code', exact: true })
  await expect(shared.getByRole('textbox', { name: 'Cart link' })).toBeVisible()
  expect(state.writes.find(write => write.path === '/api/cart/shares').body.buy_percent).toBe(70)
  await shared.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Scan cards', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Buy', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Purchases', exact: true })).toHaveCount(0)
  await page.goto('/scans/7')
  await expect(page).toHaveURL('/login')
  expect(state.requests.filter(request => request.path.startsWith('/api/cards/recognize'))).toEqual([])
})

test('Admin percentage target survives reloads and a shared target leaves it unchanged', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en', { quantity: 3, buy_price: '7', buy_currency: 'USD' })] })
  state.shares['A'.repeat(32)].buy_percent = 75
  await page.goto('/cart')
  const target = page.getByLabel('Cart buy totals', { exact: true })
  await target.getByRole('combobox', { name: 'Buy at percentage', exact: true }).selectOption('85')
  await expect(target).toContainText('$21.00')
  await expect.poll(() => state.saved.buy_percent).toBe(85)
  await expect(page.getByLabel('Cart buy totals', { exact: true })).toContainText('$21.00')
  await page.reload()
  await expect(target.getByRole('combobox', { name: 'Buy at percentage', exact: true })).toHaveValue('85')
  await page.goto('/cart/share/' + 'A'.repeat(32))
  const shared = page.getByRole('dialog', { name: 'Shared cart', exact: true })
  await expect(shared).toContainText('75% default')
  await expect(shared.getByRole('combobox', { name: 'Buy at percentage', exact: true })).toHaveCount(0)
  expect(state.saved.buy_percent).toBe(85)
})

test('Admin scans from the cart and adds a reviewed match with its own buy price', async ({ page }) => {
  const state = await fixture(page, { admin: true })
  await page.goto('/cart')
  await page.getByRole('button', { name: 'Scan cards', exact: true }).click()
  const scanner = page.getByRole('dialog').filter({ has: page.locator('input[type="file"]') })
  await scanner.locator('input[type="file"]').first().setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') })
  await scanner.getByRole('button', { name: 'Start scanning', exact: true }).click()
  await expect(page).toHaveURL('/scans/7')
  const result = page.locator('article').filter({ hasText: 'Card A' })
  await expect(result).toContainText('Official Set')
  await expect(result).toContainText('EN')
  await expect(result).toContainText('$10.00')
  await result.getByRole('button', { name: 'Add Card A to cart', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Add to shopping cart', exact: true })
  await expect(editor.getByRole('combobox', { name: 'Card variant', exact: true })).toHaveValue('normal')
  await editor.getByRole('textbox', { name: 'Buy price per card', exact: true }).fill('7')
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(editor).toHaveCount(0)
  expect(state.saved.items[0]).toMatchObject({ card_id: 'card_en', buy_price: '7', buy_currency: 'USD' })
  await page.goto('/cart')
  await expect(page.locator('article .cart-line-prices')).toContainText('$10.00')
  await expect(page.locator('article .cart-line-prices')).toContainText('$7.00')
  expect(state.writes.every(write => ['/api/cart', '/api/cards/recognize/jobs'].includes(write.path))).toBe(true)
})

test('Scanner matches open full card information and variants before adding selected copies', async ({ page }) => {
  const state = await fixture(page, { admin: true })
  await page.goto('/scans/7')
  const result = page.locator('article').filter({ hasText: 'Card A' })
  await expect(result.getByRole('img', { name: 'Card A', exact: true })).toHaveAttribute('src', '/api/images/card/card_en/small')
  await result.getByRole('button', { name: 'Compare with your photo', exact: true }).click()
  const comparison = page.getByRole('dialog', { name: 'Compare with your photo', exact: true })
  await expect(comparison.getByRole('img', { name: 'Card A', exact: true })).toHaveAttribute('src', '/api/images/card/card_en/large')
  await comparison.getByRole('button', { name: 'Close', exact: true }).click()
  expect(state.requests.filter(request => request.path.includes('/candidates/'))).toEqual([])
  await result.getByRole('button', { name: 'Details and variants for Card A', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'Card A', exact: true })
  await expect(details).toContainText('Official Set')
  await details.getByRole('combobox', { name: 'Card variant', exact: true }).selectOption('reverse holo')
  await details.getByRole('button', { name: 'Increase Card A reverse holo cart copies', exact: true }).click()
  await details.getByRole('button', { name: 'Add Card A to cart', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Add to shopping cart', exact: true })
  await expect(editor.getByRole('spinbutton', { name: 'Cart quantity', exact: true })).toHaveValue('2')
  await expect(editor.getByRole('combobox', { name: 'Card variant', exact: true })).toHaveValue('reverse holo')
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(editor).toHaveCount(0)
  expect(state.saved.items[0]).toMatchObject({ variant_key: 'reverse holo', quantity: 2 })
})

test('Guest buy prices remain separate from market prices, persist and can be cleared', async ({ page }) => {
  const state = await fixture(page)
  const editor = await openCardEditor(page)
  const price = editor.getByRole('textbox', { name: 'Buy price per card', exact: true })
  await price.fill('-1')
  await expect(editor.getByRole('button', { name: 'Add to cart', exact: true })).toBeDisabled()
  await price.fill('15,50')
  await editor.getByRole('combobox', { name: 'Buy currency', exact: true }).selectOption('EUR')
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await page.getByRole('button', { name: 'Open shopping cart', exact: true }).click()
  const card = page.locator('article')
  await expect(card.locator('.cart-line-prices')).toContainText('$20.00')
  await expect(card.locator('.cart-line-prices')).toContainText('$17.22')
  await expect(card.locator('.cart-line-prices')).toContainText('€15.50')
  await card.getByRole('button', { name: 'Card A available here', exact: true }).click()
  await page.reload()
  await expect(card.locator('.cart-line-prices')).toContainText('$17.22')
  await expect(card.getByRole('button', { name: 'Card A available here', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Share / download QR', exact: true }).click()
  const share = page.getByRole('dialog', { name: 'Cart link & QR code', exact: true })
  await expect(share.getByRole('textbox', { name: 'Cart link' })).toBeVisible()
  expect(state.writes.find(write => write.path === '/api/cart/shares').body.items[0]).toMatchObject({ buy_price: '15.5', buy_currency: 'EUR' })
  await share.getByRole('button', { name: 'Close', exact: true }).click()
  await card.getByRole('button', { name: 'Edit Card A cart card', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Edit cart card', exact: true })
  await expect(edit.getByRole('textbox', { name: 'Buy price per card', exact: true })).toHaveValue('15.5')
  await edit.getByRole('textbox', { name: 'Buy price per card', exact: true }).fill('')
  await edit.getByRole('button', { name: 'Save cart card', exact: true }).click()
  await expect(card.getByRole('textbox', { name: 'Card A buy price per card', exact: true })).toHaveValue('')
  await expect(card.locator('.cart-line-prices')).toContainText('$20.00')
  await expect(card.getByRole('button', { name: 'Card A available here', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(state.writes.every(write => write.path === '/api/cart/shares')).toBe(true)
})

test('Admin buy totals show JPY and EUR, survive saves, and adapt to display currency changes', async ({ page }, testInfo) => {
  const state = await fixture(page, { admin: true, currency: 'JPY', initial: [item('card_en', { quantity: 2, buy_price: '10', buy_currency: 'USD' })] })
  await page.goto('/cart')
  const card = page.locator('article')
  await card.getByRole('button', { name: 'Edit Card A cart card', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Edit cart card', exact: true })
  await edit.getByRole('textbox', { name: 'Buy price per card', exact: true }).fill('18')
  await edit.getByRole('combobox', { name: 'Buy currency', exact: true }).selectOption('EUR')
  await expect(edit.locator('fieldset [data-price-currency="JPY"]')).toContainText('¥3,000')
  await page.screenshot({ path: testInfo.outputPath('cart-buy-price-editor.png'), animations: 'disabled' })
  await edit.getByRole('button', { name: 'Save cart card', exact: true }).click()
  await expect(page.getByLabel('Cart buy totals', { exact: true })).toContainText('¥6,000')
  await expect(page.getByLabel('Cart buy totals', { exact: true })).toContainText('€36.00')
  await expect(card.locator('.cart-line-prices')).toContainText('¥1,500')
  await expect(card.locator('.cart-line-prices')).toContainText('¥3,000')
  await expect(card.locator('.cart-line-prices [data-price-currency="EUR"]')).toHaveCount(2)
  expect(state.saved.items[0]).toMatchObject({ buy_price: '18', buy_currency: 'EUR' })
  await page.screenshot({ path: testInfo.outputPath('cart-buy-prices.png'), fullPage: true, animations: 'disabled' })
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  state.currency = 'EUR'
  await page.reload()
  await expect(page.getByLabel('Cart buy totals', { exact: true })).toContainText('€36.00')
  await expect(card.locator('.cart-line-prices [data-price-currency="JPY"]')).toHaveCount(0)
  await expect(card.locator('.cart-line-prices')).toContainText('€18.00')
  expect(state.saved.items[0]).toMatchObject({ buy_price: '18', buy_currency: 'EUR' })
  expect(state.writes.every(write => write.path === '/api/cart')).toBe(true)
})

test('Collection navigation keeps the header cart icon without a duplicate cart tab', async ({ page }) => {
  await fixture(page, { admin: true })
  for (const path of ['/collection/set_en', '/binders', '/decks']) {
    await page.goto(path)
    await expect(page.getByRole('button', { name: 'Collections', exact: true }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Shopping cart', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open shopping cart', exact: true })).toBeVisible()
  }
})

test('Guest cart remembers variants and quantities for the session and can be emptied', async ({ page }) => {
  const state = await fixture(page)
  const editor = await openCardEditor(page)
  await editor.getByRole('spinbutton', { name: 'Cart quantity', exact: true }).fill('2')
  await editor.getByRole('spinbutton', { name: 'Cart quantity', exact: true }).press('Enter')
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await page.getByRole('button', { name: 'Open shopping cart', exact: true }).click()
  await expect(page).toHaveURL('/cart')
  await expect(page.locator('article')).toHaveCount(1)
  await expect(page.locator('article')).toContainText('Reverse Holo')
  await expect(page.getByRole('spinbutton', { name: 'Card A cart quantity', exact: true })).toHaveValue('2')
  await expect(page.getByLabel('Cart market totals', { exact: true }).getByText('$40.00', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Card A available here', exact: true }).click()
  await page.getByRole('combobox', { name: 'Cart availability', exact: true }).selectOption('available')
  await expect(page.locator('article')).toHaveCount(1)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Card A available here', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Empty cart', exact: true }).click()
  await page.getByRole('dialog', { name: 'Empty shopping cart', exact: true }).getByRole('button', { name: 'Empty cart', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('article')).toHaveCount(0)
  expect(state.writes).toEqual([])
})

test('Guest can browse the public catalogue and edit RAW or graded cart conditions', async ({ page }) => {
  await fixture(page)
  await page.goto('/cart')
  await page.getByRole('button', { name: 'Add cards', exact: true }).click()
  const catalogue = page.getByRole('dialog', { name: 'Select Database Card', exact: true })
  await catalogue.getByRole('combobox', { name: 'Card language', exact: true }).selectOption('ja')
  await catalogue.getByRole('button', { name: 'Select', exact: true }).click()
  let editor = page.getByRole('dialog', { name: 'Add to shopping cart', exact: true })
  await editor.getByRole('combobox', { name: 'Card condition', exact: true }).selectOption('graded')
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(page.locator('article')).toContainText('PSA 10')
  await page.getByRole('button', { name: 'Edit Card B cart card', exact: true }).click()
  editor = page.getByRole('dialog', { name: 'Edit cart card', exact: true })
  await editor.getByRole('combobox', { name: 'Grading company', exact: true }).selectOption('ACE')
  await editor.getByRole('button', { name: 'Save cart card', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(page.locator('article')).toContainText('ACE 10')
  await expect(page.getByText('1 copies have no estimate and are excluded from the total.')).toBeVisible()
})

for (const admin of [false, true]) test(`Editable shared carts clear and refill without deleting the link or changing the personal cart (${admin ? 'admin' : 'guest'})`, async ({ page }, testInfo) => {
  if (!admin) await page.addInitScript(item => sessionStorage.setItem('shopping-cart-session-v1', JSON.stringify({ items: [item], buy_percent: 100 })), item('card_en', { quantity: 3 }))
  const state = await fixture(page, { admin, initial: [item('card_en', { quantity: 3 })] })
  await page.goto('/cart')
  await page.getByRole('button', { name: 'Share editable cart', exact: true }).click()
  const sharing = page.getByRole('dialog', { name: 'Editable cart link & QR code', exact: true })
  await expect(sharing.getByRole('combobox', { name: 'Shared cart availability mode' })).toHaveValue('shared')
  await sharing.getByRole('button', { name: 'Create editable cart', exact: true }).click()
  const token = (await sharing.getByRole('textbox', { name: 'Cart link', exact: true }).inputValue()).split('/').at(-1)
  await sharing.getByRole('button', { name: 'Open editable cart', exact: true }).click()
  const shared = page.getByRole('dialog', { name: 'Shared cart', exact: true })
  await expect(shared).toContainText('Everyone with this link can edit this cart')
  await shared.getByRole('button', { name: 'Increase Card A cart quantity', exact: true }).click()
  await expect(shared.getByRole('spinbutton', { name: 'Card A cart quantity', exact: true })).toHaveValue('4')
  const available = shared.getByRole('spinbutton', { name: 'Card A available quantity', exact: true })
  await available.fill('2')
  await available.press('Enter')
  await expect.poll(() => state.shares[token].items[0].available_quantity).toBe(2)
  await expect(shared).toContainText('Found 2 of 4')
  await page.screenshot({ path: testInfo.outputPath('editable-shared-cart.png'), fullPage: true })
  const expires = state.shares[token].expires_at
  await shared.getByRole('button', { name: 'Clear shared cart', exact: true }).click()
  const clear = page.getByRole('dialog', { name: 'Clear shared cart?', exact: true })
  await clear.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(state.shares[token].items).toHaveLength(1)
  await shared.getByRole('button', { name: 'Clear shared cart', exact: true }).click()
  await clear.getByRole('button', { name: 'Clear shared cart', exact: true }).click()
  await expect(shared.locator('article')).toHaveCount(0)
  expect(state.shares[token].items).toEqual([])
  expect(state.shares[token].expires_at).toBe(expires)
  await shared.getByRole('button', { name: 'Add cards to shared cart', exact: true }).click()
  await page.getByRole('dialog', { name: 'Select Database Card', exact: true }).getByRole('button', { name: 'Select', exact: true }).click()
  await page.getByRole('dialog', { name: 'Add to shopping cart', exact: true }).getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(shared.locator('article')).toHaveCount(1)
  expect(state.shares[token].items[0].quantity).toBe(1)
  await shared.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: 'Card A cart quantity', exact: true })).toHaveValue('3')
  await page.getByRole('button', { name: 'Cart history', exact: true }).click()
  const history = page.getByRole('dialog', { name: 'Cart history', exact: true })
  await expect(history).toContainText('Editable shared cart')
  if (admin) await expect(history.getByRole('button', { name: /Delete .* shared cart/ })).toHaveCount(0)
  else await history.getByRole('button', { name: /Editable shared cart/ }).click()
  if (admin) expect(state.saved.items[0].quantity).toBe(3)
})

test('Editable cart visitors share counts and retry a concurrent edit without dropping cards', async ({ page, browser }) => {
  const first = await fixture(page)
  const token = 'A'.repeat(32)
  first.shares[token] = { items: [item('card_en', { quantity: 3, available_quantity: 0 })], editable: true, availability_mode: 'shared', revision: 0, expires_at: '2030-01-01' }
  const other = await browser.newContext({ viewport: page.viewportSize() })
  try {
    const secondPage = await other.newPage()
    const second = await fixture(secondPage)
    second.shares = first.shares
    await page.goto('/cart/share/' + token)
    await secondPage.goto('/cart/share/' + token)
    const shared = page.getByRole('dialog', { name: 'Shared cart', exact: true })
    await shared.getByRole('button', { name: 'Increase Card A available quantity', exact: true }).click()
    await expect.poll(() => first.shares[token].items[0].available_quantity).toBe(1)
    await secondPage.reload()
    await expect(secondPage.getByRole('dialog', { name: 'Shared cart', exact: true }).getByRole('spinbutton', { name: 'Card A available quantity', exact: true })).toHaveValue('1')
    let conflict = true
    await page.route('**/api/cart/shares/' + token, async route => {
      if (route.request().method() === 'PUT' && conflict) {
        conflict = false
        first.shares[token].items.push(item('card_ja'))
        first.shares[token].revision += 1
        return route.fulfill({ status: 409, json: { detail: 'Cart changed' } })
      }
      return route.fallback()
    })
    await shared.getByRole('button', { name: 'Increase Card A cart quantity', exact: true }).click()
    await expect(shared.locator('article')).toHaveCount(2)
    expect(first.shares[token].items.find(row => row.card_id === 'card_en').quantity).toBe(4)
    expect(first.shares[token].items.find(row => row.card_id === 'card_ja').quantity).toBe(1)
    await secondPage.reload()
    await expect(secondPage.getByRole('dialog', { name: 'Shared cart', exact: true }).locator('article')).toHaveCount(2)
  } finally { await other.close() }
})

test('Editable carts can keep availability counters separate for each device', async ({ page, browser }) => {
  const first = await fixture(page)
  const token = 'A'.repeat(32)
  first.shares[token] = { items: [item('card_en', { quantity: 3 })], editable: true, availability_mode: 'device', revision: 0, expires_at: '2030-01-01' }
  await page.goto('/cart/share/' + token)
  await page.getByRole('dialog', { name: 'Shared cart', exact: true }).getByRole('button', { name: 'Increase Card A available quantity', exact: true }).click()
  const other = await browser.newContext({ viewport: page.viewportSize() })
  try {
    const secondPage = await other.newPage()
    const second = await fixture(secondPage)
    second.shares = first.shares
    await secondPage.goto('/cart/share/' + token)
    await expect(secondPage.getByRole('dialog', { name: 'Shared cart', exact: true }).getByRole('spinbutton', { name: 'Card A available quantity', exact: true })).toHaveValue('0')
  } finally { await other.close() }
})

test('Card views show cart-copy controls and card details can reduce existing copies', async ({ page }, testInfo) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en', { quantity: 2, variant_key: 'reverse holo' })] })
  await page.goto('/collection/set_en')
  const copies = page.getByRole('spinbutton', { name: 'Card A reverse holo cart copies', exact: true })
  await expect(copies).toHaveValue('2')
  await page.getByRole('button', { name: 'Decrease Card A reverse holo cart copies', exact: true }).click()
  await expect(copies).toHaveValue('1')
  await page.getByRole('button', { name: 'Decrease Card A reverse holo cart copies', exact: true }).click()
  await expect.poll(() => state.saved.items.length).toBe(0)
  await page.getByRole('button', { name: 'Increase Card A reverse holo cart copies', exact: true }).click()
  await page.getByRole('button', { name: 'Increase Card A reverse holo cart copies', exact: true }).click()
  await page.getByRole('button', { name: 'Add Card A to cart', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Add to shopping cart', exact: true })
  await expect(editor.getByRole('spinbutton', { name: 'Cart quantity', exact: true })).toHaveValue('3')
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await page.goto('/cart')
  await page.locator('article').getByRole('button', { name: 'Card A', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'Card A', exact: true })
  const detailCopies = details.getByRole('spinbutton', { name: 'Card A reverse holo cart copies', exact: true })
  await expect(detailCopies).toHaveValue('3')
  await details.getByRole('button', { name: 'Decrease Card A reverse holo cart copies', exact: true }).click()
  await expect(detailCopies).toHaveValue('2')
  expect(state.saved.items[0].quantity).toBe(2)
  await page.screenshot({ path: testInfo.outputPath('card-cart-copies.png'), fullPage: true })
})

test('Cart availability stays on one line at phone and tablet widths', async ({ page }) => {
  await fixture(page, { admin: true, initial: [item('card_en', { quantity: 99 }), item('card_ja')] })
  await page.goto('/cart')
  for (const width of [360, 430, 550, 768]) {
    await page.setViewportSize({ width, height: 900 })
    const button = page.getByRole('button', { name: 'Card A available here', exact: true })
    await expect(button).toContainText('0/99')
    const dimensions = await button.evaluate(element => {
      const span = element.querySelector('span'), rect = element.getBoundingClientRect()
      return { labelHeight: span.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(span).lineHeight), width: element.clientWidth, contentWidth: element.scrollWidth, right: rect.right, viewport: innerWidth }
    })
    expect(dimensions.labelHeight).toBeLessThanOrEqual(dimensions.lineHeight + 1)
    expect(dimensions.contentWidth).toBeLessThanOrEqual(dimensions.width + 1)
    expect(dimensions.right).toBeLessThanOrEqual(dimensions.viewport)
  }
})

test('Shared cart grid fits its window and shows full finish and RAW labels', async ({ page }, testInfo) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en')] })
  state.shares['A'.repeat(32)].items = [item('card_en'), item('card_en', { variant_key: 'reverse holo' }), item('card_ja'), item('card_ja', { variant_key: 'reverse holo' })]
  await page.goto('/cart/share/' + 'A'.repeat(32))
  const dialog = page.getByRole('dialog', { name: 'Shared cart', exact: true })
  await expect(dialog.locator('article')).toHaveCount(4)
  for (const article of await dialog.locator('article').all()) {
    expect((await article.boundingBox()).width).toBeGreaterThanOrEqual(224)
    const raw = article.getByTitle('RAW (ungraded)', { exact: true })
    await expect(raw).toBeVisible()
    expect(await raw.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    for (const tag of await article.locator('.card-variant-tags > span').all()) expect(await tag.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  }
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await dialog.getByTitle('RAW (ungraded)', { exact: true }).first().scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('shared-cart-readable.png'), fullPage: true })
})

test('Missing shared cart links show a window and keep the admin cart', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en', { quantity: 3 })] })
  await page.goto('/cart/share/' + 'Z'.repeat(32))
  const missing = page.getByRole('dialog', { name: "Cart doesn't exist", exact: true })
  await expect(missing).toContainText('deleted, has expired, or the link is incorrect')
  await missing.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page).toHaveURL('/cart')
  await expect(page.getByRole('spinbutton', { name: 'Card A cart quantity', exact: true })).toHaveValue('3')
  expect(state.writes).toEqual([])
})

test('Shared cart temporary errors offer retry and preserve the guest cart', async ({ page }) => {
  await fixture(page)
  let failing = true
  await page.route('**/api/cart/shares/' + 'A'.repeat(32), route => failing ? route.fulfill({ status: 503, json: { detail: 'Temporary outage' } }) : route.fallback())
  await page.goto('/cart/share/' + 'A'.repeat(32))
  const error = page.getByRole('dialog', { name: 'Could not open cart', exact: true })
  await expect(error).toContainText('Please try again')
  failing = false
  await error.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page).toHaveURL('/cart')
  await expect(page.locator('article')).toContainText('Card B')
})

test('Reopening a revoked guest link checks the server before replacing the current cart', async ({ page }) => {
  const state = await fixture(page)
  const token = 'A'.repeat(32)
  const openWithoutReload = () => page.evaluate(token => {
    window.history.pushState(null, '', `/cart/share/${token}`)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, token)
  await page.goto('/cart/share/' + token)
  await expect(page).toHaveURL('/cart')
  await page.getByRole('button', { name: 'Increase Card B cart quantity', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: 'Card B cart quantity', exact: true })).toHaveValue('3')
  delete state.shares[token]
  await openWithoutReload()
  const missing = page.getByRole('dialog', { name: "Cart doesn't exist", exact: true })
  await expect(missing).toBeVisible()
  await missing.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: 'Card B cart quantity', exact: true })).toHaveValue('3')
  state.shares[token] = { items: [item('card_en')] }
  await openWithoutReload()
  await expect(page).toHaveURL('/cart')
  await expect(page.locator('article')).toContainText('Card A')
})

test('Settings shared cart history sorts creators, shows details and confirms link deletion', async ({ page }, testInfo) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en', { quantity: 3 })] })
  state.shares['B'.repeat(32)] = { creator_name: 'Trainer', creator_type: 'admin', created_at: '2026-11-30T12:00:00Z', expires_at: null, items: [item('card_en')] }
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Cart history', exact: true }).click()
  const history = page.getByRole('region', { name: 'Shared cart history', exact: true })
  await expect(history).toContainText('2 shared carts')
  expect(state.requests.some(request => request.path.startsWith('/api/cart/shared-history/'))).toBe(false)
  await history.getByRole('combobox', { name: 'Sort shared carts', exact: true }).selectOption('creator_desc')
  await expect(history.locator('article').first()).toContainText('Trainer')
  await history.getByRole('combobox', { name: 'Shared cart creator', exact: true }).selectOption('admin')
  await expect(history.locator('article')).toHaveCount(1)
  await history.getByRole('button', { name: 'Details for Trainer cart', exact: true }).click()
  await expect(history.getByRole('list', { name: 'Shared cart cards', exact: true })).toContainText('Card A')
  await expect(history).toContainText('RAW (ungraded)')
  await expect(history.getByRole('link', { name: 'Open shared cart', exact: true })).toHaveAttribute('href', '/cart/share/' + 'B'.repeat(32))
  expect(await history.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('shared-cart-history.png'), fullPage: true })
  await history.getByRole('button', { name: 'Delete Trainer shared cart', exact: true }).click()
  let confirm = page.getByRole('dialog', { name: 'Delete shared cart?', exact: true })
  await expect(confirm).toContainText('link and QR code will stop working')
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(state.shares['B'.repeat(32)]).toBeTruthy()
  await history.getByRole('button', { name: 'Delete Trainer shared cart', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete shared cart?', exact: true }).getByRole('button', { name: 'Delete cart', exact: true }).click()
  await expect(history).toContainText('No shared carts found')
  expect(state.shares['B'.repeat(32)]).toBeUndefined()
  expect(state.saved.items[0].quantity).toBe(3)
  await page.goto('/cart/share/' + 'B'.repeat(32))
  await expect(page.getByRole('dialog', { name: "Cart doesn't exist", exact: true })).toBeVisible()
})

test('Settings cart history has pagination above and below and an empty state', async ({ page }) => {
  const state = await fixture(page, { admin: true })
  state.shares = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [String(index).padStart(32, 'H'), { creator_name: 'Trainer', creator_type: 'admin', items: [item()] }]))
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Cart history', exact: true }).click()
  const history = page.getByRole('region', { name: 'Shared cart history', exact: true })
  await expect(history.locator('article')).toHaveCount(20)
  await expect(history.getByRole('button', { name: 'Next', exact: true })).toHaveCount(2)
  await history.getByRole('button', { name: 'Next', exact: true }).first().click()
  await expect(history.locator('article')).toHaveCount(5)
  await history.getByRole('combobox', { name: 'Shared cart creator', exact: true }).selectOption('guest')
  await expect(history).toContainText('No shared carts found')
})

test('Opening shared carts replaces only the guest session cart and invalid links preserve it', async ({ page }) => {
  const state = await fixture(page)
  const editor = await openCardEditor(page)
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await page.goto('/cart/share/' + 'A'.repeat(32))
  await expect(page).toHaveURL('/cart')
  await expect(page.locator('article')).toHaveCount(1)
  await expect(page.locator('article')).toContainText('Card B')
  await expect(page.getByRole('spinbutton', { name: 'Card B cart quantity', exact: true })).toHaveValue('2')
  await page.getByRole('button', { name: 'Card B available here', exact: true }).click()
  expect(state.shares['A'.repeat(32)].items[0].available).toBe(false)
  await page.goto('/cart/share/' + 'Z'.repeat(32))
  await expect(page.getByRole('alert')).toContainText('Your existing cart was not replaced')
  await page.goto('/cart')
  await expect(page.locator('article')).toContainText('Card B')
  await expect(page.getByRole('button', { name: 'Card B available here', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(state.writes).toEqual([])
})

test('Admin saved cart survives reloads and a shared cart opens in an isolated window', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en', { quantity: 3 })] })
  await page.goto('/cart/share/' + 'A'.repeat(32))
  const shared = page.getByRole('dialog', { name: 'Shared cart', exact: true })
  await expect(shared.locator('article')).toContainText('Card B')
  await expect(shared).toContainText('Your permanent admin cart is unchanged')
  await shared.getByRole('button', { name: 'Card B available here', exact: true }).click()
  expect(state.saved.items).toEqual([item('card_en', { quantity: 3 })])
  await shared.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page).toHaveURL('/cart')
  await expect(page.locator('article')).toContainText('Card A')
  await expect(page.getByRole('spinbutton', { name: 'Card A cart quantity', exact: true })).toHaveValue('3')
  await page.reload()
  await expect(page.getByRole('spinbutton', { name: 'Card A cart quantity', exact: true })).toHaveValue('3')
  expect(state.writes).toEqual([])
})

test('Add all from a snapshot merges quantities and grades without replacing my cart or found marks', async ({ page }) => {
  const state = await fixture(page, { admin: true, buyPercent: 85, initial: [
    item('card_en', { quantity: 2, buy_price: '7', buy_currency: 'USD' }), item('card_ja'),
  ] })
  const token = 'A'.repeat(32)
  state.shares[token] = { buy_percent: 70, items: [
    item('card_en', { quantity: 3, buy_price: '9', buy_currency: 'EUR', available: true, available_quantity: 2 }),
    item('card_en', { variant_key: 'reverse holo', quantity: 2, kind: 'graded', company: 'CGC', grade: '9.5', buy_price: '40', buy_currency: 'USD' }),
    item('card_ja', { variant_key: 'reverse holo', quantity: 2 }),
  ] }
  const original = structuredClone(state.shares[token])
  await page.goto('/cart')
  await page.getByRole('button', { name: 'Card A available here', exact: true }).click()
  await page.goto('/cart/share/' + token)
  const shared = page.getByRole('dialog', { name: 'Shared cart', exact: true })
  await expect(shared.locator('article')).toHaveCount(3)
  await shared.getByRole('button', { name: 'Add all to my cart', exact: true }).click()
  await expect(shared).toHaveCount(0)
  await expect(page).toHaveURL('/cart')
  await expect(page.locator('article')).toHaveCount(4)
  expect(state.saved.buy_percent).toBe(85)
  expect(state.saved.items.find(row => row.card_id === 'card_en' && row.kind === 'raw')).toMatchObject({ quantity: 5, buy_price: '7', buy_currency: 'USD' })
  expect(state.saved.items.find(row => row.kind === 'graded')).toMatchObject({ quantity: 2, company: 'CGC', grade: '9.5', buy_price: '40', buy_currency: 'USD' })
  expect(state.saved.items.reduce((sum, row) => sum + row.quantity, 0)).toBe(10)
  expect(state.saved.items.every(row => row.available === false && row.available_quantity === 0)).toBe(true)
  expect(state.shares[token]).toEqual(original)
  const raw = page.locator('article').filter({ has: page.getByRole('spinbutton', { name: 'Card A cart quantity', exact: true }) }).filter({ hasText: 'RAW (ungraded)' })
  await expect(raw.getByRole('button', { name: 'Card A available here', exact: true })).toContainText('1/5')
  expect(state.writes.filter(write => write.path === '/api/cart' && write.method === 'PUT')).toHaveLength(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Snapshot adds retry cart conflicts and preserve cards added in another window', async ({ page }) => {
  const state = await fixture(page, { admin: true, conflict: true, initial: [item('card_en')] })
  await page.goto('/cart/share/' + 'A'.repeat(32))
  await page.getByRole('dialog', { name: 'Shared cart', exact: true }).getByRole('button', { name: 'Add all to my cart', exact: true }).click()
  await expect(page).toHaveURL('/cart')
  await expect(page.locator('article')).toHaveCount(3)
  expect(state.saved.items.find(row => row.card_id === 'card_ja' && row.variant_key === 'normal').quantity).toBe(1)
  expect(state.saved.items.find(row => row.card_id === 'card_ja' && row.variant_key === 'reverse holo').quantity).toBe(2)
  expect(state.writes.filter(write => write.path === '/api/cart' && write.method === 'PUT')).toHaveLength(2)
})

test('A snapshot with an unavailable card cannot partially change my cart', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en')] })
  state.shares['A'.repeat(32)].items.push(item('deleted_en'))
  const original = structuredClone(state.saved)
  await page.goto('/cart/share/' + 'A'.repeat(32))
  const shared = page.getByRole('dialog', { name: 'Shared cart', exact: true })
  await shared.getByRole('button', { name: 'Add all to my cart', exact: true }).click()
  await expect(shared.getByRole('alert')).toContainText('unavailable')
  expect(state.saved).toEqual(original)
  expect(state.writes.some(write => write.path === '/api/cart' && write.method === 'PUT')).toBe(false)
})

test('Admin cart retries conflicts without losing another windows cards', async ({ page }) => {
  const state = await fixture(page, { admin: true, conflict: true })
  const editor = await openCardEditor(page)
  state.writes.length = 0
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await page.goto('/cart')
  await expect(page.locator('article')).toHaveCount(2)
  expect(state.saved.items.map(row => row.card_id).sort()).toEqual(['card_en', 'card_ja'])
  expect(state.writes.filter(write => write.path === '/api/cart')).toHaveLength(2)
  expect(state.writes.every(write => write.path.startsWith('/api/cart'))).toBe(true)
})

test('Cart QR scans to the shared snapshot and downloads as a PNG', async ({ page }, testInfo) => {
  const state = await fixture(page)
  const editor = await openCardEditor(page)
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await page.goto('/cart')
  await page.getByRole('button', { name: 'Share / download QR', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Cart link & QR code', exact: true })
  const image = dialog.getByRole('img', { name: 'QR code for Shopping cart', exact: true })
  await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true)
  const pixels = await image.evaluate(node => {
    const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 256
    const context = canvas.getContext('2d'); context.imageSmoothingEnabled = false; context.drawImage(node, 0, 0, 256, 256)
    return Array.from(context.getImageData(0, 0, 256, 256).data)
  })
  const decoded = jsQR(new Uint8ClampedArray(pixels), 256, 256)
  const link = await dialog.getByRole('textbox', { name: 'Cart link', exact: true }).inputValue()
  expect(decoded.data).toBe(link)
  expect(new URL(link).pathname).toMatch(/^\/cart\/share\/[A-Za-z0-9_-]{32}$/)
  await expect(dialog).toContainText('Guest link expires')
  const pending = page.waitForEvent('download')
  await dialog.getByRole('link', { name: 'Download QR code (PNG)', exact: true }).click()
  const download = await pending
  expect(download.suggestedFilename()).toBe('shopping-cart-qr.png')
  const stream = await download.createReadStream()
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  const bytes = Buffer.concat(chunks)
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  expect(bytes).toEqual(Buffer.from((await image.getAttribute('src')).split(',')[1], 'base64'))
  expect((await image.getAttribute('src')).startsWith('data:image/png;base64,')).toBe(true)
  expect(state.shares[new URL(link).pathname.split('/').at(-1)].items[0].variant_key).toBe('reverse holo')
  await dialog.screenshot({ path: testInfo.outputPath('cart-qr.png'), animations: 'disabled' })
})

test('Separate guest sessions keep independent carts', async ({ page, context }) => {
  await fixture(page)
  const editor = await openCardEditor(page)
  await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(editor).toHaveCount(0)
  const another = await context.newPage()
  await fixture(another)
  await another.goto('/cart')
  await expect(another.locator('article')).toHaveCount(0)
  await another.goto('/cart/share/' + 'A'.repeat(32))
  await expect(another.locator('article')).toContainText('Card B')
  await page.goto('/cart')
  await expect(page.locator('article')).toContainText('Card A')
  await another.close()
})

test('Device-local availability stays out of the admin cart and QR snapshot', async ({ page, browser }, testInfo) => {
  const initial = [item('card_en', { quantity: 3, available: true })]
  const state = await fixture(page, { admin: true, initial })
  await page.goto('/cart')
  const found = page.getByRole('button', { name: 'Card A available here', exact: true })
  await expect(found).toHaveAttribute('aria-pressed', 'false')
  await found.click()
  await expect(found).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(found).toHaveAttribute('aria-pressed', 'true')
  const stepper = await page.locator('.cart-line-controls .quantity-input').boundingBox()
  const toggle = await found.boundingBox()
  expect(stepper.width).toBeLessThan(100)
  expect(Math.abs(stepper.y - toggle.y)).toBeLessThan(2)
  expect(toggle.x).toBeGreaterThan(stepper.x)
  await page.screenshot({ path: testInfo.outputPath('cart-device-availability.png'), fullPage: true, animations: 'disabled' })
  expect(state.writes).toEqual([])
  await page.getByRole('button', { name: 'Share / download QR', exact: true }).click()
  const share = page.getByRole('dialog', { name: 'Cart link & QR code', exact: true })
  await expect(share.getByRole('textbox', { name: 'Cart link' })).toBeVisible()
  expect(state.writes.find(write => write.path === '/api/cart/shares').body.items[0].available).toBe(false)
  const otherDevice = await browser.newContext({ viewport: page.viewportSize() })
  try {
    const otherPage = await otherDevice.newPage()
    await fixture(otherPage, { admin: true, initial })
    await otherPage.goto('/cart')
    await expect(otherPage.getByRole('button', { name: 'Card A available here', exact: true })).toHaveAttribute('aria-pressed', 'false')
  } finally { await otherDevice.close() }
})

test('Device-local availability persists for a reopened shared link and leaves the admin cart separate', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en')] })
  const link = '/cart/share/' + 'A'.repeat(32)
  await page.goto(link)
  let shared = page.getByRole('dialog', { name: 'Shared cart', exact: true })
  await shared.getByRole('button', { name: 'Card B available here', exact: true }).click()
  await expect(shared.getByRole('button', { name: 'Card B available here', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await shared.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Card A available here', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await page.goto(link)
  shared = page.getByRole('dialog', { name: 'Shared cart', exact: true })
  await expect(shared.getByRole('button', { name: 'Card B available here', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(state.writes).toEqual([])
})


test('Cart bulk availability stays on this device and removal saves once', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item(), item('card_ja')] })
  await page.goto('/cart')
  await expect(page.locator('article')).toHaveCount(2)
  await page.getByRole('button', { name: 'Select cards', exact: true }).click()
  await page.getByRole('button', { name: 'Select visible', exact: true }).click()
  await page.getByRole('button', { name: 'Mark available here', exact: true }).click()
  await expect(page.getByRole('button', { name: /available here$/ })).toHaveCount(2)
  await expect.poll(async () => await page.locator('article[data-available="true"]').count()).toBe(2)
  expect(state.writes.filter(row => row.path === '/api/cart')).toHaveLength(0)
  await page.getByRole('button', { name: 'Select cards', exact: true }).click()
  await page.getByRole('button', { name: 'Select visible', exact: true }).click()
  await page.getByRole('button', { name: 'Remove selected', exact: true }).click()
  await page.getByRole('dialog', { name: 'Remove selected cart cards?', exact: true }).getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(0)
  expect(state.writes.filter(row => row.path === '/api/cart')).toHaveLength(1)
})


test('Cart detail navigation follows the current filter without changing the cart', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en'), item('card_ja')] })
  await page.route('**/api/cart/cards/*', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)
    return route.fulfill({ json: { ...cards.find(row => row.id === id), variants } })
  })
  await page.goto('/cart')
  await page.getByRole('button', { name: 'Card A', exact: true }).click()
  const first = page.getByRole('dialog', { name: 'Card A', exact: true })
  await first.getByRole('button', { name: 'Next card', exact: true }).click()
  const second = page.getByRole('dialog', { name: 'Card B', exact: true })
  await expect(second).toBeVisible()
  await second.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search cart', exact: true }).fill('Card A')
  await expect(page.locator('article')).toHaveCount(1)
  await page.getByRole('button', { name: 'Card A', exact: true }).click()
  await expect(first).toBeVisible()
  await expect(first.getByRole('navigation', { name: 'Card detail navigation' })).toHaveCount(0)
  expect(state.writes).toEqual([])
})

test('Partial available copies stay local and drive totals, filters and purchase confirmation', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en', { quantity: 2, buy_price: '8', buy_currency: 'USD' })] })
  await page.goto('/cart')
  const found = page.getByRole('button', { name: 'Card A available here', exact: true })
  await found.click()
  await expect(found).toContainText('1/2')
  await expect(page.getByRole('spinbutton', { name: 'Card A available quantity', exact: true })).toHaveValue('1')
  const market = page.getByLabel('Cart market totals', { exact: true })
  await expect(market).toContainText('Available here · 1 cards')
  await expect(page.getByLabel('Cart buy totals', { exact: true })).toContainText('$8.00')
  await page.reload()
  await expect(found).toContainText('1/2')
  await page.getByRole('combobox', { name: 'Cart availability', exact: true }).selectOption('unavailable')
  await expect(page.locator('article')).toHaveCount(1) // Still needs the second copy.
  await page.getByRole('button', { name: 'Buy', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: 'Confirm purchase', exact: true })
  await expect(confirm).toContainText('1 cards')
  await expect(confirm).toContainText('$8.00')
  await confirm.getByRole('button', { name: 'Confirm purchase', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  expect(Object.values(state.purchases)[0].quantity).toBe(1)
  expect(Object.values(state.purchases)[0].items[0].quantity).toBe(1)
  await page.getByRole('button', { name: 'Increase Card A available quantity', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Cart availability', exact: true }).selectOption('all')
  await expect(found).toContainText('2/2')
  await page.getByRole('button', { name: 'Decrease Card A cart quantity', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: 'Card A cart quantity', exact: true })).toHaveValue('1')
  await expect(market).toContainText('Available here · 1 cards')
  await page.getByRole('button', { name: 'Increase Card A cart quantity', exact: true }).click()
  await expect(found).toContainText('1/2') // Increasing requested copies does not invent found copies.
  expect(state.writes.filter(write => write.path === '/api/cart').every(write => write.body.items.every(row => row.available === false && row.available_quantity === 0))).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})


test('Graded cart details keep each entry condition and estimate when navigating the same card', async ({ page }) => {
  const state = await fixture(page, { admin: true, initial: [item('card_en', { kind: 'graded', company: 'PSA', grade: '10' }), item('card_en', { kind: 'graded', company: 'PSA', grade: '9' })] })
  await page.route('**/api/cart/cards/*', route => route.fulfill({ json: { ...cards[0], variants } }))
  await page.goto('/cart')
  await page.getByRole('button', { name: 'Card A', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Card A', exact: true })
  await expect(dialog.getByText('PSA 10', { exact: true })).toBeVisible()
  await expect(dialog.getByText('$100.00', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Next card', exact: true }).click()
  await expect(dialog.getByText('PSA 9', { exact: true })).toBeVisible()
  await expect(dialog.getByText('$60.00', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Add Card A to cart', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Add to shopping cart', exact: true })
  await expect(editor.getByRole('combobox', { name: 'Grade', exact: true })).toHaveValue('9')
  expect(state.writes).toEqual([])
})
