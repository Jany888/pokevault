import { expect, it } from 'vitest'
import { createRequestLimiter } from './requestLimiter'

it('runs at most two requests and releases a slot after success or failure', async () => {
  const limit = createRequestLimiter(2)
  const started = [], release = []
  const requests = [0, 1, 2, 3].map(id => limit(() => new Promise((resolve, reject) => {
    started.push(id)
    release[id] = () => id === 1 ? reject(new Error('Unavailable')) : resolve(id)
  })))
  const results = Promise.allSettled(requests)
  await Promise.resolve()
  expect(started).toEqual([0, 1])
  release[1]()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(started).toEqual([0, 1, 2])
  release[0]()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(started).toEqual([0, 1, 2, 3])
  release[2](); release[3]()
  expect((await results).map(result => result.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled'])
})

it('skips cancelled queued requests and keeps later requests moving', async () => {
  const limit = createRequestLimiter(1)
  let release, called = false
  const first = limit(() => new Promise(resolve => { release = resolve }))
  const controller = new AbortController()
  const cancelled = limit(() => { called = true }, controller.signal)
  const result = Promise.allSettled([first, cancelled, limit(() => 'last')])
  controller.abort()
  await Promise.resolve()
  release('first')
  expect((await result).map(row => row.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
  expect(called).toBe(false)
})
