import { expect, test } from '@playwright/test'

const password = 'browser-test-passphrase-2026'
const admin = { id: 1, username: 'Misty', role: 'admin', must_change_password: false }

async function mockFirstRun(page, { configured = false, staleSession = false } = {}) {
  const state = { configured, requests: [], failNext: false }
  if (staleSession) await page.addInitScript(user => {
    localStorage.setItem('token', 'old-database-token')
    localStorage.setItem('user', JSON.stringify(user))
  }, admin)
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true,
      setup_required: !state.configured, setup_username: 'owner' } })
    if (path === '/api/auth/setup') {
      state.requests.push(request.postDataJSON())
      if (state.configured) return route.fulfill({ status: 409, json: { detail: 'Administrator setup is already complete. Sign in.' } })
      if (state.failNext) {
        state.failNext = false
        return route.fulfill({ status: 503, json: { detail: 'Setup request could not be completed. Try again.' } })
      }
      state.configured = true
      return route.fulfill({ status: 201, json: { access_token: 'new-admin-token', user: admin } })
    }
    if (path === '/api/auth/me') return route.fulfill(state.configured && request.headers().authorization === 'Bearer new-admin-token'
      ? { json: admin } : { status: 401, json: { detail: 'Not authenticated' } })
    if (path === '/api/settings/' || path === '/api/settings/public-pricing') return route.fulfill({ json: { language: 'en', currency: 'EUR', trainer_name: admin.username } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/checklists/summary') return route.fulfill({ json: { total_cards: 0, unique_cards: 0, total_value: 0, collections_value: 0, binders_value: 0, decks_value: 0 } })
    if (path === '/api/checklists/collections') return route.fulfill({ json: [] })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, jobs: { queue: [], active: null } } })
    return route.fulfill({ json: {} })
  })
  return state
}

async function fillSetup(page) {
  await page.getByRole('textbox', { name: 'Username', exact: true }).fill('Misty')
  await page.getByLabel('Admin password', { exact: true }).fill(password)
  await page.getByLabel('Confirm password', { exact: true }).fill(password)
}

test('First startup chooses and confirms an administrator password and signs in', async ({ page }) => {
  const state = await mockFirstRun(page)
  await page.goto('/')
  await expect(page).toHaveURL('/setup')
  await expect(page.getByRole('heading', { name: 'Set up your administrator' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Username', exact: true })).toHaveValue('owner')
  const submit = page.getByRole('button', { name: 'Create administrator', exact: true })
  await expect(submit).toBeDisabled()
  await page.getByLabel('Admin password', { exact: true }).fill(password)
  await page.getByLabel('Confirm password', { exact: true }).fill('different-passphrase')
  await expect(page.getByText('Passwords do not match.', { exact: true })).toBeVisible()
  await expect(submit).toBeDisabled()
  expect(state.requests).toEqual([])
  await fillSetup(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await submit.click()
  await expect(page).toHaveURL('/')
  await expect(page.getByRole('heading', { name: 'Hello, Misty!', exact: true })).toBeVisible()
  expect(state.requests).toEqual([{ username: 'Misty', password, confirm_password: password }])
  expect(await page.evaluate(secret => JSON.stringify(localStorage).includes(secret), password)).toBe(false)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Hello, Misty!', exact: true })).toBeVisible()
  await page.goto('/setup')
  await expect(page).toHaveURL('/')
  expect(state.requests).toHaveLength(1)
})

test('First startup ignores an old stored session and protects direct admin routes', async ({ page }) => {
  await mockFirstRun(page, { staleSession: true })
  await page.goto('/settings')
  await expect(page).toHaveURL('/setup')
  await expect(page.getByRole('heading', { name: 'Set up your administrator' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
  await page.goto('/login')
  await expect(page).toHaveURL('/setup')
})

test('First startup recovers from a failed setup request without saving credentials', async ({ page }) => {
  const state = await mockFirstRun(page)
  state.failNext = true
  await page.goto('/setup')
  await fillSetup(page)
  await page.getByRole('button', { name: 'Create administrator', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Setup request could not be completed. Try again.')
  expect(state.configured).toBe(false)
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
  await page.getByRole('button', { name: 'Create administrator', exact: true }).click()
  await expect(page).toHaveURL('/')
  expect(state.requests).toHaveLength(2)
})

test('First startup closes safely if another tab has already configured the administrator', async ({ page }) => {
  const state = await mockFirstRun(page)
  await page.goto('/setup')
  await fillSetup(page)
  state.configured = true
  await page.getByRole('button', { name: 'Create administrator', exact: true }).click()
  await expect(page).toHaveURL('/login')
  await expect(page.getByRole('heading', { name: 'Login', exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
})

test('Existing installations offer login and cannot reopen first-startup setup', async ({ page }) => {
  const state = await mockFirstRun(page, { configured: true })
  await page.goto('/setup')
  await expect(page).toHaveURL('/login')
  await expect(page.getByRole('heading', { name: 'Login', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create administrator', exact: true })).toHaveCount(0)
  expect(state.requests).toEqual([])
})
