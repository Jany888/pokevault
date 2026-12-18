import { expect, test } from '@playwright/test'

const SIZES = [
  { id: '2x2', name: '2×2 (160 cards)', cols: 2, rows: 2, pages: 40, capacity: 160, builtin: true },
  { id: '3x3', name: '3×3 (360 cards)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true },
  { id: '4x3', name: '4×3 (480 cards)', cols: 4, rows: 3, pages: 40, capacity: 480, builtin: true },
  { id: '4x3_xl', name: '4×3 XL (624 cards)', cols: 4, rows: 3, pages: 52, capacity: 624, builtin: true },
  { id: '4x4', name: '4×4 (1024 cards)', cols: 4, rows: 4, pages: 64, capacity: 1024, builtin: true },
]

async function installBinderPlannerApi(page, { user = { id: 1, username: 'admin', role: 'admin' }, initialPlanner = null } = {}) {
  let planner = initialPlanner ? structuredClone(initialPlanner) : null
  const cards = [
    {
      source_kind: 'binder', source_id: '1', source_label: 'My Binder',
      item_key: 'binder:1:101', card_id: 'base1-4_en', name: 'Charizard', number: '4',
      image: '/pokeball.svg', owned: true, owned_quantity: 1, is_placeholder: false,
    },
    {
      source_kind: 'binder', source_id: '1', source_label: 'My Binder',
      item_key: 'binder:1:102', card_id: 'base1-2_en', name: 'Blastoise', number: '2',
      image: '/pokeball.svg', owned: false, owned_quantity: 0, is_placeholder: false,
    },
  ]

  await page.addInitScript(activeUser => {
    if (activeUser) {
      localStorage.setItem('token', 'test-token')
      localStorage.setItem('user', JSON.stringify(activeUser))
    } else {
      localStorage.removeItem('token')
      localStorage.removeItem('user')
    }
    localStorage.setItem('app_language', 'en')
  }, user)

  await page.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (!path.startsWith('/api/')) return route.continue()
    const method = request.method()

    if (path === '/api/auth/mode') return route.fulfill({ json: { multi_user: true, locked: true } })
    if (path === '/api/auth/me') return user ? route.fulfill({ json: user }) : route.fulfill({ status: 401, json: { detail: 'Unauthorized' } })
    if (path === '/api/settings/') return route.fulfill({ json: { language: 'en', currency: 'EUR', price_primary: 'trend', price_display: '["trend"]' } })
    if (path === '/api/settings/public-pricing') return route.fulfill({ json: { currency: 'EUR', price_primary: 'trend', fx_rate_type: 'exchangeRate', cross_language_price_fallback: 'true' } })
    if (path === '/api/settings/public-contacts') return route.fulfill({ json: { contacts: [] } })
    if (path === '/api/settings/exchange-rate') return route.fulfill({ json: { rate: 1 } })
    if (path === '/api/sync/status') return route.fulfill({ json: { is_running: false, last_sync: null } })
    if (path === '/api/saved-views') return route.fulfill({ json: { views: [] } })
    if (path === '/api/checklists/lists') return route.fulfill({ json: [] })
    if (path === '/api/checklists/summary') return route.fulfill({ json: { total_value: 0, lists: [] } })
    if (path === '/api/cart') return route.fulfill({ json: { items: [], revision: 0 } })
    if (path === '/api/checklists/lists/1') {
      return route.fulfill({
        json: {
          list: { id: 1, name: 'My Binder', type: 'binder', is_public: true, is_trade_binder: false, currency: 'EUR' },
          entries: [{
            id: 101,
            variant_key: 'normal',
            variant: 'Normal',
            required_quantity: 2,
            owned_quantity: 1,
            price: 4.5,
            currency: 'EUR',
            image_url: '/pokeball.svg',
            card: { id: 'base1-4_en', name: 'Charizard', number: '4', lang: 'en', images_small: '/pokeball.svg', images_large: '/pokeball.svg' },
          }],
          currency: 'EUR',
        },
      })
    }
    if (path === '/api/checklists/catalogue') {
      return route.fulfill({
        json: {
          total: 1,
          page: 1,
          page_size: 24,
          cards: [{
            id: 'base1-4_en',
            name: 'Charizard',
            number: '4',
            lang: 'en',
            images_small: '/pokeball.svg',
            images_large: '/pokeball.svg',
            inclusion: 'none',
            variants: [
              { key: 'normal', name: 'Normal', price: 4.5, currency: 'EUR' },
              { key: 'holo', name: 'Holo', price: 12.0, currency: 'EUR' },
            ],
          }],
        },
      })
    }
    if (path === '/api/checklists/cards/base1-4_en' || path === '/api/checklists/cards/base1-4_en/variants') {
      return route.fulfill({
        json: {
          id: 'base1-4_en',
          name: 'Charizard',
          number: '4',
          lang: 'en',
          images_small: '/pokeball.svg',
          images_large: '/pokeball.svg',
          variants: [
            { key: 'normal', name: 'Normal', included: false, price: 4.5, currency: 'EUR', image_url: '/pokeball.svg' },
            { key: 'holo', name: 'Holo', included: false, price: 12.0, currency: 'EUR', image_url: '/pokeball.svg' },
          ],
        },
      })
    }
    if (path === '/api/checklists/collections') return route.fulfill({ json: [] })
    if (path === '/api/checklists/collections/languages') return route.fulfill({ json: { languages: ['en'] } })
    if (path === '/api/settings/tcgdex-filter-languages') return route.fulfill({ json: { languages: [{ code: 'en', name: 'English' }] } })
    if (path === '/api/sets/') return route.fulfill({ json: [] })
    if (path === '/api/binder-planner/sizes') return route.fulfill({ json: { sizes: SIZES } })
    if (path === '/api/binder-planner/sources') {
      return route.fulfill({
        json: {
          collections: [{ kind: 'collection', id: 'set1_en', name: 'Base Set (EN)', claimed_by: null }],
          binders: [{ kind: 'binder', id: '1', name: 'My Binder', claimed_by: null }],
          pokedex: [{ kind: 'pokedex', id: 'gen:5', name: 'Gen 5 · Unova', claimed_by: null }],
        },
      })
    }
    if (path === '/api/binder-planner/by-source') {
      return route.fulfill({ json: { planner, cards, sizes: SIZES, read_only: !user } })
    }
    if (path === '/api/binder-planner/planners' && method === 'POST') {
      const body = request.postDataJSON()
      const size = SIZES.find(item => item.id === body.size_id) || SIZES[1]
      planner = {
        id: 'bp_test_1',
        name: body.name,
        size_id: size.id,
        cols: size.cols,
        rows: size.rows,
        pages: size.pages,
        size_locked: true,
        outer_color: body.outer_color,
        inside_color: body.inside_color,
        linked_sources: body.linked_sources,
        placements: [],
      }
      return route.fulfill({ json: { planner, cards, sizes: SIZES, read_only: false } })
    }
    if (path === '/api/binder-planner/planners/bp_test_1' && method === 'PUT') {
      const body = request.postDataJSON()
      if (body.size_id && body.size_id !== planner.size_id) {
        const size = SIZES.find(item => item.id === body.size_id) || SIZES[0]
        planner = { ...planner, size_id: size.id, cols: size.cols, rows: size.rows, pages: size.pages, placements: [] }
      }
      planner = { ...planner, ...body, placements: body.placements ?? planner.placements }
      return route.fulfill({ json: { planner, cards, sizes: SIZES, read_only: false } })
    }
    if (path === '/api/binder-planner/planners/bp_test_1/resize-preview') {
      const nextSize = SIZES.find(item => item.id === url.searchParams.get('size_id')) || SIZES[0]
      return route.fulfill({ json: { size: nextSize, overflow_count: 1, overflow_cards: 1, overflow_artworks: 0 } })
    }
    if (path === '/api/binder-planner/artworks') return route.fulfill({ json: { artworks: [] } })
    return route.fulfill({ json: {} })
  })

  return { getPlanner: () => planner }
}

test('Binder view shows Card List and Binder Planner tabs, creates empty binder, places cards, toggles ownership, and locks resize', async ({ page }) => {
  await installBinderPlannerApi(page)
  await page.goto('/binders/1')

  const cardListTab = page.getByRole('tab', { name: 'Card List', exact: true })
  const plannerTab = page.getByRole('tab', { name: 'Binder Planner', exact: true })
  await expect(cardListTab).toHaveAttribute('aria-selected', 'true')
  await plannerTab.click()
  await expect(plannerTab).toHaveAttribute('aria-selected', 'true')

  // Create an empty binder planner (starts closed on Front Cover, then auto-opens after 2s)
  await page.getByRole('button', { name: 'Create empty binder planner', exact: true }).click()
  await expect(page.getByTestId('binder-flipbook')).toBeVisible()
  await expect(page.getByText('Front Cover', { exact: true })).toBeVisible()
  await expect(page.getByText('Inside Cover | Page 1 of 40')).toBeVisible({ timeout: 5000 })

  // Open Cards drawer and place a card into Page 1 Row 1 Col 3
  await page.getByRole('button', { name: /Cards \(2\)/ }).click()
  await page.getByText('Charizard', { exact: true }).click()
  await page.locator('[data-slot="1:0:2"]').click()
  await expect(page.locator('[data-slot="1:0:2"] img[alt="Charizard"]')).toBeVisible()

  // Toggle owned/missing indicator (read-only)
  await page.getByLabel('Show owned / missing', { exact: true }).check()
  await expect(page.getByLabel('Charizard owned', { exact: true })).toBeVisible()

  // Open Settings, verify size is locked by default, unlock, and see overflow warning before shrinking
  await page.getByRole('button', { name: 'Binder settings', exact: true }).click()
  const sizeSelect = page.getByRole('combobox', { name: 'Binder size', exact: true })
  await expect(sizeSelect).toBeDisabled()
  await page.getByRole('button', { name: 'Unlock size', exact: true }).click()
  await expect(sizeSelect).toBeEnabled()
  await sizeSelect.selectOption('2x2')
  await expect(page.getByText('Resize warning', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm resize & move to tray', exact: true }).click()
  await expect(page.getByText('Resize warning', { exact: true })).toHaveCount(0)
})

test('Guests see public Binder Planner in read-only mode without editing or export controls', async ({ page }) => {
  await installBinderPlannerApi(page, {
    user: null,
    initialPlanner: {
      id: 'bp_test_1',
      name: 'Public Showcase Binder',
      size_id: '3x3',
      cols: 3,
      rows: 3,
      pages: 40,
      size_locked: true,
      outer_color: '#1e293b',
      inside_color: '#0f172a',
      linked_sources: [{ kind: 'binder', id: '1' }],
      placements: [{
        id: 'pl_1', type: 'card', page: 1, row: 0, col: 0, span_cols: 1, span_rows: 1, span_spread: false,
        card_ref: { source_kind: 'binder', source_id: '1', item_key: 'binder:1:101', name: 'Charizard', number: '4', image: '/pokeball.svg' },
      }],
    },
  })
  await page.goto('/binders/1')
  await page.getByRole('tab', { name: 'Binder Planner', exact: true }).click()
  await expect(page.getByTestId('binder-flipbook')).toBeVisible()
  await expect(page.getByLabel('Show owned / missing', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Artwork', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Export Art PDF', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Binder settings', exact: true })).toHaveCount(0)
})

test('Phone UI: binder cards, Add Cards modal, and Variant Picker have uniform +- button and control sizes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await installBinderPlannerApi(page)
  await page.goto('/binders/1')

  // 1. Check all QuantityInput controls on the binder card tile (Cart, Copies, Owned)
  const cardInputs = page.locator('.checklist-card-actions .quantity-input')
  await expect(cardInputs).toHaveCount(3)
  const cardHeights = []
  const cardWidths = []
  for (let i = 0; i < 3; i++) {
    const box = await cardInputs.nth(i).boundingBox()
    const minus = await cardInputs.nth(i).locator('button').nth(0).boundingBox()
    const plus = await cardInputs.nth(i).locator('button').nth(1).boundingBox()
    expect(Math.abs(minus.width - plus.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(minus.height - plus.height)).toBeLessThanOrEqual(1)
    cardHeights.push(box.height)
    cardWidths.push(box.width)
  }
  expect(Math.max(...cardHeights) - Math.min(...cardHeights)).toBeLessThanOrEqual(1)
  expect(Math.max(...cardWidths) - Math.min(...cardWidths)).toBeLessThanOrEqual(2)

  // 2. Open "Add Cards" modal on phone and check +- control vs Add to cart / Add button height & width
  await page.getByRole('button', { name: 'Add Cards', exact: true }).click()
  const pickerInput = page.locator('.catalogue-card-actions .quantity-input').first()
  const pickerAddBtn = page.locator('.catalogue-list-actions button').first()
  await expect(pickerInput).toBeVisible()
  const pickerBox = await pickerInput.boundingBox()
  const pickerBtnBox = await pickerAddBtn.boundingBox()
  const pMinus = await pickerInput.locator('button').nth(0).boundingBox()
  const pPlus = await pickerInput.locator('button').nth(1).boundingBox()
  expect(Math.abs(pMinus.width - pPlus.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(pMinus.height - pPlus.height)).toBeLessThanOrEqual(1)
  expect(Math.abs(pickerBox.height - pickerBtnBox.height)).toBeLessThanOrEqual(2)
  expect(Math.abs(pickerBox.width - pickerBtnBox.width)).toBeLessThanOrEqual(2)

  // 3. Open VariantPicker from Add Cards on phone, select Normal, and verify Copies & Owned copies +- controls match
  await pickerAddBtn.click()
  await page.getByRole('button', { name: 'Include Normal', exact: true }).click()
  const vpInputs = page.locator('.variant-picker-quantities .quantity-input')
  await expect(vpInputs.first()).toBeVisible()
  const vpCount = await vpInputs.count()
  expect(vpCount).toBeGreaterThanOrEqual(2)
  const vpBox0 = await vpInputs.nth(0).boundingBox()
  const vpBox1 = await vpInputs.nth(1).boundingBox()
  expect(Math.abs(vpBox0.height - vpBox1.height)).toBeLessThanOrEqual(1)
  expect(Math.abs(vpBox0.width - vpBox1.width)).toBeLessThanOrEqual(1)
  for (let i = 0; i < 2; i++) {
    const m = await vpInputs.nth(i).locator('button').nth(0).boundingBox()
    const p = await vpInputs.nth(i).locator('button').nth(1).boundingBox()
    expect(Math.abs(m.width - p.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(m.height - p.height)).toBeLessThanOrEqual(1)
  }
})

test('Binder Planner: tray scrolls internally while binder stays visible, and mouse drag flips pages', async ({ page }) => {
  await installBinderPlannerApi(page, {
    initialPlanner: {
      id: 'bp_scroll_1',
      name: 'Scroll & Drag Binder',
      size_id: '3x3',
      cols: 3,
      rows: 3,
      pages: 40,
      size_locked: true,
      outer_color: '#1e293b',
      inside_color: '#0f172a',
      linked_sources: [{ kind: 'binder', id: '1' }],
      placements: [],
    },
  })
  // Override /api/binder-planner/by-source to return 40 cards so the tray must scroll internally
  await page.route('**/api/binder-planner/by-source**', route => {
    const manyCards = Array.from({ length: 40 }, (_, i) => ({
      source_kind: 'binder',
      source_id: '1',
      source_label: 'Favorite Binder',
      item_key: `binder:1:${i + 1}`,
      card_id: `base1-${i + 1}`,
      name: `Demo Card ${i + 1}`,
      number: String(i + 1),
      image: '/pokeball.svg',
      owned: i % 2 === 0,
      owned_quantity: i % 2 === 0 ? 1 : 0,
    }))
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        planner: {
          id: 'bp_scroll_1',
          name: 'Scroll & Drag Binder',
          size_id: '3x3',
          cols: 3,
          rows: 3,
          pages: 40,
          size_locked: true,
          outer_color: '#1e293b',
          inside_color: '#0f172a',
          linked_sources: [{ kind: 'binder', id: '1' }],
          placements: [],
        },
        cards: manyCards,
        sizes: [{ id: '3x3', name: '3×3 Standard (360)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true }],
        read_only: false,
      }),
    })
  })

  await page.goto('/binders/1')
  await page.getByRole('tab', { name: 'Binder Planner', exact: true }).click()
  const flipbook = page.getByTestId('binder-flipbook')
  await expect(flipbook).toBeVisible()
  // Starts closed on Front Cover and auto-opens to Page 1 after 2s
  await expect(page.getByText('Front Cover', { exact: true })).toBeVisible()
  await expect(page.getByText('Inside Cover | Page 1 of 40')).toBeVisible({ timeout: 5000 })

  // Open the 40-card tray: tray must stay bounded and scroll internally without shifting the flipbook
  const flipBoxBefore = await flipbook.boundingBox()
  await page.getByRole('button', { name: /Cards \(40\)/ }).click()
  const tray = page.getByRole('complementary', { name: 'Unplaced cards tray' })
  await expect(tray).toBeVisible()
  const flipBox = await flipbook.boundingBox()
  const trayBox = await tray.boundingBox()
  expect(Math.abs(flipBox.y - flipBoxBefore.y)).toBeLessThanOrEqual(4)
  expect(trayBox.height).toBeLessThanOrEqual(820)
  const scrollInfo = await tray.locator('.overflow-y-auto').evaluate(el => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }))
  expect(scrollInfo.scrollHeight).toBeGreaterThan(scrollInfo.clientHeight)

  // Drag mouse right-to-left on flipbook to flip forward, then left-to-right to flip back
  await flipbook.scrollIntoViewIfNeeded()
  const activeFlipBox = await flipbook.boundingBox()
  const startRight = activeFlipBox.x + activeFlipBox.width * 0.75
  const startLeft = activeFlipBox.x + activeFlipBox.width * 0.25
  const cy = activeFlipBox.y + activeFlipBox.height * 0.5
  await page.mouse.move(startRight, cy)
  await page.mouse.down()
  await page.mouse.move(startLeft, cy, { steps: 6 })
  await page.mouse.up()
  await expect(page.getByText('Pages 2 – 3 of 40')).toBeVisible()

  await page.mouse.move(startLeft, cy)
  await page.mouse.down()
  await page.mouse.move(startRight, cy, { steps: 6 })
  await page.mouse.up()
  await expect(page.getByText('Inside Cover | Page 1 of 40')).toBeVisible()
})

test('Collection Binder Planner shows non-hidden variants, hides hidden ones from tray, and keeps placed hidden cards with indicator', async ({ page }) => {
  await installBinderPlannerApi(page)
  await page.route('**/api/binder-planner/by-source**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      planner: {
        id: 'bp_variants_1',
        name: 'Collection Variants Binder',
        size_id: '3x3',
        cols: 3,
        rows: 3,
        pages: 40,
        size_locked: true,
        outer_color: '#1e293b',
        inside_color: '#0f172a',
        linked_sources: [{ kind: 'collection', id: 'sv2_en' }],
        placements: [
          {
            id: 'pl_hidden',
            type: 'card',
            page: 1,
            row: 0,
            col: 0,
            span_cols: 1,
            span_rows: 1,
            span_spread: false,
            card_ref: {
              source_kind: 'collection',
              source_id: 'sv2_en',
              item_key: 'collection:sv2_en:sv2-1_en:reverse holo',
              card_id: 'sv2-1_en',
              variant_key: 'reverse holo',
              variant_name: 'Reverse Holo',
              name: 'Hoppip',
              number: '1',
              image: '/pokeball.svg',
            },
          },
          {
            id: 'pl_legacy',
            type: 'card',
            page: 1,
            row: 0,
            col: 1,
            span_cols: 1,
            span_rows: 1,
            span_spread: false,
            card_ref: {
              source_kind: 'collection',
              source_id: 'sv2_en',
              item_key: 'collection:sv2_en:sv2-1_en',
              card_id: 'sv2-1_en',
              name: 'Hoppip',
              number: '1',
              image: '/pokeball.svg',
            },
          },
        ],
      },
      cards: [
        {
          source_kind: 'collection',
          source_id: 'sv2_en',
          source_label: 'Paldea Evolved (EN)',
          item_key: 'collection:sv2_en:sv2-1_en:normal',
          legacy_item_key: 'collection:sv2_en:sv2-1_en',
          card_id: 'sv2-1_en',
          variant_key: 'normal',
          variant_name: 'Normal',
          is_hidden: false,
          name: 'Hoppip',
          number: '1',
          image: '/pokeball.svg',
          owned: true,
          owned_quantity: 1,
        },
        {
          source_kind: 'collection',
          source_id: 'sv2_en',
          source_label: 'Paldea Evolved (EN)',
          item_key: 'collection:sv2_en:sv2-1_en:reverse holo',
          card_id: 'sv2-1_en',
          variant_key: 'reverse holo',
          variant_name: 'Reverse Holo',
          is_hidden: true,
          name: 'Hoppip',
          number: '1',
          image: '/pokeball.svg',
          owned: false,
          owned_quantity: 0,
        },
        {
          source_kind: 'collection',
          source_id: 'sv2_en',
          source_label: 'Paldea Evolved (EN)',
          item_key: 'collection:sv2_en:sv2-1_en:stamped promo',
          card_id: 'sv2-1_en',
          variant_key: 'stamped promo',
          variant_name: 'Stamped Promo',
          is_custom_variant: true,
          is_hidden: false,
          name: 'Hoppip',
          number: '1',
          image: '/pokeball.svg',
          owned: false,
          owned_quantity: 0,
        },
        {
          source_kind: 'collection',
          source_id: 'sv2_en',
          source_label: 'Paldea Evolved (EN)',
          item_key: 'collection:sv2_en:sv2-2_en:holo',
          card_id: 'sv2-2_en',
          variant_key: 'holo',
          variant_name: 'Holo',
          is_hidden: true,
          name: 'Skiploom',
          number: '2',
          image: '/pokeball.svg',
          owned: false,
          owned_quantity: 0,
        },
      ],
      sizes: [{ id: '3x3', name: '3×3 Standard (360)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true }],
      read_only: false,
    }),
  }))

  await page.goto('/binders/1')
  await page.getByRole('tab', { name: 'Binder Planner', exact: true }).click()
  await expect(page.getByTestId('binder-flipbook')).toBeVisible()
  // Click front cover to open immediately (cancels the 2s auto-open timer)
  await page.getByRole('button', { name: /Open Collection Variants Binder front cover/i }).click()
  await expect(page.getByText('Inside Cover | Page 1 of 40')).toBeVisible()

  // Placed hidden variant stays in its slot with subtle Hidden badge
  await expect(page.locator('[data-slot="1:0:0"]').getByText('Hidden', { exact: true })).toBeVisible()
  // Only the 1 unplaced non-hidden variant (Stamped Promo) appears in the tray; Normal is matched via legacy_item_key and Skiploom Holo is hidden
  await expect(page.getByRole('button', { name: /Cards \(1\)/ })).toBeVisible()
  await page.getByRole('button', { name: /Cards \(1\)/ }).click()
  const tray = page.getByRole('complementary', { name: 'Unplaced cards tray' })
  await expect(tray.getByText('#1 · Stamped Promo')).toBeVisible()
  await expect(tray.getByText('Skiploom')).toHaveCount(0)
})

test('Pokédex: collapsible generations default collapsed with per-generation Binder Planner switch and National mode support', async ({ page }) => {
  await installBinderPlannerApi(page)
  const pokedexPayload = {
    entries: [
      { entry_id: 'dex-1', dex_number: 1, display_number: '0001', generation: 1, name_en: 'Bulbasaur', owned_cards: 1, preferred_card_owned: true, artwork_url: '/pokeball.svg', sprite_url: '/pokeball.svg' },
      { entry_id: 'dex-152', dex_number: 152, display_number: '0152', generation: 2, name_en: 'Chikorita', owned_cards: 0, preferred_card_owned: false, artwork_url: '/pokeball.svg', sprite_url: '/pokeball.svg' },
    ],
    total: 2,
    owned: 1,
    missing: 1,
    missing_preferred: 0,
  }
  await page.route('**/api/pokedex**', route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/languages')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ languages: [{ code: 'en', label: 'English' }], default_language: 'en' }) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(pokedexPayload) })
  })
  await page.route('**/api/binder-planner/pokedex-mode', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ mode: 'per_generation' }),
  }))

  await page.goto('/pokedex')
  // Generations start collapsed by default (Bulbasaur tile hidden until Kanto is expanded)
  const kantoHeader = page.getByRole('button', { name: /Kanto Gen 1/i })
  await expect(kantoHeader).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByText('Bulbasaur')).toHaveCount(0)

  // Clicking Binder Planner next to Kanto expands Kanto and shows its inline Binder Planner
  const kantoTabs = page.getByRole('tablist', { name: 'Gen 1 Kanto view' })
  await kantoTabs.getByRole('tab', { name: 'Binder Planner', exact: true }).click()
  await expect(kantoHeader).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: 'Create empty binder planner', exact: true })).toBeVisible()

  // Switching to Pokémon tab shows Bulbasaur inside Kanto
  await kantoTabs.getByRole('tab', { name: 'Pokémon', exact: true }).click()
  await expect(page.getByText('Bulbasaur')).toBeVisible()
})

test('Binder Planner: 68x97mm pocket centers 63x88mm card, removes In text, shows >120 special cards, uniform checkboxes, and loads artworks', async ({ page }) => {
  await installBinderPlannerApi(page)
  const samplePngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAADklEQVQI12NgYGBgYAAAAAUAAf8X0XEAAAAASUVORK5CYII='

  await page.route('**/api/binder-planner/artworks/art_demo_1/image**', route => route.fulfill({
    status: 200,
    contentType: 'image/png',
    body: Buffer.from(samplePngBase64, 'base64'),
  }))
  await page.route('**/api/binder-planner/artworks', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      artworks: [{ id: 'art_demo_1', name: 'Charizard Cover Art', image_url: '/api/binder-planner/artworks/art_demo_1/image' }],
    }),
  }))
  await page.route('**/api/binder-planner/sources**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      collections: [
        { kind: 'collection', id: 'sv1_en', name: 'Scarlet & Violet — Very Long Special Edition Expansion Name (EN)', claimed_by: null },
        { kind: 'collection', id: 'sv2_en', name: 'SV2', claimed_by: null },
        { kind: 'collection', id: 'sv3_en', name: 'Obsidian Flames (EN)', claimed_by: null },
      ],
      binders: [{ kind: 'binder', id: '1', name: 'Main Trade & Showcase Collection Binder With Long Title', claimed_by: null }],
      pokedex: [
        { kind: 'pokedex', id: 'gen:1', name: 'Gen 1 · Kanto', claimed_by: null },
        { kind: 'pokedex', id: 'gen:2', name: 'Gen 2 · Johto', claimed_by: null },
      ],
    }),
  }))
  await page.route('**/api/binder-planner/by-source**', route => {
    // 180 cards including special cards beyond index 120 (#223 SIR and #TG01)
    const allCards = Array.from({ length: 180 }, (_, idx) => ({
      source_kind: 'collection',
      source_id: 'sv3_en',
      source_label: 'Obsidian Flames (EN)',
      item_key: `collection:sv3_en:sv3-${idx + 1}:normal`,
      card_id: `sv3-${idx + 1}`,
      variant_key: 'normal',
      variant_name: idx === 178 ? 'Special Illustration Rare' : idx === 179 ? 'Trainer Gallery' : 'Normal',
      is_hidden: false,
      name: idx === 178 ? 'Charizard ex SIR' : idx === 179 ? 'Eevee TG' : `Set Card ${idx + 1}`,
      number: idx === 178 ? '223' : idx === 179 ? 'TG01' : String(idx + 1),
      image: '/pokeball.svg',
      owned: true,
      owned_quantity: 1,
    }))
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        planner: {
          id: 'bp_geom_1',
          name: 'Geometry & Art Binder',
          size_id: '3x3',
          cols: 3,
          rows: 3,
          pages: 40,
          size_locked: true,
          outer_color: '#1e293b',
          inside_color: '#0f172a',
          cover_artwork_id: 'art_demo_1',
          show_cover_title: true,
          linked_sources: [{ kind: 'binder', id: '1' }],
          placements: [
            {
              id: 'pl_card_1',
              type: 'card',
              page: 1,
              row: 0,
              col: 0,
              span_cols: 1,
              span_rows: 1,
              span_spread: false,
              card_ref: {
                source_kind: 'collection',
                source_id: 'sv3_en',
                item_key: 'collection:sv3_en:sv3-1:normal',
                card_id: 'sv3-1',
                variant_key: 'normal',
                variant_name: 'Normal',
                name: 'Set Card 1',
                number: '1',
                image: '/pokeball.svg',
              },
            },
            {
              id: 'pl_art_1',
              type: 'artwork',
              artwork_id: 'art_demo_1',
              page: 1,
              row: 0,
              col: 1,
              span_cols: 1,
              span_rows: 1,
              span_spread: false,
              zoom: 1,
              offset_x: 0,
              offset_y: 0,
            },
          ],
        },
        cards: allCards,
        sizes: [{ id: '3x3', name: '3×3 Standard (360)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true }],
        read_only: false,
      }),
    })
  })

  await page.goto('/binders/1')
  await page.getByRole('tab', { name: 'Binder Planner', exact: true }).click()

  // 1. Front cover artwork loads cleanly before opening
  const coverImg = page.locator('img[alt="Geometry & Art Binder front cover"]')
  await expect(coverImg).toBeVisible()
  expect(await coverImg.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true)

  // Open cover immediately
  await page.getByRole('button', { name: /Open Geometry & Art Binder front cover/i }).click()
  await expect(page.getByText('Inside Cover | Page 1 of 40')).toBeVisible()

  // 2. Placed artwork inside pocket loads cleanly
  const slotArtImg = page.locator('[data-slot="1:0:1"] img[alt="Binder artwork"]')
  await expect(slotArtImg).toBeVisible()
  expect(await slotArtImg.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true)

  // 3. Pocket is 68:97 and card inside is 63:88 of inner pocket centered horizontally & vertically (same frame)
  const { pocketBox, innerWidth, innerHeight, cardBox } = await page.locator('[data-slot="1:0:0"]').evaluate(pocketEl => {
    const cardEl = pocketEl.querySelector('[data-pocket-card]')
    const p = pocketEl.getBoundingClientRect()
    const c = cardEl.getBoundingClientRect()
    return {
      pocketBox: { x: p.x, y: p.y, width: p.width, height: p.height },
      innerWidth: pocketEl.clientWidth,
      innerHeight: pocketEl.clientHeight,
      cardBox: { x: c.x, y: c.y, width: c.width, height: c.height },
    }
  })
  expect(Math.abs(pocketBox.width / pocketBox.height - 68 / 97)).toBeLessThan(0.025)
  expect(Math.abs(cardBox.width / innerWidth - 63 / 68)).toBeLessThan(0.025)
  expect(Math.abs(cardBox.height / innerHeight - 88 / 97)).toBeLessThan(0.025)
  const leftMargin = cardBox.x - pocketBox.x
  const rightMargin = (pocketBox.x + pocketBox.width) - (cardBox.x + cardBox.width)
  const topMargin = cardBox.y - pocketBox.y
  const bottomMargin = (pocketBox.y + pocketBox.height) - (cardBox.y + cardBox.height)
  expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(1.5)
  expect(Math.abs(topMargin - bottomMargin)).toBeLessThanOrEqual(1.5)

  // 4. Show owned / missing displays checkmark without "In" text
  await page.getByLabel('Show owned / missing', { exact: true }).check()
  const ownedBadge = page.getByLabel('Set Card 1 owned', { exact: true })
  await expect(ownedBadge).toBeVisible()
  expect((await ownedBadge.textContent()).trim()).toBe('')

  // 5. Special cards past index 120 (#223 SIR and #TG01) are visible in the Unplaced Cards tray
  await page.getByRole('button', { name: /Cards \(179\)/ }).click()
  const tray = page.getByRole('complementary', { name: 'Unplaced cards tray' })
  await expect(tray.getByText('Charizard ex SIR')).toBeVisible()
  await expect(tray.getByText('#TG01 · Trainer Gallery')).toBeVisible()

  // 6. Checkboxes in Linked & Merged Sources all have identical width & height regardless of label length, and 6+ options show a search bar
  await page.getByRole('button', { name: 'Binder settings', exact: true }).click()
  const settingsDialog = page.getByRole('dialog', { name: 'Binder Planner Settings' })
  const sourceCheckboxes = settingsDialog.locator('input[type="checkbox"]')
  const cbCount = await sourceCheckboxes.count()
  expect(cbCount).toBeGreaterThanOrEqual(6)
  const firstCb = await sourceCheckboxes.nth(0).boundingBox()
  for (let i = 1; i < cbCount; i++) {
    const box = await sourceCheckboxes.nth(i).boundingBox()
    expect(Math.abs(box.width - firstCb.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(box.height - firstCb.height)).toBeLessThanOrEqual(1)
  }
  const sourceSearch = settingsDialog.getByLabel('Search linked sources', { exact: true })
  await expect(sourceSearch).toBeVisible()
  await sourceSearch.fill('Johto')
  await expect(settingsDialog.getByText('Gen 2 · Johto')).toBeVisible()
  await expect(settingsDialog.getByText('SV2')).toHaveCount(0)
  await settingsDialog.getByRole('button', { name: 'Clear search linked sources', exact: true }).click()
  await expect(settingsDialog.getByText('SV2')).toBeVisible()
})

test('Binder Planner: Auto-add fills empty binder in order, Shift turns X X X O into X O X X, and Clear cards / Remove card work', async ({ page }) => {
  let currentPlanner = {
    id: 'bp_autoadd_1',
    name: 'Auto-Add & Shift Binder',
    size_id: '3x3',
    cols: 3,
    rows: 3,
    pages: 40,
    size_locked: true,
    outer_color: '#1e293b',
    inside_color: '#0f172a',
    linked_sources: [{ kind: 'binder', id: '1' }],
    placements: [],
  }
  const threeCards = [
    { source_kind: 'binder', source_id: '1', source_label: 'Binder', item_key: 'binder:1:1', card_id: 'base1-1', name: 'Bulbasaur', number: '1', image: '/pokeball.svg', owned: true, owned_quantity: 1 },
    { source_kind: 'binder', source_id: '1', source_label: 'Binder', item_key: 'binder:1:2', card_id: 'base1-2', name: 'Ivysaur', number: '2', image: '/pokeball.svg', owned: true, owned_quantity: 1 },
    { source_kind: 'binder', source_id: '1', source_label: 'Binder', item_key: 'binder:1:3', card_id: 'base1-3', name: 'Venusaur', number: '3', image: '/pokeball.svg', owned: false, owned_quantity: 0 },
  ]
  await installBinderPlannerApi(page, { initialPlanner: currentPlanner })
  await page.route('**/api/binder-planner/by-source**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      planner: currentPlanner,
      cards: threeCards,
      sizes: [{ id: '3x3', name: '3×3 Standard (360)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true }],
      read_only: false,
    }),
  }))
  await page.route('**/api/binder-planner/planners/bp_autoadd_1', route => {
    const body = route.request().postDataJSON() || {}
    if (Array.isArray(body.placements)) currentPlanner = { ...currentPlanner, placements: body.placements }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        planner: currentPlanner,
        cards: threeCards,
        sizes: [{ id: '3x3', name: '3×3 Standard (360)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true }],
        read_only: false,
      }),
    })
  })

  await page.goto('/binders/1')
  await page.getByRole('tab', { name: 'Binder Planner', exact: true }).click()

  // 1. Empty binder offers Auto-add; clicking it places Bulbasaur, Ivysaur, Venusaur into 1:0:0, 1:0:1, 1:0:2 (X X X O)
  await page.getByRole('button', { name: 'Auto-add', exact: true }).click()
  await expect(page.locator('[data-slot="1:0:0"] img[alt="Bulbasaur"]')).toBeVisible()
  await expect(page.locator('[data-slot="1:0:1"] img[alt="Ivysaur"]')).toBeVisible()
  await expect(page.locator('[data-slot="1:0:2"] img[alt="Venusaur"]')).toBeVisible()
  await expect(page.locator('[data-slot="1:1:0"] img')).toHaveCount(0)
  // Auto-add is no longer shown when binder is not empty; Clear cards is shown instead
  await expect(page.getByRole('button', { name: 'Auto-add', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Clear cards', exact: true })).toBeVisible()

  // 2. Click second X (Ivysaur at 1:0:1) and click "Shift forward" -> becomes X O X X (1:0:0=Bulbasaur, 1:0:1=empty, 1:0:2=Ivysaur, 1:1:0=Venusaur)
  await page.locator('[data-slot="1:0:1"]').click()
  await page.getByRole('button', { name: 'Shift forward', exact: true }).click()
  await expect(page.locator('[data-slot="1:0:0"] img[alt="Bulbasaur"]')).toBeVisible()
  await expect(page.locator('[data-slot="1:0:1"] img')).toHaveCount(0)
  await expect(page.locator('[data-slot="1:0:2"] img[alt="Ivysaur"]')).toBeVisible()
  await expect(page.locator('[data-slot="1:1:0"] img[alt="Venusaur"]')).toBeVisible()

  // 3. One-by-one removal from selected card action bar removes Ivysaur
  await page.getByRole('button', { name: 'Remove card', exact: true }).click()
  await expect(page.locator('[data-slot="1:0:2"] img')).toHaveCount(0)

  // 4. Clear cards returns all remaining placed cards to tray and re-enables Auto-add
  await page.getByRole('button', { name: 'Clear cards', exact: true }).click()
  await page.getByRole('dialog', { name: 'Remove all placed cards', exact: true }).getByRole('button', { name: 'Remove all cards', exact: true }).click()
  await expect(page.getByRole('button', { name: /Cards \(3\)/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Auto-add', exact: true })).toBeVisible()
})

test('Artwork Tool: zooming out/in adjusts unclipped crop, shapes artwork like a card, and Export PDF has no bottom-left label', async ({ page }) => {
  let currentPlanner = {
    id: 'bp_artcrop_1',
    name: 'Artwork Crop Binder',
    size_id: '3x3',
    cols: 3,
    rows: 3,
    pages: 40,
    size_locked: true,
    outer_color: '#1e293b',
    inside_color: '#0f172a',
    linked_sources: [{ kind: 'binder', id: '1' }],
    placements: [],
  }
  const wideSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160"><rect width="320" height="160" fill="#2563eb"/></svg>'
  await installBinderPlannerApi(page, { initialPlanner: currentPlanner })
  await page.route('**/api/binder-planner/artworks/art_wide_1/image**', route => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: wideSvg,
  }))
  await page.route('**/api/binder-planner/artworks', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      artworks: [{ id: 'art_wide_1', name: 'Wide Panorama', width: 320, height: 160, image_url: '/api/binder-planner/artworks/art_wide_1/image' }],
    }),
  }))
  await page.route('**/api/binder-planner/by-source**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      planner: currentPlanner,
      cards: [],
      sizes: [{ id: '3x3', name: '3×3 Standard (360)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true }],
      read_only: false,
    }),
  }))
  await page.route('**/api/binder-planner/planners/bp_artcrop_1', route => {
    const body = route.request().postDataJSON() || {}
    if (Array.isArray(body.placements)) currentPlanner = { ...currentPlanner, placements: body.placements }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        planner: currentPlanner,
        cards: [],
        sizes: [{ id: '3x3', name: '3×3 Standard (360)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true }],
        read_only: false,
      }),
    })
  })

  await page.goto('/binders/1')
  await page.getByRole('tab', { name: 'Binder Planner', exact: true }).click()
  await page.getByRole('button', { name: /Open Artwork Crop Binder front cover/i }).click()

  // Open Artwork modal: preview frame must have 63:88 card shape with rounded card corners
  await page.getByRole('button', { name: 'Artwork', exact: true }).click()
  const preview = page.getByTestId('artwork-crop-preview')
  await expect(preview).toBeVisible()
  const previewBox = await preview.boundingBox()
  expect(Math.abs(previewBox.width / previewBox.height - 63 / 88)).toBeLessThan(0.02)
  const borderRadius = await preview.evaluate(el => getComputedStyle(el).borderTopLeftRadius)
  expect(parseFloat(borderRadius)).toBeGreaterThan(4)

  // Measure unclipped image width at zoom=1 vs zoom=0.4: zooming out shrinks rendered width smoothly without object-cover clipping
  const imgInPreview = preview.locator('img')
  const widthAt100 = (await imgInPreview.boundingBox()).width
  expect(widthAt100).toBeGreaterThan(previewBox.width * 2.5) // Wide 2:1 image unclipped inside 63:88 frame
  await page.getByLabel('Artwork zoom', { exact: true }).fill('0.4')
  const widthAt40 = (await imgInPreview.boundingBox()).width
  expect(Math.abs(widthAt40 / widthAt100 - 0.4)).toBeLessThan(0.05)

  // Place into Page 1 Row 1 Col 1 and verify placed pocket artwork preserves zoom=0.4 and rounded card shape
  await page.getByRole('button', { name: 'Select & place in binder', exact: true }).click()
  await page.locator('[data-slot="1:0:0"]').click()
  const placedCardFrame = page.locator('[data-slot="1:0:0"] [data-pocket-artwork]')
  await expect(placedCardFrame).toBeVisible()
  const placedRadius = await placedCardFrame.evaluate(el => getComputedStyle(el).borderTopLeftRadius)
  expect(parseFloat(placedRadius)).toBeGreaterThan(1.5)
  const appliedTransform = await placedCardFrame.evaluate(el => el.firstElementChild.firstElementChild.style.transform)
  expect(appliedTransform).toContain('scale(0.4)')

  // Open Export Art PDF modal: verify slot/page bottom-left label option is completely gone
  await page.getByRole('button', { name: 'Export Art PDF', exact: true }).click()
  const exportDialog = page.getByRole('dialog', { name: 'Export Artwork Cards PDF', exact: true })
  await expect(exportDialog).toBeVisible()
  await expect(exportDialog.getByText(/slot labels/i)).toHaveCount(0)
})

test('Binder Planner: Pokédex placeholder proxy images are never marked owned and are treated as missing', async ({ page }) => {
  const planner = {
    id: 'bp_proxy_1',
    name: 'Gen 1 Pokédex Binder',
    size_id: '3x3',
    cols: 3,
    rows: 3,
    pages: 40,
    size_locked: true,
    outer_color: '#1e293b',
    inside_color: '#0f172a',
    linked_sources: [{ kind: 'pokedex', id: 'gen:1' }],
    placements: [
      {
        id: 'p_placeholder_1',
        type: 'card',
        page: 1,
        row: 0,
        col: 0,
        span_cols: 1,
        span_rows: 1,
        span_spread: false,
        card_ref: {
          source_kind: 'pokedex',
          source_id: 'gen:1',
          item_key: 'pokedex:gen:1:1',
          card_id: null,
          pokedex_entry_id: '1',
          is_placeholder: true,
          name: 'Bulbasaur',
          number: '#001',
          image: '/pokeball.svg',
        },
      },
      {
        id: 'p_owned_1',
        type: 'card',
        page: 1,
        row: 0,
        col: 1,
        span_cols: 1,
        span_rows: 1,
        span_spread: false,
        card_ref: {
          source_kind: 'pokedex',
          source_id: 'gen:1',
          item_key: 'pokedex:gen:1:4',
          card_id: 'base1-46_en',
          pokedex_entry_id: '4',
          is_placeholder: false,
          name: 'Charmander',
          number: '#004',
          image: '/pokeball.svg',
        },
      },
    ],
  }
  const cards = [
    {
      source_kind: 'pokedex',
      source_id: 'gen:1',
      source_label: 'Gen 1 Pokédex',
      item_key: 'pokedex:gen:1:1',
      card_id: null,
      pokedex_entry_id: '1',
      is_placeholder: true,
      name: 'Bulbasaur',
      number: '#001',
      image: '/pokeball.svg',
      owned: true, // Defensive check: even if stale payload marks a placeholder owned, UI treats it as missing
      owned_quantity: 2,
    },
    {
      source_kind: 'pokedex',
      source_id: 'gen:1',
      source_label: 'Gen 1 Pokédex',
      item_key: 'pokedex:gen:1:4',
      card_id: 'base1-46_en',
      pokedex_entry_id: '4',
      is_placeholder: false,
      name: 'Charmander',
      number: '#004',
      image: '/pokeball.svg',
      owned: true,
      owned_quantity: 1,
    },
    {
      source_kind: 'pokedex',
      source_id: 'gen:1',
      source_label: 'Gen 1 Pokédex',
      item_key: 'pokedex:gen:1:7',
      card_id: null,
      pokedex_entry_id: '7',
      is_placeholder: true,
      name: 'Squirtle',
      number: '#007',
      image: '/pokeball.svg',
      owned: true,
      owned_quantity: 1,
    },
  ]

  await installBinderPlannerApi(page, { initialPlanner: planner })
  await page.route('**/api/binder-planner/by-source**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      planner,
      cards,
      sizes: [{ id: '3x3', name: '3×3 Standard (360)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true }],
      read_only: false,
    }),
  }))

  await page.goto('/binders/1')
  await page.getByRole('tab', { name: 'Binder Planner', exact: true }).click()
  const placeholderSlot = page.locator('[data-slot="1:0:0"]')
  await expect(placeholderSlot).toBeVisible()

  await page.getByLabel('Show owned / missing', { exact: true }).check()

  // Placed placeholder (Bulbasaur) is treated as missing, never owned
  await expect(placeholderSlot).toHaveClass(/binder-pocket--missing/)
  await expect(placeholderSlot).not.toHaveClass(/binder-pocket--owned/)
  await expect(page.getByLabel('Bulbasaur owned', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Bulbasaur missing', { exact: true })).toBeVisible()

  // Placed owned preferred card (Charmander) is still marked owned
  const ownedSlot = page.locator('[data-slot="1:0:1"]')
  await expect(ownedSlot).toHaveClass(/binder-pocket--owned/)
  await expect(page.getByLabel('Charmander owned', { exact: true })).toBeVisible()

  // Unplaced placeholder (Squirtle) in Cards drawer is also treated as missing, never owned
  await page.getByRole('button', { name: /Cards \(/ }).click()
  await page.getByLabel('Show Pokédex placeholders (no preferred card)', { exact: true }).check()
  await expect(page.getByLabel('Squirtle owned', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Squirtle missing', { exact: true })).toBeVisible()
})

test('Artwork Manager: grouped cover dropdown, rename/regroup in manager, and select as binder cover', async ({ page }) => {
  let artworks = [
    { id: 'art_kanto', name: 'IMG_4821', group: 'Covers', width: 630, height: 880, image_url: '/pokeball.svg' },
    { id: 'art_spread', name: 'Panorama', group: 'Spreads', width: 1260, height: 880, image_url: '/pokeball.svg' },
    { id: 'art_loose', name: 'Random Note', group: null, width: 630, height: 880, image_url: '/pokeball.svg' },
  ]
  await installBinderPlannerApi(page, { initialPlanner: null })
  await page.route('**/api/binder-planner/artworks', route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { artworks } })
    }
    return route.continue()
  })
  await page.route('**/api/binder-planner/artworks/*', route => {
    const req = route.request()
    const id = req.url().split('/').pop()
    if (req.method() === 'PUT') {
      const body = req.postDataJSON() || {}
      artworks = artworks.map(item => (
        item.id === id
          ? { ...item, name: body.name ?? item.name, group: body.group !== undefined ? (body.group || null) : item.group }
          : item
      ))
      return route.fulfill({ json: artworks.find(item => item.id === id) })
    }
    return route.continue()
  })

  await page.goto('/binders/1')
  await page.getByRole('tab', { name: 'Binder Planner', exact: true }).click()

  // Front cover dropdown groups artworks under <optgroup> sections and provides optional Name & Group upload inputs
  const coverSelect = page.getByLabel('Front cover image', { exact: true })
  await expect(coverSelect.locator('optgroup[label="Covers"] option', { hasText: 'IMG_4821' })).toHaveCount(1)
  await expect(coverSelect.locator('optgroup[label="Spreads"] option', { hasText: 'Panorama' })).toHaveCount(1)
  await expect(coverSelect.locator('optgroup[label="Ungrouped"] option', { hasText: 'Random Note' })).toHaveCount(1)
  await expect(page.getByLabel('Cover upload name', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Cover upload group', { exact: true })).toBeVisible()

  // Open Artwork Manager, verify it can be closed via Close button and reopened, verify uniform portrait tiles & click-to-zoom preview, filter, rename/regroup, and select
  await page.getByRole('button', { name: 'Manage artworks', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Artwork Manager', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(dialog).toHaveCount(0)

  await page.getByRole('button', { name: 'Manage artworks', exact: true }).click()
  await expect(dialog).toBeVisible()

  // All artwork image tiles share the exact same vertical (portrait) dimensions and clicking opens the full-screen zoom preview
  const mediaTiles = dialog.locator('[data-artwork-tile-media]')
  await expect(mediaTiles).toHaveCount(3)
  const firstTileBox = await mediaTiles.nth(0).boundingBox()
  expect(firstTileBox.height).toBeGreaterThan(firstTileBox.width)
  for (let i = 1; i < 3; i++) {
    const box = await mediaTiles.nth(i).boundingBox()
    expect(Math.abs(box.height - firstTileBox.height)).toBeLessThanOrEqual(1)
  }
  await dialog.getByRole('button', { name: 'Preview artwork IMG_4821', exact: true }).click()
  const zoomDialog = page.getByRole('dialog', { name: /IMG_4821/ })
  await expect(zoomDialog).toBeVisible()
  await zoomDialog.getByRole('button', { name: /close/i }).click()
  await expect(zoomDialog).toHaveCount(0)

  await dialog.getByRole('button', { name: 'Covers (1)', exact: true }).click()
  await expect(dialog.getByText('IMG_4821')).toBeVisible()
  await expect(dialog.getByText('Panorama')).toHaveCount(0)

  await dialog.getByRole('button', { name: 'Edit artwork IMG_4821', exact: true }).click()
  await dialog.getByLabel('Edit name for IMG_4821', { exact: true }).fill('Kanto Cover')
  await dialog.getByLabel('Edit group for IMG_4821', { exact: true }).fill('Gen 1')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()

  await dialog.getByRole('button', { name: 'Gen 1 (1)', exact: true }).click()
  await expect(dialog.getByText('Kanto Cover')).toBeVisible()
  await dialog.getByRole('button', { name: 'Use', exact: true }).click()

  await expect(dialog).toHaveCount(0)
  await expect(coverSelect).toHaveValue('art_kanto')
  await expect(coverSelect.locator('optgroup[label="Gen 1"] option', { hasText: 'Kanto Cover' })).toHaveCount(1)
})
