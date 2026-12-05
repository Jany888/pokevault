import { useState } from 'react'
import LoadingIndicator from './LoadingIndicator'

/** Keep the existing image dimensions while indicating real network/decoding waits. */
export default function LoadingImage({ src, alt, className = '', onError, onLoad, ...props }) {
  const [finished, setFinished] = useState(null)
  const loaded = finished === src
  return <span className="relative block min-w-0">
    <img draggable={false} {...props} ref={element => { if (element?.complete && element.naturalWidth > 0 && finished !== src) setFinished(src) }} src={src} alt={alt} className={className}
      onLoad={event => { setFinished(src); onLoad?.(event) }} onError={event => { setFinished(src); onError?.(event) }} />
    {!loaded && <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded bg-bg/35"><LoadingIndicator compact>Loading image…</LoadingIndicator></span>}
  </span>
}
