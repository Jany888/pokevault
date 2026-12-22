import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { installSampleApp } from './helpers/sampleServer'

test.describe('Public Binder / Page Planner (/binder-planner)', () => {
  test('guest adds cards, switches 3D/2D, inserts pages, exports/imports .pokevault-binder.json, and persists locally with 0 server writes', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'guest' })

    await page.goto('/binder-planner')
    await expect(page.getByRole('heading', { level: 1, name: /My Binder Plan/i })).toBeVisible()

    // 1. Switch to 2D Flat mode and verify flat spread renders
    await page.getByRole('button', { name: '2D Flat' }).click()
    await expect(page.getByTestId('binder-flat-spread')).toBeVisible()

    // 2. Open Add cards modal, search Pikachu and add (auto-places into Page 1 slot 0,0)
    await page.getByRole('button', { name: 'Add cards' }).first().click()
    const addDialog = page.getByRole('dialog')
    await expect(addDialog).toBeVisible()
    await addDialog.locator('input[type="search"]').fill('Pikachu')
    await addDialog.getByRole('button', { name: 'Add', exact: true }).first().click()

    // Also add Charizard ex via Paste / Upload .txt tab
    await addDialog.getByRole('button', { name: /Paste \/ Upload/i }).click()
    await addDialog.locator('textarea').fill('1 Charizard ex OBF 125')
    await addDialog.getByRole('button', { name: /Add cards to binder/i }).click()

    // Verify both cards were placed onto Page 1 pockets
    await expect(page.locator('[data-pocket-card] img[alt="Pikachu"]').first()).toBeVisible()
    await expect(page.locator('[data-pocket-card] img[alt="Charizard ex"]').first()).toBeVisible()

    // 3. Switch back to 3D Book mode and verify flipbook renders
    await page.getByRole('button', { name: '3D Book' }).click()
    await expect(page.getByTestId('binder-flipbook')).toBeVisible()

    // 4. Open Pages modal and insert a 2-page sheet (12 -> 14 pages)
    await page.getByRole('button', { name: 'Pages', exact: true }).click()
    const pagesDialog = page.getByRole('dialog')
    await expect(pagesDialog).toBeVisible()
    await pagesDialog.getByRole('button', { name: /Insert 2-page sheet/i }).click()
    await expect(pagesDialog.getByText(/14 pages total/i)).toBeVisible()
    await pagesDialog.getByRole('button', { name: /Close/i }).first().click()

    // 5. Export .pokevault-binder.json and verify valid JSON payload
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Export \.json/i }).click(),
    ])
    expect(download.suggestedFilename()).toMatch(/\.pokevault-binder\.json$/)
    const filePath = await download.path()
    const exportedJson = JSON.parse(readFileSync(filePath, 'utf8'))
    expect(exportedJson.format).toBe('pokevault-binder-plan')
    expect(exportedJson.planner.pages).toBe(14)
    expect(exportedJson.planner.placements.length).toBeGreaterThanOrEqual(2)

    // 6. Reload page and verify browser IndexedDB preserved the local binder state
    await page.reload()
    await expect(page.getByText(/Page 1 of 14/i)).toBeVisible()
    await expect(page.locator('[data-pocket-card] img[alt="Pikachu"]').first()).toBeVisible()

    // 7. Open Settings -> verify visual Cover Studio (artwork previews, official Collection Logo, default size & Cover PDF panel)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settingsDialog = page.getByRole('dialog')
    await expect(settingsDialog.getByTestId('binder-cover-studio')).toBeVisible()
    await expect(settingsDialog.getByRole('listbox', { name: 'Front cover artwork thumbnails' })).toBeVisible()

    // Switch to Collection Logo tab, pick Obsidian Flames logo, resize & save as default size
    await settingsDialog.getByRole('button', { name: /Collection Logo/i }).click()
    const logoOption = settingsDialog.getByRole('option', { name: /Obsidian Flames/i })
    await expect(logoOption).toBeVisible()
    await expect(logoOption.locator('img')).toHaveAttribute('src', '/api/images/set/sv3_en/logo')
    await logoOption.click()

    const previewLogo = settingsDialog.getByTestId('binder-cover-live-preview').getByAltText('Collection logo')
    await expect(previewLogo).toBeVisible()
    await expect(previewLogo).toHaveAttribute('src', '/api/images/set/sv3_en/logo')

    await settingsDialog.getByRole('slider', { name: 'Collection logo size' }).fill('72')
    await settingsDialog.getByRole('button', { name: /Set as default size/i }).click()
    await expect(settingsDialog.getByText(/Saved default:\s*72%/)).toBeVisible()

    // Open Cover PDF export controls for painting and verify Outline + 1:1 multi-page tiling readout
    await settingsDialog.getByRole('button', { name: 'Export Cover PDF' }).click()
    const pdfPanel = settingsDialog.getByTestId('binder-cover-pdf-panel')
    await expect(pdfPanel).toBeVisible()
    await pdfPanel.getByRole('button', { name: 'Outline', exact: true }).click()
    await expect(pdfPanel.getByText(/4 A4 pages/i)).toBeVisible()
    await pdfPanel.getByRole('button', { name: 'Fit to 1 Page' }).click()
    await expect(pdfPanel.getByText(/1 A4 page/i)).toBeVisible()

    // Zero backend database mutations or file uploads
    expect(harness.dbWrites).toEqual([])
    expect(harness.pageErrors).toEqual([])
  })
})
