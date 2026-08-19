import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertSupportedPlatform, buildCreateArgs } from './tenki-sandbox-configuration.mjs'
import {
  adoptSandbox,
  createSandbox,
  destroySandbox,
  recoverAbandonedAllocations,
  recipeParentProcessId,
  resumeSandbox,
  sessionIdsFromPersistedUserData,
  sessionIdFromPayload,
  suspendSandbox,
  waitForSessionStatus
} from './tenki-sandbox-recipe.mjs'

const SESSION_ID = '018f62b8-4bcc-7c87-a877-32d9bd9ab92a'
const SECOND_SESSION_ID = '028f62b8-4bcc-7c87-a877-32d9bd9ab92a'
const temporaryPaths = []
const RESULT = {
  schemaVersion: 2,
  checkoutMode: 'provisioned-root',
  connection: {
    type: 'ssh',
    projectRoot: '/home/tenki/workspaces/orca',
    target: {
      label: 'Tenki',
      host: 'tenki-session',
      port: 22,
      username: 'tenki',
      identityFile: '/keys/identity',
      certificateFile: '/keys/certificate.pub',
      certificateRefreshCommand: 'refresh certificate',
      identitiesOnly: true,
      proxyCommand: 'tenki proxy'
    }
  },
  userData: { provider: 'tenki', sessionId: SESSION_ID }
}

afterEach(async () => {
  await Promise.all(
    temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  )
})

describe('Tenki sandbox recipe lifecycle', () => {
  it('builds bounded defaults without idle auto-pause', () => {
    const args = buildCreateArgs({ ORCA_VM_INSTANCE_ID: 'orca-12345678' })

    expect(args).toEqual(
      expect.arrayContaining([
        '--cpu',
        '4',
        '--memory-mb',
        '8192',
        '--disk-size-gb',
        '50',
        '--max-duration',
        '8h',
        '--pause-retention',
        '168h'
      ])
    )
    expect(args).toContain('--no-wait')
    expect(args).not.toContain('--idle-timeout')
  })

  it('allows exactly one boot source', () => {
    expect(() =>
      buildCreateArgs({ TENKI_ORCA_TEMPLATE: 'base', TENKI_ORCA_SNAPSHOT: 'snapshot' })
    ).toThrow('Set only one')
    expect(buildCreateArgs({ TENKI_ORCA_IMAGE: 'ubuntu:24.04' })).toEqual(
      expect.arrayContaining(['--image', 'ubuntu:24.04'])
    )
  })

  it('cleans up the exact allocated session after provisioning fails', async () => {
    const runJson = vi.fn(async (args) => {
      if (args[1] === 'create') {
        return { id: SESSION_ID }
      }
      if (args[1] === 'get') {
        return { id: SESSION_ID, status: 'RUNNING' }
      }
      if (args[1] === 'terminate') {
        return { id: SESSION_ID, status: 'TERMINATED' }
      }
      throw new Error(`Unexpected command: ${args.join(' ')}`)
    })
    const removeCertificate = vi.fn(async () => undefined)

    await expect(
      createSandbox({
        env: { ORCA_RECIPE_RESULT_SCHEMA_VERSION: '2' },
        runJson,
        listRecoverable: vi.fn(async () => []),
        recordAllocation: vi.fn(async () => undefined),
        resolveSource: vi.fn(async () => ({ repoUrl: 'https://example.com/repo', ref: 'main' })),
        provision: vi.fn(async () => {
          throw new Error('clone failed')
        }),
        removeCertificate
      })
    ).rejects.toThrow('clone failed')
    expect(runJson).toHaveBeenLastCalledWith(
      ['sandbox', 'terminate', '--json', '--session', SESSION_ID],
      expect.any(Object)
    )
    expect(removeCertificate).toHaveBeenCalledWith(SESSION_ID, expect.any(Object))
  })

  it('retains a full-UUID recovery journal when compensating termination fails', async () => {
    const stateRoot = await mkdtemp(join(tmpdir(), 'orca-tenki-cleanup-failure-'))
    temporaryPaths.push(stateRoot)
    const runJson = vi.fn(async (args) => {
      if (args[1] === 'create') {
        return { id: SESSION_ID }
      }
      if (args[1] === 'get') {
        return { status: 'RUNNING' }
      }
      throw new Error('provider unavailable')
    })

    await expect(
      createSandbox({
        env: { ORCA_RECIPE_RESULT_SCHEMA_VERSION: '2' },
        stateRoot,
        runJson,
        listRecoverable: vi.fn(async () => []),
        resolveSource: vi.fn(async () => ({ repoUrl: 'https://example.com/repo', ref: 'main' })),
        provision: vi.fn(async () => {
          throw new Error('clone failed')
        })
      })
    ).rejects.toThrow(SESSION_ID)
    const journal = JSON.parse(
      await readFile(join(stateRoot, SESSION_ID, 'allocation.json'), 'utf8')
    )
    expect(journal).toMatchObject({ sessionId: SESSION_ID, state: 'cleanup_failed' })
  })

  it('uses only the lifecycle-owned UUID for pause, resume, and destroy', async () => {
    let status = 'RUNNING'
    const runJson = vi.fn(async (args) => {
      if (args[1] === 'get') {
        return { status }
      }
      if (args[1] === 'pause') {
        status = 'PAUSED'
      }
      return { status: 'accepted' }
    })
    const buildResult = vi.fn(async () => RESULT)
    const removeCertificate = vi.fn(async () => undefined)

    await suspendSandbox(payload('suspend'), { runJson })
    await expect(resumeSandbox(payload('resume'), { runJson, buildResult })).resolves.toBe(RESULT)
    await destroySandbox(payload('destroy'), { runJson, removeCertificate })

    expect(runJson.mock.calls.map(([args]) => args)).toEqual([
      ['sandbox', 'get', '--json', '--session', SESSION_ID],
      ['sandbox', 'pause', '--json', '--session', SESSION_ID],
      ['sandbox', 'get', '--json', '--session', SESSION_ID],
      ['sandbox', 'resume', '--wait', '--json', '--session', SESSION_ID],
      ['sandbox', 'terminate', '--json', '--session', SESSION_ID]
    ])
    expect(buildResult).toHaveBeenCalledWith(
      SESSION_ID,
      '/home/tenki/workspaces/orca',
      expect.any(Object)
    )
  })

  it('acknowledges adoption only for the lifecycle-owned UUID', async () => {
    const markAllocation = vi.fn(async () => undefined)

    await adoptSandbox(payload('adopt'), { markAllocation })

    expect(markAllocation).toHaveBeenCalledWith(SESSION_ID, 'published', expect.any(Object))
  })

  it('re-pauses a resumed session when SSH preparation fails', async () => {
    let status = 'RUNNING'
    const runJson = vi.fn(async (args) => {
      if (args[1] === 'get') {
        return { status }
      }
      if (args[1] === 'pause') {
        status = 'PAUSED'
      }
      return { status: 'accepted' }
    })

    await expect(
      resumeSandbox(payload('resume'), {
        runJson,
        buildResult: vi.fn(async () => {
          throw new Error('certificate refresh failed')
        })
      })
    ).rejects.toThrow('certificate refresh failed')
    expect(runJson.mock.calls.map(([args]) => args)).toEqual([
      ['sandbox', 'resume', '--wait', '--json', '--session', SESSION_ID],
      ['sandbox', 'get', '--json', '--session', SESSION_ID],
      ['sandbox', 'pause', '--json', '--session', SESSION_ID],
      ['sandbox', 'get', '--json', '--session', SESSION_ID]
    ])
  })

  it('re-pauses after an accepted resume loses its response', async () => {
    let status = 'PAUSED'
    const runJson = vi.fn(async (args) => {
      if (args[1] === 'resume') {
        status = 'RUNNING'
        throw new Error('provider response lost')
      }
      if (args[1] === 'pause') {
        status = 'PAUSED'
      }
      return { status }
    })

    await expect(resumeSandbox(payload('resume'), { runJson })).rejects.toThrow(
      'provider response lost'
    )
    expect(status).toBe('PAUSED')
    expect(runJson.mock.calls.map(([args]) => args)).toEqual([
      ['sandbox', 'resume', '--wait', '--json', '--session', SESSION_ID],
      ['sandbox', 'get', '--json', '--session', SESSION_ID],
      ['sandbox', 'pause', '--json', '--session', SESSION_ID],
      ['sandbox', 'get', '--json', '--session', SESSION_ID]
    ])
  })

  it('re-pauses when resumed ownership metadata is invalid', async () => {
    let status = 'RUNNING'
    const runJson = vi.fn(async (args) => {
      if (args[1] === 'pause') {
        status = 'PAUSED'
      }
      return { status }
    })
    const invalidPayload = {
      ...payload('resume'),
      recipeResult: {
        ...RESULT,
        connection: { ...RESULT.connection, projectRoot: 'relative/path' }
      }
    }

    await expect(resumeSandbox(invalidPayload, { runJson })).rejects.toThrow('project root')
    expect(status).toBe('PAUSED')
  })

  it('polls provider state and stops on a terminal state', async () => {
    const runJson = vi
      .fn()
      .mockResolvedValueOnce({ status: 'PAUSING' })
      .mockResolvedValueOnce({ status: 'FAILED' })

    await expect(
      waitForSessionStatus(SESSION_ID, 'PAUSED', {
        runJson,
        sleep: vi.fn(async () => undefined),
        pollAttempts: 2
      })
    ).rejects.toThrow('terminal state FAILED')
  })

  it('reconciles abandoned allocations by exact UUID', async () => {
    const runJson = vi.fn(async () => ({ status: 'TERMINATED' }))
    const removeCertificate = vi.fn(async () => undefined)

    await recoverAbandonedAllocations({
      runJson,
      removeCertificate,
      listRecoverable: vi.fn(async () => [{ sessionId: SESSION_ID, createdAt: 1 }])
    })

    expect(runJson).toHaveBeenCalledWith(
      ['sandbox', 'terminate', '--json', '--session', SESSION_ID],
      expect.any(Object)
    )
    expect(removeCertificate).toHaveBeenCalledWith(SESSION_ID, expect.any(Object))
  })

  it('preserves a pending allocation found in Orca durable runtime data', async () => {
    const runJson = vi.fn()
    const markAllocation = vi.fn(async () => undefined)

    await recoverAbandonedAllocations({
      env: {
        ORCA_VM_PERSISTED_RECIPE_USER_DATA: JSON.stringify([
          { provider: 'tenki', sessionId: SESSION_ID }
        ])
      },
      runJson,
      markAllocation,
      listRecoverable: vi.fn(async () => [{ sessionId: SESSION_ID, createdAt: 1 }])
    })

    expect(markAllocation).toHaveBeenCalledWith(SESSION_ID, 'published', expect.any(Object))
    expect(runJson).not.toHaveBeenCalled()
  })

  it('does not recover an interleaved create while its recipe child is alive', async () => {
    const stateRoot = await mkdtemp(join(tmpdir(), 'orca-tenki-interleaved-create-'))
    temporaryPaths.push(stateRoot)
    const create = async (sessionId) => {
      const runJson = vi.fn(async (args) => {
        if (args[1] === 'create') {
          return { id: sessionId }
        }
        if (args[1] === 'get') {
          return { id: sessionId, status: 'RUNNING' }
        }
        throw new Error(`Unexpected command: ${args.join(' ')}`)
      })
      await createSandbox({
        env: { ORCA_RECIPE_RESULT_SCHEMA_VERSION: '2' },
        stateRoot,
        ownerPid: process.pid,
        runJson,
        resolveSource: vi.fn(async () => ({ repoUrl: 'https://example.com/repo', ref: 'main' })),
        provision: vi.fn(async () => '/home/tenki/workspaces/orca'),
        buildResult: vi.fn(async () => RESULT)
      })
      return runJson
    }

    await create(SESSION_ID)
    const secondRunJson = await create(SECOND_SESSION_ID)

    expect(secondRunJson.mock.calls.map(([args]) => args[1])).not.toContain('terminate')
  })

  it('fails closed on invalid persisted runtime data', () => {
    expect(() =>
      sessionIdsFromPersistedUserData({ ORCA_VM_PERSISTED_RECIPE_USER_DATA: '{' })
    ).toThrow('invalid persisted recipe user data')
  })

  it('fails before allocation on native Windows', () => {
    expect(() => assertSupportedPlatform('win32')).toThrow(
      'does not currently support native Windows'
    )
  })

  it('leases pending allocation ownership to the Orca parent process', () => {
    expect(recipeParentProcessId({ ORCA_VM_PARENT_PID: '4242' })).toBe(4242)
    expect(() => recipeParentProcessId({ ORCA_VM_PARENT_PID: 'not-a-pid' })).toThrow(
      'invalid recipe parent process ID'
    )
  })

  it('rejects lifecycle mode and ownership mismatches', () => {
    expect(() => sessionIdFromPayload(payload('destroy'), 'resume')).toThrow('Invalid Tenki resume')
    expect(() =>
      sessionIdFromPayload(
        { ...payload('destroy'), recipeResult: { ...RESULT, userData: { provider: 'other' } } },
        'destroy'
      )
    ).toThrow('not owned by Tenki')
  })
})

function payload(mode) {
  return { schemaVersion: 1, mode, recipeResult: RESULT }
}
