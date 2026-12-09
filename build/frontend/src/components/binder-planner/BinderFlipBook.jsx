import { useMemo, useState } from 'react'
import { Check, HelpCircle, Image as ImageIcon, Pencil, Trash2 } from 'lucide-react'
import {
  artworkTileImageStyle,
  buildOccupancyMap,
  cellKey,
  totalSpreads,
} from '../../utils/binderPlannerGrid'

function PocketPage({
  pageNumber,
  planner,
  occupancy,
  ownershipByKey,
  showOwnership,
  readOnly,
  pendingPlacement,
  onDropAt,
  onSlotClick,
  onRemovePlacement,
  onEditArtwork,
  onDragStartPlacement,
}) {
  const [hoverCell, setHoverCell] = useState(null)
  const { cols, rows, inside_color: insideColor } = planner

  return (
    <div
      className="flex h-full w-full flex-col"
      style={{ backgroundColor: insideColor || '#0f172a' }}
      data-binder-page={pageNumber}
    >
      <div
        className="binder-pocket-grid flex-1"
        style={{
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
        }}
      >
        {Array.from({ length: rows }).map((_, row) =>
          Array.from({ length: cols }).map((__, col) => {
            const key = cellKey(pageNumber, row, col)
            const entry = occupancy.get(key)
            const placement = entry?.placement || null
            const isCard = placement?.type === 'card'
            const isArtwork = placement?.type === 'artwork'
            const isAnchor = isArtwork && entry.tileRow === 0 && entry.tileCol === 0
            const ownedInfo = isCard ? ownershipByKey.get(placement.card_ref?.item_key) : null
            const isOwned = Boolean(ownedInfo?.owned)
            const isDropHighlight = hoverCell === key

            return (
              <div
                key={key}
                data-slot={key}
                draggable={!readOnly && Boolean(placement)}
                onDragStart={event => {
                  if (readOnly || !placement) return
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('application/x-pokevault-binder', JSON.stringify({ kind: 'placement', placement }))
                  onDragStartPlacement?.(placement)
                }}
                onDragOver={event => {
                  if (readOnly) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  if (hoverCell !== key) setHoverCell(key)
                }}
                onDragLeave={() => {
                  if (hoverCell === key) setHoverCell(null)
                }}
                onDrop={event => {
                  if (readOnly) return
                  event.preventDefault()
                  setHoverCell(null)
                  onDropAt?.(event, { page: pageNumber, row, col })
                }}
                onClick={() => {
                  if (readOnly) return
                  onSlotClick?.({ page: pageNumber, row, col }, placement)
                }}
                className={[
                  'binder-pocket group',
                  placement ? 'binder-pocket--filled' : '',
                  isDropHighlight ? 'binder-pocket--drop-target' : '',
                  showOwnership && isCard && (isOwned ? 'binder-pocket--owned' : 'binder-pocket--missing'),
                  !readOnly && (pendingPlacement || placement) ? 'cursor-pointer' : '',
                ].filter(Boolean).join(' ')}
                title={
                  isCard
                    ? `${placement.card_ref?.name || 'Card'}${placement.card_ref?.number ? ` #${placement.card_ref.number}` : ''}`
                    : isArtwork
                      ? `Artwork (${placement.span_cols}×${placement.span_rows}${placement.span_spread ? ' · 2-page spread' : ''})`
                      : `Page ${pageNumber} · Row ${row + 1}, Col ${col + 1}`
                }
              >
                {isCard && (
                  <>
                    <img
                      src={ownedInfo?.image || placement.card_ref?.image || '/pokeball.svg'}
                      alt={placement.card_ref?.name || 'Card'}
                      loading="lazy"
                      decoding="async"
                      className={[
                        'h-full w-full object-cover transition-opacity',
                        placement.card_ref?.is_placeholder ? 'bg-black/40 object-contain p-2' : '',
                        showOwnership && !isOwned ? 'opacity-45 grayscale-[35%]' : '',
                      ].filter(Boolean).join(' ')}
                    />
                    {placement.card_ref?.is_placeholder && (
                      <span className="pointer-events-none absolute inset-x-1 bottom-1 truncate rounded bg-black/75 px-1 py-0.5 text-center text-[9px] font-semibold text-white">
                        {placement.card_ref.name}
                      </span>
                    )}
                    {showOwnership && (
                      <span
                        aria-label={isOwned ? `${placement.card_ref?.name || 'Card'} owned` : `${placement.card_ref?.name || 'Card'} missing`}
                        className={`pointer-events-none absolute right-1 top-1 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9px] font-black shadow ${
                          isOwned ? 'bg-green text-black' : 'bg-yellow text-black'
                        }`}
                      >
                        {isOwned ? <Check size={10} strokeWidth={3} aria-hidden="true" /> : <HelpCircle size={10} strokeWidth={2.5} aria-hidden="true" />}
                        {isOwned ? 'In' : 'Missing'}
                      </span>
                    )}
                  </>
                )}

                {isArtwork && (
                  <div className="relative h-full w-full overflow-hidden">
                    <img
                      src={`/api/binder-planner/artworks/${encodeURIComponent(placement.artwork_id)}/image`}
                      alt="Binder artwork"
                      loading="lazy"
                      decoding="async"
                      style={artworkTileImageStyle(placement, entry.tileRow, entry.tileCol)}
                    />
                  </div>
                )}

                {!placement && (
                  <div className="pointer-events-none flex h-full w-full items-center justify-center text-[10px] font-mono text-white/20">
                    {row + 1},{col + 1}
                  </div>
                )}

                {!readOnly && placement && (isCard || isAnchor) && (
                  <div className="absolute left-1 top-1 z-10 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    {isArtwork && (
                      <button
                        type="button"
                        aria-label="Edit artwork framing"
                        onClick={event => {
                          event.stopPropagation()
                          onEditArtwork?.(placement)
                        }}
                        className="grid size-6 place-items-center rounded-md bg-black/80 text-white hover:bg-brand-red"
                      >
                        <Pencil size={11} aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={isCard ? `Remove ${placement.card_ref?.name || 'card'} from slot` : 'Remove artwork from binder'}
                      onClick={event => {
                        event.stopPropagation()
                        onRemovePlacement?.(placement.id)
                      }}
                      className="grid size-6 place-items-center rounded-md bg-black/80 text-white hover:bg-brand-red"
                    >
                      <Trash2 size={11} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
      <div className="flex items-center justify-between px-3 pb-1.5 text-[10px] font-semibold text-white/60">
        <span>Page {pageNumber}</span>
        <span>{cols}×{rows}</span>
      </div>
    </div>
  )
}

export default function BinderFlipBook({
  planner,
  spreadIndex,
  onChangeSpread,
  ownershipByKey,
  showOwnership,
  readOnly,
  fullscreen,
  pendingPlacement,
  onDropAt,
  onSlotClick,
  onRemovePlacement,
  onEditArtwork,
  onDragStartPlacement,
}) {
  const { cols, rows, pages, outer_color: outerColor, inside_color: insideColor } = planner
  const sheetCount = Math.floor(pages / 2) + 2
  const maxSpread = totalSpreads(pages) - 1

  const occupancy = useMemo(
    () => buildOccupancyMap(planner.placements, cols, rows, pages),
    [planner.placements, cols, rows, pages],
  )

  // Render a window of sheets around the active spread so 64-page binders flip at 60fps.
  const visibleSheets = useMemo(() => {
    const start = Math.max(0, spreadIndex - 2)
    const end = Math.min(sheetCount - 1, spreadIndex + 2)
    const list = []
    for (let i = start; i <= end; i++) list.push(i)
    return list
  }, [spreadIndex, sheetCount])

  const bookStateClass =
    spreadIndex <= 0
      ? 'binder-book--closed-front'
      : spreadIndex >= maxSpread
        ? 'binder-book--closed-back'
        : ''

  return (
    <div className="binder-book-stage" data-testid="binder-flipbook">
      <div className={`binder-book ${fullscreen ? 'binder-book--fullscreen' : ''} ${bookStateClass}`}>
        {spreadIndex > 0 && spreadIndex < maxSpread && <div className="binder-spine-ring" aria-hidden="true" />}
        {visibleSheets.map(sheetIndex => {
          const isFlipped = sheetIndex < spreadIndex
          // Right-stack sheets descend in z-index; flipped left-stack sheets ascend.
          const zIndex = isFlipped ? 10 + sheetIndex : 500 - sheetIndex

          const isFrontCover = sheetIndex === 0
          const isBackCover = sheetIndex === sheetCount - 1
          const frontPageNum = !isFrontCover && !isBackCover ? sheetIndex * 2 - 1 : null
          const backPageNum = !isFrontCover && !isBackCover ? sheetIndex * 2 : null

          return (
            <div
              key={sheetIndex}
              className={`binder-sheet ${isFlipped ? 'binder-sheet--flipped' : ''}`}
              style={{ zIndex }}
            >
              {/* Front face (visible on right side before flipping) */}
              <div className="binder-face binder-face--front">
                {isFrontCover ? (
                  <button
                    type="button"
                    onClick={() => onChangeSpread(1)}
                    className="binder-cover-face flex h-full w-full flex-col gap-3 text-white transition-opacity hover:opacity-95"
                    style={{ backgroundColor: outerColor || '#1e293b' }}
                  >
                    <span className="rounded-full border border-white/25 bg-black/25 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.2em]">
                      {cols}×{rows} · {cols * rows * pages} Pockets
                    </span>
                    <h2 className="max-w-xs break-words text-2xl font-black tracking-tight sm:text-3xl">{planner.name}</h2>
                    <p className="text-xs text-white/75">Click to open binder (Page 1 on right)</p>
                  </button>
                ) : isBackCover ? (
                  <div
                    className="binder-cover-face flex h-full w-full flex-col gap-2 text-white/75"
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
                ) : (
                  <PocketPage
                    pageNumber={frontPageNum}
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
                  />
                )}
              </div>

              {/* Back face (visible on left side after flipping) */}
              <div className="binder-face binder-face--back">
                {isFrontCover ? (
                  <div
                    className="binder-cover-face flex h-full w-full flex-col gap-2 text-white/75"
                    style={{ backgroundColor: insideColor || '#0f172a' }}
                  >
                    <p className="text-xs font-semibold uppercase tracking-[0.18em]">Inside Front Cover</p>
                    <p className="max-w-xs text-[11px] text-white/60">
                      Page 1 starts on the right. Flip forward for double-page spreads.
                    </p>
                    <button
                      type="button"
                      onClick={() => onChangeSpread(0)}
                      className="mt-2 rounded-lg border border-white/20 bg-black/25 px-3 py-1.5 text-xs font-semibold text-white hover:bg-black/40"
                    >
                      Close cover
                    </button>
                  </div>
                ) : isBackCover ? (
                  <button
                    type="button"
                    onClick={() => onChangeSpread(maxSpread - 1)}
                    className="binder-cover-face flex h-full w-full flex-col gap-2 text-white transition-opacity hover:opacity-95"
                    style={{ backgroundColor: outerColor || '#1e293b' }}
                  >
                    <h3 className="text-xl font-black">{planner.name}</h3>
                    <p className="text-xs text-white/75">Back cover · Click to reopen</p>
                  </button>
                ) : (
                  <PocketPage
                    pageNumber={backPageNum}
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
                  />
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
