/**
 * Deterministic stateful sample-data API harness + virtual camera for clickable
 * Playwright E2E tests. Runs strictly in memory — zero touch to live DBs or .env.
 */

const READ_ONLY_POST_PATHS = new Set([
  '/api/cart/quote',
  '/api/cart/resolve-selection',
  '/api/proxies/resolve-decklist',
  '/api/saved-views/resolve',
  '/api/saved-views/summary',
  '/api/recognize/public',
  '/api/logs/feature-event',
])

export function makeCardSvg(title, subtitle, accent = '#f5c842') {
  const safeTitle = String(title).replace(/[<>&"']/g, '')
  const safeSub = String(subtitle).replace(/[<>&"']/g, '')
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 250 350">',
    '<rect width="250" height="350" rx="18" fill="#121728"/>',
    `<rect x="10" y="10" width="230" height="330" rx="14" fill="none" stroke="${accent}" stroke-width="5"/>`,
    `<text x="24" y="46" fill="#ffffff" font-family="sans-serif" font-size="20" font-weight="bold">${safeTitle}</text>`,
    `<circle cx="125" cy="155" r="54" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="4"/>`,
    '<circle cx="125" cy="155" r="14" fill="#ffffff"/>',
    `<text x="24" y="290" fill="#cbd5e1" font-family="sans-serif" font-size="14">${safeSub}</text>`,
    '<text x="24" y="316" fill="#94a3b8" font-family="sans-serif" font-size="11">PokeVault Sample Fixture</text>',
    '</svg>',
  ].join('')
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
}

export const SAMPLE_ADMIN = {
  id: 1,
  username: 'TrainerAsh',
  role: 'admin',
  must_change_password: false,
  avatar_id: null,
}

export function createSampleState(overrides = {}) {
  const artPikachu = makeCardSvg('Pikachu', 'OBF #025 · EN', '#f5c842')
  const artPikachuRev = makeCardSvg('Pikachu (Rev)', 'OBF #025 · Reverse', '#38bdf8')
  const artCharizard = makeCardSvg('Charizard ex', 'OBF #125 · EN', '#ef4444')
  const artEevee = makeCardSvg('Eevee', 'MEW #133 · EN', '#c084fc')
  const artRaichu = makeCardSvg('Raichu', 'PAL #064 · EN', '#fb923c')

  const cards = [
    {
      id: 'sv3-25_en',
      tcg_card_id: 'sv3-25',
      name: 'Pikachu',
      number: '025',
      localId: '025',
      rarity: 'Common',
      lang: 'en',
      set_id: 'sv3',
      set_ref: { id: 'sv3_en', tcg_set_id: 'sv3', name: 'Obsidian Flames', abbreviation: 'OBF', release_date: '2023-08-11' },
      images_small: artPikachu,
      images_large: artPikachu,
      price_market: 12.5,
      price_trend: 12.5,
      variants: [
        { key: 'normal', name: 'Normal', variant_id: 101, image_url: artPikachu, price: 12.5, price_quote: { amount: 12.5, currency: 'EUR', source: 'Sample' } },
        { key: 'reverse', name: 'Reverse Holo', variant_id: 102, image_url: artPikachuRev, price: 18.0, price_quote: { amount: 18.0, currency: 'EUR', source: 'Sample' } },
      ],
    },
    {
      id: 'sv3-125_en',
      tcg_card_id: 'sv3-125',
      name: 'Charizard ex',
      number: '125',
      localId: '125',
      rarity: 'Double Rare',
      lang: 'en',
      set_id: 'sv3',
      set_ref: { id: 'sv3_en', tcg_set_id: 'sv3', name: 'Obsidian Flames', abbreviation: 'OBF', release_date: '2023-08-11' },
      images_small: artCharizard,
      images_large: artCharizard,
      price_market: 42.0,
      price_trend: 42.0,
      variants: [
        { key: 'holo', name: 'Normal Holo', variant_id: 201, image_url: artCharizard, price: 42.0, price_quote: { amount: 42.0, currency: 'EUR', source: 'Sample' } },
      ],
    },
    {
      id: 'sv3pt5-133_en',
      tcg_card_id: 'sv3pt5-133',
      name: 'Eevee',
      number: '133',
      localId: '133',
      rarity: 'Common',
      lang: 'en',
      set_id: 'sv3pt5',
      set_ref: { id: 'sv3pt5_en', tcg_set_id: 'sv3pt5', name: 'Scarlet & Violet 151', abbreviation: 'MEW', release_date: '2023-09-22' },
      images_small: artEevee,
      images_large: artEevee,
      price_market: 4.5,
      price_trend: 4.5,
      variants: [
        { key: 'normal', name: 'Normal', variant_id: 301, image_url: artEevee, price: 4.5, price_quote: { amount: 4.5, currency: 'EUR', source: 'Sample' } },
        { key: 'reverse', name: 'Reverse Holo', variant_id: 302, image_url: artEevee, price: 7.0, price_quote: { amount: 7.0, currency: 'EUR', source: 'Sample' } },
      ],
    },
    {
      id: 'sv2-64_en',
      tcg_card_id: 'sv2-64',
      name: 'Raichu',
      number: '064',
      localId: '064',
      rarity: 'Rare',
      lang: 'en',
      set_id: 'sv2',
      set_ref: { id: 'sv2_en', tcg_set_id: 'sv2', name: 'Paldea Evolved', abbreviation: 'PAL', release_date: '2023-06-09' },
      images_small: artRaichu,
      images_large: artRaichu,
      price_market: 8.0,
      price_trend: 8.0,
      variants: [
        { key: 'normal', name: 'Normal', variant_id: 401, image_url: artRaichu, price: 8.0, price_quote: { amount: 8.0, currency: 'EUR', source: 'Sample' } },
      ],
    },
  ]

  const shops = [
    {
      id: 1,
      name: 'SpaceCardsKE',
      slug: 'spacecardske',
      provider: 'cardmarket',
      url: 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers',
      seller_username: 'SpaceCardsKE',
      icon: 'store',
      description: 'Public featured shop with singles.',
      is_hidden: false,
      is_public: true,
      is_favorite: true,
      last_synced_at: '2026-12-18T10:00:00Z',
      last_checked_at: '2026-12-18T10:00:00Z',
      last_sync_status: 'ok',
      offer_counts: { total: 3, singles: 2, other: 1, matched: 2, new: 1, total_quantity: 5 },
    },
    {
      id: 2,
      name: 'Kartovo-net',
      slug: 'kartovo-net',
      provider: 'cardmarket',
      url: 'https://www.cardmarket.com/en/Pokemon/Users/Kartovo-net/Offers',
      seller_username: 'Kartovo-net',
      icon: 'sparkles',
      description: 'Admin-only private tracked shop.',
      is_hidden: false,
      is_public: false,
      is_favorite: false,
      last_synced_at: '2026-12-18T09:00:00Z',
      last_checked_at: '2026-12-18T09:00:00Z',
      last_sync_status: 'ok',
      offer_counts: { total: 1, singles: 1, other: 0, matched: 1, new: 0, total_quantity: 1 },
    },
  ]

  const shopOffers = {
    1: [
      {
        id: 101,
        shop_id: 1,
        category: 'singles',
        category_label: 'Singles',
        product_name: 'Pikachu (OBF 025)',
        set_name: 'Obsidian Flames',
        card_number: '025',
        product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Obsidian-Flames/Pikachu',
        language: 'en',
        condition: 'NM',
        is_reverse_holo: false,
        is_foil: false,
        is_first_edition: false,
        price: 11.0,
        currency: 'EUR',
        quantity: 2,
        card_id: 'sv3-25_en',
        variant_key: 'normal',
        match_confidence: 'exact_product',
        is_active: true,
        is_new: true,
        ownership: { owned_quantity: 0, needed_quantity: 1, wishlisted: false, status: 'needed' },
        card: cards[0],
      },
      {
        id: 102,
        shop_id: 1,
        category: 'singles',
        category_label: 'Singles',
        product_name: 'Charizard ex (OBF 125)',
        set_name: 'Obsidian Flames',
        card_number: '125',
        product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Obsidian-Flames/Charizard-ex',
        language: 'en',
        condition: 'EX',
        is_reverse_holo: false,
        is_foil: true,
        is_first_edition: false,
        price: 38.5,
        currency: 'EUR',
        quantity: 1,
        card_id: 'sv3-125_en',
        variant_key: 'holo',
        match_confidence: 'exact_product',
        is_active: true,
        is_new: false,
        ownership: { owned_quantity: 1, needed_quantity: 0, wishlisted: false, status: 'owned' },
        card: cards[1],
      },
      {
        id: 103,
        shop_id: 1,
        category: 'other',
        category_label: 'Boosters',
        product_name: 'Obsidian Flames Booster Pack',
        set_name: 'Obsidian Flames',
        card_number: null,
        product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Boosters/Obsidian-Flames',
        language: 'en',
        condition: 'NM',
        is_reverse_holo: false,
        is_foil: false,
        is_first_edition: false,
        price: 4.5,
        currency: 'EUR',
        quantity: 2,
        card_id: null,
        variant_key: null,
        match_confidence: 'unmatched',
        is_active: true,
        is_new: false,
        ownership: null,
        card: null,
      },
    ],
    2: [
      {
        id: 201,
        shop_id: 2,
        category: 'singles',
        category_label: 'Singles',
        product_name: 'Eevee (MEW 133)',
        set_name: 'Scarlet & Violet 151',
        card_number: '133',
        product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/151/Eevee',
        language: 'en',
        condition: 'NM',
        is_reverse_holo: false,
        is_foil: false,
        is_first_edition: false,
        price: 4.0,
        currency: 'EUR',
        quantity: 1,
        card_id: 'sv3pt5-133_en',
        variant_key: 'normal',
        match_confidence: 'exact_product',
        is_active: true,
        is_new: false,
        ownership: null,
        card: cards[2],
      },
    ],
  }

  const savedViews = [
    {
      id: 'view-space-deals',
      name: 'Missing at SpaceCardsKE',
      description: 'Cards missing from collection that are in stock at SpaceCardsKE.',
      is_favorite: true,
      is_public: true,
      creator_type: 'admin',
      card_count: 2,
      created_at: '2026-12-10T10:00:00Z',
      definition: {
        operation: 'source',
        sort: 'best_deal',
        source: { scope: 'collections', status: 'missing', language: 'en', shop_availability: 'selected', shop_ids: [1] },
      },
    },
    {
      id: 'view-holos',
      name: 'Obsidian Flames Chase',
      description: 'Key Obsidian Flames cards.',
      is_favorite: false,
      is_public: true,
      creator_type: 'admin',
      card_count: 2,
      created_at: '2026-12-11T10:00:00Z',
      definition: {
        operation: 'source',
        sort: 'release_desc',
        source: { scope: 'collections', status: 'all', language: 'en' },
      },
    },
  ]

  const settings = {
    language: 'en',
    currency: 'EUR',
    trainer_name: 'TrainerAsh',
    fx_rate_type: 'exchangeRate',
    preferred_price_source: 'pricecharting',
    price_primary: 'trend',
    price_display: '["trend","market","low"]',
    tcgdex_sync_languages: 'en',
    cross_language_price_fallback: 'true',
    cross_language_image_fallback: 'true',
    scanner_enabled: 'false',
    scanner_engine: 'image_hash',
    public_shops_enabled: 'true',
    public_proxies_enabled: 'true',
    public_scanner_enabled: 'true',
    public_binder_planner_enabled: 'true',
    public_trade_calculator_enabled: 'true',
    public_logo_generator_enabled: 'true',
    debug_mode: 'false',
    public_profiles_enabled: 'false',
    prefer_own_card_photos: 'false',
    ...(overrides.settings || {}),
  }

  return {
    settings,
    cards,
    shops,
    shopOffers,
    savedViews,
    collection: [
      { id: 501, card_id: cards[0].id, card: cards[0], quantity: 2, variant: 'Normal', condition: 'NM', lang: 'en', price: 12.5 },
      { id: 502, card_id: cards[3].id, card: cards[3], quantity: 1, variant: 'Normal', condition: 'NM', lang: 'en', price: 8.0 },
    ],
    trades: [
      {
        id: 1,
        partner_name: 'League Friend',
        trade_date: '2026-12-12',
        notes: 'Initial trade',
        outgoing_total_eur: 8.0,
        incoming_total_eur: 12.5,
        items: [],
      },
    ],
    adminCart: overrides.adminCart || {
      items: [{ card_id: cards[0].id, variant_key: 'normal', quantity: 2, kind: 'raw', company: 'PSA', grade: '10', special: 'standard' }],
      revision: 1,
      buy_percent: 85,
    },
    sharedCarts: {
      ['S'.repeat(32)]: {
        items: [
          { card_id: cards[0].id, variant_key: 'normal', quantity: 2, kind: 'raw', company: 'PSA', grade: '10', special: 'standard', available: false, available_quantity: 0, buy_price: null, buy_currency: null },
          { card_id: cards[1].id, variant_key: 'holo', quantity: 1, kind: 'raw', company: 'PSA', grade: '10', special: 'standard', available: false, available_quantity: 0, buy_price: null, buy_currency: null },
        ],
        buy_percent: 85,
        editable: false,
        availability_mode: 'device',
        revision: 0,
        created_at: '2026-12-18T10:00:00Z',
        expires_at: null,
        creator_type: 'admin',
      },
      ['E'.repeat(32)]: {
        items: [
          { card_id: cards[0].id, variant_key: 'normal', quantity: 2, kind: 'raw', company: 'PSA', grade: '10', special: 'standard', available: false, available_quantity: 0, buy_price: null, buy_currency: null },
        ],
        buy_percent: 100,
        editable: true,
        availability_mode: 'shared',
        revision: 0,
        created_at: '2026-12-18T10:00:00Z',
        expires_at: null,
        creator_type: 'admin',
      },
      ...(overrides.sharedCarts || {}),
    },
    lists: [
      { id: 1, name: 'Favorite Cards', type: 'binder', description: 'Shared binder', color: '#f5c842', is_public: true, entry_count: 2, owned_quantity: 1, required_quantity: 2, collected_quantity: 1, owned_value: 12.5, owned_value_quote: { amount: 12.5, currency: 'EUR' }, currency: 'EUR' },
      { id: 2, name: 'Charizard Deck', type: 'deck', description: 'Standard deck', color: '#86cf8b', format: 'Standard', target_size: 60, is_public: false, entry_count: 1, owned_quantity: 1, required_quantity: 4, collected_quantity: 1, owned_value: 42.0, owned_value_quote: { amount: 42.0, currency: 'EUR' }, currency: 'EUR' },
      { id: 3, name: 'PSA 10 Slabs', type: 'graded', description: 'Graded showcase', color: '#a78bfa', is_public: true, entry_count: 1, owned_quantity: 1, required_quantity: 1, collected_quantity: 1, owned_value: 42.0, owned_value_quote: { amount: 42.0, currency: 'EUR' }, currency: 'EUR' },
    ],
    nextId: 1000,
  }
}

export async function installVirtualCamera(page) {
  await page.addInitScript(() => {
    if (!navigator.mediaDevices) return
    try {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async () => {
          const canvas = document.createElement('canvas')
          canvas.width = 640
          canvas.height = 480
          const ctx = canvas.getContext('2d')
          ctx.fillStyle = '#14192a'
          ctx.fillRect(0, 0, 640, 480)
          ctx.fillStyle = '#f5c842'
          ctx.fillRect(210, 50, 220, 360)
          ctx.fillStyle = '#111827'
          ctx.font = 'bold 26px sans-serif'
          ctx.fillText('SAMPLE CARD', 228, 105)
          for (let y = 145; y < 350; y += 28) ctx.fillRect(230, y, 180, 10)
          return canvas.captureStream(10)
        },
      })
      Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
        configurable: true,
        value: async () => [],
      })
    } catch {
      // Ignore read-only mediaDevices.
    }
  })
}

export async function installSampleApp(page, { role = 'guest', state: sharedState = null, settingsOverride = {}, stateOverrides = {}, virtualCamera = true } = {}) {
  const state = sharedState || createSampleState({ ...stateOverrides, settings: settingsOverride })
  if (sharedState && Object.keys(settingsOverride).length) {
    Object.assign(state.settings, settingsOverride)
  }

  const requests = []
  const writes = []
  const dbWrites = []
  const pageErrors = []

  page.on('pageerror', error => pageErrors.push(error.message))

  if (virtualCamera) {
    await installVirtualCamera(page)
  }

  if (role === 'admin') {
    await page.addInitScript(adminUser => {
      if (!sessionStorage.getItem('e2e-seeded-auth')) {
        localStorage.setItem('token', 'e2e-admin-token')
        localStorage.setItem('user', JSON.stringify(adminUser))
        sessionStorage.setItem('e2e-seeded-auth', '1')
      }
    }, SAMPLE_ADMIN)
  } else {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('e2e-cleared-auth')) {
        localStorage.removeItem('token')
        localStorage.removeItem('user')
        sessionStorage.setItem('e2e-cleared-auth', '1')
      }
    })
  }

  const shopAvailForCard = cardId => {
    const out = []
    for (const shop of state.shops) {
      if (shop.is_hidden) continue
      if (role !== 'admin' && !shop.is_public) continue
      for (const offer of state.shopOffers[shop.id] || []) {
        if (offer.card_id === cardId && offer.is_active) {
          out.push({
            shop_id: shop.id,
            shop_name: shop.name,
            shop_icon: shop.icon,
            shop_is_favorite: shop.is_favorite,
            price: offer.price,
            currency: offer.currency,
            quantity: offer.quantity,
            condition: offer.condition,
            language: offer.language,
            product_url: offer.product_url,
            match_confidence: offer.match_confidence,
          })
        }
      }
    }
    return out
  }

  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const isAdminReq = Boolean(request.headers().authorization) || role === 'admin'
    let body = null
    try {
      if (request.postData() && request.headers()['content-type']?.includes('application/json')) {
        body = request.postDataJSON()
      }
    } catch { /* non-JSON body */ }

    requests.push({ method, path, query: url.search, body })
    if (!['GET', 'HEAD'].includes(method)) {
      writes.push({ method, path, body })
      if (!READ_ONLY_POST_PATHS.has(path)) {
        dbWrites.push({ method, path, body })
      }
    }

    // Auth
    if (path === '/api/auth/mode') {
      return route.fulfill({ json: { multi_user: true, locked: true, setup_required: false } })
    }
    if (path === '/api/auth/me') {
      return isAdminReq ? route.fulfill({ json: SAMPLE_ADMIN }) : route.fulfill({ status: 401, json: { detail: 'Not authenticated' } })
    }

    // Settings
    if (path === '/api/settings/' || path === '/api/settings') {
      if (method === 'PUT' && body) {
        Object.assign(state.settings, body)
      }
      return route.fulfill({ json: state.settings })
    }
    if (path === '/api/settings/public-pricing') {
      return route.fulfill({
        json: {
          currency: state.settings.currency,
          price_primary: state.settings.price_primary,
          preferred_price_source: state.settings.preferred_price_source,
          fx_rate_type: state.settings.fx_rate_type,
          cross_language_price_fallback: state.settings.cross_language_price_fallback,
          public_shops_enabled: state.settings.public_shops_enabled,
          public_proxies_enabled: state.settings.public_proxies_enabled,
          public_scanner_enabled: state.settings.public_scanner_enabled,
          public_binder_planner_enabled: state.settings.public_binder_planner_enabled,
          public_trade_calculator_enabled: state.settings.public_trade_calculator_enabled,
          public_logo_generator_enabled: state.settings.public_logo_generator_enabled,
        },
      })
    }
    if (path === '/api/settings/currencies') {
      return route.fulfill({
        json: {
          currencies: [
            { code: 'EUR', name: 'Euro', symbol: '€', available: true, selectable: true },
            { code: 'USD', name: 'US Dollar', symbol: '$', available: true, selectable: true },
          ],
        },
      })
    }
    if (path === '/api/settings/exchange-rate') {
      return route.fulfill({ json: { rate: 1, stale: false, provider_date: '2026-12-18' } })
    }
    if (path === '/api/settings/public-contacts') {
      return route.fulfill({ json: { contacts: [] } })
    }
    if (path === '/api/settings/contacts') {
      return route.fulfill({ json: { discord: { value: '', visible: false }, email: { value: '', visible: false }, instagram: { value: '', visible: false } } })
    }
    if (path === '/api/settings/public-scanner') {
      return route.fulfill({
        json: {
          enabled: state.settings.public_scanner_enabled !== 'false',
          available: true,
          indexed_cards: state.cards.length,
          language: 'auto',
          languages: ['en'],
        },
      })
    }
    if (path === '/api/settings/scanner/public' && method === 'PUT') {
      state.settings.public_scanner_enabled = body?.enabled ? 'true' : 'false'
      return route.fulfill({
        json: {
          enabled: state.settings.scanner_enabled === 'true',
          public_enabled: state.settings.public_scanner_enabled !== 'false',
          engine: state.settings.scanner_engine || 'image_hash',
          engines: ['ai', 'image_hash'],
          language: 'auto',
          languages: ['en'],
          minimum_match: 75,
          recommended_minimum_match: 75,
        },
      })
    }
    if (path === '/api/settings/scanner/mode') {
      return route.fulfill({
        json: {
          enabled: state.settings.scanner_enabled === 'true',
          public_enabled: state.settings.public_scanner_enabled !== 'false',
          engine: state.settings.scanner_engine || 'image_hash',
          engines: ['ai', 'image_hash'],
          language: 'auto',
          languages: ['en'],
          minimum_match: 75,
          recommended_minimum_match: 75,
        },
      })
    }
    if (path === '/api/settings/scanner/image-hash/status') {
      return route.fulfill({ json: { status: 'idle', available: true, indexed_cards: state.cards.length, total_catalogue_cards: state.cards.length, languages: ['en'] } })
    }

    // Sync / Schedules / Pokedex
    if (path === '/api/sync/status') {
      return route.fulfill({ json: { syncing: false, running: false, status: 'idle', jobs: [], queue: [] } })
    }
    if (path === '/api/pokedex/visibility') {
      return route.fulfill({ json: { is_public: true } })
    }
    if (path === '/api/pokedex') {
      return route.fulfill({
        json: {
          summary: { total: 151, owned: 25, missing: 126 },
          entries: [
            { entry_id: 'dex-25', dex_id: 25, display_number: '#025', generation: 1, region: 'Kanto', name_en: 'Pikachu', owned: true, owned_cards: 2, available_printings: 2, language: 'en', artwork_url: state.cards[0].images_small, sprite_url: state.cards[0].images_small, preferred_card: state.cards[0] },
          ],
        },
      })
    }

    // Checklists & Official Collections
    if (path === '/api/checklists/summary') {
      return route.fulfill({
        json: {
          currency: 'EUR',
          total_value: 96.5,
          collections_value: 20.5,
          binders_value: 12.5,
          decks_value: 42.0,
          graded_value: 21.5,
          pokedex_value: 0,
          total_cards: 5,
          unique_cards: 4,
          total_lists: 3,
          unpriced_owned_quantity: 0,
        },
      })
    }
    if (path === '/api/checklists/lists') {
      const visible = state.lists.filter(l => isAdminReq || l.is_public)
      return route.fulfill({ json: visible })
    }
    if (path === '/api/checklists/custom-variants') {
      return route.fulfill({
        json: [
          {
            id: 701,
            name: 'Gold Stamp Promo',
            key: 'custom:gold-stamp',
            card_id: state.cards[0].id,
            card: state.cards[0],
            usage_count: 1,
            price_override: 15.0,
            price_quote: { amount: 15.0, currency: 'EUR', source: 'Custom' },
          },
        ],
      })
    }
    const listDetailMatch = path.match(/^\/api\/checklists\/lists\/(\d+)$/)
    if (listDetailMatch && method === 'GET') {
      const targetId = Number(listDetailMatch[1])
      const foundList = state.lists.find(l => l.id === targetId) || state.lists[0]
      const entries = state.cards.slice(0, 3).map((card, idx) => ({
        id: 1000 + idx,
        card_id: card.id,
        card,
        variant_key: card.variants[0]?.key || 'normal',
        variant: card.variants[0]?.name || 'Normal',
        variant_id: card.variants[0]?.variant_id || 101 + idx,
        image_url: card.variants[0]?.image_url || card.images_small,
        required_quantity: 1,
        owned_quantity: idx === 0 ? 1 : 0,
        price: card.variants[0]?.price ?? card.price_market,
        price_quote: card.variants[0]?.price_quote || { amount: card.price_market, currency: 'EUR', source: 'Sample' },
      }))
      return route.fulfill({
        json: {
          list: { ...foundList, currency: 'EUR' },
          entries,
          total: entries.length,
          page: 1,
          pages: 1,
          page_size: 48,
        },
      })
    }
    if (path === '/api/checklists/collections/languages') {
      return route.fulfill({ json: { languages: ['en'] } })
    }
    if (path === '/api/checklists/collections') {
      return route.fulfill({
        json: [
          { id: 'sv3_en', name: 'Obsidian Flames', lang: 'en', total: 2, printed_total: 197 },
          { id: 'sv3pt5_en', name: 'Scarlet & Violet 151', lang: 'en', total: 1, printed_total: 165 },
        ],
      })
    }
    const cardImageMatch = path.match(/^\/api\/images\/card\/([^/]+)\/(small|large)$/)
    if (cardImageMatch) {
      const cardId = decodeURIComponent(cardImageMatch[1])
      const found = state.cards.find(c => c.id === cardId) || state.cards[0]
      const dataUrl = found?.images_small || ''
      const svgBody = dataUrl.startsWith('data:image/svg+xml;utf8,') ? decodeURIComponent(dataUrl.slice('data:image/svg+xml;utf8,'.length)) : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 250 350"><rect width="250" height="350" fill="#121728"/></svg>'
      return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svgBody })
    }
    const setImageMatch = path.match(/^\/api\/images\/set\/([^/]+)\/(logo|symbol)$/)
    if (setImageMatch) {
      const setId = decodeURIComponent(setImageMatch[1])
      const kind = setImageMatch[2]
      const label = setId === 'sv3_en' ? 'OBSIDIAN FLAMES' : setId === 'sv3pt5_en' ? '151' : setId.toUpperCase()
      const svg = kind === 'logo'
        ? `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120"><rect x="4" y="8" width="312" height="104" rx="18" fill="#1e293b" stroke="#f5c842" stroke-width="6"/><text x="160" y="72" text-anchor="middle" fill="#ffe84d" font-family="sans-serif" font-weight="900" font-size="28">${label}</text></svg>`
        : `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="#f5c842"/><circle cx="32" cy="32" r="10" fill="#1e293b"/></svg>`
      return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg })
    }
    if (path.startsWith('/api/checklists/collections/')) {
      const setId = decodeURIComponent(path.split('/').at(-1))
      const setCards = state.cards.filter(c => c.set_ref.id === setId)
      const entries = setCards.flatMap((card, cIdx) =>
        card.variants.map((v, vIdx) => ({
          id: 900 + cIdx * 10 + vIdx,
          card_id: card.id,
          card,
          variant_key: v.key,
          variant: v.name,
          variant_id: v.variant_id,
          image_url: v.image_url,
          required_quantity: 1,
          owned_quantity: 0,
          price: v.price,
          price_quote: v.price_quote,
        })),
      )
      return route.fulfill({
        json: {
          list: { id: 99, name: setCards[0]?.set_ref?.name || 'Official Set', type: 'collection', set_id: setId, currency: 'EUR' },
          entries,
        },
      })
    }
    if (path === '/api/checklists/catalogue' || path === '/api/cart/catalogue') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const filtered = state.cards.filter(c => !q || `${c.name} ${c.number}`.toLowerCase().includes(q))
      return route.fulfill({ json: { cards: filtered, total: filtered.length, page: 1, pages: 1, page_size: 24, currency: 'EUR' } })
    }
    if (path.startsWith('/api/cart/cards/') || path.startsWith('/api/checklists/cards/')) {
      const cardId = decodeURIComponent(path.split('/').at(-1))
      const found = state.cards.find(c => c.id === cardId) || state.cards[0]
      return route.fulfill({
        json: {
          ...found,
          shop_availability: shopAvailForCard(found.id),
        },
      })
    }

    // Proxies
    if (path === '/api/proxies/search') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const filtered = state.cards.filter(c => !q || `${c.name} ${c.number}`.toLowerCase().includes(q))
      return route.fulfill({ json: { cards: filtered, total: filtered.length, page: 1, page_size: 48 } })
    }
    if (path === '/api/proxies/resolve-decklist' && method === 'POST') {
      const text = String(body?.text || '')
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
      const matched = []
      const unmatched = []
      for (const line of lines) {
        const m = line.match(/^(\d+)\s+(.+)$/)
        const copies = m ? Number(m[1]) : 1
        const rest = (m ? m[2] : line).toLowerCase()
        const card = state.cards.find(c => rest.includes(c.name.toLowerCase()))
        if (card) {
          const wantsRev = rest.includes('reverse')
          const chosen = (wantsRev && card.variants.find(v => v.key === 'reverse')) || card.variants[0]
          matched.push({
            card_id: card.id,
            variant_id: chosen.variant_id,
            variant_key: chosen.key,
            variant: chosen.name,
            image_url: chosen.image_url,
            copies,
            match_method: 'set_number',
            card,
          })
        } else {
          unmatched.push({ line, reason: 'Not found in sample fixture' })
        }
      }
      return route.fulfill({
        json: {
          matched,
          unmatched,
          total_lines: lines.length,
          total_copies: matched.reduce((s, r) => s + r.copies, 0),
        },
      })
    }

    // Public Scanner
    if (path === '/api/recognize/public' && method === 'POST') {
      if (state.settings.public_scanner_enabled === 'false') {
        return route.fulfill({ status: 403, json: { detail: 'Public card scanner is disabled by the administrator.' } })
      }
      const rawBody = request.postData() || ''
      const setMatch = rawBody.match(/name="set_id"\r?\n\r?\n([^\r\n]+)/)
      const hintSetId = setMatch ? setMatch[1].trim() : ''
      const allMatches = [
        {
          ...state.cards[0],
          catalogue_card_id: state.cards[0].id,
          image: state.cards[0].images_small,
          image_hd: state.cards[0].images_large,
          set: state.cards[0].set_ref.name,
          match_score: 95,
          price_quote: state.cards[0].variants[0].price_quote,
          shop_availability: shopAvailForCard(state.cards[0].id),
        },
        {
          ...state.cards[3],
          catalogue_card_id: state.cards[3].id,
          image: state.cards[3].images_small,
          image_hd: state.cards[3].images_large,
          set: state.cards[3].set_ref.name,
          match_score: 78,
          price_quote: state.cards[3].variants[0].price_quote,
          shop_availability: [],
        },
      ]
      const filteredMatches = hintSetId
        ? allMatches.filter(m => m.set_ref?.id === hintSetId || m.set_id === hintSetId)
        : allMatches
      return route.fulfill({
        json: {
          recognized: { name: 'Pikachu', language: 'en', ...(hintSetId ? { set_id: hintSetId } : {}) },
          engine: 'image_hash',
          matches: filteredMatches,
        },
      })
    }

    // Shops
    if (path === '/api/shops' || path === '/api/shops/') {
      const visible = state.shops
        .filter(s => isAdminReq || s.is_public)
        .slice()
        .sort((a, b) => Number(b.is_favorite) - Number(a.is_favorite) || a.name.localeCompare(b.name))
      return route.fulfill({
        json: {
          shops: visible,
          available_icons: ['store', 'shopping-bag', 'sparkles', 'tag', 'package', 'flame', 'zap', 'shield', 'gem', 'star'],
          schedule: isAdminReq ? { id: 'shop_offers', label: 'External shop offers', amount: 24, unit: 'hours', interval_minutes: 1440, enabled: true } : undefined,
        },
      })
    }
    const shopUpdateMatch = path.match(/^\/api\/shops\/(\d+)$/)
    if (shopUpdateMatch && method === 'PUT') {
      const id = Number(shopUpdateMatch[1])
      const shop = state.shops.find(s => s.id === id)
      if (!shop) return route.fulfill({ status: 404, json: { detail: 'Shop not found' } })
      Object.assign(shop, body || {})
      return route.fulfill({ json: shop })
    }
    const shopOffersMatch = path.match(/^\/api\/shops\/(\d+)\/offers$/)
    if (shopOffersMatch) {
      const id = Number(shopOffersMatch[1])
      const shop = state.shops.find(s => s.id === id)
      if (!shop || (!isAdminReq && !shop.is_public)) {
        return route.fulfill({ status: 404, json: { detail: 'Shop not found' } })
      }
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const category = url.searchParams.get('category') || 'all'
      const condition = url.searchParams.get('condition') || ''
      const sort = url.searchParams.get('sort') || 'singles_first'
      let offers = [...(state.shopOffers[id] || [])]
      if (category === 'singles') offers = offers.filter(o => o.category === 'singles')
      else if (category === 'other') offers = offers.filter(o => o.category !== 'singles')
      if (q) offers = offers.filter(o => `${o.product_name} ${o.set_name || ''}`.toLowerCase().includes(q))
      if (condition) offers = offers.filter(o => o.condition === condition)
      if (sort === 'price_asc') offers.sort((a, b) => (a.price || 0) - (b.price || 0))
      else if (sort === 'newest') offers.sort((a, b) => Number(b.is_new) - Number(a.is_new))
      return route.fulfill({
        json: {
          shop,
          offers,
          filters: {
            sets: ['Obsidian Flames'],
            rarities: ['Common', 'Double Rare'],
            conditions: ['NM', 'EX'],
            languages: ['en'],
            price_bounds: { min: 4.5, max: 38.5 },
          },
          total: offers.length,
          page: 1,
          page_size: 48,
        },
      })
    }

    // Shopping Cart
    if (path === '/api/cart' || path === '/api/cart/') {
      if (method === 'PUT' && body) {
        state.adminCart = { ...state.adminCart, ...body, revision: state.adminCart.revision + 1 }
      }
      return route.fulfill({ json: state.adminCart })
    }
    if (path === '/api/cart/resolve-selection' && method === 'POST') {
      const items = Array.isArray(body?.items) ? body.items : []
      return route.fulfill({ json: { items: items.map(item => ({ ...item, quantity: 1 })) } })
    }
    const cartShareMatch = path.match(/^\/api\/cart\/shares\/([^/]+)$/)
    if (cartShareMatch) {
      const shareToken = decodeURIComponent(cartShareMatch[1])
      const found = state.sharedCarts?.[shareToken]
      if (!found) return route.fulfill({ status: 404, json: { detail: 'This cart link is unavailable or has expired' } })
      if (method === 'PUT' && body) {
        if (!found.editable) return route.fulfill({ status: 403, json: { detail: 'Read-only snapshot' } })
        found.items = body.items || []
        found.buy_percent = body.buy_percent ?? found.buy_percent
        found.revision = (found.revision || 0) + 1
      }
      return route.fulfill({ json: found })
    }
    if (path === '/api/cart/quote' && method === 'POST') {
      const items = Array.isArray(body?.items) ? body.items : []
      const pct = Number(body?.buy_percent ?? 100) || 100
      const quoted = items.map(item => {
        const card = state.cards.find(c => c.id === item.card_id) || state.cards[0]
        const variant = card.variants.find(v => v.key === item.variant_key) || card.variants[0]
        const unit = variant.price || 10
        const qty = Number(item.quantity) || 1
        const buyUnit = item.buy_price != null && item.buy_price !== '' ? Number(item.buy_price) : Math.round(((unit * pct) / 100) * 100) / 100
        return {
          ...item,
          key: JSON.stringify([item.card_id, item.variant_key || 'normal', item.kind || 'raw', item.company || 'PSA', String(item.grade || '10'), item.special || 'standard']),
          card,
          variant: variant.name,
          image_url: variant.image_url,
          price_quote: { amount: unit, currency: 'EUR', source: 'Sample' },
          total_value_quote: { amount: Math.round(unit * qty * 100) / 100, currency: 'EUR' },
          purchase_price_quote: { amount: buyUnit, currency: 'EUR' },
          shop_availability: shopAvailForCard(card.id),
        }
      })
      const total = Math.round(quoted.reduce((s, r) => s + r.price_quote.amount * (r.quantity || 1), 0) * 100) / 100
      const buyTotal = Math.round(quoted.reduce((s, r) => s + r.purchase_price_quote.amount * (r.quantity || 1), 0) * 100) / 100
      return route.fulfill({
        json: {
          items: quoted,
          currency: 'EUR',
          buy_percent: pct,
          total_quote: { amount: total, currency: 'EUR' },
          available_quote: { amount: 0, currency: 'EUR' },
          purchase_total_quote: { amount: buyTotal, currency: 'EUR' },
          available_purchase_quote: { amount: 0, currency: 'EUR' },
          purchase_unpriced_quantity: 0,
          buy_unconverted_quantity: 0,
          unpriced_quantity: 0,
        },
      })
    }

    // Saved Views
    if (path === '/api/saved-views/rarities') {
      return route.fulfill({ json: { rarities: ['Common', 'Rare', 'Double Rare'] } })
    }
    if (path === '/api/saved-views' || path === '/api/saved-views/') {
      if (method === 'POST' && body) {
        const created = { ...body, id: `view-${++state.nextId}`, creator_type: 'admin', created_at: new Date().toISOString() }
        state.savedViews.push(created)
        return route.fulfill({ json: created })
      }
      const visible = state.savedViews.filter(v => isAdminReq || v.is_public)
      return route.fulfill({ json: { views: visible } })
    }
    const viewPatchMatch = path.match(/^\/api\/saved-views\/([^/]+)$/)
    if (viewPatchMatch && method === 'PUT') {
      const view = state.savedViews.find(v => v.id === viewPatchMatch[1])
      if (view && body) Object.assign(view, body)
      return route.fulfill({ json: view || {} })
    }
    if (path === '/api/saved-views/summary' && method === 'POST') {
      return route.fulfill({
        json: {
          card_count: 2,
          priced_count: 2,
          unpriced_count: 0,
          currency: 'EUR',
          total_quote: { amount: 54.5, currency: 'EUR' },
          shop_summary: {
            lowest_total: 49.5,
            currency: 'EUR',
            matched_count: 2,
            shops: [
              { shop_id: 1, shop_name: 'SpaceCardsKE', shop_icon: 'store', matched_count: 2, total_price: 49.5, currency: 'EUR' },
            ],
          },
        },
      })
    }
    if (path === '/api/saved-views/resolve' && method === 'POST') {
      return route.fulfill({
        json: {
          items: [
            {
              card_id: state.cards[0].id,
              variant_key: 'normal',
              variant: 'Normal',
              image_url: state.cards[0].images_small,
              card: state.cards[0],
              price: 12.5,
              price_quote: { amount: 12.5, currency: 'EUR' },
              owned_quantity: 0,
              required_quantity: 1,
              shop_availability: shopAvailForCard(state.cards[0].id),
            },
            {
              card_id: state.cards[1].id,
              variant_key: 'holo',
              variant: 'Normal Holo',
              image_url: state.cards[1].images_small,
              card: state.cards[1],
              price: 42.0,
              price_quote: { amount: 42.0, currency: 'EUR' },
              owned_quantity: 0,
              required_quantity: 1,
              shop_availability: shopAvailForCard(state.cards[1].id),
            },
          ],
          total: 2,
          page: 1,
          page_size: 48,
          currency: 'EUR',
        },
      })
    }

    // Collection, Cards search & Trades (Admin)
    if (path === '/api/collection' || path === '/api/collection/') {
      return route.fulfill({ json: state.collection })
    }
    if (path === '/api/cards/custom') {
      return route.fulfill({ json: [] })
    }
    if (path === '/api/cards/search') {
      const q = (url.searchParams.get('q') || url.searchParams.get('name') || '').trim().toLowerCase()
      const matches = state.cards.filter(c => !q || `${c.name} ${c.number}`.toLowerCase().includes(q))
      return route.fulfill({ json: { data: matches, total: matches.length } })
    }
    if (path === '/api/trades' || path === '/api/trades/') {
      if (method === 'POST' && body) {
        const created = { id: ++state.nextId, ...body }
        state.trades.unshift(created)
        return route.fulfill({ json: created })
      }
      return route.fulfill({ json: state.trades })
    }

    // Binder Planner (Admin)
    if (path === '/api/binder-planner/sizes') {
      return route.fulfill({
        json: [
          { id: '3x3', name: '3×3 (360 cards)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true },
        ],
      })
    }
    if (path === '/api/binder-planner/artworks') {
      return route.fulfill({ json: [] })
    }

    // Fallback: never leak to an unstarted backend port
    return route.fulfill({ json: method === 'GET' ? {} : { ok: true } })
  })

  return {
    state,
    requests,
    writes,
    dbWrites,
    pageErrors,
  }
}
