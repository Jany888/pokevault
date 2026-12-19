import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ConfirmDialogProvider } from '../../src/contexts/ConfirmDialogContext'
import VariantPicker from '../../src/components/checklists/VariantPicker'
import PublicCardDetails from '../../src/components/checklists/PublicCardDetails'
import CataloguePicker from '../../src/components/checklists/CataloguePicker'
import UnifiedCardScanner from '../../src/components/UnifiedCardScanner'
import BinderPlannerView from '../../src/components/binder-planner/BinderPlannerView'
import ScanQueue from '../../src/pages/ScanQueue'
import { card, notifyDemo } from './demo-data.mjs'
import { setDemoRole } from './demo-context.mjs'
import { bindDemoQueryClient, demoState, updateDemoSettings } from './demo-api.mjs'
import { PagePreview } from './page-previews.jsx'
import { CombinedReference } from './combined-fixtures.jsx'
import { InteractivePrimitive, interactivePrimitiveIds } from './interactive-primitives.jsx'
import { Toaster } from 'react-hot-toast'

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false }, mutations: { retry: false } } })
bindDemoQueryClient(queryClient)
// Source UI preferences stay volatile in this offline file, never in the app's
// persisted settings/auth storage. Reloading the reference resets this adapter.
for (const name of ['localStorage', 'sessionStorage']) {
  const values = new Map()
  Object.defineProperty(window, name, { configurable: true, value: { getItem: key => values.get(String(key)) ?? null, setItem: (key, value) => values.set(String(key), String(value)), removeItem: key => values.delete(String(key)), clear: () => values.clear(), key: i => [...values.keys()][i] ?? null, get length() { return values.size } } })
}
// Only generated pixels are streamed. Neither method delegates to a real device.
if (navigator.mediaDevices) {
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 640; canvas.height = 480
    const context = canvas.getContext('2d')
    context.fillStyle = '#777'; context.fillRect(0, 0, 640, 480)
    context.fillStyle = '#f5c842'; context.fillRect(210, 50, 220, 360)
    context.fillStyle = '#333'; context.font = 'bold 26px sans-serif'; context.fillText('DEMO CARD', 234, 100)
    for (let y = 150; y < 350; y += 30) context.fillRect(230, y, 180, 10)
    return canvas.captureStream(10)
  } })
  Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { configurable: true, value: async () => [] })
}
document.addEventListener('click', event => {
  const control = event.target.closest('button,a')
  if (!control?.closest('[data-reference-interactive],.ref-full-page,[data-reference-live-window]')) return
  if (/^(Download|Export|Print|Import Backup|Restore Backup|Generate PDF)\b/i.test(control.textContent.trim()) || control.matches('a[href^="http"]')) { event.preventDefault(); event.stopPropagation(); notifyDemo('External operation disabled — preview only') }
}, true)
function Providers({ path = '/', children }) {
  return <QueryClientProvider client={queryClient}><ConfirmDialogProvider><MemoryRouter initialEntries={[path]}>{children}</MemoryRouter></ConfirmDialogProvider></QueryClientProvider>
}

function DemoWindows() {
  const [example, setExample] = useState(null)
  const [viewport, setViewport] = useState(() => document.body.dataset.previewViewport || 'desktop')
  useEffect(() => {
    const open = event => { setDemoRole(event.detail.role); if (event.detail.kind === 'scanner') updateDemoSettings({ scanner_enabled: 'true' }); setExample(event.detail) }
    const close = () => setExample(null)
    const changeViewport = event => setViewport(event.detail || 'desktop')
    const changeRole = event => {
      const overlay = document.querySelector('.ref-full-page')
      const height = overlay?.querySelector('.ref-role-page-content')?.scrollHeight || 0
      const top = overlay?.scrollTop || 0
      setExample(previous => previous ? { ...previous, role: event.detail, canvasMinHeight: Math.max(previous.canvasMinHeight || 0, height) } : null)
      requestAnimationFrame(() => { const current = document.querySelector('.ref-full-page'); if (current) current.scrollTop = top })
    }
    window.addEventListener('reference-open-window', open)
    window.addEventListener('reference-close-window', close)
    window.addEventListener('reference-role-changed', changeRole)
    window.addEventListener('reference-viewport-changed', changeViewport)
    document.body.dataset.referenceLiveReady = 'true'
    return () => { window.removeEventListener('reference-open-window', open); window.removeEventListener('reference-close-window', close); window.removeEventListener('reference-role-changed', changeRole); window.removeEventListener('reference-viewport-changed', changeViewport) }
  }, [])
  if (!example) return null
  const close = () => setExample(null)
  if (example.kind === 'page') return <div className="ref-full-page"><header><b>Interactive page preview · {example.role}</b><div className="ref-role-switch" role="group" aria-label="Page preview role"><button type="button" data-role="admin" aria-pressed={example.role === 'admin'}>Admin view</button><button type="button" data-role="guest" aria-pressed={example.role === 'guest'}>Guest view</button></div><div className="ref-viewport-switch" role="group" aria-label="Page preview viewport"><button type="button" data-viewport="desktop" aria-pressed={viewport === 'desktop'}>Desktop</button><button type="button" data-viewport="tablet" aria-pressed={viewport === 'tablet'}>768px</button><button type="button" data-viewport="phone" aria-pressed={viewport === 'phone'}>390px</button></div><button className="ref-mini-button" onClick={close}>Close page preview ×</button></header><Providers key={example.path} path={example.path}><PagePreview role={example.role} canvasMinHeight={example.canvasMinHeight} /></Providers></div>
  return <div data-reference-live-window={example.kind}>
    <Providers key={`${example.kind}-${example.role}`} path={example.kind === 'scan-queue' ? '/scans/7' : '/'}>
    {example.kind === 'binder-planner'
      ? <div className="fixed inset-0 z-50 flex flex-col bg-bg p-3 sm:p-5"><div className="mb-2 flex items-center justify-between"><b className="text-sm text-text-primary">Binder Planner preview · {example.role}</b><button type="button" className="btn-ghost text-xs" onClick={close}>Close preview ×</button></div><div className="min-h-0 flex-1 overflow-auto"><BinderPlannerView sourceKind="binder" sourceId="1" defaultTitle="Demo Binder" /></div></div>
      : example.role === 'guest'
      ? <PublicCardDetails key={`${example.kind}-guest`} card={card} onClose={close} />
      : example.kind === 'scan-queue' ? <Routes><Route path="/scans/:jobId" element={<ScanQueue />} /><Route path="*" element={<button className="btn-secondary" onClick={close}>Close batch preview</button>} /></Routes> : example.kind === 'scanner' ? <UnifiedCardScanner isOpen onClose={close} /> : example.kind === 'catalogue' ? <CataloguePicker listId={1} isOpen onClose={close} /> : <VariantPicker key={`${example.kind}-admin`} card={card} listId={1} variantsOnly={example.kind === 'variants'} onShowDetails={() => setExample({ ...example, kind: 'details' })} onClose={close} onAdded={() => {}} />}
    </Providers>
  </div>
}

class PreviewBoundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error) { console.error('Design reference window failed:', error) }
  render() { return this.state.failed ? <div className="ref-toast" data-reference-render-error role="alert">Preview could not render. Check the mapped source and fixture.</div> : this.props.children }
}

const roots = new Map()
const catalogueData = JSON.parse(document.getElementById('reference-data').textContent)
const EAGER_PAGE_IDS = new Set([
  'DS-VIEW-HOME',
  'DS-VIEW-BINDERS',
  'DS-VIEW-DECKS',
  'DS-VIEW-CUSTOM-ENTRIES',
  'DS-VIEW-SETTINGS',
  'DS-VIEW-COLLECTION',
])
let lazyObserver = null

function unmountPreviews(container) {
  if (lazyObserver) {
    lazyObserver.disconnect()
    lazyObserver = null
  }
  for (const [element, record] of roots) if (!element.isConnected || container?.contains(element)) { record.root.unmount(); roots.delete(element) }
}

function renderInteractiveElement(element, fixture, { compare = false } = {}) {
  const role = document.body.dataset.previewRole || 'admin'
  setDemoRole(role)
  demoState.settings.theme = document.documentElement.getAttribute('data-theme') || 'default'
  let record = roots.get(element)
  if (record && !compare) return
  if (!record) {
    record = { root: createRoot(element, { identifierPrefix: fixture.id.toLowerCase() + '-' }), canvasMinHeight: 0, scrollTop: 0 }
    roots.set(element, record)
  }
  const previousScroller = element.querySelector('.ref-page-content')
  if (compare && previousScroller) {
    record.canvasMinHeight = Math.max(record.canvasMinHeight, element.querySelector('.ref-role-page-content')?.scrollHeight || 0)
    record.scrollTop = previousScroller.scrollTop
  }
  const allowed = fixture.roles.includes(role)
  const content = !allowed
    ? <div className="ref-empty ref-role-empty"><h3>Not visible to guests</h3><p>This view is absent from the guest layout. Its review space is kept for comparison.</p></div>
    : fixture.livePage
      ? <PagePreview role={role} canvasMinHeight={record.canvasMinHeight} />
      : interactivePrimitiveIds.includes(fixture.id)
        ? <InteractivePrimitive id={fixture.id} role={role} />
        : <CombinedReference id={fixture.id} role={role} />
  record.root.render(<PreviewBoundary><Providers path={fixture.livePage || '/'}>{content}</Providers></PreviewBoundary>)
  if (compare) requestAnimationFrame(() => { const current = element.querySelector('.ref-page-content'); if (current) current.scrollTop = record.scrollTop })
}

function mountPreviews({ compare = false } = {}) {
  setDemoRole(document.body.dataset.previewRole || 'admin')
  demoState.settings.theme = document.documentElement.getAttribute('data-theme') || 'default'
  const data = catalogueData
  if (!compare) unmountPreviews()

  const lazyTargets = []
  for (const element of document.querySelectorAll('[data-reference-interactive]')) {
    const id = element.dataset.referenceInteractive
    const fixture = data.fixtures.find(item => item.id === id)
    if (!fixture) continue
    const alreadyMounted = roots.has(element)
    if (alreadyMounted && !compare) continue
    if (alreadyMounted || !fixture.livePage || EAGER_PAGE_IDS.has(id)) {
      renderInteractiveElement(element, fixture, { compare })
    } else if (!compare) {
      lazyTargets.push([element, fixture])
    }
  }

  if (lazyTargets.length && typeof IntersectionObserver !== 'undefined') {
    lazyObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const element = entry.target
        lazyObserver?.unobserve(element)
        const id = element.dataset.referenceInteractive
        const fixture = data.fixtures.find(item => item.id === id)
        if (fixture && element.isConnected) renderInteractiveElement(element, fixture)
      }
    }, { rootMargin: '250px 0px' })
    for (const [element, fixture] of lazyTargets) {
      element.innerHTML = `<div class="ref-lazy-placeholder"><p>Scroll to load interactive <b>${fixture.title}</b> preview</p><button type="button" class="ref-mini-button" data-lazy-mount="${fixture.id}">Load live preview now</button></div>`
      element.querySelector('[data-lazy-mount]')?.addEventListener('click', () => {
        lazyObserver?.unobserve(element)
        renderInteractiveElement(element, fixture)
      }, { once: true })
      lazyObserver.observe(element)
    }
  } else {
    for (const [element, fixture] of lazyTargets) renderInteractiveElement(element, fixture, { compare })
  }
}
window.addEventListener('reference-unmount-previews', event => unmountPreviews(event.detail))
window.addEventListener('reference-content-rendered', mountPreviews)
window.addEventListener('reference-role-changed', () => mountPreviews({ compare: true }))
mountPreviews()
createRoot(document.getElementById('reference-live-root'), { identifierPrefix: 'reference-window-' }).render(<PreviewBoundary><DemoWindows /><Toaster position="top-center" toastOptions={{ style: { background: '#1a1a2e', color: '#fff', border: '1px solid #2a2a4a' } }} /></PreviewBoundary>)
