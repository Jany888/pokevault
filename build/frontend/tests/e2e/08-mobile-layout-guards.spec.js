import { expect, test } from '@playwright/test'
import { installSampleApp } from './helpers/sampleServer'

const ROUTES_TO_CHECK = [
  { path: '/', role: 'admin', text: /Explore your collection/i },
  { path: '/', role: 'guest', text: /Public view/i },
  { path: '/collection', role: 'guest', text: /Obsidian Flames/i },
  { path: '/binders', role: 'admin', text: /Favorite Cards/i },
  { path: '/shops', role: 'guest', text: /SpaceCardsKE/i },
  { path: '/proxies', role: 'guest', text: /Proxy Generator/i },
  { path: '/scanner', role: 'guest', text: /Card Scanner/i },
  { path: '/binder-planner', role: 'guest', text: /My Binder Plan/i },
  { path: '/trade-calculator', role: 'guest', text: /Trade Value Calculator/i },
  { path: '/views', role: 'guest', text: /Missing at SpaceCardsKE/i },
  { path: '/cart', role: 'guest', text: /Shopping cart/i },
  { path: '/search', role: 'guest', text: /Pikachu/i },
  { path: '/pokedex', role: 'guest', text: /Pokédex/i },
  { path: '/trades', role: 'admin', text: /Trades/i },
  { path: '/settings', role: 'admin', text: /Settings/i },
]

test.describe('Responsive layout & zero-error guards across all key routes', () => {
  test('every core admin and guest route loads cleanly with zero horizontal document overflow and zero page errors', async ({ browser }) => {
    for (const role of ['guest', 'admin']) {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      const harness = await installSampleApp(page, { role })

      for (const route of ROUTES_TO_CHECK.filter(r => r.role === role)) {
        await page.goto(route.path)
        await expect(page.getByText(route.text).first()).toBeVisible()
        await expect(page.getByRole('button', { name: 'Select cards', exact: true })).toHaveCount(0)
        const overflowX = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth))
        expect(overflowX, `Unexpected horizontal overflow on ${route.path} (${role})`).toBe(0)
      }

      if (role === 'guest') {
        expect(harness.dbWrites).toEqual([])
      }
      expect(harness.pageErrors).toEqual([])
      await ctx.close()
    }
  })

  test('Add Cards modal shows untruncated Reverse Holo, caps variants at 2 with ... popover (hover & tap), and aligns card tiles', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await ctx.newPage()
    const harness = await installSampleApp(page, { role: 'admin' })

    // Clear pre-seeded cart so all 4 tiles share the same cart state while differing in variant count (4, 1, 2, 1)
    harness.state.adminCart.items = []
    // Add 4 variants to Pikachu so we test 4-variant, 2-variant, and 1-variant tiles in the same row
    const pikachu = harness.state.cards.find(c => c.id === 'sv3-25_en')
    const sampleQuote = (amount, sourceAmount) => ({
      amount,
      currency: 'EUR',
      bank_buy: Number((amount * 0.96).toFixed(2)),
      bank_sell: Number((amount * 1.04).toFixed(2)),
      source_amount: sourceAmount,
      source_currency: 'USD',
      source: 'PriceCharting · RAW (ungraded)',
      price_provider: 'PriceCharting',
      price_checked_at: '2026-12-25T15:40:37Z',
      conversion_rate: 0.9412,
      provider_date: '2026-12-25',
      rate_synced_at: '2026-12-25T14:00:00Z',
    })
    pikachu.variants = [
      { key: 'normal_holo', name: 'Normal Holo', variant_id: 101, image_url: pikachu.images_small, price: 12.5, price_quote: sampleQuote(12.5, 13.28) },
      { key: 'reverse', name: 'Reverse Holo', variant_id: 102, image_url: pikachu.images_small, price: 18.0, price_quote: sampleQuote(18.0, 19.12) },
      { key: 'cosmos', name: 'Cosmos Holo', variant_id: 103, image_url: pikachu.images_small, price: 24.0, price_quote: sampleQuote(24.0, 25.5) },
      { key: 'non_holo', name: 'Non-holo', variant_id: 104, image_url: pikachu.images_small, price: 9.0, price_quote: sampleQuote(9.0, 9.56) },
    ]

    // Give Raichu an unpriced long-variant pair (Topps-style) to verify single-line strip + clean unpriced placeholder
    const raichu = harness.state.cards.find(c => c.id === 'sv2-64_en')
    raichu.price_market = null
    raichu.price_trend = null
    raichu.variants = [
      { key: 'non_holo_blue', name: 'Non-holo (Blue Topps Logo)', variant_id: 401, image_url: raichu.images_small, price: null, price_quote: null },
      { key: 'non_holo_black', name: 'Non-holo (Black Topps Logo)', variant_id: 402, image_url: raichu.images_small, price: null, price_quote: null },
      { key: 'non_holo_seal', name: 'Non-holo (Circle Nintendo Seal)', variant_id: 403, image_url: raichu.images_small, price: null, price_quote: null },
    ]

    await page.goto('/binders/1')
    await page.getByRole('button', { name: /Add Cards/i }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Add Cards' })
    await expect(dialog).toBeVisible()

    const grid = dialog.getByTestId('catalogue-card-grid')
    const articles = grid.locator('article')
    await expect(articles).toHaveCount(4)

    // 1. Reverse Holo pill on Pikachu & Eevee renders completely untruncated
    const pikachuTile = articles.filter({ hasText: 'Pikachu' }).first()
    const pikachuTags = pikachuTile.locator('.card-variant-tags > span')
    await expect(pikachuTags).toHaveCount(2)
    await expect(pikachuTags.nth(0)).toHaveText('Normal Holo')
    await expect(pikachuTags.nth(1)).toHaveText('Reverse Holo')
    for (const tag of await pikachuTags.all()) {
      expect(await tag.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    }

    // 2. Overflow "..." trigger opens popover with all 4 variants on desktop hover
    const overflowBtn = pikachuTile.locator('[data-variant-overflow="true"]')
    await expect(overflowBtn).toBeVisible()
    await expect(overflowBtn).toHaveText('...')
    await overflowBtn.hover()
    const popover = page.locator('[data-variant-overflow-popover="true"]')
    await expect(popover).toBeVisible()
    await expect(popover).toContainText('All variants (4)')
    await expect(popover).toContainText('Normal Holo')
    await expect(popover).toContainText('Reverse Holo')
    await expect(popover).toContainText('Cosmos Holo')
    await expect(popover).toContainText('Non-holo')
    await page.mouse.move(10, 10)
    await expect(popover).toBeHidden()

    // 2b. Price pill omits "From" and hovering opens the redesigned popover with variant prices, conversion rate, and fetch dates
    const pikachuPrice = pikachuTile.locator('.card-summary-price')
    await expect(pikachuPrice).not.toContainText('From')
    await pikachuPrice.locator('[tabindex="0"]').first().hover()
    const pricePopover = page.locator('[data-price-popover="true"]')
    await expect(pricePopover).toBeVisible()
    await expect(pricePopover).toContainText('All variants (4)')
    await expect(pricePopover).toContainText('Cosmos Holo')
    await expect(pricePopover).toContainText('1 USD = 0.9412 EUR')
    await expect(pricePopover).toContainText('Price fetched')
    await expect(pricePopover).toContainText('Rate fetched')
    await page.mouse.move(10, 10)
    await expect(pricePopover).toBeHidden()

    // 3. Release date is fully visible, "Select cards" button & select pills are hidden until holding on a tile, single-line variant strips, clean unpriced state, and aligned bottom action bars
    await expect(dialog.getByRole('button', { name: 'Select cards', exact: true })).toHaveCount(0)
    await expect(dialog.locator('.catalogue-card-selection')).toHaveCount(0)
    const pikachuDate = pikachuTile.locator('.card-summary-identity time')
    await expect(pikachuDate).toBeVisible()
    expect(await pikachuDate.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth)).toBe(true)

    const raichuTile = articles.filter({ hasText: 'Raichu' }).first()
    await expect(raichuTile.locator('[data-unpriced="true"]')).toHaveText('—')
    await expect(raichuTile.locator('.card-price-highlight')).toHaveCount(0)
    await expect(raichuTile.locator('[data-variant-overflow="true"]')).toBeVisible()

    // Hold (long-press >= 500ms) on Raichu tile to start selection mode and reveal translucent select pills
    const raichuBox = await raichuTile.boundingBox()
    await page.mouse.move(raichuBox.x + raichuBox.width / 2, raichuBox.y + 40)
    await page.mouse.down()
    await page.waitForTimeout(600)
    await page.mouse.up()
    await expect(dialog.getByRole('region', { name: 'Selected card actions' })).toBeVisible()
    await expect(raichuTile.locator('.catalogue-card-selection')).toBeVisible()
    const selectOpacity = await pikachuTile.locator('.catalogue-card-selection').evaluate(el => parseFloat(getComputedStyle(el).opacity))
    expect(selectOpacity).toBeLessThan(0.9)
    await dialog.getByRole('button', { name: 'Exit selection' }).click()
    await expect(dialog.locator('.catalogue-card-selection')).toHaveCount(0)

    const boxes = await articles.evaluateAll(nodes => nodes.map(node => ({
      tile: node.getBoundingClientRect(),
      tags: node.querySelector('.card-variant-tags').getBoundingClientRect(),
      actions: node.querySelector('.catalogue-card-actions').getBoundingClientRect(),
    })))
    const firstRow = boxes.filter(b => Math.abs(b.tile.top - boxes[0].tile.top) < 4)
    expect(firstRow.length).toBeGreaterThanOrEqual(4)
    for (const entry of firstRow) {
      expect(entry.tags.height).toBeLessThanOrEqual(28)
      expect(Math.abs(entry.tile.height - firstRow[0].tile.height)).toBeLessThanOrEqual(1.5)
      expect(Math.abs(entry.actions.top - firstRow[0].actions.top)).toBeLessThanOrEqual(1.5)
      expect(Math.abs(entry.actions.bottom - firstRow[0].actions.bottom)).toBeLessThanOrEqual(1.5)
    }

    // 4. Phone tap interaction: tapping "..." opens & closes the popover cleanly without overflow
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(overflowBtn).toBeVisible()
    await overflowBtn.click()
    await expect(popover).toBeVisible()
    await expect(popover).toContainText('Cosmos Holo')
    await expect(popover).toContainText('Non-holo')
    const overflowX = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth))
    expect(overflowX).toBe(0)
    await overflowBtn.click()
    await expect(popover).toBeHidden()

    expect(harness.pageErrors).toEqual([])
    await ctx.close()
  })

  test('Collections overview renders compact uniform tiles with side-by-side Owned/Full set stats and Group by series toggle', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await ctx.newPage()
    const harness = await installSampleApp(page, { role: 'admin' })

    await page.goto('/collection')
    const grid = page.getByTestId('collections-grid')
    const tiles = grid.getByTestId('collection-tile')
    await expect(tiles.first()).toBeVisible()
    const count = await tiles.count()
    expect(count).toBeGreaterThanOrEqual(2)

    // Verbose "variants collected · ... owned copies" paragraph is removed; count sits in progress bar
    await expect(grid).not.toContainText('variants collected')
    await expect(tiles.first()).toContainText('Owned')
    await expect(tiles.first()).toContainText('Full set')

    // All tiles in the same row have identical height & aligned progress bars
    const boxes = await tiles.evaluateAll(nodes => nodes.map(node => ({
      tile: node.getBoundingClientRect(),
      bar: node.querySelector('[role="progressbar"]').getBoundingClientRect(),
    })))
    const firstRow = boxes.filter(b => Math.abs(b.tile.top - boxes[0].tile.top) < 4)
    for (const entry of firstRow) {
      expect(Math.abs(entry.tile.height - firstRow[0].tile.height)).toBeLessThanOrEqual(1.5)
      expect(Math.abs(entry.bar.top - firstRow[0].bar.top)).toBeLessThanOrEqual(1.5)
    }

    // Verify set logos stay strictly contained inside their h-14 logo stage (no vertical overflow)
    const logoBounds = await tiles.first().evaluate(node => {
      const stage = node.querySelector('img').closest('div')
      const img = node.querySelector('img')
      return { stageHeight: stage.getBoundingClientRect().height, imgHeight: img.getBoundingClientRect().height }
    })
    expect(logoBounds.imgHeight).toBeLessThanOrEqual(logoBounds.stageHeight)

    // Group by series toggle groups sets under collapsible headers, expanded by default, with Collapse all / Expand all controls
    const groupBtn = page.getByRole('button', { name: 'Group by series' })
    await groupBtn.click()
    await expect(groupBtn).toHaveAttribute('aria-pressed', 'true')
    const groups = page.getByTestId('collections-series-groups')
    await expect(groups).toBeVisible()
    const firstHeader = groups.locator('section > button').first()
    await expect(firstHeader).toHaveAttribute('aria-expanded', 'true')

    const collapseAll = groups.getByRole('button', { name: 'Collapse all', exact: true })
    const expandAll = groups.getByRole('button', { name: 'Expand all', exact: true })
    await expect(expandAll).toBeDisabled()
    await expect(collapseAll).toBeEnabled()
    await collapseAll.click()
    await expect(firstHeader).toHaveAttribute('aria-expanded', 'false')
    await expect(collapseAll).toBeDisabled()
    await expect(expandAll).toBeEnabled()
    await expandAll.click()
    await expect(firstHeader).toHaveAttribute('aria-expanded', 'true')

    expect(harness.pageErrors).toEqual([])
    await ctx.close()
  })
})
