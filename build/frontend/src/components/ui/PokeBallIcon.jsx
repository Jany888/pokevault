/** Shared artwork for the floating Home button and loading indicators. */
export default function PokeBallIcon({ className = '', style }) {
  return <svg viewBox="0 0 48 48" fill="none" className={className} style={style} aria-hidden="true">
    <circle cx="24" cy="24" r="23" fill="#e3000b" />
    <path d="M1 24a23 23 0 0 0 46 0Z" fill="#f5f5f5" />
    <path d="M1 24h46" stroke="#111" strokeWidth="2" />
    <circle cx="24" cy="24" r="23" stroke="#111" strokeWidth="2" />
    <circle cx="24" cy="24" r="8" fill="white" stroke="#111" strokeWidth="2" />
    <circle cx="24" cy="24" r="3" fill="#d1d5db" />
  </svg>
}
