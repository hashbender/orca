import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (_event: unknown, args: never) => unknown>()
const { getPathMock, handleMock } = vi.hoisted(() => ({
  getPathMock: vi.fn(),
  handleMock: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: getPathMock },
  ipcMain: { handle: handleMock, removeHandler: vi.fn() }
}))

vi.mock('../ephemeral-vm-runtime-ssh', () => ({
  connectRuntimeOwnedSshTarget: vi.fn(),
  disconnectRuntimeOwnedSshTarget: vi.fn(),
  removeRuntimeOwnedSshTarget: vi.fn()
}))

vi.mock('./runtime-environments', () => ({
  invalidateRuntimeEnvironmentTransport: vi.fn()
}))

import { registerEphemeralVmHandlers } from './ephemeral-vm'

const temporaryPaths: string[] = []

beforeEach(() => {
  handlers.clear()
  handleMock.mockReset().mockImplementation((channel: string, handler: never) => {
    handlers.set(channel, handler)
  })
})

afterEach(() => {
  for (const path of temporaryPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

describe('ephemeral VM provision output redaction', () => {
  it('withholds output until split secret values can be redacted', async () => {
    const userDataPath = temporaryDirectory('orca-vm-output-user-data-')
    const repoPath = temporaryDirectory('orca-vm-output-repo-')
    getPathMock.mockReturnValue(userDataPath)
    mkdirSync(join(repoPath, 'scripts'), { recursive: true })
    const startPath = join(repoPath, 'scripts', 'start.js')
    writeFileSync(
      startPath,
      [
        `process.stdout.write('{"certificateFile":"/private/')`,
        "setTimeout(() => process.stdout.write('certificate.pub\"}'), 10)",
        `process.stderr.write('{"token":"sec')`,
        "setTimeout(() => process.stderr.write('ret\"}'), 10)",
        'setTimeout(() => process.exit(1), 20)'
      ].join('\n')
    )
    writeFileSync(
      join(repoPath, 'orca.yaml'),
      `environmentRecipes:
  - id: cloud-sandbox
    name: Cloud Sandbox
    create: ${JSON.stringify(nodeCommand(startPath))}
    destroy: none
`
    )
    registerEphemeralVmHandlers(storeForRepo(repoPath) as never)
    const sender = { send: vi.fn() }

    const result = (await handlers.get('ephemeralVm:provision')?.({ sender }, {
      repoId: 'repo-1',
      recipeId: 'cloud-sandbox',
      provisionId: 'provision-1'
    } as never)) as { ok: false; stdout: string }

    expect(result.stdout).toContain('"certificateFile":"[redacted]"')
    expect(result.stdout).not.toContain('/private/certificate.pub')
    expect(sender.send).not.toHaveBeenCalledWith(
      'ephemeralVm:provisionEvent',
      expect.objectContaining({ stream: 'stdout' })
    )
    expect(sender.send).toHaveBeenCalledWith('ephemeralVm:provisionEvent', {
      provisionId: 'provision-1',
      stream: 'stderr',
      chunk: '{"token":"[redacted]"}'
    })
    expect(sender.send).not.toHaveBeenCalledWith(
      'ephemeralVm:provisionEvent',
      expect.objectContaining({ chunk: expect.stringContaining('secret') })
    )
  })
})

function storeForRepo(repoPath: string) {
  const repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'Repo',
    badgeColor: '#000',
    addedAt: 0
  }
  return {
    getRepo: vi.fn((repoId: string) => (repoId === repo.id ? repo : null)),
    getRepos: vi.fn(() => [repo]),
    getSettings: vi.fn(() => ({ activeRuntimeEnvironmentId: null })),
    updateSettings: vi.fn()
  }
}

function temporaryDirectory(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix))
  temporaryPaths.push(path)
  return path
}

function nodeCommand(path: string): string {
  return `"${process.execPath}" "${path}"`
}
