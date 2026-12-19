/**
 * Build a standalone static HTML PokeVault Live Demo for GitHub Pages (zero backend required).
 * Output directory: build/frontend/dist-demo/ (index.html, demo.js, 404.html, .nojekyll).
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
import { compile } from '@tailwindcss/node'
import { Scanner } from '@tailwindcss/oxide'

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(frontend, '../..')
const sourceRoot = resolve(frontend, 'src')
const helperRoot = resolve(frontend, 'scripts/design-reference')
const demoRoot = resolve(frontend, 'scripts/live-demo')
const outDir = resolve(frontend, 'dist-demo')

const read = path => readFileSync(path, 'utf8')
const slash = path => path.replaceAll('\\', '/')

const pokeballSvg = read(resolve(frontend, 'public/pokeball.svg'))
const pokeball = 'data:image/svg+xml,' + encodeURIComponent(pokeballSvg)
const placeholder = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="26" fill="#e3000b"/><path d="M6 32h52" stroke="white" stroke-width="4"/><circle cx="32" cy="32" r="8" fill="white"/></svg>',
)

const apiExports = [...read(resolve(sourceRoot, 'api/client.js')).matchAll(/^export\s+(?:(?:async\s+)?function|const|let|var)\s+(\w+)/gm)].map(match => match[1])

const bundle = await rolldown({
  input: resolve(demoRoot, 'app.jsx'),
  platform: 'browser',
  transform: {
    jsx: 'react-jsx',
    define: {
      'import.meta.env.DEV': 'false',
      'import.meta.hot': 'false',
      'process.env.NODE_ENV': '"production"',
    },
  },
  onLog(level, log, handler) {
    if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.message.includes('"use client"')) return
    handler(level, log)
  },
  plugins: [{
    name: 'pokevault-live-demo',
    resolveId(id, importer) {
      const target = slash(id.startsWith('.') && importer ? resolve(dirname(importer), id) : id)
      if (/contexts\/(AuthContext|SettingsContext|ShoppingCartContext)(\.jsx)?$/.test(target)) {
        return resolve(helperRoot, 'demo-context.mjs')
      }
      if (/\/api\/client(\.js)?$/.test(target)) {
        return '\0live-demo-api'
      }
    },
    load(id) {
      if (id === '\0live-demo-api') {
        return (
          `import { requestDemo, demoHttp } from ${JSON.stringify(slash(resolve(helperRoot, 'demo-api.mjs')))};\n` +
          `export default demoHttp;\n` +
          apiExports
            .map(name => `export const ${name} = ${name === 'getApiErrorMessage' ? '(error) => error?.message || "Offline live demo"' : `(...args) => requestDemo(${JSON.stringify(name)}, args)`};`)
            .join('\n')
        )
      }
    },
    transform(code, id) {
      if (!slash(id).startsWith(slash(sourceRoot) + '/')) return
      let updated = code
        .replace(/(['"])\/pokeball\.svg\1/g, () => JSON.stringify(pokeball))
        .replace(/(['"])\/proxy-placeholder\.png\1/g, () => JSON.stringify(pokeball))
        .replace(/`https:\/\/raw\.githubusercontent\.com\/PokeAPI\/sprites\/[^`]+`/g, () => JSON.stringify(placeholder))
      if (slash(id).endsWith('/utils/imageUrl.js')) {
        updated = updated
          .replace(/`\/api\/images\/[^`]+`/g, () => JSON.stringify(pokeball))
          .replace(/(['"])\/cardback\.jpg\1/g, () => JSON.stringify(placeholder))
      }
      return { code: updated }
    },
  }],
})

let jsCode
try {
  const generated = await bundle.generate({ format: 'iife', minify: true, codeSplitting: false })
  jsCode = generated.output.find(item => item.type === 'chunk').code
} finally {
  await bundle.close()
}

const styleFiles = ['index.css', 'components/card-system/tokens.css', 'components/card-system/styles.css']
const styles = styleFiles.map(file => read(resolve(sourceRoot, file))).join('\n')
const compiler = await compile(styles, { base: sourceRoot, from: resolve(sourceRoot, 'index.css'), onDependency() {} })
const scanner = new Scanner({
  sources: [
    { base: sourceRoot, pattern: '**/*.{js,jsx,css}', negated: false },
    { base: demoRoot, pattern: '*.{js,jsx}', negated: false },
  ],
})
const css = compiler.build(scanner.scan())
const inlineFontCss = filename => read(resolve(frontend, 'public/fonts', filename)).replace(
  /url\(\/fonts\/([^)]+)\)/g,
  (_, name) => `url(data:font/woff2;base64,${readFileSync(resolve(frontend, 'public/fonts', name)).toString('base64')})`,
)
const fonts = [
  inlineFontCss('inter.css'),
  existsSync(resolve(frontend, 'public/fonts/logo-fonts.css')) ? inlineFontCss('logo-fonts.css') : '',
].filter(Boolean).join('\n')

const version = read(resolve(root, 'build/VERSION')).trim()
const html = `<!DOCTYPE html>
<html lang="en" data-theme="default">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PokeVault v${version} — Interactive Live Demo</title>
  <meta name="description" content="Interactive offline demo of PokeVault — self-hosted Pokémon card collection manager with Binders, 3D Binder Planner, Cardmarket Shops, Proxy Generator, Saved Views, Pokédex, and Scanner." />
  <link rel="icon" type="image/svg+xml" href="${pokeball}" />
  <style>${fonts}\n${css}</style>
</head>
<body class="bg-bg text-text-primary antialiased">
  <div id="root"></div>
  <script src="./demo.js" defer></script>
</body>
</html>
`

rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
writeFileSync(resolve(outDir, 'index.html'), html)
writeFileSync(resolve(outDir, '404.html'), html)
writeFileSync(resolve(outDir, 'demo.js'), jsCode)
writeFileSync(resolve(outDir, '.nojekyll'), '')

const sizeMb = ((Buffer.byteLength(html) + Buffer.byteLength(jsCode)) / (1024 * 1024)).toFixed(2)
console.log(`Built PokeVault Live Demo (v${version}) to build/frontend/dist-demo/ (${sizeMb} MiB total).`)
