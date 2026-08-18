import { updateEphemeralVmRuntimeStatus } from '../shared/ephemeral-vm-runtime-store'
import type { EphemeralVmRuntimeRecord } from '../shared/ephemeral-vm-runtimes'
import { runEphemeralVmRecipeSuspend } from './ephemeral-vm-recipe-runner'
import type {
  CleanupEphemeralVmRuntimeArgs,
  ResumeEphemeralVmRuntimeResult
} from './ephemeral-vm-runtime-service'

export async function compensateFailedEphemeralVmResume(
  args: CleanupEphemeralVmRuntimeArgs,
  runtime: EphemeralVmRuntimeRecord,
  error: string
): Promise<ResumeEphemeralVmRuntimeResult> {
  if (!args.recipe.suspend) {
    return failedResume(args.userDataPath, runtime, error)
  }
  const compensation = await runEphemeralVmRecipeSuspend({
    repoPath: args.repoPath,
    recipe: args.recipe,
    context: {
      instanceId: runtime.id,
      recipeId: runtime.recipeId,
      projectId: runtime.projectId,
      workspaceId: runtime.workspaceId,
      workspaceName: runtime.workspaceName,
      repoPath: args.repoPath
    },
    recipeResult: runtime.recipeResult,
    onStdout: args.onStdout,
    onStderr: args.onStderr
  })
  if (!compensation.ok || compensation.skipped) {
    const detail = compensation.error ?? 'Suspend compensation was unavailable.'
    return failedResume(args.userDataPath, runtime, `${error} Re-suspend failed: ${detail}`)
  }
  const suspended = updateEphemeralVmRuntimeStatus(args.userDataPath, runtime.id, {
    status: 'suspended',
    updatedAt: Date.now()
  })
  return { ok: false, runtime: suspended, error }
}

function failedResume(
  userDataPath: string,
  runtime: EphemeralVmRuntimeRecord,
  error: string
): ResumeEphemeralVmRuntimeResult {
  const failed = updateEphemeralVmRuntimeStatus(userDataPath, runtime.id, {
    status: 'resume_failed',
    updatedAt: Date.now()
  })
  return { ok: false, runtime: failed, error }
}
