import { useState } from 'react'

/**
 * Deterministic front-cover artwork + Official Collection Logo + optional title
 * renderer shared across 3D BinderFlipBook, 2D BinderFlatSpread, and live
 * BinderCoverStudio previews. Matches renderBinderCoverCanvas() pixel-for-pixel.
 */
export default function BinderCoverVisual({
  planner,
  resolveArtworkUrl,
  interactiveTarget = null,
  subtitle = 'Click to open binder',
}) {
  const [imgRatio, setImgRatio] = useState(null)

  const cols = Math.max(1, Number(planner?.cols) || 3)
  const rows = Math.max(1, Number(planner?.rows) || 3)
  const pages = Math.max(2, Number(planner?.pages) || 40)
  const coverRatio = (cols * 68) / (rows * 97)

  const coverUrl = planner?.cover_artwork_id ? resolveArtworkUrl?.(planner.cover_artwork_id) : null
  const coverZoom = Math.max(0.2, Math.min(5, Number(planner?.cover_zoom ?? 1)))
  const coverOffsetX = Math.max(-100, Math.min(100, Number(planner?.cover_offset_x ?? 0)))
  const coverOffsetY = Math.max(-100, Math.min(100, Number(planner?.cover_offset_y ?? 0)))

  const logoUrl = planner?.cover_logo_url || null
  const logoSize = Math.max(10, Math.min(100, Number(planner?.cover_logo_size ?? 55)))
  const logoX = Math.max(-50, Math.min(50, Number(planner?.cover_logo_x ?? 0)))
  const logoY = Math.max(-50, Math.min(50, Number(planner?.cover_logo_y ?? 0)))

  const hasCoverVisual = Boolean(coverUrl || logoUrl)
  const showTitle = !hasCoverVisual || planner?.show_cover_title !== false

  const resolvedRatio = imgRatio || coverRatio
  const baseWidthPct = resolvedRatio >= coverRatio ? (resolvedRatio / coverRatio) * 100 : 100
  const baseHeightPct = resolvedRatio >= coverRatio ? 100 : (coverRatio / resolvedRatio) * 100

  return (
    <>
      {coverUrl && (
        <img
          src={coverUrl}
          alt={`${planner?.name || 'Binder'} front cover`}
          draggable={false}
          onLoad={event => {
            const el = event.currentTarget
            if (el.naturalWidth > 0 && el.naturalHeight > 0) {
              setImgRatio(el.naturalWidth / el.naturalHeight)
            }
          }}
          className={`pointer-events-none absolute max-w-none select-none ${
            interactiveTarget === 'artwork' ? 'ring-1 ring-white/30' : ''
          }`}
          style={{
            left: `${50 + coverOffsetX}%`,
            top: `${50 + coverOffsetY}%`,
            width: `${baseWidthPct}%`,
            height: `${baseHeightPct}%`,
            transform: `translate(-50%, -50%) scale(${coverZoom})`,
            transformOrigin: 'center center',
          }}
        />
      )}

      {logoUrl && (
        <img
          src={logoUrl}
          alt="Collection logo overlay"
          draggable={false}
          className={`pointer-events-none absolute z-[5] h-auto max-h-[82%] select-none object-contain drop-shadow-[0_4px_14px_rgba(0,0,0,0.55)] ${
            interactiveTarget === 'logo' ? 'rounded ring-2 ring-brand-red/75 ring-offset-2 ring-offset-black/20' : ''
          }`}
          style={{
            left: `${50 + logoX}%`,
            top: `${50 + logoY}%`,
            width: `${logoSize}%`,
            transform: 'translate(-50%, -50%)',
          }}
        />
      )}

      {showTitle && (
        <div
          className={`relative z-10 flex flex-col items-center gap-2.5 rounded-2xl px-5 py-4 ${
            hasCoverVisual ? 'bg-black/55 backdrop-blur-[2px]' : ''
          }`}
        >
          <span className="rounded-full border border-white/25 bg-black/25 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.2em]">
            {cols}×{rows} · {cols * rows * pages} Pockets
          </span>
          <h2 className="max-w-xs break-words text-2xl font-black tracking-tight sm:text-3xl">
            {planner?.name || 'Binder'}
          </h2>
          {subtitle && <p className="text-xs text-white/75">{subtitle}</p>}
        </div>
      )}
    </>
  )
}
