import { useAuth } from '../contexts/AuthContext'

export default function PokedexLoadError({ error, onRetry, busy = false }) {
  const { user } = useAuth()
  const status = error?.response?.status
  const config = error?.config
  const route = config?.url ? `${config.baseURL || ''}${config.url}` : '/api/pokedex'
  return <div role="alert" className="space-y-3 rounded-xl border border-brand-red/30 bg-brand-red/10 p-4 text-sm">
    <p className="font-semibold text-brand-red">The Pokédex could not be loaded. Please try again.</p>
    {user?.role === 'admin' && <p className="break-all text-xs text-text-secondary">{status ? `HTTP ${status}` : 'Connection error'} · {route}</p>}
    <button type="button" className="btn-ghost" disabled={busy} onClick={onRetry}>{busy ? 'Retrying…' : 'Try again'}</button>
  </div>
}
