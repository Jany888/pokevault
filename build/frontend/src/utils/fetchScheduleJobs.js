const JOB_KINDS = {
  catalogue: 'catalogue', discovery: 'discovery', prices: 'prices',
  pricecharting_raw: 'pricecharting_raw',
  graded_prices: 'pricecharting_details', metadata: 'metadata',
  images: 'catalogue_images', variant_images: 'variant_artwork',
  shop_offers: 'shop_offers',
}

const timestamp = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0

export function fetchScheduleJobs(scheduleId, state, now = Date.now() / 1000) {
  const kind = JOB_KINDS[scheduleId]
  if (!kind || !state) return []
  const queue = Array.isArray(state.queue) ? state.queue : []
  const providerPause = Math.max(0, ...queue.filter(job => job.provider_reason).map(job => timestamp(job.not_before)))
  const jobs = [state.active && { job: state.active, active: true }, ...queue.map(job => ({ job, active: false }))].filter(Boolean)
  return jobs.filter(({ job }) => job.kind === kind).map(({ job, active }) => {
    const retryAt = active ? 0 : Math.max(timestamp(job.not_before), timestamp(state.paused_until),
      kind === 'catalogue_images' ? timestamp(state.image_paused_until) : 0,
      ['variant_artwork', 'pricecharting_details', 'pricecharting_raw'].includes(kind) ? providerPause : 0)
    return { job, phase: job.cancel_requested ? 'stopping' : active ? 'running' : retryAt > now ? 'waiting' : 'queued',
      retryAt: retryAt > now ? retryAt : null }
  })
}
