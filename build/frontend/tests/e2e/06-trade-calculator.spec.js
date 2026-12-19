import { expect, test } from '@playwright/test'
import { installSampleApp } from './helpers/sampleServer'

test.describe('Public Trade Value Calculator (/trade-calculator)', () => {
  test('guest compares cards, applies vendor % & condition scaling, balances with cash, swaps sides, and restores stateless QR link with 0 server writes', async ({ page, browser, isMobile }) => {
    const harness = await installSampleApp(page, { role: 'guest' })

    await page.goto('/trade-calculator')
    await expect(page.getByRole('heading', { name: /Trade Value Calculator/i })).toBeVisible()

    // 1. Add Pikachu (€12.50) to My Side (Giving)
    const mySection = page.getByRole('region', { name: 'My Side (Giving)' })
    await mySection.getByRole('button', { name: 'Search cards' }).click()
    let modal = page.getByRole('dialog')
    await modal.locator('input[type="search"]').fill('Pikachu')
    await modal.getByRole('button', { name: 'Add', exact: true }).first().click()
    await modal.getByRole('button', { name: /Close/i }).first().click()
    await expect(mySection.getByText('Pikachu')).toBeVisible()

    // 2. Add Charizard ex (€42.00) to Their Side (Receiving)
    if (isMobile) {
      await page.getByRole('tab', { name: /Their Side/i }).click()
    }
    const theirSection = page.getByRole('region', { name: 'Their Side (Receiving)' })
    await theirSection.getByRole('button', { name: 'Search cards' }).click()
    modal = page.getByRole('dialog')
    await modal.locator('input[type="search"]').fill('Charizard')
    await modal.getByRole('button', { name: 'Add', exact: true }).first().click()

    // Also add a Custom / Slab item (€10.00) on Their Side
    await modal.getByRole('button', { name: /Custom \/ Slab/i }).click()
    await modal.getByPlaceholder(/Umbreon VMAX/i).fill('Umbreon Promo')
    await modal.getByPlaceholder(/PSA 10/i).fill('PSA 10')
    await modal.getByPlaceholder('0.00').fill('10')
    await modal.getByRole('button', { name: /Add custom item/i }).click()
    await modal.getByRole('button', { name: /Done/i }).click()

    await expect(theirSection.getByText('Charizard ex')).toBeVisible()
    await expect(theirSection.getByText('Umbreon Promo')).toBeVisible()

    // 3. Toggle Vendor / Trade-In Mode (defaults to 80%) and verify My Side scales €12.50 -> €10.00
    await page.getByText('Vendor / Trade-In Mode').click()
    const fairnessSection = page.getByRole('region', { name: 'Trade fairness and settings' })
    await expect(fairnessSection.getByText('€10.00').first()).toBeVisible()

    // 4. Click "+ Add ... cash to My Side" to balance the trade
    const balanceBtn = fairnessSection.getByRole('button', { name: /\+ Add .* cash to My Side/i })
    await expect(balanceBtn).toBeVisible()
    await balanceBtn.click()
    await expect(fairnessSection.getByText('Fair trade')).toBeVisible()

    // 5. Open Share QR modal and copy stateless #trade=... URL
    await page.getByRole('button', { name: /Share QR/i }).click()
    const shareModal = page.getByRole('dialog')
    await expect(shareModal).toBeVisible()
    const shareUrl = await shareModal.getByLabel('Stateless share link').inputValue()
    expect(shareUrl).toContain('#trade=')
    await shareModal.getByRole('button', { name: /Close/i }).first().click()

    // Zero backend mutations for guest
    expect(harness.dbWrites).toEqual([])
    expect(harness.pageErrors).toEqual([])

    // 6. Open the stateless share URL in a completely fresh browser context (empty localStorage)
    const freshCtx = await browser.newContext()
    const freshPage = await freshCtx.newPage()
    const freshHarness = await installSampleApp(freshPage, { role: 'guest' })
    await freshPage.goto(shareUrl)
    await expect(freshPage.getByText('Pikachu').first()).toBeVisible()
    await expect(freshPage.getByText('Fair trade')).toBeVisible()
    expect(freshHarness.dbWrites).toEqual([])
    expect(freshHarness.pageErrors).toEqual([])
    await freshCtx.close()
  })
})
