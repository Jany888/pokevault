/**
 * Unified section tab bar supporting two consistent layouts:
 * - variant="underline": horizontally scrollable strip with mobile right-edge fade (Settings, detail pages)
 * - variant="grid": equal-width panel header tabs (Logo Generator, Proxy Generator)
 */
export default function SectionTabs({
  value,
  onChange,
  tabs = [],
  ariaLabel,
  variant = 'underline',
  mode = 'group',
  className = '',
}) {
  const isTablist = mode === 'tablist'

  if (variant === 'grid') {
    const gridCols = tabs.length <= 2
      ? 'grid-cols-2'
      : tabs.length === 3
        ? 'grid-cols-3'
        : 'grid-cols-2 sm:grid-cols-4'
    return (
      <div
        role={isTablist ? 'tablist' : 'group'}
        aria-label={ariaLabel}
        className={`grid border-b border-border bg-bg-elevated/30 ${gridCols} ${className}`.trim()}
      >
        {tabs.map(tab => {
          const active = value === tab.value
          const Icon = tab.icon || null
          return (
            <button
              key={String(tab.value)}
              type="button"
              role={isTablist ? 'tab' : undefined}
              aria-selected={isTablist ? active : undefined}
              aria-pressed={!isTablist ? active : undefined}
              disabled={Boolean(tab.disabled)}
              onClick={() => onChange(tab.value)}
              className={`flex min-h-10 items-center justify-center gap-1.5 border-b-2 px-2 py-2 text-xs font-bold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                active
                  ? 'border-brand-red bg-bg-card text-brand-red'
                  : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
            >
              {Icon && <Icon size={14} className="shrink-0" aria-hidden="true" />}
              <span className="truncate">{tab.label}</span>
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div className={`relative border-b border-border ${className}`.trim()}>
      <div
        role={isTablist ? 'tablist' : 'group'}
        aria-label={ariaLabel}
        className="flex overflow-x-auto no-scrollbar pr-6"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {tabs.map(tab => {
          const active = value === tab.value
          const Icon = tab.icon || null
          return (
            <button
              key={String(tab.value)}
              type="button"
              role={isTablist ? 'tab' : undefined}
              aria-selected={isTablist ? active : undefined}
              aria-pressed={!isTablist ? active : undefined}
              disabled={Boolean(tab.disabled)}
              onClick={() => onChange(tab.value)}
              className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold whitespace-nowrap transition-colors sm:text-sm disabled:cursor-not-allowed disabled:opacity-50 ${
                active
                  ? 'border-brand-red text-brand-red'
                  : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
            >
              {Icon && <Icon size={14} className="shrink-0" aria-hidden="true" />}
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-bg to-transparent sm:hidden"
      />
    </div>
  )
}
