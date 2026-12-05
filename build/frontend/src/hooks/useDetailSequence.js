import { useEffect, useState } from 'react'

/** Freeze the visible order on opening; refresh the selected entry's live data. */
export function useDetailSequence(rows, identity = row => String(row.id), scope = null) {
  const [sequence, setSequence] = useState(null)
  useEffect(() => { setSequence(null) }, [scope])
  const open = row => {
    const index = rows.findIndex(item => identity(item) === identity(row))
    setSequence({ rows: index < 0 ? [row] : [...rows], index: Math.max(0, index) })
  }
  const original = sequence?.rows[sequence.index]
  const selected = original ? rows.find(row => identity(row) === identity(original)) || original : null
  const move = delta => setSequence(previous => previous && ({ ...previous, index: Math.max(0, Math.min(previous.rows.length - 1, previous.index + delta)) }))
  return {
    selected, open, close: () => setSequence(null),
    navigation: sequence ? { index: sequence.index, total: sequence.rows.length,
      previous: sequence.index > 0 ? () => move(-1) : null,
      next: sequence.index < sequence.rows.length - 1 ? () => move(1) : null } : null,
  }
}
