/**
 * Unified segmented pill switcher for mutually exclusive modes or views
 * (e.g. Live Trade / History, 3D Book / 2D Flat, Front Cover / Spine).
 * Uses theme-contrast tokens so active pills stay legible across all 9 themes.
 */
export default function SegmentedControl({
  value,
  onChange,
  options = [],
  ariaLabel,
  mode = 'group',
  size = 'md',
  fullWidth = false,
  className = '',
}) {
  const isTablist = mode === 'tablist'
  const sizeClass = size === 'sm'
    ? 'min-h-8 px-2.5 py-1 text-xs'
    : 'min-h-9 px-3.5 py-1.5 text-xs sm:text-sm'

  return (
    <div
      role={isTablist ? 'tablist' : 'group'}
      aria-label={ariaLabel}
      className={`inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-border bg-bg-card p-1 ${fullWidth ? 'w-full' : ''} ${className}`.trim()}
    >
      {options.map(option => {
        const active = value === option.value
        const Icon = option.icon || null
        return (
          <button
            key={String(option.value)}
            type="button"
            role={isTablist ? 'tab' : undefined}
            aria-selected={isTablist ? active : undefined}
            aria-pressed={!isTablist ? active : undefined}
            disabled={Boolean(option.disabled)}
            onClick={() => onChange(option.value)}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${sizeClass} ${fullWidth ? 'flex-1' : ''} ${
              active
                ? 'bg-brand-red text-brand-contrast shadow-xs'
                : 'text-text-secondary hover:bg-bg-elevated/60 hover:text-text-primary'
            }`}
          >
            {Icon && <Icon size={size === 'sm' ? 13 : 15} className="shrink-0" aria-hidden="true" />}
            <span className="min-w-0 truncate">
              <span className="block truncate">{option.label}</span>
              {option.description && (
                <span className={`hidden text-[10px] font-medium sm:block ${active ? 'opacity-85' : 'text-text-muted'}`}>
                  {option.description}
                </span>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}
