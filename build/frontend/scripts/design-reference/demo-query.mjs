import { card, demoLists, notifyDemo } from './demo-data.mjs'

// Legacy render-only adapter, not used by the interactive browser bundle.
// Current page/window demos use real React Query with demo-api.mjs in-memory APIs.
export function useQuery({ queryKey = [] }) {
  const data = queryKey.includes('list-targets') ? demoLists : queryKey.includes('card-options') || queryKey[0] === 'public-card-details' ? card : []
  return { data, isLoading: false, isFetching: false, isError: false, error: null, refetch: async () => ({ data }) }
}
export function useMutation() {
  return { isPending: false, isError: false, error: null, mutate: () => notifyDemo(), mutateAsync: async () => { notifyDemo(); return {} }, reset() {} }
}
export const useQueryClient = () => ({ invalidateQueries: async () => {}, cancelQueries: async () => {}, getQueryData: () => undefined, setQueryData() {} })
