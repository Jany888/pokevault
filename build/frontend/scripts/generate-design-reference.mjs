import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { rolldown } from 'rolldown'
import { compile } from '@tailwindcss/node'
import { Scanner } from '@tailwindcss/oxide'
import { assignIds, classifyModuleVisibility, extractModule, hash, routeInventory } from './design-reference/model.mjs'

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(frontend, '../..')
const sourceRoot = resolve(frontend, 'src')
const helperRoot = resolve(frontend, 'scripts/design-reference')
const output = resolve(root, 'build/docs/design-reference.html')
const indexPath = resolve(root, 'build/docs/design-reference.index.json')
const registryPath = resolve(root, '.github/design-reference/ids.json')
const check = process.argv.includes('--check')
if (process.argv.slice(2).some(arg => arg !== '--check')) throw new Error('Usage: node build/frontend/scripts/generate-design-reference.mjs [--check]')
const read = path => readFileSync(path, 'utf8')
const slash = path => path.replaceAll('\\', '/')
function filesIn(directory) {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en')).flatMap(item => item.isDirectory() ? filesIn(resolve(directory, item.name)) : [resolve(directory, item.name)])
}

const translations = JSON.parse(read(resolve(sourceRoot, 'i18n/locales/en.json')))
const modules = filesIn(sourceRoot).filter(file => /\.jsx$/.test(file) && !/\.test\./.test(file)).map(file => extractModule(slash(relative(sourceRoot, file)), read(file), translations))
const registry = assignIds(modules, existsSync(registryPath) ? JSON.parse(read(registryPath)) : undefined)
const routes = routeInventory(read(resolve(sourceRoot, 'App.jsx')))
for (const module of modules) {
  module.routes = routes.filter(route => route.file === module.file)
  module.category = module.file.startsWith('pages/') || module.routes.length ? 'Views' : module.file.startsWith('components/ui/') ? 'UI primitives' : module.file.includes('card-system/') || module.file.includes('Card') ? 'Cards' : module.file.startsWith('contexts/') || ['App.jsx', 'main.jsx'].includes(module.file) ? 'Application shell' : 'Components'
  module.roles = module.routes.length && module.routes.every(route => !route.roles.includes('guest')) ? ['admin'] : ['admin', 'guest']
  const rootElement = module.elements.filter(element => element.kind !== 'component').sort((a, b) => Number(b.owner === module.name) - Number(a.owner === module.name) || b.sourceLength - a.sourceLength)[0]
  module.preview = rootElement?.preview
  module.previewId = rootElement?.id
  delete module.ast
}
const sourceModules = new Map(filesIn(sourceRoot).filter(file => /\.(js|jsx)$/.test(file) && !/\.test\./.test(file)).map(file => [slash(relative(sourceRoot, file)), read(file)]))
classifyModuleVisibility(modules, routes, sourceModules)

// Render the actual shared React primitives with demo-only context, without mounting
// the app, fetching APIs, or reading authentication/runtime files.
const cache = resolve(frontend, '.cache/design-reference')
mkdirSync(cache, { recursive: true })
const fixtureBundle = await rolldown({
  input: resolve(helperRoot, 'fixtures.jsx'), platform: 'node',
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/server'],
  transform: { jsx: 'react-jsx', define: { 'import.meta.env.DEV': 'false' } },
  plugins: [{ name: 'design-demo-context', resolveId(id, importer) { const target = slash(id.startsWith('.') && importer ? resolve(dirname(importer), id) : id); if (/contexts\/(AuthContext|SettingsContext|ShoppingCartContext)(\.jsx)?$/.test(target)) return resolve(helperRoot, 'demo-context.mjs') } }],
})
let fixtures
try {
  const bundle = await fixtureBundle.write({ file: resolve(cache, 'fixtures.mjs'), format: 'esm', sourcemap: false })
  const entry = bundle.output.find(item => item.type === 'chunk' && item.isEntry)
  fixtures = (await import(pathToFileURL(resolve(cache, 'fixtures.mjs')).href + '?v=' + hash(entry.code))).makeFixtures()
} finally { await fixtureBundle.close() }

const apiExports = [...read(resolve(sourceRoot, 'api/client.js')).matchAll(/^export\s+(?:(?:async\s+)?function|const|let|var)\s+(\w+)/gm)].map(match => match[1])
const liveBundle = await rolldown({
  input: resolve(helperRoot, 'live-windows.jsx'), platform: 'browser',
  transform: { jsx: 'react-jsx', define: { 'import.meta.env.DEV': 'false', 'import.meta.hot': 'false', 'process.env.NODE_ENV': '"production"' } },
  onLog(level, log, handler) {
    // This bundle is entirely client-side; React Server Component boundary
    // directives have no meaning here. Preserve every other build diagnostic.
    if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.message.includes('"use client"')) return
    handler(level, log)
  },
  plugins: [{ name: 'offline-design-only', resolveId(id, importer) {
    const target = slash(id.startsWith('.') && importer ? resolve(dirname(importer), id) : id)
    if (/contexts\/(AuthContext|SettingsContext|ShoppingCartContext)(\.jsx)?$/.test(target)) return resolve(helperRoot, 'demo-context.mjs')
    if (/hooks\/useTheme(\.js)?$/.test(target)) return resolve(helperRoot, 'demo-theme.mjs')
    if (/\/api\/client(\.js)?$/.test(target)) return '\0offline-reference-api'
  }, load(id) {
    if (id === '\0offline-reference-api') return `import { requestDemo, demoHttp } from ${JSON.stringify(slash(resolve(helperRoot, 'demo-api.mjs')))};\nexport default demoHttp;\n` + apiExports.map(name => `export const ${name} = ${name === 'getApiErrorMessage' ? '(error) => error?.message || "Offline design preview"' : `(...args) => requestDemo(${JSON.stringify(name)}, args)`};`).join('\n')
  }, transform(code, id) {
    if (!slash(id).startsWith(slash(sourceRoot) + '/')) return
    const pokeball = 'data:image/svg+xml,' + encodeURIComponent(read(resolve(frontend, 'public/pokeball.svg')))
    const placeholder = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="26" fill="#e3000b"/><path d="M6 32h52" stroke="white" stroke-width="4"/><circle cx="32" cy="32" r="8" fill="white"/></svg>')
    let updated = code.replace(/(['"])\/pokeball\.svg\1/g, () => JSON.stringify(pokeball)).replace(/(['"])\/proxy-placeholder\.png\1/g, () => JSON.stringify(pokeball)).replace(/`https:\/\/raw\.githubusercontent\.com\/PokeAPI\/sprites\/[^`]+`/g, () => JSON.stringify(placeholder))
    if (slash(id).endsWith('/utils/imageUrl.js')) updated = updated.replace(/`\/api\/images\/[^`]+`/g, () => JSON.stringify(pokeball)).replace(/(['"])\/cardback\.jpg\1/g, () => JSON.stringify(placeholder))
    // The production list page assumes one instance. This catalog mounts binder
    // and deck pages together, so scope its two fixed form IDs in the demo bundle.
    if (slash(id).endsWith('/components/checklists/ChecklistManager.jsx')) {
      if (!updated.includes('function Lists({ kind }) {')) throw new Error('Review the catalog list-page ID adapter after the source signature change')
      updated = 'import { useId as useReferenceId } from "react";\n' + updated.replace('function Lists({ kind }) {', 'function Lists({ kind }) {\n  const referenceScope = useReferenceId()')
      updated = updated.replace(/(id|htmlFor|aria-describedby)="(list-search(?:-help)?)"/g, (_, attribute, value) => `${attribute}={\`\${referenceScope}-${value}\`}`)
    }
    return { code: updated }
  } }],
})
let liveScript
try { liveScript = (await liveBundle.generate({ format: 'iife', minify: true, codeSplitting: false })).output.find(item => item.type === 'chunk').code }
finally { await liveBundle.close() }

const themes = [...read(resolve(sourceRoot, 'hooks/useTheme.js')).matchAll(/id:\s*'([^']+)',\s*label:\s*'([^']+)',\s*color:\s*'([^']+)'(?:,\s*emoji:\s*'([^']+)')?/g)].map(([, id, label, color, emoji]) => ({ id, label, color, emoji: emoji || '' }))
if (!themes.length) throw new Error('No selectable themes discovered; inspect useTheme.js before generating')
const styleFiles = ['index.css', 'components/card-system/tokens.css', 'components/card-system/styles.css']
const styles = styleFiles.map(file => read(resolve(sourceRoot, file))).join('\n')
const tokens = []
for (const file of styleFiles) {
  const source = read(resolve(sourceRoot, file))
  for (const rootBlock of source.matchAll(/:root\s*\{([^}]+)\}/g)) for (const declaration of rootBlock[1].matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) {
    const token = declaration[1]
    if (!tokens.some(item => item.token === token)) tokens.push({ token, id: 'TOKEN-' + token.slice(2), title: token, file: 'src/' + file, line: source.slice(0, rootBlock.index + rootBlock[0].indexOf(token)).split('\n').length })
  }
}
const compiler = await compile(styles, { base: sourceRoot, from: resolve(sourceRoot, 'index.css'), onDependency() {} })
const scanner = new Scanner({ sources: [{ base: sourceRoot, pattern: '**/*.{js,jsx,css}', negated: false }, { base: helperRoot, pattern: '*.{jsx,html}', negated: false }] })
const css = compiler.build(scanner.scan())
const inlineFontCss = filename => read(resolve(frontend, 'public/fonts', filename)).replace(/url\(\/fonts\/([^)]+)\)/g, (_, name) => `url(data:font/woff2;base64,${readFileSync(resolve(frontend, 'public/fonts', name)).toString('base64')})`)
const fonts = [inlineFontCss('inter.css'), existsSync(resolve(frontend, 'public/fonts/logo-fonts.css')) ? inlineFontCss('logo-fonts.css') : ''].filter(Boolean).join('\n')

const inputs = [...filesIn(sourceRoot).filter(file => /\.(jsx?|css)$/.test(file) && !/\.test\./.test(file)), ...filesIn(helperRoot), resolve(frontend, 'scripts/generate-design-reference.mjs'), resolve(frontend, 'tailwind.config.js'), resolve(frontend, 'package.json'), resolve(frontend, 'package-lock.json'), resolve(frontend, 'public/fonts/inter.css'), ...(existsSync(resolve(frontend, 'public/fonts/logo-fonts.css')) ? [resolve(frontend, 'public/fonts/logo-fonts.css')] : []), resolve(frontend, 'public/pokeball.svg'), resolve(sourceRoot, 'i18n/locales/en.json'), resolve(root, 'build/VERSION')]
const sourceHashes = Object.fromEntries([...new Set(inputs)].sort().map(file => [slash(relative(root, file)), hash(readFileSync(file))]))
const data = { schema: 1, version: read(resolve(root, 'build/VERSION')).trim(), sourceHash: hash(JSON.stringify(sourceHashes)), sourceHashes, themes, tokens, routes, fixtures, modules }
const json = JSON.stringify(data).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
const html = read(resolve(helperRoot, 'template.html')).replace('/* SOURCE_STYLES */', () => fonts + '\n' + css).replace('/* CATALOG_STYLES */', () => read(resolve(helperRoot, 'catalog.css'))).replace('/* CATALOG_DATA */', () => json).replace('/* CATALOG_APP */', () => read(resolve(helperRoot, 'catalog.js'))).replace('/* LIVE_WINDOWS */', () => liveScript.replace(/<\/script/gi, '<\\/script'))
// The compact index is the agent lookup surface; previews stay in the HTML only.
const index = { schema: 1, version: data.version, sourceHash: data.sourceHash, sourceHashes, themes, tokens, routes, fixtures: fixtures.map(({ preview, ...item }) => item), modules: modules.map(({ elements, preview, ...module }) => ({ ...module, elements: elements.map(({ preview, snippet, ...element }) => element) })) }
const outputs = [[output, html], [indexPath, JSON.stringify(index, null, 2) + '\n'], [registryPath, JSON.stringify(registry, null, 2) + '\n']]
const stale = outputs.filter(([path, content]) => !existsSync(path) || read(path) !== content)
if (check && stale.length) throw new Error(`Design reference is stale: ${stale.map(([path]) => slash(relative(root, path))).join(', ')}. Run npm run design:generate in build/frontend.`)
if (!check) for (const [path, content] of outputs) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content) }
console.log(`${check ? 'Verified' : 'Generated'} design reference: ${modules.length} JSX modules, ${modules.reduce((sum, module) => sum + module.elements.length, 0)} source elements, ${fixtures.length} curated references, ${themes.length} themes. ${(Buffer.byteLength(html) / 1024 / 1024).toFixed(2)} MiB standalone HTML.`)
