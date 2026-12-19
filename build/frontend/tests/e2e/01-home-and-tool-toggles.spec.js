import { expect, test } from '@playwright/test'
import { createSampleState, installSampleApp } from './helpers/sampleServer'

test.describe('Home & Public Tools visibility toggles', () => {
  test('admin sees all 6 Tools tiles and can toggle public tool access for guests', async ({ browser }) => {
    const sharedState = createSampleState()

    // 1. Admin opens Home and verifies all 6 Tools tiles are clickable
    const adminContext = await browser.newContext()
    const adminPage = await adminContext.newPage()
    const adminHarness = await installSampleApp(adminPage, { role: 'admin', state: sharedState })

    await adminPage.goto('/')
    await expect(adminPage.getByTestId('portfolio-total')).toBeVisible()

    const toolsNav = adminPage.getByRole('navigation', { name: 'Tools navigation' })
    for (const tile of ['Shops', 'Proxy Generator', 'Card Scanner', 'Binder / Page Planner', 'Trade Value Calculator', 'Binder Logo Generator']) {
      await expect(toolsNav.getByRole('button', { name: tile, exact: true })).toBeVisible()
    }

    // 2. Admin navigates to Settings and disables Binder / Page Planner, Trade Value Calculator, and Binder Logo Generator for guests
    await adminPage.getByRole('button', { name: 'Settings' }).click()
    await expect(adminPage.getByText('Public Tools (Guest Access)')).toBeVisible()

    const publicToolsSection = adminPage.getByRole('region', { name: 'Public tools visibility' })
    const toolToggles = publicToolsSection.locator('button[aria-pressed]')
    await expect(toolToggles).toHaveCount(6)
    // Toggle Binder / Page Planner (index 3), Trade Value Calculator (index 4), and Binder Logo Generator (index 5) OFF
    await toolToggles.nth(3).click()
    await expect.poll(() => sharedState.settings.public_binder_planner_enabled).toBe('false')

    await toolToggles.nth(4).click()
    await expect.poll(() => sharedState.settings.public_trade_calculator_enabled).toBe('false')

    await toolToggles.nth(5).click()
    await expect.poll(() => sharedState.settings.public_logo_generator_enabled).toBe('false')

    expect(adminHarness.pageErrors).toEqual([])
    await adminContext.close()

    // 3. Guest opens Home: sees enabled tools, does NOT see disabled tools, and direct navigation shows lock notice
    const guestContext = await browser.newContext()
    const guestPage = await guestContext.newPage()
    const guestHarness = await installSampleApp(guestPage, { role: 'guest', state: sharedState })

    await guestPage.goto('/')
    const guestTools = guestPage.getByRole('navigation', { name: 'Tools navigation' })
    await expect(guestTools.getByRole('button', { name: 'Shops', exact: true })).toBeVisible()
    await expect(guestTools.getByRole('button', { name: 'Proxy Generator', exact: true })).toBeVisible()
    await expect(guestTools.getByRole('button', { name: 'Card Scanner', exact: true })).toBeVisible()
    await expect(guestTools.getByRole('button', { name: 'Binder / Page Planner', exact: true })).toHaveCount(0)
    await expect(guestTools.getByRole('button', { name: 'Trade Value Calculator', exact: true })).toHaveCount(0)
    await expect(guestTools.getByRole('button', { name: 'Binder Logo Generator', exact: true })).toHaveCount(0)

    await guestPage.goto('/binder-planner')
    await expect(guestPage.getByText(/currently disabled by the administrator/i)).toBeVisible()

    await guestPage.goto('/trade-calculator')
    await expect(guestPage.getByText(/currently disabled by the administrator/i)).toBeVisible()

    await guestPage.goto('/logo-generator')
    await expect(guestPage.getByText(/currently disabled by the administrator/i)).toBeVisible()

    expect(guestHarness.dbWrites).toEqual([])
    expect(guestHarness.pageErrors).toEqual([])
    await guestContext.close()
  })
})
