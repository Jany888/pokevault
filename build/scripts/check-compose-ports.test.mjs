import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { checkComposePorts } from './check-compose-ports.mjs'

const composeUrl = new URL('../../docker-compose.yml', import.meta.url)
const compose = await readFile(composeUrl, 'utf8')

function replaceOnce(source, search, replacement) {
  assert.ok(source.includes(search), `Expected compose fixture to include ${search}`)
  return source.replace(search, replacement)
}

test('the current compose host-port mappings are correct', () => {
  assert.deepEqual(checkComposePorts(compose), [])
})

test('runtime Compose starts the local image without depending on source files', () => {
  // Renaming the deployment directory must not silently create a second project
  // which collides with the fixed, existing container and its persistent data.
  assert.match(compose, /^name: pokevault\s*$/m)
  assert.match(compose, /^ {4}container_name: pokevault\s*$/m)
  assert.match(compose, /^ {4}image: pokevault:local\s*$/m)
  assert.match(compose, /^ {4}pull_policy: never\s*$/m)
  assert.doesNotMatch(compose, /^\s*(build|env_file|include|extends|configs|secrets):/m)
  assert.doesNotMatch(compose, /^\s*(source|context):.*build|^\s*-\s*\.\/build.*:/m)
  assert.doesNotMatch(compose, /ghcr\.io|POKECOLLECTOR_VERSION/)
  assert.equal(existsSync(new URL('../../docker-compose.build.yml', import.meta.url)), false)
})

test('the optional build overlay uses the disposable source directory', async () => {
  const overlay = await readFile(new URL('../docker-compose.build.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(overlay, /^name:/m, 'the build overlay must retain the runtime project identity')
  assert.match(overlay, /^ {6}context: \.\/build\s*$/m)
  assert.match(overlay, /^ {6}dockerfile: Dockerfile\s*$/m)
  assert.doesNotMatch(overlay, /^\s*(volumes|environment|ports):/m)
  assert.equal(existsSync(new URL('../Dockerfile', import.meta.url)), true)
})

test('persistent mounts keep their existing locations beside runtime Compose', () => {
  assert.ok(compose.includes('source: ${DB_FOLDER:-./db}'))
  assert.ok(compose.includes('- ./backups:/app/backups'))
  assert.ok(compose.includes('- ./data:/app/data'))
})

test('the app requires the colon default form so an empty variable keeps the stable host port', () => {
  const mutated = replaceOnce(compose, '${FRONTEND_PORT:-3000}', '${FRONTEND_PORT-3000}')

  assert.ok(checkComposePorts(mutated).length > 0)
})

test('the app requires the expected published-port default', () => {
  const mutated = replaceOnce(compose, '${FRONTEND_PORT:-3000}', '${FRONTEND_PORT:-9000}')

  assert.ok(checkComposePorts(mutated).length > 0)
})

test('the app rejects a fully hardcoded port mapping', () => {
  const mutated = replaceOnce(compose, '"${FRONTEND_PORT:-3000}:80"', '"3000:80"')

  assert.ok(checkComposePorts(mutated).length > 0)
})

test('the app requires the expected container port', () => {
  const mutated = replaceOnce(compose, '"${FRONTEND_PORT:-3000}:80"', '"${FRONTEND_PORT:-3000}:8080"')

  assert.ok(checkComposePorts(mutated).length > 0)
})

test('publishing an additional API or database port is rejected', () => {
  const mutated = replaceOnce(
    compose,
    '      - "${FRONTEND_PORT:-3000}:80"',
    '      - "5432:5432"\n      - "${FRONTEND_PORT:-3000}:80"',
  )

  assert.ok(checkComposePorts(mutated).length > 0)
})

test('the mapping only counts inside the service ports list', () => {
  const mutated = replaceOnce(
    compose,
    '      - "${FRONTEND_PORT:-3000}:80"',
    '      - "${FRONTEND_PORT-3000}:80"\n    x-port-check:\n      - "${FRONTEND_PORT:-3000}:80"',
  )

  assert.ok(checkComposePorts(mutated).length > 0)
})

test('a service-shaped block outside the services section cannot stand in for a service', () => {
  const decoy = 'x-templates:\n  app:\n    ports:\n      - "${FRONTEND_PORT:-3000}:80"\n\n'

  // The decoy is ignored and the real services still satisfy the check.
  assert.deepEqual(checkComposePorts(decoy + compose), [])

  // The decoy cannot mask a real service that is broken.
  const broken = replaceOnce(compose, '${FRONTEND_PORT:-3000}', '${FRONTEND_PORT-3000}')
  assert.ok(checkComposePorts(decoy + broken).length > 0)
})

test('an unrelated compose setting is not reported', () => {
  const mutated = replaceOnce(compose, '${OPENAI_SCANNER_ENABLED:-false}', '${OPENAI_SCANNER_ENABLED:-true}')

  assert.deepEqual(checkComposePorts(mutated), [])
})

test('the obsolete public-mode environment switch is not exposed', () => {
  assert.doesNotMatch(compose, /^\s*PUBLIC_MODE:/m)
})

test('a separate PostgreSQL service is rejected', () => {
  const mutated = compose.replace(/^services:\r?$/m, 'services:\n  postgres:\n    image: postgres:18-alpine')

  assert.ok(checkComposePorts(mutated).length > 0)
})
