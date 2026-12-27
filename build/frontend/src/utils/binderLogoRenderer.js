/**
 * 100% browser-side Binder Cover Logo & Spine Label rendering, SVG export,
 * 300-DPI PNG export, exact-millimeter jsPDF print sheet (single & batch),
 * custom local FontFace loading, .pokevault-logo.json persistence, and
 * direct IndexedDB handoff to Public Binder Planner.
 *
 * Zero server writes for non-admin visitors.
 */

import { jsPDF } from 'jspdf'
import {
  estimateDataUrlBytes,
  loadLocalBinderState,
  saveLocalBinderState,
  triggerFileDownload,
} from './binderLocalStore'

export const LOGO_FILE_FORMAT = 'pokevault-binder-logo'
export const LOGO_FILE_VERSION = 1

export const LOGO_DRAFT_STORAGE_KEY = 'pokevault-binder-logo-draft-v1'
export const LOGO_TEMPLATES_STORAGE_KEY = 'pokevault-binder-logo-templates-v1'
export const LOGO_SPINE_QUEUE_STORAGE_KEY = 'pokevault-binder-logo-spine-queue-v1'
export const LOGO_DEFAULT_SIZES_STORAGE_KEY = 'pokevault-binder-logo-default-sizes-v1'

export const CURATED_LOGO_FONTS = [
  { id: 'Luckiest Guy', label: 'Luckiest Guy', css: '"Luckiest Guy", Impact, sans-serif', weight: 400, vibe: 'Chunky classic anime title' },
  { id: 'Bangers', label: 'Bangers', css: '"Bangers", Impact, sans-serif', weight: 400, vibe: 'Bold comic action display' },
  { id: 'Titan One', label: 'Titan One', css: '"Titan One", Impact, sans-serif', weight: 400, vibe: 'Heavy rounded binder spine' },
  { id: 'Chakra Petch', label: 'Chakra Petch', css: '"Chakra Petch", sans-serif', weight: 700, vibe: 'Modern Tera / EX / VSTAR' },
  { id: 'Cinzel', label: 'Cinzel', css: '"Cinzel", Georgia, serif', weight: 800, vibe: 'Luxury Gold Star / vintage' },
  { id: 'Press Start 2P', label: 'Press Start 2P', css: '"Press Start 2P", monospace', weight: 400, vibe: 'Retro 8-bit Game Boy pixel' },
  { id: 'Inter', label: 'Inter Black', css: '"Inter", system-ui, sans-serif', weight: 800, vibe: 'Clean minimalist collector' },
]

export const SPINE_PRESETS = [
  { id: 'vaultx_4', label: 'Vault X / Ultra PRO 4-Pocket', widthMm: 28, heightMm: 185 },
  { id: 'vaultx_9', label: 'Vault X / Ultra PRO 9-Pocket', widthMm: 38, heightMm: 290 },
  { id: 'vaultx_12', label: 'Vault X / Dragon Shield 12-Pocket', widthMm: 45, heightMm: 305 },
  { id: 'ring_1_5', label: 'Standard 3-Ring 1.5"', widthMm: 38, heightMm: 275 },
  { id: 'ring_2', label: 'Standard 3-Ring 2"', widthMm: 50, heightMm: 275 },
  { id: 'ring_3', label: 'Standard 3-Ring 3"', widthMm: 72, heightMm: 275 },
  { id: 'custom', label: 'Custom (W × H mm)', widthMm: 40, heightMm: 270 },
]

export const COVER_SIZE_PRESETS = [
  { id: 'standard_plaque', label: 'Front Plaque (150 × 85 mm)', widthMm: 150, heightMm: 85 },
  { id: 'wide_banner', label: 'Wide Banner (180 × 70 mm)', widthMm: 180, heightMm: 70 },
  { id: 'square_emblem', label: 'Square Emblem (120 × 120 mm)', widthMm: 120, heightMm: 120 },
  { id: 'full_cover', label: 'Full Binder Cover (210 × 280 mm)', widthMm: 210, heightMm: 280 },
  { id: 'custom', label: 'Custom (W × H mm)', widthMm: 150, heightMm: 85 },
]

export const BINDER_SURFACE_SWATCHES = [
  { id: 'transparent', label: 'Transparent', color: null },
  { id: 'obsidian', label: 'Obsidian', color: '#141824' },
  { id: 'navy', label: 'Midnight Navy', color: '#162447' },
  { id: 'crimson', label: 'Crimson', color: '#7f1d1d' },
  { id: 'emerald', label: 'Emerald', color: '#14532d' },
  { id: 'violet', label: 'Royal Violet', color: '#3b0764' },
  { id: 'cream', label: 'Cream', color: '#f3ede2' },
  { id: 'white', label: 'White', color: '#ffffff' },
]

export const EMBLEM_OPTIONS = [
  { id: 'none', label: 'None' },
  { id: 'pokeball', label: 'Poké Ball' },
  { id: 'star', label: 'Star' },
  { id: 'crown', label: 'Crown' },
  { id: 'sparkles', label: 'Sparkles' },
  { id: 'fire', label: 'Fire Energy' },
  { id: 'water', label: 'Water Energy' },
  { id: 'grass', label: 'Grass Energy' },
  { id: 'electric', label: 'Electric Energy' },
  { id: 'psychic', label: 'Psychic Energy' },
  { id: 'dragon', label: 'Dragon Energy' },
  { id: 'dark', label: 'Dark Energy' },
  { id: 'fairy', label: 'Fairy Energy' },
  { id: 'set_symbol', label: 'Official Collection Logo' },
]

export const FRAME_STYLES = [
  { id: 'transparent', label: 'Transparent' },
  { id: 'solid', label: 'Solid / Gradient Strip' },
  { id: 'plaque', label: 'Rounded Plaque' },
  { id: 'double_card', label: 'Double-Line Frame' },
  { id: 'diagonal_stripe', label: 'Diagonal Stripe' },
]

export const PAPER_SIZES = {
  a4: { id: 'a4', label: 'A4 (210 × 297 mm)', widthMm: 210, heightMm: 297 },
  letter: { id: 'letter', label: 'US Letter (215.9 × 279.4 mm)', widthMm: 215.9, heightMm: 279.4 },
}

export const PRINT_MARGIN_MM = 10

export const LOGO_STYLE_PRESETS = [
  {
    id: 'classic_electric',
    name: 'Classic Electric',
    group: 'Signature',
    swatch: ['#ffe63b', '#1d4ed8'],
    patch: {
      fontFamily: 'Luckiest Guy',
      fontWeight: 400,
      fillType: 'gradient',
      fillColor1: '#ffe84d',
      fillColor2: '#f59e0b',
      fillColor3: '#f59e0b',
      useThreeStops: false,
      gradientAngle: 180,
      innerBorderEnabled: true,
      innerBorderWidth: 5,
      innerBorderColor: '#ffffff',
      outerBorderEnabled: true,
      outerBorderWidth: 16,
      outerBorderColor: '#1d4ed8',
      depthMode: 'shadow',
      shadowColor: '#0c1b4d',
      shadowOpacity: 0.72,
      shadowOffsetX: 4,
      shadowOffsetY: 9,
      shadowBlur: 12,
      emblem: 'pokeball',
      emblemColor: '#ffe84d',
      bgColor1: '#0f172a',
      bgColor2: '#1e3a8a',
      bgBorderColor: '#facc15',
    },
  },
  {
    id: 'pokeball_red',
    name: 'Poké Ball Red',
    group: 'Signature',
    swatch: ['#ef4444', '#111827'],
    patch: {
      fontFamily: 'Bangers',
      fontWeight: 400,
      fillType: 'gradient',
      fillColor1: '#ff4d4d',
      fillColor2: '#b91c1c',
      useThreeStops: false,
      gradientAngle: 180,
      innerBorderEnabled: true,
      innerBorderWidth: 5,
      innerBorderColor: '#ffffff',
      outerBorderEnabled: true,
      outerBorderWidth: 14,
      outerBorderColor: '#0f172a',
      depthMode: 'shadow',
      shadowColor: '#000000',
      shadowOpacity: 0.65,
      shadowOffsetX: 3,
      shadowOffsetY: 8,
      shadowBlur: 10,
      emblem: 'pokeball',
      emblemColor: '#ef4444',
      bgColor1: '#18181b',
      bgColor2: '#450a0a',
      bgBorderColor: '#ef4444',
    },
  },
  {
    id: 'secret_gold',
    name: 'Secret Rare Gold',
    group: 'Signature',
    swatch: ['#fde047', '#9a6b16'],
    patch: {
      fontFamily: 'Cinzel',
      fontWeight: 800,
      fillType: 'gradient',
      fillColor1: '#fff6c2',
      fillColor2: '#d4af37',
      fillColor3: '#8a5a10',
      useThreeStops: true,
      gradientAngle: 165,
      innerBorderEnabled: true,
      innerBorderWidth: 4,
      innerBorderColor: '#451a03',
      outerBorderEnabled: true,
      outerBorderWidth: 8,
      outerBorderColor: '#fef08a',
      depthMode: 'shadow',
      shadowColor: '#000000',
      shadowOpacity: 0.8,
      shadowOffsetX: 0,
      shadowOffsetY: 8,
      shadowBlur: 16,
      emblem: 'crown',
      emblemColor: '#fde047',
      bgColor1: '#1c1917',
      bgColor2: '#422006',
      bgBorderColor: '#d4af37',
    },
  },
  {
    id: 'prismatic_holo',
    name: 'Prismatic Holo',
    group: 'Signature',
    swatch: ['#22d3ee', '#ec4899'],
    patch: {
      fontFamily: 'Chakra Petch',
      fontWeight: 700,
      fillType: 'gradient',
      fillColor1: '#22d3ee',
      fillColor2: '#a855f7',
      fillColor3: '#f472b6',
      useThreeStops: true,
      gradientAngle: 115,
      innerBorderEnabled: true,
      innerBorderWidth: 4,
      innerBorderColor: '#ffffff',
      outerBorderEnabled: true,
      outerBorderWidth: 14,
      outerBorderColor: '#0f172a',
      depthMode: 'shadow',
      shadowColor: '#581c87',
      shadowOpacity: 0.7,
      shadowOffsetX: 0,
      shadowOffsetY: 8,
      shadowBlur: 14,
      emblem: 'sparkles',
      emblemColor: '#e879f9',
      bgColor1: '#0f172a',
      bgColor2: '#312e81',
      bgBorderColor: '#38bdf8',
    },
  },
  {
    id: 'obsidian_minimal',
    name: 'Obsidian Minimal',
    group: 'Signature',
    swatch: ['#f8fafc', '#1e293b'],
    patch: {
      fontFamily: 'Inter',
      fontWeight: 800,
      fillType: 'solid',
      fillColor1: '#f8fafc',
      fillColor2: '#cbd5e1',
      useThreeStops: false,
      innerBorderEnabled: false,
      innerBorderWidth: 0,
      innerBorderColor: '#ffffff',
      outerBorderEnabled: true,
      outerBorderWidth: 4,
      outerBorderColor: '#0f172a',
      depthMode: 'none',
      emblem: 'star',
      emblemColor: '#e3000b',
      frameStyle: 'plaque',
      bgFillType: 'solid',
      bgColor1: '#111827',
      bgColor2: '#1f2937',
      bgBorderColor: '#e3000b',
    },
  },
  {
    id: 'retro_8bit',
    name: 'Retro 8-Bit',
    group: 'Signature',
    swatch: ['#facc15', '#7c2d12'],
    patch: {
      fontFamily: 'Press Start 2P',
      fontWeight: 400,
      fillType: 'gradient',
      fillColor1: '#fef08a',
      fillColor2: '#f97316',
      useThreeStops: false,
      gradientAngle: 180,
      innerBorderEnabled: false,
      innerBorderWidth: 0,
      outerBorderEnabled: true,
      outerBorderWidth: 8,
      outerBorderColor: '#111827',
      depthMode: 'extrusion',
      extrusionDepth: 9,
      extrusionColor: '#7c2d12',
      emblem: 'pokeball',
      emblemColor: '#facc15',
      bgColor1: '#18181b',
      bgColor2: '#3f1d0b',
      bgBorderColor: '#facc15',
    },
  },
  {
    id: 'type_fire',
    name: 'Fire',
    group: 'Energy',
    swatch: ['#ff6b35', '#7f1d1d'],
    patch: {
      fontFamily: 'Titan One',
      fontWeight: 400,
      fillType: 'gradient',
      fillColor1: '#fde047',
      fillColor2: '#ff6b35',
      fillColor3: '#dc2626',
      useThreeStops: true,
      gradientAngle: 180,
      innerBorderEnabled: true,
      innerBorderWidth: 4,
      innerBorderColor: '#fff7ed',
      outerBorderEnabled: true,
      outerBorderWidth: 12,
      outerBorderColor: '#7f1d1d',
      depthMode: 'shadow',
      shadowColor: '#450a0a',
      emblem: 'fire',
      emblemColor: '#fb923c',
      bgColor1: '#450a0a',
      bgColor2: '#7c2d12',
      bgBorderColor: '#ff6b35',
    },
  },
  {
    id: 'type_water',
    name: 'Water',
    group: 'Energy',
    swatch: ['#4fc3f7', '#0c4a6e'],
    patch: {
      fontFamily: 'Titan One',
      fontWeight: 400,
      fillType: 'gradient',
      fillColor1: '#e0f2fe',
      fillColor2: '#38bdf8',
      fillColor3: '#0284c7',
      useThreeStops: true,
      gradientAngle: 180,
      innerBorderEnabled: true,
      innerBorderWidth: 4,
      innerBorderColor: '#ffffff',
      outerBorderEnabled: true,
      outerBorderWidth: 12,
      outerBorderColor: '#0c4a6e',
      depthMode: 'shadow',
      shadowColor: '#082f49',
      emblem: 'water',
      emblemColor: '#38bdf8',
      bgColor1: '#082f49',
      bgColor2: '#0c4a6e',
      bgBorderColor: '#4fc3f7',
    },
  },
  {
    id: 'type_grass',
    name: 'Grass',
    group: 'Energy',
    swatch: ['#66bb6a', '#14532d'],
    patch: {
      fontFamily: 'Titan One',
      fontWeight: 400,
      fillType: 'gradient',
      fillColor1: '#dcfce7',
      fillColor2: '#4ade80',
      fillColor3: '#16a34a',
      useThreeStops: true,
      gradientAngle: 180,
      innerBorderEnabled: true,
      innerBorderWidth: 4,
      innerBorderColor: '#ffffff',
      outerBorderEnabled: true,
      outerBorderWidth: 12,
      outerBorderColor: '#14532d',
      depthMode: 'shadow',
      shadowColor: '#052e16',
      emblem: 'grass',
      emblemColor: '#4ade80',
      bgColor1: '#052e16',
      bgColor2: '#14532d',
      bgBorderColor: '#66bb6a',
    },
  },
  {
    id: 'type_electric',
    name: 'Electric',
    group: 'Energy',
    swatch: ['#fdd835', '#713f12'],
    patch: {
      fontFamily: 'Bangers',
      fontWeight: 400,
      fillType: 'gradient',
      fillColor1: '#fef9c3',
      fillColor2: '#facc15',
      fillColor3: '#eab308',
      useThreeStops: true,
      gradientAngle: 180,
      innerBorderEnabled: true,
      innerBorderWidth: 4,
      innerBorderColor: '#ffffff',
      outerBorderEnabled: true,
      outerBorderWidth: 12,
      outerBorderColor: '#1e293b',
      depthMode: 'shadow',
      shadowColor: '#422006',
      emblem: 'electric',
      emblemColor: '#facc15',
      bgColor1: '#1e1b4b',
      bgColor2: '#422006',
      bgBorderColor: '#fdd835',
    },
  },
  {
    id: 'type_psychic',
    name: 'Psychic',
    group: 'Energy',
    swatch: ['#ce93d8', '#581c87'],
    patch: {
      fontFamily: 'Chakra Petch',
      fontWeight: 700,
      fillType: 'gradient',
      fillColor1: '#f5d0fe',
      fillColor2: '#c084fc',
      fillColor3: '#9333ea',
      useThreeStops: true,
      gradientAngle: 165,
      innerBorderEnabled: true,
      innerBorderWidth: 4,
      innerBorderColor: '#ffffff',
      outerBorderEnabled: true,
      outerBorderWidth: 12,
      outerBorderColor: '#3b0764',
      depthMode: 'shadow',
      shadowColor: '#2e1065',
      emblem: 'psychic',
      emblemColor: '#d8b4fe',
      bgColor1: '#2e1065',
      bgColor2: '#581c87',
      bgBorderColor: '#ce93d8',
    },
  },
  {
    id: 'type_dragon',
    name: 'Dragon',
    group: 'Energy',
    swatch: ['#9575cd', '#ca8a04'],
    patch: {
      fontFamily: 'Cinzel',
      fontWeight: 800,
      fillType: 'gradient',
      fillColor1: '#fde68a',
      fillColor2: '#c084fc',
      fillColor3: '#4338ca',
      useThreeStops: true,
      gradientAngle: 150,
      innerBorderEnabled: true,
      innerBorderWidth: 4,
      innerBorderColor: '#fef08a',
      outerBorderEnabled: true,
      outerBorderWidth: 10,
      outerBorderColor: '#1e1b4b',
      depthMode: 'shadow',
      shadowColor: '#0f172a',
      emblem: 'dragon',
      emblemColor: '#fde047',
      bgColor1: '#1e1b4b',
      bgColor2: '#312e81',
      bgBorderColor: '#9575cd',
    },
  },
  {
    id: 'type_dark',
    name: 'Dark',
    group: 'Energy',
    swatch: ['#94a3b8', '#0f172a'],
    patch: {
      fontFamily: 'Chakra Petch',
      fontWeight: 700,
      fillType: 'gradient',
      fillColor1: '#f1f5f9',
      fillColor2: '#94a3b8',
      fillColor3: '#475569',
      useThreeStops: true,
      gradientAngle: 180,
      innerBorderEnabled: true,
      innerBorderWidth: 3,
      innerBorderColor: '#38bdf8',
      outerBorderEnabled: true,
      outerBorderWidth: 12,
      outerBorderColor: '#020617',
      depthMode: 'shadow',
      shadowColor: '#000000',
      emblem: 'dark',
      emblemColor: '#cbd5e1',
      bgColor1: '#020617',
      bgColor2: '#1e293b',
      bgBorderColor: '#64748b',
    },
  },
  {
    id: 'type_fairy',
    name: 'Fairy',
    group: 'Energy',
    swatch: ['#f48fb1', '#831843'],
    patch: {
      fontFamily: 'Luckiest Guy',
      fontWeight: 400,
      fillType: 'gradient',
      fillColor1: '#fce7f3',
      fillColor2: '#f472b6',
      fillColor3: '#db2777',
      useThreeStops: true,
      gradientAngle: 180,
      innerBorderEnabled: true,
      innerBorderWidth: 5,
      innerBorderColor: '#ffffff',
      outerBorderEnabled: true,
      outerBorderWidth: 13,
      outerBorderColor: '#831843',
      depthMode: 'shadow',
      shadowColor: '#500724',
      emblem: 'fairy',
      emblemColor: '#f9a8d4',
      bgColor1: '#500724',
      bgColor2: '#831843',
      bgBorderColor: '#f48fb1',
    },
  },
]

const clamp = (value, min, max, fallback) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

const cleanHex = (value, fallback) => {
  const str = String(value || '').trim()
  return /^#[0-9a-fA-F]{6}$/.test(str) ? str.toLowerCase() : fallback
}

export function createDefaultLogoConfig() {
  return {
    mode: 'cover',
    eyebrow: 'SCARLET & VIOLET',
    title: 'OBSIDIAN\nFLAMES',
    subtitle: 'SV3 · MASTER SET · EN',
    uppercase: true,
    textAlign: 'center',
    fontFamily: 'Luckiest Guy',
    fontWeight: 400,
    fontSize: 142,
    letterSpacing: 3,
    lineHeight: 0.98,
    arcCurve: 12,
    slantDeg: 0,
    fillType: 'gradient',
    fillColor1: '#ffe84d',
    fillColor2: '#f59e0b',
    fillColor3: '#f59e0b',
    useThreeStops: false,
    gradientAngle: 180,
    innerBorderEnabled: true,
    innerBorderWidth: 6,
    innerBorderColor: '#ffffff',
    outerBorderEnabled: true,
    outerBorderWidth: 18,
    outerBorderColor: '#1d4ed8',
    depthMode: 'shadow',
    shadowColor: '#0c1b4d',
    shadowOpacity: 0.72,
    shadowOffsetX: 4,
    shadowOffsetY: 9,
    shadowBlur: 12,
    extrusionDepth: 8,
    extrusionColor: '#0f172a',
    emblem: 'pokeball',
    emblemPosition: 'top',
    emblemSize: 84,
    emblemColor: '#ffe84d',
    selectedSetId: null,
    selectedSetName: '',
    selectedSetCode: '',
    selectedSetLogoUrl: null,
    selectedSetSymbolUrl: null,
    frameStyle: 'transparent',
    bgFillType: 'gradient',
    bgColor1: '#0f172a',
    bgColor2: '#1e3a8a',
    bgBorderColor: '#facc15',
    bgBorderWidth: 6,
    bgRadius: 28,
    padding: 24,
    coverPresetId: 'standard_plaque',
    coverWidthMm: 150,
    coverHeightMm: 85,
    spinePresetId: 'vaultx_9',
    spineWidthMm: 38,
    spineHeightMm: 290,
    spineOrientation: '90cw',
    surfacePreview: 'obsidian',
  }
}

export function normalizeLogoConfig(raw) {
  const base = createDefaultLogoConfig()
  if (!raw || typeof raw !== 'object') return base
  const mode = raw.mode === 'spine' ? 'spine' : 'cover'
  const textAlign = ['left', 'center', 'right'].includes(raw.textAlign) ? raw.textAlign : base.textAlign
  const fillType = raw.fillType === 'solid' ? 'solid' : 'gradient'
  const depthMode = ['none', 'shadow', 'extrusion'].includes(raw.depthMode) ? raw.depthMode : base.depthMode
  const emblemPosition = ['top', 'left', 'right'].includes(raw.emblemPosition) ? raw.emblemPosition : base.emblemPosition
  const frameStyle = FRAME_STYLES.some(f => f.id === raw.frameStyle) ? raw.frameStyle : base.frameStyle
  const bgFillType = raw.bgFillType === 'solid' ? 'solid' : 'gradient'
  const spineOrientation = ['90cw', '90ccw', 'stacked'].includes(raw.spineOrientation) ? raw.spineOrientation : base.spineOrientation

  return {
    ...base,
    mode,
    eyebrow: String(raw.eyebrow ?? base.eyebrow).slice(0, 80),
    title: String(raw.title ?? base.title).slice(0, 140),
    subtitle: String(raw.subtitle ?? base.subtitle).slice(0, 90),
    uppercase: raw.uppercase !== undefined ? Boolean(raw.uppercase) : base.uppercase,
    textAlign,
    fontFamily: String(raw.fontFamily || base.fontFamily).trim().slice(0, 80) || base.fontFamily,
    fontWeight: clamp(raw.fontWeight, 100, 900, base.fontWeight),
    fontSize: clamp(raw.fontSize, 20, 220, base.fontSize),
    letterSpacing: clamp(raw.letterSpacing, -6, 30, base.letterSpacing),
    lineHeight: clamp(raw.lineHeight, 0.85, 1.6, base.lineHeight),
    arcCurve: clamp(raw.arcCurve, -40, 40, base.arcCurve),
    slantDeg: clamp(raw.slantDeg, -15, 15, base.slantDeg),
    fillType,
    fillColor1: cleanHex(raw.fillColor1, base.fillColor1),
    fillColor2: cleanHex(raw.fillColor2, base.fillColor2),
    fillColor3: cleanHex(raw.fillColor3, base.fillColor3),
    useThreeStops: Boolean(raw.useThreeStops),
    gradientAngle: clamp(raw.gradientAngle, 0, 360, base.gradientAngle),
    innerBorderEnabled: raw.innerBorderEnabled !== undefined ? Boolean(raw.innerBorderEnabled) : base.innerBorderEnabled,
    innerBorderWidth: clamp(raw.innerBorderWidth, 0, 24, base.innerBorderWidth),
    innerBorderColor: cleanHex(raw.innerBorderColor, base.innerBorderColor),
    outerBorderEnabled: raw.outerBorderEnabled !== undefined ? Boolean(raw.outerBorderEnabled) : base.outerBorderEnabled,
    outerBorderWidth: clamp(raw.outerBorderWidth, 0, 36, base.outerBorderWidth),
    outerBorderColor: cleanHex(raw.outerBorderColor, base.outerBorderColor),
    depthMode,
    shadowColor: cleanHex(raw.shadowColor, base.shadowColor),
    shadowOpacity: clamp(raw.shadowOpacity, 0, 1, base.shadowOpacity),
    shadowOffsetX: clamp(raw.shadowOffsetX, -24, 24, base.shadowOffsetX),
    shadowOffsetY: clamp(raw.shadowOffsetY, -24, 24, base.shadowOffsetY),
    shadowBlur: clamp(raw.shadowBlur, 0, 40, base.shadowBlur),
    extrusionDepth: clamp(raw.extrusionDepth, 0, 18, base.extrusionDepth),
    extrusionColor: cleanHex(raw.extrusionColor, base.extrusionColor),
    emblem: EMBLEM_OPTIONS.some(e => e.id === raw.emblem) ? raw.emblem : base.emblem,
    emblemPosition,
    emblemSize: clamp(raw.emblemSize, 24, 180, base.emblemSize),
    emblemColor: cleanHex(raw.emblemColor, base.emblemColor),
    selectedSetId: raw.selectedSetId ? String(raw.selectedSetId) : null,
    selectedSetName: String(raw.selectedSetName || ''),
    selectedSetCode: String(raw.selectedSetCode || ''),
    selectedSetLogoUrl: raw.selectedSetLogoUrl ? String(raw.selectedSetLogoUrl) : null,
    selectedSetSymbolUrl: raw.selectedSetSymbolUrl ? String(raw.selectedSetSymbolUrl) : null,
    frameStyle,
    bgFillType,
    bgColor1: cleanHex(raw.bgColor1, base.bgColor1),
    bgColor2: cleanHex(raw.bgColor2, base.bgColor2),
    bgBorderColor: cleanHex(raw.bgBorderColor, base.bgBorderColor),
    bgBorderWidth: clamp(raw.bgBorderWidth, 0, 16, base.bgBorderWidth),
    bgRadius: clamp(raw.bgRadius, 0, 80, base.bgRadius),
    padding: clamp(raw.padding, 12, 120, base.padding),
    coverPresetId: String(raw.coverPresetId || base.coverPresetId),
    coverWidthMm: clamp(raw.coverWidthMm, 40, 320, base.coverWidthMm),
    coverHeightMm: clamp(raw.coverHeightMm, 30, 340, base.coverHeightMm),
    spinePresetId: String(raw.spinePresetId || base.spinePresetId),
    spineWidthMm: clamp(raw.spineWidthMm, 15, 120, base.spineWidthMm),
    spineHeightMm: clamp(raw.spineHeightMm, 80, 360, base.spineHeightMm),
    spineOrientation,
    surfacePreview: BINDER_SURFACE_SWATCHES.some(s => s.id === raw.surfacePreview) ? raw.surfacePreview : base.surfacePreview,
  }
}

export function applyLogoPreset(config, presetId) {
  const preset = LOGO_STYLE_PRESETS.find(item => item.id === presetId)
  if (!preset) return normalizeLogoConfig(config)
  return normalizeLogoConfig({
    ...config,
    ...preset.patch,
    // Keep user's frame style in spine mode if they already chose a strip/plaque.
    frameStyle: preset.patch.frameStyle ?? config.frameStyle,
  })
}

export function mmToPx(mm, dpi = 300) {
  return Math.max(1, Math.round((Number(mm) / 25.4) * Number(dpi)))
}

export function getPhysicalSizeMm(config) {
  const cfg = normalizeLogoConfig(config)
  if (cfg.mode === 'spine') {
    return { widthMm: cfg.spineWidthMm, heightMm: cfg.spineHeightMm }
  }
  return { widthMm: cfg.coverWidthMm, heightMm: cfg.coverHeightMm }
}

export function getExportPixelSize(config, quality = '300dpi') {
  const { widthMm, heightMm } = getPhysicalSizeMm(config)
  const ratio = widthMm / Math.max(1, heightMm)
  if (quality === '1080px' || quality === '2048px') {
    const targetLong = quality === '2048px' ? 2048 : 1080
    if (ratio >= 1) {
      return { width: targetLong, height: Math.max(120, Math.round(targetLong / ratio)) }
    }
    return { width: Math.max(120, Math.round(targetLong * ratio)), height: targetLong }
  }
  let width = mmToPx(widthMm, 300)
  let height = mmToPx(heightMm, 300)
  const maxDim = 4200
  if (width > maxDim || height > maxDim) {
    const scale = maxDim / Math.max(width, height)
    width = Math.max(1, Math.round(width * scale))
    height = Math.max(1, Math.round(height * scale))
  }
  return { width, height }
}

export function getLogicalCanvasSize(config) {
  const { widthMm, heightMm } = getPhysicalSizeMm(config)
  const ratio = widthMm / Math.max(1, heightMm)
  if (config.mode === 'spine') {
    const logicalH = 1200
    const logicalW = Math.max(150, Math.round(logicalH * ratio))
    return { width: logicalW, height: logicalH }
  }
  const logicalW = 1200
  const logicalH = Math.max(360, Math.round(logicalW / ratio))
  return { width: logicalW, height: logicalH }
}

export function analyzeSpinePdfFit(widthMm, heightMm, paperId = 'a4') {
  const paper = PAPER_SIZES[paperId] || PAPER_SIZES.a4
  const printableWidthMm = Number((paper.widthMm - PRINT_MARGIN_MM * 2).toFixed(1))
  const printableHeightMm = Number((paper.heightMm - PRINT_MARGIN_MM * 2).toFixed(1))
  const exceedsWidth = widthMm > printableWidthMm + 0.1
  const exceedsHeight = heightMm > printableHeightMm + 0.1
  const recommendedFitHeightMm = Math.min(270, Math.floor(printableHeightMm))
  const splitPartHeightMm = Number((heightMm / 2).toFixed(1))
  return {
    paper,
    printableWidthMm,
    printableHeightMm,
    exceedsWidth,
    exceedsHeight,
    needsOverflowHandling: exceedsWidth || exceedsHeight,
    recommendedFitHeightMm,
    splitPartHeightMm,
  }
}

/**
 * Plan multi-column tiling of queued spine strips across one or more PDF pages.
 * Each item is `{ id, label, widthMm, heightMm }`.
 */
export function planBatchSpineLayout(items, { paperId = 'a4', overflowMode = 'fit', gapMm = 6 } = {}) {
  const paper = PAPER_SIZES[paperId] || PAPER_SIZES.a4
  const printableW = paper.widthMm - PRINT_MARGIN_MM * 2
  const printableH = paper.heightMm - PRINT_MARGIN_MM * 2 - 12 // Reserve bottom note strip
  const fitMaxH = Math.min(270, Math.floor(printableH))

  const strips = []
  for (const item of items || []) {
    const rawW = clamp(item.widthMm, 15, 120, 38)
    const rawH = clamp(item.heightMm, 80, 360, 290)
    if (rawH > printableH + 0.1 && overflowMode === 'split') {
      const halfH = Number((rawH / 2).toFixed(1))
      strips.push({
        ...item,
        renderWidthMm: Math.min(rawW, printableW),
        renderHeightMm: halfH,
        part: 'top',
        partLabel: 'Part 1/2 (Top)',
      })
      strips.push({
        ...item,
        renderWidthMm: Math.min(rawW, printableW),
        renderHeightMm: halfH,
        part: 'bottom',
        partLabel: 'Part 2/2 (Bottom)',
      })
    } else if (rawH > printableH + 0.1 && overflowMode === 'fit') {
      strips.push({
        ...item,
        renderWidthMm: Math.min(rawW, printableW),
        renderHeightMm: fitMaxH,
        part: 'full',
        partLabel: `Fit ${fitMaxH} mm`,
      })
    } else {
      strips.push({
        ...item,
        renderWidthMm: Math.min(rawW, printableW),
        renderHeightMm: Math.min(rawH, paper.heightMm - 8),
        part: 'full',
        partLabel: null,
      })
    }
  }

  const pages = []
  let currentPage = []
  let cursorX = PRINT_MARGIN_MM
  let cursorY = PRINT_MARGIN_MM
  let rowMaxH = 0

  for (const strip of strips) {
    if (cursorX + strip.renderWidthMm > paper.widthMm - PRINT_MARGIN_MM + 0.1) {
      cursorX = PRINT_MARGIN_MM
      cursorY += rowMaxH + gapMm + 6
      rowMaxH = 0
    }
    if (cursorY + strip.renderHeightMm > paper.heightMm - PRINT_MARGIN_MM - 10 + 0.1 && currentPage.length > 0) {
      pages.push(currentPage)
      currentPage = []
      cursorX = PRINT_MARGIN_MM
      cursorY = PRINT_MARGIN_MM
      rowMaxH = 0
    }
    currentPage.push({
      ...strip,
      xMm: Number(cursorX.toFixed(2)),
      yMm: Number(cursorY.toFixed(2)),
    })
    cursorX += strip.renderWidthMm + gapMm
    rowMaxH = Math.max(rowMaxH, strip.renderHeightMm)
  }
  if (currentPage.length > 0) pages.push(currentPage)

  return { paper, pages, totalStrips: strips.length }
}

// ---------------------------------------------------------------------------
// Font loading (offline bundled CSS + browser-only local FontFace upload)
// ---------------------------------------------------------------------------

let fontsInjectPromise = null

export function ensureLogoFontsLoaded() {
  if (typeof document === 'undefined') return Promise.resolve()
  if (fontsInjectPromise) return fontsInjectPromise

  fontsInjectPromise = (async () => {
    const alreadyInlined = [...document.styleSheets].some(sheet => {
      try {
        return [...(sheet.cssRules || [])].some(
          rule => rule.cssText?.includes('Luckiest Guy') || rule.cssText?.includes('Bangers'),
        )
      } catch {
        return false
      }
    })

    const isFileProtocol = typeof window !== 'undefined' && window.location?.protocol === 'file:'
    if (!alreadyInlined && !isFileProtocol && !document.querySelector('link[data-pokevault-logo-fonts]')) {
      await new Promise(resolve => {
        const link = document.createElement('link')
        link.rel = 'stylesheet'
        link.href = '/fonts/logo-fonts.css'
        link.dataset.pokevaultLogoFonts = '1'
        link.onload = () => resolve()
        link.onerror = () => resolve()
        document.head.appendChild(link)
      })
    }

    if (document.fonts?.load) {
      await Promise.allSettled(
        CURATED_LOGO_FONTS.map(f => document.fonts.load(`${f.weight} 48px "${f.id}"`)),
      )
      await document.fonts.ready.catch(() => {})
    }
  })()

  return fontsInjectPromise
}

export async function loadCustomFontFile(file) {
  if (!file) throw new Error('No font file selected.')
  const ext = String(file.name || '').split('.').pop()?.toLowerCase()
  if (!['ttf', 'otf', 'woff2', 'woff'].includes(ext)) {
    throw new Error('Unsupported font format. Please choose a .ttf, .otf, .woff, or .woff2 file.')
  }
  if (typeof FontFace === 'undefined' || typeof document === 'undefined' || !document.fonts) {
    throw new Error('This browser does not support loading custom local fonts.')
  }
  const cleanName = String(file.name || 'Custom Font')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9 _-]/g, ' ')
    .trim()
    .slice(0, 42) || 'Custom Font'
  const buffer = await file.arrayBuffer()
  const face = new FontFace(cleanName, buffer)
  await face.load()
  document.fonts.add(face)
  return {
    id: cleanName,
    label: `${cleanName} (Local)`,
    css: `"${cleanName}", sans-serif`,
    weight: 400,
    vibe: 'Loaded locally in browser memory',
    isCustom: true,
  }
}

export function resolveFontCss(fontFamily) {
  const curated = CURATED_LOGO_FONTS.find(f => f.id === fontFamily)
  if (curated) return curated.css
  const safe = String(fontFamily || 'Inter').replace(/["\\]/g, '')
  return `"${safe}", Impact, sans-serif`
}

// ---------------------------------------------------------------------------
// Canvas 2D Helpers (color, gradients, emblems, curved text)
// ---------------------------------------------------------------------------

function hexToRgba(hex, alpha = 1) {
  const clean = cleanHex(hex, '#000000').slice(1)
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1, 1)})`
}

function makeLinearGradient(ctx, x, y, w, h, angleDeg, color1, color2, color3, useThreeStops) {
  const rad = ((Number(angleDeg) - 90) * Math.PI) / 180
  const cx = x + w / 2
  const cy = y + h / 2
  const halfDiag = Math.sqrt(w * w + h * h) / 2
  const dx = Math.cos(rad) * halfDiag
  const dy = Math.sin(rad) * halfDiag
  const grad = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy)
  grad.addColorStop(0, color1)
  if (useThreeStops && color3) {
    grad.addColorStop(0.5, color2)
    grad.addColorStop(1, color3)
  } else {
    grad.addColorStop(1, color2)
  }
  return grad
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function drawFrameBackground(ctx, cfg, width, height) {
  if (cfg.frameStyle === 'transparent') return
  const pad = cfg.frameStyle === 'solid' ? 0 : Math.min(18, width * 0.04, height * 0.04)
  const x = pad
  const y = pad
  const w = width - pad * 2
  const h = height - pad * 2
  const radius = cfg.frameStyle === 'solid' ? 0 : cfg.bgRadius

  ctx.save()
  drawRoundedRectPath(ctx, x, y, w, h, radius)
  ctx.fillStyle = cfg.bgFillType === 'gradient'
    ? makeLinearGradient(ctx, x, y, w, h, 145, cfg.bgColor1, cfg.bgColor2, null, false)
    : cfg.bgColor1
  ctx.fill()

  if (cfg.frameStyle === 'diagonal_stripe') {
    ctx.save()
    ctx.clip()
    ctx.strokeStyle = 'rgba(255,255,255,0.06)'
    ctx.lineWidth = Math.max(8, Math.min(w, h) * 0.035)
    const step = ctx.lineWidth * 2.6
    for (let offset = -h; offset < w + h; offset += step) {
      ctx.beginPath()
      ctx.moveTo(x + offset, y)
      ctx.lineTo(x + offset - h * 0.6, y + h)
      ctx.stroke()
    }
    ctx.restore()
  }

  if (cfg.bgBorderWidth > 0 && cfg.frameStyle !== 'solid') {
    drawRoundedRectPath(ctx, x + cfg.bgBorderWidth / 2, y + cfg.bgBorderWidth / 2, w - cfg.bgBorderWidth, h - cfg.bgBorderWidth, Math.max(0, radius - cfg.bgBorderWidth / 2))
    ctx.strokeStyle = cfg.bgBorderColor
    ctx.lineWidth = cfg.bgBorderWidth
    ctx.stroke()

    if (cfg.frameStyle === 'double_card') {
      const inset = cfg.bgBorderWidth + 8
      drawRoundedRectPath(ctx, x + inset, y + inset, w - inset * 2, h - inset * 2, Math.max(0, radius - inset))
      ctx.strokeStyle = hexToRgba(cfg.bgBorderColor, 0.55)
      ctx.lineWidth = Math.max(2, cfg.bgBorderWidth * 0.45)
      ctx.stroke()
    }
  }
  ctx.restore()
}

function drawVectorEmblem(ctx, emblemId, cx, cy, size, color, setSymbolImg = null, { maxWidth = null, maxHeight = null } = {}) {
  if (!emblemId || emblemId === 'none') return
  const r = size / 2
  ctx.save()
  ctx.translate(cx, cy)

  if (emblemId === 'set_symbol' && setSymbolImg && setSymbolImg.naturalWidth > 0) {
    const boxW = maxWidth || size
    const boxH = maxHeight || size
    const scale = Math.min(boxW / setSymbolImg.naturalWidth, boxH / setSymbolImg.naturalHeight)
    const dw = setSymbolImg.naturalWidth * scale
    const dh = setSymbolImg.naturalHeight * scale
    ctx.shadowColor = 'rgba(0,0,0,0.45)'
    ctx.shadowBlur = 8
    ctx.drawImage(setSymbolImg, -dw / 2, -dh / 2, dw, dh)
    ctx.restore()
    return
  }

  const resolvedId = emblemId === 'set_symbol' ? 'pokeball' : emblemId
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  if (resolvedId === 'pokeball') {
    // Top half
    ctx.beginPath()
    ctx.arc(0, 0, r * 0.92, Math.PI, 0, false)
    ctx.closePath()
    ctx.fillStyle = color
    ctx.fill()
    // Bottom half
    ctx.beginPath()
    ctx.arc(0, 0, r * 0.92, 0, Math.PI, false)
    ctx.closePath()
    ctx.fillStyle = '#f8fafc'
    ctx.fill()
    // Outer ring & belt
    ctx.strokeStyle = '#0f172a'
    ctx.lineWidth = Math.max(3, r * 0.16)
    ctx.beginPath()
    ctx.arc(0, 0, r * 0.92, 0, Math.PI * 2)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(-r * 0.92, 0)
    ctx.lineTo(r * 0.92, 0)
    ctx.stroke()
    // Center button
    ctx.beginPath()
    ctx.arc(0, 0, r * 0.3, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(0, 0, r * 0.13, 0, Math.PI * 2)
    ctx.fillStyle = '#e2e8f0'
    ctx.fill()
  } else if (resolvedId === 'star') {
    ctx.beginPath()
    for (let i = 0; i < 10; i++) {
      const angle = -Math.PI / 2 + (i * Math.PI) / 5
      const rad = i % 2 === 0 ? r * 0.95 : r * 0.42
      const px = Math.cos(angle) * rad
      const py = Math.sin(angle) * rad
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.closePath()
    ctx.fillStyle = color
    ctx.fill()
    ctx.strokeStyle = '#0f172a'
    ctx.lineWidth = Math.max(2.5, r * 0.13)
    ctx.stroke()
  } else if (resolvedId === 'crown') {
    ctx.beginPath()
    ctx.moveTo(-r * 0.88, r * 0.55)
    ctx.lineTo(-r * 0.96, -r * 0.35)
    ctx.lineTo(-r * 0.4, r * 0.05)
    ctx.lineTo(0, -r * 0.72)
    ctx.lineTo(r * 0.4, r * 0.05)
    ctx.lineTo(r * 0.96, -r * 0.35)
    ctx.lineTo(r * 0.88, r * 0.55)
    ctx.closePath()
    ctx.fillStyle = color
    ctx.fill()
    ctx.strokeStyle = '#0f172a'
    ctx.lineWidth = Math.max(2.5, r * 0.13)
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(-r * 0.72, r * 0.62, r * 1.44, r * 0.18)
  } else if (resolvedId === 'sparkles') {
    const drawFourPoint = (ox, oy, sr) => {
      ctx.beginPath()
      ctx.moveTo(ox, oy - sr)
      ctx.quadraticCurveTo(ox + sr * 0.18, oy - sr * 0.18, ox + sr, oy)
      ctx.quadraticCurveTo(ox + sr * 0.18, oy + sr * 0.18, ox, oy + sr)
      ctx.quadraticCurveTo(ox - sr * 0.18, oy + sr * 0.18, ox - sr, oy)
      ctx.quadraticCurveTo(ox - sr * 0.18, oy - sr * 0.18, ox, oy - sr)
      ctx.closePath()
      ctx.fillStyle = color
      ctx.fill()
      ctx.strokeStyle = '#0f172a'
      ctx.lineWidth = Math.max(2, sr * 0.1)
      ctx.stroke()
    }
    drawFourPoint(-r * 0.15, 0, r * 0.82)
    drawFourPoint(r * 0.58, -r * 0.45, r * 0.36)
    drawFourPoint(r * 0.52, r * 0.5, r * 0.26)
  } else {
    // Energy Type badge (colored energy disc + clean geometric symbol)
    const energyMeta = {
      fire: { bg: '#ea580c', accent: '#fef08a' },
      water: { bg: '#0284c7', accent: '#e0f2fe' },
      grass: { bg: '#16a34a', accent: '#dcfce7' },
      electric: { bg: '#eab308', accent: '#1e293b' },
      psychic: { bg: '#9333ea', accent: '#f5d0fe' },
      dragon: { bg: '#b45309', accent: '#fef3c7' },
      dark: { bg: '#1e293b', accent: '#e2e8f0' },
      fairy: { bg: '#db2777', accent: '#fce7f3' },
    }[resolvedId] || { bg: color, accent: '#ffffff' }

    ctx.beginPath()
    ctx.arc(0, 0, r * 0.92, 0, Math.PI * 2)
    ctx.fillStyle = energyMeta.bg
    ctx.fill()
    ctx.strokeStyle = '#0f172a'
    ctx.lineWidth = Math.max(2.5, r * 0.14)
    ctx.stroke()

    ctx.fillStyle = energyMeta.accent
    if (resolvedId === 'fire') {
      ctx.beginPath()
      ctx.moveTo(0, -r * 0.62)
      ctx.bezierCurveTo(r * 0.55, -r * 0.1, r * 0.52, r * 0.55, 0, r * 0.62)
      ctx.bezierCurveTo(-r * 0.52, r * 0.55, -r * 0.55, -r * 0.1, 0, -r * 0.62)
      ctx.fill()
    } else if (resolvedId === 'water') {
      ctx.beginPath()
      ctx.moveTo(0, -r * 0.62)
      ctx.quadraticCurveTo(r * 0.58, r * 0.15, 0, r * 0.62)
      ctx.quadraticCurveTo(-r * 0.58, r * 0.15, 0, -r * 0.62)
      ctx.fill()
    } else if (resolvedId === 'electric') {
      ctx.beginPath()
      ctx.moveTo(r * 0.18, -r * 0.64)
      ctx.lineTo(-r * 0.34, r * 0.04)
      ctx.lineTo(r * 0.04, r * 0.04)
      ctx.lineTo(-r * 0.2, r * 0.64)
      ctx.lineTo(r * 0.36, -r * 0.08)
      ctx.lineTo(-r * 0.02, -r * 0.08)
      ctx.closePath()
      ctx.fill()
    } else if (resolvedId === 'grass') {
      ctx.beginPath()
      ctx.moveTo(r * 0.5, -r * 0.5)
      ctx.quadraticCurveTo(-r * 0.45, -r * 0.4, -r * 0.45, r * 0.48)
      ctx.quadraticCurveTo(r * 0.45, r * 0.45, r * 0.5, -r * 0.5)
      ctx.fill()
    } else if (resolvedId === 'psychic') {
      ctx.beginPath()
      ctx.ellipse(0, 0, r * 0.56, r * 0.34, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.beginPath()
      ctx.arc(0, 0, r * 0.19, 0, Math.PI * 2)
      ctx.fillStyle = energyMeta.bg
      ctx.fill()
    } else if (resolvedId === 'dark') {
      ctx.beginPath()
      ctx.arc(0, 0, r * 0.48, 0.35 * Math.PI, 1.65 * Math.PI, false)
      ctx.arc(r * 0.2, 0, r * 0.38, 1.45 * Math.PI, 0.55 * Math.PI, true)
      ctx.closePath()
      ctx.fill()
    } else if (resolvedId === 'dragon') {
      ctx.beginPath()
      ctx.moveTo(0, -r * 0.62)
      ctx.lineTo(r * 0.48, 0)
      ctx.lineTo(0, r * 0.62)
      ctx.lineTo(-r * 0.48, 0)
      ctx.closePath()
      ctx.fill()
    } else {
      // Fairy diamond/sparkle
      ctx.beginPath()
      ctx.moveTo(0, -r * 0.6)
      ctx.quadraticCurveTo(r * 0.15, -r * 0.15, r * 0.6, 0)
      ctx.quadraticCurveTo(r * 0.15, r * 0.15, 0, r * 0.6)
      ctx.quadraticCurveTo(-r * 0.15, r * 0.15, -r * 0.6, 0)
      ctx.quadraticCurveTo(-r * 0.15, -r * 0.15, 0, -r * 0.6)
      ctx.fill()
    }
  }
  ctx.restore()
}

/**
 * Measure a text run's advance width AND exact visual ink bounding box so
 * slanted, pixel, and asymmetric-bearing display fonts (Bangers, Luckiest Guy,
 * Press Start 2P, custom .ttf fonts, etc.) center optically in both X and Y.
 */
export function measureTrackedTextMetrics(ctx, text, letterSpacing = 0) {
  const str = String(text || '')
  const chars = [...str]
  if (chars.length === 0) {
    return {
      advanceWidth: 0,
      minX: 0,
      maxX: 0,
      inkWidth: 0,
      inkCenterX: 0,
      maxAscent: 0,
      maxDescent: 0,
      opticalOffsetY: 0,
      glyphs: [],
      useWholeString: false,
    }
  }

  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'

  let cursor = 0
  let minX = Infinity
  let maxX = -Infinity
  let maxAscent = 0
  let maxDescent = 0
  let hasInkX = false
  let hasInkY = false
  const glyphs = []

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    const m = ctx.measureText(ch)
    const advance = Number.isFinite(m.width) ? m.width : 0
    const isVisible = ch.trim().length > 0
    const hasBoxX = isVisible && Number.isFinite(m.actualBoundingBoxLeft) && Number.isFinite(m.actualBoundingBoxRight)
    const hasBoxY = isVisible && Number.isFinite(m.actualBoundingBoxAscent) && Number.isFinite(m.actualBoundingBoxDescent)

    if (hasBoxX && (m.actualBoundingBoxLeft !== 0 || m.actualBoundingBoxRight !== 0)) {
      minX = Math.min(minX, cursor - m.actualBoundingBoxLeft)
      maxX = Math.max(maxX, cursor + m.actualBoundingBoxRight)
      hasInkX = true
    } else if (isVisible) {
      minX = Math.min(minX, cursor)
      maxX = Math.max(maxX, cursor + advance)
      hasInkX = true
    }

    if (hasBoxY && (m.actualBoundingBoxAscent !== 0 || m.actualBoundingBoxDescent !== 0)) {
      maxAscent = Math.max(maxAscent, m.actualBoundingBoxAscent)
      maxDescent = Math.max(maxDescent, m.actualBoundingBoxDescent)
      hasInkY = true
    }

    glyphs.push({ ch, x: cursor, advance })
    cursor += advance
    if (i < chars.length - 1) cursor += letterSpacing
  }

  const useWholeString = Math.abs(letterSpacing) < 0.01
  if (useWholeString) {
    const full = ctx.measureText(str)
    const fullAdvance = Number.isFinite(full.width) ? full.width : cursor
    const hasFullX = Number.isFinite(full.actualBoundingBoxLeft) && Number.isFinite(full.actualBoundingBoxRight)
      && (full.actualBoundingBoxLeft !== 0 || full.actualBoundingBoxRight !== 0)
    const hasFullY = Number.isFinite(full.actualBoundingBoxAscent) && Number.isFinite(full.actualBoundingBoxDescent)
      && (full.actualBoundingBoxAscent !== 0 || full.actualBoundingBoxDescent !== 0)
    const fMinX = hasFullX ? -full.actualBoundingBoxLeft : (hasInkX ? minX : 0)
    const fMaxX = hasFullX ? full.actualBoundingBoxRight : (hasInkX ? maxX : fullAdvance)
    const fAsc = hasFullY ? full.actualBoundingBoxAscent : maxAscent
    const fDesc = hasFullY ? full.actualBoundingBoxDescent : maxDescent
    return {
      advanceWidth: fullAdvance,
      minX: fMinX,
      maxX: fMaxX,
      inkWidth: Math.max(0, fMaxX - fMinX),
      inkCenterX: (fMinX + fMaxX) / 2,
      maxAscent: fAsc,
      maxDescent: fDesc,
      opticalOffsetY: (hasFullY || hasInkY) ? (fAsc - fDesc) / 2 : 0,
      glyphs,
      useWholeString: true,
    }
  }

  const advanceWidth = cursor
  const resolvedMinX = hasInkX ? minX : 0
  const resolvedMaxX = hasInkX ? maxX : advanceWidth
  const inkWidth = Math.max(0, resolvedMaxX - resolvedMinX)
  const inkCenterX = (resolvedMinX + resolvedMaxX) / 2
  const opticalOffsetY = hasInkY ? (maxAscent - maxDescent) / 2 : 0

  return {
    advanceWidth,
    minX: resolvedMinX,
    maxX: resolvedMaxX,
    inkWidth,
    inkCenterX,
    maxAscent,
    maxDescent,
    opticalOffsetY,
    glyphs,
    useWholeString: false,
  }
}

function measureTrackedTextWidth(ctx, text, letterSpacing) {
  const metrics = measureTrackedTextMetrics(ctx, text, letterSpacing)
  return Math.max(metrics.advanceWidth, metrics.inkWidth)
}

function paintTextGlyphs(ctx, text, cx, cy, { letterSpacing = 0, arcCurve = 0, mode = 'fill', metrics: precomputedMetrics = null, opticalOffsetYOverride = null }) {
  const metrics = precomputedMetrics || measureTrackedTextMetrics(ctx, text, letterSpacing)
  const { glyphs, inkWidth, advanceWidth, inkCenterX, useWholeString } = metrics
  if (!glyphs.length) return

  const drawOffsetY = opticalOffsetYOverride !== null ? opticalOffsetYOverride : metrics.opticalOffsetY

  if (Math.abs(arcCurve) < 1 || glyphs.length <= 1) {
    const startX = cx - inkCenterX
    const drawY = cy + drawOffsetY
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    if (useWholeString) {
      if (mode === 'stroke') ctx.strokeText(text, startX, drawY)
      else ctx.fillText(text, startX, drawY)
      return
    }
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i]
      if (mode === 'stroke') ctx.strokeText(g.ch, startX + g.x, drawY)
      else ctx.fillText(g.ch, startX + g.x, drawY)
    }
    return
  }

  // Circular arc text placement centered optically around inkCenterX:
  // positive arcCurve arches upward (rainbow), negative arches downward.
  const arcSpanWidth = Math.max(inkWidth, advanceWidth, 1)
  const sign = arcCurve > 0 ? 1 : -1
  const strength = Math.abs(arcCurve) / 40 // 0..1
  const totalAngle = Math.max(0.15, Math.min(Math.PI * 0.85, strength * 1.35))
  const radius = Math.max(arcSpanWidth * 0.65, arcSpanWidth / totalAngle)
  const arcCenterY = cy + sign * radius
  const apexAngle = -sign * (Math.PI / 2)

  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i]
    const charPivotX = g.x + g.advance / 2
    const theta = apexAngle + (sign * (charPivotX - inkCenterX)) / radius
    const px = cx + Math.cos(theta) * radius
    const py = arcCenterY + Math.sin(theta) * radius
    const rot = theta + sign * (Math.PI / 2)
    ctx.save()
    ctx.translate(px, py)
    ctx.rotate(rot)
    if (mode === 'stroke') ctx.strokeText(g.ch, -g.advance / 2, drawOffsetY)
    else ctx.fillText(g.ch, -g.advance / 2, drawOffsetY)
    ctx.restore()
  }
}

function drawLayeredTitleLine(ctx, line, cx, cy, fontSize, cfg, boxWidth, { opticalOffsetYOverride = null } = {}) {
  if (!line) return
  const fontCss = resolveFontCss(cfg.fontFamily)
  ctx.font = `${cfg.fontWeight} ${fontSize}px ${fontCss}`
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.miterLimit = 2

  const scaleFactor = fontSize / 108
  const innerW = cfg.innerBorderEnabled ? cfg.innerBorderWidth * scaleFactor : 0
  const outerW = cfg.outerBorderEnabled ? cfg.outerBorderWidth * scaleFactor : 0
  const totalOuterStroke = outerW > 0 ? (innerW * 2 + outerW * 2) : 0
  const totalInnerStroke = innerW > 0 ? innerW * 2 : 0
  const letterSpacing = cfg.letterSpacing * scaleFactor
  const metrics = measureTrackedTextMetrics(ctx, line, letterSpacing)
  const opts = {
    letterSpacing,
    arcCurve: cfg.mode === 'cover' ? cfg.arcCurve : 0,
    metrics,
    opticalOffsetYOverride,
  }

  ctx.save()
  if (cfg.slantDeg !== 0) {
    ctx.translate(cx, cy)
    ctx.transform(1, 0, Math.tan((-cfg.slantDeg * Math.PI) / 180), 1, 0, 0)
    ctx.translate(-cx, -cy)
  }

  // 1. Optional 3D Extrusion
  if (cfg.depthMode === 'extrusion' && cfg.extrusionDepth > 0) {
    const steps = Math.max(1, Math.round(cfg.extrusionDepth * scaleFactor))
    ctx.save()
    ctx.fillStyle = cfg.extrusionColor
    ctx.strokeStyle = cfg.extrusionColor
    const extrudeStroke = totalOuterStroke || totalInnerStroke || 0
    for (let s = steps; s >= 1; s--) {
      if (extrudeStroke > 0) {
        ctx.lineWidth = extrudeStroke
        paintTextGlyphs(ctx, line, cx + s * 0.75, cy + s * 1.05, { ...opts, mode: 'stroke' })
      }
      paintTextGlyphs(ctx, line, cx + s * 0.75, cy + s * 1.05, { ...opts, mode: 'fill' })
    }
    ctx.restore()
  }

  // 2. Outer Border (Stroke 2) + Optional Drop Shadow
  if (totalOuterStroke > 0) {
    ctx.save()
    if (cfg.depthMode === 'shadow') {
      ctx.shadowColor = hexToRgba(cfg.shadowColor, cfg.shadowOpacity)
      ctx.shadowOffsetX = cfg.shadowOffsetX * scaleFactor
      ctx.shadowOffsetY = cfg.shadowOffsetY * scaleFactor
      ctx.shadowBlur = cfg.shadowBlur * scaleFactor
    }
    ctx.strokeStyle = cfg.outerBorderColor
    ctx.lineWidth = totalOuterStroke
    paintTextGlyphs(ctx, line, cx, cy, { ...opts, mode: 'stroke' })
    ctx.restore()
  }

  // 3. Inner Border (Stroke 1)
  if (totalInnerStroke > 0) {
    ctx.save()
    if (totalOuterStroke === 0 && cfg.depthMode === 'shadow') {
      ctx.shadowColor = hexToRgba(cfg.shadowColor, cfg.shadowOpacity)
      ctx.shadowOffsetX = cfg.shadowOffsetX * scaleFactor
      ctx.shadowOffsetY = cfg.shadowOffsetY * scaleFactor
      ctx.shadowBlur = cfg.shadowBlur * scaleFactor
    }
    ctx.strokeStyle = cfg.innerBorderColor
    ctx.lineWidth = totalInnerStroke
    paintTextGlyphs(ctx, line, cx, cy, { ...opts, mode: 'stroke' })
    ctx.restore()
  }

  // 4. Primary Fill (solid or gradient)
  ctx.save()
  if (totalOuterStroke === 0 && totalInnerStroke === 0 && cfg.depthMode === 'shadow') {
    ctx.shadowColor = hexToRgba(cfg.shadowColor, cfg.shadowOpacity)
    ctx.shadowOffsetX = cfg.shadowOffsetX * scaleFactor
    ctx.shadowOffsetY = cfg.shadowOffsetY * scaleFactor
    ctx.shadowBlur = cfg.shadowBlur * scaleFactor
  }
  const gradW = Math.max(120, boxWidth)
  const gradH = fontSize * 1.2
  ctx.fillStyle = cfg.fillType === 'gradient'
    ? makeLinearGradient(ctx, cx - gradW / 2, cy - gradH / 2, gradW, gradH, cfg.gradientAngle, cfg.fillColor1, cfg.fillColor2, cfg.fillColor3, cfg.useThreeStops)
    : cfg.fillColor1
  paintTextGlyphs(ctx, line, cx, cy, { ...opts, mode: 'fill' })
  ctx.restore()

  ctx.restore()
}

function drawPillText(ctx, text, cx, cy, fontSize, { bg = 'rgba(15,23,42,0.85)', border = '#facc15', color = '#ffffff', maxWidth = 900 } = {}) {
  if (!text) return
  ctx.save()
  ctx.font = `700 ${fontSize}px "Inter", system-ui, sans-serif`
  let fittedSize = fontSize
  let tw = ctx.measureText(text).width
  const maxTextW = Math.max(40, maxWidth - fontSize * 1.6)
  if (tw > maxTextW) {
    fittedSize = Math.max(11, Math.floor(fontSize * (maxTextW / tw)))
    ctx.font = `700 ${fittedSize}px "Inter", system-ui, sans-serif`
    tw = ctx.measureText(text).width
  }
  const padX = fittedSize * 0.72
  const padY = fittedSize * 0.36
  const pillW = tw + padX * 2
  const pillH = fittedSize + padY * 2
  drawRoundedRectPath(ctx, cx - pillW / 2, cy - pillH / 2, pillW, pillH, pillH / 2)
  ctx.fillStyle = bg
  ctx.fill()
  if (border) {
    ctx.strokeStyle = border
    ctx.lineWidth = Math.max(1.5, fittedSize * 0.08)
    ctx.stroke()
  }
  ctx.fillStyle = color
  const pillMetrics = measureTrackedTextMetrics(ctx, text, 0)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, cx - pillMetrics.inkCenterX, cy + pillMetrics.opticalOffsetY)
  ctx.restore()
}

function loadImageQuiet(src) {
  if (!src || typeof Image === 'undefined') return Promise.resolve(null)
  return new Promise(resolve => {
    const img = new Image()
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous'
    }
    const timer = setTimeout(() => resolve(null), 2500)
    img.onload = () => { clearTimeout(timer); resolve(img) }
    img.onerror = () => { clearTimeout(timer); resolve(null) }
    img.src = src
  })
}

/**
 * Deterministic Canvas 2D renderer used identically by live preview,
 * PNG downloads, Binder Planner cover handoff, and jsPDF print sheets.
 */
export async function renderBinderLogoToCanvas(canvas, rawConfig, options = {}) {
  const cfg = normalizeLogoConfig(rawConfig)
  const { width: logicalW, height: logicalH } = getLogicalCanvasSize(cfg)
  const targetW = options.width || logicalW
  const targetH = options.height || logicalH
  canvas.width = targetW
  canvas.height = targetH

  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  ctx.clearRect(0, 0, targetW, targetH)

  let setSymbolImg = options.setSymbolImage || null
  if (!setSymbolImg && cfg.emblem === 'set_symbol') {
    const preferredUrl = cfg.selectedSetLogoUrl || (cfg.selectedSetId ? `/api/images/set/${encodeURIComponent(cfg.selectedSetId)}/logo` : null)
    if (preferredUrl) {
      setSymbolImg = await loadImageQuiet(preferredUrl)
    }
    if (!setSymbolImg && cfg.selectedSetSymbolUrl) {
      setSymbolImg = await loadImageQuiet(cfg.selectedSetSymbolUrl)
    }
  }

  ctx.save()
  ctx.scale(targetW / logicalW, targetH / logicalH)

  // Optional opaque backing when exporting non-transparent cover PNG or previewing surface
  if (options.backgroundFill) {
    ctx.fillStyle = options.backgroundFill
    ctx.fillRect(0, 0, logicalW, logicalH)
  }

  drawFrameBackground(ctx, cfg, logicalW, logicalH)

  const formatText = value => (cfg.uppercase ? String(value || '').toUpperCase() : String(value || ''))
  const eyebrow = formatText(cfg.eyebrow).trim()
  const subtitle = formatText(cfg.subtitle).trim()
  const rawLines = formatText(cfg.title)
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
  const lines = rawLines.length ? rawLines : ['POKEVAULT']

  if (cfg.mode === 'spine') {
    renderSpineLayout(ctx, cfg, logicalW, logicalH, { eyebrow, lines, subtitle, setSymbolImg })
  } else {
    renderCoverLayout(ctx, cfg, logicalW, logicalH, { eyebrow, lines, subtitle, setSymbolImg })
  }

  ctx.restore()
  return canvas
}

function renderCoverLayout(ctx, cfg, width, height, { eyebrow, lines, subtitle, setSymbolImg }) {
  const pad = cfg.padding
  const usableW = Math.max(120, width - pad * 2)
  const usableH = Math.max(100, height - pad * 2)
  const hasEmblem = cfg.emblem && cfg.emblem !== 'none'
  const emblemGap = hasEmblem ? 22 : 0
  const sideEmblem = hasEmblem && (cfg.emblemPosition === 'left' || cfg.emblemPosition === 'right')
  const topEmblem = hasEmblem && cfg.emblemPosition === 'top'

  const textAreaW = sideEmblem ? Math.max(120, usableW - cfg.emblemSize - emblemGap) : usableW

  // Auto-fit font size down smoothly so thick borders + long lines never clip off-canvas
  const fontCss = resolveFontCss(cfg.fontFamily)
  let fontSize = cfg.fontSize
  const strokePadding = ((cfg.innerBorderEnabled ? cfg.innerBorderWidth : 0) + (cfg.outerBorderEnabled ? cfg.outerBorderWidth : 0)) * 2.4
  const measureMaxLine = size => {
    ctx.font = `${cfg.fontWeight} ${size}px ${fontCss}`
    const ls = cfg.letterSpacing * (size / 108)
    return Math.max(...lines.map(line => measureTrackedTextWidth(ctx, line, ls))) + strokePadding * (size / 108)
  }
  const maxW = measureMaxLine(fontSize)
  if (maxW > textAreaW) {
    fontSize = Math.max(18, Math.floor(fontSize * (textAreaW / maxW)))
  }

  const eyebrowH = eyebrow ? Math.max(22, Math.round(fontSize * 0.24)) : 0
  const subtitleH = subtitle ? Math.max(28, Math.round(fontSize * 0.28)) : 0
  const topEmblemH = topEmblem ? cfg.emblemSize + 14 : 0
  const lineStep = fontSize * cfg.lineHeight
  const titleBlockH = lineStep * lines.length
  const totalBlockH = topEmblemH + (eyebrowH ? eyebrowH + 16 : 0) + titleBlockH + (subtitleH ? subtitleH + 22 : 0)

  if (totalBlockH > usableH) {
    const shrink = usableH / totalBlockH
    fontSize = Math.max(18, Math.floor(fontSize * shrink))
  }

  const finalLineStep = fontSize * cfg.lineHeight
  const finalTitleH = finalLineStep * lines.length
  const finalEyebrowH = eyebrow ? Math.max(18, Math.round(fontSize * 0.21)) : 0
  const eyebrowGap = 16 + (cfg.arcCurve > 0 ? Math.round(cfg.arcCurve * 1.1) : 0)
  const finalSubtitleH = subtitle ? Math.max(26, Math.round(fontSize * 0.25)) : 0
  const finalTopEmblemSize = topEmblem ? Math.min(cfg.emblemSize, Math.max(36, usableH * 0.22)) : cfg.emblemSize
  const finalTopEmblemH = topEmblem ? finalTopEmblemSize + 14 : 0
  const finalTotalH = finalTopEmblemH + (finalEyebrowH ? finalEyebrowH + eyebrowGap : 0) + finalTitleH + (finalSubtitleH ? finalSubtitleH + 22 : 0)

  // Pre-measure every title line at final fontSize for uniform multi-line vertical rhythm
  // and exact optical edge alignment for left / center / right textAlign.
  ctx.font = `${cfg.fontWeight} ${fontSize}px ${fontCss}`
  const finalLetterSpacing = cfg.letterSpacing * (fontSize / 108)
  const lineMetrics = lines.map(line => measureTrackedTextMetrics(ctx, line, finalLetterSpacing))
  const blockMaxAscent = Math.max(...lineMetrics.map(m => m.maxAscent))
  const blockMaxDescent = Math.max(...lineMetrics.map(m => m.maxDescent))
  const sharedOpticalOffsetY = (blockMaxAscent > 0 || blockMaxDescent > 0)
    ? (blockMaxAscent - blockMaxDescent) / 2
    : null
  const finalStrokeHalfPad = (strokePadding * (fontSize / 108)) / 2

  const leftEdge = pad + (cfg.emblemPosition === 'left' && sideEmblem ? finalTopEmblemSize + emblemGap : 0)
  const rightEdge = width - pad - (cfg.emblemPosition === 'right' && sideEmblem ? finalTopEmblemSize + emblemGap : 0)
  const maxInkWidth = Math.max(...lineMetrics.map(m => Math.max(m.inkWidth, m.advanceWidth)))

  let textCenterX = width / 2
  if (sideEmblem) {
    const shift = (finalTopEmblemSize + emblemGap) / 2
    textCenterX = cfg.emblemPosition === 'left' ? width / 2 + shift : width / 2 - shift
  }
  if (cfg.textAlign === 'left') {
    textCenterX = leftEdge + maxInkWidth / 2 + finalStrokeHalfPad
  } else if (cfg.textAlign === 'right') {
    textCenterX = rightEdge - maxInkWidth / 2 - finalStrokeHalfPad
  }

  let cursorY = (height - finalTotalH) / 2

  if (topEmblem) {
    const isCollectionLogo = cfg.emblem === 'set_symbol' && setSymbolImg && setSymbolImg.naturalWidth > 0
    const logoBoxW = isCollectionLogo ? Math.min(usableW * 0.88, finalTopEmblemSize * 3.1) : finalTopEmblemSize
    drawVectorEmblem(ctx, cfg.emblem, textCenterX, cursorY + finalTopEmblemSize / 2, finalTopEmblemSize, cfg.emblemColor, setSymbolImg, {
      maxWidth: logoBoxW,
      maxHeight: finalTopEmblemSize,
    })
    cursorY += finalTopEmblemH
  }

  if (sideEmblem) {
    const emblemX = cfg.emblemPosition === 'left'
      ? pad + finalTopEmblemSize / 2
      : width - pad - finalTopEmblemSize / 2
    drawVectorEmblem(ctx, cfg.emblem, emblemX, height / 2, finalTopEmblemSize, cfg.emblemColor, setSymbolImg, {
      maxWidth: finalTopEmblemSize * 1.4,
      maxHeight: finalTopEmblemSize,
    })
  }

  if (eyebrow) {
    ctx.save()
    ctx.font = `800 ${finalEyebrowH}px "Inter", system-ui, sans-serif`
    const eyebrowMetrics = measureTrackedTextMetrics(ctx, eyebrow, 0)
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = cfg.innerBorderEnabled ? cfg.innerBorderColor : '#e2e8f0'
    ctx.strokeStyle = cfg.outerBorderEnabled ? cfg.outerBorderColor : '#0f172a'
    ctx.lineWidth = Math.max(3, finalEyebrowH * 0.22)
    ctx.lineJoin = 'round'
    const ey = cursorY + finalEyebrowH / 2
    ctx.strokeText(eyebrow, textCenterX - eyebrowMetrics.inkCenterX, ey + eyebrowMetrics.opticalOffsetY)
    ctx.fillText(eyebrow, textCenterX - eyebrowMetrics.inkCenterX, ey + eyebrowMetrics.opticalOffsetY)
    ctx.restore()
    cursorY += finalEyebrowH + eyebrowGap
  }

  for (let i = 0; i < lines.length; i++) {
    const ly = cursorY + finalLineStep * i + finalLineStep / 2
    const lineSpan = lineMetrics[i].inkWidth > 0 ? lineMetrics[i].inkWidth : lineMetrics[i].advanceWidth
    let lineCx = textCenterX
    if (cfg.textAlign === 'left') {
      lineCx = leftEdge + lineSpan / 2 + finalStrokeHalfPad
    } else if (cfg.textAlign === 'right') {
      lineCx = rightEdge - lineSpan / 2 - finalStrokeHalfPad
    }
    drawLayeredTitleLine(ctx, lines[i], lineCx, ly, fontSize, cfg, textAreaW, {
      opticalOffsetYOverride: sharedOpticalOffsetY,
    })
  }
  cursorY += finalTitleH

  if (subtitle) {
    drawPillText(ctx, subtitle, textCenterX, cursorY + 12 + finalSubtitleH / 2, Math.max(13, Math.round(finalSubtitleH * 0.56)), {
      bg: hexToRgba(cfg.outerBorderEnabled ? cfg.outerBorderColor : cfg.bgColor1, 0.9),
      border: cfg.fillColor1,
      color: '#ffffff',
      maxWidth: textAreaW,
    })
  }
}

function renderSpineLayout(ctx, cfg, width, height, { eyebrow, lines, subtitle, setSymbolImg }) {
  const padX = Math.max(10, Math.min(28, width * 0.12))
  const padY = Math.max(24, Math.min(54, height * 0.04))
  const hasEmblem = cfg.emblem && cfg.emblem !== 'none'
  const isCollectionLogo = cfg.emblem === 'set_symbol' && setSymbolImg && setSymbolImg.naturalWidth > 0
  const maxSpineLogoW = Math.max(40, width - padX * 1.1)
  let emblemDrawW = 0
  let emblemDrawH = 0
  if (hasEmblem) {
    if (isCollectionLogo) {
      const targetW = Math.min(maxSpineLogoW, Math.max(36, (cfg.emblemSize / 100) * maxSpineLogoW))
      const aspect = setSymbolImg.naturalWidth / Math.max(1, setSymbolImg.naturalHeight)
      emblemDrawW = targetW
      emblemDrawH = Math.min(180, Math.max(24, targetW / aspect))
    } else {
      const sz = Math.min(cfg.emblemSize, width - padX * 1.4, 140)
      emblemDrawW = sz
      emblemDrawH = sz
    }
  }
  const emblemSize = emblemDrawH
  const topZoneEnd = padY + (hasEmblem ? emblemSize + 24 : 0) + (eyebrow ? 34 : 0)
  const bottomZoneH = subtitle ? 64 : 0
  const bottomZoneStart = height - padY - bottomZoneH
  const titleZoneH = Math.max(160, bottomZoneStart - topZoneEnd)
  const titleCenterY = topZoneEnd + titleZoneH / 2

  // Top emblem / official collection logo (always upright!)
  if (hasEmblem) {
    drawVectorEmblem(ctx, cfg.emblem, width / 2, padY + emblemSize / 2, Math.max(emblemDrawW, emblemDrawH), cfg.emblemColor, setSymbolImg, {
      maxWidth: emblemDrawW,
      maxHeight: emblemDrawH,
    })
  }

  // Optional eyebrow code directly under top emblem
  if (eyebrow) {
    const eyebrowY = padY + (hasEmblem ? emblemSize + 18 : 14)
    drawPillText(ctx, eyebrow, width / 2, eyebrowY, Math.max(11, Math.min(18, Math.round(width * 0.11))), {
      bg: 'rgba(15,23,42,0.75)',
      border: cfg.bgBorderColor || cfg.fillColor1,
      color: '#f8fafc',
      maxWidth: width - padX,
    })
  }

  // Main spine title
  const fontCss = resolveFontCss(cfg.fontFamily)
  const singleTitle = lines.join(' ')

  if (cfg.spineOrientation === 'stacked') {
    const chars = [...singleTitle.replace(/\s+/g, ' ').trim()]
    const usableW = Math.max(40, width - padX * 2)
    let size = Math.min(cfg.fontSize, usableW * 0.72, Math.floor(titleZoneH / Math.max(1, chars.length * 1.05)))
    size = Math.max(16, size)
    const step = size * 1.06
    const totalStackH = step * chars.length
    let startY = titleCenterY - totalStackH / 2 + step / 2
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]
      if (ch.trim()) {
        drawLayeredTitleLine(ctx, ch, width / 2, startY + i * step, size, cfg, usableW)
      }
    }
  } else {
    // 90° CW (top -> bottom) or 90° CCW (bottom -> top)
    const angle = cfg.spineOrientation === '90ccw' ? -Math.PI / 2 : Math.PI / 2
    const usableLength = Math.max(120, titleZoneH - 20)
    const usableThickness = Math.max(40, width - padX * 1.6)
    const strokePad = ((cfg.innerBorderEnabled ? cfg.innerBorderWidth : 0) + (cfg.outerBorderEnabled ? cfg.outerBorderWidth : 0)) * 2.4

    let size = Math.min(cfg.fontSize, Math.floor(usableThickness * 0.68))
    ctx.font = `${cfg.fontWeight} ${size}px ${fontCss}`
    const ls = cfg.letterSpacing * (size / 108)
    const measured = measureTrackedTextWidth(ctx, singleTitle, ls) + strokePad * (size / 108)
    if (measured > usableLength) {
      size = Math.max(16, Math.floor(size * (usableLength / measured)))
    }

    ctx.save()
    ctx.translate(width / 2, titleCenterY)
    ctx.rotate(angle)
    drawLayeredTitleLine(ctx, singleTitle, 0, 0, size, cfg, usableLength)
    ctx.restore()
  }

  // Bottom code pill (always upright!)
  if (subtitle) {
    drawPillText(ctx, subtitle, width / 2, height - padY - bottomZoneH / 2, Math.max(11, Math.min(20, Math.round(width * 0.12))), {
      bg: hexToRgba(cfg.outerBorderEnabled ? cfg.outerBorderColor : cfg.bgColor1, 0.92),
      border: cfg.fillColor1,
      color: '#ffffff',
      maxWidth: width - padX,
    })
  }
}

// ---------------------------------------------------------------------------
// Clean Standalone SVG Vector Export
// ---------------------------------------------------------------------------

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function buildSvgEmblemMarkup(emblemId, cx, cy, size, color) {
  if (!emblemId || emblemId === 'none' || emblemId === 'set_symbol') return ''
  const r = size / 2
  const sw = Math.max(2.5, r * 0.14).toFixed(1)
  if (emblemId === 'pokeball') {
    return `<g transform="translate(${cx},${cy})">
      <path d="M ${-r * 0.92} 0 A ${r * 0.92} ${r * 0.92} 0 0 1 ${r * 0.92} 0 Z" fill="${color}"/>
      <path d="M ${-r * 0.92} 0 A ${r * 0.92} ${r * 0.92} 0 0 0 ${r * 0.92} 0 Z" fill="#f8fafc"/>
      <circle cx="0" cy="0" r="${(r * 0.92).toFixed(1)}" fill="none" stroke="#0f172a" stroke-width="${sw}"/>
      <line x1="${(-r * 0.92).toFixed(1)}" y1="0" x2="${(r * 0.92).toFixed(1)}" y2="0" stroke="#0f172a" stroke-width="${sw}"/>
      <circle cx="0" cy="0" r="${(r * 0.3).toFixed(1)}" fill="#ffffff" stroke="#0f172a" stroke-width="${sw}"/>
    </g>`
  }
  if (emblemId === 'star') {
    const pts = []
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5
      const rad = i % 2 === 0 ? r * 0.95 : r * 0.42
      pts.push(`${(Math.cos(a) * rad).toFixed(1)},${(Math.sin(a) * rad).toFixed(1)}`)
    }
    return `<g transform="translate(${cx},${cy})"><polygon points="${pts.join(' ')}" fill="${color}" stroke="#0f172a" stroke-width="${sw}" stroke-linejoin="round"/></g>`
  }
  if (emblemId === 'crown') {
    return `<g transform="translate(${cx},${cy})"><polygon points="${(-r * 0.88).toFixed(1)},${(r * 0.55).toFixed(1)} ${(-r * 0.96).toFixed(1)},${(-r * 0.35).toFixed(1)} ${(-r * 0.4).toFixed(1)},${(r * 0.05).toFixed(1)} 0,${(-r * 0.72).toFixed(1)} ${(r * 0.4).toFixed(1)},${(r * 0.05).toFixed(1)} ${(r * 0.96).toFixed(1)},${(-r * 0.35).toFixed(1)} ${(r * 0.88).toFixed(1)},${(r * 0.55).toFixed(1)}" fill="${color}" stroke="#0f172a" stroke-width="${sw}" stroke-linejoin="round"/></g>`
  }
  return `<g transform="translate(${cx},${cy})"><circle cx="0" cy="0" r="${(r * 0.88).toFixed(1)}" fill="${color}" stroke="#0f172a" stroke-width="${sw}"/></g>`
}

export function renderBinderLogoSvg(rawConfig) {
  const cfg = normalizeLogoConfig(rawConfig)
  const { width, height } = getLogicalCanvasSize(cfg)
  const { widthMm, heightMm } = getPhysicalSizeMm(cfg)
  const formatText = value => (cfg.uppercase ? String(value || '').toUpperCase() : String(value || ''))
  const eyebrow = formatText(cfg.eyebrow).trim()
  const subtitle = formatText(cfg.subtitle).trim()
  const lines = formatText(cfg.title).split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const safeLines = lines.length ? lines : ['POKEVAULT']
  const fontCss = escapeXml(resolveFontCss(cfg.fontFamily))

  const angleRad = ((cfg.gradientAngle - 90) * Math.PI) / 180
  const x1 = (50 - Math.cos(angleRad) * 50).toFixed(1)
  const y1 = (50 - Math.sin(angleRad) * 50).toFixed(1)
  const x2 = (50 + Math.cos(angleRad) * 50).toFixed(1)
  const y2 = (50 + Math.sin(angleRad) * 50).toFixed(1)

  const fillRef = cfg.fillType === 'gradient' ? 'url(#pvTitleGrad)' : cfg.fillColor1
  const stops = cfg.useThreeStops
    ? `<stop offset="0%" stop-color="${cfg.fillColor1}"/><stop offset="50%" stop-color="${cfg.fillColor2}"/><stop offset="100%" stop-color="${cfg.fillColor3}"/>`
    : `<stop offset="0%" stop-color="${cfg.fillColor1}"/><stop offset="100%" stop-color="${cfg.fillColor2}"/>`

  const defs = [
    `<linearGradient id="pvTitleGrad" x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%">${stops}</linearGradient>`,
    `<linearGradient id="pvBgGrad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${cfg.bgColor1}"/><stop offset="100%" stop-color="${cfg.bgColor2}"/></linearGradient>`,
    cfg.depthMode === 'shadow'
      ? `<filter id="pvShadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="${cfg.shadowOffsetX}" dy="${cfg.shadowOffsetY}" stdDeviation="${(cfg.shadowBlur / 2).toFixed(1)}" flood-color="${cfg.shadowColor}" flood-opacity="${cfg.shadowOpacity}"/></filter>`
      : '',
  ].filter(Boolean).join('')

  const parts = []
  if (cfg.frameStyle !== 'transparent') {
    const pad = cfg.frameStyle === 'solid' ? 0 : 14
    const rx = cfg.frameStyle === 'solid' ? 0 : cfg.bgRadius
    const bgFill = cfg.bgFillType === 'gradient' ? 'url(#pvBgGrad)' : cfg.bgColor1
    const strokeAttr = cfg.frameStyle !== 'solid' && cfg.bgBorderWidth > 0
      ? ` stroke="${cfg.bgBorderColor}" stroke-width="${cfg.bgBorderWidth}"`
      : ''
    parts.push(`<rect x="${pad}" y="${pad}" width="${width - pad * 2}" height="${height - pad * 2}" rx="${rx}" fill="${bgFill}"${strokeAttr}/>`)
  }

  const innerW = cfg.innerBorderEnabled ? cfg.innerBorderWidth * 2 : 0
  const outerW = cfg.outerBorderEnabled ? (innerW + cfg.outerBorderWidth * 2) : 0
  const shadowAttr = cfg.depthMode === 'shadow' ? ' filter="url(#pvShadow)"' : ''
  const skewAttr = cfg.slantDeg !== 0 ? ` skewX(${(-cfg.slantDeg).toFixed(1)})` : ''

  const buildLayeredTextSvg = (text, x, y, fontSize, rotateDeg = 0) => {
    const transform = rotateDeg || skewAttr
      ? ` transform="translate(${x.toFixed(1)},${y.toFixed(1)})${rotateDeg ? ` rotate(${rotateDeg})` : ''}${skewAttr}"`
      : ` transform="translate(${x.toFixed(1)},${y.toFixed(1)})"`
    // Compensate for trailing SVG letter-spacing after the last glyph so text-anchor="middle" stays centered.
    const letterSpacingComp = cfg.letterSpacing ? ` dx="${(cfg.letterSpacing / 2).toFixed(1)}"` : ''
    const common = `x="0" y="0"${letterSpacingComp} text-anchor="middle" dominant-baseline="central" font-family="${fontCss}" font-weight="${cfg.fontWeight}" font-size="${fontSize}" letter-spacing="${cfg.letterSpacing}" stroke-linejoin="round" stroke-linecap="round"`
    const layers = []
    if (outerW > 0) {
      layers.push(`<text ${common} fill="none" stroke="${cfg.outerBorderColor}" stroke-width="${outerW}"${shadowAttr}>${escapeXml(text)}</text>`)
    }
    if (innerW > 0) {
      layers.push(`<text ${common} fill="none" stroke="${cfg.innerBorderColor}" stroke-width="${innerW}"${outerW === 0 ? shadowAttr : ''}>${escapeXml(text)}</text>`)
    }
    layers.push(`<text ${common} fill="${fillRef}"${outerW === 0 && innerW === 0 ? shadowAttr : ''}>${escapeXml(text)}</text>`)
    return `<g${transform}>${layers.join('')}</g>`
  }

  if (cfg.mode === 'spine') {
    const emblemSize = cfg.emblem !== 'none' ? Math.min(cfg.emblemSize, width * 0.72) : 0
    if (emblemSize > 0) {
      parts.push(buildSvgEmblemMarkup(cfg.emblem, width / 2, 42 + emblemSize / 2, emblemSize, cfg.emblemColor))
    }
    const title = safeLines.join(' ')
    const size = Math.min(cfg.fontSize, Math.round(width * 0.52))
    const rot = cfg.spineOrientation === '90ccw' ? -90 : cfg.spineOrientation === 'stacked' ? 0 : 90
    parts.push(buildLayeredTextSvg(title, width / 2, height / 2, size, rot))
    if (subtitle) {
      parts.push(`<text x="${width / 2}" y="${height - 44}" text-anchor="middle" font-family="Inter, sans-serif" font-weight="700" font-size="${Math.max(12, Math.round(width * 0.11))}" fill="#ffffff">${escapeXml(subtitle)}</text>`)
    }
  } else {
    if (cfg.emblem !== 'none' && cfg.emblemPosition === 'top') {
      parts.push(buildSvgEmblemMarkup(cfg.emblem, width / 2, cfg.padding + cfg.emblemSize / 2, cfg.emblemSize, cfg.emblemColor))
    }
    if (eyebrow) {
      parts.push(`<text x="${width / 2}" y="${height * 0.28}" text-anchor="middle" font-family="Inter, sans-serif" font-weight="800" font-size="24" fill="${cfg.innerBorderColor}" stroke="${cfg.outerBorderColor}" stroke-width="4" paint-order="stroke fill">${escapeXml(eyebrow)}</text>`)
    }
    const step = cfg.fontSize * cfg.lineHeight
    const startY = height / 2 - ((safeLines.length - 1) * step) / 2
    safeLines.forEach((line, idx) => {
      parts.push(buildLayeredTextSvg(line, width / 2, startY + idx * step, cfg.fontSize, 0))
    })
    if (subtitle) {
      parts.push(`<text x="${width / 2}" y="${height * 0.84}" text-anchor="middle" font-family="Inter, sans-serif" font-weight="700" font-size="22" fill="#ffffff">${escapeXml(subtitle)}</text>`)
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${width} ${height}"><defs>${defs}</defs>${parts.join('')}</svg>`
}

// ---------------------------------------------------------------------------
// PNG & Exact-mm Print PDF Exports
// ---------------------------------------------------------------------------

function slugifyTitle(config) {
  const raw = String(config?.title || config?.selectedSetName || 'binder-logo')
    .replace(/\s+/g, '-')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/^-+|-+$/g, '')
  return raw || 'binder-logo'
}

export async function renderLogoToPngDataUrl(config, { quality = '300dpi', transparent = true } = {}) {
  await ensureLogoFontsLoaded()
  const cfg = normalizeLogoConfig(config)
  const { width, height } = getExportPixelSize(cfg, quality)
  const canvas = document.createElement('canvas')
  const swatch = BINDER_SURFACE_SWATCHES.find(s => s.id === cfg.surfacePreview)
  await renderBinderLogoToCanvas(canvas, cfg, {
    width,
    height,
    backgroundFill: transparent ? null : (swatch?.color || '#141824'),
  })
  return { dataUrl: canvas.toDataURL('image/png'), width, height, canvas }
}

export async function downloadBinderLogoPng(config, { quality = '300dpi', transparent = true } = {}) {
  const { canvas } = await renderLogoToPngDataUrl(config, { quality, transparent })
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('Could not generate PNG image.')
  const suffix = config.mode === 'spine' ? 'spine' : 'cover'
  triggerFileDownload(blob, `${slugifyTitle(config)}-${suffix}-${quality}.png`, 'image/png')
}

export function downloadBinderLogoSvg(config) {
  const svg = renderBinderLogoSvg(config)
  const suffix = config.mode === 'spine' ? 'spine' : 'cover'
  triggerFileDownload(svg, `${slugifyTitle(config)}-${suffix}.svg`, 'image/svg+xml;charset=utf-8')
}

function drawCutGuides(doc, x, y, w, h, { dashed = true, cropMarks = true, joinEdge = null } = {}) {
  doc.saveGraphicsState?.()
  if (dashed) {
    doc.setDrawColor(110, 118, 130)
    doc.setLineWidth(0.25)
    doc.setLineDashPattern?.([2.2, 1.8], 0)
    doc.rect(x, y, w, h)
    doc.setLineDashPattern?.([], 0)
  }
  if (cropMarks) {
    doc.setDrawColor(40, 48, 60)
    doc.setLineWidth(0.22)
    const tick = 3.5
    const gap = 1.2
    // Top-left
    doc.line(x - gap - tick, y, x - gap, y)
    doc.line(x, y - gap - tick, x, y - gap)
    // Top-right
    doc.line(x + w + gap, y, x + w + gap + tick, y)
    doc.line(x + w, y - gap - tick, x + w, y - gap)
    // Bottom-left
    doc.line(x - gap - tick, y + h, x - gap, y + h)
    doc.line(x, y + h + gap, x, y + h + gap + tick)
    // Bottom-right
    doc.line(x + w + gap, y + h, x + w + gap + tick, y + h)
    doc.line(x + w, y + h + gap, x + w, y + h + gap + tick)
  }
  if (joinEdge) {
    doc.setFontSize(6.5)
    doc.setTextColor(180, 50, 50)
    if (joinEdge === 'bottom') {
      doc.text('▲ ALIGN & JOIN PART 2 HERE ▲', x + w / 2, y + h + 3.8, { align: 'center' })
    } else if (joinEdge === 'top') {
      doc.text('▼ ALIGN & JOIN PART 1 HERE ▼', x + w / 2, y - 2.2, { align: 'center' })
    }
  }
  doc.restoreGraphicsState?.()
}

function sliceCanvasVertical(sourceCanvas, half) {
  const halfH = Math.ceil(sourceCanvas.height / 2)
  const out = document.createElement('canvas')
  out.width = sourceCanvas.width
  out.height = half === 'top' ? halfH : sourceCanvas.height - halfH
  const ctx = out.getContext('2d')
  ctx.drawImage(
    sourceCanvas,
    0,
    half === 'top' ? 0 : halfH,
    sourceCanvas.width,
    out.height,
    0,
    0,
    out.width,
    out.height,
  )
  return out.toDataURL('image/png')
}

export async function downloadBinderLogoPdf(
  config,
  { paperId = 'a4', cutLines = true, cropMarks = true, overflowMode = 'fit' } = {},
) {
  const cfg = normalizeLogoConfig(config)
  const { widthMm, heightMm } = getPhysicalSizeMm(cfg)
  const fit = analyzeSpinePdfFit(widthMm, heightMm, paperId)
  const paper = fit.paper
  const orientation = widthMm > heightMm && widthMm > fit.printableWidthMm ? 'landscape' : 'portrait'
  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: paperId === 'letter' ? 'letter' : 'a4',
    compress: true,
  })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()

  const { dataUrl, canvas } = await renderLogoToPngDataUrl(cfg, { quality: '300dpi', transparent: true })

  if (cfg.mode === 'spine' && fit.exceedsHeight && overflowMode === 'split') {
    const partW = Math.min(widthMm, pageW - 24)
    const partH = fit.splitPartHeightMm
    const gap = 14
    const totalW = partW * 2 + gap
    const startX = Math.max(10, (pageW - totalW) / 2)
    const startY = Math.max(14, (pageH - partH) / 2)

    const topUrl = sliceCanvasVertical(canvas, 'top')
    const bottomUrl = sliceCanvasVertical(canvas, 'bottom')

    doc.addImage(topUrl, 'PNG', startX, startY, partW, partH)
    drawCutGuides(doc, startX, startY, partW, partH, { dashed: cutLines, cropMarks, joinEdge: 'bottom' })

    doc.addImage(bottomUrl, 'PNG', startX + partW + gap, startY, partW, partH)
    drawCutGuides(doc, startX + partW + gap, startY, partW, partH, { dashed: cutLines, cropMarks, joinEdge: 'top' })
  } else {
    let drawW = widthMm
    let drawH = heightMm
    if (cfg.mode === 'spine' && fit.exceedsHeight && overflowMode === 'fit') {
      drawH = fit.recommendedFitHeightMm
    } else if (drawW > pageW - 16 || drawH > pageH - 20) {
      const scale = Math.min((pageW - 16) / drawW, (pageH - 20) / drawH)
      drawW = Number((drawW * scale).toFixed(1))
      drawH = Number((drawH * scale).toFixed(1))
    }
    const x = Math.max(8, (pageW - drawW) / 2)
    const y = Math.max(10, (pageH - drawH) / 2 - 2)
    doc.addImage(dataUrl, 'PNG', x, y, drawW, drawH)
    drawCutGuides(doc, x, y, drawW, drawH, { dashed: cutLines, cropMarks })
  }

  doc.setFontSize(8)
  doc.setTextColor(100, 110, 125)
  doc.text(
    `PokeVault Binder Logo Generator · ${widthMm} × ${heightMm} mm · Print at 100% (Actual Size) — do not enable "Fit to Page"`,
    pageW / 2,
    pageH - 5,
    { align: 'center' },
  )

  const suffix = cfg.mode === 'spine' ? 'spine' : 'cover'
  doc.save(`${slugifyTitle(cfg)}-${suffix}-${paperId}.pdf`)
}

export async function downloadBatchSpineSheetPdf(
  queueItems,
  { paperId = 'a4', cutLines = true, cropMarks = true, overflowMode = 'fit' } = {},
) {
  if (!Array.isArray(queueItems) || queueItems.length === 0) {
    throw new Error('Add at least one spine label to the batch print sheet first.')
  }
  const normalizedItems = queueItems.map(item => {
    const cfg = normalizeLogoConfig({ ...item.config, mode: 'spine' })
    return {
      id: item.id,
      label: item.label || cfg.title || 'Spine',
      config: cfg,
      widthMm: cfg.spineWidthMm,
      heightMm: cfg.spineHeightMm,
    }
  })
  const layout = planBatchSpineLayout(normalizedItems, { paperId, overflowMode })
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: paperId === 'letter' ? 'letter' : 'a4',
    compress: true,
  })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()

  const canvasCache = new Map()
  for (const item of normalizedItems) {
    const rendered = await renderLogoToPngDataUrl(item.config, { quality: '300dpi', transparent: true })
    canvasCache.set(item.id, rendered)
  }

  layout.pages.forEach((pageStrips, pageIdx) => {
    if (pageIdx > 0) doc.addPage()
    for (const strip of pageStrips) {
      const rendered = canvasCache.get(strip.id)
      if (!rendered) continue
      const imgUrl = strip.part === 'top'
        ? sliceCanvasVertical(rendered.canvas, 'top')
        : strip.part === 'bottom'
          ? sliceCanvasVertical(rendered.canvas, 'bottom')
          : rendered.dataUrl
      doc.addImage(imgUrl, 'PNG', strip.xMm, strip.yMm, strip.renderWidthMm, strip.renderHeightMm)
      drawCutGuides(doc, strip.xMm, strip.yMm, strip.renderWidthMm, strip.renderHeightMm, {
        dashed: cutLines,
        cropMarks,
        joinEdge: strip.part === 'top' ? 'bottom' : strip.part === 'bottom' ? 'top' : null,
      })
      if (strip.partLabel) {
        doc.setFontSize(6)
        doc.setTextColor(120, 128, 140)
        doc.text(strip.partLabel, strip.xMm + strip.renderWidthMm / 2, strip.yMm - 1.5, { align: 'center' })
      }
    }
    doc.setFontSize(8)
    doc.setTextColor(100, 110, 125)
    doc.text(
      `PokeVault Batch Spine Sheet (Page ${pageIdx + 1}/${layout.pages.length}) · Print at 100% (Actual Size)`,
      pageW / 2,
      pageH - 5,
      { align: 'center' },
    )
  })

  doc.save(`pokevault-binder-spines-${paperId}.pdf`)
}

// ---------------------------------------------------------------------------
// Local Draft, Saved Templates, Spine Queue & .pokevault-logo.json
// ---------------------------------------------------------------------------

export function loadDefaultLogoSizes() {
  try {
    const raw = localStorage.getItem(LOGO_DEFAULT_SIZES_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return {
      cover: clamp(parsed?.cover, 28, 180, 84),
      spine: clamp(parsed?.spine, 28, 180, 92),
    }
  } catch {
    return { cover: 84, spine: 92 }
  }
}

export function saveDefaultLogoSize(mode, size) {
  const current = loadDefaultLogoSizes()
  const key = mode === 'spine' ? 'spine' : 'cover'
  const next = { ...current, [key]: clamp(size, 28, 180, current[key]) }
  try {
    localStorage.setItem(LOGO_DEFAULT_SIZES_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage quota errors
  }
  return next
}

export function loadLogoDraft() {
  try {
    const raw = localStorage.getItem(LOGO_DRAFT_STORAGE_KEY)
    if (!raw) return createDefaultLogoConfig()
    return normalizeLogoConfig(JSON.parse(raw))
  } catch {
    return createDefaultLogoConfig()
  }
}

export function saveLogoDraft(config) {
  try {
    localStorage.setItem(LOGO_DRAFT_STORAGE_KEY, JSON.stringify(normalizeLogoConfig(config)))
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSavedLogoTemplates() {
  try {
    const raw = localStorage.getItem(LOGO_TEMPLATES_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function saveLogoTemplates(templates) {
  try {
    localStorage.setItem(LOGO_TEMPLATES_STORAGE_KEY, JSON.stringify(templates || []))
  } catch {
    // Ignore
  }
}

export function loadSpinePrintQueue() {
  try {
    const raw = localStorage.getItem(LOGO_SPINE_QUEUE_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function saveSpinePrintQueue(queue) {
  try {
    localStorage.setItem(LOGO_SPINE_QUEUE_STORAGE_KEY, JSON.stringify(queue || []))
  } catch {
    // Ignore
  }
}

export function serializeLogoFile(config, name = '') {
  const cfg = normalizeLogoConfig(config)
  return JSON.stringify(
    {
      format: LOGO_FILE_FORMAT,
      version: LOGO_FILE_VERSION,
      name: String(name || cfg.title || 'Binder Logo').replace(/\s+/g, ' ').trim().slice(0, 80),
      exported_at: new Date().toISOString(),
      config: cfg,
    },
    null,
    2,
  )
}

export function parseLogoFile(rawText) {
  let parsed
  try {
    parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText
  } catch {
    throw new Error('Could not parse file — make sure it is a valid .pokevault-logo.json file.')
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.config) {
    throw new Error('Invalid logo file: missing config object.')
  }
  if (parsed.format && parsed.format !== LOGO_FILE_FORMAT) {
    throw new Error(`Unsupported file format "${parsed.format}". Expected a PokeVault binder logo file.`)
  }
  return {
    name: String(parsed.name || 'Imported Logo').trim(),
    config: normalizeLogoConfig(parsed.config),
  }
}

/**
 * Send a rendered logo PNG straight into the visitor's browser-local Public Binder
 * Planner IndexedDB artwork library and assign it as the binder's front cover
 * (zero server storage!).
 */
export async function applyLogoToPublicBinderCover(config, { includeSurfaceBackground = false } = {}) {
  const cfg = normalizeLogoConfig(config)
  // Render onto a binder-cover aspect canvas (630×880) so the emblem sits centered nicely on the 3D/2D front cover.
  const coverW = 900
  const coverH = 1260
  const coverCanvas = document.createElement('canvas')
  coverCanvas.width = coverW
  coverCanvas.height = coverH
  const ctx = coverCanvas.getContext('2d')

  const state = await loadLocalBinderState()
  const swatch = BINDER_SURFACE_SWATCHES.find(s => s.id === cfg.surfacePreview)
  const bg = includeSurfaceBackground
    ? (swatch?.color || state.planner?.outer_color || '#1e293b')
    : (state.planner?.outer_color || '#1e293b')

  ctx.fillStyle = bg
  ctx.fillRect(0, 0, coverW, coverH)

  const { canvas: logoCanvas } = await renderLogoToPngDataUrl(cfg, { quality: '1080px', transparent: true })
  const maxW = coverW * 0.86
  const maxH = coverH * 0.72
  const scale = Math.min(maxW / logoCanvas.width, maxH / logoCanvas.height)
  const dw = logoCanvas.width * scale
  const dh = logoCanvas.height * scale
  ctx.drawImage(logoCanvas, (coverW - dw) / 2, (coverH - dh) / 2, dw, dh)

  const dataUrl = coverCanvas.toDataURL('image/png')
  const titleClean = String(cfg.title || 'Binder Logo').replace(/\s+/g, ' ').trim().slice(0, 64) || 'Binder Logo'
  const newArtwork = {
    id: `local_logo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: `${titleClean} Logo`,
    group: 'Generated Logos',
    width: coverW,
    height: coverH,
    byte_size: estimateDataUrlBytes(dataUrl),
    optimized: true,
    data_url: dataUrl,
  }

  const nextState = {
    ...state,
    artworks: [newArtwork, ...(state.artworks || [])],
    planner: {
      ...state.planner,
      cover_artwork_id: newArtwork.id,
      cover_zoom: 1,
      cover_offset_x: 0,
      cover_offset_y: 0,
      show_cover_title: false,
    },
  }
  await saveLocalBinderState(nextState)
  return newArtwork
}

export async function renderLogoAsUploadFile(config, { includeSurfaceBackground = false } = {}) {
  const cfg = normalizeLogoConfig(config)
  const { canvas } = await renderLogoToPngDataUrl(cfg, {
    quality: '1080px',
    transparent: !includeSurfaceBackground,
  })
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('Could not encode logo PNG.')
  const name = `${String(cfg.title || 'Binder Logo').replace(/\s+/g, ' ').trim().slice(0, 64) || 'Binder Logo'} Logo`
  return {
    file: new File([blob], `${slugifyTitle(cfg)}-logo.png`, { type: 'image/png' }),
    name,
    group: 'Generated Logos',
  }
}
