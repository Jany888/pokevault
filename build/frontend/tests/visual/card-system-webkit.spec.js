import { expect, test } from '@playwright/test'

test('WebKit loads visible compact artwork in a large list', async ({ page, browserName }) => {
  expect(browserName).toBe('webkit')

  const admin = { id: 1, username: 'admin', role: 'admin', must_change_password: false }
  await page.addInitScript(user => {
    localStorage.setItem('token', 'admin-token')
    localStorage.setItem('user', JSON.stringify(user))
  }, admin)
  await page.route('**/api/auth/mode', route => route.fulfill({ json: { multi_user: true, locked: true } }))
  await page.route('**/api/auth/me', route => route.fulfill({ json: admin }))
  await page.route('**/api/settings/', route => route.fulfill({ json: { language: 'en', currency: 'EUR' } }))
  await page.route('**/api/cart', route => route.fulfill({ json: { items: [], revision: 0, buy_percent: 100 } }))
  await page.route(url => url.pathname === '/api/settings/exchange-rate', route => route.fulfill({ json: { rate: 1 } }))

  const cardBackResponse = await page.request.get('/cardback.jpg')
  const cardBack = await cardBackResponse.body()
  let imageRequests = 0
  await page.route('**/api/images/card/**', async route => {
    imageRequests += 1
    await route.fulfill({ status: 200, contentType: 'image/jpeg', body: cardBack })
  })

  await page.goto('/__card-system')
  await expect(page.getByTestId('card-system-gallery')).toBeVisible()
  await page.getByTestId('mount-lazy-card-stress').evaluate(button => button.click())

  const stress = page.getByTestId('lazy-card-stress')
  const firstArtwork = stress.locator('.unified-card-compact-artwork').first()
  await firstArtwork.scrollIntoViewIfNeeded()
  await expect.poll(async () => firstArtwork.locator('img').evaluate(image => (
    image.complete && image.naturalWidth > 0
  ))).toBe(true)
  await expect(firstArtwork.locator('.unified-card-skeleton')).toHaveCount(0)
  await expect(page.getByTestId('lazy-card-stress-hidden').locator('img')).toHaveCount(0)
  expect(imageRequests).toBeLessThan(40)

  const lastArtwork = stress.locator('.unified-card-compact-artwork').last()
  await expect(lastArtwork.locator('img')).toHaveCount(0)
  await lastArtwork.scrollIntoViewIfNeeded()
  await expect.poll(async () => lastArtwork.locator('img').evaluate(image => (
    image.complete && image.naturalWidth > 0
  ))).toBe(true)
})
