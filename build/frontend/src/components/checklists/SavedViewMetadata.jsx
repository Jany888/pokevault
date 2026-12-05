import { ShieldCheck, Users } from 'lucide-react'

export default function SavedViewMetadata({ view, admin = false }) {
  const creator = view.creator_type
  const Icon = creator === 'admin' ? ShieldCheck : Users
  const timestamp = view.created_at ? new Date(view.created_at) : null
  const hasDate = timestamp && Number.isFinite(timestamp.getTime())
  return <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-xs" aria-label="View information">
    {['admin', 'public'].includes(creator) && <span className={`${creator === 'admin' ? 'badge-yellow' : 'badge-blue'} inline-flex max-w-full items-center gap-1.5`}>
      <Icon size={13} className="shrink-0" aria-hidden="true" /> Created by {creator === 'admin' ? 'Admin' : 'Public'}
    </span>}
    {admin && <span className="min-w-0 text-text-muted" aria-label="View creation date">
      {hasDate ? <>Created <time dateTime={view.created_at}>{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)}</time></> : 'Creation date unavailable'}
    </span>}
  </div>
}
