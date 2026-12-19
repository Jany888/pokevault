import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function collectFiles(dir, extRegex) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, extRegex))
    } else if (extRegex.test(entry.name) && !entry.name.includes('.test.')) {
      out.push(full)
    }
  }
  return out
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '')
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function relativeLuminance([r, g, b]) {
  const channel = v => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexToRgb(hexA))
  const l2 = relativeLuminance(hexToRgb(hexB))
  const bright = Math.max(l1, l2)
  const dark = Math.min(l1, l2)
  return (bright + 0.05) / (dark + 0.05)
}

describe('Design System Unification invariants', () => {
  const jsxFiles = collectFiles(srcDir, /\.jsx$/)

  it('uses the single shared Checkbox component everywhere (zero raw checkbox inputs)', () => {
    const violations = []
    for (const file of jsxFiles) {
      const rel = relative(srcDir, file).replaceAll('\\', '/')
      if (rel === 'components/ui/Checkbox.jsx') continue
      const content = readFileSync(file, 'utf8')
      if (/type\s*=\s*['"]checkbox['"]/.test(content)) {
        violations.push(rel)
      }
    }
    expect(violations).toEqual([])
  })

  it('has zero legacy undefined background tokens (bg-bg-primary / bg-bg-secondary)', () => {
    const violations = []
    for (const file of jsxFiles) {
      const rel = relative(srcDir, file).replaceAll('\\', '/')
      const content = readFileSync(file, 'utf8')
      if (/\b(?:bg-bg-primary|bg-bg-secondary|bg-dark-bg)\b/.test(content)) {
        violations.push(rel)
      }
    }
    expect(violations).toEqual([])
  })

  it('uses theme-contrast text on solid brand-accent surfaces (zero bg-brand-red text-white)', () => {
    const violations = []
    for (const file of jsxFiles) {
      const rel = relative(srcDir, file).replaceAll('\\', '/')
      const content = readFileSync(file, 'utf8')
      if (/(?<![:\w-])bg-brand-red\b[^"'`]*text-white\b|(?<![:\w-])text-white\b[^"'`]*(?<![:\w-])bg-brand-red\b/.test(content)) {
        violations.push(rel)
      }
    }
    expect(violations).toEqual([])
  })

  it('defines WCAG AA (>= 4.5:1) brand-accent contrast and crisp borders for all 9 themes', () => {
    const hookSrc = readFileSync(resolve(srcDir, 'hooks/useTheme.js'), 'utf8')
    const themeIds = [...hookSrc.matchAll(/id:\s*'([^']+)'/g)].map(m => m[1])
    expect(themeIds).toHaveLength(9)

    const css = readFileSync(resolve(srcDir, 'index.css'), 'utf8')
    const readBlock = selector => {
      const idx = css.indexOf(selector)
      expect(idx, `Missing CSS block for ${selector}`).toBeGreaterThanOrEqual(0)
      const start = css.indexOf('{', idx)
      const end = css.indexOf('}', start)
      return css.slice(start + 1, end)
    }

    for (const id of themeIds) {
      const block = readBlock(id === 'default' ? ':root' : `[data-theme="${id}"]`)
      const brandHex = block.match(/--color-brand-red:\s*(#[0-9a-fA-F]{6})/)?.[1]
      const contrastHex = block.match(/--color-brand-contrast:\s*(#[0-9a-fA-F]{6})/)?.[1]
      const borderDecl = block.match(/--color-border:\s*([^;]+)/)?.[1]
      expect(brandHex, `Missing --color-brand-red in ${id}`).toBeTruthy()
      expect(contrastHex, `Missing --color-brand-contrast in ${id}`).toBeTruthy()
      expect(borderDecl, `Missing --color-border in ${id}`).toBeTruthy()
      const ratio = contrastRatio(brandHex, contrastHex)
      expect(ratio, `Theme "${id}" (${brandHex} vs ${contrastHex}) contrast ${ratio.toFixed(2)}:1 < 4.5:1`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
