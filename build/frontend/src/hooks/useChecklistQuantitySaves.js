import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { getApiErrorMessage, saveChecklistEntry } from '../api/client'
import { createEntrySaveQueue } from '../utils/entrySaveQueue'
import { invalidateChecklistState } from '../utils/queryInvalidation'

export function useChecklistQuantitySaves(listId) {
  const queryClient = useQueryClient()
  const queue = useMemo(() => createEntrySaveQueue({
    save: (entryId, updates) => saveChecklistEntry(listId, entryId, updates),
    onSaved: (entryId, entry) => queryClient.setQueriesData({ queryKey: ['checklists'] }, previous => {
      if (previous?.list?.id !== listId || !Array.isArray(previous.entries)) return previous
      return { ...previous, entries: previous.entries.map(row => row.id === entryId ? { ...row, ...entry } : row) }
    }),
    onError: error => toast.error(getApiErrorMessage(error)),
    onIdle: () => { void invalidateChecklistState(queryClient) },
  }), [listId, queryClient])
  const state = useSyncExternalStore(queue.subscribe, queue.getSnapshot)
  useEffect(() => {
    const flush = () => { if (document.visibilityState === 'hidden') void queue.flush() }
    const protectUnsaved = event => {
      if (!queue.getSnapshot().pending) return
      void queue.flush()
      event.preventDefault()
      event.returnValue = ''
    }
    document.addEventListener('visibilitychange', flush)
    window.addEventListener('beforeunload', protectUnsaved)
    return () => {
      document.removeEventListener('visibilitychange', flush)
      window.removeEventListener('beforeunload', protectUnsaved)
      void queue.flush()
    }
  }, [queue])
  return { ...state, update: queue.enqueue, flush: queue.flush }
}
