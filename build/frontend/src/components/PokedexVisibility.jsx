import { Link, Outlet } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff } from 'lucide-react'
import toast from 'react-hot-toast'
import { getApiErrorMessage, getPokedexVisibility, setPokedexVisibility } from '../api/client'
import { useAuth } from '../contexts/AuthContext'

export function usePokedexVisibility() {
  return useQuery({ queryKey: ['pokedex-visibility'], queryFn: getPokedexVisibility, refetchInterval: 15000, staleTime: 10000 })
}

export function PokedexAccess() {
  const { user } = useAuth()
  const visibility = usePokedexVisibility()
  if (user?.role === 'admin') return <Outlet />
  if (visibility.isPending) return <p role="status" className="py-12 text-center text-text-muted">Loading Pokédex…</p>
  if (visibility.isError || !visibility.data?.is_public) return <div className="space-y-4 py-8"><h1 className="text-2xl font-bold">Pokédex</h1><p role="alert" className="text-text-muted">This Pokédex is not currently published.</p><Link className="btn-ghost inline-flex" to="/">Back to Home</Link></div>
  return <Outlet />
}

export function PokedexVisibilityButton({ compact = false }) {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const visibility = usePokedexVisibility()
  const mutation = useMutation({ mutationFn: () => setPokedexVisibility(!visibility.data?.is_public),
    onSuccess: async data => { queryClient.setQueryData(['pokedex-visibility'], data); await queryClient.invalidateQueries({ queryKey: ['checklists'] }) },
    onError: error => toast.error(getApiErrorMessage(error)) })
  if (user?.role !== 'admin') return null
  const published = Boolean(visibility.data?.is_public)
  const label = published ? 'Hide Pokédex from guests' : 'Show Pokédex to guests'
  return <button type="button" className={`btn-ghost ${compact ? 'p-2' : ''} ${published ? 'text-green' : 'text-red-500'}`} aria-label={label} title={label} aria-pressed={published} disabled={visibility.isPending || visibility.isError || mutation.isPending} onClick={() => mutation.mutate()}>
    {published ? <Eye size={16} className="text-green" /> : <EyeOff size={16} className="text-red-500" />}{!compact && <span>{published ? 'Visible to guests' : 'Hidden from guests'}</span>}
  </button>
}
