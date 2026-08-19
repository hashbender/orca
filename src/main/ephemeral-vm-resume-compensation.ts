import { updateEphemeralVmRuntimeStatus } from '../shared/ephemeral-vm-runtime-store'
import type { EphemeralVmRuntimeRecord } from '../shared/ephemeral-vm-runtimes'
import { runEphemeralVmRecipeSuspend } from './ephemeral-vm-recipe-runner'
import { contextFromRuntime } from './ephemeral-vm-runtime-recipe-context'
import type {
  CleanupEphemeralVmRuntimeArgs,
  ResumeEphemeralVmRuntimeResult
} from './ephemeral-vm-runtime-service'

export type ResumeCompensationArgs = Pick<
  CleanupEphemeralVmRuntimeArgs,
  'userDataPath' | 'repoPath' | 'recipe' | 'onStdout' | 'onStderr'
>

type FailedEphemeralVmResume = Extract<ResumeEphemeralVmRuntimeResult, { ok: false }>

// Compensation ignores the cancelled operation signal so paid VMs do not remain running.
export async function compensateFailedEphemeralVmResume(
  args: ResumeCompensationArgs,
  runtime: EphemeralVmRuntimeRecord,
  error: string
): Promise<FailedEphemeralVmResume> {
  if (!args.recipe.suspend) {
    return failedResume(args.userDataPath, runtime, error)
  }
  const compensation = await runEphemeralVmRecipeSuspend({
    repoPath: args.repoPath,
    recipe: args.recipe,
    context: contextFromRuntime(args.repoPath, runtime),
    recipeResult: runtime.recipeResult,
    onStdout: args.onStdout,
    onStderr: args.onStderr
  }).catch((failure: unknown) => ({
    ok: false as const,
    skipped: false as const,
    error: failure instanceof Error ? failure.message : String(failure)
  }))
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
): FailedEphemeralVmResume {
  const failed = updateEphemeralVmRuntimeStatus(userDataPath, runtime.id, {
    status: 'resume_failed',
    updatedAt: Date.now()
  })
  return { ok: false, runtime: failed, error }
}
