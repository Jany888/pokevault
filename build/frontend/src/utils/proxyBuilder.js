export const PROXY_DRAFT_STORAGE_KEY = 'pokevault-proxy-builder-v1'
export const PROXY_SETTINGS_STORAGE_KEY = 'pokevault-proxy-settings-v1'
export const MAX_COPIES_PER_CARD = 99

export const DEFAULT_PROXY_SETTINGS = {
  artwork: 'full',
  fullLayout: 'edge',
  showOverlayPill: true,
  showProxyTag: true,
  tone: 'normal',
  cutGuides: 'dashed',
  spacing: true,
  includeBacks: false,
  paper: 'a4',
  size: 'template',
}

const VALID_PROXY_SETTINGS = {
  artwork: new Set(['full', 'minimal']),
  fullLayout: new Set(['edge', 'footer']),
  tone: new Set(['normal', 'faded', 'grayscale', 'grayscale_faded']),
  cutGuides: new Set(['dashed', 'crop']),
  paper: new Set(['a4', 'letter']),
  size: new Set(['template', 'standard']),
}

export const PROXY_SORT_OPTIONS = [
  ['added', 'Added order'],
  ['set_number', 'Set & # number'],
  ['name_asc', 'Name A–Z'],
  ['name_desc', 'Name Z–A'],
  ['rarity', 'Rarity'],
  ['copies_desc', 'Copies (high → low)'],
]

export const SAMPLE_PTCGL_DECKLIST = `Pokémon: 6
4 Charmander OBF 026
2 Charizard ex OBF 125

Trainer: 6
4 Ultra Ball SVI 196
2 Iono PAL 185

Energy: 4
4 Basic {R} Energy SVE 002`

export const COMMON_PTCGL_SET_CODES = [
  ['SVI', 'Scarlet & Violet'],
  ['PAL', 'Paldea Evolved'],
  ['OBF', 'Obsidian Flames'],
  ['MEW', '151'],
  ['PAR', 'Paradox Rift'],
  ['PAF', 'Paldean Fates'],
  ['TEF', 'Temporal Forces'],
  ['TWM', 'Twilight Masquerade'],
  ['SFA', 'Shrouded Fable'],
  ['SCR', 'Stellar Crown'],
  ['SSP', 'Surging Sparks'],
  ['PRE', 'Prismatic Evolutions'],
  ['JTG', 'Journey Together'],
  ['DRI', 'Destined Rivals'],
  ['SVP', 'SV Black Star Promos'],
  ['SVE', 'SV Basic Energy'],
]

export function proxyItemKey(item) {
  const cardId = item?.card_id || item?.card?.id || ''
  const variant = String(item?.variant_key ?? item?.variant ?? 'normal').trim().toLowerCase()
  return `${cardId}::${variant}`
}

export function normalizeProxyItem(raw) {
  const card = raw?.card || {}
  const card_id = raw?.card_id || card.id || ''
  if (!card_id) return null
  const variant_key = String(raw?.variant_key || raw?.variant || 'normal').trim().toLowerCase() || 'normal'
  const variant = String(raw?.variant || raw?.variant_key || 'Normal').trim() || 'Normal'
  const parsedCopies = Number(raw?.copies ?? raw?.quantity ?? 1)
  const copies = Number.isFinite(parsedCopies) ? Math.max(1, Math.min(MAX_COPIES_PER_CARD, Math.round(parsedCopies))) : 1
  const setRef = card.set_ref || card.set || (card.set_name ? { name: card.set_name, id: card.set_id } : null)
  return {
    key: `${card_id}::${variant_key}`,
    card_id,
    variant_id: raw?.variant_id ?? null,
    variant_key,
    variant,
    image_url: raw?.image_url || null,
    copies,
    excluded: Boolean(raw?.excluded),
    card: {
      id: card_id,
      name: card.name || 'Unnamed card',
      number: card.number ?? card.localId ?? '',
      set_id: card.set_id || setRef?.id || '',
      set_ref: setRef ? {
        id: setRef.id || card.set_id || '',
        tcg_set_id: setRef.tcg_set_id || card.set_id || '',
        name: setRef.name || card.set_name || card.set_id || '',
        abbreviation: setRef.abbreviation || null,
        printed_total: setRef.printed_total ?? null,
      } : null,
      rarity: card.rarity || '',
      lang: card.lang || '',
      images_small: card.images_small || null,
      images_large: card.images_large || null,
      image_override_url: card.image_override_url || raw?.image_override_url || null,
    },
  }
}

export function addProxyItems(queue, incoming, { incrementExisting = false } = {}) {
  const next = [...queue]
  const indexByKey = new Map(next.map((item, idx) => [item.key, idx]))
  let added = 0
  let updated = 0
  for (const raw of incoming || []) {
    const item = normalizeProxyItem(raw)
    if (!item) continue
    const existingIdx = indexByKey.get(item.key)
    if (existingIdx !== undefined) {
      const current = next[existingIdx]
      const nextCopies = incrementExisting
        ? Math.min(MAX_COPIES_PER_CARD, current.copies + item.copies)
        : current.copies
      const nextImageUrl = item.image_url || current.image_url || null
      const nextVariantId = item.variant_id ?? current.variant_id ?? null
      const imageChanged = nextImageUrl !== (current.image_url || null) || nextVariantId !== (current.variant_id ?? null)
      if (current.excluded || nextCopies !== current.copies || imageChanged) {
        next[existingIdx] = {
          ...current,
          copies: nextCopies,
          excluded: false,
          image_url: nextImageUrl,
          variant_id: nextVariantId,
          card: {
            ...current.card,
            image_override_url: item.card?.image_override_url || current.card?.image_override_url || null,
          },
        }
        updated += 1
      }
    } else {
      indexByKey.set(item.key, next.length)
      next.push(item)
      added += 1
    }
  }
  return { items: next, added, updated }
}

export function setProxyItemCopies(queue, key, copies) {
  const clamped = Math.max(1, Math.min(MAX_COPIES_PER_CARD, Math.round(Number(copies) || 1)))
  return queue.map(item => (item.key === key ? { ...item, copies: clamped } : item))
}

export function toggleProxyItemExcluded(queue, key) {
  return queue.map(item => (item.key === key ? { ...item, excluded: !item.excluded } : item))
}

export function setProxyItemsExcluded(queue, keys, excluded) {
  const target = new Set(keys)
  return queue.map(item => (target.has(item.key) ? { ...item, excluded: Boolean(excluded) } : item))
}

export function removeProxyItem(queue, key) {
  return queue.filter(item => item.key !== key)
}

export function proxyQueueFacets(queue) {
  const sets = new Set()
  const rarities = new Set()
  const variants = new Set()
  for (const item of queue) {
    const setName = item.card?.set_ref?.name || item.card?.set_id
    if (setName) sets.add(setName)
    if (item.card?.rarity) rarities.add(item.card.rarity)
    if (item.variant) variants.add(item.variant)
  }
  return {
    sets: [...sets].sort((a, b) => a.localeCompare(b)),
    rarities: [...rarities].sort((a, b) => a.localeCompare(b)),
    variants: [...variants].sort((a, b) => a.localeCompare(b)),
  }
}

export function filterProxyQueue(queue, { q = '', setName = '', rarity = '', variant = '', status = 'all' } = {}) {
  const term = String(q || '').trim().toLowerCase()
  return queue.filter(item => {
    if (status === 'included' && item.excluded) return false
    if (status === 'excluded' && !item.excluded) return false
    if (setName) {
      const itemSet = item.card?.set_ref?.name || item.card?.set_id || ''
      if (itemSet !== setName) return false
    }
    if (rarity && (item.card?.rarity || '') !== rarity) return false
    if (variant && (item.variant || '') !== variant) return false
    if (term) {
      const haystack = [
        item.card?.name,
        item.card?.number,
        item.card?.set_ref?.name,
        item.card?.set_id,
        item.card?.rarity,
        item.variant,
      ].filter(Boolean).join(' ').toLowerCase()
      if (!haystack.includes(term)) return false
    }
    return true
  })
}

function compareCardNumbers(a, b) {
  const rawA = String(a ?? '').split('/')[0].replace(/^#/, '').trim()
  const rawB = String(b ?? '').split('/')[0].replace(/^#/, '').trim()
  const numA = /^\d+$/.test(rawA) ? Number(rawA) : null
  const numB = /^\d+$/.test(rawB) ? Number(rawB) : null
  if (numA !== null && numB !== null) return numA - numB
  if (numA !== null) return -1
  if (numB !== null) return 1
  return rawA.localeCompare(rawB, undefined, { numeric: true, sensitivity: 'base' })
}

export function sortProxyQueue(queue, sort = 'added') {
  if (!Array.isArray(queue) || sort === 'added') return queue || []
  const indexed = queue.map((item, idx) => ({ item, idx }))
  indexed.sort((a, b) => {
    const itemA = a.item
    const itemB = b.item
    let cmp = 0
    if (sort === 'set_number') {
      const setA = itemA.card?.set_ref?.name || itemA.card?.set_id || ''
      const setB = itemB.card?.set_ref?.name || itemB.card?.set_id || ''
      cmp = setA.localeCompare(setB, undefined, { sensitivity: 'base' })
      if (!cmp) cmp = compareCardNumbers(itemA.card?.number, itemB.card?.number)
      if (!cmp) cmp = (itemA.card?.name || '').localeCompare(itemB.card?.name || '', undefined, { sensitivity: 'base' })
      if (!cmp) cmp = (itemA.variant || '').localeCompare(itemB.variant || '', undefined, { sensitivity: 'base' })
    } else if (sort === 'name_asc') {
      cmp = (itemA.card?.name || '').localeCompare(itemB.card?.name || '', undefined, { sensitivity: 'base' })
      if (!cmp) cmp = compareCardNumbers(itemA.card?.number, itemB.card?.number)
    } else if (sort === 'name_desc') {
      cmp = (itemB.card?.name || '').localeCompare(itemA.card?.name || '', undefined, { sensitivity: 'base' })
      if (!cmp) cmp = compareCardNumbers(itemA.card?.number, itemB.card?.number)
    } else if (sort === 'rarity') {
      const rarA = itemA.card?.rarity || '\uffff'
      const rarB = itemB.card?.rarity || '\uffff'
      cmp = rarA.localeCompare(rarB, undefined, { sensitivity: 'base' })
      if (!cmp) cmp = (itemA.card?.name || '').localeCompare(itemB.card?.name || '', undefined, { sensitivity: 'base' })
    } else if (sort === 'copies_desc') {
      cmp = (Number(itemB.copies) || 1) - (Number(itemA.copies) || 1)
      if (!cmp) cmp = (itemA.card?.name || '').localeCompare(itemB.card?.name || '', undefined, { sensitivity: 'base' })
    }
    return cmp || (a.idx - b.idx)
  })
  return indexed.map(entry => entry.item)
}

export function buildProxySelection(queue) {
  const groups = []
  let count = 0
  for (const item of queue) {
    if (item.excluded) continue
    const copies = Math.max(1, Math.min(MAX_COPIES_PER_CARD, Number(item.copies) || 1))
    groups.push({
      entry: {
        card: item.card,
        card_id: item.card_id,
        variant_id: item.variant_id ?? null,
        variant_key: item.variant_key,
        variant: item.variant,
        image_url: item.image_url || null,
      },
      copies,
    })
    count += copies
  }
  return { groups, count }
}

export function loadProxyDraft(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return []
  try {
    const raw = storage.getItem(PROXY_DRAFT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.map(normalizeProxyItem).filter(Boolean)
  } catch {
    return []
  }
}

export function saveProxyDraft(items, storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return
  try {
    storage.setItem(PROXY_DRAFT_STORAGE_KEY, JSON.stringify(items))
  } catch {
    // Ignore storage quota or private browsing errors gracefully.
  }
}

export function loadProxySettings(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return { ...DEFAULT_PROXY_SETTINGS }
  try {
    const raw = storage.getItem(PROXY_SETTINGS_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_PROXY_SETTINGS }
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PROXY_SETTINGS }
    return {
      artwork: VALID_PROXY_SETTINGS.artwork.has(parsed.artwork) ? parsed.artwork : DEFAULT_PROXY_SETTINGS.artwork,
      fullLayout: VALID_PROXY_SETTINGS.fullLayout.has(parsed.fullLayout) ? parsed.fullLayout : DEFAULT_PROXY_SETTINGS.fullLayout,
      showOverlayPill: typeof parsed.showOverlayPill === 'boolean' ? parsed.showOverlayPill : DEFAULT_PROXY_SETTINGS.showOverlayPill,
      showProxyTag: typeof parsed.showProxyTag === 'boolean' ? parsed.showProxyTag : DEFAULT_PROXY_SETTINGS.showProxyTag,
      tone: VALID_PROXY_SETTINGS.tone.has(parsed.tone) ? parsed.tone : DEFAULT_PROXY_SETTINGS.tone,
      cutGuides: VALID_PROXY_SETTINGS.cutGuides.has(parsed.cutGuides) ? parsed.cutGuides : DEFAULT_PROXY_SETTINGS.cutGuides,
      spacing: typeof parsed.spacing === 'boolean' ? parsed.spacing : DEFAULT_PROXY_SETTINGS.spacing,
      includeBacks: typeof parsed.includeBacks === 'boolean' ? parsed.includeBacks : DEFAULT_PROXY_SETTINGS.includeBacks,
      paper: VALID_PROXY_SETTINGS.paper.has(parsed.paper) ? parsed.paper : DEFAULT_PROXY_SETTINGS.paper,
      size: VALID_PROXY_SETTINGS.size.has(parsed.size) ? parsed.size : DEFAULT_PROXY_SETTINGS.size,
    }
  } catch {
    return { ...DEFAULT_PROXY_SETTINGS }
  }
}

export function saveProxySettings(settings, storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return
  try {
    storage.setItem(PROXY_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Ignore storage quota or private browsing errors gracefully.
  }
}

const SET_NAME_TO_CODE = new Map([
  ...COMMON_PTCGL_SET_CODES.map(([code, name]) => [name.toLowerCase(), code]),
  ['scarlet & violet 151', 'MEW'],
  ['scarlet & violet—151', 'MEW'],
  ['scarlet & violet base set', 'SVI'],
  ['scarlet & violet energies', 'SVE'],
  ['mega evolution', 'MEG'],
  ['base set', 'BS'],
])

const TCG_ID_TO_CODE = new Map([
  ['sv01', 'SVI'], ['sv1', 'SVI'],
  ['sv02', 'PAL'], ['sv2', 'PAL'],
  ['sv03', 'OBF'], ['sv3', 'OBF'],
  ['sv03.5', 'MEW'], ['sv3.5', 'MEW'],
  ['sv04', 'PAR'], ['sv4', 'PAR'],
  ['sv04.5', 'PAF'], ['sv4.5', 'PAF'],
  ['sv05', 'TEF'], ['sv5', 'TEF'],
  ['sv06', 'TWM'], ['sv6', 'TWM'],
  ['sv06.5', 'SFA'], ['sv6.5', 'SFA'],
  ['sv07', 'SCR'], ['sv7', 'SCR'],
  ['sv08', 'SSP'], ['sv8', 'SSP'],
  ['sv08.5', 'PRE'], ['sv8.5', 'PRE'],
  ['sv09', 'JTG'], ['sv9', 'JTG'],
  ['sv10', 'DRI'], ['sv10', 'DRI'],
  ['svp', 'SVP'], ['sve', 'SVE'],
  ['me01', 'MEG'], ['me1', 'MEG'],
  ['base1', 'BS'],
])

export function resolveExportSetCode(card) {
  const abbr = String(card?.set_ref?.abbreviation || '').trim().toUpperCase()
  if (abbr && /^[A-Za-z][A-Za-z0-9.-]{1,10}$/.test(abbr)) return abbr

  const rawId = String(card?.set_ref?.tcg_set_id || card?.set_id || '').trim().replace(/_[a-z]{2}(?:-[a-z]{2})?$/i, '')
  const mappedById = TCG_ID_TO_CODE.get(rawId.toLowerCase())
  if (mappedById) return mappedById

  const setName = String(card?.set_ref?.name || '').trim().toLowerCase()
  const mappedByName = SET_NAME_TO_CODE.get(setName)
  if (mappedByName) return mappedByName

  if (rawId && /^[A-Za-z][A-Za-z0-9.-]{1,10}$/.test(rawId)) return rawId.toUpperCase()
  return ''
}

export function formatProxyDecklistLine(item, { includeVariants = true } = {}) {
  const copies = Math.max(1, Math.min(MAX_COPIES_PER_CARD, Number(item?.copies) || 1))
  const name = String(item?.card?.name || 'Unnamed card').trim()
  const setCode = resolveExportSetCode(item?.card)
  const number = String(item?.card?.number || '').split('/')[0].trim().replace(/^#/, '')
  const parts = [String(copies), name]
  if (setCode && number) {
    parts.push(setCode, number)
  }
  const variant = String(item?.variant || '').trim()
  if (includeVariants && variant) {
    parts.push(`[${variant}]`)
  }
  return parts.join(' ')
}

export function formatProxyDecklist(queue, { title = '', includeVariants = true, includeExcluded = false } = {}) {
  const included = (queue || []).filter(item => !item.excluded)
  const excluded = (queue || []).filter(item => item.excluded)
  const totalCopies = included.reduce((sum, item) => sum + Math.max(1, Number(item.copies) || 1), 0)
  const lines = []
  const cleanTitle = String(title || '').trim()
  lines.push(`# ${cleanTitle || 'PokeVault Proxy List'} (${totalCopies} ${totalCopies === 1 ? 'card' : 'cards'})`)
  for (const item of included) {
    lines.push(formatProxyDecklistLine(item, { includeVariants }))
  }
  if (includeExcluded && excluded.length > 0) {
    lines.push('')
    lines.push(`# Excluded (${excluded.length} — commented out so re-pasting skips them):`)
    for (const item of excluded) {
      lines.push(`# ${formatProxyDecklistLine(item, { includeVariants })}`)
    }
  }
  return lines.join('\n')
}
