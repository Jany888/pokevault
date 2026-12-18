import { describe, expect, it } from 'vitest'
import { fetchScheduleJobs } from './fetchScheduleJobs'

describe('fetch schedule job status', () => {
  it('puts manual and automatic jobs in the matching source without mixing regular and graded prices', () => {
    const state = { active: { id: 'raw', kind: 'prices' }, queue: [
      { id: 'slab', kind: 'pricecharting_details', automatic: true }, { id: 'pcraw', kind: 'pricecharting_raw' },
      { id: 'art', kind: 'variant_artwork' }, { id: 'disk', kind: 'catalogue_images' },
      { id: 'full', kind: 'catalogue' }, { id: 'new', kind: 'discovery' }, { id: 'details', kind: 'metadata' },
      { id: 'shops', kind: 'shop_offers' },
    ] }
    for (const [source, id] of [['pricecharting_raw', 'pcraw'], ['prices', 'raw'], ['graded_prices', 'slab'], ['variant_images', 'art'], ['images', 'disk'], ['catalogue', 'full'], ['discovery', 'new'], ['metadata', 'details'], ['shop_offers', 'shops']]) {
      expect(fetchScheduleJobs(source, state, 100).map(item => item.job.id)).toEqual([id])
    }
    expect(fetchScheduleJobs('prices', state, 100)[0].phase).toBe('running')
    expect(fetchScheduleJobs('graded_prices', state, 100)[0].phase).toBe('queued')
  })

  it('shows shared PriceCharting waits and image cooldowns without marking ordinary prices as waiting', () => {
    const state = { image_paused_until: 150, queue: [
      { kind: 'variant_artwork', not_before: 200, provider_reason: 'cloudflare_challenge' },
      { kind: 'pricecharting_details' }, { kind: 'catalogue_images' }, { kind: 'prices' },
    ] }
    expect(fetchScheduleJobs('graded_prices', state, 100)[0]).toMatchObject({ phase: 'waiting', retryAt: 200 })
    expect(fetchScheduleJobs('images', state, 100)[0]).toMatchObject({ phase: 'waiting', retryAt: 150 })
    expect(fetchScheduleJobs('prices', state, 100)[0]).toMatchObject({ phase: 'queued', retryAt: null })
    expect(fetchScheduleJobs('graded_prices', state, 201)[0]).toMatchObject({ phase: 'queued', retryAt: null })
  })

  it('distinguishes stopping active work from waiting queued work and keeps every matching job', () => {
    const state = { paused_until: 150, active: { id: 'a', kind: 'metadata', cancel_requested: true }, queue: [
      { id: 'b', kind: 'metadata' }, { id: 'c', kind: 'metadata', not_before: 160 },
    ] }
    expect(fetchScheduleJobs('metadata', state, 100).map(({ phase, retryAt }) => [phase, retryAt])).toEqual([
      ['stopping', null], ['waiting', 150], ['waiting', 160],
    ])
    expect(fetchScheduleJobs('metadata', null)).toEqual([])
    expect(fetchScheduleJobs('unknown', state)).toEqual([])
  })
})
