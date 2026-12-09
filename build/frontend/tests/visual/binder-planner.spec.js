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
          entries: [],
          currency: 'EUR',
        },
      })
    }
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

  // Create an empty binder planner
  await page.getByRole('button', { name: 'Create empty binder planner', exact: true }).click()
  await expect(page.getByTestId('binder-flipbook')).toBeVisible()
  await expect(page.getByText('Inside Cover | Page 1 of 40')).toBeVisible()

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
