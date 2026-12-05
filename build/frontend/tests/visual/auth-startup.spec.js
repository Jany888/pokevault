import { expect, test } from '@playwright/test'

const admin = {
  id: 1,
  username: 'admin',
  role: 'admin',
  avatar_id: null,
  must_change_password: false,
}

async function mockAppApi(page, authHandler) {
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url())

    if (url.pathname === '/api/auth/mode' || url.pathname === '/api/auth/me') {
      return authHandler(route, url.pathname)
    }
    if (url.pathname === '/api/settings/') {
      return route.fulfill({ json: { language: 'en', currency: 'EUR' } })
    }
    if (url.pathname === '/api/settings/scanner') {
      return route.fulfill({ json: { provider: 'gemini', model: 'flash', providers: [] } })
    }
    if (url.pathname === '/api/guest/collection') {
      return route.fulfill({ json: {
        total_cards: 1, unique_cards: 1, total_value: 5,
        items: [{ id: 0, quantity: 1, variant: 'Normal', lang: 'en', card: {
          id: 'guest-pikachu', name: 'Pikachu', rarity: 'Common', lang: 'en',
          number: '25', set_ref: { name: 'Base Set' }, price_trend: 5,
        } }],
      } })
    }
    if (url.pathname === '/api/checklists/collections') {
      return route.fulfill({ json: [{ id: 'base_en', name: 'Base Set', lang: 'en', total: 102, checklist: null }] })
    }
    if (url.pathname === '/api/checklists/collections/languages') {
      return route.fulfill({ json: { languages: ['en'] } })
    }
    if (url.pathname === '/api/checklists/summary') {
      return route.fulfill({ json: { total_cards: 1, total_value: 5, collections_value: 5, binders_value: 0 } })
    }
    if (url.pathname === '/api/settings/exchange-rate') {
      return route.fulfill({ json: { rate: 1 } })
    }
    if (url.pathname === '/api/dashboard/') {
      return route.fulfill({ json: { recent_additions: [], top_cards: [] } })
    }
    if (url.pathname === '/api/sync/status') {
      return route.fulfill({ json: { is_running: false, is_price_sync_running: false } })
    }
    if (url.pathname === '/api/cards/recognize/jobs') {
      return route.fulfill({ json: { jobs: [] } })
    }
    if (url.pathname === '/api/analytics/investment-tracker') {
      return route.fulfill({ json: [] })
    }
    return route.fulfill({ json: {} })
  })
}

test('waits for the backend and opens the guest home screen', async ({ page }) => {
  let modeRequests = 0
  await mockAppApi(page, async (route, path) => {
    if (path === '/api/auth/mode') {
      modeRequests += 1
      // React StrictMode runs the initial effect twice in the development
      // server. Keep both initial requests unavailable, then allow the retry.
      if (modeRequests <= 2) {
        return route.fulfill({ status: 503, json: { detail: 'Starting' } })
      }
      return route.fulfill({ json: { multi_user: true, locked: true } })
    }
    return route.fulfill({ json: admin })
  })

  await page.goto('/')

  await expect(page.getByRole('heading', { name: 'Cannot reach PokeVault' })).toBeVisible()
  await expect(page).toHaveURL('/')
  await expect(page.getByRole('heading', { name: 'Login' })).toHaveCount(0)

  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible({ timeout: 5_000 })
  await expect(page.getByText('PokeVault', { exact: true })).toBeVisible()
  await expect(page).toHaveURL('/')
  expect(modeRequests).toBeGreaterThanOrEqual(3)
})

test('a leftover non-admin token cannot become an admin session', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'valid-user-token')
    localStorage.setItem('user', JSON.stringify({ id: 2, username: 'misty', role: 'user' }))
  })

  const bootstrapAuthHeaders = []
  await mockAppApi(page, async (route, path) => {
    bootstrapAuthHeaders.push({ path, authorization: route.request().headers().authorization })
    if (path === '/api/auth/mode') {
      return route.fulfill({ json: { multi_user: true, locked: true } })
    }
    return route.fulfill({ status: 401, json: { detail: 'Administrator authentication required' } })
  })

  await page.goto('/')

  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible()
  await expect(page.getByText('misty', { exact: true })).toHaveCount(0)
  await expect(page).toHaveURL('/')
  expect(bootstrapAuthHeaders).not.toHaveLength(0)
  expect(bootstrapAuthHeaders.filter(request => request.path === '/api/auth/mode').every(request => request.authorization === undefined)).toBe(true)
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
})

test('an expired token is cleared and falls back to the guest home screen', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'expired-user-token')
    localStorage.setItem('user', JSON.stringify({ id: 2, username: 'misty', role: 'user' }))
  })

  let meAuthorization
  await mockAppApi(page, async (route, path) => {
    if (path === '/api/auth/mode') {
      return route.fulfill({ json: { multi_user: true, locked: true } })
    }
    meAuthorization = route.request().headers().authorization
    if (meAuthorization) {
      return route.fulfill({ status: 401, json: { detail: 'Not authenticated' } })
    }
    return route.fulfill({ json: admin })
  })

  await page.goto('/')

  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Login' })).toHaveCount(0)
  await expect(page).toHaveURL('/')
  expect(meAuthorization).toBe('Bearer expired-user-token')
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
})

test('keeps a valid stored session through a temporary current-user failure', async ({ page }) => {
  await page.addInitScript(user => {
    localStorage.setItem('token', 'valid-token')
    localStorage.setItem('user', JSON.stringify(user))
  }, admin)

  let userRequests = 0
  await mockAppApi(page, async (route, path) => {
    if (path === '/api/auth/mode') {
      return route.fulfill({ json: { multi_user: true, locked: false } })
    }
    userRequests += 1
    if (userRequests <= 2) {
      return route.fulfill({ status: 503, json: { detail: 'Starting' } })
    }
    return route.fulfill({ json: admin })
  })

  await page.goto('/')

  await expect(page.getByRole('heading', { name: 'Cannot reach PokeVault' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('valid-token')

  await expect(page.getByText('Portfolio value', { exact: true })).toBeVisible({ timeout: 5_000 })
  await expect(page).toHaveURL('/')
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('valid-token')
})

test('guests land on Home and can explicitly open admin login', async ({ page }) => {
  await mockAppApi(page, async (route, path) => {
    if (path === '/api/auth/mode') {
      return route.fulfill({ json: { multi_user: true, locked: false } })
    }
    return route.fulfill({ status: 401, json: { detail: 'Not authenticated' } })
  })

  await page.goto('/')

  await expect(page).toHaveURL('/')
  await page.getByRole('button', { name: 'Login' }).click()
  await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible()
  await expect(page).toHaveURL('/login')
})

test('clears an expired session only after the backend confirms it', async ({ page }) => {
  await page.addInitScript(user => {
    localStorage.setItem('token', 'expired-token')
    localStorage.setItem('user', JSON.stringify(user))
  }, admin)

  await mockAppApi(page, async (route, path) => {
    if (path === '/api/auth/mode') {
      return route.fulfill({ json: { multi_user: true, locked: false } })
    }
    return route.fulfill({ status: 401, json: { detail: 'Not authenticated' } })
  })

  await page.goto('/')

  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible()
  await expect(page).toHaveURL('/')
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
  expect(await page.evaluate(() => localStorage.getItem('user'))).toBeNull()
})

test('connection state fits a 320px viewport and supports manual retry', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  let available = false
  let modeRequests = 0
  await mockAppApi(page, async (route, path) => {
    if (path === '/api/auth/mode') {
      modeRequests += 1
      if (!available) return route.fulfill({ status: 503, json: { detail: 'Starting' } })
      return route.fulfill({ json: { multi_user: true, locked: true } })
    }
    return route.fulfill({ json: admin })
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Cannot reach PokeVault' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  const modeRequestsBeforeRetry = modeRequests
  const retryRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/auth/mode')
  available = true
  await Promise.all([
    retryRequest,
    page.getByRole('button', { name: 'Try again' }).click(),
  ])

  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible()
  await expect(page).toHaveURL('/')
  expect(modeRequests).toBeGreaterThan(modeRequestsBeforeRetry)
})

test('guest collection exposes browsing and no inventory changes', async ({ page }) => {
  const privateRequests = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/settings') && !['/api/settings/public-pricing', '/api/settings/exchange-rate'].includes(path) || path.startsWith('/api/collection')) privateRequests.push(path)
  })
  await page.addInitScript(() => localStorage.setItem('app_language', 'de'))
  await mockAppApi(page, (route) => route.fulfill({ json: { multi_user: true, locked: true } }))
  await page.goto('/collection')
  await expect(page.getByRole('heading', { name: 'Collections', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^(add|edit|delete|remove|import|export)\b/i })).toHaveCount(0)
  expect(privateRequests).toEqual([])
})

test('guests cannot open management pages or the removed leaderboard', async ({ page }) => {
  await mockAppApi(page, route => route.fulfill({ json: { multi_user: true, locked: true } }))
  await page.goto('/settings')
  await expect(page).toHaveURL('/login')
  await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible()
  await page.goto('/leaderboard')
  await expect(page).toHaveURL('/')
  await expect(page.getByRole('button', { name: 'Leaderboard' })).toHaveCount(0)
})

test('Settings defaults to English cards and saves selected languages before downloading', async ({ page }) => {
  await page.addInitScript(user => {
    localStorage.setItem('token', 'admin-token')
    localStorage.setItem('user', JSON.stringify(user))
  }, admin)
  await mockAppApi(page, (route, path) => route.fulfill({ json: path === '/api/auth/mode' ? { multi_user: true, locked: true } : admin }))
  const operations = []
  let settings = { language: 'en', currency: 'EUR', tcgdex_sync_languages: 'en' }
  await page.route('**/api/settings/', async route => {
    if (route.request().method() === 'PUT') {
      settings = { ...settings, ...route.request().postDataJSON() }
      operations.push({ type: 'save', languages: settings.tcgdex_sync_languages })
    }
    return route.fulfill({ json: settings })
  })
  await page.route('**/api/sync/', route => {
    operations.push({ type: 'download', languages: settings.tcgdex_sync_languages })
    return route.fulfill({ json: { status: 'started' } })
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Download English cards', exact: true })).toBeChecked()
  for (const language of ['Japanese', 'Chinese Simplified', 'Korean', 'Indonesian']) {
    const checkbox = page.getByRole('checkbox', { name: `Download ${language} cards`, exact: true })
    await expect(checkbox).not.toBeChecked()
    await checkbox.check()
  }
  await expect(page.getByRole('checkbox', { name: 'Download German cards', exact: true })).toHaveCount(0)
  expect(operations).toEqual([])
  await page.getByRole('button', { name: 'Download Selected Card Languages', exact: true }).click()
  await expect.poll(() => operations.length).toBe(2)
  expect(operations).toEqual([
    { type: 'save', languages: 'en,ja,ko,id,zh-cn' },
    { type: 'download', languages: 'en,ja,ko,id,zh-cn' },
  ])
  expect(settings.language).toBe('en')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('card download does not start when saving the language selection fails', async ({ page }) => {
  await page.addInitScript(user => {
    localStorage.setItem('token', 'admin-token')
    localStorage.setItem('user', JSON.stringify(user))
  }, admin)
  await mockAppApi(page, (route, path) => route.fulfill({ json: path === '/api/auth/mode' ? { multi_user: true, locked: true } : admin }))
  let downloads = 0
  await page.route('**/api/settings/', route => route.fulfill(route.request().method() === 'PUT'
    ? { status: 503, json: { detail: 'Settings save failed' } }
    : { json: { language: 'en', currency: 'EUR', tcgdex_sync_languages: 'en' } }))
  await page.route('**/api/sync/', route => { downloads += 1; return route.fulfill({ json: { status: 'started' } }) })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Download Japanese cards', exact: true }).check()
  await page.getByRole('button', { name: 'Download Selected Card Languages', exact: true }).click()
  await expect(page.getByText('Failed to start sync', { exact: true })).toBeVisible()
  expect(downloads).toBe(0)
})

test('Downloaded languages and displayed languages save independently without another download', async ({ page }) => {
  await page.addInitScript(user => { localStorage.setItem('token', 'admin-token'); localStorage.setItem('user', JSON.stringify(user)) }, admin)
  await mockAppApi(page, (route, path) => route.fulfill({ json: path === '/api/auth/mode' ? { multi_user: true, locked: true } : admin }))
  let settings = { language: 'en', currency: 'EUR', tcgdex_sync_languages: 'en,ja,zh-cn', card_display_languages: 'en,ja' }
  let downloads = 0
  const writes = []
  await page.route('**/api/settings/', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON(); writes.push(body); settings = { ...settings, ...body }
    }
    return route.fulfill({ json: settings })
  })
  await page.route('**/api/sync/', route => { downloads++; return route.fulfill({ json: { status: 'started' } }) })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Download Chinese Simplified cards', exact: true })).toBeChecked()
  const chinese = page.getByRole('checkbox', { name: 'Show Chinese Simplified cards', exact: true })
  await expect(chinese).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Show Japanese cards', exact: true })).toBeChecked()
  await chinese.check()
  await page.getByRole('button', { name: 'Save displayed languages', exact: true }).click()
  await expect(page.getByText('Displayed card languages saved', { exact: true })).toBeVisible()
  expect(writes[0]).toMatchObject({ card_display_languages: 'en,ja,zh-cn' })
  expect(writes[0]).not.toHaveProperty('tcgdex_sync_languages')
  expect(downloads).toBe(0)
  await page.reload()
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  await expect(chinese).toBeChecked()
  await chinese.uncheck()
  await page.getByRole('button', { name: 'Save displayed languages', exact: true }).click()
  await expect.poll(() => settings.card_display_languages).toBe('en,ja')
  expect(settings.tcgdex_sync_languages).toBe('en,ja,zh-cn')
  expect(downloads).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
