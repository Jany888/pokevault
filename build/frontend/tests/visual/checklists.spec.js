import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import jsQR from 'jsqr'

const admin = { id: 1, username: 'admin', role: 'admin', must_change_password: false }
const card = { id: 'card_en', name: 'Card A', number: '1', lang: 'en', set_id: 'set', set_ref: { id: 'set_en', name: 'Official Set' } }

test('Collection quantity taps keep editing closed and Enter confirms without advancing', async ({ page }, testInfo) => {
  const state = await mockChecklists(page, { initial: { entries: { 1: [], 2: [], 3: [], 4: [
    { id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 },
    { id: 2, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 0 },
  ] } } })
  const passiveErrors = []
  page.on('console', message => { if (/passive event listener|Unable to preventDefault/.test(message.text())) passiveErrors.push(message.text()) })
  await page.goto('/collection/set_en')
  const input = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  const next = page.getByRole('spinbutton', { name: 'Card A Reverse Holo owned copies', exact: true })
  const plus = page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true })
  const minus = page.getByRole('button', { name: 'Decrease Card A Normal owned copies', exact: true })
  await expect(input).toBeVisible()
  await expect(input).toHaveAttribute('enterkeyhint', 'done')
  await page.evaluate(() => {
    window.quantityInputFocus = []
    document.addEventListener('focusin', event => { if (event.target.matches('input[type="number"]')) window.quantityInputFocus.push(event.target.getAttribute('aria-label')) })
  })
  const activate = button => testInfo.project.use.hasTouch ? button.tap() : button.click()
  await activate(plus)
  await expect(input).toHaveValue('1')
  await activate(plus)
  await expect(input).toHaveValue('2')
  await activate(minus)
  await expect(input).toHaveValue('1')
  expect(await page.evaluate(() => window.quantityInputFocus)).toEqual([])
  // Stepping after typing uses the draft once, dismissing the current editor.
  await input.fill('4')
  await activate(plus)
  await expect(input).toHaveValue('5')
  await expect(input).not.toBeFocused()
  expect(await page.evaluate(() => document.activeElement.matches('input, textarea'))).toBe(false)
  await input.fill('7')
  const before = await page.evaluate(() => scrollY)
  await input.press('Enter')
  await expect(input).toHaveValue('7')
  await expect(input).not.toBeFocused()
  await expect(next).not.toBeFocused()
  expect(await page.evaluate(() => document.activeElement.classList.contains('quantity-input'))).toBe(true)
  expect(Math.abs(await page.evaluate(() => scrollY) - before)).toBeLessThan(2)
  await expect.poll(() => state.entries[4][0].owned_quantity).toBe(7)
  expect(state.entries[4][1].owned_quantity).toBe(0)
  expect((await page.evaluate(() => window.quantityInputFocus)).every(label => label === 'Card A Normal owned copies')).toBe(true)
  expect(passiveErrors).toEqual([])
})

test('Quantity Enter keeps a variant picker open and does not advance to another input', async ({ page }) => {
  await mockChecklists(page)
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  await page.getByRole('dialog', { name: 'Add Cards', exact: true }).getByRole('button', { name: 'View Card A variants', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Card A', exact: true })
  await picker.getByRole('button', { name: 'Include Normal', exact: true }).click()
  const normal = picker.getByRole('group', { name: 'Normal variant', exact: true })
  const owned = normal.getByRole('spinbutton', { name: 'Owned copies', exact: true })
  await owned.fill('3')
  await owned.press('Enter')
  await expect(picker).toBeVisible()
  await expect(owned).toHaveValue('3')
  expect(await page.evaluate(() => document.activeElement.classList.contains('quantity-input'))).toBe(true)
  await expect(picker.getByRole('button', { name: 'Include Reverse Holo', exact: true })).toHaveAttribute('aria-pressed', 'false')
})

test('Pokédex completion check requires both a preferred card and its explicit owned mark', async ({ page }) => {
  const { cards, preferences } = await mockPokedexCollections(page, ['en'])
  cards[0].owned = true
  cards[0].owned_quantity = 5
  cards[0].owned_variants = [{ variant: 'Normal', quantity: 5 }]
  const check = page.getByRole('img', { name: 'Gengar preferred card marked owned', exact: true })
  await page.goto('/pokedex?lang=en')
  await expect(page.getByRole('button', { name: '#094 Gengar, Missing', exact: true })).toBeVisible()
  await expect(check).toHaveCount(0)
  await page.getByRole('button', { name: '#094 Gengar, Missing', exact: true }).click()
  await page.getByRole('button', { name: 'Set Gengar #001 as preferred', exact: true }).click()
  const mark = page.getByRole('button', { name: 'Owned in English Pokédex', exact: true })
  await expect(mark).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(check).toHaveCount(0)
  await page.getByRole('button', { name: '#094 Gengar, Missing', exact: true }).click()
  await mark.click()
  await expect(mark).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(check).toBeVisible()
  await page.getByRole('button', { name: '#094 Gengar, Owned', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Preferred Pokédex card', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Clear preferred card', exact: true }).click()
  await expect(page.getByText('No preferred card selected yet.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(check).toHaveCount(0)
  expect(preferences['en:grouped'].preferred_card_id).toBeNull()
})

test('Trade Binder tracks owned stock with one quantity and estimated value instead of completion', async ({ page }, testInfo) => {
  const state = await mockChecklists(page, { initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 3, owned_quantity: 3 }],
    2: [{ id: 2, variant_key: 'normal', required_quantity: 3, owned_quantity: 0 }], 3: [], 4: [],
  } } })
  state.lists[0].is_trade_binder = true
  state.lists[0].is_public = true
  await page.goto('/binders')
  const tile = page.locator('article').filter({ has: page.getByRole('heading', { name: 'First Binder', exact: true }) })
  await expect(tile).toContainText('3 cards · 1 variant')
  await expect(tile).toContainText('€12.00')
  await expect(tile.getByRole('progressbar')).toHaveCount(0)
  await page.goto('/binders/1?status=missing')
  const totals = page.getByLabel('Trade Binder totals', { exact: true })
  await expect(totals).toContainText('3 cards')
  await expect(totals).toContainText('€12.00')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Ownership status', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^(Own Card A|Mark owned|Mark missing)/ })).toHaveCount(0)
  await expect(page.getByRole('spinbutton')).toHaveCount(1)
  await page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true }).click()
  await page.getByRole('button', { name: 'Save now', exact: true }).click()
  await expect.poll(() => state.entries[1][0].owned_quantity).toBe(4)
  await expect(totals).toContainText('€16.00')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  await page.getByRole('dialog', { name: 'Add Cards', exact: true }).getByRole('button', { name: 'Card A: additional variants available', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Choose Card A variants', exact: true })
  await picker.getByRole('button', { name: 'Include Reverse Holo', exact: true }).click()
  await expect(picker.getByRole('spinbutton')).toHaveCount(1)
  await expect(picker.getByRole('button', { name: 'Already own Reverse Holo', exact: true })).toHaveCount(0)
  await picker.getByRole('spinbutton', { name: 'Owned copies', exact: true }).fill('2')
  await picker.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await page.getByRole('dialog', { name: 'Add Cards', exact: true }).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(totals).toContainText('6 cards')
  await expect(totals).toContainText('€34.00')
  expect(state.entries[1].every(entry => entry.owned_quantity === entry.required_quantity)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('trade-binder-stock.png') })
  await page.goto('/binders/2')
  await expect(page.getByRole('combobox', { name: 'Ownership status', exact: true })).toBeVisible()
  await expect(page.getByRole('spinbutton')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Own Card A Normal', exact: true })).toBeVisible()
})

test('Published Trade Binder shows stock count and value to guests without ownership controls', async ({ page }) => {
  const state = await mockChecklists(page, { guest: true, initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 3, owned_quantity: 3 }], 2: [], 3: [], 4: [],
  } } })
  state.lists[0].is_trade_binder = true
  state.lists[0].is_public = true
  await page.goto('/binders/1')
  await expect(page.getByLabel('Trade Binder totals', { exact: true })).toContainText('3 cards')
  await expect(page.getByLabel('Trade Binder totals', { exact: true })).toContainText('€12.00')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Ownership status', exact: true })).toHaveCount(0)
  await expect(page.getByRole('spinbutton')).toHaveCount(0)
  await expect(page.locator('.checklist-card')).toContainText('3 copies')
})

test('Trade Binder checkbox persists on creation and editing with a visible badge', async ({ page }) => {
  const state = await mockChecklists(page)
  await page.goto('/binders')
  await page.getByRole('button', { name: 'New Binder', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'New Binder', exact: true })
  const checkbox = form.getByRole('checkbox', { name: 'Trade Binder', exact: true })
  await expect(checkbox).not.toBeChecked()
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Trade stock')
  await checkbox.check()
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  const tile = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Trade stock', exact: true }) })
  await expect(tile.getByText('Trade Binder', { exact: true })).toBeVisible()
  expect(state.lists.at(-1).is_trade_binder).toBe(true)
  await page.reload()
  await expect(tile.getByText('Trade Binder', { exact: true })).toBeVisible()
  await tile.getByRole('button', { name: 'Edit Trade stock', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Edit Binder', exact: true })
  await expect(edit.getByRole('checkbox', { name: 'Trade Binder', exact: true })).toBeChecked()
  await edit.getByRole('checkbox', { name: 'Trade Binder', exact: true }).uncheck()
  await edit.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(tile.getByText('Trade Binder', { exact: true })).toHaveCount(0)
  expect(state.lists.at(-1).is_trade_binder).toBe(false)
  await page.goto('/decks')
  await page.getByRole('button', { name: 'New Deck', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Trade Binder', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const [path, listId] of [['/binders/1', 1], ['/decks/3', 3], ['/collection/set_en', 4]]) {
  test(`Trade Binder hints identify the source and disappear on ownership in ${path}`, async ({ page }) => {
    const availability = [{ list_id: 2, list_name: 'Second Binder', variant_key: 'reverse holo', variant: 'Reverse Holo', quantity: 2 }]
    await mockChecklists(page, { initial: { entries: { [listId]: [
      { id: 1, variant_key: 'reverse holo', required_quantity: 3, owned_quantity: 0, availability },
      { id: 2, variant_key: 'normal', required_quantity: 1, owned_quantity: 0, availability },
    ] } } })
    await page.goto(path)
    const hint = page.getByRole('button', { name: 'Availability for Card A help', exact: true })
    await expect(hint).toHaveCount(1)
    await hint.click()
    await expect(page.getByRole('tooltip')).toContainText('Binder: Second Binder · Reverse Holo · 2 available')
    const box = await page.getByRole('tooltip').boundingBox()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual((await page.viewportSize()).width)
    await hint.press('Escape')
    await page.getByRole('button', { name: 'Increase Card A Reverse Holo owned copies', exact: true }).click()
    await expect(hint).toHaveCount(0)
    await page.getByRole('button', { name: 'Decrease Card A Reverse Holo owned copies', exact: true }).click()
    await expect(hint).toHaveCount(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test('Binder surplus quantities preserve the target on screen and after saving', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: { 1: [
    { id: 1, variant_key: 'normal', required_quantity: 2, owned_quantity: 2 },
  ], 2: [], 3: [], 4: [] } } })
  await page.goto('/binders/1')
  const required = page.getByRole('spinbutton', { name: 'Card A Normal required copies', exact: true })
  const owned = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  await expect(owned).toHaveAttribute('max', '99')
  for (let index = 0; index < 3; index++) await page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true }).click()
  await expect(owned).toHaveValue('5')
  await expect(required).toHaveValue('2')
  await expect(page.getByRole('progressbar', { name: 'First Binder collection progress', exact: true })).toHaveAttribute('aria-valuenow', '100')
  await expect.poll(() => state.entries[1][0].owned_quantity).toBe(5)
  await page.reload()
  await expect(owned).toHaveValue('5')
  await expect(required).toHaveValue('2')
  await page.getByRole('button', { name: 'Decrease Card A Normal required copies', exact: true }).click()
  await expect(required).toHaveValue('1')
  await expect(owned).toHaveValue('5')
  await expect.poll(() => state.entries[1][0].required_quantity).toBe(1)
  expect(state.entries[1][0].owned_quantity).toBe(5)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Binder surplus can be entered when adding a variant without increasing its target', async ({ page }) => {
  const state = await mockChecklists(page)
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  const catalogue = page.getByRole('dialog', { name: 'Add Cards', exact: true })
  await catalogue.getByRole('button', { name: 'View Card A variants', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Card A', exact: true })
  await picker.getByRole('button', { name: 'Include Reverse Holo', exact: true }).click()
  const row = picker.getByRole('group', { name: 'Reverse Holo variant', exact: true })
  await row.getByRole('button', { name: 'Increase Copies', exact: true }).click()
  const owned = row.getByRole('spinbutton', { name: 'Owned copies', exact: true })
  await expect(owned).toHaveAttribute('max', '99')
  await owned.fill('5')
  await owned.press('Enter')
  await row.getByRole('button', { name: 'Decrease Copies', exact: true }).click()
  await expect(owned).toHaveValue('5')
  await expect(row.getByRole('spinbutton', { name: 'Copies', exact: true })).toHaveValue('1')
  await picker.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
  await expect.poll(() => state.entries[1].map(entry => [entry.variant_key, entry.required_quantity, entry.owned_quantity])).toEqual([['reverse holo', 1, 5]])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Surplus availability tooltips distinguish collections, ordinary binders and Trade Binders', async ({ page }) => {
  const availability = [
    { list_id: 2, list_name: 'Trade stock', list_type: 'binder', is_trade_binder: true, variant_key: 'normal', variant: 'Normal', quantity: 5 },
    { list_id: 4, list_name: 'Official Set', list_type: 'collection', variant_key: 'normal', variant: 'Normal', quantity: 4 },
    { list_id: 5, list_name: 'Ordinary stock', list_type: 'binder', variant_key: 'normal', variant: 'Normal', quantity: 3 },
  ]
  await mockChecklists(page, { initial: { entries: { 1: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0, availability }] } } })
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Availability for Card A help', exact: true }).click()
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip).toContainText('Trade Binder: Trade stock · Normal · 5 available')
  await expect(tooltip).toContainText('Collection: Official Set · Normal · 4 available')
  await expect(tooltip).toContainText('Binder: Ordinary stock · Normal · 3 available')
  const box = await tooltip.boundingBox()
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual((await page.viewportSize()).width)
})

test('Trade Binder availability is visible in card search and individual variant details', async ({ page }) => {
  await mockChecklists(page)
  const source = { list_id: 2, list_name: 'Trade stock', variant_key: 'reverse holo', variant: 'Reverse Holo', quantity: 3 }
  const result = { ...card, availability: [source], variants: [
    { key: 'normal', name: 'Normal', price: 4, included: false, is_custom: false, availability: [] },
    { key: 'reverse holo', name: 'Reverse Holo', price: 9, included: false, is_custom: false, availability: [source] },
  ] }
  await page.route(url => ['/api/checklists/catalogue', '/api/checklists/cards/card_en'].includes(url.pathname), route => route.fulfill({
    json: new URL(route.request().url()).pathname.endsWith('/catalogue') ? { cards: [result], total: 1, page: 1, page_size: 24 } : result,
  }))
  await page.goto('/search')
  const hint = page.getByRole('button', { name: 'Availability for Card A help', exact: true })
  await expect(hint).toBeVisible()
  await hint.click()
  await expect(page.getByRole('tooltip')).toContainText('Trade stock')
  await hint.press('Escape')
  await page.getByRole('button', { name: 'View Card A variants', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Card A', exact: true })
  await expect(modal.getByRole('group', { name: 'Normal variant', exact: true }).getByRole('button', { name: /Availability/ })).toHaveCount(0)
  const variantHint = modal.getByRole('group', { name: 'Reverse Holo variant', exact: true }).getByRole('button', { name: 'Availability for Card A Reverse Holo help', exact: true })
  await variantHint.click()
  await expect(page.getByRole('tooltip')).toContainText('Trade stock · Reverse Holo · 3 available')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const guest of [false, true]) {
  test(`Pokedex server failure shows a retry and ${guest ? 'keeps diagnostics private' : 'identifies the failed API request'}`, async ({ page }) => {
    await mockChecklists(page, { guest })
    await page.route('**/api/pokedex/visibility', route => route.fulfill({ json: { is_public: true } }))
    let failing = true
    await page.route(url => url.pathname === '/api/pokedex', route => route.fulfill(failing
      ? { status: 500, json: { detail: 'Private server exception' } }
      : { json: { summary: { total: 1, owned: 0 }, entries: [{ entry_id: '1', dex_id: 1, display_number: '#001', name_en: 'Bulbasaur', generation: 1, region: 'Kanto', owned: false, owned_cards: 0, available_printings: 1, artwork_url: '/pokeball.svg' }] } }))
    await page.goto('/pokedex?lang=en')
    const error = page.getByRole('alert').filter({ hasText: 'The Pokédex could not be loaded' })
    await expect(error).toBeVisible({ timeout: 15000 })
    if (guest) await expect(error).not.toContainText('/api/pokedex')
    else await expect(error).toContainText('HTTP 500 · /api/pokedex')
    await expect(error).not.toContainText('Private server exception')
    failing = false
    await error.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(page.getByRole('img', { name: 'Bulbasaur artwork', exact: true })).toBeVisible()
    await expect(error).toHaveCount(0)
  })
}

async function mockVariantArtwork(page, withReview = true) {
  const state = await mockChecklists(page)
  state.artworkJobs = []
  state.reviewActions = []
  const entry = { variant_id: 2, variant: 'Reverse Holo', variant_key: 'reverse holo', card, status: 'review', reason: 'No unique match for this exact card number and finish', set_id: 'set_en' }
  state.reviews = withReview ? [{ ...entry }] : []
  await page.route('**/api/settings/scanner', route => route.fulfill({ json: { provider: 'gemini', model: 'gemini-flash-latest', providers: [], request_timeout_seconds: 30 } }))
  await page.route('**/api/variant-artwork/**', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('/options')) return route.fulfill({ json: { sets: [{ id: 'set_en', name: 'Delta Reign', lang: 'en', main_total: 103, set_url: 'https://www.pricecharting.com/console/pokemon-delta-reign' }] } })
    if (url.pathname.endsWith('/jobs')) {
      state.artworkJobs.push(request.postDataJSON())
      return route.fulfill({ json: { status: 'queued', job_id: 'artwork-test' } })
    }
    if (request.method() === 'PUT') {
      const action = request.postDataJSON().action
      state.reviewActions.push(action)
      state.reviews[0].status = action === 'reopen' ? 'review' : 'dismissed'
      return route.fulfill({ json: {} })
    }
    if (request.method() === 'POST') {
      state.reviews = [{ ...entry, variant_key: request.postDataJSON().variant_key }]
      return route.fulfill({ json: entry })
    }
    const status = url.searchParams.get('status') || 'review'
    const items = state.reviews.filter(item => status === 'all' || item.status === status).map(item => ({ ...item, image_url: state.images[item.variant_key] || null, has_image_override: Boolean(state.images[item.variant_key]) }))
    const counts = Object.fromEntries(['review', 'manual', 'downloaded', 'dismissed'].map(key => [key, state.reviews.filter(item => item.status === key).length]))
    return route.fulfill({ json: { items, counts, total: items.length, page: 1, page_size: 20 } })
  })
  await page.route('**/api/checklists/cards/card_en/image**', async route => {
    state.reviews[0].status = route.request().method() === 'DELETE' ? 'review' : 'manual'
    await route.fallback()
  })
  return state
}

test('Variant artwork Settings scopes downloads and supports review uploads on every screen', async ({ page }) => {
  const state = await mockVariantArtwork(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Variant artwork controls' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'PriceCharting pricing controls' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Card images', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Variant artwork controls' })
  await expect(panel.getByRole('heading', { name: 'Reverse holo images & review' })).toBeVisible()
  const scope = panel.getByRole('combobox', { name: 'Image collection scope', exact: true })
  await expect(scope).toHaveValue('')
  await expect(scope.locator('option:checked')).toHaveText('All collections')
  await expect(panel.getByRole('textbox', { name: 'PriceCharting set URL' })).toHaveCount(0)
  await panel.getByRole('combobox', { name: 'Image collection scope', exact: true }).selectOption('set_en')
  await expect(panel.getByRole('spinbutton', { name: 'Main-set card count' })).toHaveCount(0)
  await expect(panel).toContainText('The reverse holo cutoff is determined automatically')
  await expect(panel.getByRole('textbox', { name: 'PriceCharting set URL' })).toHaveValue('https://www.pricecharting.com/console/pokemon-delta-reign')
  await panel.getByRole('button', { name: 'Download variant images', exact: true }).click()
  await expect.poll(() => state.artworkJobs.length).toBe(1)
  expect(state.artworkJobs[0]).toEqual({ set_id: 'set_en', set_url: 'https://www.pricecharting.com/console/pokemon-delta-reign', include_standard: false, refresh: false })
  await panel.getByRole('checkbox', { name: /Also try confirmed normal/ }).check()
  await panel.getByRole('button', { name: 'Download variant images', exact: true }).click()
  await expect.poll(() => state.artworkJobs.length).toBe(2)
  expect(state.artworkJobs[1].include_standard).toBe(true)
  await panel.getByRole('button', { name: 'Enlarge Card A Reverse Holo image' }).click()
  const zoom = page.getByRole('dialog', { name: /Zoom image/ })
  await expect(zoom).toBeVisible()
  await zoom.getByRole('button', { name: 'Close', exact: true }).click()
  await panel.getByRole('button', { name: 'Replace Card A Reverse Holo image', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Replace card image', exact: true })
  await editor.getByLabel('Corrected card image').setInputFiles({ name: 'corrected.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64') })
  await editor.getByRole('button', { name: 'Save image', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(panel.getByText('No card variants in this review view.')).toBeVisible()
  await panel.getByRole('combobox', { name: 'Image review status', exact: true }).selectOption('manual')
  await expect(panel.getByRole('button', { name: 'Replace Card A Reverse Holo image', exact: true })).toBeVisible()
  expect(state.uploads[0].key).toBe('reverse holo')
  expect(state.uploads[0].contentType).toContain('multipart/form-data')
  await scope.selectOption('')
  await panel.getByRole('checkbox', { name: /Refresh the source index/ }).check()
  await panel.getByRole('button', { name: 'Download variant images', exact: true }).click()
  await expect.poll(() => state.artworkJobs.length).toBe(3)
  expect(state.artworkJobs[2]).toEqual({ set_id: null, set_url: null, include_standard: true, refresh: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Image review regex mode resets pagination, reports invalid patterns and stays local to review', async ({ page }) => {
  await mockVariantArtwork(page)
  const requests = []
  const entry = { card, variant_id: 1, variant: 'Reverse Holo', variant_key: 'reverse holo', status: 'review' }
  await page.route(url => url.pathname === '/api/variant-artwork/reviews', route => {
    const url = new URL(route.request().url())
    const params = Object.fromEntries(url.searchParams)
    requests.push(params)
    if (params.regex === 'true' && params.q === '[') return route.fulfill({ status: 422, json: { detail: 'Invalid regular expression: unclosed character class at position 1' } })
    const matches = !params.q || params.regex === 'true' && params.q === '^Card A$'
    const total = matches ? params.q ? 1 : 45 : 0
    return route.fulfill({ json: { items: matches ? [entry] : [], total, counts: { review: total }, page: Number(params.page || 1), page_size: 20 } })
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Card images', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Variant artwork controls' })
  const regex = panel.getByRole('button', { name: 'Regex mode for image review', exact: true })
  const search = panel.getByRole('searchbox', { name: 'Search image review', exact: true })
  await expect(regex).toHaveAttribute('aria-pressed', 'false')
  await panel.getByRole('button', { name: 'Next image review page', exact: true }).first().click()
  await expect.poll(() => requests.at(-1).page).toBe('2')
  await regex.click()
  await expect(regex).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => requests.at(-1)).toMatchObject({ regex: 'true', page: '1' })
  await search.fill('^Card A$')
  await expect(panel.locator('article')).toHaveCount(1)
  await expect.poll(() => requests.at(-1).q).toBe('^Card A$')
  await search.fill('[')
  await expect(panel.getByRole('alert')).toContainText('Invalid regular expression')
  await expect(search).toHaveAttribute('aria-invalid', 'true')
  await search.fill('^Card A$')
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(search).toHaveAttribute('aria-invalid', 'false')
  await expect(panel.locator('article')).toHaveCount(1)
  await panel.getByRole('combobox', { name: 'Image review language', exact: true }).selectOption('en')
  await expect.poll(() => requests.at(-1)).toMatchObject({ lang: 'en', regex: 'true', q: '^Card A$', page: '1' })
  await regex.click()
  await expect(panel.locator('article')).toHaveCount(0)
  expect(requests.at(-1).regex).toBeUndefined()
  expect(requests.filter(params => params.q === '[')).toHaveLength(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.goto('/search')
  await expect(page.getByRole('heading', { name: 'Card Search', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Regex mode for image review', exact: true })).toHaveCount(0)
})

test('Variant artwork lets an administrator add, dismiss, and reopen a specific variant', async ({ page }) => {
  const state = await mockVariantArtwork(page, false)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Card images', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Variant artwork controls' })
  await panel.getByRole('button', { name: 'Add card to review' }).click()
  const catalogue = page.getByRole('dialog', { name: 'Select Database Card', exact: true })
  await catalogue.getByRole('button', { name: 'Select', exact: true }).click()
  const selection = page.getByRole('dialog', { name: 'Add card to image review', exact: true })
  await expect(selection.getByRole('combobox', { name: 'Card image variant' })).toHaveValue('reverse holo')
  await selection.getByRole('button', { name: 'Add to review', exact: true }).click()
  await expect(panel.getByRole('button', { name: 'Dismiss', exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await panel.getByRole('combobox', { name: 'Image review status', exact: true }).selectOption('dismissed')
  await panel.getByRole('button', { name: 'Reopen review', exact: true }).click()
  await panel.getByRole('combobox', { name: 'Image review status', exact: true }).selectOption('review')
  await expect(panel.getByRole('button', { name: 'Replace Card A Reverse Holo image', exact: true })).toBeVisible()
  expect(state.reviewActions).toEqual(['dismiss', 'reopen'])
})

for (const [route, label, oldId, newId] of [['binders', 'Binders', 1, 2], ['decks', 'Decks', 3, 5]]) {
  test(`${label} sorting orders lists by creation, name, progress and value`, async ({ page }) => {
    const state = await mockChecklists(page)
    if (route === 'decks') state.lists.push({ id: newId, type: 'deck', format: 'Casual', target_size: 60 })
    Object.assign(state.lists.find(list => list.id === oldId), { name: 'Alpha older', created_at: '2020-01-01T12:00:00' })
    Object.assign(state.lists.find(list => list.id === newId), { name: 'Zulu newer', created_at: '2026-01-01T12:00:00' })
    state.entries[oldId] = [{ id: 90, variant_key: 'normal', required_quantity: 2, owned_quantity: 1 }]
    state.entries[newId] = [{ id: 91, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 1 }]
    await page.goto(`/${route}`)
    const titles = page.locator('article h2')
    const sort = page.getByRole('combobox', { name: `Sort ${label}`, exact: true })
    await expect(sort).toHaveValue(route === 'binders' ? 'name_asc' : 'created_desc')
    expect(await sort.locator('option').evaluateAll(options => options.slice(0, 2).map(option => option.value))).toEqual(['name_asc', 'name_desc'])
    await expect(titles).toHaveText(route === 'binders' ? ['Alpha older', 'Zulu newer'] : ['Zulu newer', 'Alpha older'])
    await sort.selectOption('created_desc')
    await expect(titles).toHaveText(['Zulu newer', 'Alpha older'])
    await sort.selectOption('created_asc')
    await expect(titles).toHaveText(['Alpha older', 'Zulu newer'])
    await sort.selectOption('progress_desc')
    await expect(titles).toHaveText(['Zulu newer', 'Alpha older'])
    await sort.selectOption('value_asc')
    await expect(titles).toHaveText(['Alpha older', 'Zulu newer'])
    await sort.selectOption('name_desc')
    await expect(titles).toHaveText(['Zulu newer', 'Alpha older'])
    await page.reload()
    await expect(sort).toHaveValue('name_desc')
    await expect(titles).toHaveText(['Zulu newer', 'Alpha older'])
    expect(state.writes).toEqual([])
  })

  test(`${label} sorting orders cards by release, number and name while preserving filters`, async ({ page }) => {
    const rows = [
      { id: 11, card: { id: 'two', name: 'Alpha', number: '002', set_ref: { release_date: '2026-01-01' } }, owned_quantity: 1 },
      { id: 12, card: { id: 'ten', name: 'Beta', number: '010', set_ref: { release_date: '2026-01-01' } }, owned_quantity: 1 },
      { id: 13, card: { id: 'old', name: 'Charlie', number: '201', set_id: 'old', set_ref: { release_date: '2020-01-01' } }, owned_quantity: 0 },
      { id: 14, card: { id: 'unknown', name: 'Delta', number: null }, owned_quantity: 0 },
    ].map(row => ({ ...row, variant_key: 'normal', required_quantity: 2 }))
    const state = await mockChecklists(page)
    state.entries[oldId] = rows
    await page.goto(`/${route}/${oldId}`)
    const titles = page.locator('article h2')
    const sort = page.getByRole('combobox', { name: 'Sort checklist cards', exact: true })
    await expect(sort).toHaveValue('release_desc')
    expect(await sort.locator('option').evaluateAll(options => options.slice(0, 2).map(option => option.value))).toEqual(['release_desc', 'release_asc'])
    await expect(titles).toHaveText(['Beta', 'Alpha', 'Charlie', 'Delta'])
    await sort.selectOption('release_asc')
    await expect(titles).toHaveText(['Charlie', 'Alpha', 'Beta', 'Delta'])
    await sort.selectOption('number_desc')
    await expect(titles).toHaveText(['Charlie', 'Beta', 'Alpha', 'Delta'])
    await sort.selectOption('name_asc')
    await expect(titles).toHaveText(['Alpha', 'Beta', 'Charlie', 'Delta'])
    await page.getByRole('combobox', { name: 'Ownership status', exact: true }).selectOption('owned')
    await sort.selectOption('release_desc')
    await expect(titles).toHaveText(['Beta', 'Alpha'])
    await page.reload()
    await expect(sort).toHaveValue('release_desc')
    await expect(titles).toHaveText(['Beta', 'Alpha'])
    expect(new URL(page.url()).searchParams.get('status')).toBe('owned')
    if (route === 'binders') {
      await page.getByRole('button', { name: 'Share link', exact: true }).click()
      await expect(page.getByRole('textbox', { name: 'Share link', exact: true })).toHaveValue(/card_sort=release_desc/)
    }
    expect(state.writes).toEqual([])
  })
}

async function mockChecklists(page, { guest = false, initial = {} } = {}) {
  if (!guest) await page.addInitScript(user => {
    if (sessionStorage.getItem('checklist-login-initialized')) return
    localStorage.setItem('token', 'admin-token')
    localStorage.setItem('user', JSON.stringify(user))
    sessionStorage.setItem('checklist-login-initialized', 'true')
  }, admin)
  const state = {
    variants: [
      { key: 'normal', name: 'Normal', is_custom: false, price: 4 },
      { key: 'reverse holo', name: 'Reverse Holo', is_custom: false, price: 9 },
    ],
    lists: [
      { id: 1, name: 'First Binder', type: 'binder', is_public: false },
      { id: 2, name: 'Second Binder', type: 'binder', is_public: false },
      { id: 3, name: 'Deck', type: 'deck', format: 'Casual', target_size: 60 },
      { id: 4, name: 'Official Set', type: 'collection', set_id: 'set_en' },
    ],
    entries: { 1: [], 2: [], 3: [], 4: [] },
    languages: ['en'],
    images: {},
    uploads: [],
    writes: [],
    settings: {},
    ...initial,
  }
  let nextEntryId = 100
  let imageRevision = 0
  const imageCard = () => ({ ...card, image_override_url: state.images.default || null, has_image_override: Boolean(state.images.default) })
  const imageVariant = key => ({ image_url: state.images[key] || state.images.default || null, has_image_override: Boolean(state.images[key]) })
  const entries = listId => (state.entries[listId] || []).map(entry => {
    const variant = state.variants.find(item => item.key === entry.variant_key)
    const required = state.lists.find(item => item.id === Number(listId))?.type === 'collection' ? 1 : entry.required_quantity
    const hidden = state.lists.find(item => item.id === Number(listId))?.type === 'collection' && Boolean(entry.is_hidden)
    return { ...entry, required_quantity: required, is_hidden: hidden, ...imageVariant(entry.variant_key), card: { ...imageCard(), ...entry.card }, variant: variant.name, is_custom_variant: variant.is_custom,
      owned: entry.owned_quantity >= required,
      missing_quantity: hidden ? 0 : Math.max(0, required - entry.owned_quantity), price: variant.price,
      owned_value: (variant.price || 0) * entry.owned_quantity,
      missing_value: hidden ? 0 : (variant.price || 0) * Math.max(0, required - entry.owned_quantity) }
  })
  const summary = list => {
    const rows = entries(list.id)
    const active = rows.filter(item => !item.is_hidden)
    const completeValue = active.length && active.every(item => item.price == null) ? null : active.reduce((sum, item) => sum + (item.price || 0), 0)
    return { ...list, entry_count: rows.length, required_quantity: rows.reduce((sum, item) => sum + (item.is_hidden ? 0 : item.required_quantity), 0),
      ...(list.type === 'collection' ? { complete_value: completeValue, complete_value_quote: { amount: completeValue, currency: 'EUR' }, unpriced_complete_variants: active.filter(item => item.price == null).length } : {}),
      owned_quantity: rows.reduce((sum, item) => sum + item.owned_quantity, 0), owned_value: rows.reduce((sum, item) => sum + item.owned_value, 0),
      collected_quantity: rows.reduce((sum, item) => sum + (item.is_hidden ? 0 : Math.min(item.owned_quantity, item.required_quantity)), 0),
      hidden_count: rows.filter(item => item.is_hidden).length,
      missing_value: rows.reduce((sum, item) => sum + item.missing_value, 0), unpriced_owned_quantity: 0 }
  }
  const options = listId => state.variants.map(variant => {
    const entry = entries(listId).find(item => item.variant_key === variant.key)
    return { ...variant, ...imageVariant(variant.key), included: Boolean(entry), entry_id: entry?.id, is_hidden: Boolean(entry?.is_hidden), required_quantity: entry?.required_quantity || 1, owned_quantity: entry?.owned_quantity || 0 }
  })
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const authenticated = request.headers().authorization === 'Bearer admin-token'
    const json = request.postData() && request.headers()['content-type']?.includes('application/json') ? request.postDataJSON() : null
    if (method !== 'GET') state.writes.push({ path, json })
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true } })
    if (path === '/api/auth/me') return route.fulfill({ json: admin })
    if (path === '/api/settings/') return route.fulfill({ json: { language: 'en', currency: 'EUR', ...state.settings } })
    if (path === '/api/settings/public-pricing') return route.fulfill({ json: { currency: state.settings.currency || 'EUR', price_primary: state.settings.price_primary || 'trend', fx_rate_type: state.settings.fx_rate_type || 'exchangeRate', cross_language_price_fallback: state.settings.cross_language_price_fallback || 'true' } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, last_sync: null } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path.startsWith('/api/images/')) return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) })
    const coverMatch = path.match(/^\/api\/checklists\/lists\/(\d+)\/image$/)
    if (coverMatch) {
      const list = state.lists.find(item => item.id === Number(coverMatch[1]))
      if (method === 'PUT') list.image_url = `${path}?v=${++imageRevision}`
      if (method === 'DELETE') list.image_url = null
      return method === 'GET' ? route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64') }) : route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/checklists/cards/card_en/image') {
      const key = url.searchParams.get('variant_key') || 'default'
      if (method === 'DELETE') delete state.images[key]
      else {
        const variantId = state.variants.findIndex(variant => variant.key === key) + 1
        state.images[key] = `/api/images/card/card_en/small?v=${++imageRevision}${key === 'default' ? '' : `&variant_id=${variantId}`}`
        state.uploads.push({ key, contentType: request.headers()['content-type'], body: request.postData() })
      }
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/checklists/lists') {
      if (method === 'POST') {
        const list = { ...json, id: Math.max(...state.lists.map(item => item.id)) + 1, is_public: false }
        state.lists.push(list)
        state.entries[list.id] = []
        return route.fulfill({ json: summary(list) })
      }
      return route.fulfill({ json: state.lists.filter(item => authenticated ? item.type !== 'collection' : item.type === 'binder' && item.is_public).map(summary) })
    }
    if (path === '/api/checklists/summary') {
      const collectionsValue = summary(state.lists[3]).owned_value
      const included = state.lists.filter(item => authenticated || item.type === 'collection' || (item.type === 'binder' && item.is_public))
      const bindersValue = included.filter(item => item.type === 'binder').reduce((sum, item) => sum + summary(item).owned_value, 0)
      const decksValue = included.filter(item => item.type === 'deck').reduce((sum, item) => sum + summary(item).owned_value, 0)
      const uniqueCards = new Set(included.flatMap(item => entries(item.id).filter(entry => entry.owned_quantity > 0).map(entry => JSON.stringify([entry.card.id, entry.variant_key])))).size
      return route.fulfill({ json: { total_value: collectionsValue + bindersValue + decksValue, collections_value: collectionsValue, binders_value: bindersValue, decks_value: decksValue,
        total_cards: included.reduce((sum, item) => sum + summary(item).owned_quantity, 0), unique_cards: uniqueCards, total_lists: included.length, unpriced_owned_quantity: 0 } })
    }
    if (path === '/api/checklists/collections') return route.fulfill({ json: [{ id: 'set_en', name: 'Official Set', lang: 'en', total: 1, checklist: summary(state.lists[3]) }] })
    if (path === '/api/checklists/collections/languages') return route.fulfill({ json: { languages: state.languages } })
    if (path === '/api/checklists/collections/set_en/value') return route.fulfill({ json: { ...summary(state.lists[3]), currency: 'EUR' } })
    if (path === '/api/checklists/collections/set_en') return route.fulfill({ json: { list: summary(state.lists[3]), entries: entries(4) } })
    if (path === '/api/checklists/catalogue' || path === '/api/checklists/cards/card_en') {
      const variants = options(Number(url.searchParams.get('list_id')))
      const included = variants.filter(item => item.included).length
      const result = { ...imageCard(), variants, list_type: state.lists.find(item => item.id === Number(url.searchParams.get('list_id')))?.type || null,
        is_trade_binder: Boolean(state.lists.find(item => item.id === Number(url.searchParams.get('list_id')))?.is_trade_binder), inclusion: !included ? 'none' : included === variants.length ? 'complete' : 'partial' }
      return route.fulfill({ json: path.endsWith('catalogue') ? { cards: [result], total: 1, page: 1, page_size: 24 } : result })
    }
    const listMatch = path.match(/^\/api\/checklists\/lists\/(\d+)$/)
    if (listMatch) {
      const list = state.lists.find(item => item.id === Number(listMatch[1]))
      if (!list || (!authenticated && (list.type !== 'binder' || !list.is_public))) return route.fulfill({ status: 404, json: { detail: 'Checklist not found' } })
      if (method === 'PUT') {
        Object.assign(list, json)
        return route.fulfill({ json: summary(list) })
      }
      return route.fulfill({ json: { list: summary(list), entries: entries(list.id) } })
    }
    const addMatch = path.match(/^\/api\/checklists\/lists\/(\d+)\/cards$/)
    if (addMatch) {
      const listId = Number(addMatch[1])
      const choices = json.variants || state.variants.map(item => ({ key: item.key, required_quantity: 1, owned_quantity: 0 }))
      let added = 0
      for (const choice of choices) {
        if (state.entries[listId].some(item => item.variant_key === choice.key)) continue
        const trade = state.lists.find(item => item.id === listId)?.is_trade_binder
        const owned = trade ? choice.owned_quantity || choice.required_quantity || 1 : choice.owned_quantity || 0
        const required = trade ? owned : state.lists.find(item => item.id === listId)?.type === 'collection' ? Math.max(1, owned) : choice.required_quantity || 1
        state.entries[listId].push({ id: nextEntryId++, variant_key: choice.key, required_quantity: required, owned_quantity: owned })
        added += 1
      }
      return route.fulfill({ json: { added, skipped: choices.length - added } })
    }
    const bulkMatch = path.match(/^\/api\/checklists\/lists\/(\d+)\/entries\/bulk$/)
    if (bulkMatch && method === 'POST') {
      const listId = Number(bulkMatch[1])
      const selected = new Set(json.entry_ids)
      for (const entry of state.entries[listId].filter(item => selected.has(item.id))) {
        if (json.action === 'hide' || json.action === 'restore') entry.is_hidden = json.action === 'hide'
        if (json.action === 'owned') entry.owned_quantity = Math.max(entry.owned_quantity, state.lists.find(item => item.id === listId).type === 'collection' ? 1 : entry.required_quantity)
        if (json.action === 'missing') entry.owned_quantity = 0
      }
      if (json.action === 'remove') state.entries[listId] = state.entries[listId].filter(item => !selected.has(item.id))
      return route.fulfill({ json: { updated: selected.size, action: json.action } })
    }
    const entryMatch = path.match(/^\/api\/checklists\/lists\/(\d+)\/entries\/(\d+)$/)
    if (entryMatch) {
      const listId = Number(entryMatch[1])
      const entry = state.entries[listId].find(item => item.id === Number(entryMatch[2]))
      Object.assign(entry, json)
      if (state.lists.find(item => item.id === listId)?.type === 'collection' && (json.owned_quantity !== undefined || json.required_quantity !== undefined)) entry.required_quantity = Math.max(1, entry.owned_quantity)
      if (state.lists.find(item => item.id === listId)?.is_trade_binder) entry.required_quantity = entry.owned_quantity
      return route.fulfill({ json: entries(listId).find(item => item.id === entry.id) })
    }
    if (path === '/api/checklists/custom-variants' && method === 'POST') {
      const variant = { id: state.variants.length + 1, key: json.name.toLowerCase(), name: json.name, is_custom: true, price: json.price_override }
      state.variants.push(variant)
      return route.fulfill({ json: variant })
    }
    return route.fulfill({ json: {} })
  })
  return state
}

async function mockPokedexCollections(page, languages = ['en', 'ja'], { guest = false } = {}) {
  const state = await mockChecklists(page, { guest, initial: { languages } })
  const preferences = {}
  const requests = []
  const cards = [
    { ...card, id: 'gengar-en-1', name: 'Gengar', number: '001', lang: 'en' },
    { ...card, id: 'gengar-en-2', name: 'Gengar', number: '002', lang: 'en' },
    { ...card, id: 'gengar-ja-1', name: 'Gengar', number: '101', lang: 'ja', set_ref: { id: 'set_ja', name: 'Japanese Set' } },
  ].map(row => ({ ...row, owned: false, owned_quantity: 0, owned_variants: [], price_trend: 4 }))
  const entry = (language, mode) => {
    const preference = preferences[`${language}:${mode}`] || {}
    const preferred = cards.find(row => row.id === preference.preferred_card_id && row.lang === language)
    return { entry_id: '94', dex_id: 94, name_en: 'Gengar', name_de: 'Gengar', display_number: '#094', generation: 1, region: 'Kanto',
      language, owned: Boolean(preference.owned), owned_cards: Number(Boolean(preference.owned)),
      available_printings: cards.filter(row => row.lang === language).length,
      preferred_card_id: preferred?.id || null, preferred_card: preferred || null, ownership_override: preference.owned ?? null,
      sprite_url: '/api/pokedex/images/sprites/94.png', artwork_url: '/api/pokedex/images/artwork/94.png' }
  }
  await page.route(url => url.pathname.startsWith('/api/pokedex') || url.pathname === '/api/cards/search', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/pokedex/visibility') return route.fulfill({ json: { is_public: guest } })
    const language = url.searchParams.get('lang')
    const mode = url.searchParams.get('mode') || 'grouped'
    if (url.pathname.startsWith('/api/pokedex/images/')) return route.fulfill({ contentType: 'image/png', body: correctedImageFile.buffer })
    requests.push({ path: url.pathname, language, method: request.method() })
    if (url.pathname === '/api/cards/search' || url.pathname.endsWith('/cards')) {
      const data = cards.filter(row => row.lang === language)
      return route.fulfill({ json: { data, total_count: data.length, page: 1, page_size: 2000 } })
    }
    if (request.method() === 'PUT') {
      const updates = request.postDataJSON()
      const key = `${language}:${mode}`
      const previous = preferences[key] || {}
      if ('preferred_card_id' in updates && updates.preferred_card_id !== previous.preferred_card_id) previous.owned = null
      preferences[key] = { ...previous, ...updates }
      state.writes.push({ path: url.pathname, json: updates })
    }
    const pokemon = entry(language, mode)
    const visible = url.searchParams.get('status') !== 'missing_preferred' || pokemon.preferred_card && pokemon.ownership_override !== true
    return route.fulfill({ json: url.pathname === '/api/pokedex' ? {
      entries: visible ? [pokemon] : [], summary: { total: 1, owned: Number(pokemon.owned), missing: Number(!pokemon.owned), visible: 1, mode, language },
    } : pokemon })
  })
  return { state, preferences, requests, cards }
}

const correctedImageFile = {
  name: 'corrected.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=', 'base64'),
}

async function proxyDownloadBytes(download) {
  const chunks = []
  for await (const chunk of await download.createReadStream()) chunks.push(chunk)
  return Buffer.concat(chunks)
}

for (const [label, path, listId] of [
  ['Binder', '/binders/1', 1], ['Deck', '/decks/3', 3], ['Collection', '/collection/set_en', 4],
]) {
  test(`${label} proxy generator prints one per unique variant and preserves filters and ownership`, async ({ page }, testInfo) => {
    const state = await mockChecklists(page)
    state.entries[listId] = Array.from({ length: 11 }, (_, idx) => ({
      id: idx + 1,
      variant_key: idx % 2 === 0 ? 'normal' : 'reverse holo',
      required_quantity: idx === 0 ? 10 : 3,
      owned_quantity: 1,
      card: { id: `card_${idx + 1}`, name: 'Card A', number: String(idx + 1) },
    }))
    await page.goto(path)
    await page.getByRole('combobox', { name: 'Ownership status', exact: true }).selectOption('owned')
    await expect(page.locator('article')).toHaveCount(11)
    const writes = state.writes.length
    const trigger = page.getByRole('button', { name: 'Generate proxies', exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'Generate proxies', exact: true })
    await expect(dialog.getByRole('combobox', { name: 'Quantity', exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('combobox', { name: 'Cards to include', exact: true })).toHaveValue('all')
    await expect(dialog.getByText('Preview ready', { exact: true })).toBeVisible()
    await expect(dialog.getByText('11 proxies · 2 pages · 9 per page', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('img', { name: /^Proxy preview:/ })).toHaveCount(9)
    await dialog.getByRole('button', { name: 'Next proxy preview page (top)', exact: true }).click()
    await expect(dialog.getByRole('img', { name: /^Proxy preview:/ })).toHaveCount(2)
    await expect(dialog.getByRole('combobox', { name: 'Preview page', exact: true })).toHaveValue('1')
    await dialog.getByRole('button', { name: 'Previous proxy preview page', exact: true }).click()
    await expect(dialog.getByRole('img', { name: /^Proxy preview:/ })).toHaveCount(9)
    await dialog.getByRole('button', { name: 'Next proxy preview page', exact: true }).click()
    await expect(dialog.getByRole('img', { name: /^Proxy preview:/ })).toHaveCount(2)
    await expect(dialog.getByText('Preview ready', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Enlarge proxy 10: Card A', exact: true }).click()
    const enlargedProxy = page.getByRole('dialog', { name: 'Zoom image — Proxy 10: Card A', exact: true })
    await expect(enlargedProxy).toBeVisible()
    await enlargedProxy.press('Escape')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('combobox', { name: 'Preview page', exact: true }).selectOption('0')
    await expect(dialog.getByRole('img', { name: /^Proxy preview:/ })).toHaveCount(9)
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    if (label === 'Binder') await dialog.screenshot({ path: testInfo.outputPath('proxy-generator.png') })
    const download = page.waitForEvent('download')
    await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click()
    const file = await download
    expect(file.suggestedFilename()).toMatch(/-proxies\.pdf$/)
    const pdf = (await proxyDownloadBytes(file)).toString('latin1')
    expect(pdf.startsWith('%PDF-')).toBe(true)
    expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(2)
    await expect(dialog.getByText('Downloaded 11 proxies.', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
    await expect(trigger).toBeFocused()
    expect(state.writes).toHaveLength(writes)
    expect(state.entries[listId].every(entry => entry.owned_quantity === 1)).toBe(true)
    expect(new URL(page.url()).searchParams.get('status')).toBe('owned')
  })
}

test('Proxy full artwork keeps corrected variants, uses current view, and reports missing images', async ({ page }) => {
  const state = await mockChecklists(page, { initial: {
    images: { 'reverse holo': '/api/images/card/card_en/small?v=corrected&variant_id=2' },
  } })
  state.entries[1] = [
    { id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 },
    { id: 2, variant_key: 'reverse holo', required_quantity: 3, owned_quantity: 1, card: { name: 'ミミロル', lang: 'ja' } },
  ]
  const largeImages = []
  await page.route('**/api/images/card/**/large*', route => {
    largeImages.push(route.request().url())
    return route.fulfill({ contentType: 'image/png', body: correctedImageFile.buffer })
  })
  await page.goto('/binders/1?card_q=Reverse&card_sort=number_asc')
  const writes = state.writes.length
  await page.getByRole('button', { name: 'Generate proxies', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Generate proxies', exact: true })
  await expect(dialog.getByRole('combobox', { name: 'Cards to include', exact: true })).toHaveValue('all')
  await expect(dialog.getByRole('combobox', { name: 'Image style', exact: true })).toHaveValue('full')
  await expect(dialog.getByRole('combobox', { name: 'Full-art layout', exact: true })).toHaveValue('edge')
  await expect(dialog.getByLabel('Show overlay badge', { exact: true })).toBeChecked()
  await expect(dialog.getByLabel('Show PROXY label', { exact: true })).toBeChecked()
  await expect(dialog.getByRole('combobox', { name: 'Appearance / Ink saver', exact: true })).toHaveValue('normal')
  await expect(dialog.getByRole('combobox', { name: 'Cut guides', exact: true })).toHaveValue('dashed')
  const spacingCheckbox = dialog.getByLabel('Add spacing between cards', { exact: true })
  await expect(spacingCheckbox).toBeChecked()
  await spacingCheckbox.uncheck()
  await dialog.getByRole('combobox', { name: 'Cut guides', exact: true }).selectOption('crop')
  await spacingCheckbox.check()
  await dialog.getByRole('combobox', { name: 'Cut guides', exact: true }).selectOption('dashed')
  const backsCheckbox = dialog.getByLabel('Include double-sided card backs (mirrored back pages)', { exact: true })
  await expect(backsCheckbox).not.toBeChecked()
  largeImages.length = 0
  await dialog.getByRole('combobox', { name: 'Cards to include', exact: true }).selectOption('view')
  await expect(dialog.getByText('Preview ready', { exact: true })).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Full-art layout', exact: true }).selectOption('footer')
  await expect(dialog.getByLabel('Show overlay badge', { exact: true })).toHaveCount(0)
  await dialog.getByRole('combobox', { name: 'Full-art layout', exact: true }).selectOption('edge')
  await dialog.getByLabel('Show overlay badge', { exact: true }).uncheck()
  await dialog.getByLabel('Show PROXY label', { exact: true }).uncheck()
  await dialog.getByRole('combobox', { name: 'Appearance / Ink saver', exact: true }).selectOption('grayscale_faded')
  await expect(dialog.getByText('Preview ready', { exact: true })).toBeVisible()
  await backsCheckbox.check()
  await expect(dialog.getByText('1 proxy · 2 pages (1 front + 1 back) · 9 per page', { exact: true })).toBeVisible()
  await backsCheckbox.uncheck()
  await expect(dialog.getByRole('img', { name: /^Proxy preview:/ })).toHaveAttribute('aria-label', /ミミロル, Reverse Holo, #001, JA/)
  await expect.poll(() => largeImages.length).toBeGreaterThan(0)
  expect(largeImages.every(url => url.endsWith('/large?v=corrected&variant_id=2'))).toBe(true)
  await dialog.getByRole('combobox', { name: 'Paper', exact: true }).selectOption('letter')
  await dialog.getByRole('combobox', { name: 'Card size', exact: true }).selectOption('standard')
  let pending = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click()
  let pdf = (await proxyDownloadBytes(await pending)).toString('latin1')
  const mediaBox = pdf.match(/\/MediaBox\s*\[([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)\]/)
  expect(Number(mediaBox[3])).toBeCloseTo(612, 0)
  expect(Number(mediaBox[4])).toBeCloseTo(792, 0)
  await expect(dialog.getByText('Downloaded 1 proxy.', { exact: true })).toBeVisible()
  await expect(dialog.getByText(/because the card image was unavailable/)).toHaveCount(0)
  await page.unroute('**/api/images/card/**/large*')
  await page.route('**/api/images/card/**/large*', route => route.fulfill({ status: 404, body: '' }))
  pending = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click()
  pdf = (await proxyDownloadBytes(await pending)).toString('latin1')
  expect(pdf.startsWith('%PDF-')).toBe(true)
  await expect(dialog.getByText('1 proxy used the minimal template because the card image was unavailable.', { exact: true })).toBeVisible()
  expect(state.writes).toHaveLength(writes)
})

test('Proxy generator lets guests print public binders and cancels without downloading', async ({ page }) => {
  const state = await mockChecklists(page, { guest: true })
  state.lists[0].is_public = true
  state.entries[1] = [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 }]
  await page.goto('/binders/1')
  const writes = state.writes.length
  const trigger = page.getByRole('button', { name: 'Generate proxies', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Generate proxies', exact: true })
  await expect(dialog.getByText('Preview ready', { exact: true })).toBeVisible()
  const downloads = []
  page.on('download', download => downloads.push(download))
  // Hold the image request until the job has been cancelled.
  let release
  let requested
  const requestStarted = new Promise(resolve => { requested = resolve })
  const held = new Promise(resolve => { release = resolve })
  await page.route('**/proxy-placeholder.png', async route => { requested(); await held; await route.continue().catch(() => {}) })
  await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click()
  await requestStarted
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  release()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(dialog.getByText('Preview ready', { exact: true })).toBeVisible()
  expect(downloads).toHaveLength(0)
  expect(state.writes).toHaveLength(writes)
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  state.lists[0].is_public = false
  await page.reload()
  await expect(page.getByText('Could not load this checklist.', { exact: true })).toBeVisible()
  await expect(trigger).toHaveCount(0)
})

test('Proxy missing scans use the template instead of printing a card back', async ({ page }) => {
  const state = await mockChecklists(page)
  state.entries[3] = [{ id: 1, variant_key: 'normal', required_quantity: 3, owned_quantity: 1 }]
  await page.route('**/api/images/card/**/large*', route => route.fulfill({ status: 307, headers: { location: '/cardback.jpg' } }))
  await page.goto('/decks/3')
  await page.getByRole('button', { name: 'Generate proxies', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Generate proxies', exact: true })
  await dialog.getByRole('combobox', { name: 'Image style', exact: true }).selectOption('full')
  await expect(dialog.getByText('Card image unavailable. A minimal proxy will be used.', { exact: true })).toBeVisible()
  const pending = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click()
  const pdf = (await proxyDownloadBytes(await pending)).toString('latin1')
  expect(pdf.startsWith('%PDF-')).toBe(true)
  await expect(dialog.getByText('2 proxies used the minimal template because the card image was unavailable.', { exact: true })).toBeVisible()
})

test('Proxy empty selections and oversized downloads require a different selection', async ({ page }) => {
  const state = await mockChecklists(page)
  state.entries[1] = [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }]
  await page.goto('/binders/1')
  const trigger = page.getByRole('button', { name: 'Generate proxies', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Generate proxies', exact: true })
  await expect(dialog.getByText('No cards match this selection.', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Download PDF', exact: true })).toBeDisabled()
  await dialog.getByRole('combobox', { name: 'Cards to include', exact: true }).selectOption('all')
  await expect(dialog.getByRole('button', { name: 'Download PDF', exact: true })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  state.entries[1] = Array.from({ length: 21 }, (_, i) => ({ id: i + 1, variant_key: 'normal', required_quantity: 99, owned_quantity: 0, card: { id: `card_${i}`, name: `Card ${i}` } }))
  await page.reload()
  await trigger.click()
  await expect(dialog.getByRole('alert')).toContainText('up to 2000 proxies')
  await expect(dialog.getByRole('button', { name: 'Download PDF', exact: true })).toBeDisabled()
  await dialog.getByRole('combobox', { name: 'Quantity', exact: true }).selectOption('one')
  await expect(dialog.getByText('21 proxies · 3 pages · 9 per page', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Download PDF', exact: true })).toBeEnabled()
})

test('Pokédex proxy export requires one generation and previews owned, missing, or all entries', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { languages: ['en', 'ja'] } })
  const requests = []
  const preferred = { ...card, name: 'Gengar', image_override_url: '/api/images/card/card_en/small?v=corrected', set_ref: { name: 'Stellar Crown' } }
  const rows = [
    { entry_id: '1', dex_id: 1, display_number: '#001', name_en: 'Bulbasaur', generation: 1, region: 'Kanto', owned: false, owned_cards: 0, preferred_card: null, artwork_url: '/api/pokedex/images/artwork/1.png' },
    { entry_id: '94', dex_id: 94, display_number: '#094', name_en: 'Gengar', generation: 1, region: 'Kanto', owned: true, owned_cards: 1, preferred_card: preferred, preferred_card_id: preferred.id, ownership_override: true, artwork_url: '/api/pokedex/images/artwork/94.png' },
    { entry_id: '152', dex_id: 152, display_number: '#152', name_en: 'Chikorita', generation: 2, region: 'Johto', owned: false, owned_cards: 0, preferred_card: null, artwork_url: '/api/pokedex/images/artwork/152.png' },
  ]
  await page.route(url => url.pathname === '/api/pokedex', route => {
    const params = new URL(route.request().url()).searchParams
    requests.push(Object.fromEntries(params))
    if (params.get('generation') === '3') return route.fulfill({ status: 503, json: { detail: 'Unavailable' } })
    const lang = params.get('lang')
    const entries = rows.filter(row => !params.has('generation') || row.generation === Number(params.get('generation')))
      .map(row => ({ ...row, language: lang, preferred_card: row.preferred_card ? { ...row.preferred_card, lang } : null }))
    return route.fulfill({ json: { entries, summary: { total: entries.length, owned: entries.filter(row => row.owned).length } } })
  })
  const images = []
  await page.route('**/api/pokedex/images/**', route => { images.push(route.request().url()); return route.fulfill({ contentType: 'image/png', body: correctedImageFile.buffer }) })
  await page.goto('/pokedex?lang=ja')
  await expect(page.getByRole('img', { name: 'Bulbasaur artwork', exact: true })).toHaveAttribute('src', '/api/pokedex/images/artwork/1.png')
  await page.getByRole('button', { name: 'Generate proxies', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Generate proxies', exact: true })
  const generation = dialog.getByRole('combobox', { name: 'Generation', exact: true })
  await expect(generation).toHaveValue('1')
  await expect(generation.locator('option')).toHaveCount(9)
  expect((await generation.locator('option').allTextContents()).some(text => /all/i.test(text))).toBe(false)
  await expect(dialog.getByText('1 proxy · 1 page · 9 per page', { exact: true })).toBeVisible()
  const filter = dialog.getByRole('combobox', { name: 'Cards to include', exact: true })
  await filter.selectOption('owned')
  await dialog.getByRole('combobox', { name: 'Image style', exact: true }).selectOption('full')
  await expect(dialog.getByText('Preview ready', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('img', { name: /^Proxy preview: Gengar,/ })).toHaveCount(1)
  await filter.selectOption('all')
  await expect(dialog.getByRole('img', { name: /^Proxy preview:/ })).toHaveCount(2)
  await expect(dialog.getByRole('img', { name: /^Proxy preview: Bulbasaur, No preferred card,/ })).toHaveCount(1)
  const artworkRequests = images.filter(url => url.endsWith('/artwork/1.png')).length
  const mixedDownload = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click()
  expect((await proxyDownloadBytes(await mixedDownload)).toString('latin1').startsWith('%PDF-')).toBe(true)
  await expect(dialog.getByText('Downloaded 2 proxies.', { exact: true })).toBeVisible()
  expect(images.filter(url => url.endsWith('/artwork/1.png')).length).toBeGreaterThan(artworkRequests)
  await generation.selectOption('2')
  await expect(dialog.getByRole('img', { name: /^Proxy preview: Chikorita,/ })).toHaveCount(1)
  await expect(dialog.getByRole('img', { name: /^Proxy preview: Gengar,/ })).toHaveCount(0)
  await expect(dialog.getByText('Card image unavailable. A minimal proxy will be used.', { exact: true })).toBeVisible()
  const pending = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click()
  const download = await pending
  expect(download.suggestedFilename()).toBe('Pokedex-JA-Gen-2-proxies.pdf')
  expect((await proxyDownloadBytes(download)).toString('latin1').startsWith('%PDF-')).toBe(true)
  await expect(dialog.getByText('Downloaded 1 proxy.', { exact: true })).toBeVisible()
  await generation.selectOption('3')
  await expect(dialog.getByText('Could not load this generation.', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Download PDF', exact: true })).toBeDisabled()
  expect(requests.filter(query => query.generation).every(query => ['1', '2', '3'].includes(query.generation) && query.lang === 'ja' && query.status === 'all')).toBe(true)
  expect(images.some(url => url.endsWith('/artwork/152.png'))).toBe(true)
  expect(state.writes).toEqual([])
})

test('Pokédex image zoom and card details preserve preferred cards and corrected variant artwork', async ({ page }) => {
  const { state, preferences, cards } = await mockPokedexCollections(page)
  preferences['en:grouped'] = { preferred_card_id: 'gengar-en-1', owned: true }
  cards[0].image_override_url = '/api/images/card/gengar-en-1/small?v=default'
  const detail = {
    ...cards[0], hp: '130', artist: 'Test artist', retreat: 0, regulation_mark: 'H',
    set_ref: { id: 'set_en', name: 'Stellar Crown', release_date: '2024-09-13', series: 'Scarlet & Violet' },
    attacks: [{ name: 'Shadow Ball', damage: '100', cost: ['Psychic'], effect: 'Full attack description' }],
    abilities: [{ name: 'Night Shade', effect: 'Full ability description' }],
    price_quote: { amount: 4, currency: 'EUR' },
    variants: [
      { key: 'normal', name: 'Normal', included: false, is_custom: false, price: 4, image_url: '/api/images/card/gengar-en-1/small?v=normal&variant_id=1' },
      { key: 'reverse holo', name: 'Reverse Holo', included: false, is_custom: false, price: 7, image_url: '/api/images/card/gengar-en-1/small?v=reverse&variant_id=2' },
    ],
  }
  await page.route('**/api/checklists/cards/gengar-en-1', route => route.fulfill({ json: detail }))
  await page.goto('/pokedex?lang=en')
  await page.getByRole('button', { name: 'Enlarge Gengar preferred card', exact: true }).click()
  let zoom = page.getByRole('dialog', { name: 'Zoom image — Gengar preferred card', exact: true })
  await expect(zoom.getByRole('img')).toHaveAttribute('src', '/api/images/card/gengar-en-1/large?v=default')
  await zoom.press('Escape')
  await expect(page).toHaveURL(/\/pokedex\?lang=en/)
  await page.getByRole('button', { name: '#094 Gengar, Owned', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Preferred Pokédex card', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Enlarge Gengar preferred card', exact: true }).click()
  zoom = page.getByRole('dialog', { name: 'Zoom image — Gengar', exact: true })
  await expect(zoom).toBeVisible()
  await zoom.getByRole('button', { name: 'Close', exact: true }).click()
  const selected = page.locator('article').filter({ has: page.getByRole('button', { name: 'Set Gengar #001 as preferred', exact: true }) })
  await selected.getByRole('button', { name: 'Gengar', exact: true }).click()
  zoom = page.getByRole('dialog', { name: 'Zoom image — Gengar', exact: true })
  await expect(zoom).toBeVisible()
  await zoom.press('Escape')
  await selected.getByRole('button', { name: 'View Gengar #001 card details', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Gengar', exact: true })
  const information = dialog.getByRole('region', { name: 'Card information', exact: true })
  await expect(information.getByText('Stellar Crown', { exact: true })).toBeVisible()
  await expect(information.locator('time')).toHaveAttribute('datetime', '2024-09-13')
  await expect(information.getByText('Test artist', { exact: true })).toBeVisible()
  await expect(information).toContainText('Full attack description')
  await expect(information).toContainText('Full ability description')
  await dialog.getByRole('button', { name: 'Enlarge Gengar Reverse Holo image', exact: true }).click()
  zoom = page.getByRole('dialog', { name: 'Zoom image — Gengar Reverse Holo', exact: true })
  await expect(zoom.getByRole('img')).toHaveAttribute('src', '/api/images/card/gengar-en-1/large?v=reverse&variant_id=2')
  await zoom.press('Escape')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden')
  expect(preferences['en:grouped']).toEqual({ preferred_card_id: 'gengar-en-1', owned: true })
  expect(state.writes).toEqual([])
})

for (const [label, path, listId] of [
  ['Binder', '/binders/1', 1], ['Deck', '/decks/3', 3], ['Collection', '/collection/set_en', 4],
]) {
  test(`${label} thumbnails open corrected large images and close with X, outside click, or Escape`, async ({ page }) => {
    const entries = { 1: [], 2: [], 3: [], 4: [] }
    entries[listId] = [{ id: 1, variant_key: 'reverse holo', required_quantity: 2, owned_quantity: 1 }]
    const state = await mockChecklists(page, { initial: {
      entries, images: { 'reverse holo': '/api/images/card/card_en/small?v=corrected&variant_id=2' },
    } })
    await page.goto(path)
    const trigger = page.getByRole('button', { name: 'Enlarge Card A Reverse Holo image', exact: true })
    await expect(trigger).toBeVisible()
    const thumbnail = await trigger.getByRole('img').boundingBox()
    expect(thumbnail.height).toBeLessThanOrEqual(160)
    await expect(page.getByText('Reverse Holo', { exact: true })).toHaveCSS('font-size', '10px')
    const overflow = await page.evaluate(() => document.body.style.overflow)
    const writes = state.writes.length
    const preview = page.getByRole('dialog', { name: 'Zoom image — Card A Reverse Holo', exact: true })

    await trigger.click()
    const enlarged = preview.getByRole('img', { name: 'Card A Reverse Holo', exact: true })
    await expect(enlarged).toHaveAttribute('src', '/api/images/card/card_en/large?v=corrected&variant_id=2')
    expect((await enlarged.boundingBox()).height).toBeGreaterThan(thumbnail.height * 1.8)
    await expect(page.locator('body')).toHaveCSS('overflow', 'hidden')
    await enlarged.click()
    await expect(preview).toBeVisible()
    await preview.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(preview).toHaveCount(0)
    await expect(trigger).toBeFocused()
    expect(await page.evaluate(() => document.body.style.overflow)).toBe(overflow)

    await trigger.click()
    await preview.getByTestId('image-zoom-surface').click({ position: { x: 4, y: 100 } })
    await expect(preview).toHaveCount(0)
    await expect(trigger).toBeFocused()

    await trigger.press('Enter')
    await expect(preview).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await expect(trigger).toBeFocused()
    expect(state.writes).toHaveLength(writes)
    expect(state.entries[listId][0].owned_quantity).toBe(1)
  })
}

test('compact checklists fit more columns while preserving usable thumbnails', async ({ page }, testInfo) => {
  const variants = Array.from({ length: 14 }, (_, index) => ({ key: `variant-${index}`, name: `Variant ${index + 1}`, price: 4, is_custom: false }))
  const entries = variants.map((variant, index) => ({ id: index + 1, variant_key: variant.key, required_quantity: 1, owned_quantity: 0 }))
  await mockChecklists(page, { initial: { variants, entries: { 1: entries, 2: [], 3: [], 4: [] } } })
  await page.goto('/binders/1')
  const cards = page.locator('article')
  await expect(cards).toHaveCount(14)
  const positions = await cards.evaluateAll(items => items.map(item => ({ top: item.getBoundingClientRect().top, height: item.querySelector('img').getBoundingClientRect().height })))
  const firstRow = positions.filter(item => Math.abs(item.top - positions[0].top) < 2)
  expect(firstRow.length).toBe(page.viewportSize().width >= 1280 ? 6 : 2)
  expect(positions.every(item => item.height > 160 && item.height <= 320)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('compact-checklist.png') })
})

test('Card Search uses compact thumbnails and the same dense grid as checklists', async ({ page }) => {
  const state = await mockChecklists(page)
  const longVariant = { key: 'long', name: 'Holo - Cosmos - Championship Set Logo - First Edition Corrected Image', price: 25, is_custom: true }
  const cards = Array.from({ length: 14 }, (_, index) => ({ ...card, id: index ? `search-${index}_en` : card.id,
    name: `Card ${index + 1}`, number: String(index + 1), variants: index % 2 ? [...state.variants, longVariant] : [state.variants[0]], inclusion: 'none' }))
  await page.route(url => url.pathname === '/api/checklists/catalogue', route => route.fulfill({ json: { cards, total: cards.length, page: 1, page_size: 24, currency: 'EUR' } }))
  await page.goto('/search')
  const tiles = page.locator('article')
  await expect(tiles).toHaveCount(14)
  const positions = await tiles.evaluateAll(items => items.map(item => ({ top: item.getBoundingClientRect().top, height: item.querySelector('img').getBoundingClientRect().height })))
  const firstRow = positions.filter(item => Math.abs(item.top - positions[0].top) < 2)
  expect(firstRow).toHaveLength(page.viewportSize().width >= 1280 ? 6 : 2)
  expect(positions.every(item => item.height > 160 && item.height <= 320)).toBe(true)
  const heights = await tiles.evaluateAll(items => items.map(item => item.getBoundingClientRect().height))
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(1)
  const tags = tiles.nth(1).getByTitle(`${longVariant.name} · Custom`, { exact: true })
  await expect(tags).toBeVisible()
  await expect(tags).toHaveCSS('text-overflow', 'ellipsis')
  await expect(tags).toHaveCSS('white-space', 'nowrap')
  await expect(tiles.first().locator('.card-price-highlight')).toHaveCSS('color', 'rgb(34, 197, 94)')
  await expect(tiles.first()).toContainText('€4.00')
  await page.getByRole('button', { name: 'View Card 1 variants', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Card 1', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Card Search shows set release dates and requests newest or oldest order for the full query', async ({ page }) => {
  const state = await mockChecklists(page)
  const cards = [
    { ...card, id: 'old_en', name: 'Pikachu Old', number: '999', set_id: 'old', set_ref: { id: 'old_en', name: 'Old Set', release_date: '2020-01-01' } },
    { ...card, id: 'new2_en', name: 'Pikachu Two', number: '002', set_id: 'new', set_ref: { id: 'new_en', name: 'New Set', release_date: '2026-10-01' } },
    { ...card, id: 'new201_en', name: 'Pikachu High', number: '201', set_id: 'new', set_ref: { id: 'new_en', name: 'New Set', release_date: '2026-10-01' } },
    { ...card, id: 'unknown_en', name: 'Pikachu Undated', number: '500', set_ref: { name: 'Undated Set' } },
  ].map(row => ({ ...row, variants: state.variants, inclusion: 'none' }))
  const queries = []
  await page.route(url => url.pathname === '/api/checklists/catalogue', route => {
    const params = new URL(route.request().url()).searchParams
    queries.push(Object.fromEntries(params))
    const ids = params.get('sort') === 'release_asc' ? ['old_en', 'new2_en', 'new201_en', 'unknown_en'] : ['new201_en', 'new2_en', 'old_en', 'unknown_en']
    return route.fulfill({ json: { cards: ids.map(id => cards.find(card => card.id === id)), total: cards.length, page: 1, page_size: 24 } })
  })
  await page.goto('/search')
  const titles = page.locator('article h2')
  await expect(titles).toHaveText(['Pikachu High', 'Pikachu Two', 'Pikachu Old', 'Pikachu Undated'])
  await expect(page.locator('article time[datetime="2026-10-01"]')).toHaveCount(2)
  await expect(page.locator('article').last()).toContainText('Release date unknown')
  await page.getByRole('textbox', { name: 'Search database cards', exact: true }).fill('Pikachu')
  await page.getByRole('combobox', { name: 'Card release order', exact: true }).selectOption('release_asc')
  await expect(titles).toHaveText(['Pikachu Old', 'Pikachu Two', 'Pikachu High', 'Pikachu Undated'])
  expect(queries.some(query => query.q === 'Pikachu' && query.sort === 'release_asc' && query.page === '1')).toBe(true)
})

test('Collections show release dates and retain oldest-first selection after reload', async ({ page }) => {
  await mockChecklists(page, { guest: true })
  const sets = [
    { id: 'new_en', name: 'New Set', lang: 'en', release_date: '2026-10-01' },
    { id: 'old_en', name: 'Old Set', lang: 'en', release_date: '2020-01-01' },
    { id: 'unknown_en', name: 'Undated Set', lang: 'en', release_date: null },
  ]
  await page.route(url => url.pathname === '/api/checklists/collections', route => {
    const oldest = new URL(route.request().url()).searchParams.get('sort') === 'release_asc'
    return route.fulfill({ json: oldest ? [sets[1], sets[0], sets[2]] : sets })
  })
  await page.goto('/collection')
  await expect(page.locator('main h2')).toHaveText(['New Set', 'Old Set', 'Undated Set'])
  await expect(page.locator('time[datetime="2026-10-01"]')).toHaveText('Oct 1, 2026')
  await page.getByRole('combobox', { name: 'Collection release order', exact: true }).selectOption('release_asc')
  await expect(page.locator('main h2')).toHaveText(['Old Set', 'New Set', 'Undated Set'])
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Collection release order', exact: true })).toHaveValue('release_asc')
  await expect(page.locator('main h2')).toHaveText(['Old Set', 'New Set', 'Undated Set'])
})

test('Pokédex Japanese cards sort by set release then number and refresh newly imported cards', async ({ page }) => {
  await page.clock.install()
  const { cards } = await mockPokedexCollections(page)
  const make = (id, set, date, number) => ({ ...card, id, set_id: set, lang: 'ja', name: 'Gengar', number,
    set_ref: { id: `${set}_ja`, name: set, release_date: date }, price_trend: 4 })
  cards.splice(0, cards.length, make('old_ja', 'old', '2020-01-01', '999'), make('new2_ja', 'new', '2026-10-01', '002'),
    make('new201_ja', 'new', '2026-10-01', '201'), make('undated_ja', 'undated', null, '500'))
  await page.goto('/pokedex/94?lang=ja')
  const choices = page.locator('article button[aria-label^="Set Gengar"]')
  await expect(choices).toHaveCount(4)
  const labels = () => choices.evaluateAll(items => items.map(item => item.getAttribute('aria-label')))
  expect(await labels()).toEqual(['Set Gengar #201 as preferred', 'Set Gengar #002 as preferred', 'Set Gengar #999 as preferred', 'Set Gengar #500 as preferred'])
  await expect(page.locator('article time[datetime="2026-10-01"]')).toHaveCount(2)
  const order = page.getByRole('combobox', { name: 'Pokédex card order', exact: true })
  await order.selectOption('release_asc')
  expect(await labels()).toEqual(['Set Gengar #999 as preferred', 'Set Gengar #002 as preferred', 'Set Gengar #201 as preferred', 'Set Gengar #500 as preferred'])
  await order.selectOption('release_desc')
  cards.push(make('new250_ja', 'new', '2026-10-01', '250'))
  await page.clock.fastForward(31000)
  await expect(choices).toHaveCount(5)
  await expect(choices.first()).toHaveAttribute('aria-label', 'Set Gengar #250 as preferred')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('a corrected variant image persists after reload and can be reset without quantity changes', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: { 1: [
    { id: 1, variant_key: 'normal', required_quantity: 2, owned_quantity: 1 },
    { id: 2, variant_key: 'reverse holo', required_quantity: 2, owned_quantity: 1 },
  ], 2: [], 3: [], 4: [] } } })
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Replace Card A Reverse Holo image', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Replace card image', exact: true })
  await expect(editor.getByRole('button', { name: 'Save image', exact: true })).toBeDisabled()
  await editor.getByLabel('Corrected card image', { exact: true }).setInputFiles(correctedImageFile)
  await expect(editor.getByRole('img', { name: 'Corrected image preview', exact: true })).toHaveAttribute('src', /^blob:/)
  await editor.getByRole('button', { name: 'Save image', exact: true }).click()
  await expect(editor).toHaveCount(0)
  const corrected = page.getByRole('img', { name: 'Card A Reverse Holo', exact: true })
  await expect(corrected).toHaveAttribute('src', /\?v=1&variant_id=2$/)
  await expect(page.getByRole('img', { name: 'Card A Normal', exact: true })).toHaveAttribute('src', '/api/images/card/card_en/small')
  expect(state.uploads[0].key).toBe('reverse holo')
  expect(state.uploads[0].contentType).toContain('multipart/form-data; boundary=')
  expect(state.uploads[0].body).toContain('filename="corrected.png"')
  await page.reload()
  await expect(corrected).toHaveAttribute('src', /\?v=1&variant_id=2$/)
  await page.getByRole('button', { name: 'Replace Card A Reverse Holo image', exact: true }).click()
  await editor.getByRole('button', { name: 'Use default image', exact: true }).click()
  await page.getByRole('dialog', { name: 'Remove corrected image?', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(corrected).toHaveAttribute('src', /\?v=1&variant_id=2$/)
  await editor.getByRole('button', { name: 'Use default image', exact: true }).click()
  await page.getByRole('dialog', { name: 'Remove corrected image?', exact: true }).getByRole('button', { name: 'Remove correction', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(corrected).toHaveAttribute('src', '/api/images/card/card_en/small')
  expect(state.entries[1].map(row => [row.required_quantity, row.owned_quantity])).toEqual([[2, 1], [2, 1]])
})

test('Restore original downloads before replacing a correction and keeps it when the source fails', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: { 1: [
    { id: 1, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 1 },
  ], 2: [], 3: [], 4: [] } } })
  state.images['reverse holo'] = '/api/images/card/card_en/small?v=corrected&variant_id=2'
  let fail = true
  let release
  const gate = new Promise(resolve => { release = resolve })
  const requests = []
  await page.route(url => url.pathname === '/api/checklists/cards/card_en/image/restore-original', async route => {
    requests.push(new URL(route.request().url()).searchParams.get('variant_key'))
    if (fail) return route.fulfill({ status: 502, json: { detail: 'Could not download the original image; your current correction was kept' } })
    await gate
    state.images['reverse holo'] = '/api/images/card/card_en/small?v=restored&variant_id=2'
    return route.fulfill({ json: { restored: true } })
  })
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Replace Card A Reverse Holo image', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Replace card image', exact: true })
  await editor.getByRole('button', { name: 'Restore original from URL', exact: true }).click()
  await page.getByRole('dialog', { name: 'Restore original image?', exact: true }).getByRole('button', { name: 'Restore original', exact: true }).click()
  await expect(page.getByText('Could not download the original image; your current correction was kept', { exact: true })).toBeVisible()
  await expect(editor).toBeVisible()
  expect(state.images['reverse holo']).toContain('v=corrected')
  fail = false
  try {
    await editor.getByRole('button', { name: 'Restore original from URL', exact: true }).click()
    await page.getByRole('dialog', { name: 'Restore original image?', exact: true }).getByRole('button', { name: 'Restore original', exact: true }).click()
    await expect(editor.getByRole('button', { name: 'Restore original from URL', exact: true })).toBeDisabled()
    await expect(editor.getByRole('status', { name: 'Downloading original image', exact: true })).toBeVisible()
    expect(state.images['reverse holo']).toContain('v=corrected')
    release()
    await expect(editor).toHaveCount(0)
    await expect(page.getByRole('img', { name: 'Card A Reverse Holo', exact: true })).toHaveAttribute('src', /v=restored/)
    expect(requests).toEqual(['reverse holo', 'reverse holo'])
  } finally {
    release()
  }
})

test('variant picker edits default artwork and exact variants in nested dialogs', async ({ page }) => {
  const state = await mockChecklists(page)
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  await page.getByRole('button', { name: 'View Card A variants', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Card A', exact: true })
  const editor = page.getByRole('dialog', { name: 'Replace card image', exact: true })
  await picker.getByRole('button', { name: 'Replace default card image', exact: true }).click()
  await editor.getByLabel('Corrected card image', { exact: true }).setInputFiles(correctedImageFile)
  await editor.getByRole('button', { name: 'Save image', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(picker.getByRole('img', { name: 'Card A', exact: true })).toHaveAttribute('src', /\?v=1$/)
  await picker.getByRole('button', { name: 'Replace Reverse Holo image', exact: true }).click()
  await editor.getByLabel('Corrected card image', { exact: true }).setInputFiles(correctedImageFile)
  await editor.getByRole('button', { name: 'Save image', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(picker.getByRole('img', { name: 'Card A Reverse Holo', exact: true })).toHaveAttribute('src', /\?v=2&variant_id=2$/)
  await expect(picker.getByRole('img', { name: 'Card A Normal', exact: true })).toHaveAttribute('src', /\?v=1$/)
  await picker.getByRole('button', { name: 'Replace default card image', exact: true }).click()
  await editor.getByRole('button', { name: 'Use catalogue image', exact: true }).click()
  await page.getByRole('dialog', { name: 'Remove corrected image?', exact: true }).getByRole('button', { name: 'Remove correction', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(picker.getByRole('img', { name: 'Card A Normal', exact: true })).toHaveAttribute('src', '/api/images/card/card_en/small')
  await expect(picker.getByRole('img', { name: 'Card A Reverse Holo', exact: true })).toHaveAttribute('src', /\?v=2&variant_id=2$/)
  expect(state.entries[1]).toEqual([])
})

test('Trade binders stay above ordinary binders while each group follows the selected sort', async ({ page }) => {
  await mockChecklists(page, { initial: { lists: [
    { id: 1, type: 'binder', name: 'Alpha regular', created_at: '2026-11-20', is_public: true },
    { id: 2, type: 'binder', name: 'Zebra regular', created_at: '2026-11-19', is_public: true },
    { id: 3, type: 'binder', name: 'Zebra trade', created_at: '2026-01-01', is_public: true, is_trade_binder: true },
    { id: 4, type: 'binder', name: 'Alpha trade', created_at: '2026-02-01', is_public: true, is_trade_binder: true },
  ] } })
  await page.goto('/binders')
  const names = page.locator('article.saved-list-tile h2')
  await expect(names).toHaveText(['Alpha trade', 'Zebra trade', 'Alpha regular', 'Zebra regular'])
  await page.getByRole('combobox', { name: 'Sort Binders', exact: true }).selectOption('name_desc')
  await expect(names).toHaveText(['Zebra trade', 'Alpha trade', 'Zebra regular', 'Alpha regular'])
  await page.getByRole('combobox', { name: 'Sort Binders', exact: true }).selectOption('created_desc')
  await expect(names).toHaveText(['Alpha trade', 'Zebra trade', 'Alpha regular', 'Zebra regular'])
  await page.reload()
  await expect(names).toHaveText(['Alpha trade', 'Zebra trade', 'Alpha regular', 'Zebra regular'])
})

test('Save view and selection controls align in search and the view button is absent when adding cards', async ({ page }) => {
  await mockChecklists(page)
  await page.goto('/search')
  const save = page.getByRole('button', { name: 'Save view', exact: true }), select = page.getByRole('button', { name: 'Select cards', exact: true })
  await expect(save).toBeVisible()
  const [saveBox, selectBox] = await Promise.all([save.boundingBox(), select.boundingBox()])
  expect(Math.abs(saveBox.y - selectBox.y)).toBeLessThan(1)
  expect(Math.abs(saveBox.height - selectBox.height)).toBeLessThan(1)
  await page.getByRole('combobox', { name: 'Target Binder or Deck', exact: true }).selectOption('1')
  await expect(save).toHaveCount(0)
  await expect(select).toBeVisible()
  for (const path of ['/binders/1', '/decks/3', '/collection/set_en']) {
    await page.goto(path)
    await page.getByRole('button', { name: path.includes('collection') ? 'Additional Variants' : 'Add Cards', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Add Cards', exact: true })
    await expect(picker.getByRole('button', { name: 'Save view', exact: true })).toHaveCount(0)
    await expect(picker.getByRole('button', { name: 'Select cards', exact: true })).toBeVisible()
    await picker.getByRole('button', { name: 'Close', exact: true }).click()
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('admin eye toggles persist and new Binders start hidden', async ({ page }) => {
  const state = await mockChecklists(page)
  await page.goto('/binders')
  const show = page.getByRole('button', { name: 'Show First Binder to guests', exact: true })
  await expect(show).toHaveAttribute('aria-pressed', 'false')
  await expect(show.locator('svg')).toHaveClass(/text-red-500/)
  const hiddenColor = await show.locator('svg').evaluate(svg => getComputedStyle(svg).color)
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'water'))
  await expect(show.locator('svg')).toHaveCSS('color', hiddenColor)
  await show.click()
  const hide = page.getByRole('button', { name: 'Hide First Binder from guests', exact: true })
  await expect(hide).toHaveAttribute('aria-pressed', 'true')
  await expect(hide.locator('svg')).toHaveClass(/text-green/)
  expect(state.writes.at(-1)).toEqual({ path: '/api/checklists/lists/1', json: { is_public: true } })
  await page.reload()
  await expect(hide).toHaveAttribute('aria-pressed', 'true')
  await hide.click()
  await expect(show).toHaveAttribute('aria-pressed', 'false')
  expect(state.writes.at(-1).json).toEqual({ is_public: false })
  await page.getByRole('button', { name: 'New Binder', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'New Binder', exact: true })
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('New Hidden Binder')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Show New Hidden Binder to guests', exact: true })).toHaveAttribute('aria-pressed', 'false')
})

test('guests navigate to shared Binders and browse cards without edit controls', async ({ page }) => {
  const state = await mockChecklists(page, { guest: true })
  state.lists[0].is_public = true
  state.entries[1] = [{ id: 1, variant_key: 'normal', required_quantity: 2, owned_quantity: 1 }]
  await page.goto('/')
  await page.getByRole('button', { name: 'Binders', exact: true }).click()
  await expect(page).toHaveURL(/\/binders$/)
  await expect(page.getByRole('heading', { name: 'First Binder', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Second Binder', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /New Binder|Edit |Delete |to guests|from guests/ })).toHaveCount(0)
  await page.getByRole('button').filter({ has: page.getByRole('heading', { name: 'First Binder', exact: true }) }).click()
  await expect(page.locator('article h2')).toHaveText('Card A')
  await expect(page.getByText('Owned 1/2', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('spinbutton')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Add Cards|Remove |Replace .*image/ })).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Search checklist', exact: true }).fill('absent')
  await expect(page.getByText('No matching card variants.', { exact: true })).toBeVisible()
  expect(state.writes).toEqual([])
})

test('guests see an empty state and cannot open hidden Binder or Deck links', async ({ page }) => {
  const state = await mockChecklists(page, { guest: true })
  state.lists[2].is_public = true
  await page.goto('/binders')
  await expect(page.getByText('No Binders have been shared yet.', { exact: true })).toBeVisible()
  for (const id of [1, 3]) {
    await page.goto(`/binders/${id}`)
    await expect(page.getByRole('alert')).toHaveText('Could not load this checklist.')
    await expect(page.getByRole('heading', { name: /First Binder|Deck|Card A/, exact: true })).toHaveCount(0)
  }
  expect(state.writes).toEqual([])
})

test('a Binder hidden while a guest is viewing it clears cached card details', async ({ page }) => {
  await page.clock.install()
  const state = await mockChecklists(page, { guest: true })
  state.lists[0].is_public = true
  state.entries[1] = [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }]
  await page.goto('/binders/1')
  await expect(page.getByRole('heading', { name: 'Card A', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Enlarge Card A Normal image', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Zoom image — Card A Normal', exact: true })).toBeVisible()
  state.lists[0].is_public = false
  await page.clock.fastForward(31000)
  await expect(page.getByRole('alert')).toHaveText('Could not load this checklist.')
  await expect(page.getByRole('heading', { name: 'First Binder', exact: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Card A', exact: true })).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
  expect(state.writes).toEqual([])
})

test('bulk add creates separate missing variants and disables duplicate addition', async ({ page }) => {
  const state = await mockChecklists(page)
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  const select = page.getByRole('button', { name: 'Select Card A for bulk add', exact: true })
  await expect(select).toHaveCount(1)
  await expect(select).toHaveCSS('background-color', 'color(srgb 0.0784314 0.0784314 0.133333 / 0.96)')
  const tile = page.locator('article').first()
  const tileBox = await tile.boundingBox(), selectBox = await select.boundingBox()
  expect(selectBox.x - tileBox.x).toBeLessThanOrEqual(10)
  expect(selectBox.y - tileBox.y).toBeLessThanOrEqual(10)
  expect(selectBox.width).toBeGreaterThanOrEqual(44)
  await expect(tile.locator('.catalogue-card-actions .ownership-button')).toHaveCount(0)
  await expect(select).toHaveAttribute('aria-pressed', 'false')
  await select.click()
  await expect(select).toHaveAttribute('aria-pressed', 'true')
  await expect(select).toHaveCount(1)
  await select.click()
  await expect(page.getByRole('button', { name: 'Add Missing Variants (0)', exact: true })).toBeDisabled()
  await select.click()
  await page.getByRole('button', { name: 'Add Missing Variants (1)', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Card A: all variants included', exact: true })).toBeDisabled()
  await expect(select).toHaveCount(0)
  await page.getByRole('dialog', { name: 'Add Cards', exact: true }).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Own Card A Normal', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('button', { name: 'Own Card A Reverse Holo', exact: true })).toHaveAttribute('aria-pressed', 'false')
  expect(state.entries[1]).toHaveLength(2)
  expect(state.entries[1].every(item => item.required_quantity === 1 && item.owned_quantity === 0)).toBe(true)
})

test('ownership and explicit copy counts stay in the current Binder', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 }],
    2: [{ id: 2, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 }], 3: [], 4: [],
  } } })
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Own Card A Normal', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Own Card A Normal', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const required = page.getByRole('spinbutton', { name: 'Card A Normal required copies', exact: true })
  await required.fill('4')
  await required.press('Tab')
  await expect(required).toHaveValue('4')
  await expect.poll(() => state.entries[1][0].required_quantity).toBe(4)
  const owned = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  await owned.fill('2')
  await owned.press('Tab')
  await expect.poll(() => state.entries[1][0].owned_quantity).toBe(2)
  await page.goto('/binders/2')
  await expect(page.getByRole('button', { name: 'Own Card A Normal', exact: true })).toHaveAttribute('aria-pressed', 'false')
  expect(state.entries[2][0].owned_quantity).toBe(0)
})

function ownershipExample(listId = 1) {
  const entries = { 1: [], 2: [], 3: [], 4: [] }
  entries[listId] = [
    { id: 1, variant_key: 'normal', required_quantity: 2, owned_quantity: 2 },
    { id: 2, variant_key: 'reverse holo', required_quantity: 3, owned_quantity: 1 },
    { id: 3, variant_key: 'holo', required_quantity: 1, owned_quantity: 0 },
  ]
  return { entries, variants: [
    { key: 'normal', name: 'Normal', is_custom: false, price: 4 },
    { key: 'reverse holo', name: 'Reverse Holo', is_custom: false, price: 9 },
    { key: 'holo', name: 'Holo', is_custom: false, price: 6 },
  ] }
}

for (const guest of [false, true]) {
  test(`${guest ? 'guest' : 'admin'} collection For Trade filters duplicate variants and preserves shared QR views`, async ({ page }) => {
    const state = await mockChecklists(page, { guest, initial: {
      ...ownershipExample(4),
      entries: { 4: [
        { id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 },
        { id: 2, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 1 },
        { id: 3, variant_key: 'normal', required_quantity: 2, owned_quantity: 2, card: { id: 'b_en', name: 'Card B', number: '2' } },
        { id: 4, variant_key: 'reverse holo', required_quantity: 4, owned_quantity: 2, card: { id: 'c_en', name: 'Card C', number: '10' } },
        { id: 5, variant_key: 'holo', required_quantity: 1, owned_quantity: 0, card: { id: 'd_en', name: 'Card D', number: '11' } },
      ] },
    } })
    await page.goto('/collection/set_en?lang=en')
    const cards = page.locator('article')
    const selector = page.getByRole('combobox', { name: 'Ownership status', exact: true })
    await expect(cards).toHaveCount(5)
    await expect(cards.getByText(/Trade: [0-9]+/)).toHaveCount(2)
    // Owning two different finishes once each does not make either a duplicate.
    await expect(cards.filter({ has: page.getByRole('heading', { name: 'Card A', exact: true }) }).getByText(/Trade: [0-9]+/)).toHaveCount(0)
    await expect(selector.locator('option[value="for_trade"]')).toHaveText('For Trade (2)')
    await selector.selectOption('for_trade')
    await expect(cards).toHaveCount(2)
    await expect(cards.getByRole('heading')).toHaveText(['Card B', 'Card C'])
    await expect(cards.locator('.checklist-ownership-label')).toHaveText(['Owned', 'Owned'])
    await page.getByRole('combobox', { name: 'Sort checklist cards', exact: true }).selectOption('number_desc')
    await expect(cards.getByRole('heading')).toHaveText(['Card C', 'Card B'])
    await page.getByRole('textbox', { name: 'Search checklist', exact: true }).fill('Reverse Holo')
    await expect(cards).toHaveCount(1)
    await expect(cards.getByRole('heading')).toHaveText('Card C')
    await expect(selector.locator('option[value="for_trade"]')).toHaveText('For Trade (1)')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.getByRole('button', { name: 'Share link', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Share checklist', exact: true })
    await expect(dialog).toContainText('For Trade cards, with more than one owned copy of each variant')
    const link = await dialog.getByRole('textbox', { name: 'Share link', exact: true }).inputValue()
    expect(Object.fromEntries(new URL(link).searchParams)).toEqual({ status: 'for_trade', card_q: 'Reverse Holo', lang: 'en', card_sort: 'number_desc' })
    expect(await scanShareQr(dialog.getByRole('img', { name: 'QR code for Official Set', exact: true }))).toBe(link)
    await page.goto(link)
    await expect(selector).toHaveValue('for_trade')
    await expect(cards).toHaveCount(1)
    await expect(cards.getByRole('heading')).toHaveText('Card C')
    if (guest) {
      await expect(page.getByRole('spinbutton')).toHaveCount(0)
      expect(state.writes).toEqual([])
    }
  })
}

test('collection For Trade tags and filter counts follow ownership changes immediately', async ({ page }) => {
  const state = await mockChecklists(page, { initial: ownershipExample(4) })
  await page.goto('/collection/set_en')
  const cards = page.locator('article')
  const selector = page.getByRole('combobox', { name: 'Ownership status', exact: true })
  await expect(cards.getByText(/Trade: [0-9]+/)).toHaveCount(1)
  const reverseOwned = page.getByRole('spinbutton', { name: 'Card A Reverse Holo owned copies', exact: true })
  await reverseOwned.fill('2')
  await reverseOwned.press('Enter')
  await expect.poll(() => state.entries[4][1].owned_quantity).toBe(2)
  await expect(cards.getByText(/Trade: [0-9]+/)).toHaveCount(2)
  await selector.selectOption('for_trade')
  await expect(cards).toHaveCount(2)
  await page.getByRole('button', { name: 'Decrease Card A Normal owned copies', exact: true }).click()
  await expect(cards).toHaveCount(1)
  await expect(selector.locator('option[value="for_trade"]')).toHaveText('For Trade (1)')
  await page.getByRole('button', { name: 'Decrease Card A Reverse Holo owned copies', exact: true }).click()
  await expect(cards).toHaveCount(0)
  await expect(selector.locator('option[value="for_trade"]')).toHaveText('For Trade (0)')
  await expect(page.getByText('No matching card variants.', { exact: true })).toBeVisible()
  await selector.selectOption('all')
  await expect(cards).toHaveCount(3)
  await expect(cards.getByText(/Trade: [0-9]+/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true }).click()
  await expect(cards.getByText(/Trade: [0-9]+/)).toHaveCount(1)
})

for (const [path, listId] of [['/binders/1', 1], ['/decks/3', 3]]) {
  test(`For Trade is collection-only and stays absent on ${path}`, async ({ page }) => {
    await mockChecklists(page, { initial: ownershipExample(listId) })
    await page.goto(`${path}?status=for_trade`)
    await expect(page.locator('article')).toHaveCount(3)
    const selector = page.getByRole('combobox', { name: 'Ownership status', exact: true })
    await expect(selector).toHaveValue('all')
    await expect(selector.locator('option[value="for_trade"]')).toHaveCount(0)
    await expect(selector.locator('option[value="hidden"]')).toHaveCount(0)
    await expect(selector.locator('option[value="collection"]')).toHaveCount(0)
    await expect(page.locator('article').getByText(/Trade: [0-9]+/)).toHaveCount(0)
    await page.getByRole('button', { name: 'View Card A Normal card details', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Card A', exact: true }).getByRole('button', { name: /Hide .* card from collection|Restore .* card in collection/ })).toHaveCount(0)
  })
}

for (const guest of [false, true]) test(`Collection card exports download scoped JSON and CSV without images (${guest ? 'guest' : 'admin'})`, async ({ page }, testInfo) => {
  const initial = ownershipExample(4)
  initial.entries[4][1].is_hidden = true
  const state = await mockChecklists(page, { guest, initial })
  await page.goto('/collection/set_en?status=owned&card_sort=number_desc')
  await page.getByRole('button', { name: 'Export cards', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Export collection', exact: true })
  const scope = dialog.getByRole('combobox', { name: 'Cards to export', exact: true })
  const format = dialog.getByRole('combobox', { name: 'Collection export format', exact: true })
  await expect(scope).toHaveValue('current')
  await expect(dialog.getByRole('status')).toContainText('1 card variant to export')
  await expect(dialog).toContainText('No images, photos or image links')
  await format.selectOption('json')
  const writes = state.writes.length
  for (const [value, expected] of [['current', ['normal']], ['collection', ['holo', 'normal']], ['missing', ['holo']], ['owned', ['normal']], ['for_trade', ['normal']], ['hidden', ['reverse holo']], ['all', ['holo', 'normal', 'reverse holo']]]) {
    await scope.selectOption(value)
    const pending = page.waitForEvent('download')
    await dialog.getByRole('button', { name: 'Download JSON', exact: true }).click()
    const download = await pending
    expect(download.suggestedFilename()).toMatch(new RegExp(`-${value}-\\d{4}-\\d{2}-\\d{2}\\.json$`))
    const content = (await proxyDownloadBytes(download)).toString('utf8')
    const exported = JSON.parse(content)
    expect(exported.scope).toBe(value)
    expect(exported.cards.map(card => card.variant_key).sort()).toEqual(expected)
    expect(exported.count).toBe(expected.length)
    expect(exported.cards.every(card => card.collection === 'Official Set')).toBe(true)
    if (value === 'for_trade') expect(exported.cards[0]).toMatchObject({ owned_quantity: 2, trade_quantity: 1 })
    if (value === 'missing') expect(exported.cards[0]).toMatchObject({ owned_quantity: 0, missing_quantity: 1 })
    if (value === 'hidden') expect(exported.cards[0].is_hidden).toBe(true)
    expect(content).not.toMatch(/image_url|images_small|images_large|photos|image_override|pokeball\.svg/)
  }
  await scope.selectOption('missing')
  await format.selectOption('csv')
  const pending = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download CSV', exact: true }).click()
  const download = await pending
  const csv = (await proxyDownloadBytes(download)).toString('utf8')
  expect(download.suggestedFilename()).toMatch(/-missing-\d{4}-\d{2}-\d{2}\.csv$/)
  expect(csv.charCodeAt(0)).toBe(0xfeff)
  expect(csv).toContain('"Card ID","Name"')
  expect(csv).toContain('"Missing copies","Trade copies"')
  expect(csv).toContain('"Holo","holo"')
  expect(csv).not.toMatch(/image_url|images_small|images_large|photos|image_override|pokeball\.svg/)
  expect(state.writes.length).toBe(writes)
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('collection-export.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Ownership status', exact: true })).toHaveValue('owned')
})

test('Collection export saves recent quantity changes and disables downloads for an empty view', async ({ page }) => {
  const state = await mockChecklists(page, { initial: ownershipExample(4) })
  await page.goto('/collection/set_en')
  await page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true }).click()
  await page.getByRole('button', { name: 'Export cards', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Export collection', exact: true })
  await dialog.getByRole('combobox', { name: 'Collection export format', exact: true }).selectOption('json')
  const pending = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download JSON', exact: true }).click()
  const exported = JSON.parse((await proxyDownloadBytes(await pending)).toString('utf8'))
  expect(exported.cards.find(card => card.variant_key === 'normal').owned_quantity).toBe(3)
  expect(state.entries[4][0].owned_quantity).toBe(3)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search checklist', exact: true }).fill('No such Pokemon')
  await expect(page.locator('article')).toHaveCount(0)
  await page.getByRole('button', { name: 'Export cards', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('0 card variants to export')
  await expect(dialog.getByRole('button', { name: 'Download CSV', exact: true })).toBeDisabled()
  await dialog.getByRole('combobox', { name: 'Cards to export', exact: true }).selectOption('collection')
  await expect(dialog.getByRole('status')).toContainText('3 card variants to export')
  await expect(dialog.getByRole('button', { name: 'Download CSV', exact: true })).toBeEnabled()
})

test('The collection card export button is absent from binders and decks', async ({ page }) => {
  await mockChecklists(page, { initial: ownershipExample(1) })
  for (const path of ['/binders/1', '/decks/3']) {
    await page.goto(path)
    await expect(page.getByRole('button', { name: 'Generate proxies', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Export cards', exact: true })).toHaveCount(0)
  }
})

test('hidden collection cards can be hidden per variant in details and restored after reload without losing ownership', async ({ page }) => {
  const initial = ownershipExample(4)
  initial.entries[4][1].owned_quantity = 0
  const state = await mockChecklists(page, { initial })
  await page.goto('/collection/set_en')
  const cards = page.locator('article')
  const progress = page.getByRole('progressbar', { name: 'Official Set collection progress', exact: true })
  const selector = page.getByRole('combobox', { name: 'Ownership status', exact: true })
  const fullValue = page.getByLabel('Full set value', { exact: true })
  await expect(fullValue).toHaveCount(0)
  await expect(cards).toHaveCount(3)
  await page.getByRole('button', { name: 'View Card A Holo card details', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'Card A', exact: true })
  await details.getByRole('button', { name: 'Hide Holo card from collection', exact: true }).click()
  await expect(details.getByRole('button', { name: 'Restore Holo card in collection', exact: true })).toBeEnabled()
  await expect(cards).toHaveCount(2)
  await expect(progress).toHaveAttribute('aria-valuenow', '50')
  await details.getByRole('button', { name: 'Hide Normal card from collection', exact: true }).click()
  await expect(details.getByRole('button', { name: 'Restore Normal card in collection', exact: true })).toBeEnabled()
  await expect(cards).toHaveCount(1)
  await expect(progress).toHaveAttribute('aria-valuenow', '0')
  await details.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(selector.locator('option[value="hidden"]')).toHaveText('Hidden cards (2)')
  await expect(selector.locator('option[value="owned"]')).toHaveText('Owned (0)')
  await expect(selector.locator('option[value="for_trade"]')).toHaveText('For Trade (0)')
  await selector.selectOption('hidden')
  await expect(cards).toHaveCount(2)
  await expect(cards.getByText('Hidden', { exact: true })).toHaveCount(2)
  await page.reload()
  await expect(selector).toHaveValue('hidden')
  await expect(cards).toHaveCount(2)
  await expect(page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })).toHaveValue('2')
  await page.getByRole('button', { name: 'View Card A Normal card details', exact: true }).click()
  await details.getByRole('button', { name: 'Restore Normal card in collection', exact: true }).click()
  await expect(details.getByRole('button', { name: 'Hide Normal card from collection', exact: true })).toBeEnabled()
  await details.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(cards).toHaveCount(1)
  await expect(progress).toHaveAttribute('aria-valuenow', '50')
  await selector.selectOption('collection')
  await expect(cards).toHaveCount(2)
  await expect(cards.getByText(/Trade: [0-9]+/)).toHaveCount(1)
  await expect(page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })).toHaveValue('2')
  expect(state.entries[4][0].owned_quantity).toBe(2)
  expect(state.entries[4][1].is_hidden).toBeUndefined()
  expect(state.writes.filter(write => /entries\//.test(write.path)).map(write => write.json)).toEqual([{ is_hidden: true }, { is_hidden: true }, { is_hidden: false }])
  await page.goto('/collection?progress=complete')
  await expect(page.getByText('No matching official sets.', { exact: true })).toBeVisible()
  await page.goto('/collection')
  await expect(fullValue).toContainText('€13.00')
  await expect(progress).toHaveAttribute('aria-valuenow', '50')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Collection gallery value updates after hiding a variant and stays out of the card-list header', async ({ page }) => {
  await mockChecklists(page, { initial: ownershipExample(4) })
  await page.goto('/collection')
  await expect(page.getByLabel('Full set value', { exact: true })).toContainText('€19.00')
  await page.locator('article > button').first().click()
  await expect(page).toHaveURL(/\/collection\/set_en/)
  await expect(page.getByLabel('Full set value', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'View Card A Holo card details', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'Card A', exact: true })
  await details.getByRole('button', { name: 'Hide Holo card from collection', exact: true }).click()
  await expect(details.getByRole('button', { name: 'Restore Holo card in collection', exact: true })).toBeEnabled()
  await details.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByLabel('Checklist summary', { exact: true }).getByRole('button', { name: 'Collections', exact: true }).click()
  await expect(page.getByLabel('Full set value', { exact: true })).toContainText('€13.00')
})

for (const guest of [false, true]) test(`Full set value flags unknown prices and ignores hidden variants and filters (${guest ? 'guest' : 'admin'})`, async ({ page }, testInfo) => {
  const initial = ownershipExample(4)
  initial.entries[4][0].is_hidden = true
  initial.variants[2].price = null
  const state = await mockChecklists(page, { guest, initial })
  await page.goto('/collection')
  const value = page.getByLabel('Full set value', { exact: true })
  await expect(value).toContainText('€9.00')
  await expect(value).toContainText('1 variant unpriced')
  await page.getByRole('combobox', { name: 'Collection progress', exact: true }).selectOption('started')
  await expect(value).toContainText('€9.00')
  await expect(value).toHaveAttribute('title', /Hiding or restoring variants updates the value/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('full-set-value.png'), fullPage: true })
  state.variants[1].price = null
  await page.reload()
  await expect(value).toContainText('—')
  await expect(value).toContainText('2 variants unpriced')
  state.entries[4].forEach(entry => { entry.is_hidden = true })
  await page.reload()
  await expect(value).toContainText('€0.00')
  await expect(value).not.toContainText('unpriced')
})

test('hidden collection filter is read-only for guests and its shared QR preserves the selected view', async ({ page }) => {
  const initial = ownershipExample(4)
  initial.entries[4][0].is_hidden = true
  const state = await mockChecklists(page, { guest: true, initial })
  await page.goto('/collection/set_en')
  const cards = page.locator('article')
  const selector = page.getByRole('combobox', { name: 'Ownership status', exact: true })
  await expect(cards).toHaveCount(2)
  await expect(selector).toHaveValue('collection')
  await expect(selector.locator('option[value="collection"]')).toHaveText('Collection (2)')
  await expect(selector.locator('option[value="all"]')).toHaveText('All variants (3)')
  await expect(selector.locator('option[value="for_trade"]')).toHaveText('For Trade (0)')
  await selector.selectOption('hidden')
  await expect(cards).toHaveCount(1)
  await expect(cards.getByText('Hidden', { exact: true })).toBeVisible()
  await expect(cards).toContainText('Owned 2 copies')
  await expect(page.getByRole('spinbutton')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Hide .* card from collection|Restore .* card in collection/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Share link', exact: true }).click()
  const share = page.getByRole('dialog', { name: 'Share checklist', exact: true })
  const link = await share.getByRole('textbox', { name: 'Share link', exact: true }).inputValue()
  expect(new URL(link).searchParams.get('status')).toBe('hidden')
  expect(await scanShareQr(share.getByRole('img', { name: 'QR code for Official Set', exact: true }))).toBe(link)
  await page.goto(link)
  await expect(selector).toHaveValue('hidden')
  await expect(cards).toHaveCount(1)
  expect(state.writes).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('failed hidden collection updates keep the card visible and allow retry', async ({ page }) => {
  const state = await mockChecklists(page, { initial: ownershipExample(4) })
  await page.route('**/api/checklists/lists/4/entries/1', route => route.fulfill({ status: 500, json: { detail: 'Could not save visibility' } }))
  await page.goto('/collection/set_en')
  await page.getByRole('button', { name: 'View Card A Normal card details', exact: true }).click()
  const hide = page.getByRole('button', { name: 'Hide Normal card from collection', exact: true })
  await hide.click()
  await expect(page.getByText('Could not save visibility', { exact: true })).toBeVisible()
  await expect(hide).toBeEnabled()
  await expect(page.locator('article')).toHaveCount(3)
  expect(state.entries[4][0].is_hidden).toBeUndefined()
})

for (const guest of [false, true]) {
  test(`${guest ? 'guest' : 'admin'} Collection is the default filter and All variants includes tagged hidden cards`, async ({ page }) => {
    const initial = ownershipExample(4)
    initial.entries[4][0].is_hidden = true
    initial.entries[4][2].is_hidden = true
    const state = await mockChecklists(page, { guest, initial })
    await page.goto('/collection/set_en?lang=en')
    const selector = page.getByRole('combobox', { name: 'Ownership status', exact: true })
    const cards = page.locator('article')
    const progress = page.getByRole('progressbar', { name: 'Official Set collection progress', exact: true })
    await expect(selector).toHaveValue('collection')
    await expect(selector.locator('option').first()).toHaveText('Collection (1)')
    await expect(selector.locator('option')).toHaveText(['Collection (1)', 'All variants (3)', 'Missing (0)', 'Owned (1)', 'For Trade (0)', 'Hidden cards (2)'])
    await expect(cards).toHaveCount(1)
    await expect(cards.getByText('Hidden', { exact: true })).toHaveCount(0)
    await expect(progress).toHaveAttribute('aria-valuenow', '100')
    for (const [status, count] of [['all', 3], ['owned', 1], ['missing', 0], ['for_trade', 0], ['hidden', 2]]) {
      await selector.selectOption(status)
      await expect(cards).toHaveCount(count)
      await expect(cards.getByText('Hidden', { exact: true })).toHaveCount(['all', 'hidden'].includes(status) ? 2 : 0)
      await expect(progress).toHaveAttribute('aria-valuenow', '100')
    }
    await selector.selectOption('all')
    await page.getByRole('textbox', { name: 'Search checklist', exact: true }).fill('Holo')
    await expect(cards).toHaveCount(2)
    await expect(cards.getByText('Hidden', { exact: true })).toHaveCount(1)
    await page.getByRole('textbox', { name: 'Search checklist', exact: true }).fill('')
    await page.getByRole('button', { name: 'Share link', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Share checklist', exact: true })
    await expect(dialog).toContainText('All card variants, including hidden cards')
    const link = await dialog.getByRole('textbox', { name: 'Share link', exact: true }).inputValue()
    expect(new URL(link).searchParams.get('status')).toBe('all')
    expect(await scanShareQr(dialog.getByRole('img', { name: 'QR code for Official Set', exact: true }))).toBe(link)
    await page.goto(link)
    await expect(selector).toHaveValue('all')
    await expect(cards).toHaveCount(3)
    await selector.selectOption('collection')
    await expect.poll(() => new URL(page.url()).searchParams.has('status')).toBe(false)
    await page.reload()
    await expect(selector).toHaveValue('collection')
    await expect(cards).toHaveCount(1)
    await page.goBack()
    await expect(selector).toHaveValue('all')
    await expect(cards).toHaveCount(3)
    if (guest) expect(state.writes).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}

for (const [overview, detail, listId, name] of [
  ['/binders', '/binders/1', 1, 'First Binder'],
  ['/decks', '/decks/3', 3, 'Deck'],
  ['/collection', '/collection/set_en', 4, 'Official Set'],
]) {
  test(`collection progress counts the completion target on ${overview} and its detail page`, async ({ page }) => {
    const state = await mockChecklists(page, { initial: ownershipExample(listId) })
    const isCollection = overview === '/collection'
    const initialPercent = isCollection ? String(2 / 3 * 100) : '50'
    const initialLabel = isCollection ? '2 of 3 copies collected (66.7%)' : '3 of 6 copies collected (50%)'
    const completeLabel = isCollection ? '3 of 3 copies collected (100%)' : '5 of 6 copies collected (83.3%)'
    await page.goto(overview)
    const progress = page.getByRole('progressbar', { name: `${name} collection progress`, exact: true })
    await expect(progress).toHaveAttribute('aria-valuenow', initialPercent)
    await expect(progress).toHaveAttribute('aria-valuetext', initialLabel)
    if (overview === '/binders') await expect(page.getByRole('progressbar', { name: 'Second Binder collection progress', exact: true })).toHaveAttribute('aria-valuenow', '0')
    await page.getByRole('button').filter({ has: page.getByRole('heading', { name, exact: true }) }).click()
    await expect.poll(() => new URL(page.url()).pathname).toBe(detail)
    await expect(progress).toHaveAttribute('aria-valuenow', initialPercent)
    const filter = page.getByRole('combobox', { name: 'Ownership status', exact: true })
    await filter.selectOption('owned')
    await expect(progress).toHaveAttribute('aria-valuenow', initialPercent)
    await filter.selectOption('missing')
    await expect(progress).toHaveAttribute('aria-valuenow', initialPercent)
    const quantity = page.getByRole('spinbutton', { name: `Card A ${isCollection ? 'Holo' : 'Reverse Holo'} owned copies`, exact: true })
    await quantity.fill(isCollection ? '1' : '3')
    await quantity.press('Tab')
    await expect.poll(() => state.entries[listId][isCollection ? 2 : 1].owned_quantity).toBe(isCollection ? 1 : 3)
    await expect(progress).toHaveAttribute('aria-valuetext', completeLabel)
    await page.reload()
    await expect(progress).toHaveAttribute('aria-valuetext', completeLabel)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}

test('collection progress is zero for unstarted sets and read-only for guest Binders', async ({ page }) => {
  const state = await mockChecklists(page, { guest: true, initial: ownershipExample() })
  state.lists[0].is_public = true
  await page.route(url => url.pathname === '/api/checklists/collections', route => route.fulfill({ json: [
    { id: 'set_en', name: 'Official Set', lang: 'en', total: 12, checklist: null },
  ] }))
  await page.goto('/collection')
  const collection = page.getByRole('progressbar', { name: 'Official Set collection progress', exact: true })
  await expect(collection).toHaveAttribute('aria-valuenow', '0')
  await expect(collection).toHaveAttribute('aria-valuetext', '0 of 12 copies collected (0%)')
  await page.goto('/binders')
  const binder = page.getByRole('progressbar', { name: 'First Binder collection progress', exact: true })
  await expect(binder).toHaveAttribute('aria-valuenow', '50')
  await expect(page.getByRole('progressbar', { name: 'Second Binder collection progress', exact: true })).toHaveCount(0)
  expect(state.writes).toEqual([])
})

for (const guest of [false, true]) {
  test(`${guest ? 'guest' : 'admin'} Home shows exactly two owned-card counters and preserves value`, async ({ page }) => {
    const state = await mockChecklists(page, { guest, initial: { entries: {
      1: [{ id: 1, variant_key: 'normal', required_quantity: 3, owned_quantity: 2 }], 2: [],
      3: [{ id: 3, variant_key: 'normal', required_quantity: 2, owned_quantity: 2 }], 4: [],
    } } })
    state.lists[0].is_public = true
    await page.goto('/')
    await expect(page.getByTestId('portfolio-total')).toContainText(guest ? '8.00' : '16.00')
    await expect(page.getByTestId('home-total-cards')).toHaveText(guest ? '2' : '4')
    await expect(page.getByTestId('home-unique-cards')).toHaveText('1')
    await expect(page.locator('dl[aria-label="Owned card counts"] dt')).toHaveText(['Unique cards owned', 'Total cards owned'])
    await expect(page.locator('main')).not.toContainText('tracked lists')
    await expect(page.locator('main')).not.toContainText('visible lists')
  })
}

test('Home card counters deduplicate across lists and refresh using only guest-visible ownership', async ({ page }) => {
  await page.clock.install()
  const state = await mockChecklists(page, { initial: {
    variants: [
      { key: 'normal', name: 'Normal', is_custom: false, price: 4 },
      { key: 'reverse holo', name: 'Reverse Holo', is_custom: false, price: 9 },
      { key: 'holo', name: 'Holo', is_custom: false, price: 6 },
    ],
    entries: {
      1: [
        { id: 1, variant_key: 'normal', required_quantity: 3, owned_quantity: 2, card: { id: 'shared_en' } },
        { id: 2, variant_key: 'reverse holo', required_quantity: 2, owned_quantity: 1, card: { id: 'shared_en' } },
        { id: 3, variant_key: 'holo', required_quantity: 2, owned_quantity: 1, card: { id: 'second_en' } },
      ],
      2: [{ id: 4, variant_key: 'normal', required_quantity: 4, owned_quantity: 4, card: { id: 'private_en' } }],
      3: [{ id: 5, variant_key: 'normal', required_quantity: 2, owned_quantity: 2, card: { id: 'private_ja', lang: 'ja' } }],
      4: [{ id: 6, variant_key: 'normal', required_quantity: 1, owned_quantity: 1, card: { id: 'shared_en' } }],
    },
  } })
  state.lists[0].is_public = true
  await page.goto('/')
  const unique = page.getByTestId('home-unique-cards')
  const total = page.getByTestId('home-total-cards')
  await expect(unique).toHaveText('5')
  await expect(total).toHaveText('11')
  await page.getByRole('button', { name: 'Logout', exact: true }).click()
  await expect(page.getByText('Visible portfolio value', { exact: true })).toBeVisible()
  await expect(unique).toHaveText('3')
  await expect(total).toHaveText('5')
  state.lists[0].is_public = false
  await page.clock.fastForward(31000)
  await expect(unique).toHaveText('1')
  await expect(total).toHaveText('1')
  expect(state.writes).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

for (const [path, listId] of [['/binders/1', 1], ['/collection/set_en', 4]]) {
  test(`ownership URL filters respect each variant's completion target on ${path}`, async ({ page }) => {
    const state = await mockChecklists(page, { guest: true, initial: ownershipExample(listId) })
    const isCollection = listId === 4
    const ownedLabels = isCollection ? ['Owned', 'Owned'] : ['Owned', 'Partly owned']
    state.lists[0].is_public = true
    await page.goto(`${path}?status=owned`)
    const selector = page.getByRole('combobox', { name: 'Ownership status', exact: true })
    const cards = page.locator('article')
    await expect(selector).toHaveValue('owned')
    await expect(cards).toHaveCount(2)
    await expect(cards.locator('.checklist-ownership-label')).toHaveText(ownedLabels)
    await expect(page.getByText(`Showing 2 of 3 variants · 3 owned copies · ${isCollection ? 0 : 2} missing copies`, { exact: true })).toBeVisible()
    await selector.selectOption('missing')
    await expect(page).toHaveURL(/status=missing/)
    await expect(cards.locator('.checklist-ownership-label')).toHaveText(isCollection ? ['Missing'] : ['Partly owned', 'Missing'])
    await expect(page.getByText(isCollection ? 'Showing 1 of 3 variants · 0 owned copies · 1 missing copy' : 'Showing 2 of 3 variants · 1 owned copy · 3 missing copies', { exact: true })).toBeVisible()
    await page.reload()
    await expect(selector).toHaveValue('missing')
    await expect(cards).toHaveCount(isCollection ? 1 : 2)
    await page.goBack()
    await expect(selector).toHaveValue('owned')
    await expect(cards.locator('.checklist-ownership-label')).toHaveText(ownedLabels)
    await selector.selectOption('all')
    await expect(cards).toHaveCount(3)
    await expect(page.getByText(`Showing 3 of 3 variants · 3 owned copies · ${isCollection ? '1 missing copy' : '3 missing copies'}`, { exact: true })).toBeVisible()
    expect(state.writes).toEqual([])
  })
}

test('ownership glow remains green orange and red across every theme and updates with quantities', async ({ page }) => {
  const state = await mockChecklists(page, { initial: ownershipExample() })
  await page.goto('/binders/1')
  const expected = { owned: '34, 197, 94', partial: '249, 115, 22', missing: '239, 68, 68' }
  for (const theme of ['default', 'fire', 'water', 'grass', 'electric', 'psychic', 'dragon', 'dark', 'fairy']) {
    await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme)
    for (const [ownership, color] of Object.entries(expected)) {
      const card = page.locator(`article[data-ownership="${ownership}"]`)
      await expect(card).toHaveCount(1)
      const style = await card.evaluate(element => ({ border: getComputedStyle(element).borderColor, shadow: getComputedStyle(element).boxShadow }))
      expect(style.border).toContain(color)
      expect(style.shadow).toContain(color)
      expect(style.shadow).not.toBe('none')
    }
  }
  const quantity = page.getByRole('spinbutton', { name: 'Card A Reverse Holo owned copies', exact: true })
  await quantity.fill('3')
  await quantity.press('Tab')
  await expect.poll(() => state.entries[1][1].owned_quantity).toBe(3)
  await expect(page.locator('article[data-ownership="owned"]')).toHaveCount(2)
  await quantity.fill('0')
  await quantity.press('Tab')
  await expect(page.locator('article[data-ownership="missing"]')).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('share link copies the selected filter and search then opens read-only for a guest', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: async value => { window.copiedChecklistLink = value } } }))
  const state = await mockChecklists(page, { guest: true, initial: ownershipExample() })
  state.lists[0].is_public = true
  await page.goto('/binders/1?status=owned&unrelated=ignored')
  await page.getByRole('textbox', { name: 'Search checklist', exact: true }).fill('Reverse Holo')
  await page.getByRole('button', { name: 'Share link', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Share checklist', exact: true })
  const link = dialog.getByRole('textbox', { name: 'Share link', exact: true })
  const value = await link.inputValue()
  const url = new URL(value)
  expect(url.pathname).toBe('/binders/1')
  expect(url.searchParams.get('status')).toBe('owned')
  expect(url.searchParams.get('card_q')).toBe('Reverse Holo')
  expect(url.searchParams.has('unrelated')).toBe(false)
  await expect(dialog).toContainText('Guests can view this checklist')
  await dialog.getByRole('button', { name: 'Copy link', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Link copied', exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.copiedChecklistLink)).toBe(value)
  await page.goto(value)
  await expect(page.locator('article')).toHaveCount(1)
  await expect(page.locator('article')).toHaveAttribute('data-ownership', 'partial')
  await expect(page.getByRole('textbox', { name: 'Search checklist', exact: true })).toHaveValue('Reverse Holo')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  expect(state.writes).toEqual([])
})

test('share link preserves binder privacy and leaves a selectable link if clipboard access is unavailable', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: async () => { throw new Error('Clipboard unavailable') } } }))
  const state = await mockChecklists(page, { initial: ownershipExample() })
  await page.goto('/binders/1?status=missing')
  await page.getByRole('button', { name: 'Share link', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Share checklist', exact: true })
  await expect(dialog).toContainText('This binder is hidden from guests')
  await dialog.getByRole('button', { name: 'Copy link', exact: true }).click()
  const link = dialog.getByRole('textbox', { name: 'Share link', exact: true })
  await expect(link).toBeFocused()
  const selection = await link.evaluate(input => ({ start: input.selectionStart, end: input.selectionEnd, length: input.value.length }))
  expect(selection).toEqual({ start: 0, end: selection.length, length: selection.length })
  await expect(dialog).toContainText('Copy the selected link')
  expect(state.lists[0].is_public).toBe(false)
  expect(state.writes).toEqual([])
})

async function scanShareQr(image) {
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true)
  const pixels = await image.evaluate(node => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const context = canvas.getContext('2d')
    context.imageSmoothingEnabled = false
    context.drawImage(node, 0, 0, 256, 256)
    return Array.from(context.getImageData(0, 0, 256, 256).data)
  })
  const decoded = jsQR(new Uint8ClampedArray(pixels), 256, 256, { inversionAttempts: 'dontInvert' })
  expect(decoded).not.toBeNull()
  return decoded.data
}

for (const [path, listId, name] of [['/binders/1', 1, 'First Binder'], ['/collection/set_en', 4, 'Official Set']]) {
  test(`share QR code scans and downloads the exact filtered link for ${path}`, async ({ page }, testInfo) => {
    const state = await mockChecklists(page, { guest: true, initial: ownershipExample(listId) })
    state.lists[0].is_public = true
    await page.goto(`${path}?status=missing&lang=en&card_sort=number_desc&token=not-for-sharing&unrelated=discard`)
    await page.getByRole('textbox', { name: 'Search checklist', exact: true }).fill('Reverse Holo')
    await page.getByRole('button', { name: 'Share link', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Share checklist', exact: true })
    const link = await dialog.getByRole('textbox', { name: 'Share link', exact: true }).inputValue()
    const image = dialog.getByRole('img', { name: `QR code for ${name}`, exact: true })
    expect(await scanShareQr(image)).toBe(link)
    const url = new URL(link)
    expect(url.pathname).toBe(path)
    expect(Object.fromEntries(url.searchParams)).toEqual({ status: 'missing', card_q: 'Reverse Holo', lang: 'en', card_sort: 'number_desc' })
    const dimensions = await image.evaluate(node => ({ width: node.naturalWidth, height: node.naturalHeight }))
    expect(dimensions.width).toBeGreaterThanOrEqual(1000)
    expect(dimensions.height).toBe(dimensions.width)
    const pending = page.waitForEvent('download')
    await dialog.getByRole('link', { name: 'Download QR code (PNG)', exact: true }).click()
    const download = await pending
    expect(download.suggestedFilename()).toBe('checklist-qr.png')
    const bytes = await proxyDownloadBytes(download)
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    expect(bytes).toEqual(Buffer.from((await image.getAttribute('src')).split(',')[1], 'base64'))
    if (listId === 1) await dialog.screenshot({ path: testInfo.outputPath('share-qr.png') })
    expect(state.writes).toEqual([])
  })
}

test('share QR code keeps private binders hidden and copy works for links too long for a QR', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: async value => { window.copiedChecklistLink = value } } }))
  const state = await mockChecklists(page, { initial: ownershipExample() })
  await page.goto('/binders/1?status=owned')
  await page.getByRole('button', { name: 'Share link', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: 'Share checklist', exact: true })
  let link = await dialog.getByRole('textbox', { name: 'Share link', exact: true }).inputValue()
  expect(await scanShareQr(dialog.getByRole('img', { name: 'QR code for First Binder', exact: true }))).toBe(link)
  await expect(dialog).toContainText('This binder is hidden from guests')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('textbox', { name: 'Search checklist', exact: true }).fill('A'.repeat(5000))
  await page.getByRole('button', { name: 'Share link', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Share checklist', exact: true })
  await expect(dialog.getByRole('alert')).toContainText('Could not generate a QR code')
  await expect(dialog.getByRole('link', { name: 'Download QR code (PNG)', exact: true })).toHaveCount(0)
  link = await dialog.getByRole('textbox', { name: 'Share link', exact: true }).inputValue()
  await dialog.getByRole('button', { name: 'Copy link', exact: true }).click()
  expect(await page.evaluate(() => window.copiedChecklistLink)).toBe(link)
  expect(state.lists[0].is_public).toBe(false)
  expect(state.writes).toEqual([])
})

test('quantity side buttons save once and stop at Deck owned and required limits', async ({ page }, testInfo) => {
  const state = await mockChecklists(page, { initial: { entries: {
    1: [], 2: [], 3: [{ id: 1, variant_key: 'normal', required_quantity: 2, owned_quantity: 1 }], 4: [],
  } } })
  await page.goto('/decks/3')
  const owned = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  const increase = page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true })
  const decrease = page.getByRole('button', { name: 'Decrease Card A Normal owned copies', exact: true })
  const own = page.getByRole('button', { name: 'Own Card A Normal', exact: true })
  await expect(own).toHaveAttribute('aria-pressed', 'mixed')
  await page.screenshot({ path: testInfo.outputPath('quantity-controls.png'), fullPage: true })
  await increase.click()
  await expect(owned).toHaveValue('2')
  await expect(increase).toBeDisabled()
  await expect(own).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'Decrease Card A Normal required copies', exact: true })).toBeDisabled()
  await decrease.click()
  await expect(owned).toHaveValue('1')
  await expect(own).toHaveAttribute('aria-pressed', 'mixed')
  await decrease.click()
  await expect(owned).toHaveValue('0')
  await expect(decrease).toBeDisabled()
  await expect(own).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => state.entries[3][0].owned_quantity).toBe(0)
  expect(state.writes.filter(write => write.path.endsWith('/entries/1')).map(write => write.json)).toEqual([{ owned_quantity: 0 }])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('typed quantities can be cancelled and stepping a draft sends only the final value', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 5, owned_quantity: 1 }], 2: [], 3: [], 4: [],
  } } })
  await page.goto('/binders/1')
  const owned = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  await owned.fill('3')
  await owned.press('Escape')
  await owned.press('Tab')
  await expect(owned).toHaveValue('1')
  expect(state.writes).toEqual([])
  await owned.fill('3')
  await page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true }).click()
  await expect(owned).toHaveValue('4')
  expect(state.writes.filter(write => write.path.endsWith('/entries/1')).map(write => write.json)).toEqual([{ owned_quantity: 4 }])
  await owned.fill('6')
  await owned.press('Enter')
  await expect(owned).toHaveValue('4')
  expect(state.entries[1][0].owned_quantity).toBe(4)
})

test('variant picker uses quantity controls and a keyboard accessible ownership button', async ({ page }) => {
  const state = await mockChecklists(page)
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  await page.getByRole('button', { name: 'View Card A variants', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Card A', exact: true })
  const include = picker.getByRole('button', { name: 'Include Normal', exact: true })
  await include.focus()
  await include.press('Space')
  const row = picker.getByRole('group', { name: 'Normal variant', exact: true })
  await row.getByRole('button', { name: 'Increase Copies', exact: true }).click()
  await expect(row.getByRole('spinbutton', { name: 'Copies', exact: true })).toHaveValue('2')
  await row.getByRole('button', { name: 'Increase Owned copies', exact: true }).click()
  const own = row.getByRole('button', { name: 'Already own Normal', exact: true })
  await expect(own).toHaveAttribute('aria-pressed', 'mixed')
  await own.focus()
  await own.press('Space')
  await expect(own).toHaveAttribute('aria-pressed', 'true')
  await expect(row.getByRole('spinbutton', { name: 'Owned copies', exact: true })).toHaveValue('2')
  await row.getByRole('button', { name: 'Decrease Copies', exact: true }).click()
  await expect(row.getByRole('spinbutton', { name: 'Owned copies', exact: true })).toHaveValue('2')
  await picker.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
  await expect.poll(() => state.entries[1]).toHaveLength(1)
  expect(state.entries[1][0]).toMatchObject({ required_quantity: 1, owned_quantity: 2 })
})

test('select visible button shows partial selection and supports the keyboard', async ({ page }) => {
  await mockChecklists(page)
  await page.route(url => url.pathname === '/api/checklists/catalogue', route => route.fulfill({ json: {
    cards: [card, { ...card, id: 'second_en', name: 'Card B' }].map(item => ({ ...item, inclusion: 'none', variants: [{ key: 'normal', name: 'Normal' }] })),
    total: 2, page: 1, page_size: 24,
  } }))
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  const selectAll = page.getByRole('button', { name: 'Select visible', exact: true })
  await page.getByRole('button', { name: 'Select Card A for bulk add', exact: true }).click()
  await expect(selectAll).toHaveAttribute('aria-pressed', 'mixed')
  await selectAll.focus()
  await selectAll.press('Space')
  await expect(selectAll).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'Add Missing Variants (2)', exact: true })).toBeEnabled()
  await selectAll.press('Space')
  await expect(selectAll).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('button', { name: 'Add Missing Variants (0)', exact: true })).toBeDisabled()
})

test('new custom variant changes inclusion to minus and leaves existing ownership intact', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }, { id: 2, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 0 }],
    2: [], 3: [], 4: [],
  } } })
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Card A: all variants included', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'View Card A variants', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Card A', exact: true })
  await dialog.getByRole('button', { name: 'Custom variant', exact: true }).click()
  await dialog.getByLabel('Variant name').fill('Ink Error')
  await dialog.getByRole('button', { name: 'Create Custom Variant', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Include Ink Error', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Card A: additional variants available', exact: true })).toBeEnabled()
  expect(state.entries[1]).toHaveLength(2)
  expect(state.entries[1][0].owned_quantity).toBe(1)
})

test('guests can browse an official set without ownership controls or writes', async ({ page }) => {
  const state = await mockChecklists(page, { guest: true, initial: { entries: { 1: [], 2: [], 3: [], 4: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }] } } })
  await page.goto('/collection/set_en')
  await expect(page.getByRole('heading', { name: 'Official Set', exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('spinbutton')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Add Cards|Additional Variants/ })).toHaveCount(0)
  expect(state.writes).toEqual([])
})

test('official Collections expose only the owned quantity editor', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: { 4: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 }] } } })
  await page.goto('/collection/set_en')
  const owned = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  await expect(owned).toBeVisible()
  await expect(page.getByRole('spinbutton')).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Own Card A Normal', exact: true })).toHaveCount(0)
  await owned.fill('1')
  await owned.press('Enter')
  await expect.poll(() => state.entries[4][0].owned_quantity).toBe(1)
  expect(state.entries[4][0].required_quantity).toBe(1)
  await expect(owned).toHaveValue('1')
  await owned.fill('')
  await owned.press('Tab')
  await expect(owned).toHaveValue('1')
  expect(state.writes.filter(write => write.path.endsWith('/entries/1')).map(write => write.json)).toEqual([{ owned_quantity: 1 }])

  await page.getByRole('button', { name: 'Additional Variants', exact: true }).click()
  await page.getByRole('button', { name: 'View Card A variants', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Card A', exact: true })
  await picker.getByRole('button', { name: 'Include Reverse Holo', exact: true }).click()
  await expect(picker.getByRole('spinbutton')).toHaveCount(1)
  await picker.getByRole('spinbutton', { name: 'Owned copies', exact: true }).fill('3')
  await picker.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
  await expect.poll(() => state.entries[4][1]?.owned_quantity).toBe(3)
  expect(state.entries[4][1].required_quantity).toBe(3)
  const reverse = page.locator('article').filter({ has: page.getByRole('spinbutton', { name: 'Card A Reverse Holo owned copies', exact: true }) })
  await expect(reverse.getByText(/Trade: [0-9]+/)).toBeVisible()
  await expect(page.getByRole('progressbar', { name: 'Official Set collection progress', exact: true })).toHaveAttribute('aria-valuenow', '100')
})

test('official Collection owned controls allow duplicates without inflating progress or changing other variants', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: { 4: [
    { id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 },
    { id: 2, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 0 },
  ] } } })
  await page.goto('/collection/set_en')
  const owned = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  const normal = page.locator('article').filter({ has: owned })
  const reverse = page.locator('article').filter({ has: page.getByRole('spinbutton', { name: 'Card A Reverse Holo owned copies', exact: true }) })
  const progress = page.getByRole('progressbar', { name: 'Official Set collection progress', exact: true })
  const increase = page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true })
  for (const count of [1, 2]) {
    await increase.click()
    await expect(owned).toHaveValue(String(count))
    await expect(owned).toBeEnabled()
  }
  await expect(normal.getByText(/Trade: [0-9]+/)).toBeVisible()
  await expect(reverse.getByText(/Trade: [0-9]+/)).toHaveCount(0)
  await expect(progress).toHaveAttribute('aria-valuetext', '1 of 2 copies collected (50%)')
  await expect(page.getByText('1/2 variants collected · 2 owned copies ·', { exact: true })).toBeVisible()
  expect(state.entries[4][1].owned_quantity).toBe(0)
  await page.reload()
  await expect(owned).toHaveValue('2')
  await owned.fill('99')
  await owned.press('Enter')
  await expect.poll(() => state.entries[4][0].owned_quantity).toBe(99)
  await expect(owned).toBeEnabled()
  await expect(increase).toBeDisabled()
  await expect(progress).toHaveAttribute('aria-valuenow', '50')
  await owned.fill('100')
  await owned.press('Enter')
  await expect(owned).toHaveValue('99')
  expect(state.entries[4][0].owned_quantity).toBe(99)
  await owned.fill('1')
  await owned.press('Enter')
  await expect(normal.getByText(/Trade: [0-9]+/)).toHaveCount(0)
  await expect(normal.locator('.checklist-ownership-label')).toHaveText('Owned')
  await expect(progress).toHaveAttribute('aria-valuenow', '50')
  await page.goto('/collection?progress=complete')
  await expect(page.getByText('No matching official sets.', { exact: true })).toBeVisible()
  await page.goto('/collection/set_en')
  await page.getByRole('spinbutton', { name: 'Card A Reverse Holo owned copies', exact: true }).fill('3')
  await page.getByRole('spinbutton', { name: 'Card A Reverse Holo owned copies', exact: true }).press('Enter')
  await expect(progress).toHaveAttribute('aria-valuenow', '100')
  await page.goto('/collection?progress=complete')
  await expect(progress).toHaveAttribute('aria-valuenow', '100')
  await expect(page.getByRole('heading', { name: 'Official Set', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('quantity clicks update immediately and save one combined value after the idle delay', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: { 4: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }] } } })
  await page.goto('/collection/set_en')
  const input = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  const increase = page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true })
  for (let count = 2; count <= 5; count++) {
    await increase.click()
    await expect(input).toHaveValue(String(count))
    await expect(increase).toBeEnabled()
  }
  await expect(page.locator('article').getByText('Trade: 4', { exact: true })).toBeVisible()
  expect(state.writes.filter(write => /entries\//.test(write.path))).toHaveLength(0)
  await expect.poll(() => state.entries[4][0].owned_quantity).toBe(5)
  expect(state.writes.filter(write => /entries\//.test(write.path)).map(write => write.json)).toEqual([{ owned_quantity: 5 }])
})

test('quantity changes flush when leaving a collection and remain editable after a failed save', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: { 4: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }] } } })
  let fail = true
  await page.route('**/api/checklists/lists/4/entries/1', route => {
    if (!fail) return route.fallback()
    fail = false
    return route.fulfill({ status: 503, json: { detail: 'Temporary save failure' } })
  })
  await page.goto('/collection/set_en')
  const input = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  const increase = page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true })
  await increase.click()
  await expect(page.getByText('Quantity changes not saved.', { exact: true })).toBeVisible()
  await expect(input).toHaveValue('2')
  await expect(increase).toBeEnabled()
  await page.getByRole('button', { name: 'Retry save', exact: true }).click()
  await expect.poll(() => state.entries[4][0].owned_quantity).toBe(2)
  await increase.click()
  await expect(input).toHaveValue('3')
  await page.locator('header[aria-label="Checklist summary"]').getByRole('button', { name: 'Collections', exact: true }).click()
  await expect.poll(() => state.entries[4][0].owned_quantity).toBe(3)
  await page.goto('/collection/set_en')
  await expect(input).toHaveValue('3')
})

test('Decks allow multiple copies without requiring Collection inventory', async ({ page }) => {
  await mockChecklists(page, { initial: { entries: { 1: [], 2: [], 3: [{ id: 1, variant_key: 'normal', required_quantity: 4, owned_quantity: 2 }], 4: [] } } })
  await page.goto('/decks/3')
  await expect(page.getByRole('heading', { name: 'Deck', exact: true })).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: 'Card A Normal required copies', exact: true })).toHaveValue('4')
  await expect(page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })).toHaveValue('2')
  await expect(page.getByRole('button', { name: 'Own Card A Normal', exact: true })).toHaveAttribute('aria-pressed', 'mixed')
})

for (const guest of [false, true]) {
  for (const currency of ['EUR', 'USD', 'JPY']) {
    test(`${guest ? 'guest' : 'admin'} card prices use shared ${currency} and reveal SLSP buy/sell values`, async ({ page }, testInfo) => {
      const quote = {
        amount: currency === 'EUR' ? 91.67 : currency === 'JPY' ? 16083.33 : 100, currency, source_currency: 'USD', source_amount: 100,
        source: 'TCGplayer market price', bank_buy: currency === 'EUR' ? 83.33 : currency === 'JPY' ? 14166.67 : 100, bank_sell: currency === 'JPY' ? 18000 : 100,
        provider: 'SLSP', provider_date: '2026-11-19', rate_label: 'Devízy', stale: false,
      }
      if (currency !== 'EUR') quote.eur_quote = { ...quote, amount: 91.67, currency: 'EUR', bank_buy: 83.33, bank_sell: 100 }
      const state = await mockChecklists(page, { guest, initial: {
        settings: { currency },
        variants: [{ key: 'normal', name: 'Normal', is_custom: false, price: quote.amount, price_quote: quote, currency }],
        entries: { 1: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1, price_quote: quote, currency }], 2: [], 3: [], 4: [] },
      } })
      state.lists[0].is_public = true
      await page.route(url => url.pathname === '/api/settings/exchange-rate', route => route.fulfill({ json: {
        rate: new URL(route.request().url()).searchParams.get('from') === 'EUR' ? 1.1 : .9,
        provider_date: '2026-11-19', provider: 'SLSP', stale: false,
      } }))
      await page.goto('/binders/1')
      const text = currency === 'EUR' ? '€91.67' : currency === 'JPY' ? '¥16,083' : '$100.00'
      const price = page.locator('article').getByText(text, { exact: true })
      await expect(price).toBeVisible()
      if (currency !== 'EUR') await expect(page.locator('article').getByText('€91.67', { exact: true })).toBeVisible()
      await expect(page.locator('article')).not.toContainText('$110.00')
      await price.hover()
      const tooltip = page.getByRole('tooltip')
      await expect(tooltip).toBeVisible()
      await expect(tooltip).toContainText('Bank buys USD')
      await expect(tooltip).toContainText('Bank sells USD')
      await expect(tooltip).toContainText(currency === 'EUR' ? '€83.33' : currency === 'JPY' ? '¥14,167' : '$100.00')
      await expect(tooltip).toContainText(currency === 'EUR' ? '€100.00' : currency === 'JPY' ? '¥18,000' : '$100.00')
      await expect(tooltip).toContainText('Median')
      await expect(tooltip).toContainText('2026-11-19')
      const bounds = await tooltip.boundingBox()
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize().width)
      await price.focus()
      await page.keyboard.press('Escape')
      await expect(tooltip).toHaveCount(0)
      if (testInfo.project.use.hasTouch) {
        await price.tap()
        await expect(tooltip).toBeVisible()
        await tooltip.tap()
        await expect(tooltip).toBeVisible()
      }
      if (currency !== 'EUR') {
        const euroPrice = page.locator('article').getByText('€91.67', { exact: true })
        await euroPrice.focus()
        await expect(page.getByRole('tooltip')).toContainText('€83.33')
        await expect(page.getByRole('tooltip')).toContainText('€100.00')
      }
      expect(state.writes).toEqual([])
    })
  }
}

for (const guest of [false, true]) {
  for (const enabled of [true, false]) {
    test(`${guest ? 'guest' : 'admin'} English price fallback ${enabled ? 'shows an indicator' : 'shows unknown when disabled'}`, async ({ page }) => {
      const eur = { amount: 91.67, currency: 'EUR', bank_buy: 83.33, bank_sell: 100, provider: 'SLSP', rate_label: 'Devízy' }
      const quote = { ...eur, currency: 'JPY', amount: 16083.33, bank_buy: 14166.67, bank_sell: 18000,
        eur_quote: eur, fallback_language: 'en', fallback_card_name: 'English Card A', fallback_card_id: 'english_en' }
      const state = await mockChecklists(page, { guest, initial: {
        settings: { currency: 'JPY', cross_language_price_fallback: enabled ? 'true' : 'false' },
        variants: [{ key: 'normal', name: 'Normal', is_custom: false, price: quote.amount, price_quote: quote, currency: 'JPY' }],
        entries: { 1: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1, price_quote: quote, currency: 'JPY' }], 2: [], 3: [], 4: [] },
      } })
      state.lists[0].is_public = true
      await page.goto('/binders/1')
      const tile = page.locator('article')
      await expect(tile).toBeVisible()
      if (enabled) {
        await expect(tile.getByText('EN fallback', { exact: true })).toBeVisible()
        await expect(tile.getByText('€91.67', { exact: true })).toBeVisible()
        await tile.getByText('¥16,083', { exact: true }).focus()
        await expect(page.getByRole('tooltip')).toContainText('English price fallback')
        await expect(page.getByRole('tooltip')).toContainText('english_en')
      } else {
        await expect(tile.getByText('EN fallback', { exact: true })).toHaveCount(0)
        await expect(tile).not.toContainText('16,083')
        await expect(tile).not.toContainText('91.67')
        await expect(tile).toContainText('—')
      }
      expect(state.writes).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    })
  }
}

test('guest portfolio totals expose both bank values in the selected currency', async ({ page }, testInfo) => {
  await mockChecklists(page, { guest: true })
  await page.route('**/api/checklists/summary?*', route => route.fulfill({ json: {
    currency: 'EUR', total_value: 275, collections_value: 91.67, binders_value: 183.33, decks_value: 0,
    total_cards: 3, total_lists: 2, total_value_quote: { amount: 275, bank_buy: 250, bank_sell: 300, currency: 'EUR', provider: 'SLSP', provider_date: '2026-11-19', rate_label: 'Devízy' },
  } }))
  await page.goto('/')
  const amount = page.getByTestId('portfolio-total').getByText('€275.00', { exact: true })
  await expect(amount).toBeVisible()
  await amount.hover()
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip).toContainText('€250.00')
  await expect(tooltip).toContainText('€300.00')
  await expect(tooltip).toContainText('Median')
  await page.screenshot({ path: testInfo.outputPath('slsp-price-tooltip.png') })
})

test('Home centers the complete portfolio with Collections, Binders, and Decks subtotals', async ({ page }) => {
  await mockChecklists(page, { initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }], 2: [],
    3: [{ id: 3, variant_key: 'normal', required_quantity: 4, owned_quantity: 4 }],
    4: [{ id: 4, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }],
  } } })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Hello, Trainer!', exact: true })).toBeVisible()
  await expect(page.getByTestId('portfolio-total')).toContainText('24.00')
  const breakdown = page.getByRole('definition').locator('..')
  await expect(breakdown.filter({ hasText: 'Collections' })).toContainText('4.00')
  await expect(breakdown.filter({ hasText: 'Binders' })).toContainText('4.00')
  await expect(breakdown.filter({ hasText: 'Decks' })).toContainText('16.00')
  await expect(page.getByTestId('home-total-cards')).toHaveText('6')
  await expect(page.getByTestId('home-unique-cards')).toHaveText('1')
})

test('guest Home counts only public values and removes private totals after logout', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 10, owned_quantity: 10 }],
    2: [{ id: 2, variant_key: 'normal', required_quantity: 2, owned_quantity: 2 }],
    3: [{ id: 3, variant_key: 'normal', required_quantity: 4, owned_quantity: 4 }],
    4: [{ id: 4, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }],
  } } })
  state.lists[1].is_public = true
  await page.goto('/')
  await expect(page.getByTestId('portfolio-total')).toContainText('68.00')
  await page.getByRole('button', { name: 'Logout', exact: true }).click()
  await expect(page.getByText('Visible portfolio value', { exact: true })).toBeVisible()
  await expect(page.getByTestId('portfolio-total')).toContainText('12.00')
  const navigation = page.getByRole('navigation', { name: 'Home navigation' })
  await expect(navigation.getByRole('button')).toHaveCount(6)
  for (const name of ['Collections', 'Binders', 'Graded Collection', 'Saved views', 'Shopping cart', 'Card Search']) {
    await expect(navigation.getByRole('button', { name, exact: true })).toBeVisible()
  }
  await expect(navigation.getByRole('button', { name: 'Decks', exact: true })).toHaveCount(0)
  await expect(page.getByRole('definition').locator('..').filter({ hasText: 'Decks' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Sync', exact: true })).toHaveCount(0)
  expect(state.writes).toEqual([])
})

test('guest Home refreshes when a public Binder is hidden', async ({ page }) => {
  await page.clock.install()
  const state = await mockChecklists(page, { guest: true, initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 2, owned_quantity: 2 }],
    2: [], 3: [], 4: [{ id: 4, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }],
  } } })
  state.lists[0].is_public = true
  await page.goto('/')
  await expect(page.getByTestId('portfolio-total')).toContainText('12.00')
  state.lists[0].is_public = false
  await page.clock.fastForward(31000)
  await expect(page.getByTestId('portfolio-total')).toContainText('4.00')
  expect(state.writes).toEqual([])
})

test('Home restores the saved trainer name and starts the existing scraper sync', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { settings: { trainer_name: 'Misty' } } })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Hello, Misty!', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Sync', exact: true }).click()
  await expect.poll(() => state.writes.filter(item => item.path === '/api/sync/').length).toBe(1)
})

test('Home sync waits for reverse holo replacement after the catalogue finishes', async ({ page }) => {
  await page.clock.install()
  const state = await mockChecklists(page)
  let refreshing = false
  await page.route('**/api/sync/status', route => route.fulfill({ json: {
    is_running: refreshing, is_variant_artwork_running: refreshing, is_price_sync_running: false,
    jobs: { active: refreshing ? { kind: 'variant_artwork', message: 'Refreshing reverse holo images', current: 1, total: 3 } : null, queue: [] },
  } }))
  await page.route('**/api/sync/', async route => {
    state.writes.push({ path: '/api/sync/' })
    refreshing = true
    await route.fulfill({ json: { status: 'queued' } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Sync', exact: true }).click()
  const busy = page.getByRole('button', { name: /Syncing/i })
  await expect(busy).toBeDisabled()
  await page.clock.fastForward(31000)
  await expect(busy).toBeDisabled()
  expect(state.writes.map(write => write.path)).toEqual(['/api/sync/'])
  refreshing = false
  await page.clock.fastForward(31000)
  await expect(page.getByRole('button', { name: 'Sync', exact: true })).toBeEnabled()
})

test('Home retains colored icons and theme backgrounds for every saved theme', async ({ page }, testInfo) => {
  await mockChecklists(page, { initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }], 2: [],
    3: [{ id: 3, variant_key: 'normal', required_quantity: 4, owned_quantity: 4 }],
    4: [{ id: 4, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }],
  } } })
  await page.goto('/')
  const themes = ['default', 'fire', 'water', 'grass', 'electric', 'psychic', 'dragon', 'dark', 'fairy']
  const backgrounds = new Set()
  for (const theme of themes) {
    await page.evaluate(value => localStorage.setItem('theme', value), theme)
    await page.reload()
    await expect(page.getByTestId('portfolio-total')).toContainText('24.00')
    const selectedTheme = await page.locator('html').getAttribute('data-theme')
    expect(selectedTheme).toBe(theme === 'default' ? null : theme)
    backgrounds.add(await page.locator('.home-hero').evaluate(element => getComputedStyle(element).backgroundColor))
    await expect(page.getByTestId('portfolio-total')).toHaveCSS('text-align', 'center')
    const iconColors = await page.locator('.home-navigation-icon').evaluateAll(elements => elements.map(element => getComputedStyle(element).color))
    expect(new Set(iconColors).size).toBeGreaterThanOrEqual(6)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    if (['default', 'water', 'electric'].includes(theme)) await page.screenshot({ path: testInfo.outputPath(`home-${theme}.png`), fullPage: true })
  }
  expect(backgrounds.size).toBe(themes.length)
})

for (const guest of [false, true]) {
  test(`Home includes the Pokedex value in the portfolio total and respects publication (${guest ? 'guest' : 'admin'})`, async ({ page }, testInfo) => {
    await mockChecklists(page, { guest })
    let published = true
    await page.route('**/api/pokedex/visibility', route => route.fulfill({ json: { is_public: published } }))
    await page.route(url => url.pathname === '/api/checklists/summary', route => route.fulfill({ json: {
      currency: 'EUR', total_value: !guest || published ? 117.25 : 100, total_value_quote: { amount: !guest || published ? 117.25 : 100, currency: 'EUR' }, collections_value: 100, binders_value: 0, decks_value: 0, graded_value: 0,
      pokedex_value: !guest || published ? 17.25 : 0, pokedex_value_quote: { amount: !guest || published ? 17.25 : 0, currency: 'EUR' }, total_cards: 1, unique_cards: 1,
    } }))
    await page.goto('/')
    const tile = page.getByLabel('Portfolio breakdown', { exact: true }).locator('.home-value-card').filter({ hasText: 'Pokedex' })
    await expect(tile).toContainText('€17.25')
    await expect(page.getByTestId('portfolio-total')).toContainText('117.25')
    await page.screenshot({ path: testInfo.outputPath('home-pokedex-value.png') })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (guest) {
      published = false
      await page.reload()
      await expect(tile).toHaveCount(0)
      await expect(page.getByTestId('portfolio-total')).toContainText('100.00')
    }
  })
}

test('Pokedex name and number searches debounce typing without changing the controls', async ({ page }) => {
  await mockChecklists(page)
  const searches = []
  await page.route(url => url.pathname === '/api/pokedex', route => {
    searches.push(new URL(route.request().url()).searchParams.get('search'))
    return route.fulfill({ json: { summary: { total: 1025, owned: 0, missing: 1025, visible: 1 }, entries: [{
      entry_id: '94', dex_id: 94, name_en: 'Gengar', display_number: '#094', generation: 1,
      owned: false, owned_cards: 0, available_printings: 3, artwork_url: '/pokeball.svg', sprite_url: '/pokeball.svg',
    }] } })
  })
  await page.goto('/pokedex?lang=en')
  await expect(page.getByRole('button', { name: '#094 Gengar, Missing', exact: true })).toBeVisible()
  await page.clock.install()
  const input = page.getByRole('textbox', { name: 'Name or Pokédex number', exact: true })
  await input.fill('G')
  await input.fill('Gen')
  await input.fill('Gengar')
  expect(searches.filter(Boolean)).toEqual([])
  await page.clock.fastForward(250)
  await expect.poll(() => searches.filter(Boolean)).toEqual(['Gengar'])
  await input.fill('#094')
  await page.clock.fastForward(250)
  await expect.poll(() => searches.filter(Boolean)).toEqual(['Gengar', '#094'])
})

test('large Home totals and long trainer names wrap on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await mockChecklists(page, { initial: { settings: { trainer_name: 'AReallyLongTrainerName'.repeat(5) } } })
  await page.route('**/api/checklists/summary?*', route => route.fulfill({ json: {
    total_value: 1234567890.12, collections_value: 1234567800, binders_value: 40.12, decks_value: 50, total_cards: 10000, total_lists: 120,
  } }))
  await page.goto('/')
  await expect(page.getByTestId('portfolio-total')).toContainText('1,234,567,890.12')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('long custom names stay within the checklist viewport', async ({ page }) => {
  const name = 'CustomVariant'.repeat(7)
  await mockChecklists(page, { initial: {
    variants: [{ key: name.toLowerCase(), name, is_custom: true, price: null }],
    entries: { 1: [{ id: 1, variant_key: name.toLowerCase(), required_quantity: 1, owned_quantity: 0 }], 2: [], 3: [], 4: [] },
  } })
  await page.goto('/binders/1')
  await expect(page.getByText(name, { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

for (const [path, listId] of [['/binders/1', 1], ['/decks/3', 3], ['/collection/set_en', 4]]) {
  test(`uniform card tiles keep prices green and long tags truncated in ${path}`, async ({ page }, testInfo) => {
    await page.addInitScript(() => localStorage.setItem('theme', 'dragon'))
    const longName = 'Holo - Cosmos - First Edition - Championship Set Logo - Custom corrected printing'
    const variants = [
      { key: 'normal', name: 'Normal', is_custom: false, price: 4 },
      { key: 'holo', name: longName, is_custom: true, price: 120 },
      { key: 'reverse', name: 'Reverse Holo', is_custom: false, price: null },
    ]
    const state = await mockChecklists(page, { initial: { variants } })
    state.entries[listId] = variants.map((variant, index) => ({ id: index + 1, variant_key: variant.key, required_quantity: 2, owned_quantity: index }))
    await page.goto(path)
    const tiles = page.locator('article')
    await expect(tiles).toHaveCount(3)
    const longTag = tiles.locator(`span[title^="${longName}"]`)
    await expect(longTag).toHaveText(longName)
    await longTag.hover()
    expect(await longTag.evaluate(element => ({
      ellipsis: getComputedStyle(element).textOverflow,
      nowrap: getComputedStyle(element).whiteSpace,
      clipped: element.scrollWidth > element.clientWidth,
    }))).toEqual({ ellipsis: 'ellipsis', nowrap: 'nowrap', clipped: true })
    const sizes = await tiles.evaluateAll(items => items.map(item => {
      const box = item.getBoundingClientRect()
      const image = item.querySelector('img').getBoundingClientRect()
      return { width: box.width, height: box.height, imageHeight: image.height }
    }))
    expect(Math.max(...sizes.map(size => size.height)) - Math.min(...sizes.map(size => size.height))).toBeLessThan(1)
    expect(Math.max(...sizes.map(size => size.width)) - Math.min(...sizes.map(size => size.width))).toBeLessThan(1)
    expect(sizes.every(size => size.imageHeight > 160 && size.imageHeight <= 320)).toBe(true)
    const prices = tiles.locator('.card-price-highlight')
    await expect(prices).toHaveCount(3)
    await expect(prices.nth(0)).toContainText('€4.00')
    await expect(prices.nth(1)).toContainText('€120.00')
    await expect(prices.nth(0)).toHaveCSS('color', 'rgb(34, 197, 94)')
    await expect(prices.nth(0)).toHaveCSS('font-weight', '800')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    if (listId === 1) await page.screenshot({ path: testInfo.outputPath('uniform-green-card-prices.png') })
  })
}

test('Compact card actions enlarge artwork and stay aligned without overflow', async ({ page }, testInfo) => {
  await mockChecklists(page, { initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 2, owned_quantity: 1 }], 2: [], 3: [],
    4: [{ id: 2, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }],
  } } })
  const mobile = Boolean(testInfo.project.use.hasTouch)
  for (const width of mobile ? [320, 390] : [1280, 1920]) {
    await page.setViewportSize({ width, height: 900 })
    for (const path of ['/collection/set_en', '/binders/1', '/search']) {
      await page.goto(path)
      const tile = page.locator('article').first()
      const cart = tile.getByRole('button', { name: 'Add Card A to cart', exact: true })
      await expect(cart).toBeVisible()
      await expect(cart).toHaveCSS('color', 'rgb(34, 197, 94)')
      const image = await tile.locator('img.card-grid-image').boundingBox()
      expect(image.height).toBeGreaterThan(145)
      if (path !== '/search') {
        const replace = tile.getByRole('button', { name: 'Replace Card A Normal image', exact: true })
        await expect(replace).toHaveText('')
        const box = await replace.boundingBox()
        expect(box.height).toBe(mobile ? 44 : 32)
        expect(box.width).toBe(box.height)
      }
      if (path === '/collection/set_en' && !mobile) {
        const cartBox = await cart.boundingBox()
        const ownedBox = await tile.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true }).locator('..').boundingBox()
        expect(ownedBox.x).toBeGreaterThan(cartBox.x + cartBox.width)
        expect(Math.abs(ownedBox.y - cartBox.y)).toBeLessThan(1)
      }
      if (path === '/search') {
        const summary = await tile.locator('.card-summary').boundingBox()
        const actions = await tile.locator('.catalogue-card-actions').boundingBox()
        expect(actions.y - summary.y - summary.height).toBeLessThanOrEqual(12)
      }
      expect(await tile.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      if (width === (mobile ? 390 : 1280)) {
        await tile.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath(`compact-${path.split('/')[1]}.png`) })
      }
    }
  }
})

test('special source variants remain separate official entries', async ({ page }) => {
  const variants = [
    { key: 'tcgdex:unlimited', name: 'Normal - Unlimited', is_custom: false, price: 4 },
    { key: 'tcgdex:shadowless', name: 'Normal - Shadowless', is_custom: false, price: 50 },
    { key: 'tcgdex:stamp', name: 'Holo - Cosmos - Set Logo', is_custom: false, price: null },
    { key: 'tcgdex:jumbo', name: 'Normal - Jumbo', is_custom: false, price: 12 },
  ]
  const state = await mockChecklists(page, { initial: { variants } })
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  await page.getByRole('button', { name: 'Select Card A for bulk add', exact: true }).click()
  await page.getByRole('button', { name: 'Add Missing Variants (1)', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Card A: all variants included', exact: true })).toBeDisabled()
  await page.getByRole('dialog', { name: 'Add Cards', exact: true }).getByRole('button', { name: 'Close', exact: true }).click()
  for (const variant of variants) {
    await expect(page.getByText(variant.name, { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: `Own Card A ${variant.name}`, exact: true })).toHaveAttribute('aria-pressed', 'false')
  }
  await expect(page.getByText('Custom', { exact: true })).toHaveCount(0)
  expect(state.entries[1]).toHaveLength(4)
})

test('only configured languages appear in the Collection dropdown', async ({ page }) => {
  const state = await mockChecklists(page, { guest: true })
  const selector = page.getByRole('combobox', { name: 'Collection card language', exact: true })
  await page.goto('/collection?lang=ja')
  await expect(selector).toBeEnabled()
  await expect(selector).toHaveValue('en')
  await expect(selector.locator('option')).toHaveText(['English'])
  state.languages = ['en', 'ja']
  await page.reload()
  await expect(selector.locator('option')).toHaveCount(2)
  await expect(selector).toHaveValue('ja')
  await expect(selector.locator('option[value="ko"]')).toHaveCount(0)
})

test('Pokédex refreshes inventory without automatically completing entries after checklist changes', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: {
    1: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 }], 2: [], 3: [], 4: [],
  } } })
  const requests = []
  await page.route(url => url.pathname === '/api/pokedex', route => {
    requests.push(new URL(route.request().url()).searchParams.get('lang'))
    const quantity = state.entries[1][0].owned_quantity
    return route.fulfill({ json: {
      summary: { total: 1, owned: 0, missing: 1, visible: 1, mode: 'grouped', form_family: 'all' },
      entries: [{ entry_id: '94', dex_id: 94, name_en: 'Gengar', name_de: 'Gengar', display_number: '#094', generation: 1,
        owned: false, owned_cards: quantity, available_printings: 3, sprite_url: '/pokeball.svg', artwork_url: '/pokeball.svg' }],
    } })
  })
  await page.goto('/pokedex')
  await expect(page.getByRole('button', { name: '#094 Gengar, Missing', exact: true })).toBeVisible()
  for (const owned of [true, false]) {
    await page.getByRole('button', { name: 'Navigation', exact: true }).click()
    await page.getByRole('button', { name: 'Binders', exact: true }).click()
    await page.getByRole('button').filter({ has: page.getByRole('heading', { name: 'First Binder', exact: true }) }).click()
    const checkbox = page.getByRole('button', { name: 'Own Card A Normal', exact: true })
    await checkbox.click()
    if (owned) await expect(checkbox).toHaveAttribute('aria-pressed', 'true')
    else await expect(checkbox).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: 'Navigation', exact: true }).click()
    await page.getByRole('button', { name: 'Pokedex', exact: true }).click()
    await expect(page.getByRole('button', { name: '#094 Gengar, Missing', exact: true })).toBeVisible()
  }
  expect(requests.length).toBeGreaterThanOrEqual(3)
  expect(requests.every(language => language === 'en')).toBe(true)
})

test('Pokédex collections keep preferred cards and ownership separate by language', async ({ page }, testInfo) => {
  const { state, preferences, requests } = await mockPokedexCollections(page)
  await page.goto('/pokedex?lang=en')
  const selector = page.getByRole('combobox', { name: 'Pokédex collection language', exact: true })
  await expect(selector.locator('option')).toHaveText(['English', 'Japanese'])
  await expect(page.getByRole('button', { name: '#094 Gengar, Missing', exact: true })).toBeVisible()
  await selector.selectOption('ja')
  await expect(selector).toHaveValue('ja')
  await page.getByRole('button', { name: '#094 Gengar, Missing', exact: true }).click()
  await expect(page).toHaveURL(/\/pokedex\/94\?lang=ja/)
  const japanese = page.getByRole('button', { name: 'Set Gengar #101 as preferred', exact: true })
  await expect(japanese).toBeVisible()
  await expect(page.getByRole('button', { name: 'Set Gengar #001 as preferred', exact: true })).toHaveCount(0)
  await japanese.click()
  await expect(japanese).toHaveAttribute('aria-pressed', 'true')
  const japaneseOwned = page.getByRole('button', { name: 'Owned in Japanese Pokédex', exact: true })
  await expect(japaneseOwned).toHaveAttribute('aria-pressed', 'false')
  await japaneseOwned.click()
  await expect(japaneseOwned).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: testInfo.outputPath('pokedex-preferred-card.png'), fullPage: true })
  await page.reload()
  await expect(japaneseOwned).toHaveAttribute('aria-pressed', 'true')
  await expect(japanese).toHaveAttribute('aria-pressed', 'true')
  await selector.selectOption('en')
  await expect(page.getByText('No preferred card selected yet.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Set Gengar #002 as preferred', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Owned in English Pokédex', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('button', { name: 'Set Gengar #101 as preferred', exact: true })).toHaveCount(0)
  await selector.selectOption('ja')
  await expect(japaneseOwned).toHaveAttribute('aria-pressed', 'true')
  await japaneseOwned.click()
  await expect(japaneseOwned).toHaveAttribute('aria-pressed', 'false')
  expect(preferences['ja:grouped'].preferred_card_id).toBe('gengar-ja-1')
  expect(preferences['en:grouped'].preferred_card_id).toBe('gengar-en-2')
  expect(requests.every(request => ['en', 'ja'].includes(request.language))).toBe(true)
  expect(state.writes.every(write => write.path.startsWith('/api/pokedex/'))).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('English-only Pokédex replaces an unavailable language and shows the preferred card in the overview', async ({ page }) => {
  await mockPokedexCollections(page, ['en'])
  await page.goto('/pokedex/94?lang=ja')
  const selector = page.getByRole('combobox', { name: 'Pokédex collection language', exact: true })
  await expect(selector).toHaveValue('en')
  await expect(selector.locator('option')).toHaveText(['English'])
  await expect(page).toHaveURL(/\/pokedex\/94\?lang=en/)
  await page.getByRole('button', { name: 'Set Gengar #001 as preferred', exact: true }).click()
  const checkbox = page.getByRole('button', { name: 'Owned in English Pokédex', exact: true })
  await checkbox.click()
  await expect(checkbox).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page).toHaveURL(/\/pokedex\?lang=en/)
  const pokemon = page.getByRole('button', { name: '#094 Gengar, Owned', exact: true })
  await expect(pokemon).toBeVisible()
  await expect(page.locator('article').filter({ has: pokemon }).getByText('Preferred card', { exact: true })).toBeVisible()
})

test('Card Search offers only the configured download languages', async ({ page }) => {
  const state = await mockChecklists(page)
  const searches = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/checklists/catalogue') searches.push(url.searchParams.get('lang'))
  })
  const selector = page.getByRole('combobox', { name: 'Card language', exact: true })
  await page.goto('/search')
  await expect(selector).toBeEnabled()
  await expect(selector.locator('option')).toHaveText(['English'])
  await expect(selector).toHaveValue('en')
  state.languages = ['en', 'ja']
  await page.reload()
  await expect(selector.locator('option')).toHaveText(['English', 'Japanese'])
  await selector.selectOption('ja')
  await expect(selector).toHaveValue('ja')
  await expect.poll(() => searches.includes('ja')).toBe(true)
  await expect(selector.locator('option[value="ko"]')).toHaveCount(0)
  await expect(selector.locator('option[value="all"]')).toHaveCount(0)
  state.languages = ['en', 'ja', 'ko', 'zh-cn', 'id']
  await page.reload()
  await expect(selector.locator('option')).toHaveText(['English', 'Japanese', 'Korean', 'Indonesian', 'Chinese Simplified'])
  for (const language of ['ko', 'zh-cn', 'id']) {
    await selector.selectOption(language)
    await expect(selector).toHaveValue(language)
    await expect.poll(() => searches.includes(language)).toBe(true)
  }
  state.languages = ['en']
  await page.reload()
  await expect(selector.locator('option')).toHaveText(['English'])
  await expect(selector).toHaveValue('en')
})

test('Add Cards waits for settings and chooses an enabled language', async ({ page }) => {
  await mockChecklists(page, { initial: { languages: ['ja'] } })
  const searches = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/checklists/catalogue') searches.push(url.searchParams.get('lang'))
  })
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  const selector = page.getByRole('combobox', { name: 'Card language', exact: true })
  await expect(selector).toBeEnabled()
  await expect(selector.locator('option')).toHaveText(['Japanese'])
  await expect(selector).toHaveValue('ja')
  await expect.poll(() => searches.length).toBeGreaterThan(0)
  expect(searches.every(language => language === 'ja')).toBe(true)
})

test('Collection search stays inside the selected card language', async ({ page }) => {
  const languages = ['en', 'ja', 'zh-cn', 'zh-tw', 'ko', 'id']
  await mockChecklists(page, { guest: true, initial: { languages } })
  const requests = []
  const collections = languages.map(language => ({ id: `shared_${language}`, name: 'Shared Release', series: 'Test Series', lang: language, total: 1, checklist: null }))
  collections.push({ id: 'english-only_en', name: 'English Only', lang: 'en', total: 1, checklist: null })
  await page.route(url => url.pathname === '/api/checklists/collections', route => {
    const url = new URL(route.request().url())
    requests.push({ lang: url.searchParams.get('lang'), q: url.searchParams.get('q') || '' })
    return route.fulfill({ json: collections })
  })
  await page.goto('/collection')
  const selector = page.getByRole('combobox', { name: 'Collection card language', exact: true })
  const search = page.getByRole('textbox', { name: 'Search official sets', exact: true })
  await expect(selector).toHaveValue('en')
  await expect(selector.locator('option[value="all"]')).toHaveCount(0)
  await search.fill('Shared')
  await expect(page.getByRole('heading', { name: 'English Only', exact: true })).toHaveCount(0)
  for (const language of languages) {
    await selector.selectOption(language)
    const heading = page.getByRole('heading', { name: 'Shared Release', exact: true })
    await expect(heading).toHaveCount(1)
    await expect(page.getByRole('button').filter({ has: heading })).toContainText(`Test Series · ${language.toUpperCase()}`)
    await expect.poll(() => requests.some(request => request.lang === language && request.q === 'Shared')).toBe(true)
  }
  await search.fill('English Only')
  await expect(page.getByText('No matching official sets.', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'English Only', exact: true })).toHaveCount(0)
  await selector.selectOption('en')
  await expect(page.getByRole('heading', { name: 'English Only', exact: true })).toBeVisible()
})

test('Collection gallery uses lightweight live summaries and debounces set searches', async ({ page }) => {
  await mockChecklists(page, { guest: true })
  const requests = []
  const externalFonts = []
  page.on('request', request => { if (/fonts\.(googleapis|gstatic)\.com/.test(request.url())) externalFonts.push(request.url()) })
  await page.route(url => url.pathname === '/api/checklists/collections', async route => {
    const url = new URL(route.request().url())
    requests.push({ q: url.searchParams.get('q') || '', missing: url.searchParams.get('include_missing_values') })
    await route.fallback()
  })
  await page.goto('/collection?lang=en')
  await expect(page.getByRole('heading', { name: 'Official Set', exact: true })).toBeVisible()
  expect(await page.evaluate(async () => (await document.fonts.load('400 14px Inter')).length)).toBeGreaterThan(0)
  expect(await page.evaluate(() => document.fonts.check('400 14px Inter'))).toBe(true)
  expect(externalFonts).toEqual([])
  const before = requests.length
  const search = page.getByRole('textbox', { name: 'Search official sets', exact: true })
  await search.pressSequentially('Official', { delay: 20 })
  await expect.poll(() => requests.some(request => request.q === 'Official')).toBe(true)
  expect(requests.slice(before).map(request => request.q)).toEqual(['Official'])
  expect(requests.every(request => request.missing === 'false')).toBe(true)
  await expect(page.getByRole('progressbar', { name: 'Official Set collection progress', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('returning from a set preserves the Collection language and search', async ({ page }) => {
  const state = await mockChecklists(page, { guest: true, initial: { languages: ['en', 'ja'] } })
  await page.route(url => url.pathname === '/api/checklists/collections', route => route.fulfill({ json: [
    { id: 'shared_en', name: 'Shared Release', series: 'Test Series', lang: 'en', total: 1 },
    { id: 'shared_ja', name: 'Shared Release', series: 'Test Series', lang: 'ja', total: 1 },
  ] }))
  await page.route(url => url.pathname === '/api/checklists/collections/shared_ja', route => route.fulfill({ json: {
    list: { id: null, name: 'Shared Release', type: 'collection', set_id: 'shared_ja' }, entries: [],
  } }))
  await page.goto('/collection?lang=ja&q=Shared')
  const heading = page.getByRole('heading', { name: 'Shared Release', exact: true })
  await expect(heading).toHaveCount(1)
  await page.getByRole('button').filter({ has: heading }).click()
  await expect(page.getByRole('heading', { name: 'Shared Release', exact: true, level: 1 })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('lang')).toBe('ja')
  await page.locator('header').getByRole('button', { name: 'Collections', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Collection card language', exact: true })).toHaveValue('ja')
  await expect(page.getByRole('textbox', { name: 'Search official sets', exact: true })).toHaveValue('Shared')
  await expect(page.getByRole('button').filter({ has: page.getByRole('heading', { name: 'Shared Release', exact: true }) })).toContainText('Test Series · JA')
  expect(state.writes).toEqual([])
})

test('an official Collection card picker stays in that set language', async ({ page }) => {
  await mockChecklists(page)
  const japaneseCard = { ...card, id: 'card_ja', name: 'Japanese Printing', lang: 'ja', set_ref: { id: 'shared_ja', name: 'Japanese Set' } }
  await page.route(url => url.pathname === '/api/checklists/collections/shared_ja', route => route.fulfill({ json: {
    list: { id: 4, name: 'Japanese Set', type: 'collection', set_id: 'shared_ja' },
    entries: [{ id: 4, card: japaneseCard, variant: 'Normal', variant_key: 'normal', required_quantity: 1, owned_quantity: 0, missing_quantity: 1, owned: false, owned_value: 0, missing_value: 4, price: 4 }],
  } }))
  const searches = []
  await page.route(url => url.pathname === '/api/checklists/catalogue', route => {
    const url = new URL(route.request().url())
    searches.push({ lang: url.searchParams.get('lang'), q: url.searchParams.get('q') || '', setId: url.searchParams.get('set_id') })
    return route.fulfill({ json: { cards: [{ ...japaneseCard, inclusion: 'complete', variants: [{ key: 'normal', name: 'Normal', included: true }] }], total: 1, page: 1, page_size: 24 } })
  })
  await page.goto('/collection/shared_ja?lang=ja')
  await page.getByRole('button', { name: 'Additional Variants', exact: true }).click()
  const selector = page.getByRole('combobox', { name: 'Card language', exact: true })
  await expect(selector).toHaveValue('ja')
  await expect(selector).toBeDisabled()
  await expect(selector.locator('option')).toHaveText(['Japanese'])
  await page.getByRole('textbox', { name: 'Search database cards', exact: true }).fill('Japanese')
  await expect.poll(() => searches.some(search => search.lang === 'ja' && search.q === 'Japanese' && search.setId === 'shared_ja')).toBe(true)
})

test('padded card dialogs can add variants loaded from card detail', async ({ page }) => {
  const state = await mockChecklists(page)
  await page.route(url => url.pathname === '/api/checklists/catalogue', route => route.fulfill({ json: {
    cards: [{ ...card, inclusion: 'none', variants: [] }], total: 1, page: 1, page_size: 24,
  } }))
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  const catalogue = page.getByRole('dialog', { name: 'Add Cards', exact: true })
  const search = catalogue.getByRole('textbox', { name: 'Search database cards' })
  const catalogueBox = await catalogue.boundingBox()
  expect((await search.boundingBox()).x - catalogueBox.x).toBeGreaterThanOrEqual(page.viewportSize().width < 640 ? 12 : 20)
  await expect(catalogue.getByText('Variants not loaded')).toBeVisible()
  await expect(catalogue.getByRole('button', { name: 'Select Card A for bulk add', exact: true })).toHaveCount(0)
  await catalogue.getByRole('button', { name: 'View Card A variants' }).click()
  const picker = page.getByRole('dialog', { name: 'Card A', exact: true })
  const variant = picker.getByRole('button', { name: 'Include Normal', exact: true })
  await expect(variant).toBeVisible()
  expect((await variant.boundingBox()).x - (await picker.boundingBox()).x).toBeGreaterThanOrEqual(16)
  await variant.click()
  await picker.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
  await expect(picker).toHaveCount(0)
  expect(state.entries[1].map(entry => entry.variant_key)).toEqual(['normal'])
})

for (const [route, listId, name] of [['binders', 1, 'First Binder'], ['decks', 3, 'Deck']]) test(`${route} collection image uploads, replaces and removes without changing cards`, async ({ page }) => {
  const state = await mockChecklists(page)
  await page.goto(`/${route}`)
  await page.getByRole('button', { name: `Set ${name} image`, exact: true }).click()
  let editor = page.getByRole('dialog', { name: 'Collection image', exact: true })
  const file = { name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64') }
  await editor.getByLabel('Collection cover image').setInputFiles(file)
  await expect(editor.getByRole('img', { name: 'Collection image preview' })).toBeVisible()
  await editor.getByRole('button', { name: 'Save image', exact: true }).click()
  await expect(editor).toHaveCount(0)
  const cover = page.getByRole('img', { name: `${name} collection image`, exact: true })
  await expect(cover).toBeVisible()
  await expect.poll(() => cover.evaluate(element => element.naturalWidth)).toBeGreaterThan(0)
  const first = state.lists.find(item => item.id === listId).image_url
  await page.reload()
  await expect(cover).toBeVisible()
  await page.getByRole('button').filter({ has: page.getByRole('heading', { name, exact: true }) }).click()
  await expect(page).toHaveURL(`/${route}/${listId}`)
  await expect(page.getByRole('heading', { name, level: 1, exact: true })).toBeVisible()
  await expect(cover).toBeVisible()
  await page.getByRole('button', { name: `Change ${name} image`, exact: true }).click()
  editor = page.getByRole('dialog', { name: 'Collection image', exact: true })
  await editor.getByLabel('Collection cover image').setInputFiles(file)
  await editor.getByRole('button', { name: 'Save image', exact: true }).click()
  await expect(editor).toHaveCount(0)
  expect(state.lists.find(item => item.id === listId).image_url).not.toBe(first)
  await page.getByRole('button', { name: `Change ${name} image`, exact: true }).click()
  await editor.getByRole('button', { name: 'Remove image', exact: true }).click()
  let confirmation = page.getByRole('dialog', { name: 'Remove collection image', exact: true })
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(state.lists.find(item => item.id === listId).image_url).toBeTruthy()
  await editor.getByRole('button', { name: 'Remove image', exact: true }).click()
  confirmation = page.getByRole('dialog', { name: 'Remove collection image', exact: true })
  await confirmation.getByRole('button', { name: 'Remove image', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(cover).toHaveCount(0)
  expect(state.entries[listId]).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Cover crop and zoom upload a bounded square containing the chosen part of the source', async ({ page }, testInfo) => {
  await mockChecklists(page)
  await page.goto('/binders')
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 200
    const context = canvas.getContext('2d'); context.fillStyle = '#ff0000'; context.fillRect(0, 0, 200, 200); context.fillStyle = '#0000ff'; context.fillRect(200, 0, 200, 200)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  for (const [direction, expected] of [['Home', 0], ['End', 2]]) {
    await page.getByRole('button', { name: /(?:Set|Change) First Binder image/, exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Collection image', exact: true })
    await editor.getByLabel('Collection cover image', { exact: true }).setInputFiles({ name: 'wide.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
    await expect(editor.getByRole('img', { name: 'Collection image preview', exact: true })).toBeVisible()
    await editor.getByRole('slider', { name: 'Cover horizontal position', exact: true }).press(direction)
    if (direction === 'End') await editor.getByRole('slider', { name: 'Cover image zoom', exact: true }).press('End')
    await expect(editor.getByRole('button', { name: 'Save image', exact: true })).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath(`cover-crop-${direction}.png`), animations: 'disabled' })
    const requested = page.waitForRequest(request => request.method() === 'PUT' && new URL(request.url()).pathname === '/api/checklists/lists/1/image')
    await editor.getByRole('button', { name: 'Save image', exact: true }).click()
    const body = (await requested).postDataBuffer()
    const jpeg = body.subarray(body.indexOf(Buffer.from([255, 216])), body.lastIndexOf(Buffer.from([255, 217])) + 2)
    const actual = await page.evaluate(async data => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)], { type: 'image/jpeg' }))
      const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height
      const context = canvas.getContext('2d'); context.drawImage(bitmap, 0, 0)
      return { width: bitmap.width, height: bitmap.height, color: [...context.getImageData(512, 512, 1, 1).data] }
    }, [...jpeg])
    expect(actual.width).toBe(1024); expect(actual.height).toBe(1024)
    expect(actual.color[expected]).toBeGreaterThan(220)
    expect(actual.color[expected === 0 ? 2 : 0]).toBeLessThan(30)
    await expect(editor).toHaveCount(0)
  }
})

test('Binder tiles are compact with controls at the top right and readable names', async ({ page }, testInfo) => {
  const state = await mockChecklists(page, { initial: ownershipExample(1) })
  state.lists[0].image_url = '/api/checklists/lists/1/image?v=1'
  await page.goto('/binders')
  const tile = page.locator('article').filter({ has: page.getByRole('heading', { name: 'First Binder', exact: true }) })
  const actions = tile.getByLabel('First Binder binder actions', { exact: true })
  await expect(actions.getByRole('button')).toHaveCount(4)
  const tileBox = await tile.boundingBox(), actionBox = await actions.boundingBox(), titleBox = await tile.getByRole('heading').boundingBox()
  expect(actionBox.y - tileBox.y).toBeLessThan(20)
  expect(actionBox.x + actionBox.width).toBeLessThanOrEqual(tileBox.x + tileBox.width)
  expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(actionBox.x)
  expect(tileBox.height).toBeLessThan(210)
  const cover = await tile.getByRole('img', { name: 'First Binder collection image', exact: true }).boundingBox()
  expect(cover.width).toBeLessThanOrEqual(50)
  await page.screenshot({ path: testInfo.outputPath('compact-binder-tiles.png'), fullPage: true })
  await actions.getByRole('button', { name: 'Edit First Binder', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Edit Binder', exact: true })).toBeVisible()
})

test('Guests see shared binder collection images without edit controls', async ({ page }) => {
  const state = await mockChecklists(page, { guest: true })
  state.lists[0].is_public = true
  state.lists[0].image_url = '/api/checklists/lists/1/image?v=1'
  await page.goto('/binders')
  await expect(page.getByRole('img', { name: 'First Binder collection image', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /Change First Binder image/ })).toHaveCount(0)
  await page.goto('/binders/1')
  await expect(page.getByRole('img', { name: 'First Binder collection image', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /Change First Binder image/ })).toHaveCount(0)
  expect(state.writes).toEqual([])
})

test('Copies and Owned explain independent counts and fit beside each other on desktop', async ({ page }, testInfo) => {
  const state = await mockChecklists(page, { initial: { entries: { 1: [{ id: 1, variant_key: 'normal', required_quantity: 3, owned_quantity: 1 }], 2: [], 3: [], 4: [] } } })
  await page.goto('/binders/1')
  const required = page.getByRole('spinbutton', { name: 'Card A Normal required copies', exact: true })
  const owned = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  await expect(required).toBeVisible()
  const left = await required.boundingBox(), right = await owned.boundingBox()
  await page.screenshot({ path: testInfo.outputPath('binder-quantity-controls.png'), animations: 'disabled' })
  if (testInfo.project.use.hasTouch) expect(right.y).toBeGreaterThan(left.y)
  else { expect(Math.abs(right.y - left.y)).toBeLessThan(2); expect(right.x).toBeGreaterThan(left.x); expect(left.width).toBeGreaterThan(17) }
  await page.getByRole('button', { name: 'Copies help', exact: true }).click()
  await expect(page.getByRole('tooltip')).toContainText('increasing it does not add owned cards')
  await page.getByRole('button', { name: 'Owned copies help', exact: true }).click()
  await expect(page.getByRole('tooltip')).toContainText('does not change ownership in your other')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Increase Card A Normal required copies', exact: true }).click()
  await expect(required).toHaveValue('4')
  await expect(owned).toHaveValue('1')
  await page.getByRole('button', { name: 'Increase Card A Normal owned copies', exact: true }).click()
  await expect(owned).toHaveValue('2')
  await expect.poll(() => state.entries[1][0].required_quantity).toBe(4)
  await expect.poll(() => state.entries[1][0].owned_quantity).toBe(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

for (const guest of [false, true]) test(`${guest ? 'Guest' : 'Admin'} opens exact variant price history and its EUR companion`, async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00Z'))
  const url = 'https://www.pricecharting.com/game/pokemon-test/card-a-reverse-holo-1'
  const quote = { amount: 16000, currency: 'JPY', source_amount: 100, source_currency: 'USD', source_url: url, history_condition: 'Ungraded', history_card_id: 'card_en', price_condition: 'RAW (ungraded)', fallback_language: 'en', bank_buy: 15000, bank_sell: 17000 }
  quote.eur_quote = { ...quote, amount: 90, currency: 'EUR', bank_buy: 80, bank_sell: 100 }
  const state = await mockChecklists(page, { guest, initial: { settings: { currency: 'JPY' }, variants: [{ key: 'reverse holo', name: 'Reverse Holo', price: 16000, price_quote: quote, currency: 'JPY' }], entries: { 1: [{ id: 1, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 1, price_quote: quote, currency: 'JPY' }], 2: [], 3: [], 4: [] } } })
  state.lists[0].is_public = true
  const requests = []
  await page.route(url => url.pathname === '/api/pricecharting/history', route => {
    const params = new URL(route.request().url()).searchParams
    requests.push(Object.fromEntries(params))
    const currency = params.get('currency')
    return route.fulfill({ json: { title: 'Card A [Reverse Holo] #1', currency, condition: 'Ungraded', points: ['2026-01-01', '2026-11-01'].map((date, index) => ({ date, amount: (index + 1) * (currency === 'EUR' ? 45 : 8000), eur_amount: (index + 1) * 45, usd: (index + 1) * 50, origin: 'PriceCharting history' })) } })
  })
  await page.goto('/binders/1')
  await page.locator('article').getByRole('button', { name: 'View RAW (ungraded) price history', exact: true }).first().click()
  const modal = page.getByRole('dialog', { name: 'Price history', exact: true })
  await expect(modal.getByRole('img', { name: /price history graph, 2 observations/ })).toBeVisible()
  await expect(modal).toContainText('English price fallback')
  await expect(modal).toContainText('€90.00')
  await page.screenshot({ path: testInfo.outputPath('price-history.png'), animations: 'disabled' })
  await modal.getByText('View history values (2)', { exact: true }).click()
  await expect(modal.getByRole('table')).toContainText('¥8,000')
  await modal.getByRole('button', { name: '1 month', exact: true }).click()
  await expect(modal.getByRole('img', { name: /price history graph/ })).toHaveAttribute('aria-label', /1 observations/)
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await page.locator('article').getByText('€90.00', { exact: true }).click()
  await expect(modal.getByRole('img', { name: /price history graph/ })).toBeVisible()
  await modal.getByRole('button', { name: 'Close', exact: true }).click()
  expect(requests.map(request => request.currency)).toEqual(['JPY', 'EUR'])
  expect(requests.every(request => request.url === url && request.condition === 'Ungraded')).toBe(true)
  expect(state.writes).toEqual([])
})

for (const provider of ['TCGCollector', 'PriceCharting']) {
  for (const dates of [['2026-11-21', '2026-11-22'], ['2025-12-31', '2026-01-01']]) {
    test(`${provider} history axis shows actual days for ${dates.join(' to ')}`, async ({ page }, testInfo) => {
      const quote = { amount: 1.93, currency: 'EUR', price_provider: provider, history_card_id: 'card_en', history_variant_key: 'reverse holo', history_condition: 'Ungraded', price_condition: 'RAW (ungraded)',
        source_url: provider === 'TCGCollector' ? 'https://www.tcgcollector.com/cards/1/card-a' : 'https://www.pricecharting.com/game/pokemon-test/card-a-reverse-holo-1' }
      await mockChecklists(page, { initial: { variants: [{ key: 'reverse holo', name: 'Reverse Holo', price: 1.93, price_quote: quote, currency: 'EUR' }], entries: { 1: [{ id: 1, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 1, price_quote: quote, currency: 'EUR' }], 2: [], 3: [], 4: [] } } })
      await page.route(url => url.pathname === (provider === 'TCGCollector' ? '/api/prices/history' : '/api/pricecharting/history'), route => route.fulfill({ json: { title: 'Card A', condition: 'Ungraded', currency: 'EUR', points: dates.map((date, index) => ({ date, amount: 1.93 + index, origin: 'Recorded during sync' })) } }))
      await page.goto('/binders/1')
      await page.locator('article').getByRole('button', { name: 'View RAW (ungraded) price history', exact: true }).first().click()
      const modal = page.getByRole('dialog', { name: 'Price history', exact: true })
      const axis = modal.locator('.recharts-xAxis .recharts-cartesian-axis-tick')
      await expect(axis).toHaveCount(2)
      const labels = await axis.allTextContents()
      const sameYear = dates[0].slice(0, 4) === dates[1].slice(0, 4)
      expect(labels).toEqual(sameYear ? ['Nov 21', 'Nov 22'] : ['Dec 31, 2025', 'Jan 1, 2026'])
      expect(new Set(labels).size).toBe(2)
      expect(await modal.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      await page.screenshot({ path: testInfo.outputPath('daily-price-axis.png'), animations: 'disabled' })
    })
  }
}

for (const [path, listId] of [['/collection/set_en', 4], ['/binders/1', 1], ['/decks/3', 3]]) {
  test(`Long press selects exact variants and bulk actions stay local in ${path}`, async ({ page }) => {
    const state = await mockChecklists(page, { initial: { entries: { 1: [], 2: [], 3: [], 4: [], [listId]: [
      { id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 },
      { id: 2, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 0 },
    ] } } })
    await page.goto(path)
    const articles = page.locator('article.checklist-card')
    await expect(articles).toHaveCount(2)
    const first = articles.first()
    await first.dispatchEvent('pointerdown', { button: 0, isPrimary: true, clientX: 20, clientY: 20 })
    await first.dispatchEvent('pointermove', { clientX: 20, clientY: 60 })
    await page.waitForTimeout(550)
    await first.dispatchEvent('pointerup')
    await expect(page.getByRole('region', { name: 'Selected card actions' })).toHaveCount(0)
    const image = first.getByRole('button', { name: /Enlarge/ })
    await image.dispatchEvent('pointerdown', { button: 0, isPrimary: true, clientX: 20, clientY: 20 })
    await page.waitForTimeout(550)
    await image.dispatchEvent('pointerup')
    await image.dispatchEvent('click')
    await expect(first).toHaveAttribute('data-selected', 'true')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await articles.nth(1).getByRole('button', { name: /Enlarge/ }).click()
    await expect(page.getByRole('region', { name: 'Selected card actions' })).toContainText('2 selected')
    expect(state.writes.filter(row => row.path.includes('/entries/'))).toHaveLength(0)
    if (listId === 4) {
      await page.getByRole('button', { name: 'Hide selected', exact: true }).click()
      await expect(articles).toHaveCount(0)
      expect(state.entries[4].every(entry => entry.is_hidden)).toBe(true)
      await page.getByRole('combobox', { name: 'Ownership status' }).selectOption('hidden')
      await expect(articles).toHaveCount(2)
      await page.getByRole('button', { name: 'Select cards', exact: true }).click()
      await page.getByRole('button', { name: 'Select visible', exact: true }).click()
      await page.getByRole('button', { name: 'Restore selected', exact: true }).click()
      await expect(articles).toHaveCount(0)
      expect(state.entries[4].every(entry => !entry.is_hidden)).toBe(true)
    } else {
      await page.getByRole('button', { name: 'Mark owned', exact: true }).click()
      await expect.poll(() => state.entries[listId].map(entry => entry.owned_quantity)).toEqual([1, 1])
    }
    expect(state.entries[2]).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test('Catalogue selection uses themed buttons and survives text filtering', async ({ page }) => {
  await mockChecklists(page)
  await page.goto('/search')
  await page.getByRole('button', { name: 'Select cards', exact: true }).click()
  await page.getByRole('button', { name: 'Select visible', exact: true }).click()
  const toolbar = page.getByRole('region', { name: 'Selected card actions' })
  await expect(toolbar).toContainText('1 selected')
  await page.getByRole('textbox', { name: 'Search database cards' }).fill('Card')
  await expect(toolbar).toContainText('1 selected')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await page.getByRole('button', { name: 'Exit selection', exact: true }).click()
  await page.getByRole('button', { name: 'View Card A variants', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Card A', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Include Normal', exact: true })).toBeVisible()
})


test('Pokedex bulk marks require preferred cards and selected proxies retain a generation picker', async ({ page }) => {
  const { cards, preferences } = await mockPokedexCollections(page, ['en'])
  preferences['en:grouped'] = { preferred_card_id: cards[0].id, owned: false }
  await page.route('**/api/pokedex/ownership/bulk?*', route => {
    preferences['en:grouped'].owned = route.request().postDataJSON().owned
    return route.fulfill({ json: { updated: 1 } })
  })
  await page.goto('/pokedex?lang=en')
  await page.getByRole('button', { name: 'Select cards', exact: true }).click()
  await page.getByRole('button', { name: 'Select visible', exact: true }).click()
  await page.getByRole('button', { name: 'Mark preferred cards owned', exact: true }).click()
  await expect(page.getByRole('img', { name: 'Gengar preferred card marked owned', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Select cards', exact: true }).click()
  await page.getByRole('button', { name: 'Select visible', exact: true }).click()
  await page.getByRole('button', { name: 'Selected proxies', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Generate proxies', exact: true })
  await expect(dialog.getByRole('combobox', { name: 'Generation', exact: true })).toHaveValue('1')
  await expect(dialog.getByText('1 proxy', { exact: false }).first()).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Wishlist selection removes selected cards with one confirmed request', async ({ page }) => {
  await mockChecklists(page)
  let items = [1, 2].map(id => ({ id, card: { ...card, id: `wishlist${id}_en`, name: `Wish ${id}` }, quantity: 1 }))
  const requests = []
  await page.route('**/api/wishlist/**', route => {
    if (route.request().method() === 'POST') {
      const ids = route.request().postDataJSON().item_ids; requests.push(ids)
      items = items.filter(item => !ids.includes(item.id))
      return route.fulfill({ json: { removed: ids.length } })
    }
    return route.fulfill({ json: items })
  })
  await page.goto('/wishlist')
  await page.getByRole('button', { name: 'Select cards', exact: true }).click()
  await page.getByRole('button', { name: 'Select visible', exact: true }).click()
  await page.getByRole('button', { name: 'Remove selected', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: 'Remove selected wishlist cards?', exact: true })
  await confirm.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Select cards', exact: true })).toHaveCount(0)
  expect(requests).toEqual([[1, 2]])
})

test('Pending card text and images show themed spinning loading indicators', async ({ page }) => {
  await mockChecklists(page, { initial: { entries: { 1: [], 2: [], 3: [], 4: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 }] } } })
  await page.route('**/api/checklists/collections/set_en*', async route => { await new Promise(resolve => setTimeout(resolve, 800)); return route.fallback() })
  await page.route('**/api/images/**', async route => { await new Promise(resolve => setTimeout(resolve, 800)); return route.fallback() })
  await page.goto('/collection/set_en')
  const textLoader = page.getByRole('status', { name: 'Loading checklist...' })
  await expect(textLoader).toBeVisible()
  await expect(textLoader).toHaveText('')
  await expect(textLoader.locator('svg')).toHaveClass(/pokeball-loader/)
  await expect(textLoader.locator('svg')).toHaveCSS('animation-name', 'pokeball-spin')
  const imageLoader = page.getByRole('status', { name: 'Loading image…' }).first()
  await expect(imageLoader).toBeVisible()
  await expect(imageLoader).toHaveText('')
  expect(await imageLoader.locator('svg').innerHTML()).toBe(await page.locator('.pokeball-home-button svg').innerHTML())
  await expect(imageLoader).toHaveCount(0)
})

test('Native phone touch hold selects without opening details or the keyboard', async ({ page }, testInfo) => {
  test.skip(!testInfo.project.use.hasTouch, 'Touch hardware emulation')
  const state = await mockChecklists(page, { initial: { entries: { 1: [], 2: [], 3: [], 4: [{ id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 }] } } })
  await page.goto('/collection/set_en')
  const image = page.getByRole('button', { name: 'Enlarge Card A Normal image', exact: true })
  await image.scrollIntoViewIfNeeded()
  const writesBeforeHold = state.writes.length
  const box = await image.boundingBox()
  const session = await page.context().newCDPSession(page)
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  await page.waitForTimeout(650)
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(page.locator('article.checklist-card')).toHaveAttribute('data-selected', 'true')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement.matches('input,textarea'))).toBe(false)
  // Native touchend may synthesize its click on the new toolbar rather than
  // the original card. No action should be invoked by that release.
  await page.waitForTimeout(700)
  await expect(page.locator('article.checklist-card')).toHaveAttribute('data-selected', 'true')
  expect(state.writes).toHaveLength(writesBeforeHold)
  expect(state.entries[4][0].owned_quantity).toBe(0)
  await session.detach()
  await page.screenshot({ path: testInfo.outputPath('mobile-selection.png'), fullPage: true })
  const quantity = page.getByRole('spinbutton', { name: 'Card A Normal owned copies', exact: true })
  await quantity.tap()
  await expect(quantity).not.toBeFocused()
  await expect(page.getByRole('region', { name: 'Selected card actions' })).toContainText('0 selected')
  await image.tap()
  await expect(page.getByRole('region', { name: 'Selected card actions' })).toContainText('1 selected')
  await page.getByRole('button', { name: 'Mark owned', exact: true }).tap()
  await expect.poll(() => state.entries[4][0].owned_quantity).toBe(1)
  expect(state.writes.filter(row => row.path.endsWith('/entries/bulk'))).toHaveLength(1)
})


for (const guest of [false, true]) test(`Pokedex artwork and available cards use the page width with readable names (${guest ? 'guest' : 'admin'})`, async ({ page }, testInfo) => {
  const { cards, preferences } = await mockPokedexCollections(page, ['en'], { guest })
  cards[0].name = 'Galarian Darmanitan'
  preferences['en:grouped'] = { preferred_card_id: cards[0].id, owned: true }
  const mobile = Boolean(testInfo.project.use.hasTouch)
  for (const width of mobile ? [320, 390] : [1280, 1920]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('/pokedex?lang=en')
    const tile = page.locator('#pokemon-94')
    const preferredImage = tile.getByRole('img', { name: 'Gengar preferred card', exact: true })
    await expect(preferredImage).toBeVisible()
    const tileBox = await tile.boundingBox(), imageBox = await preferredImage.boundingBox()
    expect(imageBox.width).toBeGreaterThan((tileBox.width - 26) * .95)
    expect(imageBox.height).toBeGreaterThan(140)
    expect(await tile.locator('.card-summary-identity h3').evaluate(element => element.getBoundingClientRect().height)).toBeLessThan(22)
    await page.goto('/pokedex/94?lang=en')
    const grid = page.getByLabel('Available Pokémon cards', { exact: true })
    await expect(grid.locator('article')).toHaveCount(2)
    const gridBox = await grid.boundingBox(), mainBox = await page.locator('main').boundingBox()
    expect(gridBox.width / mainBox.width).toBeGreaterThan(mobile ? .80 : .90)
    const firstCard = grid.locator('article').filter({ has: page.getByRole('heading', { name: 'Galarian Darmanitan', exact: true }) }).first()
    const firstBox = await firstCard.boundingBox()
    if (!mobile) expect(firstBox.width).toBeGreaterThanOrEqual(224)
    const heading = firstCard.getByRole('heading', { name: 'Galarian Darmanitan', exact: true })
    await expect(heading).toBeVisible()
    await expect(heading).toHaveCSS('text-overflow', 'clip')
    expect(await heading.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    const artwork = await firstCard.locator('.unified-card-art').boundingBox()
    expect(artwork.width).toBeGreaterThan(firstBox.width * .90)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (!guest && width === (mobile ? 390 : 1920)) {
      await firstCard.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('wide-pokedex-cards.png') })
    }
  }
})

test('Pokedex owned checkmark stays above the preferred card image', async ({ page }, testInfo) => {
  const { cards, preferences } = await mockPokedexCollections(page, ['en'])
  preferences['en:grouped'] = { preferred_card_id: cards[0].id, owned: true }
  await page.goto('/pokedex?lang=en')
  const check = page.getByRole('img', { name: 'Gengar preferred card marked owned', exact: true })
  await expect(check).toBeVisible()
  const tile = page.locator('#pokemon-94')
  await expect(check).toHaveCSS('z-index', '10')
  await expect(tile.getByRole('img', { name: 'Gengar preferred card', exact: true })).toBeVisible()
  await tile.screenshot({ path: testInfo.outputPath('pokedex-owned-overlay.png') })
})


for (const [path, listId] of [['/collection/set_en',4],['/binders/1',1],['/decks/3',3]]) {
  test(`Per-card price sorting in ${path} orders variants independently of owned totals`, async ({ page }) => {
    await mockChecklists(page, { initial: { entries: { 1: [], 2: [], 3: [], 4: [], [listId]: [
      { id: 1, variant_key: 'normal', required_quantity: 5, owned_quantity: 5 },
      { id: 2, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 1 },
    ] } } })
    await page.goto(path)
    const sort = page.getByRole('combobox', { name: 'Sort checklist cards', exact: true })
    const first = page.locator('article.checklist-card').first()
    await sort.selectOption('price_desc')
    await expect(first.locator('img.card-grid-image')).toHaveAttribute('alt','Card A Reverse Holo')
    await sort.selectOption('price_asc')
    await expect(first.locator('img.card-grid-image')).toHaveAttribute('alt','Card A Normal')
  })
}


for (const guest of [false, true]) {
  test(`Collection detail navigation keeps variant order and hidden cards out (${guest ? 'guest' : 'admin'})`, async ({ page }) => {
    const state = await mockChecklists(page, { guest, initial: { entries: { 1: [], 2: [], 3: [], 4: [
      { id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 },
      { id: 2, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 0 },
      { id: 3, variant_key: 'normal', required_quantity: 1, owned_quantity: 0, is_hidden: true, card: { id: 'hidden_en', name: 'Hidden card' } },
    ] } } })
    await page.route('**/api/cart/cards/card_en', route => route.fulfill({ json: { ...card, variants: state.variants } }))
    await page.goto('/collection/set_en?card_sort=price_desc')
    await expect(page.locator('article')).toHaveCount(2)
    const writesBefore = state.writes.length
    await page.locator('article').first().getByRole('button', { name: 'View Card A Reverse Holo card details', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Card A', exact: true })
    await expect(dialog.getByRole('navigation', { name: 'Card detail navigation' })).toContainText('1 / 2')
    await expect(dialog.getByRole('button', { name: 'Previous card', exact: true })).toBeDisabled()
    if (guest) await expect(dialog.getByRole('combobox', { name: 'Card variant', exact: true })).toHaveValue('reverse holo')
    await dialog.getByRole('button', { name: 'Next card', exact: true }).click()
    await expect(dialog.getByRole('navigation', { name: 'Card detail navigation' })).toContainText('2 / 2')
    await expect(dialog.getByRole('button', { name: 'Next card', exact: true })).toBeDisabled()
    if (guest) await expect(dialog.getByRole('combobox', { name: 'Card variant', exact: true })).toHaveValue('normal')
    await dialog.getByRole('button', { name: 'Previous card', exact: true }).click()
    await expect(dialog.getByRole('navigation', { name: 'Card detail navigation' })).toContainText('1 / 2')
    expect(state.writes).toHaveLength(writesBefore)
  })
}

test('Native touch swipe changes the enlarged variant without zooming or scrolling the page', async ({ page }, testInfo) => {
  test.skip(!testInfo.project.use.hasTouch, 'Touch hardware emulation')
  const state = await mockChecklists(page, { initial: { entries: { 1: [], 2: [], 3: [], 4: [
    { id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 },
    { id: 2, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 0 },
  ] } } })
  const errors = []
  page.on('console', message => { if (/passive event listener|Unable to preventDefault/.test(message.text())) errors.push(message.text()) })
  await page.goto('/collection/set_en?card_sort=price_asc')
  await page.getByRole('button', { name: 'Enlarge Card A Normal image', exact: true }).click()
  const session = await page.context().newCDPSession(page)
  const zoom = page.getByRole('dialog', { name: /Zoom image/ })
  const image = zoom.locator('img[data-card-swipe-surface]')
  const scrollBefore = await page.evaluate(() => scrollY)
  const writesBefore = state.writes.length
  const swipe = async (dx, dy = 0) => {
    const box = await image.boundingBox()
    const start = { x: box.x + box.width * (dx < 0 ? .8 : .2), y: box.y + box.height / 2 }
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    for (let i = 1; i <= 5; i++) await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + dx * i / 5, y: start.y + dy * i / 5 }] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await swipe(-100)
  await expect(image).toHaveAttribute('alt', 'Card A Reverse Holo')
  await expect(zoom.getByRole('button', { name: 'Zoom out', exact: true })).toBeDisabled()
  await swipe(-10, -90)
  await expect(image).toHaveAttribute('alt', 'Card A Reverse Holo')
  await zoom.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await swipe(100)
  await expect(image).toHaveAttribute('alt', 'Card A Reverse Holo')
  await expect(zoom.getByRole('button', { name: 'Zoom out', exact: true })).toBeEnabled()
  await zoom.getByRole('button', { name: 'Reset zoom', exact: true }).click()
  await swipe(100)
  await expect(image).toHaveAttribute('alt', 'Card A Normal')
  expect(await page.evaluate(() => scrollY)).toBe(scrollBefore)
  expect(state.writes).toHaveLength(writesBefore)
  expect(errors).toEqual([])
  await session.detach()
})


test('Browsing card details preserves unsaved variant choices and custom text per card', async ({ page }) => {
  const state = await mockChecklists(page)
  const cards = [card, { ...card, id: 'second_en', name: 'Card B', number: '2' }].map(item => ({ ...item, variants: state.variants, inclusion: 'none' }))
  await page.route('**/api/checklists/catalogue*', route => route.fulfill({ json: { cards, total: 2, page: 1, page_size: 24 } }))
  await page.route('**/api/checklists/cards/second_en*', route => route.fulfill({ json: { ...cards[1], list_type: 'binder' } }))
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  await page.getByRole('button', { name: 'View Card A variants', exact: true }).click()
  const first = page.getByRole('dialog', { name: 'Card A', exact: true })
  await first.getByRole('button', { name: 'Include Normal', exact: true }).click()
  await first.getByRole('group', { name: 'Normal variant', exact: true }).getByRole('spinbutton', { name: 'Owned copies', exact: true }).fill('2')
  await first.getByRole('button', { name: 'Custom variant', exact: true }).click()
  await first.getByLabel('Variant name', { exact: true }).fill('My draft finish')
  await first.getByRole('button', { name: 'Next card', exact: true }).click()
  const second = page.getByRole('dialog', { name: 'Card B', exact: true })
  await expect(second.getByRole('button', { name: 'Include Normal', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await second.getByRole('button', { name: 'Previous card', exact: true }).click()
  await expect(first.getByRole('button', { name: 'Include Normal', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(first.getByRole('group', { name: 'Normal variant', exact: true }).getByRole('spinbutton', { name: 'Owned copies', exact: true })).toHaveValue('2')
  await expect(first.getByLabel('Variant name', { exact: true })).toHaveValue('My draft finish')
  expect(state.writes).toEqual([])
})

test('Pokedex card details browse only the selected language in the displayed order', async ({ page }) => {
  const { state, cards } = await mockPokedexCollections(page)
  await page.route('**/api/checklists/cards/gengar-*', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)
    return route.fulfill({ json: { ...cards.find(row => row.id === id), variants: state.variants } })
  })
  await page.goto('/pokedex/94?lang=en')
  const order = page.getByRole('combobox', { name: /card order/ })
  await order.selectOption('set_number')
  await page.getByRole('button', { name: 'View Gengar #001 card details', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Gengar', exact: true })
  await expect(dialog.getByRole('navigation', { name: 'Card detail navigation' })).toContainText('1 / 2')
  await expect(dialog).toContainText('#001')
  await dialog.getByRole('button', { name: 'Next card', exact: true }).click()
  await expect(dialog).toContainText('#002')
  await expect(dialog.getByRole('button', { name: 'Next card', exact: true })).toBeDisabled()
  await expect(dialog).not.toContainText('#101')
  expect(state.writes).toEqual([])
})


test('Wishlist details retain unsaved quantity when browsing records', async ({ page }) => {
  const state = await mockChecklists(page)
  const items = [1, 2].map(id => ({ id, card: { ...card, id: `wish${id}_en`, name: `Wish ${id}` }, quantity: id }))
  await page.route('**/api/wishlist/**', route => route.fulfill({ json: items }))
  await page.goto('/wishlist')
  await page.getByRole('button', { name: /Wish 1/ }).first().click()
  const first = page.getByRole('dialog', { name: 'Wish 1', exact: true })
  await expect(first).toBeVisible()
  await first.locator('input[type="number"]').first().fill('4')
  await first.getByRole('button', { name: 'Next card', exact: true }).click()
  const second = page.getByRole('dialog', { name: 'Wish 2', exact: true })
  await expect(second).toBeVisible()
  await expect(second.locator('input[type="number"]').first()).toHaveValue('2')
  await second.getByRole('button', { name: 'Previous card', exact: true }).click()
  await expect(first.locator('input[type="number"]').first()).toHaveValue('4')
  expect(state.writes).toEqual([])
})


for (const guest of [false, true]) {
  test(`Preferred Pokedex actions align and add only the selected language card to cart (${guest ? 'guest' : 'admin'})`, async ({ page }, testInfo) => {
    const { state, preferences, cards } = await mockPokedexCollections(page, ['en', 'ja'], { guest })
    const preferred = cards.find(card => card.lang === 'ja')
    let savedCart = { items: [], revision: 0, buy_percent: 100 }
    await page.route(url => url.pathname === '/api/cart', route => {
      if (route.request().method() === 'PUT') savedCart = { ...route.request().postDataJSON(), revision: savedCart.revision + 1 }
      return route.fulfill({ json: savedCart })
    })
    await page.route('**/api/cart/cards/*', route => route.fulfill({ json: { ...preferred, variants: state.variants } }))
    await page.route('**/api/cart/quote', route => route.fulfill({ json: { items: route.request().postDataJSON().items.map(item => ({ ...item, card: preferred, price_quote: { amount: 4, currency: 'EUR' } })), total_quote: { amount: 4, currency: 'EUR' } } }))
    if (guest) preferences['ja:grouped'] = { preferred_card_id: preferred.id, owned: false }
    await page.goto('/pokedex/94?lang=ja')
    const actions = page.getByRole('group', { name: 'Preferred card actions', exact: true })
    if (!guest) {
      await expect(page.getByText('No preferred card selected yet.', { exact: true })).toBeVisible()
      await expect(actions).toHaveCount(0)
      await page.getByRole('button', { name: 'Set Gengar #101 as preferred', exact: true }).click()
    }
    await expect(actions).toBeVisible()
    const details = actions.getByRole('button', { name: 'Card details', exact: true })
    const add = actions.getByRole('button', { name: 'Add Gengar to cart', exact: true })
    await expect(page.getByRole('button', { name: 'Add Gengar to cart', exact: true })).toHaveCount(1)
    const buttons = [details, ...(!guest ? [actions.getByRole('button', { name: /Owned in Japanese/ })] : []), add]
    const boxes = await Promise.all(buttons.map(button => button.boundingBox()))
    for (const box of boxes) expect(Math.abs(box.height - 44)).toBeLessThan(1)
    for (let index = 1; index < boxes.length; index++) {
      if (testInfo.project.name === 'desktop') {
        expect(Math.abs(boxes[index].y - boxes[0].y)).toBeLessThan(1)
        expect(boxes[index].x - boxes[index - 1].x - boxes[index - 1].width).toBeGreaterThanOrEqual(7)
      } else {
        expect(boxes[index].y - boxes[index - 1].y - boxes[index - 1].height).toBeGreaterThanOrEqual(7)
      }
    }
    await actions.screenshot({ path: testInfo.outputPath('preferred-card-actions.png') })
    const before = state.writes.length
    await add.click()
    const editor = page.getByRole('dialog', { name: 'Add to shopping cart', exact: true })
    await editor.getByRole('combobox', { name: 'Card variant', exact: true }).selectOption('reverse holo')
    await editor.getByRole('button', { name: 'Add to cart', exact: true }).click()
    await expect(editor).toHaveCount(0)
    const items = guest ? await page.evaluate(() => JSON.parse(sessionStorage.getItem('shopping-cart-session-v1')).items) : savedCart.items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ card_id: preferred.id, variant_key: 'reverse holo', quantity: 1, kind: 'raw' })
    expect(preferences['ja:grouped'].owned).not.toBe(true)
    expect(state.writes).toHaveLength(before)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test('Missing and preferred filter stays selected after marking the preferred card owned and returning', async ({ page }) => {
  const { preferences, cards } = await mockPokedexCollections(page, ['en'])
  preferences['en:grouped'] = { preferred_card_id: cards[0].id, owned: false }
  await page.goto('/pokedex?lang=en')
  const filter = page.getByRole('group', { name: 'Ownership filter', exact: true }).getByRole('button', { name: 'Missing & preferred', exact: true })
  const request = page.waitForRequest(request => new URL(request.url()).pathname === '/api/pokedex' && new URL(request.url()).searchParams.get('status') === 'missing_preferred')
  await filter.click(); await request
  await expect(filter).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '#094 Gengar, Missing', exact: true }).click()
  await page.getByRole('button', { name: /Owned in English/ }).click()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(filter).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#pokemon-94')).toHaveCount(0)
  expect(preferences['en:grouped'].owned).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Collection price and number ranges filter exact variants inclusively and preserve the URL', async ({ page }) => {
  const state = await mockChecklists(page, { initial: { entries: { 4: [
    { id: 1, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 },
    { id: 2, variant_key: 'reverse holo', required_quantity: 1, owned_quantity: 0 },
  ] } } })
  await page.goto('/collection/set_en')
  const rows = page.locator('article.checklist-card')
  await expect(rows).toHaveCount(2)
  const writes = state.writes.length
  await page.getByRole('textbox', { name: 'Card price (EUR) from', exact: true }).fill('0')
  await page.getByRole('textbox', { name: 'Card price (EUR) to', exact: true }).fill('4')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Normal')
  await page.getByRole('textbox', { name: 'Card number from', exact: true }).fill('001')
  await page.getByRole('textbox', { name: 'Card number to', exact: true }).fill('001')
  await expect(rows).toHaveCount(1)
  await page.reload()
  await expect(rows).toHaveCount(1)
  await page.getByRole('textbox', { name: 'Card number from', exact: true }).fill('2')
  await expect(page.getByRole('alert')).toContainText('From no greater than To')
  await expect(rows).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Card number to', exact: true }).fill('50')
  await expect(rows).toHaveCount(0)
  expect(state.writes.length).toBeLessThanOrEqual(writes + 1) // Reload opens the official list again; filters never write inventory.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.goto('/binders/1')
  await expect(page.getByRole('textbox', { name: 'Card number from', exact: true })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Card price (EUR) from', exact: true })).toHaveCount(0)
})

test('Pokedex price range follows displayed converted prices, with no card number range', async ({ page }) => {
  const { cards, state } = await mockPokedexCollections(page, ['en'])
  cards[0].price_quote = { amount: 0, currency: 'EUR' }
  cards[1].price_quote = { amount: 50, currency: 'EUR' }
  cards.push({ ...cards[0], id: 'unknown_en', number: '003', price_quote: null }, { ...cards[0], id: 'expensive_en', number: '004', price_quote: { amount: 50.01, currency: 'EUR' } })
  await page.goto('/pokedex/94?lang=en')
  const cardButtons = page.getByRole('button', { name: /Set Gengar #.* as preferred/ })
  await expect(cardButtons).toHaveCount(4)
  await page.getByRole('textbox', { name: 'Card price (EUR) from', exact: true }).fill('0')
  await page.getByRole('textbox', { name: 'Card price (EUR) to', exact: true }).fill('50')
  await expect(cardButtons).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Set Gengar #001 as preferred', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Set Gengar #002 as preferred', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Card number from', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(cardButtons).toHaveCount(2)
  expect(state.writes).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})


test('Official variant prices can be overridden and restored in a compact responsive dialog', async ({ page }, testInfo) => {
  const fetched = { amount: 9, currency: 'EUR', source_amount: 10, source_currency: 'USD', price_provider: 'PriceCharting' }
  const state = await mockChecklists(page, { initial: { variants: [{ key: 'normal', name: 'Normal', variant_id: 91, is_custom: false, price: 9, price_quote: fetched }] } })
  const writes = []
  await page.route('**/api/checklists/variants/91/price', route => {
    const body = route.request().postDataJSON(); writes.push(body)
    state.variants[0].price_quote = body.amount == null ? fetched : { amount: body.amount, currency: body.currency, source_amount: body.amount, source_currency: body.currency, price_provider: 'Manual' }
    return route.fulfill({ json: { price_quote: state.variants[0].price_quote } })
  })
  await page.goto('/search')
  await page.getByRole('button', { name: 'View Card A variants', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'Card A', exact: true })
  await details.getByRole('button', { name: 'Edit Normal price', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Normal price', exact: true })
  await editor.getByRole('spinbutton', { name: 'Manual price', exact: true }).fill('7.50')
  await editor.getByRole('button', { name: 'Save price', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(details.getByLabel('Price source: Manual', { exact: true })).toBeVisible()
  await details.getByRole('button', { name: 'Edit Normal price', exact: true }).click()
  await expect(editor.getByRole('spinbutton', { name: 'Manual price', exact: true })).toHaveValue('7.5')
  expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('manual-variant-price.png'), animations: 'disabled' })
  await editor.getByRole('button', { name: 'Use fetched price', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(details.getByLabel('Price source: PriceCharting', { exact: true })).toBeVisible()
  expect(writes).toEqual([{ amount: 7.5, currency: 'EUR' }, { amount: null, currency: 'EUR' }])
})
