import { describe, it, expect, vi, afterEach } from 'vitest'
import { searchPublicCards } from './publicCardSearch'
afterEach(() => vi.unstubAllGlobals())
describe('public catalogue uses app search semantics', () => {
 it('matches accentless names, hyphenated names and one-character searches', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok:true, json:async () => [
   { id:'test-1', name:'Flabébé' }, { id:'test-2', name:'Ho-Oh' }, { id:'test-3', name:'Porygon-Z' },
  ] })))
  expect((await searchPublicCards('Flabebe','en')).map(c=>c.id)).toEqual(['test-1'])
  expect((await searchPublicCards('Ho-Oh','en')).map(c=>c.id)).toEqual(['test-2'])
  expect((await searchPublicCards('Porygon-Z','en')).map(c=>c.id)).toEqual(['test-3'])
  expect((await searchPublicCards('f','en')).map(c=>c.id)).toEqual(['test-1'])
  expect(fetch).toHaveBeenCalledTimes(1)
 })
 it('resolves real official abbreviations without English-only heuristics and ignores leading zeros', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ok:true,json:async()=>[
   {id:'tcgc136',localId:'136',name:'Test',set:{id:'tcgc12',abbreviation:'SSP'}},
   {id:'tcgc25',name:'151 025'},
   {id:'tcgc1',localId:'001',name:'Test',set:{id:'tcgc34',abbreviation:'30C'}},
  ]})))
  const cards=await searchPublicCards('SSP 0136','ja')
  expect(cards.map(c=>c.id)).toEqual(['tcgc136'])
  expect(fetch).toHaveBeenCalledWith('/catalogue/ja.json', {signal:undefined, credentials:'omit'})
  expect((await searchPublicCards('151 025','ja')).map(c=>c.id)).toEqual(['tcgc25'])
  expect((await searchPublicCards('30c 1','ja')).map(c=>c.id)).toEqual(['tcgc1'])
  expect(await searchPublicCards('30C 999','ja')).toEqual([])
 })
 it('does not retain a failed index load, and rejects unsupported languages', async () => {
  const options = {catalogueBase:'/retry'}
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue({ok:true,json:async()=>[{id:'tcgc9',name:'Retry'}]}))
  await expect(searchPublicCards('tcgc9','en',options)).rejects.toThrow('offline')
  expect((await searchPublicCards('tcgc9','en',options))[0].id).toBe('tcgc9')
  await expect(searchPublicCards('test','xx')).rejects.toThrow('Unsupported')
 })
})
