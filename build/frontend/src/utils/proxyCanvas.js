import { PROXY_PLACEHOLDER_URL, proxyLabels } from './proxyCards'

/** Decode through a blob so unavailable-artwork redirects never print a card back. */
export async function loadProxyImage(url, signal) {
  signal?.throwIfAborted()
  if (!url) throw new Error('No card image')
  if (url.startsWith('data:image/')) {
    return await new Promise((resolve, reject) => {
      const image = new Image()
      const stop = () => { image.src = ''; reject(new DOMException('Cancelled', 'AbortError')) }
      signal?.addEventListener('abort', stop, { once: true })
      const finish = (error) => {
        signal?.removeEventListener('abort', stop)
        error ? reject(error) : resolve(image)
      }
      image.onload = () => finish()
      image.onerror = () => finish(new Error('Could not decode image'))
      image.src = url
    })
  }
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, 20000)
  let objectUrl
  try {
    const response = await fetch(url, { signal: controller.signal, credentials: 'same-origin' })
    if (!response.ok || /\/cardback\.(jpg|png)(?:\?|$)/i.test(response.url)
      || !response.headers.get('content-type')?.startsWith('image/')) throw new Error('Card image unavailable')
    objectUrl = URL.createObjectURL(await response.blob())
    return await new Promise((resolve, reject) => {
      const image = new Image()
      const stop = () => { image.src = ''; reject(new DOMException('Cancelled', 'AbortError')) }
      controller.signal.addEventListener('abort', stop, { once: true })
      const finish = (error) => {
        controller.signal.removeEventListener('abort', stop)
        error ? reject(error) : resolve(image)
      }
      image.onload = () => finish()
      image.onerror = () => finish(new Error('Could not decode image'))
      if (controller.signal.aborted) stop()
      else image.src = objectUrl
    })
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}

function text(ctx, value, x, y, width, { size = 3, weight = 'normal', color = '#222', align = 'center', lines = 1 } = {}) {
  ctx.font = `${weight} ${size}px system-ui, sans-serif`
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.textBaseline = 'top'
  const characters = Array.from(String(value).replace(/\s+/g, ' ').trim())
  let line = ''
  let row = 0
  for (let i = 0; i < characters.length; i++) {
    const next = line + characters[i]
    if (ctx.measureText(next).width > width && line) {
      if (row === lines - 1) {
        while (line && ctx.measureText(`${line}…`).width > width) line = Array.from(line).slice(0, -1).join('')
        ctx.fillText(`${line}…`, x, y + row * size * 1.25)
        return
      }
      ctx.fillText(line, x, y + row * size * 1.25)
      row++
      line = characters[i]
    } else line = next
  }
  ctx.fillText(line, x, y + row * size * 1.25)
}

function contain(ctx, image, x, y, width, height) {
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight)
  const w = image.naturalWidth * scale
  const h = image.naturalHeight * scale
  ctx.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h)
}

function cover(ctx, image, x, y, width, height) {
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight)
  const w = image.naturalWidth * scale
  const h = image.naturalHeight * scale
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, width, height)
  ctx.clip()
  ctx.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h)
  ctx.restore()
}

function roundedRectPath(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + width, y, x + width, y + height, r)
  ctx.arcTo(x + width, y + height, x, y + height, r)
  ctx.arcTo(x, y + height, x, y, r)
  ctx.arcTo(x, y, x + width, y, r)
  ctx.closePath()
}

/** Load the bundled card back for optional double-sided proxy back sheets. */
export async function loadCardBackImage(signal) {
  signal?.throwIfAborted()
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, 20000)
  let objectUrl
  try {
    const response = await fetch('/cardback.jpg', { signal: controller.signal, credentials: 'same-origin' })
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw new Error('Card back unavailable')
    objectUrl = URL.createObjectURL(await response.blob())
    return await new Promise((resolve, reject) => {
      const image = new Image()
      const stop = () => { image.src = ''; reject(new DOMException('Cancelled', 'AbortError')) }
      controller.signal.addEventListener('abort', stop, { once: true })
      const finish = error => {
        controller.signal.removeEventListener('abort', stop)
        error ? reject(error) : resolve(image)
      }
      image.onload = () => finish()
      image.onerror = () => finish(new Error('Could not decode card back'))
      if (controller.signal.aborted) stop()
      else image.src = objectUrl
    })
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}

/** Canvas text uses local Unicode fonts for Japanese/Korean/custom card labels. */
export function drawProxy(canvas, entry, layout, image, artwork = 'minimal', options = {}) {
  const { width, height } = layout
  const tone = options.tone || 'normal'
  const cutGuides = options.cutGuides || layout.cutGuides || 'dashed'
  const fullLayout = options.fullLayout || 'edge'
  const showOverlayPill = options.showOverlayPill !== false
  const showProxyTag = options.showProxyTag !== false
  const isGrayscale = tone === 'grayscale' || tone === 'grayscale_faded'
  const isFaded = tone === 'faded' || tone === 'grayscale_faded'
  canvas.width = Math.round(width * 12) // Approximately 305 dpi at physical print size.
  canvas.height = Math.round(height * 12)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Your browser could not create a print preview')
  ctx.scale(canvas.width / width, canvas.height / height)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  const labels = proxyLabels(entry)
  if (artwork === 'full' && fullLayout === 'edge') {
    ctx.save()
    if (isGrayscale && 'filter' in ctx) ctx.filter = 'grayscale(100%)'
    if (isFaded) ctx.globalAlpha = 0.6
    cover(ctx, image, 0, 0, width, height)
    ctx.restore()
    if (showOverlayPill) {
      const pillParts = [labels.variant, labels.number, showProxyTag ? 'PROXY' : ''].filter(Boolean)
      const pillLabel = pillParts.join(' · ')
      if (pillLabel) {
        const pillX = 3
        const pillW = width - 6
        const pillH = 5.4
        const pillY = height - pillH - 2.6
        ctx.save()
        roundedRectPath(ctx, pillX, pillY, pillW, pillH, pillH / 2)
        ctx.fillStyle = 'rgba(15, 15, 20, 0.78)'
        ctx.fill()
        ctx.restore()
        text(ctx, pillLabel, width / 2, pillY + 1.55, pillW - 4, { size: 2.15, weight: 'bold', color: '#ffffff' })
      }
    } else if (showProxyTag) {
      const tagW = 14
      const tagH = 4.4
      const tagX = (width - tagW) / 2
      const tagY = height - tagH - 2.4
      ctx.save()
      roundedRectPath(ctx, tagX, tagY, tagW, tagH, tagH / 2)
      ctx.fillStyle = 'rgba(15, 15, 20, 0.72)'
      ctx.fill()
      ctx.restore()
      text(ctx, 'PROXY', width / 2, tagY + 1.25, tagW - 2, { size: 1.9, weight: 'bold', color: '#ffffff' })
    }
  } else if (artwork === 'full') {
    ctx.save()
    if (isGrayscale && 'filter' in ctx) ctx.filter = 'grayscale(100%)'
    if (isFaded) ctx.globalAlpha = 0.6
    contain(ctx, image, 1.5, 1.5, width - 3, height - 12)
    ctx.restore()
    text(ctx, `${labels.number} · ${labels.language}`, width / 2, height - 10, width - 6, { size: 2.2 })
    text(ctx, labels.variant, width / 2, height - 7, width - 6, { size: 2.2 })
    if (showProxyTag) text(ctx, 'PROXY', width / 2, height - 3.5, width - 10, { size: 1.8, color: '#777' })
  } else {
    ctx.strokeStyle = '#111'
    ctx.lineWidth = 0.4
    ctx.strokeRect(2, 2, width - 4, height - 4)
    text(ctx, labels.name, width / 2, 7, width - 12, { weight: 'bold', size: 3.2, lines: 2 })
    text(ctx, labels.set, width / 2, 17, width - 12, { size: 2.5, color: '#555', lines: 2 })
    ctx.save()
    if (isGrayscale && 'filter' in ctx) ctx.filter = 'grayscale(100%)'
    if (isFaded) ctx.globalAlpha = 0.6
    contain(ctx, image, 10, 26, width - 20, height - 51)
    ctx.restore()
    text(ctx, labels.number, 5, height - 17, width - 17, { size: 2.8, align: 'left' })
    text(ctx, labels.language, width - 5, height - 17, 8, { size: 2.2, align: 'right', color: '#555' })
    text(ctx, labels.variant, width / 2, height - 12, width - 10, { size: 2.5, weight: 'bold', lines: 2 })
    if (showProxyTag) text(ctx, 'PROXY', width / 2, height - 3.5, width - 10, { size: 1.8, color: '#777' })
  }
  if (cutGuides !== 'crop') {
    ctx.strokeStyle = '#777'
    ctx.lineWidth = 0.2
    ctx.setLineDash([1, 1])
    ctx.strokeRect(0.1, 0.1, width - 0.2, height - 0.2)
    ctx.setLineDash([])
  }
  return canvas
}

export function drawCardBack(canvas, layout, image, options = {}) {
  const { width, height } = layout
  const tone = options.tone || 'normal'
  const isGrayscale = tone === 'grayscale' || tone === 'grayscale_faded'
  canvas.width = Math.round(width * 12)
  canvas.height = Math.round(height * 12)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Your browser could not create a card back')
  ctx.scale(canvas.width / width, canvas.height / height)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  ctx.save()
  if (isGrayscale && 'filter' in ctx) ctx.filter = 'grayscale(100%)'
  contain(ctx, image, 0, 0, width, height)
  ctx.restore()
  return canvas
}

export async function proxyArtwork(entry, artwork, signal, cache) {
  const load = (url) => {
    if (!cache) return loadProxyImage(url, signal)
    if (!cache.has(url)) cache.set(url, loadProxyImage(url, signal))
    const result = cache.get(url)
    // Reuse scans across variants/copies without retaining a whole set of decoded images.
    while (cache.size > 5) {
      const oldest = [...cache.keys()].find(key => key !== PROXY_PLACEHOLDER_URL)
      cache.delete(oldest)
    }
    return result
  }
  const cardImageUrl = artwork === 'full' ? proxyLabels(entry).imageUrl : null
  // Pokédex entries without a preferred card go straight to their Pokémon artwork.
  if (cardImageUrl) {
    try {
      return { image: await load(cardImageUrl), fallback: false }
    } catch (error) {
      signal?.throwIfAborted()
      // A failed/absent scan still gets a useful, explicitly reported minimal proxy.
    }
  }
  if (entry.placeholder_image_url) {
    try {
      return { image: await load(entry.placeholder_image_url), fallback: artwork === 'full' }
    } catch {
      signal?.throwIfAborted()
    }
  }
  return { image: await load(PROXY_PLACEHOLDER_URL), fallback: artwork === 'full' }
}
