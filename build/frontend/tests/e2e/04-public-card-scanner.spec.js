import { expect, test } from '@playwright/test'
import { installSampleApp } from './helpers/sampleServer'

test.describe('Public Card Scanner (top header icon & /scanner)', () => {
  test('guest clicks top header scanner icon, captures via virtual camera, opens details, adds to proxies, and uses /scanner history', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'guest' })

    // 1. Open Home as guest and click the top header scanner icon
    await page.goto('/')
    await page.getByRole('button', { name: 'Open scanner' }).click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const modalCapture = dialog.getByRole('button', { name: 'Capture', exact: true })
    await expect(modalCapture).toBeVisible()
    await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
    await modalCapture.click()

    // Recognized card result with public actions
    await expect(page.getByText(/Visual match: 95%|95% match/i).first()).toBeVisible()
    await page.getByRole('button', { name: /Add to proxies/i }).first().click()

    // Verify localStorage proxy draft received Pikachu
    const proxyDraft = await page.evaluate(() => JSON.parse(localStorage.getItem('pokevault-proxy-builder-v1') || '[]'))
    expect(proxyDraft.some(item => item.card_id === 'sv3-25_en')).toBe(true)

    // Click Details & prices to open PublicCardDetails
    await page.getByRole('button', { name: /Details & prices/i }).first().click()
    await expect(page.getByText('Obsidian Flames').first()).toBeVisible()

    // 2. Navigate directly to /scanner full page, capture, and verify Recent scans session history
    await page.goto('/scanner')
    await expect(page.getByRole('heading', { name: /Card Scanner/i })).toBeVisible()
    const pageCapture = page.getByRole('button', { name: 'Capture', exact: true })
    await expect(pageCapture).toBeVisible()
    await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
    await pageCapture.click()

    await expect(page.getByText('Visual match: 95%')).toBeVisible()
    await expect(page.getByText(/Recent scans/i)).toBeVisible()

    // Confirm strictly public endpoint was called (never paid admin /api/recognize)
    const recognizeCalls = harness.requests.filter(r => r.path.startsWith('/api/recognize'))
    expect(recognizeCalls.length).toBeGreaterThanOrEqual(2)
    expect(recognizeCalls.every(r => r.path === '/api/recognize/public')).toBe(true)
    expect(harness.dbWrites).toEqual([])
    expect(harness.pageErrors).toEqual([])
  })
})
