import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { parseAst } from 'rolldown/parseAst'

export const hash = value => createHash('sha256').update(value).digest('hex')
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
const UNKNOWN = Symbol('data-bound')
const nativeTags = new Set('a article aside b blockquote br button caption code dd details div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i img input label legend li main nav ol optgroup option p pre progress section select small span strong summary table tbody td textarea th thead time tr ul'.split(' '))
const voidTags = new Set(['br', 'hr', 'img', 'input'])

export function walk(node, visit, parents = []) {
  if (!node || typeof node !== 'object') return
  if (node.type) visit(node, parents)
  for (const [key, value] of Object.entries(node)) {
    if (['start', 'end', 'loc', 'comments'].includes(key)) continue
    if (Array.isArray(value)) value.forEach(child => walk(child, visit, [...parents, node]))
    else if (value && typeof value === 'object') walk(value, visit, [...parents, node])
  }
}

export const tagName = node => node?.name || (node?.type === 'JSXMemberExpression' ? `${tagName(node.object)}.${tagName(node.property)}` : '')
const attribute = (node, name) => node.openingElement.attributes.find(attr => attr.type === 'JSXAttribute' && attr.name.name === name)

export function evaluate(node, role, translations = {}) {
  if (!node) return UNKNOWN
  if (node.type === 'Literal') return node.value
  if (node.type === 'JSXExpressionContainer' || node.type === 'ChainExpression' || node.type === 'ParenthesizedExpression') return evaluate(node.expression, role, translations)
  if (node.type === 'Identifier') {
    const known = { user: role === 'admin' ? { role: 'admin', username: 'Demo trainer' } : null, isAdmin: role === 'admin', isGuest: role === 'guest', readOnly: role === 'guest', className: '', children: 'Example content', title: 'Example title' }
    return Object.hasOwn(known, node.name) ? known[node.name] : UNKNOWN
  }
  if (node.type === 'MemberExpression') {
    const object = evaluate(node.object, role, translations)
    const property = node.computed ? evaluate(node.property, role, translations) : node.property.name
    return object !== UNKNOWN && object != null ? object[property] ?? UNKNOWN : node.optional && object == null ? undefined : UNKNOWN
  }
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    const value = evaluate(node.argument, role, translations)
    return value === UNKNOWN ? UNKNOWN : !value
  }
  if (node.type === 'BinaryExpression') {
    const left = evaluate(node.left, role, translations), right = evaluate(node.right, role, translations)
    if (left === UNKNOWN || right === UNKNOWN) return UNKNOWN
    if (['===', '=='].includes(node.operator)) return left === right
    if (['!==', '!='].includes(node.operator)) return left !== right
  }
  if (node.type === 'ConditionalExpression') {
    const value = evaluate(node.test, role, translations)
    return evaluate(value === UNKNOWN || value ? node.consequent : node.alternate, role, translations)
  }
  if (node.type === 'LogicalExpression') {
    const left = evaluate(node.left, role, translations)
    if (left === UNKNOWN) return UNKNOWN
    if (node.operator === '&&') return left ? evaluate(node.right, role, translations) : left
    if (node.operator === '||' || node.operator === '??') return left || evaluate(node.right, role, translations)
  }
  if (node.type === 'TemplateLiteral') return node.quasis.map((part, i) => part.value.cooked + (node.expressions[i] ? knownText(evaluate(node.expressions[i], role, translations)) : '')).join('')
  if (node.type === 'CallExpression' && node.callee?.name === 't' && node.arguments[0]?.type === 'Literal') {
    const key = node.arguments[0].value
    return key.split('.').reduce((value, part) => value?.[part], translations) ?? key.split('.').at(-1)
  }
  return UNKNOWN
}

function knownText(value) { return value === UNKNOWN || value == null || typeof value === 'object' || typeof value === 'boolean' ? '' : String(value) }
function literalText(node) {
  if (node?.type === 'JSXText') return node.value.replace(/\s+/g, ' ').trim()
  if (node?.type === 'JSXElement') return node.children.map(literalText).filter(Boolean).join(' ')
  return ''
}

// Render inert, source-derived markup only. Never execute application code or handlers.
export function renderPreview(node, role, translations, depth = 0) {
  if (!node || depth > 3) return ''
  if (node.type === 'JSXText') return escapeHtml(node.value.replace(/\s+/g, ' ').trim())
  if (node.type === 'JSXFragment') return node.children.slice(0, 7).map(child => renderPreview(child, role, translations, depth + 1)).join(' ')
  if (node.type === 'JSXExpressionContainer') {
    const expression = node.expression
    if (expression.type === 'JSXElement' || expression.type === 'JSXFragment') return renderPreview(expression, role, translations, depth)
    if (expression.type === 'ConditionalExpression') {
      const condition = evaluate(expression.test, role, translations)
      return renderPreview(condition === UNKNOWN || condition ? expression.consequent : expression.alternate, role, translations, depth)
    }
    if (expression.type === 'LogicalExpression' && expression.operator === '&&') {
      const condition = evaluate(expression.left, role, translations)
      return condition !== UNKNOWN && !condition ? '' : renderPreview(expression.right, role, translations, depth)
    }
    const value = knownText(evaluate(expression, role, translations))
    return value ? escapeHtml(value.slice(0, 100)) : '<span class="ref-data-slot">data</span>'
  }
  if (node.type !== 'JSXElement') return escapeHtml(knownText(evaluate(node, role, translations)).slice(0, 100))
  const name = tagName(node.openingElement.name)
  if (!nativeTags.has(name)) {
    if (/^[A-Z]/.test(name) && /^(Plus|Minus|Check|X|Search|Eye|Chevron|Arrow|Settings|Trash|Copy|Download|Filter|Heart|Star|Loader|Circle)/.test(name)) return '<span class="ref-icon" aria-hidden="true">◇</span>'
    return `<span class="ref-component-slot">${escapeHtml(name)}</span>`
  }
  const attrs = []
  for (const attr of node.openingElement.attributes) {
    if (attr.type !== 'JSXAttribute') continue
    const key = attr.name.name
    if (!['className', 'type', 'placeholder', 'title', 'aria-label', 'aria-pressed', 'data-ownership', 'disabled', 'min', 'max', 'step', 'value', 'checked', 'multiple'].includes(key)) continue
    let value = attr.value ? evaluate(attr.value, role, translations) : true
    if (value === UNKNOWN || value == null || value === false) continue
    if (key === 'type' && !['button', 'text', 'number', 'search', 'checkbox', 'radio', 'password', 'email', 'date', 'range'].includes(value)) value = 'button'
    if (['disabled', 'checked', 'multiple'].includes(key)) attrs.push(key)
    else attrs.push(`${key === 'className' ? 'class' : key}="${escapeHtml(String(value).slice(0, 1200))}"`)
  }
  if (name === 'button') attrs.push('type="button"')
  if (name === 'a') attrs.push('href="#"')
  if (name === 'img') return '<span class="ref-artwork-slot" role="img" aria-label="Demo artwork placeholder">Artwork</span>'
  if (name === 'input' && !attribute(node, 'aria-label')) attrs.push('aria-label="Source control preview"')
  let children = node.children.slice(0, 7).map(child => renderPreview(child, role, translations, depth + 1)).filter(Boolean).join(' ')
  if (!children && ['button', 'a', 'label', 'h1', 'h2', 'h3', 'p', 'option'].includes(name)) children = escapeHtml(knownText(evaluate(attribute(node, 'aria-label')?.value, role, translations)) || 'Example')
  return `<${name} ${attrs.join(' ')}>${voidTags.has(name) ? '' : children + `</${name}>`}`
}

export function extractModule(file, source, translations = {}) {
  const ast = parseAst(source, { lang: 'jsx' }, file)
  const lineStarts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1)
  const lineFor = offset => { let lo = 0, hi = lineStarts.length; while (lo < hi) { const mid = (lo + hi) >>> 1; if (lineStarts[mid] <= offset) lo = mid + 1; else hi = mid } return lo }
  const elements = []
  walk(ast, (node, parents) => {
    if (node.type !== 'JSXElement') return
    const tag = tagName(node.openingElement.name)
    const ownerNode = [...parents].reverse().find(parent => ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(parent.type))
    const ownerParent = ownerNode && parents[parents.indexOf(ownerNode) - 1]
    const owner = ownerNode?.id?.name || ownerParent?.id?.name || 'module'
    const semantic = ['data-testid', 'id', 'aria-label', 'name'].map(key => {
      const value = attribute(node, key)?.value
      return value?.type === 'Literal' ? `${key}:${value.value}` : ''
    }).find(Boolean) || literalText(node).slice(0, 90) || tag
    let roles = ['admin', 'guest']
    const conditions = []
    parents.forEach((parent, index) => {
      const child = parents[index + 1] || node
      let test, positive = true
      if (parent.type === 'ConditionalExpression') { test = parent.test; positive = child === parent.consequent }
      if (parent.type === 'LogicalExpression' && parent.operator === '&&' && child === parent.right) test = parent.left
      if (!test) return
      conditions.push(`${positive ? '' : '!'}(${source.slice(test.start, test.end).slice(0, 100)})`)
      roles = roles.filter(role => { const result = evaluate(test, role, translations); return result === UNKNOWN || Boolean(result) === positive })
    })
    const snippet = source.slice(node.start, node.end)
    elements.push({ tag, owner, semantic, identity: `${file}|${owner}|${tag}|${semantic}`, fingerprint: hash(snippet.replace(/\s+/g, ' ')), line: lineFor(node.start), roles, conditions: conditions.slice(-3), kind: nativeTags.has(tag) ? ['button', 'input', 'select', 'textarea', 'a'].includes(tag) ? 'control' : 'markup' : 'component', label: semantic.replace(/^(aria-label|data-testid|id|name):/, ''), sourceLength: snippet.length, snippet: snippet.slice(0, 1000), truncated: snippet.length > 1000, preview: { admin: renderPreview(node, 'admin', translations), guest: renderPreview(node, 'guest', translations) } })
  })
  return { file, name: file.split('/').at(-1).replace('.jsx', ''), id: `SRC-${file.replace(/\.jsx$/, '').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase()}`, hash: hash(source), elements, ast }
}

// Append-only IDs: exact markup first, then semantic identity. No line-number IDs.
export function assignIds(modules, previous = { next: 1, entries: [] }) {
  const entries = previous.entries.map(entry => ({ ...entry, active: false }))
  const used = new Set()
  let next = previous.next
  const all = modules.flatMap(module => module.elements)
  const matches = new Map()
  // Reserve exact matches globally before semantic fallbacks, so a newly added
  // duplicate-label control cannot steal an unchanged control's existing ID.
  for (const element of all) {
    const entry = entries.find(item => !used.has(item.id) && item.identity === element.identity && item.fingerprint === element.fingerprint)
    if (entry) { used.add(entry.id); matches.set(element, entry) }
  }
  for (const element of all) {
    let entry = matches.get(element)
    entry ??= entries.find(item => !used.has(item.id) && item.identity === element.identity)
    if (!entry) { entry = { id: `EL-${String(next++).padStart(6, '0')}`, identity: element.identity }; entries.push(entry) }
    Object.assign(entry, { fingerprint: element.fingerprint, active: true })
    used.add(entry.id)
    element.id = entry.id
  }
  return { next, entries }
}

export function routeInventory(appSource) {
  const imports = new Map([...appSource.matchAll(/const\s+(\w+)\s*=\s*(?:import\.meta\.env\.DEV\s*\?\s*)?lazy\(\(\)\s*=>\s*import\('([^']+)'\)/g)].map(match => [match[1], match[2].replace(/^\.\//, '') + '.jsx']))
  const routes = []
  const ast = parseAst(appSource, { lang: 'jsx' }, 'App.jsx')
  walk(ast, (node, parents) => {
    if (node.type !== 'JSXElement' || tagName(node.openingElement.name) !== 'Route') return
    const pathAttr = attribute(node, 'path')
    const path = pathAttr?.value?.value ?? (attribute(node, 'index') ? '/' : null)
    if (path == null) return
    const gated = parents.some(parent => parent.type === 'JSXElement' && tagName(parent.openingElement.name) === 'Route' && appSource.slice(attribute(parent, 'element')?.start ?? 0, attribute(parent, 'element')?.end ?? 0).includes('<AdminRoutes'))
    const element = attribute(node, 'element')
    if (!element) return
    walk(element.value, child => { if (child.type === 'JSXElement' && imports.has(tagName(child.openingElement.name))) routes.push({ path: path.startsWith('/') ? path : '/' + path, file: imports.get(tagName(child.openingElement.name)), roles: gated ? ['admin'] : ['admin', 'guest'], conditional: /Pokedex/.test(tagName(child.openingElement.name)) ? 'Guest access depends on public visibility settings.' : '' }) })
  })
  return routes
}

export function classifyModuleVisibility(modules, routes, sources) {
  const graph = new Map()
  const moduleByFile = new Map(modules.map(module => [module.file, module]))
  for (const [file, source] of sources) {
    const imports = []
    walk(parseAst(source, { lang: file.endsWith('.jsx') ? 'jsx' : 'js' }, file), node => {
      const path = node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ImportExpression' ? node.source?.value : null
      if (typeof path !== 'string' || !path.startsWith('.')) return
      const base = posix.normalize(posix.join(posix.dirname(file), path))
      const target = [base, base + '.jsx', base + '.js', base + '/index.js'].find(candidate => sources.has(candidate))
      if (target) {
        let roles = ['admin', 'guest']
        if (node.type === 'ImportDeclaration' && node.specifiers.length) {
          const usages = node.specifiers.map(specifier => moduleByFile.get(file)?.elements.filter(element => element.tag === specifier.local.name || element.tag.startsWith(specifier.local.name + '.')) || [])
          // A component imported only under a known admin-only JSX branch does
          // not become guest-visible merely because its parent module is shared.
          if (usages.every(matches => matches.length)) roles = [...new Set(usages.flat().flatMap(element => element.roles))]
        }
        imports.push({ target, roles })
      }
    })
    graph.set(file, imports)
  }
  // App's lazy imports are not shared reachability: their guards live in routes.
  // Seed the common shell/context providers separately, then follow dependencies.
  const sharedShell = ['components/Layout.jsx', 'contexts/AuthContext.jsx', 'contexts/SettingsContext.jsx', 'contexts/ConfirmDialogContext.jsx']
  function reachable(role) {
    const pending = [...sharedShell, ...routes.filter(route => route.roles.includes(role)).map(route => route.file)]
    const seen = new Set()
    while (pending.length) { const file = pending.pop(); if (seen.has(file)) continue; seen.add(file); pending.push(...(graph.get(file) || []).filter(edge => edge.roles.includes(role)).map(edge => edge.target)) }
    return seen
  }
  const guest = reachable('guest'), admin = reachable('admin')
  for (const module of modules) {
    module.visibility = guest.has(module.file) ? module.routes?.length && module.routes.every(route => route.conditional) ? 'conditional' : 'guest-visible' : admin.has(module.file) ? 'admin-only' : 'unrouted'
    module.roles = module.visibility === 'admin-only' ? ['admin'] : ['admin', 'guest']
  }
}
