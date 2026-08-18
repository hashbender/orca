import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { upsertEphemeralVmRuntime } from '../shared/ephemeral-vm-runtime-store'
import type { OrcaVmRecipe } from '../shared/orca-yaml-hook-types'
import { resumeEphemeralVmRuntime } from './ephemeral-vm-runtime-service'

const temporaryPaths: string[] = []

afterEach(() => {
  for (const path of temporaryPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

describe('ephemeral VM resume compensation', () => {
  it('re-suspends after main-side resume integrity rejection', async () => {
    const userDataPath = temporaryDirectory('orca-resume-integrity-user-data-')
    const repoPath = temporaryDirectory('orca-resume-integrity-repo-')
    const resumePath = join(repoPath, 'resume.js')
    const suspendPath = join(repoPath, 'suspend.js')
    const markerPath = join(repoPath, 'suspended.txt')
    writeFileSync(resumePath, `console.log(${JSON.stringify(JSON.stringify(result('/moved')))})`)
    writeFileSync(suspendPath, `require('fs').writeFileSync(${JSON.stringify(markerPath)}, 'yes')`)
    const recipe: OrcaVmRecipe = {
      id: 'cloud-sandbox',
      name: 'Cloud Sandbox',
      checkoutMode: 'provisioned-root',
      create: 'unused',
      suspend: nodeCommand(suspendPath),
      resume: nodeCommand(resumePath),
      destroyDisabled: true
    }
    upsertEphemeralVmRuntime(userDataPath, {
      id: 'runtime-1',
      recipeId: recipe.id,
      recipe,
      status: 'suspended',
      connectionMode: 'ssh',
      cleanupStatus: 'disabled',
      cleanupDisabled: true,
      createdAt: 1,
      updatedAt: 1,
      recipeResult: result('/original')
    })

    const resumed = await resumeEphemeralVmRuntime({
      userDataPath,
      repoPath,
      recipe,
      runtimeId: 'runtime-1'
    })

    expect(resumed).toMatchObject({
      ok: false,
      runtime: { status: 'suspended' },
      error: 'The provisioned workspace root changed while the runtime was suspended.'
    })
    expect(existsSync(markerPath)).toBe(true)
  })
})

function result(projectRoot: string) {
  return {
    schemaVersion: 2 as const,
    checkoutMode: 'provisioned-root' as const,
    connection: {
      type: 'ssh' as const,
      projectRoot,
      target: { label: 'VM', host: 'host', port: 22, username: 'orca' }
    }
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
