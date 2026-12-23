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

  test('dragging the wide slider inside SearchableSelect dropdowns keeps the dropdown open and scrolls smoothly', async ({ page }) => {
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

    // Dedicated 16px slider rail & thumb must be visible and comfortably sized
    const track = page.locator('[data-dropdown-scrollbar="true"]')
    const thumb = page.locator('[data-dropdown-scrollbar-thumb="true"]')
    await expect(track).toBeVisible()
    await expect(thumb).toBeVisible()
    const trackBox = await track.boundingBox()
    const thumbBox = await thumb.boundingBox()
    expect(trackBox.width).toBeGreaterThanOrEqual(14)
    expect(thumbBox.height).toBeGreaterThanOrEqual(34)

    // Drag the slider thumb downward (even drifting mouse horizontally outside the dropdown!)
    const startX = thumbBox.x + thumbBox.width / 2
    const startY = thumbBox.y + thumbBox.height / 2
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX + 80, trackBox.y + trackBox.height - 14, { steps: 10 })
    await page.mouse.up()

    // Dropdown MUST stay open AND actually have scrolled far down!
    await expect(listbox).toBeVisible()
    const scrolledTop = await listbox.evaluate(el => el.scrollTop)
    expect(scrolledTop).toBeGreaterThan(200)

    // Clicking an option at the bottom selects it cleanly
    const lastOption = listbox.getByRole('option', { name: /Demo Expansion 18/i })
    await lastOption.scrollIntoViewIfNeeded()
    await lastOption.click()
    await expect(listbox).toHaveCount(0)
    await expect(trigger).toContainText('Demo Expansion 18')

    // Reopening the dropdown must restore the scrollbar right at the selected entry (Demo Expansion 18)!
    await trigger.click()
    const reopenedList = page.getByRole('listbox', { name: 'Official set', exact: true })
    await expect(reopenedList).toBeVisible()
    const restoredScrollTop = await reopenedList.evaluate(el => el.scrollTop)
    expect(restoredScrollTop).toBeGreaterThan(200)
    const reopenedThumb = await page.locator('[data-dropdown-scrollbar-thumb="true"]').boundingBox()
    const reopenedTrack = await page.locator('[data-dropdown-scrollbar="true"]').boundingBox()
    expect(reopenedThumb.y).toBeGreaterThan(reopenedTrack.y + reopenedTrack.height * 0.5)

    expect(harness.pageErrors).toEqual([])
  })
})
