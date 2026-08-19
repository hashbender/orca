import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  listEphemeralVmRuntimes,
  upsertEphemeralVmRuntime
} from '../shared/ephemeral-vm-runtime-store'
import type { OrcaVmRecipe } from '../shared/orca-yaml-hook-types'

const { connectRuntimeOwnedSshTargetMock } = vi.hoisted(() => ({
  connectRuntimeOwnedSshTargetMock: vi.fn()
}))

vi.mock('./ephemeral-vm-runtime-ssh', () => ({
  connectRuntimeOwnedSshTarget: connectRuntimeOwnedSshTargetMock
}))

import { connectResumedEphemeralVmSsh } from './ephemeral-vm-resume-ssh-connection'

const temporaryPaths: string[] = []

beforeEach(() => {
  connectRuntimeOwnedSshTargetMock.mockReset().mockRejectedValue(new Error('SSH unavailable'))
})

afterEach(() => {
  for (const path of temporaryPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

describe('resumed ephemeral VM SSH connection', () => {
  it('re-suspends when the post-resume SSH connection fails', async () => {
    const fixture = createFixture('require("fs").writeFileSync("suspended.txt", "yes")')

    await expect(connectResumedEphemeralVmSsh(fixture.args)).rejects.toThrow('SSH unavailable')

    expect(readFileSync(join(fixture.repoPath, 'suspended.txt'), 'utf8')).toBe('yes')
    expect(listEphemeralVmRuntimes(fixture.userDataPath)[0]?.status).toBe('suspended')
  })

  it('preserves connection and compensation errors', async () => {
    const fixture = createFixture('process.exit(17)')

    await expect(connectResumedEphemeralVmSsh(fixture.args)).rejects.toThrow(
      'SSH unavailable Re-suspend failed: Suspend exited with code 17.'
    )
    // Why: a failed re-suspend keeps the runtime resume-eligible, like the recipe-resume path.
    expect(listEphemeralVmRuntimes(fixture.userDataPath)[0]?.status).toBe('resume_failed')
  })
})

function createFixture(suspendSource: string) {
  const userDataPath = temporaryDirectory('orca-resume-ssh-user-data-')
  const repoPath = temporaryDirectory('orca-resume-ssh-repo-')
  const suspendPath = join(repoPath, 'suspend.js')
  writeFileSync(suspendPath, suspendSource)
  const recipe: OrcaVmRecipe = {
    id: 'cloud-sandbox',
    name: 'Cloud Sandbox',
    create: 'unused',
    suspend: `"${process.execPath}" "${suspendPath}"`,
    resume: 'unused',
    destroyDisabled: true
  }
  const recipeResult = {
    schemaVersion: 1 as const,
    connection: {
      type: 'ssh' as const,
      projectRoot: '/workspace/repo',
      target: { label: 'VM', host: 'host', port: 22, username: 'orca' }
    }
  }
  const runtime = upsertEphemeralVmRuntime(userDataPath, {
    id: 'runtime-1',
    recipeId: recipe.id,
    recipe,
    status: 'running',
    connectionMode: 'ssh',
    cleanupStatus: 'disabled',
    cleanupDisabled: true,
    createdAt: 1,
    updatedAt: 1,
    recipeResult
  })
  return {
    userDataPath,
    repoPath,
    args: { userDataPath, repoPath, recipe, runtime, connection: recipeResult.connection }
  }
}

function temporaryDirectory(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix))
  temporaryPaths.push(path)
  return path
}
