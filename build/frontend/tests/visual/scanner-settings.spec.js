import { expect, test } from '@playwright/test'

const USER = {
  id: 1,
  username: 'admin',
  role: 'admin',
  is_active: true,
  must_change_password: false,
}

const scannerConfiguration = {
  enabled: true,
  provider: 'gemini',
  model: 'gemini-flash-latest',
  request_timeout_seconds: 30,
  request_timeout_options: [30, 60, 120, 180],
  status: 'ready',
  visual_verification: 'automatic',
  providers: [
    {
      id: 'gemini',
      label: 'Gemini',
      models: ['gemini-flash-latest'],
      default_model: 'gemini-flash-latest',
      selected_model: 'gemini-flash-latest',
      request_timeout_seconds: 30,
      requires_api_key: true,
      api_key_configured: true,
      endpoint_type: 'hosted',
      key_help_url: 'https://aistudio.google.com/apikey',
      setup_help_url: 'https://github.com/Git-Romer/pokecollector/blob/main/docs/scanner-providers.md',
      custom_model_allowed: true,
      custom_model: '',
    },
    {
      id: 'openai',
      label: 'Local Ollama',
      models: ['vision-fast', 'vision-accurate'],
      default_model: 'vision-fast',
      selected_model: 'vision-fast',
      request_timeout_seconds: 120,
      requires_api_key: false,
      api_key_configured: false,
      endpoint_type: 'custom',
      key_help_url: null,
      setup_help_url: 'https://github.com/Git-Romer/pokecollector/blob/main/docs/scanner-providers.md',
      custom_model_allowed: true,
      custom_model: '',
    },
  ],
  administrator: {
    setup_guide_url: 'https://github.com/Git-Romer/pokecollector/blob/main/docs/scanner-providers.md',
    providers: [
      {
        id: 'gemini', label: 'Gemini', enabled: true, endpoint_type: 'hosted',
        endpoint: 'Google Gemini API', models: ['gemini-flash-latest'], requires_api_key: true,
      },
      {
        id: 'openai', label: 'Local Ollama', enabled: true, endpoint_type: 'custom',
        endpoint: 'http://ollama:11434', models: ['vision-fast', 'vision-accurate'], requires_api_key: false,
      },
    ],
  },
}

async function installApi(page, user = USER, initialConfiguration = scannerConfiguration) {
  await page.addInitScript(user => {
    localStorage.setItem('token', 'scanner-settings-token')
    localStorage.setItem('user', JSON.stringify(user))
    localStorage.setItem('app_language', 'en')
  }, user)

  let savedBody = null
  let testedBody = null
  const settingsWrites = []
  let genericSettings = {
    scanner_enabled: initialConfiguration.enabled === false ? 'false' : 'true',
    language: 'en', currency: 'EUR', price_primary: 'trend',
    price_display: '["trend"]', scan_diagnostics_available: 'false',
    scan_diagnostics_deletion_available: 'false',
    scanner_gemini_fallback: 'false',
  }
  let currentConfiguration = structuredClone(initialConfiguration)
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (!path.startsWith('/api/')) return route.continue()
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: user })
    if (path === '/api/settings/scanner/mode') {
      if (request.method() === 'PUT') {
        const body = request.postDataJSON()
        currentConfiguration.enabled = true
        currentConfiguration.engine = body.engine
        if (body.minimum_match != null) currentConfiguration.minimum_match = body.minimum_match
        if (body.language != null) currentConfiguration.language = body.language
        genericSettings = { ...genericSettings, scanner_enabled: 'true' }
      }
      return route.fulfill({
        json: {
          engine: currentConfiguration.engine || 'ai',
          enabled: currentConfiguration.enabled !== false,
          engines: ['ai', 'image_hash'],
          language: currentConfiguration.language || 'en',
          languages: ['en'],
          minimum_match: currentConfiguration.minimum_match ?? 75,
          recommended_minimum_match: 75,
        },
      })
    }
    if (path === '/api/settings/scanner/image-hash/status') {
      return route.fulfill({ json: { available: true, opencv_available: true, status: 'idle', indexed_cards: 123, indexed_images: 140, current: 0, total: 0, languages: ['en'] } })
    }
    if (path === '/api/settings/scanner' && request.method() === 'GET') {
      const visible = user.role === 'admin'
        ? currentConfiguration
        : {
            ...currentConfiguration,
            administrator: undefined,
            providers: currentConfiguration.providers.map(({ custom_model_allowed, custom_model, ...item }) => item),
          }
      return route.fulfill({ json: visible })
    }
    if (path === '/api/settings/scanner' && request.method() === 'PUT') {
      savedBody = request.postDataJSON()
      const chosen = currentConfiguration.providers.find(item => item.id === savedBody.provider)
      currentConfiguration = {
        ...currentConfiguration,
        provider: savedBody.provider,
        model: savedBody.model,
        request_timeout_seconds: savedBody.request_timeout_seconds,
        status: 'ready',
        providers: currentConfiguration.providers.map(item => ({
          ...item,
          selected_model: item.id === chosen.id ? savedBody.model : item.selected_model,
          request_timeout_seconds: item.id === chosen.id
            ? savedBody.request_timeout_seconds
            : item.request_timeout_seconds,
          custom_model: item.id === chosen.id && savedBody.custom_model ? savedBody.model : item.custom_model,
        })),
      }
      return route.fulfill({ json: currentConfiguration })
    }
    if (path === '/api/settings/scanner/test') {
      testedBody = request.postDataJSON()
      if (testedBody.save_on_success) {
        savedBody = testedBody
        const chosen = currentConfiguration.providers.find(item => item.id === testedBody.provider)
        currentConfiguration = {
          ...currentConfiguration,
          provider: testedBody.provider,
          model: testedBody.model,
          request_timeout_seconds: testedBody.request_timeout_seconds,
          status: 'ready',
          visual_verification: testedBody.accept_degraded_visual_verification ? 'disabled' : 'automatic',
          providers: currentConfiguration.providers.map(item => ({
            ...item,
            selected_model: item.id === chosen.id ? testedBody.model : item.selected_model,
            request_timeout_seconds: item.id === chosen.id
              ? testedBody.request_timeout_seconds
              : item.request_timeout_seconds,
            custom_model: item.id === chosen.id && testedBody.custom_model ? testedBody.model : item.custom_model,
          })),
        }
      }
      return route.fulfill({ json: {
        status: 'ready',
        saved: Boolean(testedBody.save_on_success),
        visual_verification: true,
      } })
    }
    if (path === '/api/settings/' && request.method() === 'PUT') {
      const body = request.postDataJSON()
      settingsWrites.push(body)
      genericSettings = { ...genericSettings, ...body }
      if ('scanner_enabled' in body) currentConfiguration.enabled = body.scanner_enabled === 'true'
      return route.fulfill({ json: genericSettings })
    }
    if (path === '/api/settings/') return route.fulfill({ json: genericSettings })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/settings/tcgdex-filter-languages') return route.fulfill({ json: { languages: [{ code: 'en', name: 'English' }] } })
    if (path === '/api/sets/') return route.fulfill({ json: [] })
    if (path === '/api/checklists/lists') return route.fulfill({ json: [] })
    if (path === '/api/checklists/collections') return route.fulfill({ json: [] })
    if (path === '/api/checklists/collections/languages') return route.fulfill({ json: { languages: ['en'] } })
    if (path === '/api/checklists/catalogue') return route.fulfill({ json: { cards: [], total: 0, page: 1, page_size: 24 } })
    if (path === '/api/cards/custom') return route.fulfill({ json: [] })
    if (path === '/api/cards/recognize/jobs') return route.fulfill({ json: { jobs: [] } })
    if (path === '/api/profile/') return route.fulfill({ json: { is_profile_public: false, public_show_values: false } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, is_price_sync_running: false } })
    if (path.includes('custom-matches')) {
      return route.fulfill({ json: [] })
    }
    if (path === '/api/users/') return route.fulfill({ json: [] })
    return route.fulfill({ json: {} })
  })
  return {
    savedBody: () => savedBody,
    testedBody: () => testedBody,
    settingsWrites: () => settingsWrites,
  }
}

async function stageScannerBatch(page) {
  await page.goto('/search')
  await page.getByRole('button', { name: 'Scan cards', exact: true }).click()
  await page.locator('input[type="file"][multiple]').setInputFiles([
    { name: 'first.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) },
    { name: 'second.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) },
  ])
  return page.getByRole('dialog', { name: 'Scan card' })
}

test('Image hash language choices are limited to Data & Sync languages and support configurable match %', async ({ page }) => {
  await installApi(page)
  let savedMode = null
  await page.route('**/api/settings/scanner/mode', route => {
    if (route.request().method() === 'PUT') {
      savedMode = route.request().postDataJSON()
      return route.fulfill({ json: { enabled: true, engine: 'image_hash', engines: ['ai', 'image_hash'], language: savedMode.language, minimum_match: savedMode.minimum_match, recommended_minimum_match: 75, languages: ['en', 'ja'] } })
    }
    return route.fulfill({ json: { enabled: true, engine: 'image_hash', engines: ['ai', 'image_hash'], language: 'fr', minimum_match: 75, recommended_minimum_match: 75, languages: ['en', 'ja'] } })
  })
  await page.route('**/api/settings/scanner/image-hash/status', route => route.fulfill({ json: { available: true, opencv_available: true, status: 'idle', indexed_cards: 2, indexed_images: 3, languages: ['en', 'ja'] } }))
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()
  const panel = page.getByLabel('Image hash scanner settings', { exact: true })
  const language = panel.getByRole('combobox')
  await expect(language).toHaveValue('auto')
  expect(await language.locator('option').evaluateAll(options => options.map(option => option.value))).toEqual(['auto', 'en', 'ja'])
  await expect(panel).toContainText('en, ja')
  const matchInput = panel.getByRole('spinbutton')
  await expect(matchInput).toHaveValue('75')
  await matchInput.fill('82')
  await expect(panel.getByRole('button', { name: 'Use recommended (75%)', exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Save image hash settings', exact: true }).click()
  await expect.poll(() => savedMode?.minimum_match).toBe(82)
})

test('Scanner method cards enable Image hash or AI and preserve provider settings', async ({ page }) => {
  const api = await installApi(page, USER, { ...scannerConfiguration, enabled: false })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()
  const ai = page.getByRole('radio', { name: 'AI scanner', exact: true })
  const hash = page.getByRole('radio', { name: 'Image hash scanner', exact: true })
  await expect(ai).not.toBeChecked()
  await hash.check()
  await expect(page.getByLabel('Image hash scanner settings', { exact: true })).toContainText('123 cards indexed')
  await expect(page.getByLabel('Gemini model', { exact: true })).toHaveCount(0)
  await ai.check()
  await expect(page.getByLabel('Gemini model', { exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Open scanner', exact: true })).toBeVisible()
  expect(api.testedBody()).toBeNull()
})

test('Settings keeps custom fork sources and requires both photo deletion warnings', async ({ page }) => {
  const api = await installApi(page)
  let deletions = 0
  await page.route('**/api/settings/card-photos', route => {
    if (route.request().method() === 'DELETE') deletions += 1
    return route.fulfill({ json: { deleted: 3 } })
  })
  await page.goto('/settings')
  await expect(page.getByText('Price Type', { exact: true })).toHaveCount(0)
  await expect(page.getByText('About the App', { exact: true })).toHaveCount(0)
  await expect(page.getByText('PokeVault is a custom fork of PokeCollector.', { exact: false })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Original source on GitHub', exact: false })).toHaveAttribute('href', 'https://github.com/Git-Romer/pokecollector')
  await expect(page.getByRole('link', { name: 'TCGCollector', exact: false }).first()).toHaveAttribute('href', 'https://www.tcgcollector.com/')
  await expect(page.getByRole('link', { name: 'romerg.de', exact: false })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'info@romerg.de', exact: true })).toHaveCount(0)

  const deletePhotos = page.getByText('Delete my card photos', { exact: true }).locator('..').locator('..').getByRole('button', { name: 'Delete', exact: true })
  const first = page.getByRole('dialog', { name: 'Delete card photos — warning 1 of 2', exact: true })
  const final = page.getByRole('dialog', { name: 'Delete card photos — final warning 2 of 2', exact: true })
  await deletePhotos.click()
  await expect(first).toContainText('Catalogue images, custom cards, and scanner diagnostics are not affected.')
  expect(deletions).toBe(0)
  await first.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(first).toHaveCount(0)
  expect(deletions).toBe(0)
  await deletePhotos.click()
  await first.getByRole('button', { name: 'Continue to final warning', exact: true }).click()
  await expect(final).toContainText('cannot be undone')
  expect(deletions).toBe(0)
  await final.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(final).toHaveCount(0)
  expect(deletions).toBe(0)
  await deletePhotos.click()
  await first.getByRole('button', { name: 'Continue to final warning', exact: true }).click()
  await final.getByRole('button', { name: 'Permanently delete all my card photos', exact: true }).click()
  await expect.poll(() => deletions).toBe(1)
  await expect(page.getByText('Card photos deleted', { exact: true })).toBeVisible()
  expect(api.settingsWrites()).toEqual([])
})

async function mockSyncControls(page, { active = null } = {}) {
  await installApi(page)
  const policy = { automatic_metadata: true, discover_sets: true }
  const writes = []
  const jobs = { active, queue: [], last: null, paused_until: 0 }
  const sets = [
    { id: 'tcgc1_en', name: 'Existing Set', lang: 'en', expected_cards: 10 },
    { id: 'tcgc2_ja', name: 'Upcoming Set', lang: 'ja', expected_cards: 0, release_date: '2027-02-01' },
  ]
  await page.route('**/api/sync/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/sync/status') return route.fulfill({ json: { is_running: false, is_price_sync_running: false, jobs, history: [] } })
    if (url.pathname === '/api/sync/coverage') return route.fulfill({ json: { cards: url.searchParams.get('set_id') ? 5 : 10,
      groups: { metadata: { complete: 3, missing: 7 }, images: { complete: 10, missing: 0 }, variants: { complete: 9, missing: 1 } },
      prices_checked: 8, last_price_update: '2026-11-19T12:00:00Z', upcoming_empty_sets: 1, sets, policy } })
    if (url.pathname === '/api/sync/policy') {
      writes.push({ policy: request.postDataJSON() })
      Object.assign(policy, request.postDataJSON())
      return route.fulfill({ json: policy })
    }
    if (url.pathname === '/api/sync/jobs') {
      const body = request.postDataJSON()
      writes.push(body)
      jobs.queue.push({ ...body, id: 'queued-1', status: 'queued' })
      return route.fulfill({ json: { status: 'queued', job_id: 'queued-1' } })
    }
    if (url.pathname.startsWith('/api/sync/jobs/')) {
      jobs.queue = jobs.queue.filter(job => job.id !== url.pathname.split('/').pop())
      return route.fulfill({ json: { status: 'cancelled' } })
    }
    return route.fulfill({ json: {} })
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  return { policy, writes, jobs }
}

test('Sync controls show coverage, current fetching and upcoming sets', async ({ page }) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await mockSyncControls(page, { active: { id: 'active-1', kind: 'metadata', message: 'Fetching card details: Bulbasaur', current: 12, total: 40 } })
  const panel = page.getByRole('region', { name: 'Catalogue sync controls' })
  await expect(panel.getByRole('progressbar', { name: 'Card details & Pokédex downloaded' })).toHaveAttribute('aria-valuenow', '30')
  await expect(panel.getByText('Fetching card details: Bulbasaur', { exact: true })).toBeVisible()
  await expect(panel.getByText('12 / 40 processed', { exact: true })).toBeVisible()
  await expect(panel.getByRole('combobox', { name: 'Sync collection scope' }).locator('option')).toHaveText([
    'Entire catalogue · all enabled card languages', 'Existing Set · EN', 'Upcoming Set · JA · awaiting cards',
  ])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect(errors).toEqual([])
})

test('Sync controls show collection-wide reverse holo progress and review counts', async ({ page }) => {
  await mockSyncControls(page, { active: { id: 'artwork-all', kind: 'variant_artwork', set_ids: ['one', 'two', 'three'],
    message: 'Delta Reign (2/3 collections): Variant artwork: Bulbasaur #1', current: 1, total: 3, downloaded: 14, reviewed: 2 } })
  const panel = page.getByRole('region', { name: 'Catalogue sync controls' })
  await expect(panel.getByText('Variant images', { exact: true })).toBeVisible()
  await expect(panel.getByText('1 / 3 collections complete', { exact: true })).toBeVisible()
  await expect(panel.getByText('14 images downloaded · 2 need review', { exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Cancel current sync job', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Sync controls refetch only selected fields after review and allow queued cancellation', async ({ page }) => {
  const { writes, jobs } = await mockSyncControls(page)
  const panel = page.getByRole('region', { name: 'Catalogue sync controls' })
  await panel.getByRole('combobox', { name: 'Sync collection scope' }).selectOption('tcgc1_en')
  await panel.getByRole('checkbox', { name: 'Fetch Card details & Pokédex', exact: true }).uncheck()
  await panel.getByRole('checkbox', { name: 'Fetch Official variants', exact: true }).uncheck()
  await panel.getByRole('combobox', { name: 'Sync fetch mode' }).selectOption('replace')
  await panel.getByRole('button', { name: 'Refetch selected data', exact: true }).click()
  const review = page.getByRole('dialog', { name: 'Replace downloaded catalogue data?', exact: true })
  await expect(review).toContainText('Catalogue image links for Existing Set')
  await expect(review).toContainText('uploaded images are preserved')
  await review.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(writes).toEqual([])
  await panel.getByRole('button', { name: 'Refetch selected data', exact: true }).click()
  await review.getByRole('button', { name: 'Refetch & replace', exact: true }).click()
  await expect.poll(() => writes).toContainEqual({ kind: 'metadata', set_id: 'tcgc1_en', groups: ['images'], replace: true })
  await expect(panel.getByRole('list', { name: 'Queued sync jobs' })).toBeVisible()
  await panel.getByRole('button', { name: 'Cancel queued Card data', exact: true }).click()
  await expect.poll(() => jobs.queue).toEqual([])
})

test('Sync controls persist automatic fetching policies and offer price-only updates', async ({ page }) => {
  const { policy, writes } = await mockSyncControls(page)
  const panel = page.getByRole('region', { name: 'Catalogue sync controls' })
  await panel.getByRole('checkbox', { name: 'Fill missing card data automatically', exact: true }).uncheck()
  await expect.poll(() => policy.automatic_metadata).toBe(false)
  await panel.getByRole('checkbox', { name: 'Check new and upcoming sets automatically', exact: true }).uncheck()
  await expect.poll(() => policy.discover_sets).toBe(false)
  await panel.getByRole('combobox', { name: 'Sync data type' }).selectOption('prices')
  await expect(panel.getByRole('checkbox', { name: 'Fetch Official variants', exact: true })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Fetch / update selected data', exact: true }).click()
  await expect.poll(() => writes).toContainEqual({ kind: 'prices', set_id: null, groups: ['metadata', 'images', 'variants'], replace: false })
})

test('Card Download Languages offers all Collector regions and downloads only selected languages', async ({ page }) => {
  const api = await installApi(page)
  let downloads = 0
  await page.route('**/api/sync/', route => {
    downloads += 1
    return route.fulfill({ json: { status: 'started' } })
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Download English cards', exact: true })).toBeChecked()
  for (const language of ['Japanese', 'Korean', 'Chinese Simplified', 'Indonesian']) {
    await expect(page.getByRole('checkbox', { name: `Download ${language} cards`, exact: true })).not.toBeChecked()
  }
  await expect(page.getByRole('checkbox', { name: 'Download Chinese Traditional cards', exact: true })).toHaveCount(0)
  for (const language of ['Korean', 'Chinese Simplified', 'Indonesian']) {
    await page.getByRole('checkbox', { name: `Download ${language} cards`, exact: true }).check()
  }
  expect(downloads).toBe(0)
  await page.getByRole('button', { name: 'Download Selected Card Languages', exact: true }).click()
  await expect.poll(() => downloads).toBe(1)
  await expect.poll(api.settingsWrites).toContainEqual(expect.objectContaining({ tcgdex_sync_languages: 'en,ko,id,zh-cn' }))
  await page.reload()
  await page.getByRole('button', { name: 'Data & Sync', exact: true }).click()
  for (const language of ['English', 'Korean', 'Chinese Simplified', 'Indonesian']) {
    await expect(page.getByRole('checkbox', { name: `Download ${language} cards`, exact: true })).toBeChecked()
  }
  await expect(page.getByRole('checkbox', { name: 'Download Japanese cards', exact: true })).not.toBeChecked()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

async function scannerActionsAreUnobstructed(page, scanner) {
  const start = scanner.getByRole('button', { name: 'Start scanning' })
  return page.evaluate(([startButton, homeButton]) => {
    if (!homeButton) return true
    const action = startButton.getBoundingClientRect()
    const home = homeButton.getBoundingClientRect()
    const left = Math.max(action.left, home.left)
    const right = Math.min(action.right, home.right)
    const top = Math.max(action.top, home.top)
    const bottom = Math.min(action.bottom, home.bottom)
    if (left >= right || top >= bottom) return true
    return startButton.contains(document.elementFromPoint(
      (left + right) / 2,
      (top + bottom) / 2,
    ))
  }, [await start.elementHandle(), await page.locator('.pokeball-home-button').elementHandle()])
}

test('Settings does not expose or request removed community integrations', async ({ page }) => {
  const communityRequests = []
  page.on('request', request => {
    if (/^\/api\/(?:community|github)(?:\/|$)/.test(new URL(request.url()).pathname)) communityRequests.push(request.url())
  })
  await installApi(page)
  await page.goto('/settings')
  await expect(page.getByRole('button', { name: 'General', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Community', exact: true })).toHaveCount(0)
  expect(communityRequests).toEqual([])
})

test('batch controls follow the verified multi-image capability without overflowing', async ({ page }) => {
  await installApi(page)
  const scanner = await stageScannerBatch(page)

  await expect(scanner.getByRole('button', { name: 'Scan all individually' })).toBeVisible()
  await expect(scanner.getByRole('button', { name: 'Scan individually' })).toHaveCount(2)
  expect(await scanner.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  expect(await scannerActionsAreUnobstructed(page, scanner)).toBe(true)
})

for (const visualVerification of ['disabled', 'unverified']) {
  test(`${visualVerification} providers never offer composite controls`, async ({ page }) => {
    await installApi(page, USER, {
      ...scannerConfiguration,
      visual_verification: visualVerification,
    })
    const scanner = await stageScannerBatch(page)

    await expect(scanner.getByRole('button', { name: 'Scan all individually' })).toHaveCount(0)
    await expect(scanner.getByRole('button', { name: 'Scan individually' })).toHaveCount(0)
    expect(await scanner.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect(await scannerActionsAreUnobstructed(page, scanner)).toBe(true)
  })
}

test('guides provider selection and saves one guarded configuration', async ({ page }) => {
  const api = await installApi(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await expect(page.getByText('Card scanner', { exact: true })).toBeVisible()
  await expect(page.getByText('Ready', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Scanner provider')).toHaveValue('gemini')
  await expect(page.getByRole('combobox', { name: /^Model/ })).toHaveCount(0)
  await expect(page.getByText('Cloud service. Card photos are sent to the provider', { exact: false })).toBeVisible()
  await expect(page.getByText('Your personal API key is required.')).toBeVisible()
  await expect(page.getByRole('link', { name: /Get a key/ })).toHaveAttribute('href', 'https://aistudio.google.com/apikey')
  await expect(page.getByRole('link', { name: /Provider setup guide/ })).toHaveAttribute('href', /scanner-providers\.md/)
  await expect(page.getByText('Visual verification is automatic when', { exact: false })).toBeVisible()
  await expect(page.getByText('The connection test sends two tiny real images', { exact: false })).toBeVisible()
  await expect(page.getByText('Server setup details', { exact: true })).toBeVisible()
  await expect(page.getByText('http://ollama:11434', { exact: false })).toBeHidden()
  await expect(page.getByText('Base URL', { exact: true })).toHaveCount(0)
  await page.getByText('Server setup details', { exact: true }).click()
  await expect(page.getByText('http://ollama:11434', { exact: false })).toBeVisible()

  await page.getByLabel('Scanner provider').selectOption('openai')
  await expect(page.getByText('Retest required', { exact: true })).toBeVisible()
  await expect(page.getByText('Administrator-configured service.', { exact: false })).toBeVisible()
  await expect(page.getByText('No personal API key is required.')).toBeVisible()
  await expect(page.getByRole('combobox', { name: /^Model/ })).toBeEnabled()
  await expect(page.getByRole('combobox', { name: /^Model/ }).locator('option').first()).toHaveText('vision-fast · Recommended')
  await page.getByRole('combobox', { name: /^Model/ }).selectOption('vision-accurate')
  await page.getByRole('button', { name: 'Test and save' }).click()
  await expect(page.getByText('Scanner configuration saved')).toBeVisible()
  await expect(page.getByText('Last test in this session: connection ready.')).toBeVisible()

  await expect.poll(api.savedBody).toEqual({
    provider: 'openai',
    model: 'vision-accurate',
    api_key: null,
    clear_api_key: false,
    custom_model: false,
    save_on_success: true,
    accept_degraded_visual_verification: false,
    request_timeout_seconds: 120,
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Gemini fallback is opt-in and persists through user settings', async ({ page }) => {
  const api = await installApi(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  const fallback = page.getByRole('button', {
    name: 'Fall back to Gemini when unsure',
  })
  await expect(fallback).toHaveAttribute('aria-pressed', 'false')
  await fallback.click()

  await expect(fallback).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(api.settingsWrites).toContainEqual(expect.objectContaining({
    scanner_gemini_fallback: 'true',
  }))
})

test('restores each provider timeout and saves an explicit advanced choice', async ({ page }) => {
  const api = await installApi(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await page.getByText('Advanced request settings', { exact: true }).click()
  const timeout = page.getByLabel('AI response timeout')
  await expect(timeout).toHaveValue('30')

  await page.getByLabel('Scanner provider').selectOption('openai')
  await expect(timeout).toHaveValue('120')
  await timeout.selectOption('180')

  // Switching providers discards that unsaved draft and restores each
  // provider's last tested value.
  await page.getByLabel('Scanner provider').selectOption('gemini')
  await expect(timeout).toHaveValue('30')
  await page.getByLabel('Scanner provider').selectOption('openai')
  await expect(timeout).toHaveValue('120')

  await timeout.selectOption('180')
  await page.getByRole('button', { name: 'Test and save' }).click()
  await expect.poll(api.testedBody).toMatchObject({
    provider: 'openai',
    request_timeout_seconds: 180,
    save_on_success: true,
  })
  await expect(timeout).toHaveValue('180')
  await expect(page.getByText('Scanner configuration saved')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('uses the same test-and-save flow for Gemini', async ({ page }) => {
  const api = await installApi(page)
  await page.route('**/api/settings/scanner', route => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill({ json: {
      ...scannerConfiguration,
      status: 'api_key_required',
      providers: scannerConfiguration.providers.map(item => item.id === 'gemini'
        ? { ...item, api_key_configured: false }
        : item),
    } })
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await expect(page.getByText('API key required', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enter an API key to continue' })).toBeDisabled()
  await page.getByLabel('API key').fill('new-gemini-key')
  await page.getByRole('button', { name: 'Test and save' }).click()

  await expect.poll(api.savedBody).toEqual({
    provider: 'gemini',
    model: 'gemini-flash-latest',
    api_key: 'new-gemini-key',
    clear_api_key: false,
    custom_model: false,
    save_on_success: true,
    accept_degraded_visual_verification: false,
    request_timeout_seconds: 30,
  })
  await expect(page.getByText('Last test in this session: connection ready.')).toBeVisible()
})

test('Gemini offers fixed Flash models without saving or testing before the admin chooses to', async ({ page }) => {
  const api = await installApi(page)
  let calls = 0
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/settings/scanner/test') calls += 1 })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()
  await page.getByLabel('API key', { exact: true }).fill('gemini-test-key')
  const model = page.getByRole('combobox', { name: 'Gemini model', exact: true })
  await expect(model).toHaveValue('gemini-flash-latest')
  await model.selectOption('gemini-3.6-flash')
  await expect(page.getByLabel('API key', { exact: true })).toHaveValue('gemini-test-key')
  expect(api.savedBody()).toBeNull()
  expect(calls).toBe(0)
  await page.getByRole('button', { name: 'Test and save', exact: true }).click()
  await expect.poll(api.savedBody).toMatchObject({ provider: 'gemini', model: 'gemini-3.6-flash', custom_model: true, api_key: 'gemini-test-key', save_on_success: true })
})

test('Gemini capacity errors keep the entered key visible and honor the retry delay', async ({ page }) => {
  const api = await installApi(page)
  let calls = 0
  await page.route('**/api/settings/scanner/test', route => {
    calls += 1
    return route.fulfill({ status: 503, headers: { 'Retry-After': '2' }, json: { detail: 'Gemini model "gemini-flash-latest" is temporarily overloaded or unavailable (HTTP 503). Retry after 2 seconds.' } })
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()
  await page.getByLabel('API key', { exact: true }).fill('new-gemini-test-key')
  const button = page.getByRole('button', { name: 'Test and save', exact: true })
  await button.click()
  const error = page.getByRole('alert').filter({ hasText: 'HTTP 503' })
  await expect(error).toBeVisible()
  await expect(error).toContainText('gemini-flash-latest')
  await expect(page.getByLabel('API key', { exact: true })).toHaveValue('new-gemini-test-key')
  await expect(button).toBeDisabled()
  await expect(button).toBeEnabled({ timeout: 5000 })
  expect(calls).toBe(1)
  expect(api.savedBody()).toBeNull()
})

test('lets a user intentionally remove a configured key without a connection test', async ({ page }) => {
  const api = await installApi(page)
  let testRequests = 0
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/settings/scanner/test') testRequests += 1
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await page.getByRole('button', { name: 'Remove configured key' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()

  await expect.poll(api.savedBody).toEqual({
    provider: 'gemini',
    model: 'gemini-flash-latest',
    api_key: null,
    clear_api_key: true,
    custom_model: false,
    save_on_success: false,
    accept_degraded_visual_verification: false,
    request_timeout_seconds: 30,
  })
  expect(testRequests).toBe(0)
})

test('keeps configuration unchanged after a provider test failure', async ({ page }) => {
  const api = await installApi(page)
  await page.route('**/api/settings/scanner/test', route => route.fulfill({
    status: 503,
    json: { detail: 'Provider temporarily unavailable.' },
  }))
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await page.getByLabel('Scanner provider').selectOption('openai')
  await page.getByRole('button', { name: 'Test and save' }).click()
  await expect(page.getByText('Last test in this session: connection failed.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save without a successful test' })).toHaveCount(0)
  expect(api.savedBody()).toBeNull()
})

test('lets only an administrator test and save a custom model', async ({ page }) => {
  const api = await installApi(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await page.getByText('Advanced model', { exact: true }).click()
  await page.getByLabel('Use a custom model').check()
  await page.getByRole('textbox', { name: 'Model' }).fill('future-vision-model')
  await page.getByRole('button', { name: 'Test and save' }).click()

  await expect.poll(api.testedBody).toEqual({
    provider: 'gemini',
    model: 'future-vision-model',
    api_key: null,
    clear_api_key: false,
    custom_model: true,
    save_on_success: true,
    accept_degraded_visual_verification: false,
    request_timeout_seconds: 30,
  })
  await expect.poll(api.savedBody).toEqual(api.testedBody())
  await expect(page.getByText('Scanner configuration saved')).toBeVisible()
})

test('does not offer an untested custom model save bypass', async ({ page }) => {
  const api = await installApi(page)
  await page.route('**/api/settings/scanner/test', route => route.fulfill({
    status: 502,
    json: { detail: 'Multi-image test failed.' },
  }))
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await page.getByText('Advanced model', { exact: true }).click()
  await page.getByLabel('Use a custom model').check()
  await page.getByRole('textbox', { name: 'Model' }).fill('untested-model')
  await page.getByRole('button', { name: 'Test and save' }).click()

  await expect(page.getByRole('button', { name: 'Save without a successful test' })).toHaveCount(0)
  expect(api.savedBody()).toBeNull()
})

test('requires an explicit administrator acknowledgment before saving limited mode', async ({ page }) => {
  const api = await installApi(page)
  let attempts = 0
  await page.route('**/api/settings/scanner/test', async route => {
    attempts += 1
    const body = route.request().postDataJSON()
    if (attempts <= 2) {
      expect(body.accept_degraded_visual_verification).toBe(false)
      return route.fulfill({ json: {
        status: 'degraded_confirmation_required',
        saved: false,
        visual_verification: false,
      } })
    }
    expect(body.accept_degraded_visual_verification).toBe(true)
    return route.fulfill({ json: {
      status: 'degraded',
      saved: true,
      visual_verification: false,
    } })
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await page.getByLabel('Scanner provider').selectOption('openai')
  await page.getByRole('button', { name: 'Test and save' }).click()
  const acknowledgment = page.getByLabel(/I understand that this model cannot compare multiple images/)
  await expect(acknowledgment).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  await acknowledgment.check()
  await page.getByRole('combobox', { name: /^Model/ }).selectOption('vision-accurate')
  await expect(acknowledgment).toBeHidden()
  await expect(page.getByRole('button', { name: 'Test and save' })).toBeEnabled()
  await page.getByRole('button', { name: 'Test and save' }).click()
  await expect(acknowledgment).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  await acknowledgment.check()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => attempts).toBe(3)
  await expect(page.getByText('Scanner configuration saved')).toBeVisible()
  expect(api.savedBody()).toBeNull()
})

test('shows a persistent warning for an active limited scanner model', async ({ page }) => {
  await installApi(page)
  await page.route('**/api/settings/scanner', route => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill({ json: {
      ...scannerConfiguration,
      provider: 'openai',
      model: 'vision-fast',
      visual_verification: 'disabled',
      providers: scannerConfiguration.providers.map(item => item.id === 'openai'
        ? { ...item, selected_model: 'vision-fast' }
        : item),
    } })
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await expect(page.getByText('Limited scanner mode', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('AI comparison with reference images is disabled', { exact: false }).first()).toBeVisible()
  await page.getByRole('combobox', { name: /^Model/ }).selectOption('vision-accurate')
  await expect(page.getByText('Retest required', { exact: true })).toBeVisible()
  await expect(page.getByText('Limited scanner mode', { exact: true }).first()).toBeVisible()
})

test('a successful unchanged retest upgrades and saves limited mode', async ({ page }) => {
  const limitedConfiguration = {
    ...scannerConfiguration,
    provider: 'openai',
    model: 'vision-fast',
    visual_verification: 'disabled',
    providers: scannerConfiguration.providers.map(item => item.id === 'openai'
      ? { ...item, selected_model: 'vision-fast' }
      : item),
  }
  const api = await installApi(page, USER, limitedConfiguration)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await expect(page.getByText('Limited scanner mode', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Test connection' }).click()

  await expect.poll(api.testedBody).toMatchObject({
    provider: 'openai',
    model: 'vision-fast',
    save_on_success: true,
    accept_degraded_visual_verification: false,
  })
  await expect(page.getByText('Scanner configuration saved')).toBeVisible()
  await expect(page.getByText('Limited scanner mode', { exact: true })).toHaveCount(0)
})

test('a disabled stored provider forces the visible fallback to be tested and saved', async ({ page }) => {
  const fallbackConfiguration = {
    ...scannerConfiguration,
    provider: 'gemini',
    model: 'gemini-flash-latest',
    status: 'retest_required',
    visual_verification: 'unverified',
    providers: [scannerConfiguration.providers[0]],
    administrator: undefined,
  }
  const api = await installApi(page, USER, fallbackConfiguration)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await expect(page.getByText('Gemini', { exact: true }).first()).toBeVisible()
  await expect(page.getByLabel('Scanner provider')).toHaveCount(0)
  await expect(page.getByText('Retest required', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Test and save' }).click()

  await expect.poll(api.testedBody).toMatchObject({
    provider: 'gemini',
    model: 'gemini-flash-latest',
    save_on_success: true,
  })
  await expect.poll(api.savedBody).toMatchObject({ provider: 'gemini' })
  await expect(page.getByText('Scanner configuration saved')).toBeVisible()
})

test('shows the limited-mode warning inside the card scanner', async ({ page }) => {
  await installApi(page)
  await page.route('**/api/settings/scanner', route => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill({ json: {
      ...scannerConfiguration,
      provider: 'openai',
      model: 'vision-fast',
      visual_verification: 'disabled',
    } })
  })
  await page.goto('/search')

  await page.getByRole('button', { name: 'Scan cards', exact: true }).click()
  await expect(page.getByText('Limited scanner mode', { exact: true })).toBeVisible()
  await expect(page.getByText('AI comparison with reference images is disabled', { exact: false })).toBeVisible()
})

test('does not expose providers the administrator left disabled', async ({ page }) => {
  await installApi(page)
  await page.route('**/api/settings/scanner', route => route.fulfill({ json: {
    ...scannerConfiguration,
    providers: [scannerConfiguration.providers[0]],
  } }))
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()

  await expect(page.getByText('Card scanner', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Scanner provider')).toHaveCount(0)
  await expect(page.getByRole('option', { name: 'Local Ollama' })).toHaveCount(0)
})

test('keeps administrator-only server details away from normal users', async ({ page }) => {
  const trainer = { ...USER, username: 'trainer', role: 'trainer' }
  await installApi(page, trainer)
  await page.goto('/settings')

  await expect(page.getByRole('button', { name: 'Scanner', exact: true })).toHaveCount(0)
  await expect(page.getByText('Card scanner', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Server setup details', { exact: true })).toHaveCount(0)
  await expect(page.getByText('http://ollama:11434', { exact: false })).toHaveCount(0)
  await expect(page.getByText('Advanced model', { exact: true })).toHaveCount(0)
})

test('Image Hash Lab inspects detection previews, expected card diagnosis and candidate breakdowns on desktop and mobile', async ({ page }) => {
  await installApi(page, USER, { ...scannerConfiguration, engine: 'image_hash', enabled: true })
  const tinySvg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="168"><rect width="120" height="168" fill="#1e293b"/></svg>')}`
  let labPosts = 0

  await page.route('**/api/settings/scanner/image-hash/status', route => route.fulfill({
    json: {
      available: true,
      opencv_available: true,
      schema_version: 2,
      status: 'idle',
      indexed_cards: 0,
      indexed_images: 0,
      total_catalogue_cards: 95079,
      missing_local_images: 95079,
      languages: ['en', 'ja'],
    },
  }))

  await page.route('**/api/checklists/catalogue**', route => route.fulfill({
    json: {
      cards: [
        {
          id: 'sv1-198_en',
          name: 'Miraidon ex',
          number: '198',
          lang: 'en',
          set_id: 'sv1',
          set_ref: { name: 'Scarlet & Violet' },
          images_small: tinySvg,
        },
      ],
      total: 1,
      page: 1,
      page_size: 8,
    },
  }))

  const mockReport = {
    created_at: '2026-12-13T15:30:00Z',
    schema_version: 2,
    elapsed_ms: 9.2,
    input_dimensions: { width: 1200, height: 1600 },
    detection: {
      warped: true,
      primary_view: 'warped_quad',
      winning_view: 'warped_quad',
      evaluated_views: ['warped_quad', 'original'],
      quad_corners: [[210, 250], [880, 260], [870, 1210], [205, 1200]],
    },
    index: {
      indexed_cards: 95079,
      indexed_images: 113716,
      total_catalogue_cards: 95079,
      missing_local_images: 0,
      active_languages: ['en', 'ja'],
      minimum_match: 75,
    },
    expected_card: {
      card_id: 'sv1-198_en',
      name: 'Miraidon ex',
      number: '198',
      set_id: 'sv1',
      set_name: 'Scarlet & Violet',
      lang: 'en',
      image: tinySvg,
      found_in_db: true,
      in_active_languages: true,
      has_local_image: true,
      is_indexed: true,
      total_ranked_cards: 95079,
      rank: 1,
      overall_score: 93,
      artwork_structure: 96,
      color_layout: 94,
      full_structure: 90,
      center_subject: 92,
      total_distance: 36,
      max_bits: 512,
      best_orientation: 'normal',
      winning_view: 'warped_quad',
      passes_threshold: true,
    },
    candidates: [
      {
        id: 'sv1-198_en',
        card_id: 'sv1-198_en',
        rank: 1,
        name: 'Miraidon ex',
        number: '198',
        set_name: 'Scarlet & Violet',
        lang: 'en',
        image: tinySvg,
        overall_score: 93,
        match_score: 93,
        artwork_structure: 96,
        color_layout: 94,
        full_structure: 90,
        center_subject: 92,
        total_distance: 36,
        max_bits: 512,
        best_orientation: 'normal',
        winning_view: 'warped_quad',
        passes_threshold: true,
      },
      {
        id: 'sv1-081_en',
        card_id: 'sv1-081_en',
        rank: 2,
        name: 'Miraidon ex',
        number: '081',
        set_name: 'Scarlet & Violet',
        lang: 'en',
        image: tinySvg,
        overall_score: 68,
        match_score: 68,
        artwork_structure: 70,
        color_layout: 69,
        full_structure: 66,
        center_subject: 65,
        total_distance: 164,
        max_bits: 512,
        best_orientation: 'normal',
        winning_view: 'warped_quad',
        passes_threshold: false,
      },
    ],
    previews: {
      overlay_preview: tinySvg,
      warped_preview: tinySvg,
      artwork_preview: tinySvg,
    },
  }

  await page.route('**/api/settings/scanner/image-hash/lab/latest', route => route.fulfill({ json: { report: mockReport } }))
  await page.route('**/api/settings/scanner/image-hash/lab', route => {
    labPosts += 1
    return route.fulfill({ json: mockReport })
  })

  await page.goto('/settings')
  await page.getByRole('button', { name: 'Scanner', exact: true }).click()
  const panel = page.getByLabel('Image hash scanner settings', { exact: true })
  await expect(panel).toContainText('0 cards indexed of 95079')
  await expect(panel).toContainText('No cards are indexed yet (95079 catalogue cards in active languages).')

  await panel.getByRole('button', { name: 'Open Image Hash Lab', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Image Hash Lab', exact: true })
  await expect(dialog).toBeVisible()

  await dialog.getByPlaceholder('Search name, #number or paste card ID…').fill('Miraidon')
  await dialog.getByRole('option', { name: /Miraidon ex #198/ }).click()
  await dialog.getByLabel('Upload test photo').setInputFiles({
    name: 'desk-card.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  })
  await dialog.getByRole('button', { name: 'Run hash analysis', exact: true }).click()
  await expect.poll(() => labPosts).toBe(1)

  const results = dialog.getByLabel('Image hash lab results', { exact: true })
  await expect(results).toContainText('Quad warped')
  await expect(results).toContainText('1. Input & Detected Quad')
  await expect(results).toContainText('2. Normalized View & Regions')
  await expect(results).toContainText('3. Illustration Window')
  await expect(results.getByLabel('Expected card diagnosis')).toContainText('#1 Match (93%)')
  await expect(results).toContainText('Below threshold')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  // Verify layout without horizontal overflow across selectable themes
  for (const theme of ['water', 'electric', 'fairy']) {
    await page.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme)
    await expect(page.getByRole('dialog', { name: 'Image Hash Lab', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
})
