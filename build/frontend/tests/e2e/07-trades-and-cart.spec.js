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

  test('shared cart asks "Are you sure?" when clicking outside the window, offers 1-tap reopen, and loads for guests even when sessionStorage throws', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'guest' })
    const editableToken = 'E'.repeat(32)
    const snapshotToken = 'S'.repeat(32)

    // 1. Guest opens editable shared cart -> clicking outside backdrop triggers "Close shared cart?" confirmation
    await page.goto(`/cart/share/${editableToken}`)
    const sharedDialog = page.getByRole('dialog', { name: 'Shared cart', exact: true })
    await expect(sharedDialog).toBeVisible()
    await expect(sharedDialog.getByText('Pikachu').first()).toBeVisible()

    // Tap/click outside the shared cart window (sheet backdrop on mobile, modal backdrop on desktop)
    const backdrop = page.locator('[data-sheet-backdrop="true"], [data-modal-backdrop="true"]').first()
    await backdrop.click({ position: { x: 8, y: 8 }, force: true })

    const confirmDialog = page.getByRole('dialog', { name: 'Close shared cart?', exact: true })
    await expect(confirmDialog).toBeVisible()
    await expect(confirmDialog).toContainText(/Are you sure/i)

    // Cancel keeps the shared cart open (prevents accidental empty-cart screen on mobile!)
    await confirmDialog.getByRole('button', { name: 'Keep open', exact: true }).click()
    await expect(confirmDialog).toHaveCount(0)
    await expect(sharedDialog).toBeVisible()

    // Clicking outside again and confirming closes it and shows the 1-tap Reopen banner on /cart
    await backdrop.click({ position: { x: 8, y: 8 }, force: true })
    await page.getByRole('dialog', { name: 'Close shared cart?', exact: true }).getByRole('button', { name: 'Close cart', exact: true }).click()
    await expect(page).toHaveURL('/cart')
    const reopenButton = page.getByRole('button', { name: 'Reopen shared cart', exact: true })
    await expect(reopenButton).toBeVisible()
    await reopenButton.click()
    await expect(page.getByRole('dialog', { name: 'Shared cart', exact: true })).toBeVisible()

    // 2. Second guest (simulated with blocked sessionStorage, common in mobile in-app webviews) opens snapshot link -> STILL shows all cards!
    await page.addInitScript(() => {
      Object.defineProperty(window, 'sessionStorage', {
        configurable: true,
        value: {
          getItem() { return null },
          setItem() { throw new DOMException('Blocked', 'SecurityError') },
          removeItem() {},
          clear() {},
        },
      })
    })
    await page.goto(`/cart/share/${snapshotToken}`)
    await expect(page).toHaveURL('/cart')
    await expect(page.locator('article')).toHaveCount(2)
    await expect(page.getByText('Pikachu').first()).toBeVisible()
    await expect(page.getByText('Charizard ex').first()).toBeVisible()

    expect(harness.dbWrites).toEqual([])
    expect(harness.pageErrors).toEqual([])
  })

  test('admin with an empty cart auto-imports a shared snapshot, while a non-empty cart keeps it in a guarded window', async ({ page }) => {
    const snapshotToken = 'S'.repeat(32)
    const emptyHarness = await installSampleApp(page, {
      role: 'admin',
      stateOverrides: { adminCart: { items: [], buy_percent: 100, revision: 0 } },
    })

    // Empty admin cart -> auto-imports snapshot items and buy_percent directly into /cart
    await page.goto(`/cart/share/${snapshotToken}`)
    await expect(page).toHaveURL('/cart')
    await expect(page.locator('article')).toHaveCount(2)
    await expect(page.getByText('Pikachu').first()).toBeVisible()
    await expect(page.getByText('Charizard ex').first()).toBeVisible()
    expect(emptyHarness.state.adminCart.items).toHaveLength(2)
    expect(emptyHarness.state.adminCart.buy_percent).toBe(85)

    // Non-empty admin cart -> opens Shared cart modal, and clicking outside asks "Are you sure?"
    await page.goto(`/cart/share/${snapshotToken}`)
    const sharedDialog = page.getByRole('dialog', { name: 'Shared cart', exact: true })
    await expect(sharedDialog).toBeVisible()
    const backdrop = page.locator('[data-sheet-backdrop="true"], [data-modal-backdrop="true"]').first()
    await backdrop.click({ position: { x: 8, y: 8 }, force: true })
    await expect(page.getByRole('dialog', { name: 'Close shared cart?', exact: true })).toBeVisible()

    expect(emptyHarness.pageErrors).toEqual([])
  })
})
