import type { ProcessRunResult } from './ephemeral-vm-recipe-process'
import type {
  EphemeralVmRecipeContext,
  EphemeralVmRecipeStartFailure
} from './ephemeral-vm-recipe-runner'
import { parseEphemeralVmRecipeResult } from './ephemeral-vm-recipes'

export function getEphemeralVmRecipeStartProcessFailure(
  context: EphemeralVmRecipeContext,
  processResult: ProcessRunResult
): EphemeralVmRecipeStartFailure | null {
  if (!processResult.aborted && processResult.exitCode === 0) {
    return null
  }
  const parsed = parseEphemeralVmRecipeResult(processResult.stdout)
  return {
    ok: false,
    context,
    error: processResult.aborted
      ? 'Recipe was cancelled.'
      : `Recipe exited with code ${processResult.exitCode ?? 'unknown'}.`,
    ...(parsed.ok ? { recipeResult: parsed.result } : {}),
    ...processResult
  }
}
