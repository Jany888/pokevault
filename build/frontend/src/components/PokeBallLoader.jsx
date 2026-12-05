import PokeBallIcon from './ui/PokeBallIcon'

export default function PokeBallLoader({ size = 32, className = '', label = 'Loading…', decorative = false }) {
  return <span role={decorative ? undefined : 'status'} aria-label={decorative ? undefined : label} aria-hidden={decorative || undefined} className={`inline-flex shrink-0 items-center justify-center ${className}`}>
    <PokeBallIcon className="pokeball-loader shrink-0" style={{ width: size, height: size }} />
  </span>
}
