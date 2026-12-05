import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { deleteSavedView, getSavedViews, logFeatureEvent, saveSavedView } from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { normalizeSavedDefinition } from '../utils/savedViews'

const KEY = 'pokevault-saved-views-v1'
const EVENT = 'pokevault-saved-views-changed'
function read() {
  try { const value = JSON.parse(sessionStorage.getItem(KEY) || '[]'); return Array.isArray(value) ? value : [] } catch { return [] }
}

export function useSavedViews() {
  const { user } = useAuth()
  const admin = user?.role === 'admin'
  const client = useQueryClient()
  const [guestViews, setGuestViews] = useState(read)
  const key = ['saved-views', user?.id || 'guest']
  const query = useQuery({ queryKey: key, queryFn: getSavedViews, refetchInterval: 30000 })
  useEffect(() => {
    const update = () => setGuestViews(read())
    window.addEventListener(EVENT, update)
    return () => window.removeEventListener(EVENT, update)
  }, [])
  const write = views => {
    // If storage is blocked, leave the previous session state intact and report it.
    sessionStorage.setItem(KEY, JSON.stringify(views))
    setGuestViews(views); window.dispatchEvent(new Event(EVENT))
  }
  return {
    admin, views: admin ? (query.data || []).map(view => ({ ...view, creator_type: 'admin' })) : guestViews.map(view => ({ ...view, creator_type: 'public' })),
    publishedViews: admin ? [] : (query.isError ? [] : query.data || []).map(view => ({ ...view, read_only: true })),
    loading: query.isPending, error: query.isError, retry: query.refetch,
    save: async view => {
      if (!admin && view.read_only) throw new Error('Import this published view before editing it')
      view = { ...view, name: view.name.trim(), definition: normalizeSavedDefinition(view.definition) }
      let result
      if (admin) {
        result = await saveSavedView(view)
        await client.invalidateQueries({ queryKey: key })
      } else {
        const current = read()
        if (!view.id && current.length >= 100) throw new Error('You can save up to 100 views in this session')
        const previous = current.find(item => item.id === view.id)
        result = { ...view, id: view.id || crypto.randomUUID(), creator_type: 'public',
          created_at: previous ? previous.created_at ?? null : new Date().toISOString(), revision: (view.revision || 0) + 1 }
        write([...current.filter(item => item.id !== result.id), result])
      }
      logFeatureEvent('saved-views', 'changed')
      return result
    },
    remove: async view => {
      if (!admin && view.read_only) throw new Error('Published views can only be deleted by the administrator')
      if (admin) { await deleteSavedView(view); await client.invalidateQueries({ queryKey: key }) }
      else write(read().filter(item => item.id !== view.id))
      logFeatureEvent('saved-views', 'changed')
    },
  }
}
