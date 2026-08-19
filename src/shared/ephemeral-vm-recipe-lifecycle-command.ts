import { statSync } from 'node:fs'
import { getEphemeralVmRecipeResultSchemaVersion } from './ephemeral-vm-recipe-checkout-mode'
import {
  buildEphemeralVmRecipeLifecyclePayload,
  type EphemeralVmRecipeLifecycleMode
} from './ephemeral-vm-recipe-lifecycle-payload'
import { runRecipeCommand, type ProcessRunResult } from './ephemeral-vm-recipe-process'
import type {
  EphemeralVmRecipeCleanupResult,
  EphemeralVmRecipeLifecycleArgs
} from './ephemeral-vm-recipe-runner'

export function assertRecipeRepoPath(repoPath: string): void {
  if (!statSync(repoPath).isDirectory()) {
    throw new Error(`Recipe repo path is not a directory: ${repoPath}`)
  }
}

export function runEphemeralVmRecipeLifecycleProcess(
  args: EphemeralVmRecipeLifecycleArgs,
  mode: EphemeralVmRecipeLifecycleMode,
  command: string
): Promise<ProcessRunResult> {
  const payload = buildEphemeralVmRecipeLifecyclePayload({ ...args, mode })
  return runRecipeCommand({
    command,
    repoPath: args.repoPath,
    context: args.context,
    mode,
    resultSchemaVersion: getEphemeralVmRecipeResultSchemaVersion(args.recipe),
    stdin: `${JSON.stringify(payload)}\n`,
    env: args.env,
    maxCaptureBytes: args.maxCaptureBytes,
    signal: args.signal,
    onStdout: args.onStdout,
    onStderr: args.onStderr,
    spawnCommand: args.spawnCommand
  })
}

export async function runEphemeralVmRecipeLifecycleCommand(
  args: EphemeralVmRecipeLifecycleArgs,
  mode: 'adopt' | 'suspend'
): Promise<EphemeralVmRecipeCleanupResult> {
  assertRecipeRepoPath(args.repoPath)
  const command = args.recipe[mode]
  if (!command) {
    return { ok: true, skipped: true, stdout: '', stderr: '', exitCode: null, signal: null }
  }
  const processResult = await runEphemeralVmRecipeLifecycleProcess(args, mode, command)
  if (processResult.exitCode !== 0) {
    const label = mode === 'adopt' ? 'Adopt' : 'Suspend'
    return {
      ok: false,
      skipped: false,
      error: `${label} exited with code ${processResult.exitCode ?? 'unknown'}.`,
      ...processResult
    }
  }
  return { ok: true, skipped: false, ...processResult }
}
