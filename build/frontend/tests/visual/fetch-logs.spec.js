import { expect, test } from '@playwright/test'

const admin = { id: 1, username: 'admin', role: 'admin', must_change_password: false }

async function mockFetchLogs(page, { guest = false } = {}) {
  if (!guest) await page.addInitScript(user => {
    localStorage.setItem('token', 'admin-token')
    localStorage.setItem('user', JSON.stringify(user))
  }, admin)
  const state = {
    events: [
      { id: 'blocked-403', time: '2026-11-17T10:00:00+00:00', source: 'tcgdex', method: 'GET', url: 'https://api.tcgdex.net/v2/en/cards/example', status: 403, error_type: 'HTTPError', elapsed_ms: 20, request_id: 'edge-123' },
      { id: 'missing-404', time: '2026-11-17T09:00:00+00:00', source: 'tcgdex-image', method: 'GET', url: 'https://assets.tcgdex.net/en/test/card/high.webp', status: 404, error_type: 'HTTPError', elapsed_ms: 30, request_id: null },
      { id: 'timeout', time: '2026-11-17T08:00:00+00:00', source: 'custom-image', method: 'GET', url: 'https://example.com/[path-redacted]', status: null, error_type: 'ReadTimeout', elapsed_ms: 10000, request_id: null },
    ],
    logRequests: [],
  }
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true } })
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: admin })
    if (url.pathname === '/api/settings/') return route.fulfill({ json: { language: 'en', currency: 'EUR' } })
    if (url.pathname === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (url.pathname === '/api/checklists/summary') return route.fulfill({ json: { total_value: 0, collections_value: 0, binders_value: 0, total_cards: 0 } })
    if (url.pathname.startsWith('/api/settings/fetch-log')) state.logRequests.push(request.method())
    if (url.pathname === '/api/settings/debug-log') return route.fulfill({ contentType: 'text/plain', body: 'Application debug test log' })
    if (url.pathname === '/api/settings/fetch-log/download') return route.fulfill({ contentType: 'application/x-ndjson', body: state.events.map(event => JSON.stringify(event)).join('\n') })
    if (url.pathname === '/api/settings/fetch-log') {
      if (request.method() === 'DELETE') {
        state.events = []
        return route.fulfill({ json: { deleted: true } })
      }
      const status = url.searchParams.get('status')
      return route.fulfill({ json: { persistent: true, events: state.events.filter(event => !status || event.status === Number(status)) } })
    }
    return route.fulfill({ json: {} })
  })
  return state
}

test('admin can open Fetch Logs directly from Home and filter 403 failures', async ({ page }) => {
  await mockFetchLogs(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Fetch Logs', exact: true }).click()
  await expect(page).toHaveURL('/fetch-logs')
  await expect(page.getByRole('heading', { name: 'Fetch Logs', exact: true })).toBeVisible()
  await expect(page.getByRole('article', { name: 'Fetch failure blocked-403', exact: true })).toBeVisible()
  await page.getByRole('combobox', { name: 'Fetch HTTP status', exact: true }).selectOption('403')
  await expect(page.getByRole('article', { name: 'Fetch failure missing-404', exact: true })).toHaveCount(0)
  await expect(page.getByRole('article', { name: 'Fetch failure blocked-403', exact: true })).toContainText('edge-123')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('admin can download and explicitly clear retained diagnostics', async ({ page }) => {
  const state = await mockFetchLogs(page)
  await page.goto('/fetch-logs')
  await expect(page.getByRole('article')).toHaveCount(3)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download fetch logs', exact: true }).click(),
  ])
  expect(download.suggestedFilename()).toBe('fetch-failures.jsonl')
  await page.getByRole('button', { name: 'Clear fetch logs', exact: true }).click()
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(page.getByText('No matching fetch failures.', { exact: true })).toBeVisible()
  expect(state.events).toEqual([])
})

test('guest cannot open private fetch diagnostics', async ({ page }) => {
  const state = await mockFetchLogs(page, { guest: true })
  await page.goto('/fetch-logs')
  await expect(page).toHaveURL('/login')
  await expect(page.getByRole('heading', { name: 'Login', exact: true })).toBeVisible()
  expect(state.logRequests).toEqual([])
})

test('Cloudflare challenges show an actionable diagnosis and remain searchable', async ({ page }) => {
  const state = await mockFetchLogs(page)
  Object.assign(state.events[0], { source: 'pricecharting-prices', error_type: 'CloudflareChallenge',
    failure_reason: 'cloudflare_challenge', retry_after_seconds: 7200 })
  await page.goto('/fetch-logs')
  const event = page.getByRole('article', { name: 'Fetch failure blocked-403', exact: true })
  await expect(event).toContainText('Cloudflare browser verification blocked this request.')
  await expect(event).toContainText('7200 seconds')
  await page.getByRole('textbox', { name: 'Search fetch logs' }).fill('browser verification')
  await expect(page.getByRole('article')).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})


test('application debug logs are downloadable separately from JSON fetch failures', async ({ page }) => {
  await mockFetchLogs(page)
  await page.goto('/fetch-logs')
  await expect(page.getByText(/Persistent files:/)).toContainText('data/logs/pokevault-debug.log')
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download application debug log', exact: true }).click()])
  expect(download.suggestedFilename()).toBe('pokevault-debug.log')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
