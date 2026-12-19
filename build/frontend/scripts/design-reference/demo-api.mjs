import { art, card, variants, notifyDemo } from './demo-data.mjs'

let role = 'admin', revision = 0, queryClient
const listeners = new Set()
export const demoCards = [card, { ...card, id: 'demo-026', name: 'Raichu', number: '026', localId: '026', images_small: art.replaceAll('Pikachu', 'Raichu'), images_large: art.replaceAll('Pikachu', 'Raichu') }, { ...card, id: 'demo-133', name: 'Eevee', number: '133', localId: '133', images_small: art.replaceAll('Pikachu', 'Eevee'), images_large: art.replaceAll('Pikachu', 'Eevee') }]
demoCards.forEach(item => { item.image_override_url = item.images_small })
export const demoState = {
  settings: { language: 'en', currency: 'EUR', trainer_name: 'Demo trainer', fx_rate_type: 'exchangeRate', cross_language_price_fallback: 'true', cross_language_image_fallback: 'true', scanner_enabled: 'false', public_shops_enabled: 'true', public_proxies_enabled: 'true', public_scanner_enabled: 'true', public_binder_planner_enabled: 'true', public_trade_calculator_enabled: 'true', public_logo_generator_enabled: 'true', price_primary: 'market', price_display: '["market"]', debug_mode: 'false', tcgdex_sync_languages: 'en', theme: 'default' },
  user: { id: 1, username: 'Demo trainer', role: 'admin', must_change_password: false, avatar_id: null },
  contacts: { discord: { value: '', visible: false }, email: { value: '', visible: false }, instagram: { value: '', visible: false } },
  scanItems: [0, 1].map(position => ({ id: position + 1, position, status: 'done', resolved: false, has_image: true, image_revision: 'initial', recognized: { name: position ? 'Raichu' : 'Pikachu', language: 'en' }, matches: [{ ...demoCards[position], image: demoCards[position].images_small, image_hd: demoCards[position].images_large, set: 'Demo collection' }] })),
  lists: [
    { id: 1, name: 'Favorite cards', type: 'binder', description: 'A shared binder of favorite printings', color: '#f5c842', is_public: true },
    { id: 2, name: 'Trade binder', type: 'binder', description: 'Extra copies available for trade', color: '#4fc3f7', is_public: false, is_trade_binder: true },
    { id: 3, name: 'Lightning deck', type: 'deck', description: 'Demo deck under construction', color: '#86cf8b', format: 'Casual', target_size: 60 },
    { id: 4, name: 'Demo collection', type: 'collection', set_id: 'demo-set', color: '#ce93d8', is_public: true },
    { id: 5, name: 'PSA 10 Slabs', type: 'graded', description: 'Certified PSA & CGC showcase slabs', color: '#a78bfa', is_public: true },
  ],
  entries: {
    1: [{ id: 1, card_id: card.id, variant_key: 'normal', required_quantity: 1, owned_quantity: 0 }, { id: 2, card_id: card.id, variant_key: 'holo', required_quantity: 3, owned_quantity: 1 }],
    2: [{ id: 3, card_id: 'demo-026', variant_key: 'holo', required_quantity: 2, owned_quantity: 2 }],
    3: [{ id: 4, card_id: card.id, variant_key: 'holo', required_quantity: 4, owned_quantity: 2 }, { id: 5, card_id: 'demo-133', variant_key: 'normal', required_quantity: 2, owned_quantity: 1 }],
    4: [{ id: 6, card_id: card.id, variant_key: 'normal', required_quantity: 1, owned_quantity: 1 }, { id: 7, card_id: 'demo-026', variant_key: 'holo', required_quantity: 1, owned_quantity: 0 }],
    5: [{ id: 8, card_id: card.id, variant_key: 'holo', required_quantity: 1, owned_quantity: 1, company: 'PSA', grade: '10', special: 'standard' }],
  },
  customVariants: [{ id: 11, key: 'custom:11', name: 'Gold stamp', is_custom: true, is_custom_variant: true, type: 'custom', card_id: card.id, card, price_override: 15, usage_count: 0 }],
  binderArtworks: [
    { id: 'art_demo_1', name: 'Kanto Cover', group: 'Covers', width: 630, height: 880, image_url: art },
  ],
  cartItems: [
    { card_id: card.id, variant_key: 'holo', quantity: 2, kind: 'raw', company: 'PSA', grade: '10', special: 'standard', available: true, available_quantity: 1, buy_price: null, buy_currency: null },
    { card_id: 'demo-026', variant_key: 'normal', quantity: 1, kind: 'raw', company: 'PSA', grade: '10', special: 'standard', available: false, available_quantity: 0, buy_price: '4.50', buy_currency: 'EUR' },
  ],
  cartBuyPercent: 85,
  publicPokedex: true, nextId: 100,
}
const initialDemoState = structuredClone(demoState)
export function resetDemoData() { const theme = demoState.settings.theme; Object.assign(demoState, copy(initialDemoState)); demoState.settings.theme = theme; changed(); notifyDemo('Demo data reset — application data is unchanged') }
export const getDemoRole = () => role
export const changeDemoRole = value => { role = value }
export const bindDemoQueryClient = client => { queryClient = client }
export const subscribeDemo = callback => { listeners.add(callback); return () => listeners.delete(callback) }
export const getDemoRevision = () => revision
const quote = amount => ({ amount, currency: demoState.settings.currency, source: 'Demo only' })
const copy = value => structuredClone(value)
export function updateDemoSettings(updates) { Object.assign(demoState.settings, updates); changed(); return Promise.resolve(copy(demoState.settings)) }
export function updateDemoUser(updates) { Object.assign(demoState.user, updates); changed(); return demoState.user }
export function changed() { revision++; listeners.forEach(callback => callback()); queueMicrotask(() => queryClient?.invalidateQueries()); }
function enrichedEntries(id) {
  return (demoState.entries[id] || []).map(entry => {
    const data = demoCards.find(item => item.id === entry.card_id) || card
    const variant = [...variants, ...demoState.customVariants].find(item => item.key === entry.variant_key) || variants[0]
    return { ...entry, card: data, variant: variant.name, variant_details: variant, is_custom_variant: Boolean(variant.is_custom), image_url: data.images_small, price: variant.price ?? variant.price_override, currency: demoState.settings.currency, price_quote: quote(variant.price ?? variant.price_override), owned: entry.owned_quantity >= entry.required_quantity, missing_quantity: Math.max(0, entry.required_quantity - entry.owned_quantity), availability: variant.availability || [], owned_value: (variant.price || 0) * entry.owned_quantity, missing_value: (variant.price || 0) * Math.max(0, entry.required_quantity - entry.owned_quantity) }
  })
}
function listSummary(list) {
  const rows = enrichedEntries(list.id)
  const owned = rows.reduce((sum, item) => sum + item.owned_quantity, 0), required = rows.reduce((sum, item) => sum + item.required_quantity, 0)
  const value = rows.reduce((sum, item) => sum + item.owned_value, 0)
  return { ...list, entry_count: rows.length, owned_quantity: owned, required_quantity: required, collected_quantity: rows.reduce((sum, item) => sum + Math.min(item.owned_quantity, item.required_quantity), 0), owned_value: value, owned_value_quote: quote(value), currency: demoState.settings.currency, hidden_count: 0, unpriced_owned_quantity: 0, complete_value: rows.reduce((sum, item) => sum + (item.price || 0), 0), missing_value: rows.reduce((sum, item) => sum + item.missing_value, 0) }
}
function cardOptions(id, listId) {
  const data = demoCards.find(item => item.id === id) || card
  const entries = demoState.entries[listId] || []
  return { ...data, variants: [...variants, ...demoState.customVariants.filter(item => item.card_id === id)].map(variant => {
    const entry = entries.find(item => item.card_id === id && item.variant_key === variant.key)
    return { ...variant, image_url: data.images_small, included: Boolean(entry), entry_id: entry?.id, required_quantity: entry?.required_quantity || 1, owned_quantity: entry?.owned_quantity || 0, price: variant.price ?? variant.price_override, price_quote: quote(variant.price ?? variant.price_override) }
  }) }
}
function catalogue(params = {}) {
  const cards = demoCards.filter(item => !params.q || item.name.toLowerCase().includes(params.q.toLowerCase())).map(item => {
    const options = cardOptions(item.id, params.list_id), included = options.variants.filter(variant => variant.included).length
    return { ...options, inclusion: included === options.variants.length ? 'complete' : included ? 'partial' : 'none' }
  })
  return { cards, total: cards.length, page: 1, pages: 1, page_size: 24, currency: demoState.settings.currency }
}
function summary() {
  const included = demoState.lists.filter(list => role === 'admin' || list.type === 'collection' || list.type === 'binder' && list.is_public)
  const value = type => included.filter(list => list.type === type).reduce((sum, list) => sum + listSummary(list).owned_value, 0)
  return { currency: demoState.settings.currency, total_value: included.reduce((sum, list) => sum + listSummary(list).owned_value, 0), collections_value: value('collection'), binders_value: value('binder'), decks_value: value('deck'), graded_value: 0, pokedex_value: 0, total_cards: included.reduce((sum, list) => sum + listSummary(list).owned_quantity, 0), unique_cards: 3, total_lists: included.length, unpriced_owned_quantity: 0 }
}
const scanner = { provider: 'gemini', model: 'gemini-flash-latest', providers: [], request_timeout_seconds: 30, enabled: false }
const sync = { syncing: false, running: false, price_syncing: false, full_sync_running: false, status: 'idle', jobs: [], progress: {}, queue: [], cards_total: 3, sets_total: 1 }
function scanJob() {
  const active = demoState.scanItems.filter(item => item.status === 'pending').length
  return { id: 7, total: demoState.scanItems.length, processed: demoState.scanItems.length - active, active, pending: active, processing: 0, retrying: 0, attention: demoState.scanItems.filter(item => !item.resolved).length, failed: 0, failed_attention: 0, expires_at: '2030-01-01T00:00:00Z', items: demoState.scanItems }
}

// Every exported application API function in this bundle delegates here. There
// is no fetch/axios transport: reads and writes affect only these demo objects.
export async function requestDemo(name, args = []) {
  const [a, b, c] = args
  let result, write = false
  switch (name) {
    case 'getChecklistSummary': return copy(summary())
    case 'getChecklistLists': return copy(demoState.lists.filter(list => list.type !== 'collection' && (role === 'admin' || (list.type === 'binder' || list.type === 'graded') && list.is_public)).filter(list => !a?.q || `${list.name} ${list.description}`.toLowerCase().includes(a.q.toLowerCase())).map(listSummary))
    case 'getChecklist': { const list = demoState.lists.find(item => item.id === Number(a)); return copy({ list: listSummary(list || demoState.lists[0]), entries: enrichedEntries(list?.id || 1) }) }
    case 'getChecklistCard': return copy(cardOptions(a, b?.list_id))
    case 'getCartCard': return copy(cardOptions(a))
    case 'getChecklistCatalogue': case 'getCartCatalogue': return copy(catalogue(a))
    case 'getOfficialCollectionLanguages': return ['en', 'ja']
    case 'getOfficialCollections': return [{ id: 'demo-set', name: 'Demo collection', lang: 'en', total: 3, checklist: listSummary(demoState.lists[3]) }]
    case 'getOfficialCollection': case 'openOfficialCollection': return copy({ list: listSummary(demoState.lists[3]), entries: enrichedEntries(4) })
    case 'getOfficialCollectionValue': return copy(listSummary(demoState.lists[3]))
    case 'createChecklistList': { result = { id: demoState.nextId++, ...a, is_public: false }; demoState.lists.push(result); demoState.entries[result.id] = []; write = true; result = listSummary(result); break }
    case 'updateChecklistList': { const list = demoState.lists.find(item => item.id === Number(a)); Object.assign(list, b); result = listSummary(list); write = true; break }
    case 'deleteChecklistList': demoState.lists = demoState.lists.filter(item => item.id !== Number(a)); result = {}; write = true; break
    case 'saveChecklistEntry': { const entry = (demoState.entries[a] || []).find(item => item.id === Number(b)); Object.assign(entry, c); result = enrichedEntries(a).find(item => item.id === Number(b)); write = true; break }
    case 'deleteChecklistEntry': demoState.entries[a] = (demoState.entries[a] || []).filter(item => item.id !== Number(b)); result = {}; write = true; break
    case 'addChecklistCards': {
      const entries = demoState.entries[a] ||= []; let added = 0, skipped = 0
      for (const id of b.card_ids || []) for (const variant of b.variants || [{ key: 'normal', required_quantity: 1, owned_quantity: 0 }]) {
        if (entries.some(item => item.card_id === id && item.variant_key === variant.key)) { skipped++; continue }
        entries.push({ id: demoState.nextId++, card_id: id, variant_key: variant.key, required_quantity: variant.required_quantity || 1, owned_quantity: variant.owned_quantity || 0 }); added++
      }
      result = { added, skipped }; write = true; break
    }
    case 'getChecklistCustomVariants': return copy(demoState.customVariants)
    case 'createChecklistVariant': { const id = demoState.nextId++; result = { id, key: `custom:${id}`, ...a, is_custom: true, card: demoCards.find(item => item.id === a.card_id) || card, usage_count: 0 }; demoState.customVariants.push(result); write = true; break }
    case 'updateChecklistVariant': { result = demoState.customVariants.find(item => item.id === Number(a)); Object.assign(result, b); write = true; break }
    case 'deleteChecklistVariant': demoState.customVariants = demoState.customVariants.filter(item => item.id !== Number(a)); result = {}; write = true; break
    case 'getSettings': return { data: copy(demoState.settings) }
    case 'saveSettings': return updateDemoSettings(a)
    case 'getSetting': return { key: a, value: demoState.settings[a] ?? (a === 'price_alert_threshold' ? '10' : /token|secret|chat_id|password/i.test(a) ? '' : 'false') }
    case 'setSetting': demoState.settings[a] = b; result = { key: a, value: b }; write = true; break
    case 'getProfile': return { ...demoState.user, is_public: false, public_show_values: false, wishlist_visibility: 'private' }
    case 'updateProfile': case 'changeUsername': case 'changeAvatar': return updateDemoUser(typeof a === 'object' ? a : name === 'changeUsername' ? { username: a } : { avatar_id: null })
    case 'getPokedexVisibility': return { is_public: demoState.publicPokedex }
    case 'setPokedexVisibility': demoState.publicPokedex = Boolean(a); result = { is_public: Boolean(a) }; write = true; break
    case 'getPublicContacts': return { contacts: Object.entries(demoState.contacts).filter(([, value]) => value.visible && value.value).map(([kind, value]) => ({ kind, value: value.value, href: kind === 'discord' && /^\d{17,20}$/.test(value.value) ? `https://discord.com/users/${value.value}` : undefined })) }
    case 'getContacts': return copy(demoState.contacts)
    case 'saveContacts': Object.assign(demoState.contacts, a); result = demoState.contacts; write = true; break
    case 'getSyncStatus': return { data: copy(sync) }
    case 'getCustomMatches': return { data: [] }
    case 'getTelegramStatus': return { enabled: false, configured: false, token_configured: false, chat_id_configured: false }
    case 'getScannerConfiguration': return copy(scanner)
    case 'updateScannerConfiguration': Object.assign(scanner, a); result = scanner; write = true; break
    case 'getPublicScannerStatus': return copy({ enabled: demoState.settings.public_scanner_enabled !== 'false', available: true, indexed_cards: demoCards.length, language: 'auto', languages: demoState.settings.tcgdex_sync_languages.split(',') })
    case 'setPublicScannerEnabled': {
      await updateDemoSettings({ public_scanner_enabled: a ? 'true' : 'false' })
      return copy({ enabled: demoState.settings.scanner_enabled === 'true', public_enabled: Boolean(a), engine: demoState.settings.scanner_engine || 'ai', engines: ['ai', 'image_hash'], language: 'auto', minimum_match: Number(demoState.settings.image_hash_minimum_match || 75), recommended_minimum_match: 75, languages: demoState.settings.tcgdex_sync_languages.split(',') })
    }
    case 'recognizeCard': return copy({ recognized: { name: 'Pikachu', language: 'en' }, matches: [{ ...card, image: art, match_score: 94, price_quote: quote(12.5) }] })
    case 'recognizeCardPublic': return copy({
      recognized: { name: 'Pikachu', language: 'en' },
      engine: 'image_hash',
      matches: [
        {
          ...card,
          catalogue_card_id: card.id,
          image: art,
          image_hd: art,
          set: 'Demo collection',
          match_score: 94,
          price_quote: quote(12.5),
          shop_availability: [
            { shop_id: 1, shop_name: 'SpaceCardsKE', shop_icon: 'store', shop_is_favorite: true, price: 11.5, currency: 'EUR', quantity: 2, condition: 'NM', language: 'en', product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Demo/Pikachu', match_confidence: 'exact_product' },
          ],
        },
        {
          ...demoCards[1],
          catalogue_card_id: demoCards[1].id,
          image: demoCards[1].images_small,
          image_hd: demoCards[1].images_large,
          set: 'Demo collection',
          match_score: 79,
          price_quote: quote(8.9),
          shop_availability: [],
        },
      ],
    })
    case 'getScanJobs': return copy({ jobs: [scanJob()] })
    case 'getScanJob': return copy(scanJob())
    case 'enqueueScanJob': return copy(scanJob())
    case 'fetchScanJobItemImage': case 'fetchScanCandidateImage': return art
    case 'retakeScanJobItem': {
      const item = demoState.scanItems.find(item => item.id === Number(b))
      Object.assign(item, { status: 'pending', recognized: null, matches: [], image_revision: String(Date.now()) })
      setTimeout(() => { Object.assign(item, { status: 'done', recognized: { name: 'Pikachu', language: 'en' }, matches: [{ ...card, image: art, image_hd: art }] }); changed() }, 600)
      result = item; write = true; break
    }
    case 'resolveScanJobItem': { result = demoState.scanItems.find(item => item.id === Number(b)); result.resolved = true; result.has_image = false; write = true; break }
    case 'getSavedViewRarities': return ['Common', 'Uncommon', 'Rare', 'Rare Holo']
    case 'getSavedViews': {
      const views = [
        {
          id: 'view-shop-deals',
          name: 'Missing at SpaceCardsKE',
          description: 'Cards missing from my collection that are currently in stock at SpaceCardsKE.',
          is_favorite: true,
          is_public: true,
          card_count: 2,
          definition: {
            operation: 'source',
            sort: 'best_deal',
            source: {
              scope: 'collections',
              status: 'missing',
              language: 'en',
              shop_availability: 'selected',
              shop_ids: [1],
            },
          },
        },
        {
          id: 'view-holos',
          name: 'Favorite Holos',
          description: 'Holo cards tracked across Demo collection and binders.',
          is_favorite: false,
          is_public: true,
          card_count: 3,
          definition: {
            operation: 'source',
            sort: 'release_desc',
            source: { scope: 'collections', status: 'all', language: 'en' },
          },
        },
      ]
      return copy(views.filter(view => role === 'admin' || view.is_public))
    }
    case 'summarizeSavedView': return copy({
      card_count: 2,
      total_quote: quote(21.4),
      currency: demoState.settings.currency,
      shop_summary: {
        lowest_total: 18.4,
        currency: demoState.settings.currency,
        matched_count: 2,
        shops: [
          { shop_id: 1, shop_name: 'SpaceCardsKE', shop_icon: 'store', matched_count: 2, total_price: 18.4, currency: demoState.settings.currency },
        ],
      },
    })
    case 'resolveSavedView': return copy({
      items: [
        {
          card_id: demoCards[0].id,
          variant_key: 'holo',
          variant: 'Holo',
          image_url: demoCards[0].images_small,
          card: { ...demoCards[0], rarity: 'Rare Holo' },
          price: 12.5,
          price_quote: quote(12.5),
          owned_quantity: 0,
          required_quantity: 1,
          shop_availability: [{ shop_id: 1, shop_name: 'SpaceCardsKE', shop_icon: 'store', shop_is_favorite: true, price: 11.5, currency: 'EUR', quantity: 2, condition: 'NM', language: 'en', product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Demo/Pikachu', match_confidence: 'exact_product' }],
        },
        {
          card_id: demoCards[1].id,
          variant_key: 'normal',
          variant: 'Normal',
          image_url: demoCards[1].images_small,
          card: { ...demoCards[1], rarity: 'Rare' },
          price: 8.9,
          price_quote: quote(8.9),
          owned_quantity: 0,
          required_quantity: 1,
          shop_availability: [{ shop_id: 1, shop_name: 'SpaceCardsKE', shop_icon: 'store', shop_is_favorite: true, price: 6.9, currency: 'EUR', quantity: 1, condition: 'EX', language: 'en', product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Demo/Raichu', match_confidence: 'card_match' }],
        },
      ],
      total: 2,
      page: 1,
      page_size: 48,
      currency: demoState.settings.currency,
    })
    case 'quoteShoppingCart': {
      const requested = Array.isArray(a) ? a : demoState.cartItems
      const pct = Number(b) || 100
      const rows = requested.map(item => {
        const data = demoCards.find(c => c.id === item.card_id) || card
        const v = variants.find(opt => opt.key === item.variant_key) || variants[0]
        const unit = v.price || 5
        const qty = Number(item.quantity) || 1
        const buyUnit = item.buy_price != null && item.buy_price !== '' ? Number(item.buy_price) : Number(((unit * pct) / 100).toFixed(2))
        const key = JSON.stringify([item.card_id, item.variant_key, item.kind || 'raw', item.company || 'PSA', String(item.grade || '10'), item.special || 'standard'])
        return {
          ...item,
          key,
          card: data,
          variant: v.name,
          image_url: data.images_small,
          price_quote: quote(unit),
          total_value_quote: quote(Number((unit * qty).toFixed(2))),
          purchase_price_quote: quote(buyUnit),
          buy_price_quote: item.buy_price != null && item.buy_price !== '' ? quote(Number(item.buy_price)) : null,
          buy_total_quote: item.buy_price != null && item.buy_price !== '' ? quote(Number((Number(item.buy_price) * qty).toFixed(2))) : null,
        }
      })
      const marketTotal = rows.reduce((s, r) => s + (r.price_quote.amount * (r.quantity || 1)), 0)
      const availMarket = rows.reduce((s, r) => s + (r.price_quote.amount * (r.available_quantity || 0)), 0)
      const buyTotal = rows.reduce((s, r) => s + (r.purchase_price_quote.amount * (r.quantity || 1)), 0)
      const availBuy = rows.reduce((s, r) => s + (r.purchase_price_quote.amount * (r.available_quantity || 0)), 0)
      return copy({
        items: rows,
        currency: demoState.settings.currency,
        buy_percent: pct,
        total_quote: quote(Number(marketTotal.toFixed(2))),
        available_quote: quote(Number(availMarket.toFixed(2))),
        purchase_total_quote: quote(Number(buyTotal.toFixed(2))),
        available_purchase_quote: quote(Number(availBuy.toFixed(2))),
        purchase_unpriced_quantity: 0,
        buy_unconverted_quantity: 0,
        unpriced_quantity: 0,
      })
    }
    case 'getPokedex': return copy({
      summary: { total: 151, owned: 64, missing: 87 },
      entries: [
        { entry_id: 'dex-1', dex_id: 1, display_number: '#001', generation: 1, region: 'Kanto', name_en: 'Bulbasaur', owned: true, owned_cards: 2, available_printings: 14, language: 'en', artwork_url: art.replaceAll('Pikachu', 'Bulbasaur'), sprite_url: art.replaceAll('Pikachu', 'Bulbasaur'), preferred_card: { ...demoCards[0], id: 'demo-001', name: 'Bulbasaur', number: '001', variant: 'Normal', images_small: art.replaceAll('Pikachu', 'Bulbasaur'), images_large: art.replaceAll('Pikachu', 'Bulbasaur') } },
        { entry_id: 'dex-25', dex_id: 25, display_number: '#025', generation: 1, region: 'Kanto', name_en: 'Pikachu', owned: true, owned_cards: 5, available_printings: 42, language: 'en', artwork_url: art, sprite_url: art, preferred_card: { ...demoCards[0], variant: 'Holo' } },
        { entry_id: 'dex-26', dex_id: 26, display_number: '#026', generation: 1, region: 'Kanto', name_en: 'Raichu', owned: true, owned_cards: 2, available_printings: 18, language: 'en', artwork_url: demoCards[1].images_small, sprite_url: demoCards[1].images_small, preferred_card: { ...demoCards[1], variant: 'Holo' } },
        { entry_id: 'dex-94', dex_id: 94, display_number: '#094', generation: 1, region: 'Kanto', name_en: 'Gengar', owned: false, owned_cards: 0, available_printings: 19, language: 'en', artwork_url: art.replaceAll('Pikachu', 'Gengar'), sprite_url: art.replaceAll('Pikachu', 'Gengar'), preferred_card: null },
        { entry_id: 'dex-133', dex_id: 133, display_number: '#133', generation: 1, region: 'Kanto', name_en: 'Eevee', owned: true, owned_cards: 3, available_printings: 27, language: 'en', artwork_url: demoCards[2].images_small, sprite_url: demoCards[2].images_small, preferred_card: { ...demoCards[2], variant: 'Normal' } },
        { entry_id: 'dex-150', dex_id: 150, display_number: '#150', generation: 1, region: 'Kanto', name_en: 'Mewtwo', owned: false, owned_cards: 0, available_printings: 21, language: 'en', artwork_url: art.replaceAll('Pikachu', 'Mewtwo'), sprite_url: art.replaceAll('Pikachu', 'Mewtwo'), preferred_card: null },
      ],
    })
    case 'getCollection': return copy({
      data: [
        { id: 501, card_id: demoCards[0].id, card: demoCards[0], quantity: 2, variant: 'Holo', condition: 'NM', lang: 'en', price: 12.5 },
        { id: 502, card_id: demoCards[1].id, card: demoCards[1], quantity: 1, variant: 'Normal', condition: 'NM', lang: 'en', price: 6.4 },
        { id: 503, card_id: demoCards[2].id, card: demoCards[2], quantity: 3, variant: 'Reverse Holo', condition: 'NM', lang: 'en', price: 3.2 },
      ],
    })
    case 'getCustomCards': return copy({ data: [] })
    case 'searchCards': return copy({ data: { data: demoCards, total: demoCards.length } })
    case 'getTrades': return copy([
      {
        id: 1,
        counterparty: 'Local League — Alex',
        trade_date: '2026-12-10',
        notes: 'Traded spare Raichu for Pikachu Holo.',
        outgoing_total_eur: 11.5,
        incoming_total_eur: 12.5,
        outgoing_items: [{ id: 1, card_id: demoCards[1].id, card: demoCards[1], quantity: 1, variant: 'Holo', condition: 'NM', value_per_card: 11.5 }],
        incoming_items: [{ id: 2, card_id: demoCards[0].id, card: demoCards[0], quantity: 1, variant: 'Holo', condition: 'NM', value_per_card: 12.5 }],
      },
    ])
    case 'getCartHistory': case 'getSharedCartHistory': case 'getFetchSchedules': case 'getVariantArtworkReview': return []
    case 'getBinderArtworks': return copy(demoState.binderArtworks || [])
    case 'uploadBinderArtwork': {
      const payload = a && typeof a === 'object' && 'file' in a ? a : { file: a }
      const rawName = payload.name || payload.file?.name?.replace(/\.[^.]+$/, '') || 'Demo Artwork'
      const created = { id: `art_demo_${++demoState.nextId}`, name: String(rawName).trim() || 'Demo Artwork', group: payload.group ? String(payload.group).trim() : null, width: 630, height: 880, image_url: art }
      demoState.binderArtworks = [created, ...(demoState.binderArtworks || [])]
      result = created; write = true; break
    }
    case 'updateBinderArtwork': {
      const item = (demoState.binderArtworks || []).find(entry => entry.id === a)
      if (item) {
        if (b?.name !== undefined) item.name = String(b.name).trim() || item.name
        if (b?.group !== undefined) item.group = b.group ? String(b.group).trim() : null
      }
      result = item || null; write = true; break
    }
    case 'deleteBinderArtwork': {
      demoState.binderArtworks = (demoState.binderArtworks || []).filter(entry => entry.id !== a)
      result = { deleted: a }; write = true; break
    }
    case 'getPokedexBinderMode': return demoState.settings.pokedex_binder_mode || 'per_generation'
    case 'getBinderPlannerSizes': return [
      { id: '2x2', name: '2×2 (160 cards)', cols: 2, rows: 2, pages: 40, capacity: 160, builtin: true },
      { id: '3x3', name: '3×3 (360 cards)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true },
      { id: '4x3', name: '4×3 (480 cards)', cols: 4, rows: 3, pages: 40, capacity: 480, builtin: true },
      { id: '4x3_xl', name: '4×3 XL (624 cards)', cols: 4, rows: 3, pages: 52, capacity: 624, builtin: true },
      { id: '4x4', name: '4×4 (1024 cards)', cols: 4, rows: 4, pages: 64, capacity: 1024, builtin: true },
    ]
    case 'getBinderPlannerBySource': {
      const sizes = [
        { id: '2x2', name: '2×2 (160 cards)', cols: 2, rows: 2, pages: 40, capacity: 160, builtin: true },
        { id: '3x3', name: '3×3 (360 cards)', cols: 3, rows: 3, pages: 40, capacity: 360, builtin: true },
        { id: '4x3', name: '4×3 (480 cards)', cols: 4, rows: 3, pages: 40, capacity: 480, builtin: true },
        { id: '4x3_xl', name: '4×3 XL (624 cards)', cols: 4, rows: 3, pages: 52, capacity: 624, builtin: true },
        { id: '4x4', name: '4×4 (1024 cards)', cols: 4, rows: 4, pages: 64, capacity: 1024, builtin: true },
      ]
      return {
        planner: {
          id: 'bp_demo',
          name: 'Demo Showcase Binder',
          size_id: '3x3',
          cols: 3,
          rows: 3,
          pages: 40,
          size_locked: true,
          outer_color: '#1e293b',
          inside_color: '#0f172a',
          linked_sources: [{ kind: 'binder', id: '1' }],
          placements: [{
            id: 'pl_demo_1',
            type: 'card',
            page: 1,
            row: 0,
            col: 0,
            span_cols: 1,
            span_rows: 1,
            span_spread: false,
            card_ref: { source_kind: 'binder', source_id: '1', item_key: 'binder:1:demo', name: card.name, number: card.number, image: art },
          }],
        },
        cards: [{
          source_kind: 'binder', source_id: '1', source_label: 'Demo Binder',
          item_key: 'binder:1:demo', card_id: card.id, name: card.name, number: card.number,
          image: art, owned: true, owned_quantity: 1, is_placeholder: false,
        }],
        sizes,
        read_only: role === 'guest',
      }
    }
    case 'getBinderPlannerSources': return { collections: [], binders: [], pokedex: [] }
    case 'getLatestImageHashLab': case 'runImageHashLab': {
      const demoReport = {
        created_at: '2026-12-13T15:00:00Z',
        schema_version: 2,
        elapsed_ms: 8.4,
        input_dimensions: { width: 900, height: 1200 },
        detection: {
          warped: true,
          primary_view: 'warped_quad',
          winning_view: 'warped_quad',
          evaluated_views: ['warped_quad', 'original'],
          quad_corners: [[180, 190], [720, 195], [715, 990], [175, 985]],
        },
        index: {
          indexed_cards: 3,
          indexed_images: 3,
          total_catalogue_cards: 3,
          missing_local_images: 0,
          active_languages: ['en'],
          minimum_match: 75,
        },
        expected_card: {
          card_id: card.id,
          name: card.name,
          number: card.number,
          set_id: 'demo-set',
          set_name: 'Demo collection',
          lang: 'en',
          image: art,
          found_in_db: true,
          in_active_languages: true,
          has_local_image: true,
          is_indexed: true,
          total_ranked_cards: 3,
          rank: 1,
          overall_score: 94,
          artwork_structure: 96,
          color_layout: 95,
          full_structure: 91,
          center_subject: 93,
          total_distance: 31,
          max_bits: 512,
          best_orientation: 'normal',
          winning_view: 'warped_quad',
          passes_threshold: true,
        },
        candidates: demoCards.map((item, idx) => ({
          ...item,
          card_id: item.id,
          rank: idx + 1,
          set_name: 'Demo collection',
          image: item.images_small,
          overall_score: idx === 0 ? 94 : idx === 1 ? 76 : 61,
          match_score: idx === 0 ? 94 : idx === 1 ? 76 : 61,
          artwork_structure: idx === 0 ? 96 : idx === 1 ? 78 : 58,
          color_layout: idx === 0 ? 95 : idx === 1 ? 74 : 62,
          full_structure: idx === 0 ? 91 : idx === 1 ? 75 : 64,
          center_subject: idx === 0 ? 93 : idx === 1 ? 77 : 60,
          total_distance: idx === 0 ? 31 : idx === 1 ? 123 : 200,
          max_bits: 512,
          best_orientation: 'normal',
          winning_view: 'warped_quad',
          passes_threshold: idx < 2,
        })),
        previews: {
          overlay_preview: art,
          warped_preview: art,
          artwork_preview: art,
        },
      }
      return name === 'getLatestImageHashLab' ? { report: demoReport } : demoReport
    }
    case 'getShops': return copy({
      shops: [
        { id: 1, name: 'SpaceCardsKE', slug: 'spacecardske', provider: 'cardmarket', url: 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers', seller_username: 'SpaceCardsKE', icon: 'store', description: 'Cardmarket seller offers for SpaceCardsKE.', is_hidden: false, is_public: true, is_favorite: true, last_synced_at: '2030-01-01T10:00:00Z', last_checked_at: '2030-01-01T10:00:00Z', last_sync_status: 'ok', offer_counts: { total: 42, singles: 38, other: 4, matched: 31, new: 3, total_quantity: 56 } },
        { id: 2, name: 'Kartovo-net', slug: 'kartovo-net', provider: 'cardmarket', url: 'https://www.cardmarket.com/en/Pokemon/Users/Kartovo-net/Offers', seller_username: 'Kartovo-net', icon: 'sparkles', description: 'Cardmarket seller offers for Kartovo-net.', is_hidden: false, is_public: false, is_favorite: false, last_synced_at: '2030-01-01T09:30:00Z', last_checked_at: '2030-01-01T09:30:00Z', last_sync_status: 'ok', offer_counts: { total: 19, singles: 17, other: 2, matched: 14, new: 0, total_quantity: 22 } },
      ].filter(shop => role === 'admin' || shop.is_public),
      available_icons: ['store', 'shopping-bag', 'sparkles', 'tag', 'package', 'flame', 'zap', 'shield', 'gem', 'star'],
      schedule: role === 'admin' ? { id: 'shop_offers', label: 'External shop offers', interval_minutes: 1440, enabled: true, unit: 'hours', amount: 24 } : undefined,
    })
    case 'getShopOffers': return copy({
      shop: { id: 1, name: 'SpaceCardsKE', slug: 'spacecardske', provider: 'cardmarket', url: 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers', seller_username: 'SpaceCardsKE', icon: 'store', description: 'Cardmarket seller offers for SpaceCardsKE.', is_hidden: false, is_public: true, is_favorite: true, last_synced_at: '2030-01-01T10:00:00Z', last_sync_status: 'ok', offer_counts: { total: 2, singles: 1, other: 1, matched: 1, new: 1, total_quantity: 4 } },
      offers: [
        { id: 101, shop_id: 1, category: 'singles', category_label: 'Singles', product_name: 'Pikachu (DEMO 001)', set_name: 'Demo collection', card_number: '1', product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Demo/Pikachu', language: 'en', condition: 'NM', is_reverse_holo: false, is_foil: true, is_first_edition: false, price: 11.5, currency: 'EUR', quantity: 2, card_id: demoCards[0].id, variant_key: 'holo', match_confidence: 'exact_product', is_active: true, is_new: true, ownership: role === 'admin' ? { owned_quantity: 0, needed_quantity: 1, wishlisted: false, status: 'needed' } : null, card: { ...demoCards[0], rarity: 'Rare' } },
        { id: 102, shop_id: 1, category: 'other', category_label: 'Boosters', product_name: 'Demo Booster Pack', set_name: 'Demo collection', card_number: null, product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Boosters/Demo', language: 'en', condition: 'NM', is_reverse_holo: false, is_foil: false, is_first_edition: false, price: 4.9, currency: 'EUR', quantity: 2, card_id: null, variant_key: null, match_confidence: 'unmatched', is_active: true, is_new: false, ownership: null, card: null },
      ],
      filters: {
        sets: ['Demo collection'],
        rarities: ['Rare'],
        conditions: ['NM'],
        languages: ['en'],
        price_bounds: { min: 4.9, max: 11.5 },
      },
      total: 2,
      page: 1,
      page_size: 48,
    })
    case 'searchProxyCards': return copy({
      cards: demoCards.map(card => ({
        ...card,
        variants: [
          { key: 'normal', name: 'Normal' },
          { key: 'reverse', name: 'Reverse Holo' },
        ],
      })),
      total: demoCards.length,
      page: 1,
      page_size: 48,
    })
    case 'resolveProxyDecklist': return copy({
      matched: [
        { card_id: demoCards[0].id, variant_key: 'normal', variant: 'Normal', copies: 4, match_method: 'set_number', card: { ...demoCards[0], rarity: 'Rare' } },
      ],
      unmatched: [],
      total_lines: 1,
      total_copies: 4,
    })
    case 'searchAllShopOffers': return copy({
      offers: [
        { id: 101, shop_id: 1, shop: { id: 1, name: 'SpaceCardsKE', icon: 'store', url: 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers', seller_username: 'SpaceCardsKE' }, category: 'singles', category_label: 'Singles', product_name: 'Pikachu (DEMO 001)', set_name: 'Demo collection', card_number: '1', product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Demo/Pikachu', language: 'en', condition: 'NM', is_reverse_holo: false, is_foil: true, is_first_edition: false, price: 11.5, currency: 'EUR', quantity: 2, card_id: demoCards[0].id, variant_key: 'holo', match_confidence: 'exact_product', is_active: true, is_new: true, ownership: role === 'admin' ? { owned_quantity: 0, needed_quantity: 1, wishlisted: false, status: 'needed' } : null, card: { ...demoCards[0], rarity: 'Rare' } },
      ],
      total: 1,
      page: 1,
      page_size: 36,
    })
    default:
      if (/^(download|export|restore|trigger|deleteAll|test|scan|sync|fetch)/i.test(name)) { notifyDemo('This external operation is disabled in the offline preview'); throw new Error('Offline preview: no external operation was performed') }
      return name.startsWith('get') ? {} : { ok: true, preview: true }
  }
  if (write) { changed(); notifyDemo('Saved in preview only — no application data was changed') }
  return copy(result)
}

export const demoHttp = {
  async get(path) {
    let data
    if (path === '/settings/currencies') data = { currencies: [{ code: 'EUR', name: 'Euro', symbol: '€', available: true, selectable: true }, { code: 'USD', name: 'US Dollar', symbol: '$', available: true, selectable: true }, { code: 'JPY', name: 'Japanese Yen', symbol: '¥', available: true, selectable: true }] }
    else if (path === '/settings/') data = copy(demoState.settings)
    else if (path === '/settings/scanner/mode') data = { enabled: demoState.settings.scanner_enabled === 'true', public_enabled: demoState.settings.public_scanner_enabled !== 'false', engine: demoState.settings.scanner_engine || 'ai', engines: ['ai', 'image_hash'], language: 'auto', minimum_match: Number(demoState.settings.image_hash_minimum_match || 75), recommended_minimum_match: 75, languages: demoState.settings.tcgdex_sync_languages.split(',') }
    else if (path === '/settings/scanner/image-hash/status') data = { status: 'idle', available: true, opencv_available: true, schema_version: 2, indexed_cards: 3, indexed_images: 3, total_catalogue_cards: 3, missing_local_images: 0, current: 0, total: 3, changed: 0, failed: 0, languages: demoState.settings.tcgdex_sync_languages.split(',') }
    else if (path.startsWith('/settings/')) data = { key: path.split('/').at(-1), value: demoState.settings[path.split('/').at(-1)] || 'false' }
    else data = {}
    return { data, headers: {} }
  },
  async post() { notifyDemo('Action simulated in preview only'); return { data: { ok: true } } },
  async put(path, body) {
    if (path === '/settings/scanner/mode') {
      const nextMin = body.minimum_match ?? Number(demoState.settings.image_hash_minimum_match || 75)
      await updateDemoSettings({ scanner_enabled: 'true', scanner_engine: body.engine, image_hash_minimum_match: String(nextMin) })
      return { data: { enabled: true, public_enabled: demoState.settings.public_scanner_enabled !== 'false', engine: body.engine, engines: ['ai', 'image_hash'], language: body.language || 'auto', minimum_match: nextMin, recommended_minimum_match: 75, languages: demoState.settings.tcgdex_sync_languages.split(',') } }
    }
    notifyDemo('Action simulated in preview only'); return { data: { ok: true } }
  },
  async delete() { notifyDemo('Action simulated in preview only'); return { data: { ok: true } } },
}
