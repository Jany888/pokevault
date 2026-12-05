import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntrySaveQueue } from './entrySaveQueue'

describe('debounced checklist quantity saves', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('coalesces rapid changes to both quantity fields after the last click', async () => {
    const save = vi.fn(async (id, updates) => ({ id, ...updates }))
    const queue = createEntrySaveQueue({ save })
    queue.enqueue(1, { required_quantity: 4 })
    await vi.advanceTimersByTimeAsync(1000)
    queue.enqueue(1, { owned_quantity: 2 })
    queue.enqueue(1, { owned_quantity: 3 })
    expect(queue.getSnapshot().drafts[1]).toEqual({ required_quantity: 4, owned_quantity: 3 })
    await vi.advanceTimersByTimeAsync(1499)
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(save).toHaveBeenCalledExactlyOnceWith(1, { required_quantity: 4, owned_quantity: 3 })
    expect(queue.getSnapshot().pending).toBe(0)
  })

  it('keeps newer edits visible during a slow request and saves them afterwards', async () => {
    let acknowledge
    const save = vi.fn().mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve }))
      .mockImplementation(async (id, updates) => ({ id, ...updates }))
    const queue = createEntrySaveQueue({ save })
    queue.enqueue(1, { owned_quantity: 2 })
    await vi.advanceTimersByTimeAsync(1500)
    queue.enqueue(1, { owned_quantity: 5 })
    await vi.advanceTimersByTimeAsync(1500)
    expect(save).toHaveBeenCalledTimes(1)
    expect(queue.getSnapshot().drafts[1].owned_quantity).toBe(5)
    acknowledge({ id: 1, owned_quantity: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenLastCalledWith(1, { owned_quantity: 5 })
    expect(save).toHaveBeenCalledTimes(2)
    expect(queue.getSnapshot().pending).toBe(0)
  })

  it('flushes pending edits immediately when leaving the page', async () => {
    const save = vi.fn(async (id, updates) => ({ id, ...updates }))
    const queue = createEntrySaveQueue({ save })
    queue.enqueue(1, { owned_quantity: 3 })
    expect(await queue.flush()).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('retains failed edits for retry without repeatedly writing them automatically', async () => {
    const error = new Error('offline')
    const onError = vi.fn()
    const save = vi.fn().mockRejectedValueOnce(error).mockImplementation(async (id, updates) => ({ id, ...updates }))
    const queue = createEntrySaveQueue({ save, onError })
    queue.enqueue(1, { owned_quantity: 3 })
    await vi.advanceTimersByTimeAsync(1500)
    expect(queue.getSnapshot().failed).toBe(1)
    expect(queue.getSnapshot().drafts[1].owned_quantity).toBe(3)
    await vi.advanceTimersByTimeAsync(10000)
    expect(save).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(error)
    expect(await queue.flush()).toBe(true)
    expect(queue.getSnapshot().pending).toBe(0)
  })

  it('refreshes dependent totals only once when several rows finish together', async () => {
    const onIdle = vi.fn()
    const queue = createEntrySaveQueue({ save: async (id, updates) => ({ id, ...updates }), onIdle })
    queue.enqueue(1, { owned_quantity: 2 })
    queue.enqueue(2, { owned_quantity: 3 })
    await queue.flush()
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('does not send a newer revision when its final value is already acknowledged', async () => {
    let acknowledge
    const save = vi.fn(() => new Promise(resolve => { acknowledge = resolve }))
    const queue = createEntrySaveQueue({ save })
    queue.enqueue(1, { owned_quantity: 2 })
    await vi.advanceTimersByTimeAsync(1500)
    queue.enqueue(1, { owned_quantity: 3 })
    queue.enqueue(1, { owned_quantity: 2 })
    acknowledge({ id: 1, owned_quantity: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(save).toHaveBeenCalledTimes(1)
    expect(queue.getSnapshot().pending).toBe(0)
  })
})
