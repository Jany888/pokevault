import { expect, test } from '@playwright/test'
import { installSampleApp } from './helpers/sampleServer'

test.describe('Public Binder Logo & Spine Generator (zero server storage)', () => {
  test('guest designs front cover logo, switches to spine + batch queue, and applies to Binder Planner with zero DB writes', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'guest' })

    await page.goto('/logo-generator')
    await expect(page.getByRole('heading', { name: 'Binder Logo Generator' })).toBeVisible()
    await expect(page.getByText(/Browser-only · nothing saved on server/i)).toBeVisible()
    await expect(page.getByTestId('logo-preview-canvas')).toBeVisible()

    // Customize text & apply a 1-click preset
    const titleBox = page.getByLabel(/Primary title/i)
    await titleBox.fill('PIKACHU\nMASTER SET')
    await page.getByRole('button', { name: 'Secret Rare Gold' }).click()

    // Customize borders in Borders & 3D tab
    await page.getByRole('button', { name: 'Borders & 3D' }).click()
    await expect(page.getByText('Inner Border (Stroke 1)')).toBeVisible()
    await expect(page.getByText('Outer Border (Stroke 2)')).toBeVisible()

    // Switch to Binder Spine mode -> default Vault X 9-pocket (38 x 290 mm) triggers A4 overflow notice
    await page.getByRole('tab', { name: /Binder Spine Label/i }).click()
    await expect(page.getByText(/exceeds A4 printable height/i)).toBeVisible()
    await page.getByRole('button', { name: 'Split 2 strips' }).click()

    // Add 2 spines to Batch Spine Print Sheet
    await page.getByRole('button', { name: /Add spine to sheet/i }).click()
    await page.getByRole('button', { name: 'Text & Size' }).click()
    await page.getByLabel(/Primary title/i).fill('BASE SET')
    await page.getByRole('button', { name: /Add spine to sheet/i }).click()
    await expect(page.getByText(/Batch Spine Print Sheet \(2\)/)).toBeVisible()
    await expect(page.getByRole('button', { name: /Download Batch PDF/i })).toBeVisible()

    // Switch back to Cover mode and send straight to local Public Binder Planner cover
    await page.getByRole('tab', { name: /Front Cover Logo/i }).click()
    await page.getByRole('button', { name: /Use as Binder Cover/i }).click()
    await expect(page).toHaveURL(/\/binder-planner$/)
    await expect(page.getByText('My Binder Plan')).toBeVisible()

    // Open Binder Settings and verify the "Create cover logo" shortcut links back with title pre-filled
    await page.getByRole('button', { name: /Settings/i }).click()
    await expect(page.getByRole('button', { name: /Create cover logo/i })).toBeVisible()
    await page.getByRole('button', { name: /Create cover logo/i }).click()
    await expect(page).toHaveURL(/\/logo-generator\?mode=cover&title=My%20Binder%20Plan/)
    await expect(page.getByLabel(/Primary title/i)).toHaveValue('My Binder Plan')

    // Strictly zero backend database writes for guest!
    expect(harness.dbWrites).toEqual([])
    expect(harness.pageErrors).toEqual([])
  })
})
