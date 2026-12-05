import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const user = { id: 1, username: 'admin', role: 'admin', must_change_password: false }
const quote = { amount: 2, currency: 'EUR', source_amount: 2.2, source_currency: 'USD', bank_buy: 2, bank_sell: 2, price_provider: 'TCGCollector' }
const card = { id: 'card_en', name: 'Ninetales', number: '8', lang: 'en', set_id: 'dragon', set_ref: { id: 'dragon_en', name: 'Dragon Frontiers', release_date: '2006-11-08' } }
const normalize = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

async function fixture(page, admin = false) {
  if (admin) await page.addInitScript(user => { localStorage.setItem('token', 'search-admin'); localStorage.setItem('user', JSON.stringify(user)) }, user)
  const lists = Array.from({ length: 36 }, (_, index) => ({ id: index + 1, type: 'binder', name: index === 0 ? 'Cozy binder' : index === 1 ? 'Water favorites' : `Binder ${String(index).padStart(2, '0')}`,
    description: index === 0 ? 'Cards to trade' : '', color: '#9575cd', is_public: true, required_quantity: 10, owned_quantity: 2, entry_count: 10, owned_value: 4, currency: 'EUR', created_at: '2026-11-01',
    contents: index === 0 ? 'Pokégear Stellar Crown en reverse' : index === 1 ? 'Squirtle Base Set en' : index === 31 ? 'Ninetales Dragon Frontiers #8 en reverse holo' : 'Other card' }))
  const records = Array.from({ length: 45 }, (_, index) => ({ variant_id: index + 1, variant_key: 'reverse holo', variant: 'Reverse Holo', status: 'review', set_id: index === 44 ? 'dragon_en' : 'other_en',
    card: index === 44 ? card : { ...card, id: `other${index}_en`, name: `Other card ${index}`, number: String(index + 1), set_ref: { id: 'other_en', name: 'Other set' } }, reason: 'Check image matching', price_quote: quote }))
  const state = { listQueries: [], reviewQueries: [], writes: [] }
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname
    if (request.method() !== 'GET') state.writes.push(path)
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: user })
    if (path === '/api/settings/' || path === '/api/settings/public-pricing') return route.fulfill({ json: { language: 'en', currency: 'EUR' } })
    if (path === '/api/settings/scanner') return route.fulfill({ json: { provider: 'gemini', model: 'flash', providers: [] } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/settings/currencies') return route.fulfill({ json: { currencies: [{ code: 'EUR', symbol: '€', name: 'Euro' }] } })
    if (path === '/api/cart') return route.fulfill({ json: { items: [], revision: 0 } })
    if (path === '/api/checklists/summary') return route.fulfill({ json: { total_cards: 2, unique_cards: 1, total_value: 4 } })
    if (path === '/api/checklists/lists') {
      const q = url.searchParams.get('q') || ''
      state.listQueries.push(q)
      return route.fulfill({ json: lists.filter(list => normalize(q).split(/\s+/).every(term => normalize(`${list.name} ${list.description} ${list.contents}`).includes(term))) })
    }
    if (path === '/api/checklists/lists/1') return route.fulfill({ json: { list: { ...lists[0], required_quantity: 70, owned_quantity: 0 }, currency: 'EUR',
      entries: Array.from({ length: 70 }, (_, index) => ({ id: index + 1, card: { ...card, id: `detail${index}_en`, name: `Card ${index}`, number: String(index + 1) }, variant: 'Normal', variant_key: 'normal', required_quantity: 1, owned_quantity: 0, price_quote: quote })) } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, jobs: { queue: [] } } })
    if (path === '/api/variant-artwork/options') return route.fulfill({ json: { languages: ['en', 'ja', 'zh-cn'], sets: [{ id: 'dragon_en', name: 'Dragon Frontiers', lang: 'en' }, { id: 'other_en', name: 'Other set', lang: 'en' }] } })
    if (path === '/api/variant-artwork/reviews') {
      const q = url.searchParams.get('q') || '', set = url.searchParams.get('set_id'), page = Number(url.searchParams.get('page') || 1), status = url.searchParams.get('status') || 'review', lang = url.searchParams.get('lang') || 'all'
      state.reviewQueries.push({ q, page, set, status, lang })
      const matched = records.filter(record => (lang === 'all' || record.card.lang === lang) && (!set || record.set_id === set) && normalize(q).split(/\s+/).every(term => normalize(`${record.card.name} ${record.card.number} ${record.card.lang} ${record.card.set_ref.name} ${record.variant}`).includes(term)))
      const filtered = matched.filter(item => status === 'all' || item.status === status)
      return route.fulfill({ json: { items: filtered.slice((page - 1) * 20, page * 20), total: filtered.length, page, page_size: 20, counts: { review: matched.length } } })
    }
    if (path.startsWith('/api/images/')) return route.fulfill({ contentType: 'image/svg+xml', body: readFileSync(new URL('../../public/pokeball.svg', import.meta.url)) })
    return route.fulfill({ json: {} })
  })
  return state
}

async function scrollToBottom(page) {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(page.getByRole('button', { name: 'Back to top', exact: true })).toBeVisible()
}

test('Floating controls stay in the viewport, follow the theme and return through page history', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('theme', 'dragon'))
  const state = await fixture(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Home navigation' }).getByRole('button', { name: 'Binders', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(36)
  await scrollToBottom(page)
  const controls = page.getByRole('navigation', { name: 'Page navigation', exact: true })
  await expect(controls.getByRole('button', { name: 'Go back to previous page', exact: true })).toBeVisible()
  const top = controls.getByRole('button', { name: 'Back to top', exact: true })
  const box = await top.boundingBox(), viewport = page.viewportSize()
  expect(viewport.width - box.x - box.width).toBeLessThanOrEqual(24)
  expect(viewport.height - box.y - box.height).toBeLessThanOrEqual(32)
  expect(await page.locator('html').getAttribute('data-theme')).toBe('dragon')
  await page.screenshot({ path: testInfo.outputPath('floating-controls-dragon.png'), animations: 'disabled' })
  await top.click()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await expect(page.getByRole('heading', { name: 'Binders', exact: true })).toBeFocused()
  await scrollToBottom(page)
  await controls.getByRole('button', { name: 'Go back to previous page', exact: true }).click()
  await expect(page).toHaveURL('/')
  expect(state.writes).toEqual([])
})

test('Floating Back on a directly opened binder returns to Binders', async ({ page }) => {
  await fixture(page)
  await page.goto('/binders/1')
  await expect(page.locator('article')).toHaveCount(70)
  await scrollToBottom(page)
  await page.getByRole('button', { name: 'Go back to previous page', exact: true }).click()
  await expect(page).toHaveURL('/binders')
})

test('Binder search matches a list name or a contained card and keeps its URL filter on return', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/binders')
  const search = page.getByRole('searchbox', { name: 'Search binders', exact: true })
  await search.fill('Ninetales Dragon')
  await expect(page.locator('article')).toHaveCount(1)
  await expect(page.locator('article')).toContainText('Binder 31')
  expect(state.listQueries).toContain('Ninetales Dragon')
  await page.reload()
  await expect(search).toHaveValue('Ninetales Dragon')
  await expect(page.locator('article')).toHaveCount(1)
  await search.fill('Cozy')
  await expect(page.locator('article')).toHaveCount(1)
  await page.locator('article').getByRole('button').first().click()
  await expect(page).toHaveURL('/binders/1')
  await expect(page.locator('article')).toHaveCount(70)
  await scrollToBottom(page)
  await page.getByRole('button', { name: 'Go back to previous page', exact: true }).click()
  await expect(search).toHaveValue('Cozy')
  await page.getByRole('button', { name: 'Clear list search', exact: true }).click()
  await expect(page.locator('article')).toHaveCount(36)
  await search.fill('Nothing matches this')
  await expect(page.getByText('No binders match your search.', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect(state.writes).toEqual([])
})

test('Image review searches all pages and resets pagination while combining collection filters', async ({ page }, testInfo) => {
  const state = await fixture(page, true)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Card images', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Variant artwork controls', exact: true })
  await expect(panel.locator('article')).toHaveCount(20)
  await expect(panel.getByRole('navigation', { name: 'Image review pagination bottom', exact: true })).toContainText('1 / 3')
  await panel.getByRole('button', { name: 'Next image review page (top)', exact: true }).click()
  await expect.poll(() => state.reviewQueries.at(-1)?.page).toBe(2)
  await expect(panel.getByRole('navigation', { name: 'Image review pagination bottom', exact: true })).toContainText('2 / 3')
  await panel.getByRole('searchbox', { name: 'Search image review', exact: true }).fill('Ninetales')
  await expect(panel.locator('article')).toHaveCount(1)
  await expect(panel.locator('article')).toContainText('Ninetales')
  expect(state.reviewQueries.at(-1)).toMatchObject({ q: 'Ninetales', page: 1 })
  await expect(panel.getByRole('button', { name: 'Next image review page', exact: true })).toBeDisabled()
  await panel.getByRole('combobox', { name: 'Image review collection', exact: true }).selectOption('other_en')
  await expect(panel.getByText('No card variants match your search and filters.', { exact: true })).toBeVisible()
  await panel.getByRole('combobox', { name: 'Image review collection', exact: true }).selectOption('dragon_en')
  await expect(panel.locator('article')).toHaveCount(1)
  await panel.getByRole('searchbox', { name: 'Search image review', exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('image-review-search.png'), animations: 'disabled' })
  await panel.getByRole('button', { name: 'Clear image review search', exact: true }).click()
  expect(state.writes).toEqual([])
})

test('Image review language is separate from browsing and resets review pagination', async ({ page }) => {
  const state = await fixture(page, true)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Card images', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Variant artwork controls', exact: true })
  await panel.getByRole('button', { name: 'Next image review page (top)', exact: true }).click()
  await expect.poll(() => state.reviewQueries.at(-1)?.page).toBe(2)
  const language = panel.getByRole('combobox', { name: 'Image review language', exact: true })
  await expect(language.getByRole('option', { name: 'Chinese Simplified', exact: true })).toHaveCount(1)
  await language.selectOption('ja')
  await expect.poll(() => state.reviewQueries.at(-1)).toMatchObject({ lang: 'ja', page: 1 })
  await expect(panel.locator('article')).toHaveCount(0)
  await language.selectOption('en')
  await expect(panel.locator('article')).toHaveCount(20)
  await expect.poll(() => state.reviewQueries.at(-1)).toMatchObject({ lang: 'en', page: 1 })
  expect(state.writes).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
