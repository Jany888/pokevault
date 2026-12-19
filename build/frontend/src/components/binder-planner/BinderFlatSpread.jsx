import { useEffect, useMemo, useState } from 'react'
import { Image as ImageIcon } from 'lucide-react'
import { buildOccupancyMap, spreadPages, totalSpreads } from '../../utils/binderPlannerGrid'
import { PocketPage } from './BinderFlipBook'

const defaultResolveArtworkUrl = id => (
  id ? `/api/binder-planner/artworks/${encodeURIComponent(id)}/image` : null
)

/**
 * 2D flat spread view for Binder Planner — shares PocketPage and exact prop
 * contract with BinderFlipBook so users can toggle seamlessly between 3D and 2D.
 */
export default function BinderFlatSpread({
  planner,
  spreadIndex,
  onChangeSpread,
  ownershipByKey = new Map(),
  showOwnership = false,
  readOnly = false,
  fullscreen = false,
  pendingPlacement = null,
  onDropAt,
  onSlotClick,
  onRemovePlacement,
  onEditArtwork,
  onDragStartPlacement,
  resolveArtworkUrl = defaultResolveArtworkUrl,
}) {
  const { cols, rows, pages, outer_color: outerColor, inside_color: insideColor } = planner
  const maxSpread = totalSpreads(pages) - 1
  const spread = spreadPages(spreadIndex, pages)
  const [mobilePageSide, setMobilePageSide] = useState('left')

  useEffect(() => {
    setMobilePageSide(spread.left ? 'left' : 'right')
  }, [spreadIndex, spread.left, spread.right])

  const hasBothPages = Boolean(spread.left && spread.right)

  const occupancy = useMemo(
    () => buildOccupancyMap(planner.placements || [], cols, rows, pages),
    [planner.placements, cols, rows, pages],
  )

  const pageAspect = `${(cols * 68) / (rows * 97)}`
  const coverUrl = planner.cover_artwork_id ? resolveArtworkUrl(planner.cover_artwork_id) : null

  return (
    <div
      className={`flex h-full w-full items-center justify-center overflow-auto p-3 sm:p-5 ${fullscreen ? 'min-h-[360px]' : ''}`}
      data-testid="binder-flat-spread"
    >
      {spread.kind === 'front-cover' ? (
        <button
          type="button"
          onClick={() => onChangeSpread(1)}
          aria-label={`Open ${planner.name} front cover`}
          className="relative flex max-h-full w-full max-w-[380px] flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl border border-white/15 p-6 text-center text-white shadow-2xl transition-opacity hover:opacity-95"
          style={{ backgroundColor: outerColor || '#1e293b', aspectRatio: pageAspect }}
        >
          {coverUrl && (
            <img
              src={coverUrl}
              alt={`${planner.name} front cover`}
              className="pointer-events-none absolute inset-0 h-full w-full object-cover"
            />
          )}
          {(!coverUrl || planner.show_cover_title !== false) && (
            <div className={`relative z-10 flex flex-col items-center gap-2.5 rounded-2xl px-5 py-4 ${coverUrl ? 'bg-black/55 backdrop-blur-[2px]' : ''}`}>
              <span className="rounded-full border border-white/25 bg-black/25 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.2em]">
                {cols}×{rows} · {cols * rows * pages} Pockets
              </span>
              <h2 className="max-w-xs break-words text-2xl font-black tracking-tight">{planner.name}</h2>
              <p className="text-xs text-white/75">Click to open binder (2D flat spread)</p>
            </div>
          )}
        </button>
      ) : spread.kind === 'back-cover' ? (
        <button
          type="button"
          onClick={() => onChangeSpread(maxSpread - 1)}
          className="flex max-h-full w-full max-w-[380px] flex-col items-center justify-center gap-2 rounded-2xl border border-white/15 p-6 text-center text-white shadow-2xl transition-opacity hover:opacity-95"
          style={{ backgroundColor: outerColor || '#1e293b', aspectRatio: pageAspect }}
        >
          <h3 className="text-xl font-black">{planner.name}</h3>
          <p className="text-xs text-white/75">Back cover · Click to reopen</p>
        </button>
      ) : (
        <div className="flex h-full max-h-full w-full max-w-5xl flex-col items-center gap-2.5">
          {hasBothPages && (
            <div className="inline-flex shrink-0 items-center rounded-lg border border-border bg-bg-card p-0.5 md:hidden" role="group" aria-label="Mobile spread page view">
              <button
                type="button"
                aria-pressed={mobilePageSide === 'left'}
                onClick={() => setMobilePageSide('left')}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  mobilePageSide === 'left' ? 'bg-brand-red text-brand-contrast' : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                Page {spread.left}
              </button>
              <button
                type="button"
                aria-pressed={mobilePageSide === 'right'}
                onClick={() => setMobilePageSide('right')}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  mobilePageSide === 'right' ? 'bg-brand-red text-brand-contrast' : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                Page {spread.right}
              </button>
              <button
                type="button"
                aria-pressed={mobilePageSide === 'both'}
                onClick={() => setMobilePageSide('both')}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  mobilePageSide === 'both' ? 'bg-brand-red text-brand-contrast' : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                Both
              </button>
            </div>
          )}

          <div className="grid min-h-0 flex-1 w-full grid-cols-1 items-center gap-3 md:grid-cols-2 md:gap-4">
          {/* Left Page / Inside Front Cover */}
          <div
            className={`mx-auto flex h-full max-h-full w-full max-w-[460px] flex-col overflow-hidden rounded-xl border border-white/15 shadow-lg ${
              !spread.left
                ? 'hidden md:flex'
                : hasBothPages && mobilePageSide === 'right'
                  ? 'hidden md:flex'
                  : ''
            }`}
            style={{ aspectRatio: pageAspect }}
          >
            {spread.left ? (
              <PocketPage
                pageNumber={spread.left}
                planner={planner}
                occupancy={occupancy}
                ownershipByKey={ownershipByKey}
                showOwnership={showOwnership}
                readOnly={readOnly}
                pendingPlacement={pendingPlacement}
                onDropAt={onDropAt}
                onSlotClick={onSlotClick}
                onRemovePlacement={onRemovePlacement}
                onEditArtwork={onEditArtwork}
                onDragStartPlacement={onDragStartPlacement}
                resolveArtworkUrl={resolveArtworkUrl}
              />
            ) : (
              <div
                className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center text-white/75"
                style={{ backgroundColor: insideColor || '#0f172a' }}
              >
                <p className="text-xs font-semibold uppercase tracking-[0.18em]">Inside Front Cover</p>
                <p className="max-w-xs text-[11px] text-white/60">
                  Page 1 starts on the right. Advance to edit double-page spreads.
                </p>
                <button
                  type="button"
                  onClick={() => onChangeSpread(0)}
                  className="mt-2 rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 text-xs font-semibold text-white hover:bg-black/40"
                >
                  Close cover
                </button>
              </div>
            )}
          </div>

          {/* Right Page / Inside Back Cover */}
          <div
            className={`mx-auto flex h-full max-h-full w-full max-w-[460px] flex-col overflow-hidden rounded-xl border border-white/15 shadow-lg ${
              !spread.right
                ? 'hidden md:flex'
                : hasBothPages && mobilePageSide === 'left'
                  ? 'hidden md:flex'
                  : ''
            }`}
            style={{ aspectRatio: pageAspect }}
          >
            {spread.right ? (
              <PocketPage
                pageNumber={spread.right}
                planner={planner}
                occupancy={occupancy}
                ownershipByKey={ownershipByKey}
                showOwnership={showOwnership}
                readOnly={readOnly}
                pendingPlacement={pendingPlacement}
                onDropAt={onDropAt}
                onSlotClick={onSlotClick}
                onRemovePlacement={onRemovePlacement}
                onEditArtwork={onEditArtwork}
                onDragStartPlacement={onDragStartPlacement}
                resolveArtworkUrl={resolveArtworkUrl}
              />
            ) : (
              <div
                className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center text-white/75"
                style={{ backgroundColor: insideColor || '#0f172a' }}
              >
                <ImageIcon size={24} className="opacity-40" aria-hidden="true" />
                <p className="text-xs font-semibold uppercase tracking-[0.18em]">Inside Back Cover</p>
                <button
                  type="button"
                  onClick={() => onChangeSpread(maxSpread)}
                  className="mt-2 rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 text-xs font-semibold text-white hover:bg-black/40"
                >
                  Close binder
                </button>
              </div>
            )}
          </div>
          </div>
        </div>
      )}
    </div>
  )
}
