import PokeBallLoader from '../PokeBallLoader'

export default function LoadingIndicator({ children, label = 'Loading…', className = '', compact = false }) {
  return <PokeBallLoader size={compact ? 20 : 32} label={typeof children === 'string' ? children : label} className={`${compact ? '' : 'py-6'} ${className}`} />
}
