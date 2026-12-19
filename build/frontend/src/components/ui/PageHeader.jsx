/**
 * Unified top page header across PokeVault views and public tools.
 * Keeps title scale, optional icon/badge, description, and right-aligned
 * action controls visually consistent on mobile and desktop.
 */
export default function PageHeader({
  icon: Icon = null,
  iconClassName = 'text-brand-red',
  eyebrow = null,
  title,
  subtitle = null,
  badge = null,
  back = null,
  actions = null,
  divider = false,
  className = '',
}) {
  return (
    <header
      className={`flex flex-wrap items-start justify-between gap-3 ${divider ? 'border-b border-border pb-4' : ''} ${className}`.trim()}
    >
      <div className="min-w-0 flex-1 space-y-1">
        {back && <div className="mb-1.5">{back}</div>}
        {eyebrow && (
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-text-muted">
            {eyebrow}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="flex min-w-0 items-center gap-2 text-xl font-black tracking-tight text-text-primary sm:text-2xl">
            {Icon && <Icon size={22} className={`shrink-0 ${iconClassName}`} aria-hidden="true" />}
            <span className="min-w-0 break-words">{title}</span>
          </h1>
          {badge}
        </div>
        {subtitle && (
          <p className="max-w-3xl text-xs leading-relaxed text-text-secondary sm:text-sm">
            {subtitle}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
          {actions}
        </div>
      )}
    </header>
  )
}
