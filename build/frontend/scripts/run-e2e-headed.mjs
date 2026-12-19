import { spawnSync } from 'node:child_process'

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const extraArgs = process.argv.slice(2)
const result = spawnSync(
  npx,
  ['playwright', 'test', '--config=playwright.e2e.config.js', '--project=desktop', '--headed', '--workers=1', ...extraArgs],
  {
    stdio: 'inherit',
    env: { ...process.env, E2E_SLOWMO: process.env.E2E_SLOWMO || '200' },
  },
)
process.exit(result.status ?? 1)
