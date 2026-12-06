import { useSyncExternalStore } from 'react'
import { demoState, changed, getDemoRevision, subscribeDemo } from './demo-api.mjs'
let cachedThemes

export function useTheme() {
  useSyncExternalStore(subscribeDemo, getDemoRevision, getDemoRevision)
  const themes = typeof document === 'undefined' ? [] : (cachedThemes ||= JSON.parse(document.getElementById('reference-data').textContent).themes)
  return { theme: demoState.settings.theme || 'default', themes, setTheme(theme) { demoState.settings.theme = theme; changed(); window.dispatchEvent(new CustomEvent('reference-set-style', { detail: theme })) } }
}
