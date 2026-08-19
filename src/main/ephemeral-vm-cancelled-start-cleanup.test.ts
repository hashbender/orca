import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { OrcaVmRecipe } from '../shared/orca-yaml-hook-types'
import { provisionEphemeralVmRuntime } from './ephemeral-vm-runtime-service'

const temporaryPaths: string[] = []

afterEach(() => {
  for (const path of temporaryPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('cancelled ephemeral VM start cleanup', () => {
  it('destroys a resource when cancellation follows a complete recipe result', async () => {
    const userDataPath = temporaryDirectory('orca-vm-cancel-user-data-')
    const repoPath = temporaryDirectory('orca-vm-cancel-repo-')
    const createPath = join(repoPath, 'create.js')
    const destroyPath = join(repoPath, 'destroy.js')
    const destroyedPath = join(repoPath, 'destroyed.txt')
    writeFileSync(
      createPath,
      `console.log(${JSON.stringify(JSON.stringify(recipeResult()))}); setInterval(() => {}, 1000)\n`
    )
    writeFileSync(
      destroyPath,
      `require('fs').writeFileSync(${JSON.stringify(destroyedPath)}, 'destroyed')\n`
    )
    const recipe: OrcaVmRecipe = {
      id: 'cloud-sandbox',
      name: 'Cloud Sandbox',
      create: nodeCommand(createPath),
      destroy: nodeCommand(destroyPath)
    }
    const controller = new AbortController()

    const result = await provisionEphemeralVmRuntime({
      userDataPath,
      repoPath,
      recipe,
      signal: controller.signal,
      onStdout: () => controller.abort()
    })

    expect(result.ok).toBe(false)
    expect(readFileSync(destroyedPath, 'utf8')).toBe('destroyed')
  })
})

function recipeResult() {
  return {
    schemaVersion: 1,
    connection: {
      type: 'ssh',
      projectRoot: '/workspace/project',
      target: { label: 'VM', host: 'host', port: 22, username: 'orca' }
    },
    userData: { providerResourceId: 'provider-id' }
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
