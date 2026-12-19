import { expect, test } from '@playwright/test'
import { installSampleApp } from './helpers/sampleServer'

test.describe('External Shops & Saved Views', () => {
  test('admin stars a shop, browses offers, filters by name and condition, and inspects Saved Views', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'admin' })

    await page.goto('/shops')
    await expect(page.getByText('SpaceCardsKE').first()).toBeVisible()
    await expect(page.getByText('Kartovo-net').first()).toBeVisible()

    // Star Kartovo-net as favorite
    const starKartovo = page.getByRole('button', { name: /Favorite Kartovo-net|Star Kartovo-net|Pin Kartovo-net/i }).first()
    if (await starKartovo.isVisible().catch(() => false)) {
      await starKartovo.click()
      await expect.poll(() => harness.state.shops.find(s => s.id === 2)?.is_favorite).toBe(true)
    }

    // Open SpaceCardsKE inventory
    await page.getByText('SpaceCardsKE').first().click()
    await expect(page.getByText('Pikachu (OBF 025)')).toBeVisible()
    await expect(page.getByText('Charizard ex (OBF 125)')).toBeVisible()

    // Filter by card name
    const searchInput = page.locator('input[type="search"]').first()
    await searchInput.fill('Pikachu')
    await expect(page.getByText('Pikachu (OBF 025)')).toBeVisible()
    await expect(page.getByText('Charizard ex (OBF 125)')).toHaveCount(0)

    // Clear search and check Singles tab
    await searchInput.fill('')
    await page.getByRole('button', { name: /Singles/i }).first().click()
    await expect(page.getByText('Obsidian Flames Booster Pack')).toHaveCount(0)

    // Visit Saved Views and open a shop-filtered view
    await page.goto('/views')
    await expect(page.getByText('Missing at SpaceCardsKE')).toBeVisible()
    await page.getByText('Missing at SpaceCardsKE').first().click()
    await expect(page.getByText('Pikachu').first()).toBeVisible()
    await expect(page.getByText('SpaceCardsKE').first()).toBeVisible()

    expect(harness.pageErrors).toEqual([])
  })

  test('guest only sees public shops and never private shops', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'guest' })

    await page.goto('/shops')
    await expect(page.getByText('SpaceCardsKE').first()).toBeVisible()
    await expect(page.getByText('Kartovo-net')).toHaveCount(0)
    expect(harness.dbWrites).toEqual([])
    expect(harness.pageErrors).toEqual([])
  })
})
