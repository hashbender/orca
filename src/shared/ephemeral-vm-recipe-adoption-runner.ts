import { statSync } from 'node:fs'
import { getEphemeralVmRecipeResultSchemaVersion } from './ephemeral-vm-recipe-checkout-mode'
import { buildEphemeralVmRecipeLifecyclePayload } from './ephemeral-vm-recipe-lifecycle-payload'
import { runRecipeCommand } from './ephemeral-vm-recipe-process'
import type {
  EphemeralVmRecipeCleanupResult,
  EphemeralVmRecipeLifecycleArgs
} from './ephemeral-vm-recipe-runner'

export async function runEphemeralVmRecipeAdopt(
  args: EphemeralVmRecipeLifecycleArgs
): Promise<EphemeralVmRecipeCleanupResult> {
  if (!statSync(args.repoPath).isDirectory()) {
    throw new Error(`Recipe repo path is not a directory: ${args.repoPath}`)
  }
  if (!args.recipe.adopt) {
    return { ok: true, skipped: true, stdout: '', stderr: '', exitCode: null, signal: null }
  }

  const payload = buildEphemeralVmRecipeLifecyclePayload({ ...args, mode: 'adopt' })
  const processResult = await runRecipeCommand({
    command: args.recipe.adopt,
    repoPath: args.repoPath,
    context: args.context,
    mode: 'adopt',
    resultSchemaVersion: getEphemeralVmRecipeResultSchemaVersion(args.recipe),
    stdin: `${JSON.stringify(payload)}\n`,
    env: args.env,
    maxCaptureBytes: args.maxCaptureBytes,
    signal: args.signal,
    onStdout: args.onStdout,
    onStderr: args.onStderr,
    spawnCommand: args.spawnCommand
  })

  if (processResult.exitCode !== 0) {
    return {
      ok: false,
      skipped: false,
      error: `Adopt exited with code ${processResult.exitCode ?? 'unknown'}.`,
      ...processResult
    }
  }
  return { ok: true, skipped: false, ...processResult }
}
