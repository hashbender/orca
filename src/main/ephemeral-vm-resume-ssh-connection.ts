import type { OrcaVmRecipe } from '../shared/orca-yaml-hook-types'
import { updateEphemeralVmRuntimeStatus } from '../shared/ephemeral-vm-runtime-store'
import type { EphemeralVmRuntimeRecord } from '../shared/ephemeral-vm-runtimes'
import type { EphemeralVmRecipeConnection } from '../shared/ephemeral-vm-recipes'
import { suspendEphemeralVmRuntime } from './ephemeral-vm-runtime-service'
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
    const primaryError = error instanceof Error ? error.message : String(error)
    const compensation = await suspendEphemeralVmRuntime({
      userDataPath: args.userDataPath,
      repoPath: args.repoPath,
      recipe: args.recipe,
      runtimeId: args.runtime.id
    }).catch((failure) => ({
      ok: false as const,
      error: failure instanceof Error ? failure.message : String(failure)
    }))
    if (!compensation.ok) {
      throw new Error(`${primaryError} Re-suspend failed: ${compensation.error}`)
    }
    throw error
  }
}
