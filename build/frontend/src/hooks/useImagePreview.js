import { useCallback, useState } from 'react'

export function useImagePreview() {
  const [preview, setPreview] = useState(null)
  const closePreview = useCallback(() => setPreview(null), [])
  return { preview, showPreview: setPreview, closePreview }
}
