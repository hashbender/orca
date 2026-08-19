import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getEphemeralVmRuntimeStorePath,
  upsertEphemeralVmRuntime
} from '../shared/ephemeral-vm-runtime-store'
import type { OrcaVmRecipe } from '../shared/orca-yaml-hook-types'
import { provisionEphemeralVmRuntime } from './ephemeral-vm-runtime-service'

const temporaryPaths: string[] = []

afterEach(() => {
  for (const path of temporaryPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

describe('ephemeral VM runtime adoption', () => {
  it('acknowledges only after persistence and exposes prior durable ownership', async () => {
    const userDataPath = temporaryDirectory('orca-vm-adoption-user-data-')
    const repoPath = temporaryDirectory('orca-vm-adoption-repo-')
    const startPath = join(repoPath, 'start.js')
    const adoptPath = join(repoPath, 'adopt.js')
    const markerPath = join(repoPath, 'adopted.txt')
    seedExistingRuntime(userDataPath)
    writeStartScript(startPath)
    writeAdoptScript(adoptPath, markerPath, userDataPath)
    const recipe: OrcaVmRecipe = {
      id: 'cloud-sandbox',
      name: 'Cloud Sandbox',
      create: nodeCommand(startPath),
      adopt: nodeCommand(adoptPath),
      destroyDisabled: true
    }

    const provisioned = await provisionEphemeralVmRuntime({ userDataPath, repoPath, recipe })

    expect(provisioned.ok).toBe(true)
    expect(readFileSync(markerPath, 'utf8')).toBe('new-provider-id')
  })

  it('does not report success when durable allocation adoption fails', async () => {
    const userDataPath = temporaryDirectory('orca-vm-adoption-failure-user-data-')
    const repoPath = temporaryDirectory('orca-vm-adoption-failure-repo-')
    const startPath = join(repoPath, 'start.js')
    const adoptPath = join(repoPath, 'adopt.js')
    seedExistingRuntime(userDataPath)
    writeStartScript(startPath)
    writeFileSync(adoptPath, 'process.exit(12)\n')
    const recipe: OrcaVmRecipe = {
      id: 'cloud-sandbox',
      name: 'Cloud Sandbox',
      create: nodeCommand(startPath),
      adopt: nodeCommand(adoptPath),
      destroyDisabled: true
    }

    await expect(provisionEphemeralVmRuntime({ userDataPath, repoPath, recipe })).rejects.toThrow(
      'allocation acknowledgment failed'
    )
  })
})

function seedExistingRuntime(userDataPath: string): void {
  upsertEphemeralVmRuntime(userDataPath, {
    id: 'existing-runtime',
    recipeId: 'cloud-sandbox',
    status: 'running',
    cleanupStatus: 'not_started',
    createdAt: 1,
    updatedAt: 1,
    recipeResult: sshResult('/workspace/existing', 'existing-provider-id')
  })
}

function writeStartScript(path: string): void {
  writeFileSync(
    path,
    [
      "const persisted = JSON.parse(process.env.ORCA_VM_PERSISTED_RECIPE_USER_DATA || '[]')",
      "if (persisted[0]?.providerResourceId !== 'existing-provider-id') process.exit(10)",
      `console.log(${JSON.stringify(JSON.stringify(sshResult('/workspace/new', 'new-provider-id')))})`
    ].join('\n')
  )
}

function writeAdoptScript(path: string, markerPath: string, userDataPath: string): void {
  writeFileSync(
    path,
    [
      "let input = ''",
      "process.stdin.on('data', (chunk) => { input += chunk })",
      "process.stdin.on('end', () => {",
      '  const payload = JSON.parse(input)',
      `  const store = JSON.parse(require('fs').readFileSync(${JSON.stringify(getEphemeralVmRuntimeStorePath(userDataPath))}, 'utf8'))`,
      '  if (!store.runtimes.some((runtime) => runtime.id === payload.instanceId)) process.exit(11)',
      `  require('fs').writeFileSync(${JSON.stringify(markerPath)}, payload.recipeResult.userData.providerResourceId)`,
      '})'
    ].join('\n')
  )
}

function sshResult(projectRoot: string, providerResourceId: string) {
  return {
    schemaVersion: 1 as const,
    connection: {
      type: 'ssh' as const,
      projectRoot,
      target: { label: 'VM', host: 'host', port: 22, username: 'orca' }
    },
    userData: { providerResourceId }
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
