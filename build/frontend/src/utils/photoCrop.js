/**
 * Pure geometry and canvas helpers for manual card photo cropping and rotation
 * before visual recognition. All processing stays 100% client-side in memory.
 */

export const CARD_ASPECT_RATIO = 63 / 88 // Standard Pokémon TCG card width / height (~0.7159)

export const FULL_PHOTO_CROP = Object.freeze({ x: 0, y: 0, width: 1, height: 1 })

export function normalizeRotation(degrees) {
  const numeric = Number(degrees) || 0
  const mod = ((Math.round(numeric / 90) * 90) % 360 + 360) % 360
  return mod
}

export function getRotatedDimensions(naturalWidth, naturalHeight, rotation = 0) {
  const w = Math.max(1, Number(naturalWidth) || 1)
  const h = Math.max(1, Number(naturalHeight) || 1)
  const rot = normalizeRotation(rotation)
  if (rot === 90 || rot === 270) {
    return { width: h, height: w }
  }
  return { width: w, height: h }
}

export function clampCropRect(rect, { minSize = 0.12 } = {}) {
  const minW = Math.min(1, Math.max(0.05, minSize))
  const minH = Math.min(1, Math.max(0.05, minSize))
  let width = Math.min(1, Math.max(minW, Number(rect?.width) || minW))
  let height = Math.min(1, Math.max(minH, Number(rect?.height) || minH))
  let x = Math.min(1 - width, Math.max(0, Number(rect?.x) || 0))
  let y = Math.min(1 - height, Math.max(0, Number(rect?.y) || 0))
  // Guard floating-point rounding drift
  width = Math.min(1 - x, width)
  height = Math.min(1 - y, height)
  return { x, y, width, height }
}

/**
 * Centered 63:88 card crop inside an image of (imageWidth x imageHeight) pixels,
 * returned in normalized 0..1 coordinates.
 */
export function createDefaultCardCrop(imageWidth, imageHeight, fillFactor = 0.86) {
  const imgW = Math.max(1, Number(imageWidth) || 1)
  const imgH = Math.max(1, Number(imageHeight) || 1)
  const imgAspect = imgW / imgH
  const fill = Math.min(1, Math.max(0.2, fillFactor))

  let normW
  let normH
  if (imgAspect > CARD_ASPECT_RATIO) {
    // Wider than a card: constrain by height
    normH = fill
    normW = (normH * imgH * CARD_ASPECT_RATIO) / imgW
  } else {
    // Taller or narrower than a card: constrain by width
    normW = fill
    normH = (normW * imgW / CARD_ASPECT_RATIO) / imgH
  }
  return clampCropRect({
    x: (1 - normW) / 2,
    y: (1 - normH) / 2,
    width: normW,
    height: normH,
  })
}

export function moveCropRect(startRect, dx, dy) {
  const w = Math.min(1, Math.max(0.05, Number(startRect.width) || 0.5))
  const h = Math.min(1, Math.max(0.05, Number(startRect.height) || 0.5))
  const x = Math.min(1 - w, Math.max(0, (Number(startRect.x) || 0) + dx))
  const y = Math.min(1 - h, Math.max(0, (Number(startRect.y) || 0) + dy))
  return { x, y, width: w, height: h }
}

/**
 * Resize a normalized crop rectangle from one of its four corners ('nw', 'ne', 'se', 'sw'),
 * optionally locking the aspect ratio to CARD_ASPECT_RATIO given containerAspect (imgW / imgH).
 */
export function resizeCropRect(
  startRect,
  handle,
  dx,
  dy,
  { lockAspect = true, containerAspect = 1, minSize = 0.12 } = {},
) {
  const left0 = startRect.x
  const top0 = startRect.y
  const right0 = startRect.x + startRect.width
  const bottom0 = startRect.y + startRect.height

  let left = left0
  let right = right0
  let top = top0
  let bottom = bottom0

  if (handle.includes('w')) left = Math.min(right0 - minSize, Math.max(0, left0 + dx))
  if (handle.includes('e')) right = Math.max(left0 + minSize, Math.min(1, right0 + dx))
  if (handle.includes('n')) top = Math.min(bottom0 - minSize, Math.max(0, top0 + dy))
  if (handle.includes('s')) bottom = Math.max(top0 + minSize, Math.min(1, bottom0 + dy))

  let width = right - left
  let height = bottom - top

  if (lockAspect && containerAspect > 0) {
    // In normalized coords: (width * imgW) / (height * imgH) = CARD_ASPECT_RATIO
    // => width / height = CARD_ASPECT_RATIO / containerAspect
    const normRatio = CARD_ASPECT_RATIO / containerAspect
    if (Math.abs(dx) >= Math.abs(dy)) {
      height = width / normRatio
    } else {
      width = height * normRatio
    }

    // Clamp to available space anchored at the opposite corner
    const maxW = handle.includes('w') ? right0 : 1 - left0
    const maxH = handle.includes('n') ? bottom0 : 1 - top0
    if (width > maxW) {
      width = maxW
      height = width / normRatio
    }
    if (height > maxH) {
      height = maxH
      width = height * normRatio
    }
    if (width < minSize) {
      width = minSize
      height = width / normRatio
    }
    if (height < minSize) {
      height = minSize
      width = height * normRatio
    }

    left = handle.includes('w') ? right0 - width : left0
    top = handle.includes('n') ? bottom0 - height : top0
  }

  return clampCropRect({ x: left, y: top, width, height }, { minSize })
}

/**
 * Render the rotated and cropped card photo into a browser-side JPEG File.
 */
export async function renderCroppedRotatedFile(
  imageElement,
  {
    rotation = 0,
    crop = FULL_PHOTO_CROP,
    fileName = 'cropped-card.jpg',
    maxDimension = 1400,
    quality = 0.92,
  } = {},
) {
  const natW = imageElement.naturalWidth || imageElement.width
  const natH = imageElement.naturalHeight || imageElement.height
  if (!natW || !natH) {
    throw new Error('Image has not finished loading')
  }
  const rot = normalizeRotation(rotation)
  const rotated = getRotatedDimensions(natW, natH, rot)

  // Step 1: draw rotated full image
  const rotCanvas = document.createElement('canvas')
  rotCanvas.width = rotated.width
  rotCanvas.height = rotated.height
  const rotCtx = rotCanvas.getContext('2d')
  rotCtx.save()
  rotCtx.translate(rotated.width / 2, rotated.height / 2)
  rotCtx.rotate((rot * Math.PI) / 180)
  rotCtx.drawImage(imageElement, -natW / 2, -natH / 2, natW, natH)
  rotCtx.restore()

  // Step 2: extract clamped crop region and cap output dimension
  const safeCrop = clampCropRect(crop, { minSize: 0.05 })
  const sx = Math.round(safeCrop.x * rotated.width)
  const sy = Math.round(safeCrop.y * rotated.height)
  const sw = Math.max(1, Math.round(safeCrop.width * rotated.width))
  const sh = Math.max(1, Math.round(safeCrop.height * rotated.height))

  const scale = Math.min(1, maxDimension / Math.max(sw, sh))
  const outW = Math.max(1, Math.round(sw * scale))
  const outH = Math.max(1, Math.round(sh * scale))

  const outCanvas = document.createElement('canvas')
  outCanvas.width = outW
  outCanvas.height = outH
  const outCtx = outCanvas.getContext('2d')
  outCtx.imageSmoothingEnabled = true
  outCtx.imageSmoothingQuality = 'high'
  outCtx.drawImage(rotCanvas, sx, sy, sw, sh, 0, 0, outW, outH)

  const blob = await new Promise((resolve, reject) => {
    outCanvas.toBlob(
      result => (result ? resolve(result) : reject(new Error('Could not encode cropped photo'))),
      'image/jpeg',
      quality,
    )
  })
  const baseName = String(fileName || 'card').replace(/\.[^.]+$/, '') || 'card'
  return new File([blob], `${baseName}-cropped.jpg`, { type: 'image/jpeg' })
}
