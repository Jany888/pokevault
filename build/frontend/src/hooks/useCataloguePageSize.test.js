import { describe, expect, it } from 'vitest'
import { catalogueColumns } from './useCataloguePageSize'

describe('catalogue grid page sizes', () => {
  it.each([[240, 1], [279, 1], [280, 2], [288, 2], [366, 2], [567, 2], [568, 3], [759, 3], [760, 4], [856, 4], [951, 4], [952, 5], [1144, 6], [1336, 7], [1920, 7]])('fills six rows at available width %i', (width, columns) => {
    expect(catalogueColumns(width)).toBe(columns)
    expect(catalogueColumns(width) * 6).toBeLessThanOrEqual(100)
  })
})
