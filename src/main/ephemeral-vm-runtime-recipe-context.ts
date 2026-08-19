import type { EphemeralVmRecipeContext } from '../shared/ephemeral-vm-recipe-runner'
import type { EphemeralVmRuntimeRecord } from '../shared/ephemeral-vm-runtimes'

export function contextFromRuntime(
  repoPath: string,
  runtime: EphemeralVmRuntimeRecord
): EphemeralVmRecipeContext {
  return {
    instanceId: runtime.id,
    recipeId: runtime.recipeId,
    projectId: runtime.projectId,
    workspaceId: runtime.workspaceId,
    workspaceName: runtime.workspaceName,
    repoPath
  }
}
