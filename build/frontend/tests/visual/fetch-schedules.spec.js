import { expect, test } from '@playwright/test'

const admin = { id: 1, username: 'admin', role: 'admin', must_change_password: false }

async function fixture(page, authenticated = true) {
  if (authenticated) await page.addInitScript(user => {
    localStorage.setItem('token', 'schedule-admin')
    localStorage.setItem('user', JSON.stringify(user))
  }, admin)
  const state = { saves: [], runs: [], reads: 0, statusReads: 0, cancelled: [], cancelError: false, jobs: { active: null, queue: [] }, schedules: [
    ['catalogue', 'Catalogue sync', 7200, true, 'days', 5],
    ['discovery', 'New and upcoming sets', 1440, true, 'hours', 24],
    ['prices', 'Regular card prices', 1440, true, 'days', 1],
    ['pricecharting_raw', 'PriceCharting RAW prices', 1440, true, 'hours', 24],
    ['graded_prices', 'PriceCharting graded guides', 1440, true, 'days', 1],
    ['metadata', 'Missing card details', 2, true, 'minutes', 2],
    ['images', 'Card images on disk', 1440, true, 'days', 1],
    ['variant_images', 'Reverse-holo images', 10080, false, 'days', 7],
  ].map(([id, label, interval_minutes, enabled, unit, amount]) => ({ id, label, interval_minutes, enabled, unit, amount,
    description: 'Fetch missing data from this source while preserving saved corrections.', last_triggered_at: '2026-11-22T10:00:00Z', last_trigger_result: 'queued', next_run_at: enabled ? '2026-11-23T10:00:00Z' : null })) }
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url()), path = url.pathname
    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    if (path === '/api/auth/me') return route.fulfill({ json: admin })
    if (path === '/api/settings/' || path === '/api/settings/public-pricing') return route.fulfill({ json: { language: 'en', currency: 'EUR' } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/cart') return route.fulfill({ json: { items: [], revision: 0 } })
    if (path === '/api/sync/status') { state.statusReads += 1; return route.fulfill({ json: { jobs: state.jobs } }) }
    const cancellation = path.match(/^\/api\/sync\/jobs\/([^/]+)$/)
    if (cancellation && route.request().method() === 'DELETE') {
      if (state.cancelError) return route.fulfill({ status: 503, json: { detail: 'Queue is temporarily busy; try again' } })
      state.cancelled.push(cancellation[1])
      const active = state.jobs.active?.id === cancellation[1]
      if (active) state.jobs.active.cancel_requested = true
      else state.jobs.queue = state.jobs.queue.filter(job => job.id !== cancellation[1])
      return route.fulfill({ json: { status: active ? 'cancelling' : 'cancelled' } })
    }
    if (path === '/api/sync/schedules') {
      state.reads += 1
      return route.fulfill({ json: { schedules: state.schedules } })
    }
    const row = path.match(/^\/api\/sync\/schedules\/([^/]+)(\/run)?$/)
    if (row) {
      if (row[2]) {
        state.runs.push(row[1])
        const kind = { pricecharting_raw: 'pricecharting_raw', catalogue: 'catalogue', discovery: 'discovery', prices: 'prices', graded_prices: 'pricecharting_details', metadata: 'metadata', images: 'catalogue_images', variant_images: 'variant_artwork' }[row[1]]
        const id = `job-${state.runs.length}`
        state.jobs.queue.push({ id, kind, status: 'queued', automatic: false })
        return route.fulfill({ json: { status: 'queued', job_id: id } })
      }
      const body = route.request().postDataJSON()
      state.saves.push({ key: row[1], ...body })
      const schedule = state.schedules.find(schedule => schedule.id === row[1])
      Object.assign(schedule, body, { interval_minutes: body.amount * { days: 1440, hours: 60, minutes: 1 }[body.unit],
        next_run_at: body.enabled ? '2026-11-24T10:00:00Z' : null })
      return route.fulfill({ json: { schedules: state.schedules } })
    }
    return route.fulfill({ json: {} })
  })
  return state
}

test('Schedules preserve existing intervals, save hours and days, and allow Run now while disabled', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Schedules', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Background fetch schedules', exact: true })
  await expect(panel.getByRole('article')).toHaveCount(8)
  await expect(panel.getByRole('article').first()).toContainText('Last automatic schedule check:')
  await expect(panel).toContainText('Schedule deadlines survive restarts.')
  const discovery = panel.getByRole('article', { name: 'New and upcoming sets schedule', exact: true })
  await expect(discovery.getByRole('combobox', { name: 'New and upcoming sets interval unit' })).toHaveValue('hours')
  await expect(discovery.getByRole('combobox', { name: 'New and upcoming sets interval amount' })).toHaveValue('24')
  await expect(discovery.getByRole('combobox', { name: 'New and upcoming sets interval amount' }).locator('option')).toHaveCount(24)
  await discovery.getByRole('combobox', { name: 'New and upcoming sets interval unit' }).selectOption('days')
  await expect(discovery.getByRole('combobox', { name: 'New and upcoming sets interval amount' }).locator('option')).toHaveCount(30)
  await discovery.getByRole('combobox', { name: 'New and upcoming sets interval amount' }).selectOption('2')
  await discovery.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => state.saves).toEqual([{ key: 'discovery', unit: 'days', amount: 2, enabled: true }])
  await expect(discovery.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await expect(panel.getByRole('article', { name: 'Catalogue sync schedule', exact: true }).getByRole('combobox', { name: 'Catalogue sync interval amount' })).toHaveValue('5')
  await expect(panel.getByRole('article', { name: 'Regular card prices schedule', exact: true }).getByRole('combobox', { name: 'Regular card prices interval amount' })).toHaveValue('1')
  await expect(panel.getByRole('article', { name: 'Missing card details schedule', exact: true }).getByRole('combobox', { name: 'Missing card details interval unit' })).toHaveValue('minutes')
  await discovery.getByRole('checkbox', { name: 'Automatically run New and upcoming sets' }).uncheck()
  await discovery.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(discovery).toContainText('Automatic runs are off.')
  await discovery.getByRole('button', { name: 'Run now', exact: true }).click()
  await expect.poll(() => state.runs).toEqual(['discovery'])
  await page.reload()
  await page.getByRole('button', { name: 'Schedules', exact: true }).click()
  await expect(discovery.getByRole('combobox', { name: 'New and upcoming sets interval amount' })).toHaveValue('2')
  await expect(discovery.getByRole('checkbox', { name: 'Automatically run New and upcoming sets' })).not.toBeChecked()
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 1000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const heights = await panel.locator('button, select').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height))
    expect(heights.every(height => height >= 43.5)).toBe(true)
  }
})

test('Guests cannot access background schedule controls', async ({ page }) => {
  const state = await fixture(page, false)
  await page.goto('/settings')
  await expect(page).toHaveURL('/login')
  expect(state.reads).toBe(0)
})

test('Schedules show running progress and cancel only that job without changing automatic settings', async ({ page }) => {
  const state = await fixture(page)
  state.jobs.active = { id: 'details', kind: 'metadata', automatic: true, current: 12, total: 40, message: 'Updating Pokédex details' }
  state.jobs.queue = [{ id: 'raw', kind: 'prices', automatic: true }]
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Schedules', exact: true }).click()
  const details = page.getByRole('article', { name: 'Missing card details schedule', exact: true })
  await expect(details.getByRole('status')).toHaveText('Running')
  await expect(details).toContainText('12 / 40 processed')
  await expect(details).toContainText('Updating Pokédex details')
  await expect(details.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '12')
  await expect(details.getByRole('button', { name: 'Run now', exact: true })).toBeDisabled()
  await details.getByRole('button', { name: 'Cancel Missing card details running job', exact: true }).click()
  await expect(details.getByRole('status')).toHaveText('Stopping…')
  await expect(details.getByRole('button', { name: 'Cancel Missing card details running job', exact: true })).toBeDisabled()
  await expect(details.getByRole('checkbox', { name: 'Automatically run Missing card details' })).toBeChecked()
  expect(state.cancelled).toEqual(['details'])
  expect(state.jobs.queue.map(job => job.id)).toEqual(['raw'])
  expect(state.saves).toEqual([])
})

test('Schedules distinguish waiting retries, retain failed cancellations, and refresh completed work', async ({ page }, testInfo) => {
  const state = await fixture(page)
  state.jobs.queue = [
    { id: 'reverse', kind: 'variant_artwork', automatic: false, not_before: Date.now() / 1000 + 3600, provider_reason: 'cloudflare_challenge', message: 'PriceCharting requires verification; requests paused.' },
    { id: 'graded', kind: 'pricecharting_details', automatic: true },
  ]
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Schedules', exact: true }).click()
  const reverse = page.getByRole('article', { name: 'Reverse-holo images schedule', exact: true })
  const graded = page.getByRole('article', { name: 'PriceCharting graded guides schedule', exact: true })
  await expect(reverse.getByRole('status')).toHaveText('Waiting to retry')
  await expect(reverse).toContainText('Retry after')
  await expect(graded.getByRole('status')).toHaveText('Waiting to retry')
  state.cancelError = true
  const cancel = reverse.getByRole('button', { name: 'Cancel Reverse-holo images queued job', exact: true })
  await cancel.click()
  await expect(page.getByText('Queue is temporarily busy; try again', { exact: true })).toBeVisible()
  await expect(cancel).toBeEnabled()
  expect(state.cancelled).toEqual([])
  state.cancelError = false
  await cancel.click()
  await expect(reverse).toContainText('No job running or queued.')
  await expect(graded.getByRole('status')).toHaveText('Queued')
  expect(state.cancelled).toEqual(['reverse'])
  expect(state.saves).toEqual([])
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 1000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await graded.screenshot({ path: testInfo.outputPath('schedule-job-status.png') })
})

test('Schedules refresh jobs automatically and keep unsaved interval edits', async ({ page }) => {
  const state = await fixture(page)
  state.jobs.active = { id: 'images', kind: 'catalogue_images', current: 1, total: 100, message: 'Downloading scans' }
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Schedules', exact: true }).click()
  const images = page.getByRole('article', { name: 'Card images on disk schedule', exact: true })
  await expect(images).toContainText('1 / 100 processed')
  await images.getByRole('combobox', { name: 'Card images on disk interval amount' }).selectOption('2')
  state.jobs.active = null
  await expect(images).toContainText('No job running or queued.', { timeout: 10000 })
  await expect(images.getByRole('combobox', { name: 'Card images on disk interval amount' })).toHaveValue('2')
  await expect(images).toContainText('Unsaved changes.')
  expect(state.statusReads).toBeGreaterThan(1)
})


test('PriceCharting RAW prices has an independent daily schedule with Run now', async ({ page }) => {
  const state = await fixture(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Schedules', exact: true }).click()
  const raw = page.getByRole('article', { name: 'PriceCharting RAW prices schedule', exact: true })
  await expect(raw).toBeVisible()
  await expect(raw.getByRole('combobox', { name: 'PriceCharting RAW prices interval amount' })).toHaveValue('24')
  await raw.getByRole('button', { name: 'Run now', exact: true }).click()
  await expect.poll(() => state.runs).toEqual(['pricecharting_raw'])
  await expect(raw).toContainText('Queued')
  await expect(raw.getByRole('button', { name: 'Cancel PriceCharting RAW prices queued job', exact: true })).toBeVisible()
  expect(state.saves).toEqual([])
})
