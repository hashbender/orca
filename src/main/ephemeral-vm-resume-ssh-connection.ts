import type { OrcaVmRecipe } from '../shared/orca-yaml-hook-types'
import { updateEphemeralVmRuntimeStatus } from '../shared/ephemeral-vm-runtime-store'
import type { EphemeralVmRuntimeRecord } from '../shared/ephemeral-vm-runtimes'
import type { EphemeralVmRecipeConnection } from '../shared/ephemeral-vm-recipes'
import { compensateFailedEphemeralVmResume } from './ephemeral-vm-resume-compensation'
import { connectRuntimeOwnedSshTarget } from './ephemeral-vm-runtime-ssh'

export async function connectResumedEphemeralVmSsh(args: {
  userDataPath: string
  repoPath: string
  recipe: OrcaVmRecipe
  runtime: EphemeralVmRuntimeRecord
  connection: Extract<EphemeralVmRecipeConnection, { type: 'ssh' }>
}): Promise<EphemeralVmRuntimeRecord> {
  try {
    const ssh = await connectRuntimeOwnedSshTarget({
      runtimeId: args.runtime.id,
      connection: args.connection
    })
    return updateEphemeralVmRuntimeStatus(args.userDataPath, args.runtime.id, {
      connectionMode: 'ssh',
      sshTargetId: ssh.targetId
    })
  } catch (error) {
    const compensation = await compensateFailedEphemeralVmResume(
      args,
      args.runtime,
      error instanceof Error ? error.message : String(error)
    )
    throw new Error(compensation.error, { cause: error })
  }
}
