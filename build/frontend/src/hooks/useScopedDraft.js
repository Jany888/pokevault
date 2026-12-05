import { useRef, useState } from 'react'

/** Preserve unsaved form values while browsing records inside the same dialog. */
export function useScopedDraft(scope, initialValue) {
  const values = useRef(new Map())
  if (!values.current.has(scope)) values.current.set(scope, typeof initialValue === 'function' ? initialValue() : initialValue)
  const [state, setState] = useState(() => ({ scope, value: values.current.get(scope) }))
  const value = state.scope === scope ? state.value : values.current.get(scope)
  const update = updater => {
    const next = typeof updater === 'function' ? updater(values.current.get(scope)) : updater
    values.current.set(scope, next)
    setState({ scope, value: next })
  }
  return [value, update]
}
