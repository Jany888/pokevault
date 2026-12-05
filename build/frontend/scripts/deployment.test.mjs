import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const root = new URL('../', import.meta.url)
const read = name => fs.readFileSync(new URL(name, root), 'utf8')

test('shipped frontend CSP permits only the configured application services', () => {
  const nginx = read('nginx.conf')
  const policy = nginx.match(/add_header Content-Security-Policy "([^"]+)" always;/)?.[1]
  assert.ok(policy, 'production CSP must be explicit')
  const directives = Object.fromEntries(policy.split(';').map(part => part.trim().split(/\s+/)).filter(parts => parts[0]).map(([name, ...values]) => [name, values]))
  assert.deepEqual(directives['connect-src'], [
    "'self'",
    'https://generativelanguage.googleapis.com',
  ])
  assert.deepEqual(directives['script-src'], ["'self'"])
  assert.deepEqual(directives['font-src'], ["'self'"])
  assert.ok(directives['img-src'].includes('https://static.tcgcollector.com'))
})

test('Inter fonts and their license ship locally without external font requests', () => {
  const html = read('index.html')
  assert.ok(!html.includes('fonts.googleapis.com'))
  assert.ok(!html.includes('fonts.gstatic.com'))
  assert.match(html, /href="\/fonts\/inter\.css\?v=[a-f0-9]+"/)
  const css = read('public/fonts/inter.css')
  assert.ok(!css.includes('https://'))
  const fonts = [...css.matchAll(/url\(\/fonts\/([^)]*)\)/g)].map(match => match[1])
  assert.ok(fonts.length > 0)
  for (const font of new Set(fonts)) assert.equal(fs.readFileSync(new URL(`public/fonts/${font}`, root)).subarray(0, 4).toString(), 'wOF2')
  assert.match(read('public/fonts/OFL.txt'), /SIL OPEN FONT LICENSE/)
})
