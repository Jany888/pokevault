import { expect, test } from '@playwright/test'
import { installSampleApp } from './helpers/sampleServer'

test.describe('Admin Trades & Shopping Cart', () => {
  test('admin adds outgoing/incoming cards on /trades and updates live P&L, plus uses Shopping Cart', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'admin' })

    // 1. Open /trades
    await page.goto('/trades')
    await expect(page.getByRole('heading', { name: 'Trades' })).toBeVisible()

    // Add owned Pikachu from I GIVE
    const giveSection = page.locator('section').filter({ has: page.getByRole('heading', { name: /I give/i }) })
    await giveSection.getByRole('button', { name: 'Add' }).first().click()

    // Search and add Charizard ex into I RECEIVE
    const receiveSection = page.locator('section').filter({ has: page.getByRole('heading', { name: /I receive/i }) })
    await receiveSection.getByPlaceholder(/Search cards to receive/i).fill('Charizard')
    await expect(receiveSection.getByText('Charizard ex').first()).toBeVisible()
    await receiveSection.getByRole('button', { name: 'Add' }).first().click()

    // Verify P&L / trade meter reflects outgoing & incoming totals
    await expect(page.getByText(/I give: €12\.50/i)).toBeVisible()
    await expect(page.getByText(/I receive: €42\.00/i)).toBeVisible()

    // 2. Open /cart and verify seeded cart items & totals render
    await page.goto('/cart')
    await expect(page.getByRole('heading', { name: /Shopping cart/i })).toBeVisible()
    await expect(page.getByText('Pikachu').first()).toBeVisible()
    await expect(page.getByText('€25.00').first()).toBeVisible()

    expect(harness.pageErrors).toEqual([])
  })
})
