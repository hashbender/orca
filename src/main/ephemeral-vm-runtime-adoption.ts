import type { JsonValue } from '../shared/ephemeral-vm-recipes'
import { listEphemeralVmRuntimes } from '../shared/ephemeral-vm-runtime-store'
import { runEphemeralVmRecipeAdopt } from './ephemeral-vm-recipe-runner'
import {
  persistProvisionedEphemeralVmRuntime,
  type EphemeralVmCompatibilityPersistence
} from './ephemeral-vm-runtime-provisioning-persistence'
import type {
  ProvisionEphemeralVmRuntimeArgs,
  ProvisionEphemeralVmRuntimeResult
} from './ephemeral-vm-runtime-service'

export function listAdoptedRecipeUserData(userDataPath: string, recipeId: string): JsonValue[] {
  return listEphemeralVmRuntimes(userDataPath)
    .filter((runtime) => runtime.recipeId === recipeId && runtime.status !== 'cleaned')
    .flatMap((runtime) => (runtime.recipeResult.userData ? [runtime.recipeResult.userData] : []))
}

export async function persistAdoptedEphemeralVmRuntime(
  args: ProvisionEphemeralVmRuntimeArgs,
  start: Extract<ProvisionEphemeralVmRuntimeResult, { ok: true }>['start'],
  compatibility: EphemeralVmCompatibilityPersistence | null
) {
  const runtime = await persistProvisionedEphemeralVmRuntime(args, start, compatibility)
  const adoption = await runEphemeralVmRecipeAdopt({
    repoPath: args.repoPath,
    recipe: args.recipe,
    context: start.context,
    recipeResult: start.result,
    onStdout: args.onStdout,
    onStderr: args.onStderr
  })
  if (!adoption.ok) {
    throw new Error(
      `Orca persisted the runtime, but its allocation acknowledgment failed: ${adoption.error ?? 'Adopt failed.'}`
    )
  }
  return runtime
}
