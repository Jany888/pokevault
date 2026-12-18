import { Link } from 'react-router-dom'
import { Lock } from 'lucide-react'

export default function PublicToolDisabledNotice({ title, description = 'This public tool is currently disabled by the administrator.' }) {
  return (
    <div className="mx-auto max-w-xl px-4 py-12 text-center">
      <div className="rounded-2xl border border-border bg-bg-card p-6 space-y-3">
        <span className="mx-auto grid size-11 place-items-center rounded-2xl border border-border bg-bg-elevated text-text-muted">
          <Lock size={20} aria-hidden="true" />
        </span>
        <h1 className="text-lg font-extrabold text-text-primary">{title}</h1>
        <p className="text-sm text-text-secondary">{description}</p>
        <div className="pt-1">
          <Link to="/" className="btn-secondary inline-flex text-xs">
            Back to Home
          </Link>
        </div>
      </div>
    </div>
  )
}
