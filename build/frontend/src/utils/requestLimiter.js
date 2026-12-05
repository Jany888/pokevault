/** Bound background tile requests without preventing the main list from loading. */
export function createRequestLimiter(concurrency = 2) {
  let active = 0
  const queue = []
  const drain = () => {
    while (active < concurrency && queue.length) {
      const { operation, signal, resolve, reject } = queue.shift()
      if (signal?.aborted) { reject(new DOMException('Request cancelled', 'AbortError')); continue }
      active += 1
      Promise.resolve().then(operation).then(resolve, reject).finally(() => { active -= 1; drain() })
    }
  }
  return (operation, signal) => new Promise((resolve, reject) => { queue.push({ operation, signal, resolve, reject }); drain() })
}
