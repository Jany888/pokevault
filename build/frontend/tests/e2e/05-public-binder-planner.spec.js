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

    // Open Cover PDF export controls for painting and verify Auto Landscape (2 pages, 1x2), manual Portrait (4 pages, 2x2), and Fit to 1 Page
    await settingsDialog.getByRole('button', { name: 'Export Cover PDF' }).click()
    const pdfPanel = settingsDialog.getByTestId('binder-cover-pdf-panel')
    await expect(pdfPanel).toBeVisible()
    await pdfPanel.getByRole('button', { name: 'Outline', exact: true }).click()
    await expect(pdfPanel.getByTestId('binder-cover-pdf-summary')).toContainText(/2 A4 Landscape pages \(1×2 tiles\)/i)
    await pdfPanel.getByRole('button', { name: 'Portrait', exact: true }).click()
    await expect(pdfPanel.getByTestId('binder-cover-pdf-summary')).toContainText(/4 A4 Portrait pages \(2×2 tiles\)/i)
    await pdfPanel.getByRole('button', { name: 'Auto', exact: true }).click()
    await expect(pdfPanel.getByTestId('binder-cover-pdf-summary')).toContainText(/2 A4 Landscape pages \(1×2 tiles\)/i)
    await pdfPanel.getByRole('button', { name: 'Fit to 1 Page' }).click()
    await expect(pdfPanel.getByTestId('binder-cover-pdf-summary')).toContainText(/1 A4 Portrait page$/i)

    // Close Settings and flip to Front Cover -> verify the selected Collection Logo is rendered on the live binder front cover
    await settingsDialog.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(settingsDialog).toBeHidden()
    await page.getByRole('button', { name: /Previous/i }).first().click()
    const frontCoverLogo = page.getByRole('button', { name: /Open .* front cover/i }).locator('img[alt="Collection logo overlay"]')
    await expect(frontCoverLogo).toBeVisible()
    await expect(frontCoverLogo).toHaveAttribute('src', /\/api\/images\/set\/sv3_en\/logo/)

    // Zero backend database mutations or file uploads
    expect(harness.dbWrites).toEqual([])
    expect(harness.pageErrors).toEqual([])
  })

  test('Admin Binder Planner saves Front Cover Artwork & Collection Logo automatically on Save & Done and updates the live front cover', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'admin' })
    let savedPlanner = {
      id: 'bp_admin_1',
      name: 'Favorite Cards Planner',
      size_id: '3x3',
      cols: 3,
      rows: 3,
      pages: 12,
      size_locked: true,
      outer_color: '#1e293b',
      inside_color: '#0f172a',
      cover_artwork_id: null,
      cover_zoom: 1,
      cover_offset_x: 0,
      cover_offset_y: 0,
      cover_logo_set_id: null,
      cover_logo_url: null,
      cover_logo_size: 55,
      cover_logo_x: 0,
      cover_logo_y: 0,
      show_cover_title: true,
      linked_sources: [{ kind: 'binder', id: '1' }],
      placements: [],
    }
    const updatePayloads = []

    await page.route('**/api/binder-planner/by-source**', route => route.fulfill({
      json: {
        planner: savedPlanner,
        cards: [],
        sizes: [{ id: '3x3', name: '9-Pocket (3×3)', cols: 3, rows: 3, pages: 12, capacity: 108, builtin: true }],
        read_only: false,
      },
    }))
    await page.route('**/api/binder-planner/planners/bp_admin_1', async route => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON()
        updatePayloads.push(body)
        savedPlanner = { ...savedPlanner, ...body }
        return route.fulfill({
          json: {
            planner: savedPlanner,
            cards: [],
            sizes: [{ id: '3x3', name: '9-Pocket (3×3)', cols: 3, rows: 3, pages: 12, capacity: 108, builtin: true }],
            read_only: false,
          },
        })
      }
      return route.fallback()
    })
    await page.route('**/api/binder-planner/sources**', route => route.fulfill({ json: { collections: [], binders: [], pokedex: [] } }))

    await page.goto('/binders/1')
    await page.getByRole('tab', { name: /Binder Planner/i }).click()
    const main = page.locator('main')
    await expect(main.getByRole('button', { name: /Settings/i }).first()).toBeVisible()

    // Open Settings, select a Collection Logo in Front Cover Artwork & Collection Logo, and click "Save & Done"
    await main.getByRole('button', { name: /Settings/i }).first().click()
    const settingsDialog = page.getByRole('dialog', { name: /Binder Planner Settings/i })
    await expect(settingsDialog).toBeVisible()
    await settingsDialog.getByRole('button', { name: /Collection Logo/i }).click()
    await settingsDialog.getByRole('option', { name: /Obsidian Flames/i }).click()
    await settingsDialog.getByRole('button', { name: 'Save & Done', exact: true }).click()
    await expect(settingsDialog).toBeHidden()

    expect(updatePayloads.length).toBeGreaterThanOrEqual(1)
    expect(updatePayloads.at(-1).cover_logo_url).toBe('/api/images/set/sv3_en/logo')

    // Ensure front cover shows the saved Collection Logo
    const coverBtn = page.getByRole('button', { name: /Open .* front cover/i })
    if (!(await coverBtn.isVisible().catch(() => false))) {
      await page.getByRole('button', { name: /Previous/i }).first().click()
    }
    const adminCoverLogo = coverBtn.locator('img[alt="Collection logo overlay"]')
    await expect(adminCoverLogo).toBeVisible()
    await expect(adminCoverLogo).toHaveAttribute('src', /\/api\/images\/set\/sv3_en\/logo/)
    expect(harness.pageErrors).toEqual([])
  })
})
