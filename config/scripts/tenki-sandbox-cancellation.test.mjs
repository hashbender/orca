import { spawn } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listRecoverableAllocations } from './tenki-sandbox-allocation.mjs'

const SESSION_ID = '018f62b8-4bcc-7c87-a877-32d9bd9ab92a'
const temporaryPaths = []

afterEach(async () => {
  await Promise.all(
    temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  )
})

describe.skipIf(process.platform === 'win32')('Tenki recipe cancellation recovery', () => {
  it('recovers a cancelled create after its allocation journal is durable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-tenki-cancel-'))
    temporaryPaths.push(root)
    const stateRoot = join(root, 'sessions')
    const tenkiPath = join(root, 'tenki')
    await writeFakeTenki(tenkiPath)
    const recipePath = join(import.meta.dirname, 'tenki-sandbox-recipe.mjs')
    const child = spawn(process.execPath, [recipePath, 'create'], {
      detached: true,
      env: {
        ...process.env,
        ORCA_RECIPE_RESULT_SCHEMA_VERSION: '2',
        ORCA_VM_PARENT_PID: String(process.pid),
        ORCA_REPO_URL: 'https://example.com/repo.git',
        ORCA_REPO_REF: 'refs/heads/main',
        ORCA_REPO_REF_HEAD: 'a'.repeat(40),
        ORCA_REPO_BRANCH: 'main',
        TENKI_ORCA_COMMAND: tenkiPath,
        TENKI_ORCA_STATE_ROOT: stateRoot
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout.resume()
    child.stderr.resume()
    const allocationPath = join(stateRoot, SESSION_ID, 'allocation.json')
    const allocation = await waitForAllocation(allocationPath)
    expect(allocation).toMatchObject({ state: 'pending', ownerPid: child.pid })

    const closed = new Promise((resolveClose) => child.once('close', resolveClose))
    process.kill(-child.pid, 'SIGTERM')
    await closed

    await expect(listRecoverableAllocations({ stateRoot })).resolves.toEqual([
      expect.objectContaining({ sessionId: SESSION_ID, state: 'pending' })
    ])
  })
})

async function waitForAllocation(path) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      return JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error
      }
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 10))
  }
  throw new Error('Tenki allocation journal was not written before timeout.')
}

async function writeFakeTenki(path) {
  await writeFile(
    path,
    `#!/usr/bin/env node
const args = process.argv.slice(2)
const action = args[1]
if (action === 'create') console.log(JSON.stringify({id:'${SESSION_ID}'}))
else if (action === 'get') console.log(JSON.stringify({status:'RUNNING'}))
else if (action === 'exec') setInterval(() => {}, 1000)
else { console.error('unexpected action ' + action); process.exit(1) }
`
  )
  await chmod(path, 0o755)
}
