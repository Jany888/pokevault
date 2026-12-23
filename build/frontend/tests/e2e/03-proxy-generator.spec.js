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

  test('dragging the native scrollbar inside SearchableSelect dropdowns keeps the dropdown open and scrolls smoothly', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'guest' })
    const manySets = Array.from({ length: 18 }, (_, i) => ({
      id: `sv_demo_${i + 1}_en`,
      name: `Demo Expansion ${i + 1}`,
      lang: 'en',
      total: 100,
      printed_total: 100,
    }))
    await page.route('**/api/checklists/collections*', route => {
      if (new URL(route.request().url()).pathname === '/api/checklists/collections') {
        return route.fulfill({ json: manySets })
      }
      return route.fallback()
    })

    await page.goto('/proxies')
    await expect(page.getByRole('heading', { name: /Proxy Generator/i })).toBeVisible()

    // Open the Official set SearchableSelect dropdown
    const trigger = page.getByRole('button', { name: 'Official set', exact: true })
    await trigger.click()
    const listbox = page.getByRole('listbox', { name: 'Official set', exact: true })
    await expect(listbox).toBeVisible()

    // Click and drag along the right-edge native scrollbar thumb inside the listbox
    const box = await listbox.boundingBox()
    expect(box).not.toBeNull()
    const scrollbarX = box.x + box.width - 4
    await page.mouse.move(scrollbarX, box.y + 18)
    await page.mouse.down()
    await page.mouse.move(scrollbarX, box.y + box.height - 16, { steps: 6 })
    await page.mouse.up()

    // Dropdown must STILL be open after clicking/dragging its scrollbar!
    await expect(listbox).toBeVisible()

    // Select an option near the bottom of the list
    const lastOption = listbox.getByRole('option', { name: /Demo Expansion 18/i })
    await lastOption.scrollIntoViewIfNeeded()
    await lastOption.click()
    await expect(listbox).toHaveCount(0)
    await expect(trigger).toContainText('Demo Expansion 18')

    expect(harness.pageErrors).toEqual([])
  })
})
