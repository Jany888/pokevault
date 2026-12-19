(() => {
  'use strict'
  const data = JSON.parse(document.getElementById('reference-data').textContent)
  const $ = id => document.getElementById(id)
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
  const elements = data.modules.flatMap(module => module.elements.map(element => ({ ...element, file: module.file, module: module.name, moduleId: module.id, category: module.category, title: `${element.tag} · ${element.label}` })))
  const params = new URLSearchParams(location.search)
  const state = { section: ['showcase', 'cards', 'windows', 'pages', 'basic', 'modules', 'elements', 'tokens'].includes(params.get('section')) ? params.get('section') : 'showcase', role: params.get('role') === 'guest' ? 'guest' : 'admin', theme: data.themes.some(theme => theme.id === params.get('theme')) ? params.get('theme') : 'default', viewport: ['desktop', 'tablet', 'phone'].includes(params.get('viewport')) ? params.get('viewport') : 'desktop', query: '', group: '', page: 1 }
  const sections = [
    ['showcase', 'Combined designs', data.fixtures.filter(item => item.reviewGroup === 'combined').length, 'Complete cards, ownership and availability states, variant windows and page compositions. Open a real demo window or inspect/copy a reference ID.'],
    ['pages', 'Pages & flows', data.fixtures.filter(item => item.livePage).length, 'All active PokeVault pages rendered with offline demo data — Home, Collections, Binders, Decks, Graded, Shops, Proxy Generator, Card Scanner, Binder Planner, Trade Calculator, Saved Views, Cart, Search, Pokédex, Trades, and Settings. Changes stay in memory only.'],
    ['cards', 'Card states', data.fixtures.filter(item => item.group === 'Card states' || item.group === 'Cards' && item.reviewGroup === 'combined').length, 'Compare missing, partly owned and owned cards; review availability, unavailable selections and fallback frames separately.'],
    ['windows', 'Card windows', data.fixtures.filter(item => item.liveWindow).length, 'Open the actual source components with offline demo data. Admin variant management and guest card details are separate views.'],
    ['basic', 'Basic elements', data.fixtures.filter(item => item.reviewGroup === 'basic').length, 'Individual buttons, inputs, badges, surfaces and other building blocks. Combined designs are the main review surface.'],
    ['modules', 'Modules & views', data.modules.length, 'Source-module lookup with explicit guest-visibility tags. Raw JSX details remain in the optional advanced index rather than the main design review.'],
    ['elements', 'Every source element', elements.length, 'Every JSX element and component invocation, including nested controls and display markup. Data and unresolved components are marked; extracted samples are not live React renders.'],
    ['tokens', 'Colors & styles', data.tokens.length, 'Current source tokens under the selected theme. All selectable styles are read from useTheme.js.'],
  ]
  const pageSize = 24
  let currentDetail = null, returnFocus = null, toastTimer
  const comparisonSizes = new Map()
  const imageSizes = new Map()

  function sourceLink(item) { const file = item.roleSources?.[state.role] || item.file; return `../frontend/${file.startsWith('src/') ? '' : 'src/'}${file}${item.line ? '#L' + item.line : ''}` }
  function sourceName(item) { const file = item.roleSources?.[state.role] || item.file; return `${file.startsWith('src/') ? '' : 'src/'}${file}${item.line ? ':' + item.line : ''}` }
  function announce(message) { $('reference-toast').textContent = message; $('reference-toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('reference-toast').hidden = true }, 2800) }
  async function copy(value) {
    try { await navigator.clipboard.writeText(value); announce('Reference copied') }
    catch {
      const input = document.createElement('textarea'); input.value = value; input.style.cssText = 'position:fixed;opacity:0'; document.body.append(input); input.select()
      const copied = document.execCommand('copy'); input.remove(); announce(copied ? 'Reference copied' : 'Copy unavailable — select the displayed reference text')
    }
  }
  function updateUrl(id = location.hash.slice(1)) {
    const url = new URL(location.href); url.searchParams.set('role', state.role); url.searchParams.set('theme', state.theme); url.searchParams.set('section', state.section)
    if (state.viewport && state.viewport !== 'desktop') url.searchParams.set('viewport', state.viewport)
    else url.searchParams.delete('viewport')
    url.hash = id
    try { history.replaceState(null, '', url.href) } catch { /* Some file viewers disallow history APIs; IDs still work. */ }
  }
  function themeAndRole() {
    if (state.theme === 'default') document.documentElement.removeAttribute('data-theme')
    else document.documentElement.setAttribute('data-theme', state.theme)
    $('reference-theme').value = state.theme
    document.querySelectorAll('[data-role]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.role === state.role)))
    document.querySelectorAll('[data-viewport]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.viewport === state.viewport)))
    document.body.dataset.previewRole = state.role
    document.body.dataset.previewViewport = state.viewport
    updateUrl()
  }
  function switchViewport(viewport) {
    if (!['desktop', 'tablet', 'phone'].includes(viewport) || viewport === state.viewport) return
    state.viewport = viewport
    themeAndRole()
    window.dispatchEvent(new CustomEvent('reference-viewport-changed', { detail: viewport }))
  }
  function safePreview(item, role = state.role) {
    const allowed = !item.roles || item.roles.includes(role)
    const unavailable = `<div class="ref-empty ref-role-empty"><h3>Not visible to ${role === 'guest' ? 'guests' : 'administrators'}</h3><p>This view is absent from the ${role} layout. Its review space is kept so you can compare without the page moving.</p></div>`
    const content = allowed ? item.preview?.[role] || '<span class="ref-data-slot">No static markup; inspect source.</span>' : unavailable
    if (item.livePage || item.interactive) return `<div data-reference-interactive="${escape(item.id)}">${content}</div>`
    if (!allowed) return unavailable
    if (item.tag === 'tr') return `<table><tbody>${content}</tbody></table>`
    if (['td', 'th'].includes(item.tag)) return `<table><tbody><tr>${content}</tr></tbody></table>`
    if (['thead', 'tbody', 'caption'].includes(item.tag)) return `<table>${content}</table>`
    if (item.tag === 'li') return `<ul>${content}</ul>`
    if (item.tag === 'option' || item.tag === 'optgroup') return `<select aria-label="Source option preview">${content}</select>`
    return content
  }
  function visibilityTag(item) {
    const visibility = item.visibility || (item.roles?.length === 1 && item.roles[0] === 'admin' ? 'admin-only' : item.roles?.length === 1 ? 'guest-only' : 'guest-visible')
    const labels = { 'admin-only': 'Admin only · not visible to guests', 'guest-only': 'Guest view', 'guest-visible': 'Admin & guest', conditional: 'Guest visibility depends on settings', unrouted: 'No active route detected' }
    return `<span class="ref-visibility-tag" data-visibility="${visibility}">${labels[visibility]}</span>`
  }
  function openWindowButton(item) {
    if (!item.livePage && !item.liveWindow) return ''
    let button
    if (!item.roles?.includes(state.role)) button = `<button class="ref-open-window" disabled>Not available in ${state.role} layout</button>`
    else if (item.livePage) button = `<button class="ref-open-window" data-demo-page="${escape(item.livePage)}">Open page demo ↗</button>`
    else button = `<button class="ref-open-window" data-demo-window="${escape(item.liveWindow)}">Open ${{ variants: 'variants', catalogue: 'add cards', scanner: 'scanner', 'scan-queue': 'batch review', 'binder-planner': 'binder planner' }[item.liveWindow] || 'card details'} window ↗</button>`
    return `<div class="ref-role-actions">${button}</div>`
  }
  function sizeComparisonCanvases() {
    for (const article of $('reference-results').querySelectorAll(':scope > .ref-design')) {
      const item = find(article.id), preview = article.querySelector(':scope > .ref-preview')
      if (!item || !preview) continue
      preview.classList.toggle('ref-page-canvas', Boolean(item.livePage))
      if (item.livePage) continue
      const width = Math.round(preview.getBoundingClientRect().width)
      const key = `${article.id}:${width}`
      let height = comparisonSizes.get(key)
      if (height == null) {
        const computed = getComputedStyle(preview)
        const probe = document.createElement('div')
        probe.className = preview.className
        Object.assign(probe.style, { position: 'fixed', left: '-100000px', top: '0', width: width + 'px', height: 'auto', minHeight: '0', maxHeight: 'none', padding: computed.padding, visibility: 'hidden', pointerEvents: 'none' })
        probe.inert = true; probe.setAttribute('aria-hidden', 'true')
        document.body.append(probe)
        height = 125
        for (const role of ['admin', 'guest']) {
          probe.innerHTML = safePreview(item, role)
          probe.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'))
          for (const image of probe.querySelectorAll('img')) {
            const src = image.getAttribute('src') || ''
            if (!src.startsWith('data:image/svg+xml')) continue
            if (!imageSizes.has(src)) {
              try {
                const text = src.slice(src.indexOf(',') + 1)
                const svg = new DOMParser().parseFromString(src.slice(0, src.indexOf(',')).includes(';base64') ? atob(text) : decodeURIComponent(text), 'image/svg+xml').documentElement
                const box = (svg.getAttribute('viewBox') || '').split(/[ ,]+/).map(Number)
                imageSizes.set(src, [Number.parseFloat(svg.getAttribute('width')) || box[2], Number.parseFloat(svg.getAttribute('height')) || box[3]])
              } catch { imageSizes.set(src, []) }
            }
            const [width, height] = imageSizes.get(src)
            if (width && height) { image.setAttribute('width', width); image.setAttribute('height', height) }
          }
          height = Math.max(height, Math.ceil(probe.getBoundingClientRect().height))
        }
        probe.remove()
        const cap = Number.parseFloat(computed.maxHeight)
        if (Number.isFinite(cap)) height = Math.min(height, cap)
        comparisonSizes.set(key, height)
      }
      preview.style.minHeight = height + 'px'
    }
  }
  function switchRole(role) {
    if (role === state.role) return
    sizeComparisonCanvases()
    const left = scrollX, top = scrollY
    const previewScroll = []
    for (const article of $('reference-results').querySelectorAll(':scope > .ref-design')) {
      const preview = article.querySelector(':scope > .ref-preview')
      if (!preview) continue
      if (!preview.classList.contains('ref-page-canvas')) preview.style.minHeight = Math.max(Number.parseFloat(preview.style.minHeight) || 0, preview.getBoundingClientRect().height) + 'px'
      previewScroll.push([preview, preview.scrollTop, preview.scrollLeft])
    }
    state.role = role; themeAndRole()
    for (const article of $('reference-results').querySelectorAll(':scope > .ref-design')) {
      const item = find(article.id), preview = article.querySelector(':scope > .ref-preview')
      if (!item || !preview) continue
      if (!preview.querySelector('[data-reference-interactive]')) preview.innerHTML = safePreview(item)
      article.querySelector('.ref-role-actions')?.replaceWith(...new DOMParser().parseFromString(openWindowButton(item), 'text/html').body.childNodes)
      const source = article.querySelector('a.ref-source')
      if (source) { source.href = sourceLink(item); source.textContent = sourceName(item) }
    }
    $('reference-count').textContent = $('reference-count').textContent.replace(/ · (admin|guest)$/, ' · ' + state.role)
    window.dispatchEvent(new CustomEvent('reference-role-changed', { detail: role }))
    finishDemoImages()
    if (currentDetail) inspect(currentDetail, true)
    requestAnimationFrame(() => { for (const [element, y, x] of previewScroll) { element.scrollTop = y; element.scrollLeft = x } window.scrollTo({ left, top, behavior: 'instant' }) })
  }
  function finishDemoImages() {
    document.querySelectorAll('.ref-preview img[src^="data:"]').forEach(image => {
      const done = () => image.parentElement?.querySelectorAll(':scope > span.pointer-events-none').forEach(overlay => overlay.remove())
      if (image.complete && image.naturalWidth) done()
      else image.addEventListener('load', done, { once: true })
    })
  }
  function designCard(item) {
    const title = item.title || item.name
    const isElement = Boolean(item.tag)
    return `<article class="ref-design ${item.layout === 'wide' ? 'ref-design-wide' : ''}" id="${escape(item.id)}"><header class="ref-design-header"><div><a class="ref-id" href="#${escape(item.id)}" data-inspect="${escape(item.id)}">${escape(item.id)}</a><h3>${escape(title.slice(0, 100))}</h3>${visibilityTag(item)}</div><button class="ref-mini-button" data-copy="${escape(item.id)}" aria-label="Copy ${escape(item.id)}">Copy ID</button></header><div class="ref-preview ${isElement ? 'ref-extracted' : ''}">${safePreview(item)}</div><footer class="ref-design-footer">${openWindowButton(item)}<div class="ref-meta-row"><span class="ref-fidelity">${escape(isElement ? item.kind === 'component' ? 'Component invocation slot' : 'Extracted source markup' : item.fidelity)}</span><button class="ref-mini-button" data-inspect="${escape(item.id)}">Inspect ↗</button></div><p>${escape(item.description || `${item.owner} · ${item.roles.join(' / ') || 'conditional'} source branch${item.conditions.length ? ' · ' + item.conditions.join(' and ') : ''}`)}</p><a class="ref-source" href="${escape(sourceLink(item))}">${escape(sourceName(item))}</a></footer></article>`
  }
  function moduleCard(module) {
    const routes = module.routes.map(route => route.path).join(', ')
    const roleHint = module.routes.length ? module.routes.every(route => !route.roles.includes('guest')) ? 'Admin-only route' : 'Shared route; visibility may depend on settings' : 'Shared / nested / unrouted source; verify callers'
    return `<article class="ref-design ref-module" id="${escape(module.id)}"><a class="ref-id" href="#${escape(module.id)}" data-inspect="${escape(module.id)}">${escape(module.id)}</a><h3>${escape(module.name)}</h3>${visibilityTag(module)}<p>${escape(module.category)} · ${module.elements.length} source elements</p><p>${escape(roleHint)}</p>${routes ? `<p class="ref-module-routes">${escape(routes)}</p>` : ''}<div class="ref-preview ref-extracted">${safePreview(module)}</div><p>Extracted layout sample${module.previewId ? ' · ' + escape(module.previewId) : ''}; dynamic data and components are slots.</p><div class="ref-meta-row"><a class="ref-source" href="${escape(sourceLink(module))}">${escape(sourceName(module))}</a><button class="ref-mini-button" data-module="${escape(module.file)}">Browse elements →</button></div><div class="ref-dialog-actions"><button class="ref-mini-button" data-copy="${escape(module.id)}">Copy ID</button><button class="ref-mini-button" data-inspect="${escape(module.id)}">Inspect module</button></div></article>`
  }
  function tokenCards() {
    return data.tokens.filter(item => `${item.token} ${item.id}`.toLowerCase().includes(state.query.toLowerCase())).map(item => `<article id="${escape(item.id)}" class="ref-design ref-token"><a href="#${escape(item.id)}" class="ref-id" data-inspect="${escape(item.id)}">${escape(item.id)}</a><div class="ref-token-swatch" style="background:var(${item.token})"></div><h3>${escape(item.token)}</h3><p>${escape(getComputedStyle(document.documentElement).getPropertyValue(item.token).trim())}</p><button class="ref-mini-button" data-copy="${escape(item.id)}">Copy token reference</button></article>`).join('')
  }
  function render(resetGroups = false) {
    window.dispatchEvent(new CustomEvent('reference-unmount-previews', { detail: $('reference-results') }))
    themeAndRole()
    const section = sections.find(item => item[0] === state.section)
    $('reference-navigation').innerHTML = sections.filter(([id]) => id !== 'elements').map(([id, title, count]) => `<button class="ref-nav-item" data-section="${id}" ${state.section === id ? 'aria-current="page"' : ''}><span>${title}</span><small>${count.toLocaleString()}</small></button>`).join('')
    $('reference-section-title').textContent = section[1]
    $('reference-section-description').textContent = section[3]
    let rows = ['showcase', 'cards', 'windows', 'pages', 'basic'].includes(state.section) ? data.fixtures.filter(item => state.section === 'showcase' ? item.reviewGroup === 'combined' : state.section === 'basic' ? item.reviewGroup === 'basic' : state.section === 'windows' ? item.liveWindow : state.section === 'pages' ? item.livePage : item.group === 'Card states' || item.group === 'Cards' && item.reviewGroup === 'combined') : state.section === 'modules' ? data.modules : elements
    const groupOf = item => item.group || (state.section === 'elements' ? item.kind : item.category)
    if (resetGroups) {
      $('reference-group').innerHTML = '<option value="">All groups</option>' + [...new Set(rows.map(groupOf))].sort().map(group => `<option>${escape(group)}</option>`).join('')
      $('reference-group').value = state.group
    }
    $('reference-group').disabled = state.section === 'tokens'
    if (state.section === 'tokens') {
      $('reference-results').className = 'ref-grid'; $('reference-results').innerHTML = tokenCards(); $('reference-count').textContent = `${data.themes.find(theme => theme.id === state.theme).label} style`; $('reference-pagination').innerHTML = ''; return
    }
    const query = state.query.toLowerCase().trim()
    rows = rows.filter(item => (!state.group || groupOf(item) === state.group) && `${item.id} ${item.title || item.name} ${item.file} ${item.owner || ''} ${item.label || ''} ${item.snippet || ''}`.toLowerCase().includes(query))
    const total = rows.length, pages = Math.max(1, Math.ceil(total / pageSize))
    state.page = Math.min(state.page, pages)
    const shown = rows.slice((state.page - 1) * pageSize, state.page * pageSize)
    $('reference-results').className = shown.length ? 'ref-grid' : ''
    $('reference-results').innerHTML = shown.length ? shown.map(state.section === 'modules' ? moduleCard : designCard).join('') : '<div class="ref-empty"><h3>No matching designs</h3><p>Try a source filename, design ID, or a broader search.</p></div>'
    sizeComparisonCanvases()
    finishDemoImages()
    window.dispatchEvent(new CustomEvent('reference-content-rendered'))
    $('reference-count').textContent = `${total.toLocaleString()} references · ${state.role}`
    $('reference-pagination').innerHTML = pages > 1 ? `<button class="ref-mini-button" data-page="${state.page - 1}" ${state.page === 1 ? 'disabled' : ''}>← Previous</button><span>Page ${state.page} of ${pages}</span><button class="ref-mini-button" data-page="${state.page + 1}" ${state.page === pages ? 'disabled' : ''}>Next →</button>` : ''
  }
  function find(id) {
    const token = data.tokens.find(item => item.id === id)
    if (token) return { ...token, description: 'Source CSS custom property. Reuse this token; do not copy its resolved value into new feature styles.', preview: { admin: `<div class="ref-token-swatch" style="background:var(${token.token})"></div>`, guest: `<div class="ref-token-swatch" style="background:var(${token.token})"></div>` } }
    return data.fixtures.find(item => item.id === id) || data.modules.find(item => item.id === id) || elements.find(item => item.id === id)
  }
  function inspect(id, keepFocus = false) {
    const item = find(id)
    if (!item) { announce('Unknown reference ID'); return }
    if (!keepFocus) returnFocus = document.activeElement
    currentDetail = id
    updateUrl(id)
    const isModule = Boolean(item.elements)
    const description = item.description || (isModule ? 'This source module is indexed in full. Browse all its elements to review individual controls and display markup.' : 'Inert source-derived sample. Dynamic values and unresolved component invocations are explicit slots. Positioning is constrained to the preview canvas; inspect the original source for exact behavior.')
    $('reference-detail-content').innerHTML = `<header class="ref-dialog-header"><div><span class="ref-id">${escape(id)}</span><h2 id="reference-detail-title">${escape(item.title || item.name)}</h2></div><button class="ref-mini-button" data-close aria-label="Close reference details">Close ×</button></header><p>${escape(description)}</p><a class="ref-source" href="${escape(sourceLink(item))}">${escape(sourceName(item))}</a>${isModule ? `<p>${item.elements.length} source elements · ${escape(item.routes.map(route => route.path).join(', ') || 'No direct route; inspect callers')}</p><button class="ref-mini-button" data-module="${escape(item.file)}">Browse every element in this module →</button><div class="ref-dialog-actions">${item.elements.filter(element => element.kind === 'control').slice(0, 12).map(element => `<button class="ref-mini-button" data-inspect="${escape(element.id)}">${escape(element.id)} · ${escape(element.label.slice(0, 30))}</button>`).join('')}</div>` : `<div class="ref-preview">${safePreview(item)}</div>`}${item.snippet ? `<p>Source excerpt${item.truncated ? ' (truncated; use the source link for the complete implementation)' : ''}</p><pre><code>${escape(item.snippet)}</code></pre>` : ''}<p>Review context: <b>${escape(state.role)}</b> · <b>${escape(state.theme)}</b>. Demo changes stay in memory only; application data is never changed.</p><div class="ref-dialog-actions"><button class="ref-mini-button" data-copy="${escape(id)}">Copy ID</button><button class="ref-mini-button" data-copy-link="${escape(id)}">Copy direct link</button><button class="ref-mini-button" data-copy-request="${escape(id)}">Copy agent reference</button></div>`
    $('reference-detail-content').insertAdjacentHTML('beforeend', visibilityTag(item) + openWindowButton(item))
    $('reference-detail-content').querySelectorAll('[data-reference-interactive]').forEach(element => { element.removeAttribute('data-reference-interactive'); if (item.livePage) element.innerHTML = '<p>Use Open page demo to interact with this page and its dialogs.</p>' })
    $('reference-detail-content').querySelector('.ref-preview')?.classList.toggle('ref-extracted', Boolean(item.tag))
    const dialog = $('reference-detail')
    if (!dialog.open) dialog.showModal()
    finishDemoImages()
  }
  function closeDetail() { $('reference-detail').close(); currentDetail = null; updateUrl(''); returnFocus?.focus?.() }

  $('reference-theme').innerHTML = data.themes.map(theme => `<option value="${escape(theme.id)}">${escape(theme.label)}</option>`).join('')
  $('reference-version').textContent = `Source version ${data.version} · ${data.sourceHash.slice(0, 10)}`
  $('reference-metrics').innerHTML = [[data.fixtures.filter(item => item.reviewGroup === 'combined').length, 'combined designs'], [data.fixtures.filter(item => item.liveWindow).length, 'working card windows'], [data.themes.length, 'styles']].map(([value, label]) => `<span class="ref-metric"><b>${value}</b>${label}</span>`).join('')
  $('reference-source-count').textContent = elements.length.toLocaleString()
  $('reference-search').addEventListener('input', event => { state.query = event.target.value; state.page = 1; render() })
  $('reference-group').addEventListener('change', event => { state.group = event.target.value; state.page = 1; render() })
  $('reference-theme').addEventListener('change', event => { state.theme = event.target.value; render(); if (currentDetail) inspect(currentDetail, true) })
  document.addEventListener('click', event => {
    const button = event.target.closest('button,a')
    if (!button) return
    if (button.dataset.demoPage) { event.preventDefault(); const path = button.closest('.ref-design')?.querySelector('[data-reference-page]')?.dataset.demoRoute || button.dataset.demoPage; if ($('reference-detail').open) closeDetail(); window.dispatchEvent(new CustomEvent('reference-open-window', { detail: { kind: 'page', path, role: state.role } })) }
    else if (button.dataset.demoWindow) { event.preventDefault(); if ($('reference-detail').open) closeDetail(); window.dispatchEvent(new CustomEvent('reference-open-window', { detail: { kind: button.dataset.demoWindow, role: state.role } })) }
    else if (button.dataset.role) switchRole(button.dataset.role)
    else if (button.dataset.viewport) switchViewport(button.dataset.viewport)
    else if (button.dataset.section) { state.section = button.dataset.section; state.page = 1; state.group = ''; render(true) }
    else if (button.dataset.copy) { event.preventDefault(); copy(button.dataset.copy) }
    else if (button.dataset.copyLink) { updateUrl(button.dataset.copyLink); copy(location.href) }
    else if (button.dataset.copyRequest) { const item = find(button.dataset.copyRequest); const route = document.getElementById(item.id)?.querySelector('[data-reference-page]')?.dataset.demoRoute || item.livePage; copy(`Design reference: ${item.id}\nSource: build/frontend/${sourceName(item)}\nReview context: ${state.role}, ${state.theme} style${route ? '\nDemo route: ' + route : ''}\nReference page: build/docs/design-reference.html#${item.id}\nReuse this existing design. Describe the requested change and verify both roles and all styles.`) }
    else if (button.dataset.inspect) { event.preventDefault(); inspect(button.dataset.inspect) }
    else if (button.dataset.module) { if ($('reference-detail').open) closeDetail(); state.section = 'elements'; state.query = button.dataset.module; state.group = ''; state.page = 1; $('reference-search').value = state.query; render(true) }
    else if (button.dataset.page) { state.page = Number(button.dataset.page); render(); $('reference-section-title').scrollIntoView({ block: 'start', behavior: 'instant' }) }
    else if (button.hasAttribute('data-close')) closeDetail()
    else if (button.closest('.ref-preview') && !button.closest('[data-reference-interactive]')) { event.preventDefault(); announce('Visual reference only — no application action performed') }
  })
  document.addEventListener('submit', event => event.preventDefault())
  window.addEventListener('reference-demo-message', event => announce(event.detail))
  window.addEventListener('reference-set-style', event => { state.theme = event.detail; render(); if (currentDetail) inspect(currentDetail, true) })
  let resizeTimer
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(sizeComparisonCanvases, 80) })
  $('reference-detail').addEventListener('cancel', event => { event.preventDefault(); closeDetail() })
  $('reference-detail').addEventListener('click', event => { if (event.target === $('reference-detail')) { const rect = event.target.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDetail() } })
  document.addEventListener('keydown', event => { if (event.key === '/' && !event.target.matches('input,textarea,select') && !$('reference-detail').open) { event.preventDefault(); $('reference-search').focus() } })
  window.addEventListener('hashchange', () => { const id = decodeURIComponent(location.hash.slice(1)); if (id) inspect(id) })
  render(true)
  document.fonts?.ready.then(() => { comparisonSizes.clear(); sizeComparisonCanvases() })
  const initialId = decodeURIComponent(location.hash.slice(1))
  if (initialId && find(initialId)) inspect(initialId)
})()
