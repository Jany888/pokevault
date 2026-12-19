import { useNavigate, useLocation } from 'react-router-dom'

export default function TabNav({ tabs }) {
  const navigate = useNavigate()
  const location = useLocation()

  return (
    <div className="relative mb-4 border-b border-border">
      <div
        className="flex overflow-x-auto scrollbar-none pr-6"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {tabs.map((tab) => {
          const active = tab.active ?? (location.pathname === tab.to || (!tab.exact && location.pathname.startsWith(`${tab.to}/`)))
          return (
            <button
              key={tab.to}
              onClick={() => navigate(tab.to)}
              className={`flex items-center gap-1.5 px-3.5 py-2.5 text-xs sm:px-4 sm:text-sm font-semibold whitespace-nowrap transition-colors border-b-2 flex-shrink-0 ${
                active
                  ? 'border-brand-red text-brand-red'
                  : 'border-transparent text-text-muted hover:text-text-primary'
              }`}
            >
              {tab.icon && <tab.icon size={14} />}
              {tab.label}
              {tab.badge !== undefined && tab.badge !== null && (
                <span className={`ml-0.5 rounded-full px-1.5 py-0.5 text-[10px] leading-none ${
                  active ? 'bg-brand-red text-brand-contrast' : 'bg-bg-elevated text-text-secondary'
                }`}>
                  {tab.badge}
                </span>
              )}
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
