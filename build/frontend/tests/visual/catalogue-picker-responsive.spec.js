import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const admin = { id: 1, username: 'Trainer', role: 'admin', must_change_password: false }
const longVariant = 'Reverse Holo - Cosmos Championship Set Logo First Edition Corrected Image'
const quote = { amount: 1234567, currency: 'JPY', bank_buy: 1234567, bank_sell: 1234567, fallback_language: 'en',
  source_currency: 'USD', source_amount: 123.45, price_condition: 'RAW (ungraded)', price_provider: 'TCGCollector',
  source_url: 'https://www.tcgcollector.com/cards/1', eur_quote: { amount: 7654.32, currency: 'EUR' } }
const variants = [{ key: 'normal', name: 'Normal Holo', price: 1234567, price_quote: quote, is_custom: false, included: false },
  { key: 'reverse', name: longVariant, price: 2345678, price_quote: { ...quote, amount: 2345678 }, is_custom: false, included: false }]
const card = { id: 'card_en', name: 'Ninetales', number: '199', lang: 'en', set_id: 'set', pricing_provider: 'TCGCollector',
  price_quote: quote, set_ref: { id: 'set_en', name: 'Obsidian Flames', release_date: '2023-08-11' }, variants, inclusion: 'none' }

async function fixture(page) {
  await page.addInitScript(admin => { localStorage.setItem('token', 'picker-admin'); localStorage.setItem('user', JSON.stringify(admin)); localStorage.setItem('app_language', 'en') }, admin)
  const state = { requests: [], additions: [], refreshGate: null, listRefreshGate: null, created: 0, collectionOptions: [] }
  const lists = [{ id: 1, name: 'My Binder', type: 'binder' }, { id: 2, name: 'My Deck', type: 'deck', target_size: 60 }, { id: 3, name: 'My Slabs', type: 'graded' }]
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: admin })
    if (path === '/api/cart') return route.fulfill({ json: { items: [], revision: 0 } })
    if (path === '/api/settings/' || path === '/api/settings/public-pricing') return route.fulfill({ json: { language: 'en', currency: 'JPY', theme: 'dragon' } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, jobs: { queue: [] } } })
    if (path.startsWith('/api/images/')) return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) })
    if (path === '/api/checklists/lists') {
      if (request.method() === 'POST') {
        const saved = { ...request.postDataJSON(), id: 4, entry_count: 0, required_quantity: 0, owned_quantity: 0, owned_value: 0 }
        lists.push(saved)
        state.created += 1
        return route.fulfill({ json: saved })
      }
      if (state.created && state.listRefreshGate) await state.listRefreshGate
      return route.fulfill({ json: lists })
    }
    if (path === '/api/checklists/collections/languages') return route.fulfill({ json: { languages: ['en', 'ja'] } })
    if (path === '/api/checklists/collections') { state.collectionOptions.push(url.searchParams.get('include_checklist')); return route.fulfill({ json: [{ ...card.set_ref, lang: 'en' }] }) }
    if (path === '/api/checklists/catalogue') {
      if (state.additions.length && state.refreshGate) await state.refreshGate
      const size = Number(url.searchParams.get('page_size'))
      state.requests.push({ size, page: Number(url.searchParams.get('page')) })
      const cards = Array.from({ length: size }, (_, index) => index ? { ...card, id: `other-${index}_en`, name: `Card ${index + 1}` } : card)
      return route.fulfill({ json: { cards, total: 120, page: Number(url.searchParams.get('page')), page_size: size } })
    }
    if (path === '/api/checklists/cards/card_en') return route.fulfill({ json: card })
    const list = path.match(/^\/api\/checklists\/lists\/(\d+)$/)
    if (list) return route.fulfill({ json: { list: { ...lists.find(item => item.id === Number(list[1])), entry_count: 0, required_quantity: 0, owned_quantity: 0, owned_value: 0 }, entries: [] } })
    if (/^\/api\/checklists\/lists\/\d+\/cards$/.test(path)) {
      state.additions.push({ path, body: request.postDataJSON() })
      return route.fulfill({ json: { added: 1, skipped: 0 } })
    }
    return route.fulfill({ json: {} })
  })
  return state
}

async function checkGrid(scope) {
  const grid = scope.getByTestId('catalogue-card-grid')
  await expect(grid.locator('article').first()).toBeVisible()
  await expect.poll(() => grid.evaluate(element => {
    const columns = getComputedStyle(element).gridTemplateColumns.split(' ').length
    return element.querySelectorAll('article').length === columns * 6
  })).toBe(true)
  await expect.poll(() => grid.evaluate(element => [...element.querySelectorAll('article')].flatMap(tile => {
    const errors = [], box = tile.getBoundingClientRect()
    if (tile.scrollWidth > tile.clientWidth + 1) errors.push('card overflows')
    for (const button of tile.querySelectorAll('.catalogue-card-actions button')) {
      const bounds = button.getBoundingClientRect(), icon = button.querySelector('svg'), label = button.querySelector('span')
      const counter = button.closest('.quantity-input'), compactCounter = counter && innerWidth >= 640
      if (bounds.height < (compactCounter ? 29.5 : 43.5) || bounds.width < (compactCounter ? 23.5 : counter ? 35.5 : 43.5)) errors.push(`small action target: ${button.getAttribute('aria-label')} ${bounds.width} × ${bounds.height}`)
      if (bounds.left < box.left || bounds.right > box.right + 1) errors.push('action outside card')
      if (icon && icon.getBoundingClientRect().width < 14) errors.push('shrunken icon')
      if (icon && label?.getClientRects().length && icon.getBoundingClientRect().right > label.getBoundingClientRect().left) errors.push('icon overlaps label')
    }
    for (const amount of tile.querySelectorAll('[data-price-currency] > span:first-child')) {
      const range = document.createRange()
      range.selectNodeContents(amount)
      if (range.getClientRects().length !== 1) errors.push('price split across lines')
      if (amount.scrollWidth > amount.clientWidth + 1) errors.push('price clipped')
    }
    return errors
  }))).toEqual([])
  return grid
}

for (const [kind, id] of [['binders', 1], ['decks', 2]]) {
  test(`${kind} search keeps the dialog and input stationary through loading, single and empty results`, async ({ page }) => {
    await fixture(page)
    let release
    let gate = new Promise(resolve => { release = resolve })
    const searches = []
    await page.route(url => url.pathname === '/api/checklists/catalogue' && Boolean(url.searchParams.get('q')), async route => {
      const query = new URL(route.request().url()).searchParams.get('q')
      searches.push(query)
      await gate
      await route.fulfill({ json: { cards: query === 'none' ? [] : [card], total: query === 'none' ? 0 : 1, page: 1 } })
    })
    await page.goto(`/${kind}/${id}`)
    await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Add Cards', exact: true })
    const input = picker.getByRole('textbox', { name: 'Search database cards', exact: true })
    await expect(picker.getByTestId('catalogue-card-grid').locator('article').first()).toBeVisible()
    await picker.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)))
    const before = { dialog: await picker.boundingBox(), input: await input.boundingBox() }
    const stationary = async () => {
      const after = { dialog: await picker.boundingBox(), input: await input.boundingBox() }
      expect(Math.abs(after.dialog.height - before.dialog.height)).toBeLessThan(1)
      expect(Math.abs(after.dialog.y - before.dialog.y)).toBeLessThan(1)
      expect(Math.abs(after.input.y - before.input.y)).toBeLessThan(1)
      await expect(input).toBeFocused()
    }
    try {
      await input.pressSequentially('Ninetales', { delay: 35 })
      await expect.poll(() => searches).toEqual(['Ninetales'])
      await expect(picker.getByTestId('catalogue-card-grid').locator('article').first()).toBeVisible()
      await expect(picker.getByRole('button', { name: 'Select Ninetales for bulk add' })).toBeDisabled()
      await stationary()
      release()
      await expect(picker.getByTestId('catalogue-card-grid').locator('article')).toHaveCount(1)
      await stationary()
      gate = Promise.resolve()
      await input.fill('none')
      await expect(picker.getByText('No database cards found.', { exact: true })).toBeVisible()
      await stationary()
    } finally {
      release()
    }
  })

  test(`${kind} language changes never show the previous language and reuse recently loaded results`, async ({ page }) => {
    await fixture(page)
    const languages = []
    let release
    const gate = new Promise(resolve => { release = resolve })
    await page.route(url => url.pathname === '/api/checklists/catalogue', async route => {
      const lang = new URL(route.request().url()).searchParams.get('lang')
      languages.push(lang)
      if (lang === 'ja') await gate
      await route.fulfill({ json: { cards: [{ ...card, id: `card_${lang}`, lang, name: lang === 'ja' ? 'Japanese Ninetales' : card.name }], total: 1, page: 1 } })
    })
    await page.goto(`/${kind}/${id}`)
    await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Add Cards', exact: true })
    await expect(picker.getByRole('img', { name: 'Ninetales', exact: true })).toBeVisible()
    const englishRequests = languages.filter(lang => lang === 'en').length
    try {
      await picker.getByRole('combobox', { name: 'Card language' }).selectOption('ja')
      await expect.poll(() => languages.includes('ja')).toBe(true)
      await expect(picker.getByRole('img', { name: 'Ninetales', exact: true })).toHaveCount(0)
      release()
      await expect(picker.getByRole('img', { name: 'Japanese Ninetales', exact: true })).toBeVisible()
      await picker.getByRole('combobox', { name: 'Card language' }).selectOption('en')
      await expect(picker.getByRole('img', { name: 'Ninetales', exact: true })).toBeVisible()
      expect(languages.filter(lang => lang === 'en')).toHaveLength(englishRequests)
    } finally {
      release()
    }
  })

  test(`${kind} Add Cards keeps prices readable and controls usable at phone, tablet and desktop widths`, async ({ page }, testInfo) => {
    await fixture(page)
    await page.setViewportSize({ width: 320, height: 844 })
    await page.goto(`/${kind}/${id}`)
    await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Add Cards', exact: true })
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 1000 })
      const grid = await checkGrid(picker)
      expect(await picker.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
      await expect(grid.locator('article').first()).toContainText('EN fallback')
      await expect(grid.locator('article').first().getByTitle(longVariant, { exact: true })).toHaveCSS('text-overflow', 'ellipsis')
      await grid.locator('article').first().scrollIntoViewIfNeeded()
      if (width === 320 || width === 1280) await page.screenshot({ path: testInfo.outputPath(`${kind}-picker-${width}.png`), animations: 'disabled' })
    }
    // The width is the dialog's width, so it should not cram six desktop columns into it.
    expect(await picker.getByTestId('catalogue-card-grid').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBeLessThanOrEqual(4)
  })

  test(`${kind} variant selection fits a small phone and preserves quantity and ownership changes`, async ({ page }, testInfo) => {
    const state = await fixture(page)
    await page.setViewportSize({ width: 320, height: 844 })
    await page.goto(`/${kind}/${id}`)
    await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
    await page.getByRole('button', { name: 'View Ninetales variants', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Ninetales', exact: true })
    await expect(picker.getByRole('button', { name: 'Include Normal Holo', exact: true })).toBeVisible()
    await picker.getByRole('button', { name: 'Include Normal Holo', exact: true }).click()
    await picker.getByRole('button', { name: 'Increase Copies', exact: true }).click()
    await picker.getByRole('button', { name: 'Increase Owned copies', exact: true }).click()
    await expect(picker.getByRole('spinbutton', { name: 'Copies', exact: true })).toHaveValue('2')
    await expect(picker.getByRole('spinbutton', { name: 'Owned copies', exact: true })).toHaveValue('1')
    expect(await picker.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    const sizes = await picker.locator('.btn-ghost, .btn-primary, .quantity-input button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height))
    expect(sizes.every(height => height >= 43.5)).toBe(true)
    await expect(picker.getByTitle(longVariant, { exact: true })).toHaveCSS('text-overflow', 'ellipsis')
    await picker.getByRole('group', { name: 'Normal Holo variant', exact: true }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`${kind}-variants-320.png`), animations: 'disabled' })
    await picker.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
    await expect(picker).toHaveCount(0)
    expect(state.additions).toEqual([{ path: `/api/checklists/lists/${id}/cards`, body: { card_ids: ['card_en'], variants: [{ key: 'normal', required_quantity: 2, owned_quantity: 1 }] } }])
  })
}

for (const [kind, id] of [['binders', 1], ['decks', 2]]) {
  test(`${kind} adds a single variant immediately without opening card information`, async ({ page }) => {
    const state = await fixture(page)
    const single = { ...card, variants: [variants[0]] }
    let detailRequests = 0
    await page.route(url => url.pathname === '/api/checklists/catalogue', route => route.fulfill({ json: { cards: [single], total: 1, page: 1 } }))
    await page.route(url => url.pathname === '/api/checklists/cards/card_en', route => { detailRequests += 1; return route.fulfill({ json: single }) })
    await page.goto(`/${kind}/${id}`)
    await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
    await page.getByRole('dialog', { name: 'Add Cards', exact: true }).getByRole('button', { name: 'Ninetales: add variants', exact: true }).click()
    await expect.poll(() => state.additions.length).toBe(1)
    expect(state.additions[0]).toEqual({ path: `/api/checklists/lists/${id}/cards`, body: { card_ids: ['card_en'], variants: [{ key: 'normal', required_quantity: 1, owned_quantity: 0 }] } })
    expect(detailRequests).toBe(0)
    await expect(page.getByRole('dialog', { name: 'Ninetales', exact: true })).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'Add Cards', exact: true })).toBeVisible()
  })

  test(`${kind} Add opens a compact variant picker and the card name opens full information`, async ({ page }, testInfo) => {
    const state = await fixture(page)
    await page.goto(`/${kind}/${id}`)
    await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
    await page.getByRole('dialog', { name: 'Add Cards', exact: true }).getByRole('button', { name: 'Ninetales: add variants', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Choose Ninetales variants', exact: true })
    await expect(picker.getByRole('region', { name: 'Card information', exact: true })).toHaveCount(0)
    await picker.getByRole('button', { name: 'Include Normal Holo', exact: true }).click()
    await picker.getByRole('button', { name: 'View Ninetales card information', exact: true }).click()
    const information = page.getByRole('dialog', { name: 'Ninetales', exact: true })
    await expect(information.getByRole('region', { name: 'Card information', exact: true })).toBeVisible()
    await information.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(picker.getByRole('button', { name: 'Include Normal Holo', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(await picker.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await picker.screenshot({ path: testInfo.outputPath(`${kind}-compact-variants.png`) })
    await picker.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
    await expect(picker).toHaveCount(0)
    expect(state.additions).toEqual([{ path: `/api/checklists/lists/${id}/cards`, body: { card_ids: ['card_en'], variants: [{ key: 'normal', required_quantity: 1, owned_quantity: 0 }] } }])
  })
}

test('Graded selection and embedded search share the responsive picker grid', async ({ page }) => {
  await fixture(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/graded/3')
  await page.getByRole('button', { name: 'Add graded card', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Select Database Card', exact: true })
  await checkGrid(picker)
  await picker.getByRole('button', { name: 'Select', exact: true }).first().click()
  await expect(page.getByRole('dialog', { name: 'Add graded card', exact: true })).toBeVisible()
  await page.goto('/search')
  await checkGrid(page)
  await page.setViewportSize({ width: 1280, height: 1000 })
  await checkGrid(page)
})

test('Adding a card closes the variant window before slow catalogue refreshes finish', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/binders/1')
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  await page.getByRole('button', { name: 'View Ninetales variants', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Ninetales', exact: true })
  await picker.getByRole('button', { name: 'Include Normal Holo', exact: true }).click()
  let release
  state.refreshGate = new Promise(resolve => { release = resolve })
  try {
    await picker.getByRole('button', { name: 'Add Selected Variants', exact: true }).click()
    await expect(picker).toHaveCount(0, { timeout: 2000 })
    expect(state.additions).toHaveLength(1)
    expect(state.collectionOptions.every(value => value === 'false')).toBe(true)
  } finally {
    release()
  }
})

test('A saved binder appears immediately while the gallery refresh continues', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/binders')
  await expect(page.getByRole('heading', { name: 'My Binder', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'New Binder', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'New Binder', exact: true })
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Newly saved binder')
  let release
  state.listRefreshGate = new Promise(resolve => { release = resolve })
  try {
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(form).toHaveCount(0, { timeout: 2000 })
    await expect(page.getByRole('heading', { name: 'Newly saved binder', exact: true })).toBeVisible({ timeout: 2000 })
    expect(state.created).toBe(1)
  } finally {
    release()
  }
})


test('Desktop card metadata stays on the right and does not shift when details open', async ({ page }) => {
  await fixture(page)
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.goto('/search')
  const tile = page.getByTestId('catalogue-card-grid').locator('article').first()
  await expect(tile).toBeVisible()
  const geometry = () => tile.evaluate(element => {
    const card = element.getBoundingClientRect(), identity = element.querySelector('.card-summary-identity').getBoundingClientRect(), value = element.querySelector('.card-summary-value').getBoundingClientRect()
    return { left: card.left, width: card.width, identityRight: identity.right, valueLeft: value.left, identityTop: identity.top, valueTop: value.top }
  })
  const before = await geometry()
  expect(before.valueLeft).toBeGreaterThan(before.identityRight)
  expect(Math.abs(before.identityTop - before.valueTop)).toBeLessThan(2)
  await tile.getByRole('button', { name: 'View Ninetales variants', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Ninetales', exact: true })
  await expect(dialog).toBeVisible()
  const after = await geometry()
  expect(Math.abs(before.width - after.width)).toBeLessThan(2)
  expect(Math.abs(before.valueLeft - after.valueLeft)).toBeLessThan(2)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  const phone = await geometry()
  expect(phone.valueTop).toBeGreaterThan(phone.identityTop + 20)
})

test('Official sets can be searched and selected with mouse or keyboard and reset on language change', async ({ page }) => {
  await fixture(page)
  await page.route(url => url.pathname === '/api/checklists/collections', route => route.fulfill({ json: [
    { id: 'set_en', name: 'Obsidian Flames', lang: 'en' }, { id: 'other_en', name: 'Stellar Crown', lang: 'en' },
    { id: 'japanese_ja', name: 'Japanese Set', lang: 'ja' },
  ] }))
  const requests = []
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/checklists/catalogue') requests.push(new URL(request.url()).searchParams) })
  await page.goto('/search')
  const trigger = page.getByRole('button', { name: 'Source official set', exact: true })
  await trigger.click()
  const search = page.getByRole('combobox', { name: 'Search source official set', exact: true })
  await search.fill('stell')
  await expect(page.getByRole('option', { name: 'Stellar Crown \u00b7 EN', exact: true })).toBeVisible()
  await expect(page.getByRole('option', { name: 'Obsidian Flames \u00b7 EN', exact: true })).toHaveCount(0)
  await search.press('ArrowDown'); await search.press('Enter')
  await expect(trigger).toHaveText('Stellar Crown \u00b7 EN')
  await expect.poll(() => requests.at(-1)?.get('set_id')).toBe('other_en')
  await trigger.click(); await search.fill('nothing similar')
  await expect(page.getByText('No matching sets.', { exact: true })).toBeVisible()
  await search.press('Escape'); await expect(trigger).toBeFocused()
  await trigger.click(); await page.getByRole('option', { name: 'All official sets', exact: true }).click()
  await expect(trigger).toHaveText('All official sets')
  await page.getByRole('combobox', { name: 'Card language', exact: true }).selectOption('ja')
  await expect.poll(() => requests.at(-1)?.get('lang')).toBe('ja')
  expect(requests.at(-1)?.get('set_id')).toBeNull()
  await trigger.click()
  await expect(page.getByRole('option', { name: 'Japanese Set \u00b7 JA', exact: true })).toBeVisible()
  await expect(page.getByRole('option', { name: 'Stellar Crown \u00b7 EN', exact: true })).toHaveCount(0)
})

test('Card search offers global ascending and descending price sorting', async ({ page }) => {
  await fixture(page)
  const requests = []
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/checklists/catalogue') requests.push(new URL(request.url()).searchParams.get('sort')) })
  await page.goto('/search')
  const order = page.getByRole('combobox', { name: 'Card release order', exact: true })
  await order.selectOption('price_asc'); await expect.poll(() => requests.at(-1)).toBe('price_asc')
  await order.selectOption('price_desc'); await expect.poll(() => requests.at(-1)).toBe('price_desc')
})
