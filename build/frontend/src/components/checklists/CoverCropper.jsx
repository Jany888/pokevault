import { useEffect, useRef, useState } from 'react'

export default function CoverCropper({ file, onReady }) {
  const [image, setImage] = useState(null)
  const [zoom, setZoom] = useState(1)
  const [position, setPosition] = useState({ x: .5, y: .5 })
  const [fit, setFit] = useState(false)
  const [error, setError] = useState('')
  const frame = useRef(null), drag = useRef(null)
  useEffect(() => {
    setZoom(1); setPosition({ x: .5, y: .5 }); setFit(false); setImage(null); setError(''); onReady(null)
    const url = URL.createObjectURL(file), img = new Image()
    img.onload = () => setImage(img)
    img.onerror = () => setError('This image could not be opened. Choose JPEG, PNG or WebP.')
    img.src = url
    return () => { img.onload = null; img.onerror = null; URL.revokeObjectURL(url) }
  }, [file])
  useEffect(() => {
    if (!image) return
    let active = true
    onReady(null)
    const canvas = document.createElement('canvas'), size = 1024
    canvas.width = size; canvas.height = size
    const context = canvas.getContext('2d')
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, size, size)
    const scale = (fit ? Math.min(size / image.width, size / image.height) : Math.max(size / image.width, size / image.height)) * zoom
    const width = image.width * scale, height = image.height * scale
    context.drawImage(image, (size - width) * position.x, (size - height) * position.y, width, height)
    canvas.toBlob(blob => { if (active && blob) onReady(new File([blob], 'collection-cover.jpg', { type: 'image/jpeg' })) }, 'image/jpeg', .9)
    return () => { active = false }
  }, [image, zoom, position, fit])
  const size = frame.current?.clientWidth || 256
  const scale = image ? (fit ? Math.min(size / image.width, size / image.height) : Math.max(size / image.width, size / image.height)) * zoom : 1
  const width = image ? image.width * scale : size, height = image ? image.height * scale : size
  return <div className="space-y-3" aria-label="Adjust collection image">
    <div ref={frame} className="relative mx-auto aspect-square w-64 max-w-full touch-none overflow-hidden rounded-xl border border-border bg-white" onPointerDown={event => {
      drag.current = { x: event.clientX, y: event.clientY, position }; event.currentTarget.setPointerCapture(event.pointerId)
    }} onPointerMove={event => {
      if (!drag.current) return
      setPosition({ x: Math.max(0, Math.min(1, drag.current.position.x + (event.clientX - drag.current.x) / (size - width || 1))), y: Math.max(0, Math.min(1, drag.current.position.y + (event.clientY - drag.current.y) / (size - height || 1))) })
    }} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}>
      {image && <img src={image.src} alt="Collection image preview" draggable={false} style={{ position: 'absolute', maxWidth: 'none', width, height, left: (size - width) * position.x, top: (size - height) * position.y }} />}
    </div>
    <p className="text-center text-xs text-text-muted">Drag to position the image. Only the square preview is saved.</p>
    <label className="block text-xs text-text-secondary">Zoom · {Math.round(zoom * 100)}%<input className="mt-2 w-full accent-brand-red" type="range" aria-label="Cover image zoom" min="1" max="4" step="0.01" value={zoom} onChange={event => setZoom(Number(event.target.value))} /></label>
    <div className="grid grid-cols-2 gap-3">{['x', 'y'].map(axis => <label key={axis} className="text-xs text-text-secondary">{axis === 'x' ? 'Horizontal position' : 'Vertical position'}<input className="mt-2 w-full accent-brand-red" type="range" aria-label={`Cover ${axis === 'x' ? 'horizontal' : 'vertical'} position`} min="0" max="1" step="0.01" value={position[axis]} onChange={event => setPosition(previous => ({ ...previous, [axis]: Number(event.target.value) }))} /></label>)}</div>
    <div className="flex flex-wrap gap-2"><button type="button" className="btn-ghost" aria-pressed={fit} onClick={() => { setFit(!fit); setZoom(1); setPosition({ x: .5, y: .5 }) }}>{fit ? 'Crop to fill' : 'Fit entire image'}</button><button type="button" className="btn-ghost" onClick={() => { setFit(false); setZoom(1); setPosition({ x: .5, y: .5 }) }}>Reset crop</button></div>
    {error && <p role="alert" className="text-sm text-brand-red">{error}</p>}
  </div>
}
