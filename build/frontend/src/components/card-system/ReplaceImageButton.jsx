import { ImagePlus } from 'lucide-react'

export default function ReplaceImageButton({ label = 'Replace card image', className = '', onClick, disabled = false }) {
  return <button type="button" className={`btn-ghost card-icon-button ${className}`} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
    <ImagePlus size={16} aria-hidden="true" />
  </button>
}
