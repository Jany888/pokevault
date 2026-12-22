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

    // Spine preview zoom controls work cleanly (buttons, zoom out, double-click & Fit)
    await expect(page.getByTestId('spine-zoom-value')).toHaveText('100%')
    const fitHeight = await page.getByTestId('logo-preview-canvas').evaluate(el => el.getBoundingClientRect().height)
    await page.getByRole('button', { name: 'Zoom in spine preview' }).click()
    await expect(page.getByTestId('spine-zoom-value')).toHaveText('150%')
    const zoomedHeight = await page.getByTestId('logo-preview-canvas').evaluate(el => el.getBoundingClientRect().height)
    expect(zoomedHeight).toBeGreaterThan(fitHeight * 1.35)
    await page.getByRole('button', { name: 'Zoom out spine preview' }).click()
    await expect(page.getByTestId('spine-zoom-value')).toHaveText('100%')
    await page.getByTestId('logo-preview-canvas').dblclick()
    await expect(page.getByTestId('spine-zoom-value')).toHaveText('250%')
    await page.getByRole('button', { name: 'Reset spine zoom to fit' }).click()
    await expect(page.getByTestId('spine-zoom-value')).toHaveText('100%')

    // Verify Official Collection Logo in Spine mode uses the /logo endpoint (not /symbol) and saves default size
    await page.getByRole('button', { name: 'Frame & Icon' }).click()
    await page.getByRole('button', { name: 'Official Collection Logo' }).click()
    await page.getByLabel('Official Collection Logo').selectOption('sv3_en')
    const setLogoImg = page.getByAltText('Obsidian Flames logo')
    await expect(setLogoImg).toBeVisible()
    await expect(setLogoImg).toHaveAttribute('src', '/api/images/set/sv3_en/logo')
    await page.getByRole('button', { name: /Set as default/i }).click()
    await expect(page.getByText(/Default \(spine\):/i)).toBeVisible()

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
    await expect(page.getByRole('heading', { level: 1, name: 'My Binder Plan' })).toBeVisible()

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

  test('all curated fonts render optically centered horizontally in cover and spine modes', async ({ page }) => {
    const harness = await installSampleApp(page, { role: 'guest' })

    const baseDraft = {
      mode: 'cover',
      eyebrow: '',
      title: 'FLAMES',
      subtitle: '',
      uppercase: true,
      textAlign: 'center',
      fontSize: 120,
      letterSpacing: 4,
      arcCurve: 0,
      slantDeg: 0,
      innerBorderEnabled: false,
      outerBorderEnabled: false,
      depthMode: 'none',
      emblem: 'none',
      frameStyle: 'transparent',
      spineWidthMm: 45,
      spineHeightMm: 290,
      spineOrientation: '90cw',
    }

    await page.addInitScript(draft => {
      window.localStorage.setItem('pokevault-binder-logo-draft-v1', JSON.stringify(draft))
    }, baseDraft)

    await page.goto('/logo-generator')
    await expect(page.getByTestId('logo-preview-canvas')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)

    const measureCanvasHorizontalDrift = async () => page.getByTestId('logo-preview-canvas').evaluate(canvas => {
      const ctx = canvas.getContext('2d')
      const { width, height } = canvas
      const data = ctx.getImageData(0, 0, width, height).data
      let minX = width
      let maxX = -1
      for (let y = 0; y < height; y++) {
        const rowOffset = y * width * 4
        for (let x = 0; x < width; x++) {
          if (data[rowOffset + x * 4 + 3] > 20) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
          }
        }
      }
      const inkCenter = (minX + maxX) / 2
      const canvasCenter = (width - 1) / 2
      return {
        width,
        minX,
        maxX,
        driftPx: Math.abs(inkCenter - canvasCenter),
      }
    })

    // Switch to Font & Fill tab and test every bundled font in Cover mode
    await page.getByRole('button', { name: 'Font & Fill' }).click()
    const fonts = ['Luckiest Guy', 'Bangers', 'Titan One', 'Chakra Petch', 'Cinzel', 'Press Start 2P', 'Inter Black']
    for (const fontLabel of fonts) {
      await page.getByRole('button', { name: new RegExp(`^${fontLabel}`, 'i') }).click()
      await page.waitForTimeout(80)
      const res = await measureCanvasHorizontalDrift()
      expect(res.maxX, `Cover ${fontLabel} rendered pixels`).toBeGreaterThan(res.minX)
      expect(res.driftPx, `Cover ${fontLabel} horizontal centering drift`).toBeLessThanOrEqual(4)
    }

    // Switch to Spine mode (90° CW), keep frame transparent, and verify every bundled font stays centered horizontally across the spine strip
    await page.getByRole('tab', { name: /Binder Spine Label/i }).click()
    await page.getByRole('button', { name: 'Frame & Icon' }).click()
    await page.getByRole('button', { name: 'Transparent', exact: true }).click()
    await page.getByRole('button', { name: 'Font & Fill' }).click()
    for (const fontLabel of fonts) {
      await page.getByRole('button', { name: new RegExp(`^${fontLabel}`, 'i') }).click()
      await page.waitForTimeout(80)
      const res = await measureCanvasHorizontalDrift()
      expect(res.maxX, `Spine ${fontLabel} rendered pixels`).toBeGreaterThan(res.minX)
      expect(res.driftPx, `Spine ${fontLabel} horizontal centering drift`).toBeLessThanOrEqual(3)
    }

    expect(harness.pageErrors).toEqual([])
  })
})
