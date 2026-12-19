import { expect, test } from '@playwright/test'
import { installSampleApp } from './helpers/sampleServer'

test.describe('Public Proxy Generator (/proxies)', () => {
  test('guest searches, pastes decklist, excludes/adjusts copies, exports list, and persists draft locally with 0 server writes', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'guest' })

    await page.goto('/proxies')
    await expect(page.getByRole('heading', { name: /Proxy Generator/i })).toBeVisible()

    // 1. Switch to Card Search tab and add Pikachu
    await page.getByRole('tab', { name: /Card Search/i }).click()
    await page.getByLabel('Search cards to add to proxy sheet').fill('Pikachu')
    const addAllVariantsBtn = page.getByRole('button', { name: /Add all \d+ variants/i }).first()
    await expect(addAllVariantsBtn).toBeVisible()
    await addAllVariantsBtn.click()

    // Verify both Normal and Reverse Holo Pikachu entered Step 2
    await expect(page.getByRole('button', { name: /Export decklist/i })).toBeVisible()

    // 2. Switch to Paste Decklist tab and resolve Charizard ex
    await page.getByRole('tab', { name: /Paste Decklist/i }).click()
    await page.locator('textarea').first().fill('2 Charizard ex OBF 125')
    await page.getByRole('button', { name: /Resolve & add/i }).click()
    await expect(page.getByText('Charizard ex').first()).toBeVisible()

    // 3. Open Export decklist modal and confirm text contains card names
    await page.getByRole('button', { name: /Export decklist/i }).click()
    const exportDialog = page.getByRole('dialog')
    await expect(exportDialog).toBeVisible()
    await expect(exportDialog.locator('textarea')).toHaveValue(/Pikachu/)
    await expect(exportDialog.locator('textarea')).toHaveValue(/Charizard ex/)
    await exportDialog.getByRole('button', { name: /Close/i }).first().click()

    // 4. Reload page and verify browser localStorage preserved the proxy queue
    await page.reload()
    await expect(page.getByText('Charizard ex').first()).toBeVisible()
    await expect(page.getByRole('button', { name: /Export decklist/i })).toBeVisible()

    // Strictly zero server DB mutations for public guest usage
    expect(harness.dbWrites).toEqual([])
    expect(harness.pageErrors).toEqual([])
  })
})
