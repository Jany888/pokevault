import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const admin = { id: 1, username: 'admin', role: 'admin', must_change_password: false }
const quote = { amount: 12345.67, currency: 'EUR', bank_buy: 12300, bank_sell: 12391.34 }
const title = 'Scarlet & Violet Twilight Masquerade Master Collection'
const card = { id: 'card_en', name: 'Bulbasaur', number: '143', lang: 'en', images_small: '/api/images/card/card_en/small', images_large: '/api/images/card/card_en/large', set_id: 'set', set_ref: { id: 'set_en', name: 'Twilight Masquerade', release_date: '2024-05-24' }, price_quote: quote }
const variant = { key: 'reverse holo', name: 'Reverse Holo', is_custom: false, price: 12, price_quote: quote }
const cards = Array.from({ length: 40 }, (_, index) => ({ ...card, id: `card${index}_en`, number: String(index + 1), variants: [variant] }))
const species = { entry_id: '1', dex_id: 1, name_en: 'Bulbasaur', display_number: '#001', form: 'base', generation: 1, region: 'Kanto', owned: true, owned_cards: 1, available_printings: 40, artwork_url: '/api/pokedex/images/artwork/1.png', sprite_url: '/api/pokedex/images/sprites/1.png', preferred_card_id: cards[0].id, preferred_card: cards[0], related_forms: [] }

async function fixture(page, authenticated = true) {
  if (authenticated) await page.addInitScript(admin => { localStorage.setItem('token', 'mobile-admin'); localStorage.setItem('user', JSON.stringify(admin)) }, admin)
  const state = { writes: [] }
  const lists = ['binder', 'deck', 'graded', 'collection'].map((type, index) => ({ id: index + 1, type, name: title, description: 'A collection of favorite cards', image_url: type === 'collection' ? null : `/api/checklists/lists/${index + 1}/image`, is_public: true, required_quantity: 80, owned_quantity: 40, entry_count: 40, owned_value: 12345.67, owned_value_quote: quote, missing_value_quote: quote, currency: 'EUR', target_size: 60, format: 'Casual' }))
  const entries = cards.map((card, index) => ({ id: index + 1, card, variant: 'Reverse Holo', variant_key: 'reverse holo', required_quantity: 2, owned_quantity: 1, owned_value: 12, missing_value: 12, price: 12, price_quote: quote, currency: 'EUR' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname
    if (request.method() !== 'GET') state.writes.push(path)
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: admin })
    if (path === '/api/settings/' || path === '/api/settings/public-pricing') return route.fulfill({ json: { language: 'en', currency: 'EUR', tcgdex_sync_languages: 'en' } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/settings/contacts') return route.fulfill({ json: { email: { value: '', visible: false }, discord: { value: '', visible: false }, instagram: { value: '', visible: false } } })
    if (path === '/api/settings/public-contacts') return route.fulfill({ json: { contacts: [] } })
    if (path === '/api/settings/scanner') return route.fulfill({ json: { provider: 'gemini', model: 'gemini-flash-latest', providers: [] } })
    if (path === '/api/cart') return route.fulfill({ json: { items: [], revision: 0 } })
    if (path === '/api/cart/quote') return route.fulfill({ json: { items: [], total_quote: quote, available_quote: quote } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, jobs: { queue: [] } } })
    if (path === '/api/checklists/summary') return route.fulfill({ json: { currency: 'EUR', total_value: 12345.67, total_cards: 40, unique_cards: 40 } })
    if (path === '/api/checklists/collections/languages') return route.fulfill({ json: { languages: ['en'] } })
    if (path === '/api/checklists/collections') return route.fulfill({ json: [{ id: 'set_en', name: title, lang: 'en', checklist: lists[3] }] })
    if (path === '/api/checklists/lists') return route.fulfill({ json: lists })
    const detail = path.match(/^\/api\/checklists\/lists\/(\d+)$/)
    if (detail || path === '/api/checklists/collections/set_en') {
      const list = detail ? lists[Number(detail[1]) - 1] : lists[3]
      const rows = list.type === 'graded' ? entries.map(row => ({ ...row, quantity: 1, company: 'PSA', grade: '10', certificate: '123456', raw_price_quote: quote })) : entries
      return route.fulfill({ json: { list, entries: rows, currency: 'EUR' } })
    }
    if (path === '/api/checklists/catalogue' || path === '/api/cart/catalogue') return route.fulfill({ json: { cards: cards.slice(0, Number(url.searchParams.get('page_size') || 24)), total: 40 } })
    if (path.startsWith('/api/cart/cards/') || path.startsWith('/api/checklists/cards/')) return route.fulfill({ json: { ...card, variants: [variant], attacks: Array.from({ length: 16 }, () => ({ name: 'Vine Whip', effect: 'Card details displayed for a scrollable information dialog.' })) } })
    if (path === '/api/pokedex/visibility') return route.fulfill({ json: { is_public: true } })
    if (path === '/api/pokedex') return route.fulfill({ json: { entries: [species], summary: { total: 1, owned: 1, missing: 0 } } })
    if (path === '/api/pokedex/1') return route.fulfill({ json: species })
    if (path === '/api/cards/search' || path === '/api/pokedex/1/cards') return route.fulfill({ json: { data: cards, total_count: 40, page: 1 } })
    if (path === '/api/products/' || path.startsWith('/api/analytics/')) return route.fulfill({ json: [] })
    if (path.startsWith('/api/images/') || path.startsWith('/api/pokedex/images/') || /\/lists\/\d+\/image$/.test(path)) return route.fulfill({ contentType: 'image/jpeg', body: readFileSync(new URL('../../public/cardback.jpg', import.meta.url)) })
    return route.fulfill({ json: {} })
  })
  return state
}

async function assertFits(page, context) {
  const result = await page.evaluate(() => {
    const width = innerWidth
    const invalid = [...document.querySelectorAll('main h1, main header button, main input, main select')].filter(element => {
      if (!element.getClientRects().length || element.closest('.overflow-x-auto')) return false
      const box = element.getBoundingClientRect()
      return box.left < -1 || box.right > width + 1 || box.width < 30 && !element.matches('input[type="checkbox"], input[type="radio"]')
    }).map(element => element.textContent || element.getAttribute('aria-label'))
    return { overflow: document.documentElement.scrollWidth > width, invalid }
  })
  expect(result, context).toEqual({ overflow: false, invalid: [] })
}

test('Phone collection, binder and deck headers give titles, values and actions their own space', async ({ page }, testInfo) => {
  // Nine complete pages with forty cards each also run in mobile WebKit.
  test.setTimeout(90000)
  await fixture(page)
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    for (const path of ['/collection/set_en', '/binders/1', '/decks/2']) {
      await page.goto(path)
      const header = page.locator('header[aria-label="Checklist summary"]')
      await expect(header.getByRole('heading', { level: 1 })).toHaveText(title)
      const heading = await header.getByRole('heading', { level: 1 }).boundingBox()
      expect(heading.width, `${path} at ${width}`).toBeGreaterThan(160)
      expect(heading.height, `${path} at ${width}`).toBeLessThan(170)
      const actions = await header.locator('[aria-label="Checklist actions"]').boundingBox()
      const box = await header.boundingBox()
      expect(actions.width).toBeGreaterThan(box.width * .95)
      expect(actions.y).toBeGreaterThan(heading.y + heading.height)
      expect((await header.locator('[data-price-currency]').first().boundingBox()).width).toBeGreaterThan(70)
      await assertFits(page, `${path} at ${width}`)
      if (width === 390 && path === '/binders/1') await page.screenshot({ path: testInfo.outputPath('phone-binder-header.png'), animations: 'disabled' })
    }
  }
})

test('Main pages keep readable headings and controls on narrow phones', async ({ page }) => {
  // This audit visits every main page and the settings tabs at two widths.
  test.setTimeout(180000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await fixture(page)
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    for (const path of ['/', '/collection', '/binders', '/decks', '/graded', '/graded/3', '/search', '/pokedex', '/pokedex/1', '/cart', '/analytics', '/settings']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForLoadState('networkidle')
      await assertFits(page, `${path} at ${width}`)
      if (path === '/pokedex/1') expect((await page.getByRole('region', { name: 'Preferred Pokédex card', exact: true }).locator('[data-price-currency]').first().boundingBox()).width).toBeGreaterThan(70)
      if (path === '/settings') for (const label of ['Scanner', 'Data & Sync', 'Pricing', 'Card images']) {
        await page.getByRole('button', { name: label, exact: true }).click()
        await page.waitForLoadState('networkidle')
        await assertFits(page, `Settings ${label} at ${width}`)
      }
    }
  }
  expect(errors).toEqual([])
})

test('Preferred Pokedex tiles show complete names, metadata and unbroken currency amounts', async ({ page }, testInfo) => {
  await fixture(page)
  const name = 'Zygarde Complete Forme'
  const preferred = { ...card, name, variant: 'Reverse Holo Championship Edition', price_quote: {
    ...quote, amount: 1234567, currency: 'JPY', eur_quote: { ...quote, amount: 7654.32, currency: 'EUR' },
  } }
  await page.route(url => url.pathname === '/api/pokedex', route => route.fulfill({ json: {
    entries: [{ ...species, name_en: name, preferred_card: preferred }], summary: { total: 1, owned: 1, missing: 0 },
  } }))
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('/pokedex')
    const tile = page.locator('.pokedex-tile')
    await expect(tile.locator('h3')).toHaveText(name)
    await expect(tile.locator('h3')).toBeVisible()
    await expect(tile).toContainText('#143 · EN')
    await expect(tile.locator('time')).toHaveAttribute('dateTime', '2024-05-24')
    await expect(tile).toContainText('Preferred card')
    const issues = await tile.evaluate(element => {
      const errors = []
      const heading = element.querySelector('h3 button')
      if (heading.scrollWidth > heading.clientWidth + 1) errors.push('name clipped')
      if (element.scrollWidth > element.clientWidth + 1) errors.push('tile overflow')
      for (const amount of element.querySelectorAll('[data-price-currency] > span:first-child')) {
        const range = document.createRange()
        range.selectNodeContents(amount)
        if (range.getClientRects().length !== 1) errors.push('amount wraps')
        if (amount.scrollWidth > amount.clientWidth + 1) errors.push('amount clipped')
      }
      return errors
    })
    expect(issues, `Preferred tile at ${width}`).toEqual([])
    await assertFits(page, `Preferred tile at ${width}`)
    if ([320, 1280].includes(width)) await tile.screenshot({ path: testInfo.outputPath(`pokedex-preferred-${width}.png`), animations: 'disabled' })
  }
})

test('Image zoom consumes wheel and phone pinch/pan gestures without moving the list', async ({ page }, testInfo) => {
  const passiveErrors = []
  page.on('console', message => { if (/Unable to preventDefault|passive event listener/i.test(message.text())) passiveErrors.push(message.text()) })
  await fixture(page)
  await page.goto('/binders/1')
  const trigger = page.locator('article').nth(12).getByRole('button', { name: /Enlarge/ })
  await trigger.scrollIntoViewIfNeeded()
  const before = await page.evaluate(() => ({ y: scrollY, top: document.querySelector('article').getBoundingClientRect().top }))
  await trigger.click()
  const zoom = page.getByRole('dialog', { name: /Zoom image/ })
  await expect(zoom).toBeVisible()
  const box = await zoom.getByRole('img').boundingBox()
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const mobileWebkit = testInfo.project.use.browserName === 'webkit' && testInfo.project.use.isMobile
  if (mobileWebkit) await zoom.getByRole('img').dispatchEvent('wheel', { deltaY: -150, clientX: center.x, clientY: center.y })
  else { await page.mouse.move(center.x, center.y); await page.mouse.wheel(0, -150) }
  const scale = () => zoom.locator('[data-image-zoom-content]').evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a)
  await expect.poll(scale).toBeGreaterThan(1)
  const prevented = await zoom.getByRole('img').evaluate(img => {
    const event = new Event('touchmove', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'touches', { value: [] })
    img.dispatchEvent(event)
    return event.defaultPrevented
  })
  expect(prevented).toBe(true)
  if (testInfo.project.name === 'mobile' && !mobileWebkit) {
    const client = await page.context().newCDPSession(page)
    const points = delta => [{ x: center.x - delta, y: center.y, id: 1 }, { x: center.x + delta, y: center.y, id: 2 }]
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(25) })
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(55) })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(scale).toBeGreaterThan(2)
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...center, id: 1 }] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: center.x, y: center.y + 65, id: 1 }] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 3, y: 300, id: 1 }] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 3, y: 150, id: 1 }] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await client.detach()
  } else if (mobileWebkit) {
    await zoom.getByRole('img').evaluate((img, center) => {
      const send = (type, points) => {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'touches', { value: points.map(point => ({ clientX: point.x, clientY: point.y })) })
        img.dispatchEvent(event)
      }
      send('touchstart', [{ x: center.x - 25, y: center.y }, { x: center.x + 25, y: center.y }])
      send('touchmove', [{ x: center.x - 55, y: center.y }, { x: center.x + 55, y: center.y }])
      send('touchend', [])
    }, center)
    await expect.poll(scale).toBeGreaterThan(2)
  }
  if (mobileWebkit) await zoom.getByTestId('image-zoom-surface').dispatchEvent('wheel', { deltaY: 300, clientX: 3, clientY: 180 })
  else { await page.mouse.move(3, 180); await page.mouse.wheel(0, 300) }
  await expect(zoom).toBeVisible()
  expect(await page.evaluate(() => ({ y: scrollY, top: document.querySelector('article').getBoundingClientRect().top }))).toEqual(before)
  await zoom.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(zoom).toHaveCount(0)
  expect(await page.evaluate(() => scrollY)).toBe(before.y)
  if (mobileWebkit) await page.evaluate(() => window.scrollBy(0, 250))
  else { await page.mouse.move(180, 400); await page.mouse.wheel(0, 250) }
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before.y)
  expect(passiveErrors).toEqual([])
})

test('Closing a nested preview keeps its card sheet locked until the sheet closes', async ({ page }) => {
  await fixture(page, false)
  await page.goto('/search')
  const trigger = page.getByRole('button', { name: 'View Bulbasaur variants', exact: true }).nth(6)
  await trigger.scrollIntoViewIfNeeded()
  const before = await page.evaluate(() => scrollY)
  await trigger.click()
  const details = page.getByRole('dialog', { name: 'Bulbasaur', exact: true })
  await details.getByRole('button', { name: 'Enlarge Bulbasaur image', exact: true }).click()
  const zoom = page.getByRole('dialog', { name: /Zoom image/ })
  await zoom.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(details).toBeVisible()
  await expect(page.locator('html')).toHaveCSS('overflow-y', 'hidden')
  await expect(page.locator('body')).toHaveCSS('overflow-y', 'hidden')
  await details.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveCSS('overflow-y', 'hidden')
  expect(await page.evaluate(() => scrollY)).toBe(before)
})
