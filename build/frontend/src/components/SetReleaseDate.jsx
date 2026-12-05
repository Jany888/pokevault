import { cardReleaseDate, formatReleaseDate, normalizeReleaseDate } from '../utils/releaseDates'

export default function SetReleaseDate({ card, releaseDate, className = '', compact = false }) {
  const date = card ? cardReleaseDate(card) : normalizeReleaseDate(releaseDate)
  return <span className={`block text-[10px] text-text-muted ${className}`} title={date ? `Released ${formatReleaseDate(date)}` : 'Release date unknown'}>
    {date ? <><span className={compact ? 'sr-only' : ''}>Released </span><time dateTime={date}>{formatReleaseDate(date)}</time></> : compact ? 'Date unknown' : 'Release date unknown'}
  </span>
}
