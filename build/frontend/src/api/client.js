import axios from 'axios'
import { createRequestLimiter } from '../utils/requestLimiter'
import { isPublicSharePath } from '../utils/publicRoutes'
import { loadAllPokedexCards } from '../utils/pokedexCards'
import {
  scannerRecognitionRequestTimeoutMs,
  scannerTestRequestTimeoutMs,
} from '../utils/scannerTimeout'

const api = axios.create({
  baseURL: '/api',
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json',
  },
})

api.interceptors.request.use((config) => {
  if (config.skipAuthentication) return config

  const token = localStorage.getItem('token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (typeof Blob !== 'undefined' && error.response?.data instanceof Blob && error.response.data.size < 65536) {
      try { error.response.data = JSON.parse(await error.response.data.text()) } catch { /* Keep non-JSON download failures unchanged. */ }
    }
    if (error.response?.status === 401 && !error.config?.preserveSessionOnUnauthorized) {
      const token = localStorage.getItem('token')
      localStorage.removeItem('token')
      localStorage.removeItem('user')
      if (token && window.location.pathname !== '/login' && !isPublicSharePath(window.location.pathname)) {
        window.location.href = '/'
      }
    }
    return Promise.reject(error)
  }
)

export const login = (username, password) => {
  const params = new URLSearchParams()
  params.append('username', username)
  params.append('password', password)
  return api.post('/auth/login', params, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  }).then(r => r.data)
}
export const setupAdministrator = (data) => api.post('/auth/setup', data, {
  skipAuthentication: true,
  preserveSessionOnUnauthorized: true,
}).then(r => r.data)

export const getMe = ({ withoutToken = false, preserveSession = false } = {}) => api.get('/auth/me', {
  skipAuthentication: withoutToken,
  preserveSessionOnUnauthorized: preserveSession,
}).then(r => r.data)
export const getAuthMode = () => api.get('/auth/mode', {
  // Mode discovery is public. A leftover token must not influence bootstrap
  // or let a transient/invalid response destroy the stored session.
  skipAuthentication: true,
  preserveSessionOnUnauthorized: true,
}).then(r => r.data)
export const changePassword = (data) => api.put('/auth/me/password', data).then(r => r.data)
export const forceChangePassword = (newPassword, confirmPassword) => api.put('/auth/me/force-password', { new_password: newPassword, confirm_password: confirmPassword }).then(r => r.data)
export const changeAvatar = (avatarId) => api.put('/auth/me/avatar', { avatar_id: avatarId }).then(r => r.data)
export const changeUsername = (username) => api.put('/auth/me/username', { username }).then(r => r.data)
export const restoreOriginalCardImage = (cardId, variantKey) => api.post(`/checklists/cards/${encodeURIComponent(cardId)}/image/restore-original`, null, { params: { variant_key: variantKey || undefined }, timeout: 65000 }).then(response => response.data)


const formatApiErrorDetail = (detail) => {
  if (!detail) return ''
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    return detail.map(formatApiErrorDetail).filter(Boolean).join('; ')
  }
  if (typeof detail === 'object') {
    const message = detail.msg || detail.message || detail.detail
    const loc = Array.isArray(detail.loc)
      ? detail.loc.filter(part => part !== 'body').join('.')
      : ''
    if (message) return loc ? `${loc}: ${formatApiErrorDetail(message)}` : formatApiErrorDetail(message)
    try {
      return JSON.stringify(detail)
    } catch {
      return ''
    }
  }
  return String(detail)
}

export const getApiErrorMessage = (error, fallback = 'Request failed') => {
  const detail = error?.response?.data?.detail ?? error?.response?.data?.message ?? error?.message
  return formatApiErrorDetail(detail) || fallback
}

// Settings
export const getTcgdexFilterLanguages = () => api.get('/settings/tcgdex-filter-languages').then(r => r.data)

// Public profile (owner controls)
export const getProfile = () => api.get('/profile/').then(r => r.data)
export const updateProfile = (data) => api.put('/profile/', data).then(r => r.data)

// Cards
export const searchCards = (params) => api.get('/cards/search', { params })
export const getCard = (id) => api.get(`/cards/${id}`)
export const getCardInLang = (cardId, lang) => api.get(`/cards/${cardId}/lang/${lang}`)
export const getPriceHistory = (id) => api.get(`/cards/${id}/price-history`)
export const createCustomCard = (data) => api.post('/cards/custom', data)
export const updateCustomCard = (cardId, data) => api.put(`/cards/custom/${cardId}`, data).then(r => r.data)
export const updateCardCustomImage = (cardId, data) => api.put(`/cards/${cardId}/custom-image`, data).then(r => r.data)
export const deleteCustomCard = (cardId) => api.delete(`/cards/custom/${cardId}`)
export const getCustomCards = () => api.get('/cards/custom')
export const cloneCustomCard = (cardId) => api.post(`/cards/custom/${cardId}/clone`).then(r => r.data)

// Card recognition via Gemini Vision or local Image Hash
export const recognizeCard = (imageFile, requestTimeoutSeconds, { signal, setId = '' } = {}) => {
  const formData = new FormData()
  formData.append('file', imageFile)
  if (setId) formData.append('set_id', setId)
  return api.post('/cards/recognize', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: scannerRecognitionRequestTimeoutMs(requestTimeoutSeconds),
    signal,
  }).then(r => r.data)
}

// Persistent background card-scan queue.
export const enqueueScanJob = (files = [], individualPositions = []) => {
  const formData = new FormData()
  files.forEach(file => formData.append('files', file))
  formData.append('individual_positions', JSON.stringify(individualPositions))
  return api.post('/cards/recognize/jobs', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  }).then(r => r.data)
}
export const getScanJobs = () => api.get('/cards/recognize/jobs').then(r => r.data)
export const getScanJob = jobId => api.get(`/cards/recognize/jobs/${jobId}`).then(r => r.data)
export const resolveScanJobItem = (jobId, itemId, cardId = null) =>
  api.post(`/cards/recognize/jobs/${jobId}/items/${itemId}/resolve`, {
    card_id: cardId,
  }).then(r => r.data)
export const resolveAndAddScanJobItem = (jobId, itemId, data) =>
  api.post(`/cards/recognize/jobs/${jobId}/items/${itemId}/resolve-and-add`, data)
    .then(r => r.data)
export const retryScanJobItem = (jobId, itemId) =>
  api.post(`/cards/recognize/jobs/${jobId}/items/${itemId}/retry`).then(r => r.data)
export const retakeScanJobItem = (jobId, itemId, file) => {
  const formData = new FormData()
  formData.append('file', file)
  return api.put(`/cards/recognize/jobs/${jobId}/items/${itemId}/image`, formData, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}
export const deleteScanJob = jobId =>
  api.delete(`/cards/recognize/jobs/${jobId}`).then(r => r.data)
export const fetchScanJobItemImage = (jobId, itemId) =>
  api.get(`/cards/recognize/jobs/${jobId}/items/${itemId}/image`, { responseType: 'blob' })
    .then(r => URL.createObjectURL(r.data))
// Raw Blob rather than an object URL — for handing the scanned photo off to
// uploadCollectionItemPhoto when a match is confirmed, not for display.
export const fetchScanJobItemImageBlob = (jobId, itemId) =>
  api.get(`/cards/recognize/jobs/${jobId}/items/${itemId}/image`, { responseType: 'blob' })
    .then(r => r.data)
// Candidate artwork is served from our own cache and, like the photo above,
// needs the bearer token — an <img src> cannot carry one — so this is fetched
// as a blob rather than pointed at directly.
export const fetchScanCandidateImage = (jobId, itemId, index) =>
  api.get(`/cards/recognize/jobs/${jobId}/items/${itemId}/candidates/${index}/image`, { responseType: 'blob' })
    .then(r => URL.createObjectURL(r.data))

// Custom card migration
export const getCustomMatches = () => api.get('/cards/custom/matches')
export const migrateCustomCard = (matchId) => api.post(`/cards/custom/migrate/${matchId}`)
export const dismissCustomMatch = (matchId) => api.post(`/cards/custom/dismiss/${matchId}`)

// Collection
export const getCollection = (params) => api.get('/collection/', { params })
export const getChecklistLists = (params) => api.get('/checklists/lists', { params }).then(response => response.data)
export const getAdminShoppingCart = () => api.get('/cart').then(response => response.data)
export const saveAdminShoppingCart = (body) => api.put('/cart', body).then(response => response.data)
export const getCartCatalogue = (params, { signal } = {}) => api.get('/cart/catalogue', { params, signal }).then(response => response.data)
export const getCartCard = (cardId, params) => api.get(`/cart/cards/${encodeURIComponent(cardId)}`, { params }).then(response => response.data)
export const quoteShoppingCart = (items, buyPercent = 100) => api.post('/cart/quote', { items, buy_percent: buyPercent }).then(response => response.data)
export const shareShoppingCart = (items, buyPercent = 100, options = {}) => api.post('/cart/shares', { items, buy_percent: buyPercent, ...options }).then(response => response.data)
export const getSharedShoppingCart = (token) => api.get(`/cart/shares/${encodeURIComponent(token)}`).then(response => response.data)
export const saveSharedShoppingCart = (token, body) => api.put(`/cart/shares/${encodeURIComponent(token)}`, body).then(response => response.data)
export const getSharedCartHistory = params => api.get('/cart/shared-history', { params }).then(response => response.data)
export const getSharedCartHistoryDetail = token => api.get(`/cart/shared-history/${encodeURIComponent(token)}`).then(response => response.data)
export const deleteSharedCart = token => api.delete(`/cart/shared-history/${encodeURIComponent(token)}`).then(response => response.data)
export const getCartPurchases = (page = 1) => api.get('/cart/purchases', { params: { page } }).then(response => response.data)
export const getCartPurchase = id => api.get(`/cart/purchases/${encodeURIComponent(id)}`).then(response => response.data)
export const createCartPurchase = body => api.post('/cart/purchases', body).then(response => response.data)
export const editCartPurchasePrice = (id, body) => api.patch(`/cart/purchases/${encodeURIComponent(id)}/price`, body).then(response => response.data)
export const editCartPurchaseQuantity = (id, body) => api.patch(`/cart/purchases/${encodeURIComponent(id)}/items`, body).then(response => response.data)
export const deleteCartPurchaseCard = (id, body) => api.delete(`/cart/purchases/${encodeURIComponent(id)}/items`, { data: body }).then(response => response.data)
export const deleteCartPurchase = (id, revision) => api.delete(`/cart/purchases/${encodeURIComponent(id)}`, { params: { revision } }).then(response => response.data)
export const getChecklistListImage = (listId, params, signal) => api.get(`/checklists/lists/${listId}/image`, { params, signal, responseType: 'blob' }).then(response => response.data)
export const uploadChecklistListImage = (listId, file) => {
  const body = new FormData()
  body.append('file', file)
  return api.put(`/checklists/lists/${listId}/image`, body, { headers: { 'Content-Type': 'multipart/form-data' } }).then(response => response.data)
}
export const deleteChecklistListImage = (listId) => api.delete(`/checklists/lists/${listId}/image`).then(response => response.data)
export const createChecklistList = (data) => api.post('/checklists/lists', data).then(response => response.data)
export const updateChecklistList = (id, data) => api.put(`/checklists/lists/${id}`, data).then(response => response.data)
export const deleteChecklistList = (id) => api.delete(`/checklists/lists/${id}`).then(response => response.data)
export const getChecklist = (id, params) => api.get(`/checklists/lists/${id}`, { params }).then(response => response.data)
export const addChecklistCards = (id, data) => api.post(`/checklists/lists/${id}/cards`, data).then(response => response.data)
export const saveChecklistEntry = (listId, entryId, data) => api.put(`/checklists/lists/${listId}/entries/${entryId}`, data).then(response => response.data)
export const deleteChecklistEntry = (listId, entryId) => api.delete(`/checklists/lists/${listId}/entries/${entryId}`).then(response => response.data)
export const getChecklistCatalogue = (params, { signal } = {}) => api.get('/checklists/catalogue', { params, signal }).then(response => response.data)
export const getChecklistCard = (id, params) => api.get(`/checklists/cards/${encodeURIComponent(id)}`, { params }).then(response => response.data)
export const uploadCardImage = (cardId, file, variantKey = null) => {
  const form = new FormData()
  form.append('file', file)
  return api.put(`/checklists/cards/${encodeURIComponent(cardId)}/image`, form, {
    params: { variant_key: variantKey ?? undefined }, headers: { 'Content-Type': 'multipart/form-data' },
  }).then(response => response.data)
}
export const resetCardImage = (cardId, variantKey = null) => api.delete(`/checklists/cards/${encodeURIComponent(cardId)}/image`, {
  params: { variant_key: variantKey ?? undefined },
}).then(response => response.data)
export const getChecklistSummary = (params) => api.get('/checklists/summary', { params }).then(response => response.data)
export const getOfficialCollections = (params, options = {}) => api.get('/checklists/collections', { ...options, params, skipAuthentication: true }).then(response => response.data)
const collectionValueRequests = createRequestLimiter(2)
export const getOfficialCollectionValue = (setId, params, { signal } = {}) => collectionValueRequests(() => api.get(`/checklists/collections/${encodeURIComponent(setId)}/value`, { params, signal, skipAuthentication: true }).then(response => response.data), signal)
export const getOfficialCollectionLanguages = () => api.get('/checklists/collections/languages', { skipAuthentication: true }).then(response => response.data.languages)
export const getOfficialCollection = (id, params) => api.get(`/checklists/collections/${encodeURIComponent(id)}`, { params, skipAuthentication: true }).then(response => response.data)
export const bulkChecklistEntries = (id, entryIds, action) => api.post(`/checklists/lists/${id}/entries/bulk`, { entry_ids: entryIds, action }).then(response => response.data)
export const bulkRemoveGradedCards = (id, entryIds) => api.post(`/graded/lists/${id}/cards/bulk-remove`, { entry_ids: entryIds }).then(response => response.data)
export const resolveCartSelection = items => api.post('/cart/resolve-selection', { items }, { skipAuthentication: true }).then(response => response.data.items)
export const bulkRemoveWishlist = itemIds => api.post('/wishlist/bulk-remove', { item_ids: itemIds }).then(response => response.data)
export const openOfficialCollection = (id, params) => api.post(`/checklists/collections/${encodeURIComponent(id)}`, null, { params }).then(response => response.data)
export const getChecklistCustomVariants = () => api.get('/checklists/custom-variants').then(response => response.data)
export const createChecklistVariant = (data) => api.post('/checklists/custom-variants', data).then(response => response.data)
export const updateChecklistVariant = (id, data) => api.put(`/checklists/custom-variants/${id}`, data).then(response => response.data)
export const deleteChecklistVariant = (id) => api.delete(`/checklists/custom-variants/${id}`).then(response => response.data)
export const getGuestCollection = () => api.get('/guest/collection', {
  skipAuthentication: true,
  preserveSessionOnUnauthorized: true,
}).then(response => response.data)
export const getUserCollection = (userId, params = {}) => api.get(`/collection/user/${userId}`, { params }).then(r => r.data)
export const searchCollection = (params) => api.get('/collection/', { params })
export const addToCollection = (data) => api.post('/collection/', data)

// The owner's own photo of a collected card. A blob rather than an <img src>:
// unlike /api/images this endpoint is authenticated, because the photo belongs
// to the collector and not to the shared card catalogue.
// Returns the Blob — callers make and revoke their own object URLs, so the
// bytes can be cached once and rendered in several places.
export const fetchCollectionItemPhoto = (itemId) =>
  api.get(`/collection/${itemId}/photo`, { responseType: 'blob' }).then(r => r.data)

// For cards collected before the scanner kept photos, added by hand, or scanned
// and resolved earlier — resolve discards the photo, so there is otherwise no
// way to give those a picture. The backend strips EXIF and bounds the size.
export const uploadCollectionItemPhoto = (itemId, file) => {
  const form = new FormData()
  form.append('file', file)
  // The header is required, not decoration: this client defaults every request
  // to application/json, so without the override the multipart body is sent
  // under the wrong content type and the server rejects it as a missing field.
  return api.post(`/collection/${itemId}/photo`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  }).then(r => r.data)
}

export const deleteCollectionItemPhoto = (itemId) =>
  api.delete(`/collection/${itemId}/photo`).then(r => r.data)

export const deleteAllCollectionCardPhotos = () =>
  api.delete('/settings/card-photos').then(r => r.data)

export const bulkAddToCollection = (items) => api.post('/collection/bulk-add', { items }).then(r => r.data)
export const importCollectionCsv = (file) => {
  const formData = new FormData()
  formData.append('file', file)
  return api.post('/collection/import-csv', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  }).then(r => r.data)
}
export const updateCollectionItem = (id, data) => api.put(`/collection/${id}`, data)
export const removeFromCollection = (id) => api.delete(`/collection/${id}`)
export const bulkRemoveCollectionItems = itemIds => api.post('/collection/bulk-delete', { item_ids: itemIds })
export const releaseCollectionAssignments = payload => api.post('/collection/release-assignments', payload)
export const bulkRemoveBinderEntries = (binderId, itemIds) => api.post(`/binders/${binderId}/entries/bulk-delete`, { item_ids: itemIds })
export const bulkRemoveDeckEntries = (deckId, itemIds) => api.post(`/decks/${deckId}/entries/bulk-delete`, { item_ids: itemIds })
export const getCollectionStats = (params = {}) => api.get('/collection/stats/summary', { params })
export const getPrintingDetailTags = () => api.get('/collection/printing-detail-tags').then(r => r.data)
export const createPrintingDetailTag = (name) => api.post('/collection/printing-detail-tags', { name }).then(r => r.data)
export const updatePrintingDetailTag = (id, name) => api.put(`/collection/printing-detail-tags/${id}`, { name }).then(r => r.data)
export const deletePrintingDetailTag = (id, confirm = false) => api.delete(`/collection/printing-detail-tags/${id}`, { params: { confirm } }).then(r => r.data)

// Decks
export const getDecks = () => api.get('/decks/')
export const getDeck = (id) => api.get(`/decks/${id}`)
export const createDeck = (data) => api.post('/decks/', data)
export const duplicateDeck = (id) => api.post(`/decks/${id}/duplicate`)
export const convertDeckToReal = (id) => api.post(`/decks/${id}/convert-to-real`)
export const convertDeckToPlanned = (id) => api.post(`/decks/${id}/convert-to-planned`)
export const compareDecks = (params) => api.get('/decks/compare', { params })
export const updateDeck = (id, data) => api.patch(`/decks/${id}`, data)
export const deleteDeck = (id) => api.delete(`/decks/${id}`)
export const addDeckEntry = (deckId, data) => api.post(`/decks/${deckId}/entries`, data)
export const updateDeckEntry = (deckId, entryId, data) => api.patch(`/decks/${deckId}/entries/${entryId}`, data)
export const deleteDeckEntry = (deckId, entryId) => api.delete(`/decks/${deckId}/entries/${entryId}`)
export const getDeckProbability = (deckId, params = {}) => api.get(`/decks/${deckId}/probability`, { params })

// Sets
export const getSets = (params) => api.get('/sets/', { params })
export const getSet = (id) => api.get(`/sets/${id}`)
export const getSetChecklist = (id) => api.get(`/sets/${id}/checklist`)
export const getNewSets = () => api.get('/sets/new')
export const markSetsSeen = (setIds) => api.post('/sets/mark-seen', Array.isArray(setIds) ? { set_ids: setIds } : undefined)

// Wishlist
export const getWishlist = () => api.get('/wishlist/')
export const addToWishlist = (data) => api.post('/wishlist/', data)
export const updateWishlistItem = (id, data) => api.put(`/wishlist/${id}`, data)
export const removeFromWishlist = (id) => api.delete(`/wishlist/${id}`)

// National Pokédex
export const getPokedex = (params = {}, { signal } = {}) => api.get('/pokedex', { params, signal }).then(r => r.data)
export const getPokedexVisibility = () => api.get('/pokedex/visibility').then(r => r.data)
export const setPokedexVisibility = (is_public) => api.put('/pokedex/visibility', { is_public }).then(r => r.data)
export const getPublicPokedexCards = (entryId, params = {}) => loadAllPokedexCards(page => api.get(`/pokedex/${encodeURIComponent(entryId)}/cards`, { params: page }), params)
export const getPokedexSpecies = (dexId, params = {}) => api.get(`/pokedex/${dexId}`, { params }).then(r => r.data)
export const getPokedexCards = (params = {}) => loadAllPokedexCards(searchCards, params)
export const updatePokedexEntry = (entryId, data, params) => api.put(`/pokedex/${encodeURIComponent(entryId)}`, data, { params }).then(r => r.data)
export const bulkPokedexOwnership = (entryIds, owned, params) => api.post('/pokedex/ownership/bulk', { entry_ids: entryIds, owned }, { params }).then(r => r.data)

// Binders
export const getBinders = () => api.get('/binders/')
export const createBinder = (data) => api.post('/binders/', data)
export const updateBinder = (id, data) => api.put(`/binders/${id}`, data)
export const deleteBinder = (id) => api.delete(`/binders/${id}`)
export const getBinderCards = (id, params = {}) => api.get(`/binders/${id}/cards`, { params })
export const addCardToBinder = (binderId, cardId, requiredQuantity = 1) => api.post(`/binders/${binderId}/cards`, null, { params: { card_id: cardId, required_quantity: requiredQuantity } })
export const addCollectionItemToBinder = (binderId, collectionItemId, quantity = 1) => api.post(`/binders/${binderId}/collection-items`, null, { params: { collection_item_id: collectionItemId, quantity } })
export const addOwnedSetToBinder = (binderId, setId) => api.post(`/binders/${binderId}/add-owned-set?set_id=${encodeURIComponent(setId)}`).then(r => r.data)
export const addOwnedSetToAutoBinder = (setId) => api.post(`/binders/add-owned-set?set_id=${encodeURIComponent(setId)}`).then(r => r.data)
export const updateBinderEntry = (binderId, binderCardId, data) => api.put(`/binders/${binderId}/entries/${binderCardId}`, data)
export const getBinderEntryEquivalentPrints = (binderId, binderCardId, params = {}) => api.get(`/binders/${binderId}/entries/${binderCardId}/equivalent-prints`, { params }).then(r => r.data)
export const getBinderPrintOptimization = (binderId, params = {}) => api.get(`/binders/${binderId}/optimize-prints`, { params }).then(r => r.data)
export const applyBinderPrintOptimization = (binderId, selectedBinderCardIds = null, params = {}) => api.post(`/binders/${binderId}/optimize-prints`, selectedBinderCardIds ? { selected_binder_card_ids: selectedBinderCardIds } : {}, { params }).then(r => r.data)
export const switchBinderEntryCard = (binderId, binderCardId, cardId, collectionItemId = null) => api.put(`/binders/${binderId}/entries/${binderCardId}/card`, { card_id: cardId, collection_item_id: collectionItemId }).then(r => r.data)
export const addBinderEntryToWishlist = (binderId, binderCardId, quantity = null) => api.post(`/binders/${binderId}/entries/${binderCardId}/wishlist`, null, { params: quantity ? { quantity } : {} }).then(r => r.data)
export const addBinderCardsToWishlist = (binderId) => api.post(`/binders/${binderId}/wishlist`).then(r => r.data)
export const convertWishlistBinderToCollection = (binderId) => api.post(`/binders/${binderId}/convert-to-collection`).then(r => r.data)
export const convertCollectionBinderToWishlist = (binderId) => api.post(`/binders/${binderId}/convert-to-wishlist`).then(r => r.data)
export const removeCardFromBinder = (binderId, cardId) => api.delete(`/binders/${binderId}/cards/${cardId}`)
export const removeBinderEntry = (binderId, binderCardId) => api.delete(`/binders/${binderId}/entries/${binderCardId}`)
export const importBinderCsv = (binderId, file) => {
  const formData = new FormData()
  formData.append('file', file)
  return api.post(`/binders/${binderId}/import-csv`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  }).then(r => r.data)
}
export const exportBinderCsv = (binderId) => {
  const token = localStorage.getItem('token')
  const config = { responseType: 'blob' }
  if (token) config.headers = { Authorization: `Bearer ${token}` }
  return api.get(`/binders/${binderId}/export-csv`, config).then(r => {
    const url = window.URL.createObjectURL(r.data)
    const a = document.createElement('a')
    a.href = url
    a.download = `binder-${binderId}.csv`
    document.body.appendChild(a)
    a.click()
    setTimeout(() => {
      document.body.removeChild(a)
      window.URL.revokeObjectURL(url)
    }, 0)
  })
}

// Dashboard
export const getDashboard = (params) => api.get('/dashboard/', { params })

// Analytics
export const getDuplicates = (params = {}) => api.get('/analytics/duplicates', { params })
export const getTopMovers = (days, params = {}) => api.get('/analytics/top-movers', { params: { ...params, days } })
export const getRarityStats = (params = {}) => api.get('/analytics/rarity-stats', { params })
export const getInvestmentTracker = (params = {}) => api.get('/analytics/investment-tracker', { params })
export const getTradeStats = () => api.get('/analytics/trades-summary')
export const getAnalyticsNewSets = () => api.get('/analytics/new-sets')

// Sync
export const triggerSync = () => api.post('/sync/')
export const triggerPriceSync = () => api.post('/sync/prices')
export const triggerAllPriceSync = () => api.post('/sync/prices/all')
export const getSyncStatus = () => api.get('/sync/status')
export const getFetchSchedules = () => api.get('/sync/schedules').then(response => response.data)
export const saveFetchSchedule = (key, data) => api.put(`/sync/schedules/${encodeURIComponent(key)}`, data).then(response => response.data)
export const runFetchSchedule = (key) => api.post(`/sync/schedules/${encodeURIComponent(key)}/run`).then(response => response.data)
export const getSyncCoverage = (params) => api.get('/sync/coverage', { params })
export const queueSyncJob = (body) => api.post('/sync/jobs', body)
export const cancelSyncJob = (id) => api.delete(`/sync/jobs/${encodeURIComponent(id)}`)
export const saveSyncPolicy = (body) => api.put('/sync/policy', body)
export const getVariantArtworkOptions = () => api.get('/variant-artwork/options').then(r => r.data)
export const getVariantArtworkReviews = (params) => api.get('/variant-artwork/reviews', { params }).then(r => r.data)
export const queueVariantArtwork = (body) => api.post('/variant-artwork/jobs', body).then(r => r.data)
export const addVariantArtworkReview = (body) => api.post('/variant-artwork/reviews', body).then(r => r.data)
export const updateVariantArtworkReview = (id, action) => api.put(`/variant-artwork/reviews/${id}`, { action }).then(r => r.data)
export const getPriceChartingGuide = (cardId, params) => api.get(`/pricecharting/cards/${encodeURIComponent(cardId)}`, { params }).then(r => r.data)
export const getPriceChartingHistory = (params) => api.get('/pricecharting/history', { params }).then(r => r.data)
export const getCollectorPriceHistory = (params) => api.get('/prices/history', { params }).then(r => r.data)
export const refreshPriceChartingGuide = (cardId) => api.post(`/pricecharting/cards/${encodeURIComponent(cardId)}/refresh`).then(r => r.data)
export const mapPriceChartingProduct = (cardId, body) => api.put(`/pricecharting/cards/${encodeURIComponent(cardId)}/mapping`, body).then(r => r.data)
export const getPriceChartingStatus = () => api.get('/pricecharting/status').then(r => r.data)
export const getPriceChartingReviews = (params) => api.get('/pricecharting/reviews', { params }).then(r => r.data)
export const getPriceChartingSets = () => api.get('/pricecharting/sets').then(r => r.data)
export const mapPriceChartingSet = (setId, url) => api.put(`/pricecharting/sets/${encodeURIComponent(setId)}`, { url }).then(r => r.data)
export const addGradedCard = (listId, body) => api.post(`/graded/lists/${listId}/cards`, body).then(r => r.data)
export const updateGradedCard = (listId, entryId, body) => api.put(`/graded/lists/${listId}/cards/${entryId}`, body).then(r => r.data)
export const setGradedCardPrice = (listId, entryId, body) => api.patch(`/graded/lists/${listId}/cards/${entryId}/price`, body).then(r => r.data)
export const deleteGradedCard = (listId, entryId) => api.delete(`/graded/lists/${listId}/cards/${entryId}`).then(r => r.data)
export const rescheduleFullSync = (intervalDays) => api.post('/sync/reschedule-full', { interval_days: intervalDays })
export const reschedulePriceSync = (intervalMinutes) => api.post('/sync/reschedule-prices', { interval_minutes: intervalMinutes })

// Products
export const getProducts = (params = {}) => api.get('/products/', { params })
export const getProductTypes = () => api.get('/products/types')
export const createProduct = (data) => api.post('/products/', data)
export const createProductBatch = (data) => api.post('/products/batch', data)
export const updateProduct = (id, data) => api.put(`/products/${id}`, data)
export const bulkUpdateProductLifecycle = (data) => api.put('/products/lifecycle/bulk', data)
export const deleteProduct = (id) => api.delete(`/products/${id}`)
export const getProductsSummary = (params = {}) => api.get('/products/summary', { params })
export const linkProductCard = (productId, data) => api.post(`/products/${productId}/cards`, data).then(r => r.data)
export const linkProductCards = (productId, data) => api.post(`/products/${productId}/cards/bulk`, data).then(r => r.data)
export const unlinkProductCard = (productId, productCardId, params = {}) => api.delete(`/products/${productId}/cards/${productCardId}`, { params }).then(r => r.data)
export const bulkUnlinkProductCards = data => api.post('/products/cards/bulk-unlink', data).then(r => r.data)
export const sellProductCard = (productId, productCardId, data) => api.post(`/products/${productId}/cards/${productCardId}/sell`, data).then(r => r.data)
export const addProductLedgerEntry = (productId, data) => api.post(`/products/${productId}/ledger`, data).then(r => r.data)

export const getTrades = () => api.get('/trades/').then(r => r.data)
export const getTrade = (id) => api.get(`/trades/${id}`).then(r => r.data)
export const createTrade = (data, params = {}) => api.post('/trades/', data, { params }).then(r => r.data)
export const updateTrade = (id, data, params = {}) => api.put(`/trades/${id}`, data, { params }).then(r => r.data)
export const valueTrade = (data, params = {}) => api.post('/trades/value', data, { params }).then(r => r.data)

// Export
export const exportCSV = (params = {}) => {
  const token = localStorage.getItem('token')
  const config = {
    responseType: 'blob',
    params,
  }
  if (token) {
    config.headers = { Authorization: `Bearer ${token}` }
  }
  return api.get('/export/checklists.csv', { ...config, timeout: 0 }).then(r => {
    const url = window.URL.createObjectURL(r.data)
    const a = document.createElement('a')
    a.href = url
    a.download = 'pokevault-lists.csv'
    a.click()
    window.URL.revokeObjectURL(url)
  })
}
export const exportPDF = (params = {}) => {
  const token = localStorage.getItem('token')
  const config = {
    responseType: 'blob',
    params,
  }
  if (token) {
    config.headers = { Authorization: `Bearer ${token}` }
  }
  return api.get('/export/pdf', config).then(r => {
    const url = window.URL.createObjectURL(r.data)
    const a = document.createElement('a')
    a.href = url
    a.download = 'collection.pdf'
    a.click()
    window.URL.revokeObjectURL(url)
  })
}

// Backup
export const downloadBackup = (include = 'full') => {
  const token = localStorage.getItem('token')
  const config = {
    responseType: 'blob',
    params: { include },
  }
  if (token) {
    config.headers = { Authorization: `Bearer ${token}` }
  }
  return api.get('/backup/download', { ...config, timeout: 0 }).then(r => {
    const url = window.URL.createObjectURL(r.data)
    const a = document.createElement('a')
    a.href = url
    a.download = 'pokevault-backup.sqlite3'
    a.click()
    window.URL.revokeObjectURL(url)
  })
}
export const restoreBackup = (file) => {
  const formData = new FormData()
  formData.append('file', file)
  return api.post('/backup/restore', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 0,
  })
}

export const downloadCatalogue = async (include_uploads = false, include_images = true, onProgress = () => {}) => {
  let job = (await api.post('/catalogue-transfer/exports', null, { params: { include_uploads, include_images } })).data
  onProgress(job)
  while (['queued', 'running'].includes(job.status)) {
    await new Promise(resolve => setTimeout(resolve, 750))
    job = (await api.get(`/catalogue-transfer/exports/${job.id}`)).data
    onProgress(job)
  }
  if (job.status !== 'ready') throw new Error(job.error || 'Catalogue export failed. Please try again.')
  const response = await api.get(`/catalogue-transfer/exports/${job.id}/download`, { responseType: 'blob', timeout: 0, onDownloadProgress: event => onProgress({ phase: 'Downloading catalogue', percent: event.total ? Math.round(event.loaded / event.total * 100) : 0, current: event.loaded, total: event.total || job.bytes }) })
  const url = URL.createObjectURL(response.data), anchor = document.createElement('a')
  anchor.href = url; anchor.download = 'pokevault-catalogue.sqlite3'; anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export const importCatalogue = (file, enable_languages = true) => {
  const body = new FormData(); body.append('file', file)
  return api.post('/catalogue-transfer/import', body, { params: { enable_languages }, headers: { 'Content-Type': 'multipart/form-data' }, timeout: 0 }).then(response => response.data)
}
export const getArtworkHistory = params => api.get('/variant-artwork/history', { params }).then(response => response.data)
export const restoreArtworkHistory = id => api.post(`/variant-artwork/history/${encodeURIComponent(id)}/restore`).then(response => response.data)
export const getArtworkHistoryImage = (id, kind) => api.get(`/variant-artwork/history/${encodeURIComponent(id)}/image/${kind}`, { responseType: 'blob' }).then(response => response.data)
export const getContacts = () => api.get('/settings/contacts').then(response => response.data)
export const saveContacts = body => api.put('/settings/contacts', body).then(response => response.data)
export const getPublicContacts = () => api.get('/settings/public-contacts').then(response => response.data)

let clientDiagnosticsEnabled = false
export const setClientDiagnosticsEnabled = enabled => { clientDiagnosticsEnabled = enabled }
export function logFeatureEvent(feature, status, count) {
  if (clientDiagnosticsEnabled) api.post('/settings/debug-event', { feature, status, ...(Number.isFinite(count) ? { count } : {}) }).catch(() => {})
}

// Settings
export const getSettings = () => api.get('/settings/')
export const saveSettings = (data) => api.put('/settings/', data)
export const getSetting = (key) => api.get(`/settings/${key}`).then(r => r.data)
export const setSetting = (key, value) => api.post(`/settings/${key}`, { value }).then(r => r.data)
export const getScannerConfiguration = () => api.get('/settings/scanner').then(r => r.data)
export const updateScannerConfiguration = (data) => api.put('/settings/scanner', data).then(r => r.data)
export const testScannerConfiguration = (data) => api.post('/settings/scanner/test', data, {
  timeout: scannerTestRequestTimeoutMs(data?.request_timeout_seconds),
}).then(r => r.data)
export const getTelegramStatus = () => api.get('/settings/telegram_status').then(r => r.data)
export const deleteScanDiagnostics = () => api.delete('/settings/scan-diagnostics').then(r => r.data)
export const getFetchLogs = (params) => api.get('/settings/fetch-log', { params }).then(response => response.data)
export const clearFetchLogs = () => api.delete('/settings/fetch-log').then(response => response.data)

const downloadSettingsLog = (path, filename) => {
  const token = localStorage.getItem('token')
  const config = { responseType: 'blob' }
  if (token) {
    config.headers = { Authorization: `Bearer ${token}` }
  }
  return api.get(path, config).then(r => {
    const url = window.URL.createObjectURL(r.data)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => window.URL.revokeObjectURL(url), 0)
  })
}
export const downloadDebugLog = () => downloadSettingsLog('/settings/debug-log', 'pokevault-debug.log')
export const downloadFetchLogs = () => downloadSettingsLog('/settings/fetch-log/download', 'fetch-failures.jsonl')

// Social
export const compareUsers = (userId, params = {}) => api.get(`/social/compare/${userId}`, { params })
export const getAchievements = (userId, params = {}) => api.get(`/social/achievements/${userId}`, { params })

export default api

export const getSlabPhoto = (url, signal) => api.get(url.replace(/^\/api/, ''), { responseType: 'blob', signal }).then(r => r.data)
export const uploadSlabPhoto = (listId, entryId, side, file) => {
  const body = new FormData(); body.append('file', file)
  return api.put(`/graded/lists/${listId}/cards/${entryId}/photos/${side}`, body, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}
export const deleteSlabPhoto = (listId, entryId, side) => api.delete(`/graded/lists/${listId}/cards/${entryId}/photos/${side}`).then(r => r.data)

export const getSavedViews = () => api.get('/saved-views').then(r => Array.isArray(r.data.views) ? r.data.views : [])
export const getSavedViewRarities = () => api.get('/saved-views/rarities').then(r => Array.isArray(r.data.rarities) ? r.data.rarities : [])
export const saveSavedView = view => view.id
  ? api.put(`/saved-views/${encodeURIComponent(view.id)}`, { name: view.name, definition: view.definition, revision: view.revision, is_public: view.is_public, is_favorite: view.is_favorite }).then(r => r.data)
  : api.post('/saved-views', { name: view.name, definition: view.definition, is_public: view.is_public, is_favorite: view.is_favorite }).then(r => r.data)
export const deleteSavedView = view => api.delete(`/saved-views/${encodeURIComponent(view.id)}`, { params: { revision: view.revision } }).then(r => r.data)
export const resolveSavedView = (definition, page = 1, page_size = 36, signal, availability = 'all', available_keys = [], options = {}) => api.post('/saved-views/resolve', {
  definition,
  page,
  page_size,
  availability,
  available_keys,
  ...(options?.shop_id != null ? { shop_id: options.shop_id } : {}),
  ...(options?.filter_label ? { filter_label: options.filter_label } : {}),
}, { signal }).then(r => r.data)
export const summarizeSavedView = (definition, signal) => api.post('/saved-views/summary', { definition }, { signal }).then(r => r.data)
export const shareSavedView = body => api.post('/saved-views/shares', body).then(r => r.data)
export const getSharedSavedView = token => api.get(`/saved-views/shares/${encodeURIComponent(token)}`).then(r => r.data)
export const savedViewCartSnapshot = definition => api.post('/saved-views/cart-snapshot', { definition }).then(r => r.data)
export const getSavedViewCartItems = definition => api.post('/saved-views/cart-items', { definition }).then(r => r.data.items)

export const setVariantPrice = (id, body) => api.put(`/checklists/variants/${id}/price`, body).then(r => r.data)

export const adoptSavedView = token => api.post(`/saved-views/shares/${encodeURIComponent(token)}/adopt`).then(r => r.data)

export const getPokedexBinderMode = () => api.get('/binder-planner/pokedex-mode').then(r => r.data.mode || 'per_generation')
export const getBinderPlannerSizes = () => api.get('/binder-planner/sizes').then(r => r.data.sizes || [])
export const createBinderPlannerSize = body => api.post('/binder-planner/sizes', body).then(r => r.data)
export const deleteBinderPlannerSize = sizeId => api.delete(`/binder-planner/sizes/${encodeURIComponent(sizeId)}`).then(r => r.data)
export const getBinderPlannerSources = (excludePlannerId = null) => api.get('/binder-planner/sources', { params: excludePlannerId ? { exclude_planner_id: excludePlannerId } : {} }).then(r => r.data)
export const getBinderPlannerBySource = (kind, sourceId) => api.get('/binder-planner/by-source', { params: { kind, source_id: String(sourceId) } }).then(r => r.data)
export const createBinderPlanner = body => api.post('/binder-planner/planners', body).then(r => r.data)
export const updateBinderPlanner = (plannerId, body) => api.put(`/binder-planner/planners/${encodeURIComponent(plannerId)}`, body).then(r => r.data)
export const getBinderPlannerResizePreview = (plannerId, sizeId) => api.get(`/binder-planner/planners/${encodeURIComponent(plannerId)}/resize-preview`, { params: { size_id: sizeId } }).then(r => r.data)
export const deleteBinderPlanner = plannerId => api.delete(`/binder-planner/planners/${encodeURIComponent(plannerId)}`).then(r => r.data)
export const getBinderArtworks = () => api.get('/binder-planner/artworks').then(r => r.data.artworks || [])
export const uploadBinderArtwork = (fileOrPayload, options = {}) => {
  const isObject = fileOrPayload && typeof fileOrPayload === 'object' && 'file' in fileOrPayload
  const file = isObject ? fileOrPayload.file : fileOrPayload
  const name = isObject ? fileOrPayload.name : options.name
  const group = isObject ? fileOrPayload.group : options.group
  const body = new FormData()
  body.append('file', file)
  if (typeof name === 'string' && name.trim()) body.append('name', name.trim())
  if (typeof group === 'string' && group.trim()) body.append('group', group.trim())
  return api.post('/binder-planner/artworks', body, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}
export const updateBinderArtwork = (artworkId, body) => api.put(`/binder-planner/artworks/${encodeURIComponent(artworkId)}`, body).then(r => r.data)
export const deleteBinderArtwork = artworkId => api.delete(`/binder-planner/artworks/${encodeURIComponent(artworkId)}`).then(r => r.data)

export const getLatestImageHashLab = () => api.get('/settings/scanner/image-hash/lab/latest').then(r => r.data)
export const runImageHashLab = formData => api.post('/settings/scanner/image-hash/lab', formData, {
  headers: { 'Content-Type': 'multipart/form-data' },
}).then(r => r.data)

export const getShops = (params = {}) => api.get('/shops', { params }).then(r => r.data)
export const getShop = shopId => api.get(`/shops/${encodeURIComponent(shopId)}`).then(r => r.data)
export const createShop = body => api.post('/shops', body).then(r => r.data)
export const updateShop = (shopId, body) => api.patch(`/shops/${encodeURIComponent(shopId)}`, body).then(r => r.data)
export const deleteShop = shopId => api.delete(`/shops/${encodeURIComponent(shopId)}`).then(r => r.data)
export const getShopOffers = (shopId, params = {}, signal) => api.get(`/shops/${encodeURIComponent(shopId)}/offers`, { params, signal }).then(r => r.data)
export const searchAllShopOffers = (params = {}, signal) => api.get('/shops/offers', { params, signal }).then(r => r.data)
export const refreshShop = shopId => api.post(`/shops/${encodeURIComponent(shopId)}/refresh`).then(r => r.data)
export const checkNewShopOffers = shopId => api.post(`/shops/${encodeURIComponent(shopId)}/check-new`).then(r => r.data)
export const refreshAllShops = () => api.post('/shops/refresh-all').then(r => r.data)
export const rematchShop = shopId => api.post(`/shops/${encodeURIComponent(shopId)}/rematch`).then(r => r.data)
export const resolveProxyDecklist = (text, language = 'en') => api.post('/proxies/resolve-decklist', { text, language }).then(r => r.data)
export const searchProxyCards = (params, options = {}) => api.get('/proxies/search', { params, signal: options.signal }).then(r => r.data)
export const getPublicScannerStatus = () => api.get('/settings/public-scanner').then(r => r.data)
export const setPublicScannerEnabled = enabled => api.put('/settings/scanner/public', { enabled: Boolean(enabled) }).then(r => r.data)
export const recognizeCardPublic = (file, { language = 'auto', setId = '', signal } = {}) => {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('language', language || 'auto')
  if (setId) formData.append('set_id', setId)
  return api.post('/recognize/public', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 30_000,
    signal,
  }).then(r => r.data)
}
