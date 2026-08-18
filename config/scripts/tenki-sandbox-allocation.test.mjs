import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  listRecoverableAllocations,
  markSandboxAllocation,
  recordSandboxAllocation,
  sessionStateDirectory
} from './tenki-sandbox-allocation.mjs'

const SESSION_ID = '018f62b8-4bcc-7c87-a877-32d9bd9ab92a'
const temporaryPaths = []

afterEach(async () => {
  await Promise.all(
    temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  )
})

describe('Tenki allocation journal', () => {
  it('retains the exact UUID for recovery after its owner exits', async () => {
    const options = await journalOptions()
    await recordSandboxAllocation(SESSION_ID, options)

    await expect(listRecoverableAllocations(options)).resolves.toEqual([
      expect.objectContaining({ sessionId: SESSION_ID, state: 'pending' })
    ])
    const persisted = JSON.parse(
      await readFile(join(sessionStateDirectory(SESSION_ID, options), 'allocation.json'), 'utf8')
    )
    expect(persisted.sessionId).toBe(SESSION_ID)
  })

  it('does not recover a published runtime', async () => {
    const options = await journalOptions()
    await recordSandboxAllocation(SESSION_ID, options)
    await markSandboxAllocation(SESSION_ID, 'published', options)

    await expect(listRecoverableAllocations(options)).resolves.toEqual([])
  })

  it('recovers an unadopted handoff after its Orca parent exits', async () => {
    const options = await journalOptions()
    await recordSandboxAllocation(SESSION_ID, options)
    await markSandboxAllocation(SESSION_ID, 'handoff', options)

    await expect(listRecoverableAllocations(options)).resolves.toEqual([
      expect.objectContaining({ sessionId: SESSION_ID, state: 'handoff' })
    ])
  })

  it('does not recover an allocation while its owner process is alive', async () => {
    const options = { ...(await journalOptions()), ownerPid: process.pid }
    await recordSandboxAllocation(SESSION_ID, options)

    await expect(listRecoverableAllocations(options)).resolves.toEqual([])
  })
})

async function journalOptions() {
  const stateRoot = await mkdtemp(join(tmpdir(), 'orca-tenki-journal-'))
  temporaryPaths.push(stateRoot)
  return { stateRoot, ownerPid: 2_147_483_647, now: 1_000 }
}
