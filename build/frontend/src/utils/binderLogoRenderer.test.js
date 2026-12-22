import { describe, expect, it, beforeEach, vi } from 'vitest'
import {
  LOGO_FILE_FORMAT,
  LOGO_STYLE_PRESETS,
  SPINE_PRESETS,
  analyzeSpinePdfFit,
  applyLogoPreset,
  createDefaultLogoConfig,
  getExportPixelSize,
  getPhysicalSizeMm,
  loadDefaultLogoSizes,
  loadLogoDraft,
  measureTrackedTextMetrics,
  mmToPx,
  normalizeLogoConfig,
  parseLogoFile,
  planBatchSpineLayout,
  renderBinderLogoSvg,
  saveDefaultLogoSize,
  saveLogoDraft,
  serializeLogoFile,
} from './binderLogoRenderer'

describe('binderLogoRenderer utilities', () => {
  beforeEach(() => {
    const store = new Map()
    vi.stubGlobal('localStorage', {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: key => store.delete(key),
      clear: () => store.clear(),
    })
  })

  it('normalizes and clamps out-of-range values safely', () => {
    const cfg = normalizeLogoConfig({
      mode: 'spine',
      fontSize: 999,
      innerBorderWidth: -10,
      outerBorderWidth: 100,
      arcCurve: -99,
      slantDeg: 45,
      fillColor1: 'not-a-hex',
      spineWidthMm: 5,
      spineHeightMm: 999,
    })
    expect(cfg.mode).toBe('spine')
    expect(cfg.fontSize).toBe(220)
    expect(cfg.innerBorderWidth).toBe(0)
    expect(cfg.outerBorderWidth).toBe(36)
    expect(cfg.arcCurve).toBe(-40)
    expect(cfg.slantDeg).toBe(15)
    expect(cfg.fillColor1).toBe('#ffe84d')
    expect(cfg.spineWidthMm).toBe(15)
    expect(cfg.spineHeightMm).toBe(360)
  })

  it('applies every built-in style preset cleanly', () => {
    const base = createDefaultLogoConfig()
    expect(LOGO_STYLE_PRESETS.length).toBeGreaterThanOrEqual(14)
    for (const preset of LOGO_STYLE_PRESETS) {
      const applied = applyLogoPreset(base, preset.id)
      expect(applied.fontFamily).toBe(preset.patch.fontFamily)
      expect(applied.fillColor1).toBe(preset.patch.fillColor1)
    }
  })

  it('computes accurate 300 DPI pixel dimensions from physical millimeters', () => {
    expect(mmToPx(25.4, 300)).toBe(300)
    expect(mmToPx(38, 300)).toBe(449)
    expect(mmToPx(290, 300)).toBe(3425)

    const spineCfg = normalizeLogoConfig({ mode: 'spine', spineWidthMm: 38, spineHeightMm: 290 })
    expect(getPhysicalSizeMm(spineCfg)).toEqual({ widthMm: 38, heightMm: 290 })
    expect(getExportPixelSize(spineCfg, '300dpi')).toEqual({ width: 449, height: 3425 })

    const cover1080 = getExportPixelSize(createDefaultLogoConfig(), '1080px')
    expect(cover1080.width).toBe(1080)
    expect(cover1080.height).toBe(612)

    const huge = getExportPixelSize(normalizeLogoConfig({ mode: 'spine', spineWidthMm: 120, spineHeightMm: 360 }), '300dpi')
    expect(Math.max(huge.width, huge.height)).toBeLessThanOrEqual(4200)
  })

  it('detects long binder spine PDF overflow on A4 and US Letter accurately', () => {
    const pocket4 = SPINE_PRESETS.find(p => p.id === 'vaultx_4')
    const fit4A4 = analyzeSpinePdfFit(pocket4.widthMm, pocket4.heightMm, 'a4')
    expect(fit4A4.needsOverflowHandling).toBe(false)
    expect(fit4A4.exceedsHeight).toBe(false)

    const pocket9 = SPINE_PRESETS.find(p => p.id === 'vaultx_9') // 38 × 290 mm
    const fit9A4 = analyzeSpinePdfFit(pocket9.widthMm, pocket9.heightMm, 'a4')
    expect(fit9A4.exceedsHeight).toBe(true)
    expect(fit9A4.needsOverflowHandling).toBe(true)
    expect(fit9A4.recommendedFitHeightMm).toBe(270)
    expect(fit9A4.splitPartHeightMm).toBe(145)

    const fit9Letter = analyzeSpinePdfFit(pocket9.widthMm, pocket9.heightMm, 'letter')
    expect(fit9Letter.exceedsHeight).toBe(true)
    expect(fit9Letter.recommendedFitHeightMm).toBe(259)
  })

  it('tiles multiple spine labels onto batch PDF pages and supports split mode', () => {
    const items = [
      { id: '1', label: 'Base Set', widthMm: 38, heightMm: 290 },
      { id: '2', label: 'Jungle', widthMm: 38, heightMm: 290 },
      { id: '3', label: 'Fossil', widthMm: 38, heightMm: 290 },
      { id: '4', label: 'Team Rocket', widthMm: 38, heightMm: 290 },
      { id: '5', label: 'Neo Genesis', widthMm: 38, heightMm: 290 },
    ]
    const fitLayout = planBatchSpineLayout(items, { paperId: 'a4', overflowMode: 'fit' })
    expect(fitLayout.totalStrips).toBe(5)
    // A4 printable width = 190mm; 4×38 + 3×6 = 170mm fits on page 1, 5th wraps to page 2!
    expect(fitLayout.pages.length).toBe(2)
    expect(fitLayout.pages[0].length).toBe(4)
    expect(fitLayout.pages[1].length).toBe(1)
    expect(fitLayout.pages[0][0].renderHeightMm).toBe(265)

    const splitLayout = planBatchSpineLayout(items.slice(0, 2), { paperId: 'a4', overflowMode: 'split' })
    expect(splitLayout.totalStrips).toBe(4)
    expect(splitLayout.pages[0].filter(s => s.part === 'top').length).toBe(2)
    expect(splitLayout.pages[0].filter(s => s.part === 'bottom').length).toBe(2)
    expect(splitLayout.pages[0][0].renderHeightMm).toBe(145)
  })

  it('generates valid standalone SVG for Cover and Spine modes with XML escaping', () => {
    const coverSvg = renderBinderLogoSvg({
      ...createDefaultLogoConfig(),
      mode: 'cover',
      title: 'Scarlet & Violet <151>',
      eyebrow: 'SV3.5',
      subtitle: 'MASTER SET',
      frameStyle: 'plaque',
    })
    expect(coverSvg).toContain('<svg xmlns="http://www.w3.org/2000/svg"')
    expect(coverSvg).toContain('width="150mm" height="85mm"')
    expect(coverSvg).toContain('SCARLET &amp; VIOLET &lt;151&gt;')
    expect(coverSvg).toContain('url(#pvTitleGrad)')
    expect(coverSvg).toContain('feDropShadow')

    const spineSvg = renderBinderLogoSvg({
      ...createDefaultLogoConfig(),
      mode: 'spine',
      title: 'OBSIDIAN FLAMES',
      spineWidthMm: 38,
      spineHeightMm: 290,
      spineOrientation: '90ccw',
    })
    expect(spineSvg).toContain('width="38mm" height="290mm"')
    expect(spineSvg).toContain('rotate(-90)')
    expect(spineSvg).toContain('dx="1.5"')
  })

  it('computes optical horizontal and vertical ink centering for slanted and asymmetric fonts', () => {
    // Simulate a right-slanted comic font (like Bangers) with positive right overhang and top-heavy ascent
    const italicCtx = {
      textAlign: 'left',
      textBaseline: 'middle',
      measureText: ch => ({
        width: 50,
        actualBoundingBoxLeft: ch === 'A' ? -4 : 0, // 4px blank left sidebearing on first char
        actualBoundingBoxRight: 66, // 16px italic overhang past advance width
        actualBoundingBoxAscent: 58,
        actualBoundingBoxDescent: 14,
      }),
    }
    const italicMetrics = measureTrackedTextMetrics(italicCtx, 'AB', 6)
    // Char 0 at x=0 -> ink [4, 66]; Char 1 at x=56 -> ink [56, 122] => span [4, 122]
    expect(italicMetrics.minX).toBe(4)
    expect(italicMetrics.maxX).toBe(122)
    expect(italicMetrics.inkWidth).toBe(118)
    expect(italicMetrics.inkCenterX).toBe(63) // vs advanceWidth/2 = 53 (fixes 10px rightward drift!)
    expect(italicMetrics.opticalOffsetY).toBe(22) // (58 - 14) / 2 (fixes 22px upward/spine-sideways drift!)

    // Simulate a pixel font (like Press Start 2P) with trailing 10px blank column inside each 80px cell
    const pixelCtx = {
      textAlign: 'left',
      textBaseline: 'middle',
      measureText: () => ({
        width: 80,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: 70,
        actualBoundingBoxAscent: 40,
        actualBoundingBoxDescent: 40,
      }),
    }
    const pixelMetrics = measureTrackedTextMetrics(pixelCtx, 'HI', 4)
    // Char 0 at x=0 -> [0, 70]; Char 1 at x=84 -> [84, 154] => span [0, 154]
    expect(pixelMetrics.minX).toBe(0)
    expect(pixelMetrics.maxX).toBe(154)
    expect(pixelMetrics.inkCenterX).toBe(77) // vs advanceWidth/2 = 82 (fixes 5px leftward drift!)
    expect(pixelMetrics.opticalOffsetY).toBe(0)
  })

  it('serializes and parses .pokevault-logo.json files and local drafts', () => {
    const original = normalizeLogoConfig({
      ...createDefaultLogoConfig(),
      mode: 'spine',
      title: 'BASE SET',
      outerBorderWidth: 22,
      outerBorderColor: '#ff0000',
    })
    const json = serializeLogoFile(original, 'Base Set Spine')
    const parsed = parseLogoFile(json)
    expect(parsed.name).toBe('Base Set Spine')
    expect(parsed.config.mode).toBe('spine')
    expect(parsed.config.title).toBe('BASE SET')
    expect(parsed.config.outerBorderWidth).toBe(22)
    expect(parsed.config.outerBorderColor).toBe('#ff0000')
    expect(JSON.parse(json).format).toBe(LOGO_FILE_FORMAT)

    expect(() => parseLogoFile('not json')).toThrow(/valid \.pokevault-logo\.json/i)
    expect(() => parseLogoFile(JSON.stringify({ format: 'wrong', config: {} }))).toThrow(/Unsupported file format/i)

    saveLogoDraft(original)
    const loaded = loadLogoDraft()
    expect(loaded.title).toBe('BASE SET')
    expect(loaded.mode).toBe('spine')
  })

  it('persists official collection logo URL and per-mode default logo sizes', () => {
    const defaults = loadDefaultLogoSizes()
    expect(defaults).toEqual({ cover: 84, spine: 92 })

    const updatedSpine = saveDefaultLogoSize('spine', 104)
    expect(updatedSpine).toEqual({ cover: 84, spine: 104 })
    const updatedCover = saveDefaultLogoSize('cover', 110)
    expect(updatedCover).toEqual({ cover: 110, spine: 104 })
    expect(loadDefaultLogoSizes()).toEqual({ cover: 110, spine: 104 })

    // Clamping out-of-range values (28..180)
    expect(saveDefaultLogoSize('spine', 999).spine).toBe(180)
    expect(saveDefaultLogoSize('cover', 1).cover).toBe(28)

    const cfg = normalizeLogoConfig({
      mode: 'spine',
      emblem: 'set_symbol',
      selectedSetId: 'sv3_en',
      selectedSetLogoUrl: '/api/images/set/sv3_en/logo',
      emblemSize: 92,
    })
    expect(cfg.selectedSetLogoUrl).toBe('/api/images/set/sv3_en/logo')
    expect(cfg.emblemSize).toBe(92)
  })
})
