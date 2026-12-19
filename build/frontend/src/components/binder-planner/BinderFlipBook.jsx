import { useMemo, useRef, useState } from 'react'
import { Check, HelpCircle, Image as ImageIcon, Pencil, Trash2 } from 'lucide-react'
import {
  artworkTileLayoutStyles,
  buildOccupancyMap,
  cellKey,
  totalSpreads,
} from '../../utils/binderPlannerGrid'

const defaultResolveArtworkUrl = id => (
  id ? `/api/binder-planner/artworks/${encodeURIComponent(id)}/image` : null
)

export function PocketPage({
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
  resolveArtworkUrl = defaultResolveArtworkUrl,
}) {
  const [hoverCell, setHoverCell] = useState(null)
  const [measuredArtRatios, setMeasuredArtRatios] = useState({})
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
            const isPlaceholder = Boolean(ownedInfo ? ownedInfo.is_placeholder : placement?.card_ref?.is_placeholder)
            const isOwned = !isPlaceholder && Boolean(ownedInfo?.owned)
            const isHiddenVariant = Boolean(ownedInfo?.is_hidden)
            const displayVariantName = ownedInfo?.variant_name || placement?.card_ref?.variant_name || null
            const isDropHighlight = hoverCell === key
            const isSelected = Boolean(placement?.id && pendingPlacement?.id === placement.id)

            return (
              <div key={key} className="binder-pocket-cell">
                <div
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
                    isDropHighlight || isSelected ? 'binder-pocket--drop-target' : '',
                    showOwnership && isCard && (isOwned ? 'binder-pocket--owned' : 'binder-pocket--missing'),
                    !readOnly && (pendingPlacement || placement) ? 'cursor-pointer' : '',
                  ].filter(Boolean).join(' ')}
                  title={
                    isCard
                      ? `${placement.card_ref?.name || 'Card'}${placement.card_ref?.number ? ` #${placement.card_ref.number}` : ''}${displayVariantName ? ` · ${displayVariantName}` : ''}${isHiddenVariant ? ' (Hidden in Collection)' : ''}`
                      : isArtwork
                        ? `Artwork (${placement.span_cols}×${placement.span_rows}${placement.span_spread ? ' · 2-page spread' : ''})`
                        : `Page ${pageNumber} · Row ${row + 1}, Col ${col + 1}`
                  }
                >
                  {isCard && (
                    <>
                      <div className="binder-pocket-card" data-pocket-card>
                        <img
                          src={ownedInfo?.image || placement.card_ref?.image || '/pokeball.svg'}
                          alt={placement.card_ref?.name || 'Card'}
                          loading="lazy"
                          decoding="async"
                          className={[
                            'h-full w-full object-contain transition-opacity',
                            isPlaceholder ? 'bg-black/40 p-2' : '',
                            showOwnership && !isOwned ? 'opacity-45 grayscale-[35%]' : '',
                            isHiddenVariant ? 'opacity-75' : '',
                          ].filter(Boolean).join(' ')}
                        />
                        {isPlaceholder && (
                          <span className="pointer-events-none absolute inset-x-1 bottom-1 truncate rounded bg-black/75 px-1 py-0.5 text-center text-[9px] font-semibold text-white">
                            {placement.card_ref.name}
                          </span>
                        )}
                      </div>
                      {isHiddenVariant && (
                        <span
                          aria-label={`${placement.card_ref?.name || 'Card'} hidden in collection`}
                          className="pointer-events-none absolute bottom-1 left-1 rounded bg-black/75 px-1.5 py-0.5 text-[9px] font-semibold text-white/85 shadow"
                        >
                          Hidden
                        </span>
                      )}
                      {showOwnership && (
                        <span
                          aria-label={isOwned ? `${placement.card_ref?.name || 'Card'} owned` : `${placement.card_ref?.name || 'Card'} missing`}
                          className={`pointer-events-none absolute right-1 top-1 inline-flex items-center gap-0.5 rounded-full font-black text-black shadow ${
                            isOwned ? 'bg-green p-1' : 'bg-yellow px-1.5 py-0.5 text-[9px]'
                          }`}
                        >
                          {isOwned ? (
                            <Check size={10} strokeWidth={3} aria-hidden="true" />
                          ) : (
                            <>
                              <HelpCircle size={10} strokeWidth={2.5} aria-hidden="true" />
                              Missing
                            </>
                          )}
                        </span>
                      )}
                    </>
                  )}

                  {isArtwork && (() => {
                    const artLayout = artworkTileLayoutStyles(
                      placement,
                      entry.tileRow,
                      entry.tileCol,
                      measuredArtRatios[placement.artwork_id],
                    )
                    return (
                      <div className="binder-pocket-card bg-slate-950" data-pocket-artwork>
                        <div style={artLayout.stageStyle}>
                          <div style={artLayout.transformStyle}>
                            <img
                              src={resolveArtworkUrl(placement.artwork_id) || ''}
                              alt="Binder artwork"
                              loading="lazy"
                              decoding="async"
                              style={artLayout.imageStyle}
                              onLoad={event => {
                                const img = event.currentTarget
                                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                                  const ratio = img.naturalWidth / img.naturalHeight
                                  setMeasuredArtRatios(prev => (
                                    prev[placement.artwork_id] === ratio ? prev : { ...prev, [placement.artwork_id]: ratio }
                                  ))
                                }
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    )
                  })()}

                  {!placement && (
                    <div className="pointer-events-none flex h-full w-full items-center justify-center text-[10px] font-mono text-white/20">
                      {row + 1},{col + 1}
                    </div>
                  )}

                  {!readOnly && placement && (isCard || isAnchor) && (
                    <div className="pointer-events-none absolute left-1 top-1 z-10 hidden gap-1 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 sm:flex">
                      {isArtwork && (
                        <button
                          type="button"
                          aria-label="Edit artwork framing"
                          onClick={event => {
                            event.stopPropagation()
                            onEditArtwork?.(placement)
                          }}
                          className="grid size-6 place-items-center rounded-md bg-black/80 text-white hover:bg-brand-red hover:text-brand-contrast"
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
                        className="grid size-6 place-items-center rounded-md bg-black/80 text-white hover:bg-brand-red hover:text-brand-contrast"
                      >
                        <Trash2 size={11} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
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
  resolveArtworkUrl = defaultResolveArtworkUrl,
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

  // Horizontal mouse drag / touch swipe on the flipbook flips pages without interfering with card drag-and-drop.
  const swipeRef = useRef(null)
  const suppressClickRef = useRef(false)
  const [draggingFlip, setDraggingFlip] = useState(false)

  const handlePointerDown = event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const target = event.target
    if (target?.closest?.('input, textarea, select')) return
    // Let HTML5 drag-and-drop handle dragging filled cards/artworks when editing.
    if (!readOnly && target?.closest?.('[draggable="true"]')) return
    swipeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    }
  }

  const handlePointerMove = event => {
    const gesture = swipeRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const dx = event.clientX - gesture.startX
    const dy = event.clientY - gesture.startY
    if (!gesture.moved && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
      gesture.moved = true
      setDraggingFlip(true)
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      } catch {
        /* ignore synthetic pointer events without an active pointer */
      }
    }
  }

  const finishSwipe = (event, cancelled = false) => {
    const gesture = swipeRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    swipeRef.current = null
    setDraggingFlip(false)
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      /* ignore */
    }
    if (cancelled) return
    const dx = event.clientX - gesture.startX
    const dy = event.clientY - gesture.startY
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      suppressClickRef.current = true
      if (dx < 0 && spreadIndex < maxSpread) {
        onChangeSpread(spreadIndex + 1)
      } else if (dx > 0 && spreadIndex > 0) {
        onChangeSpread(spreadIndex - 1)
      }
      window.setTimeout(() => {
        suppressClickRef.current = false
      }, 0)
    }
  }

  const handleClickCapture = event => {
    if (suppressClickRef.current) {
      event.preventDefault()
      event.stopPropagation()
      suppressClickRef.current = false
    }
  }

  const bookAspect = ((2 * cols * 68 + 18) / (rows * 97 + 26)).toFixed(4)

  return (
    <div
      className={`binder-book-stage ${draggingFlip ? 'binder-book-stage--dragging' : ''}`}
      data-testid="binder-flipbook"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={event => finishSwipe(event, false)}
      onPointerCancel={event => finishSwipe(event, true)}
      onClickCapture={handleClickCapture}
    >
      <div
        className={`binder-book ${fullscreen ? 'binder-book--fullscreen' : ''} ${bookStateClass}`}
        style={{ '--book-aspect': bookAspect }}
      >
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
                    aria-label={`Open ${planner.name} front cover`}
                    className="binder-cover-face relative flex h-full w-full flex-col gap-3 overflow-hidden text-white transition-opacity hover:opacity-95"
                    style={{ backgroundColor: outerColor || '#1e293b' }}
                  >
                    {planner.cover_artwork_id && resolveArtworkUrl(planner.cover_artwork_id) && (
                      <img
                        src={resolveArtworkUrl(planner.cover_artwork_id)}
                        alt={`${planner.name} front cover`}
                        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                      />
                    )}
                    {(!planner.cover_artwork_id || planner.show_cover_title !== false) && (
                      <div
                        className={`relative z-10 flex flex-col items-center gap-3 rounded-2xl px-5 py-4 ${
                          planner.cover_artwork_id ? 'bg-black/50 backdrop-blur-[2px]' : ''
                        }`}
                      >
                        <span className="rounded-full border border-white/25 bg-black/25 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.2em]">
                          {cols}×{rows} · {cols * rows * pages} Pockets
                        </span>
                        <h2 className="max-w-xs break-words text-2xl font-black tracking-tight sm:text-3xl">{planner.name}</h2>
                        <p className="text-xs text-white/75">Click or drag to open binder (Page 1 on right)</p>
                      </div>
                    )}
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
                    resolveArtworkUrl={resolveArtworkUrl}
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
                    resolveArtworkUrl={resolveArtworkUrl}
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
