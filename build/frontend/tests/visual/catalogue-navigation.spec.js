import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const admin = { id: 1, username: 'admin', role: 'admin', must_change_password: false }
const quote = { amount: 12, currency: 'EUR', bank_buy: 12, bank_sell: 12, price_provider: 'TCGCollector' }
const variant = { key: 'normal', name: 'Normal', is_custom: false, price: 12, price_quote: quote }
const card = { id: 'bulbasaur_en', name: 'Bulbasaur', number: '143', lang: 'en', set_id: 'stellar', images_small: '/api/images/test.png',
  set_ref: { id: 'stellar_en', name: 'Stellar Crown', release_date: '2024-09-13' }, variants: [variant], price_quote: quote }
const species = { entry_id: '1', dex_id: 1, display_number: '#001', name_en: 'Bulbasaur', generation: 1, region: 'Kanto', form: 'base',
  artwork_url: '/api/images/test.png', sprite_url: '/api/images/test.png', owned: true, ownership_override: true, owned_cards: 1, available_printings: 1, preferred_card_id: card.id, preferred_card: card, related_forms: [] }

async function fixture(page, { authenticated = false, published = false, summaryFails = false } = {}) {
  const state = { published, requests: [], writes: [], catalogue: [], failPage: null }
  if (authenticated) await page.addInitScript(user => { localStorage.setItem('token', 'navigation-admin'); localStorage.setItem('user', JSON.stringify(user)) }, admin)
  const lists = ['binder', 'deck', 'graded'].map((type, index) => ({ id: index + 1, type, name: `${type} showcase`, description: 'A compact saved list with a custom cover', is_public: type !== 'deck',
    image_url: `/api/checklists/lists/${index + 1}/image`, entry_count: 1, required_quantity: 1, owned_quantity: 1, owned_value: 12, owned_value_quote: quote, target_size: 60, format: 'Casual' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname
    state.requests.push(path)
    if (request.method() !== 'GET') state.writes.push(path)
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: admin })
    if (path === '/api/settings/' || path === '/api/settings/public-pricing') return route.fulfill({ json: { language: 'en', currency: 'EUR' } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/settings/scanner') return route.fulfill({ json: { provider: 'gemini', model: 'flash', providers: [] } })
    if (path === '/api/cart') return route.fulfill({ json: { items: [], revision: 0 } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, jobs: { queue: [] } } })
    if (path === '/api/checklists/summary') return route.fulfill(summaryFails ? { status: 503, json: {} } : { json: { total_value: 12, unique_cards: 1, total_cards: 1 } })
    if (path === '/api/checklists/collections/languages') return route.fulfill({ json: { languages: ['en', 'ja'] } })
    if (path === '/api/checklists/collections') return route.fulfill({ json: [card.set_ref] })
    if (path === '/api/cart/catalogue' || path === '/api/checklists/catalogue') {
      const size = Number(url.searchParams.get('page_size') || 24), current = Number(url.searchParams.get('page') || 1)
      state.catalogue.push({ size, page: current })
      if (current === state.failPage) return route.fulfill({ status: 500, json: { detail: 'Test page unavailable' } })
      const cards = Array.from({ length: 91 }, (_, index) => ({ ...card, id: `${index}_en`, name: `Card ${index + 1}`, number: String(index + 1) }))
      return route.fulfill({ json: { cards: cards.slice((current - 1) * size, current * size), total: cards.length, page: current, page_size: size } })
    }
    if (path === '/api/checklists/lists') return route.fulfill({ json: lists.filter(list => authenticated || list.is_public) })
    if (/^\/api\/checklists\/lists\/\d+\/image$/.test(path) || path.startsWith('/api/images/')) return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) })
    if (path === '/api/pokedex/visibility') {
      if (request.method() === 'PUT') state.published = request.postDataJSON().is_public
      return route.fulfill({ json: { is_public: state.published } })
    }
    if (path.startsWith('/api/pokedex')) {
      if (!authenticated && !state.published) return route.fulfill({ status: 404, json: { detail: 'Hidden' } })
      if (path.endsWith('/cards')) return route.fulfill({ json: { data: [card], total_count: 1, page: 1 } })
      return route.fulfill({ json: path === '/api/pokedex' ? { entries: [species], summary: { total: 1, owned: 1, missing: 0 } } : species })
    }
    if (path.startsWith('/api/cart/cards/')) {
      const id = decodeURIComponent(path.split('/').at(-1)), number = Number(id.split('_')[0]) + 1
      if (id === card.id) return route.fulfill({ json: card })
      return route.fulfill({ json: { ...card, id, name: `Card ${number}`, number: String(number) } })
    }
    return route.fulfill({ json: {} })
  })
  return state
}

test('Card Search has collection navigation and fills rows on both pages', async ({ page }, testInfo) => {
  const state = await fixture(page)
  await page.goto('/search')
  await expect(page.getByRole('button', { name: 'Binders', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Graded Collection', exact: true })).toBeAttached()
  const columns = testInfo.project.name === 'mobile' ? 2 : 6, size = columns * 6
  await expect(page.locator('article')).toHaveCount(size)
  expect(state.catalogue.at(-1).size).toBe(size)
  const boxes = await page.locator('article').evaluateAll(items => items.map(item => ({ x: item.offsetLeft, y: item.offsetTop })))
  expect(boxes.filter(box => box.y === boxes[0].y)).toHaveLength(columns)
  const top = page.getByRole('navigation', { name: 'Card search pagination top', exact: true })
  const bottom = page.getByRole('navigation', { name: 'Card search pagination bottom', exact: true })
  await top.getByRole('button', { name: 'Next page (top)', exact: true }).click()
  await expect.poll(() => state.catalogue.at(-1).page).toBe(2)
  await expect(top).toContainText(`2 / ${Math.ceil(91 / size)}`)
  await expect(bottom).toContainText(`2 / ${Math.ceil(91 / size)}`)
  await expect(page.locator('article')).toHaveCount(size)
  await bottom.getByRole('button', { name: 'Previous page', exact: true }).click()
  await expect(top).toContainText(`1 / ${Math.ceil(91 / size)}`)
  await expect(page.getByRole('button', { name: 'View Card 1 variants', exact: true })).toBeAttached()
  for (let current = 1; current < Math.ceil(91 / size); current++) {
    await bottom.getByRole('button', { name: 'Next page', exact: true }).click()
    await expect(top).toContainText(`${current + 1} / ${Math.ceil(91 / size)}`)
  }
  await expect(page.locator('article')).toHaveCount(91 % size)
  await expect(top.getByRole('button', { name: 'Next page (top)', exact: true })).toBeDisabled()
  await expect(bottom.getByRole('button', { name: 'Next page', exact: true })).toBeDisabled()
  expect(state.writes).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('Admin Search includes Decks and adapts page sizes when the viewport changes', async ({ page }) => {
  const state = await fixture(page, { authenticated: true })
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.goto('/search')
  await expect(page.getByRole('button', { name: 'Decks', exact: true })).toBeAttached()
  const grid = page.getByTestId('catalogue-card-grid')
  await expect(grid).toBeVisible()
  const size = await grid.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length * 6)
  await expect(page.locator('article')).toHaveCount(size)
  expect(size).toBeLessThan(42)
  await page.getByRole('button', { name: 'Next page (top)', exact: true }).click()
  await expect.poll(() => state.catalogue.at(-1).page).toBe(2)
  await page.setViewportSize({ width: 1536, height: 1000 })
  await expect(page.locator('article')).toHaveCount(42)
  await expect.poll(() => state.catalogue.at(-1)).toEqual({ size: 42, page: 1 })
})

test('Saved list covers are compact for binders, decks, and graded collections', async ({ page }, testInfo) => {
  await fixture(page, { authenticated: true })
  for (const route of ['/binders', '/decks', '/graded']) {
    await page.goto(route)
    await expect(page.locator('article.saved-list-tile')).toHaveCount(1)
    const cover = page.locator('.saved-list-cover'), tile = page.locator('.saved-list-tile')
    await expect(cover.locator('img')).toBeVisible()
    const coverBox = await cover.boundingBox(), tileBox = await tile.boundingBox()
    expect(coverBox.width).toBe(testInfo.project.name === 'mobile' ? 64 : 80)
    expect(coverBox.height).toBe(coverBox.width)
    expect(tileBox.height).toBeLessThan(260)
    if (route === '/binders') await page.screenshot({ path: testInfo.outputPath('compact-saved-list.png'), animations: 'disabled' })
  }
})

test('Guest Home keeps Graded Collection visible when portfolio pricing fails', async ({ page }) => {
  await fixture(page, { summaryFails: true })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Home navigation', exact: true }).getByRole('button', { name: 'Graded Collection', exact: true }).click()
  await expect(page).toHaveURL('/graded')
  await expect(page.getByRole('heading', { name: 'graded showcase', exact: true })).toBeVisible()
})

test('The admin can publish and hide the Pokédex from Home and its page', async ({ page }) => {
  const state = await fixture(page, { authenticated: true })
  await page.goto('/')
  await page.getByRole('button', { name: 'Show Pokédex to guests', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Hide Pokédex from guests', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(state.published).toBe(true)
  await page.getByRole('navigation', { name: 'Home navigation', exact: true }).getByRole('button', { name: 'Pokedex', exact: true }).click()
  await page.getByRole('button', { name: 'Hide Pokédex from guests', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Show Pokédex to guests', exact: true })).toBeVisible()
  expect(state.published).toBe(false)
  expect(state.writes).toEqual(['/api/pokedex/visibility', '/api/pokedex/visibility'])
})

test('Published Pokédex is available to guests with read-only card details and zoom', async ({ page }) => {
  const state = await fixture(page, { published: true })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Home navigation', exact: true }).getByRole('button', { name: 'Pokedex', exact: true }).click()
  await page.getByRole('button', { name: '#001 Bulbasaur, Owned', exact: true }).click()
  await expect(page).toHaveURL(/\/pokedex\/1/)
  await expect(page.getByText('Owned in English Pokédex', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /as preferred|Clear preferred|Hide Pokédex/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Card details', exact: true }).first().click()
  const details = page.getByRole('dialog', { name: 'Bulbasaur', exact: true })
  await expect(details).toContainText('Stellar Crown')
  await details.getByRole('button', { name: 'Enlarge Bulbasaur image', exact: true }).click()
  await expect(page.getByRole('dialog', { name: /Zoom image/ })).toBeVisible()
  expect(state.requests).toContain('/api/pokedex/1/cards')
  expect(state.requests).not.toContain('/api/cards/search')
  expect(state.writes).toEqual([])
})

test('Graded price review pagination stays synchronized above and below the results', async ({ page }) => {
  await fixture(page, { authenticated: true })
  await page.route(url => url.pathname === '/api/pricecharting/reviews', route => {
    const current = Number(new URL(route.request().url()).searchParams.get('page') || 1)
    return route.fulfill({ json: { items: [{ card, variant_key: `normal-${current}`, variant: `Normal page ${current}`, reason: 'Check the exact product' }], total: 41, page: current, page_size: 20 } })
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Pricing', exact: true }).click()
  const top = page.getByRole('navigation', { name: 'Graded price review pagination top', exact: true })
  const bottom = page.getByRole('navigation', { name: 'Graded price review pagination bottom', exact: true })
  await expect(top).toContainText('1 / 3')
  await top.getByRole('button', { name: 'Next price review page (top)', exact: true }).click()
  await expect(bottom).toContainText('2 / 3')
  await expect(page.getByText('Normal page 2', { exact: true })).toBeVisible()
  await bottom.getByRole('button', { name: 'Previous price review page', exact: true }).click()
  await expect(top).toContainText('1 / 3')
  await expect(page.getByText('Normal page 1', { exact: true })).toBeVisible()
})

test('A hidden Pokédex stays out of guest navigation and blocks direct links', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Home navigation', exact: true }).getByRole('button', { name: 'Pokedex', exact: true })).toHaveCount(0)
  await page.goto('/pokedex/1?lang=en')
  await expect(page.getByRole('alert')).toHaveText('This Pokédex is not currently published.')
  expect(state.requests).not.toContain('/api/pokedex/1')
  expect(state.requests).not.toContain('/api/pokedex/1/cards')
})


test('Card details continue through search pages and retain the active result order', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/search')
  const last = page.getByRole('button', { name: /^View Card \d+ variants$/ }).last()
  await expect(last).toBeVisible()
  const size = state.catalogue.at(-1).size
  await last.click()
  let dialog = page.getByRole('dialog', { name: `Card ${size}`, exact: true })
  await expect(dialog.getByRole('navigation', { name: 'Card detail navigation' })).toContainText(`${size} / 91`)
  await dialog.getByRole('button', { name: 'Next card', exact: true }).click()
  dialog = page.getByRole('dialog', { name: `Card ${size + 1}`, exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('navigation', { name: 'Card detail navigation' })).toContainText(`${size + 1} / 91`)
  await dialog.getByRole('button', { name: 'Previous card', exact: true }).click()
  dialog = page.getByRole('dialog', { name: `Card ${size}`, exact: true })
  await expect(dialog).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Card search pagination top', exact: true })).toContainText('1 /')
  expect(state.writes).toEqual([])
})

test('A failed search page keeps the current detail open and allows retry', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/search')
  const last = page.getByRole('button', { name: /^View Card \d+ variants$/ }).last()
  await expect(last).toBeVisible()
  const size = state.catalogue.at(-1).size
  await last.click()
  state.failPage = 2
  const dialog = page.getByRole('dialog', { name: `Card ${size}`, exact: true })
  await dialog.getByRole('button', { name: 'Next card', exact: true }).click()
  await expect(page.getByText('Could not load the next cards. Your current card is still open.', { exact: true })).toBeVisible({ timeout: 20000 })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Next card', exact: true })).toBeEnabled()
  state.failPage = null
  await dialog.getByRole('button', { name: 'Next card', exact: true }).click()
  await expect(page.getByRole('dialog', { name: `Card ${size + 1}`, exact: true })).toBeVisible()
})
