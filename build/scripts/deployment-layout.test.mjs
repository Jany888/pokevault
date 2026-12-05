import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '../..')
const standalone = process.env.COMPOSE_TEST_EXECUTABLE
const command = standalone || 'docker'
const prefix = standalone ? [] : ['compose']
const composeAvailable = spawnSync(command, [...prefix, 'version'], { encoding: 'utf8' }).status === 0

function deployment(t) {
  const directory = mkdtempSync(resolve(tmpdir(), 'pokevault-deployment-'))
  t.after(() => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))
    rmSync(directory, { recursive: true, force: true })
  })
  copyFileSync(resolve(root, 'docker-compose.yml'), resolve(directory, 'docker-compose.yml'))
  writeFileSync(resolve(directory, '.env'), 'DB_FOLDER=./db\nFRONTEND_PORT=3000\n')
  for (const name of ['db', 'data', 'backups']) mkdirSync(resolve(directory, name))
  return directory
}

function configuration(directory, overlay = false) {
  const env = { ...process.env, DB_FOLDER: '', FRONTEND_PORT: '' }
  delete env.COMPOSE_FILE
  const files = ['-f', 'docker-compose.yml', ...(overlay ? ['-f', 'build/docker-compose.build.yml'] : [])]
  const result = spawnSync(command, [...prefix, '-p', 'deployment-layout-test', ...files, 'config', '--format', 'json'], {
    cwd: directory, env, encoding: 'utf8', timeout: 30000,
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout).services.app
}

test('runtime Compose config works with the build directory absent', { skip: !composeAvailable }, t => {
  const directory = deployment(t)
  assert.equal(existsSync(resolve(directory, 'build')), false)
  const app = configuration(directory)
  assert.equal(app.image, 'pokevault:local')
  assert.equal(app.pull_policy, 'never')
  assert.equal(app.build, undefined)
  assert.equal(resolve(app.volumes.find(volume => volume.target === '/app/db').source), resolve(directory, 'db'))
  assert.equal(resolve(app.volumes.find(volume => volume.target === '/app/data').source), resolve(directory, 'data'))
  for (const volume of app.volumes) {
    assert.equal(volume.type, 'bind')
    assert.ok(resolve(volume.source).startsWith(directory + sep))
    assert.ok(!resolve(volume.source).includes(`${sep}build${sep}`))
  }
})

test('adding the build overlay preserves runtime storage locations', { skip: !composeAvailable }, t => {
  const directory = deployment(t)
  mkdirSync(resolve(directory, 'build'))
  copyFileSync(resolve(root, 'build/docker-compose.build.yml'), resolve(directory, 'build/docker-compose.build.yml'))
  const runtime = configuration(directory)
  const builder = configuration(directory, true)
  assert.equal(resolve(builder.build.context), resolve(directory, 'build'))
  assert.equal(builder.build.dockerfile, 'Dockerfile')
  assert.deepEqual(builder.volumes, runtime.volumes)
  assert.deepEqual(builder.environment, runtime.environment)
  assert.equal(builder.image, runtime.image)
})

test('every local COPY input is inside the disposable Docker build context', () => {
  const context = resolve(root, 'build')
  const dockerfile = readFileSync(resolve(context, 'Dockerfile'), 'utf8')
  for (const line of dockerfile.split(/\r?\n/)) {
    if (!line.startsWith('COPY ') || line.startsWith('COPY --from=')) continue
    const source = line.split(/\s+/)[1]
    if (source.includes('*')) {
      assert.equal(source, 'frontend/package*.json')
      assert.ok(existsSync(resolve(context, 'frontend/package.json')))
      assert.ok(existsSync(resolve(context, 'frontend/package-lock.json')))
    } else {
      assert.ok(existsSync(resolve(context, source)), `Missing build input: ${source}`)
      assert.ok(resolve(context, source).startsWith(context + sep))
    }
  }
})
