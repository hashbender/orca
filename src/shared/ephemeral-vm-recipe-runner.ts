import type { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { OrcaVmRecipe } from './orca-yaml-hook-types'
import {
  parseEphemeralVmRecipeResult,
  type EphemeralVmRecipeResult,
  type JsonValue
} from './ephemeral-vm-recipes'
import {
  getEphemeralVmRecipeCheckoutModeError,
  getEphemeralVmRecipeResultSchemaVersion
} from './ephemeral-vm-recipe-checkout-mode'
import { runRecipeCommand } from './ephemeral-vm-recipe-process'
import { getEphemeralVmRecipeStartProcessFailure } from './ephemeral-vm-recipe-start-process-failure'
import { getEphemeralVmRecipeDestroyFailure } from './ephemeral-vm-recipe-destroy-result'
import {
  assertRecipeRepoPath,
  runEphemeralVmRecipeLifecycleCommand,
  runEphemeralVmRecipeLifecycleProcess
} from './ephemeral-vm-recipe-lifecycle-command'

const MAX_PERSISTED_RECIPE_USER_DATA_BYTES = 8 * 1024

export {
  buildEphemeralVmRecipeCleanupCommand,
  buildEphemeralVmRecipeCleanupPayload,
  type EphemeralVmRecipeCleanupPayload
} from './ephemeral-vm-recipe-lifecycle-payload'

export type EphemeralVmRecipeContext = {
  instanceId?: string
  recipeId: string
  projectId?: string
  workspaceId?: string
  workspaceName?: string
  repoPath: string
  repoUrl?: string
  branch?: string
  ref?: string
  expectedRefHead?: string
  orcaVersion?: string
}

export type EphemeralVmRecipeStartArgs = {
  recipe: OrcaVmRecipe
  repoPath: string
  context?: Partial<Omit<EphemeralVmRecipeContext, 'recipeId' | 'repoPath'>>
  env?: NodeJS.ProcessEnv
  persistedRecipeUserData?: JsonValue[]
  maxCaptureBytes?: number
  signal?: AbortSignal
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
  spawnCommand?: typeof spawn
}

export type EphemeralVmRecipeStartSuccess = {
  ok: true
  context: EphemeralVmRecipeContext
  result: EphemeralVmRecipeResult
  stdout: string
  stderr: string
}

export type EphemeralVmRecipeStartFailure = {
  ok: false
  context: EphemeralVmRecipeContext
  error: string
  stdout: string
  stderr: string
  exitCode: number | null
  signal: NodeJS.Signals | null
  recipeResult?: EphemeralVmRecipeResult
}

export type EphemeralVmRecipeStartResult =
  | EphemeralVmRecipeStartSuccess
  | EphemeralVmRecipeStartFailure

export type EphemeralVmRecipeCleanupArgs = {
  recipe: OrcaVmRecipe
  repoPath: string
  context: EphemeralVmRecipeContext
  recipeResult: EphemeralVmRecipeResult
  env?: NodeJS.ProcessEnv
  maxCaptureBytes?: number
  signal?: AbortSignal
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
  spawnCommand?: typeof spawn
}

export type EphemeralVmRecipeLifecycleArgs = EphemeralVmRecipeCleanupArgs

export type EphemeralVmRecipeCleanupResult = {
  ok: boolean
  skipped: boolean
  error?: string
  stdout: string
  stderr: string
  exitCode: number | null
  signal: NodeJS.Signals | null
}

export type EphemeralVmRecipeResumeResult =
  | (EphemeralVmRecipeStartSuccess & { skipped: false })
  | (EphemeralVmRecipeStartFailure & { skipped: false })
  | {
      ok: true
      skipped: true
      context: EphemeralVmRecipeContext
      stdout: string
      stderr: string
    }

export async function runEphemeralVmRecipeStart(
  args: EphemeralVmRecipeStartArgs
): Promise<EphemeralVmRecipeStartResult> {
  assertRecipeRepoPath(args.repoPath)
  const context = buildRecipeContext(args.recipe, args.repoPath, args.context)
  const processResult = await runRecipeCommand({
    command: args.recipe.create,
    repoPath: args.repoPath,
    context,
    mode: 'create',
    resultSchemaVersion: getEphemeralVmRecipeResultSchemaVersion(args.recipe),
    env: withPersistedRecipeUserData(args.env, args.persistedRecipeUserData),
    maxCaptureBytes: args.maxCaptureBytes,
    signal: args.signal,
    onStdout: args.onStdout,
    onStderr: args.onStderr,
    spawnCommand: args.spawnCommand
  })

  const processFailure = getEphemeralVmRecipeStartProcessFailure(context, processResult)
  if (processFailure) {
    return processFailure
  }

  const parsed = parseEphemeralVmRecipeResult(processResult.stdout)
  if (!parsed.ok) {
    return {
      ok: false,
      context,
      error: parsed.error,
      ...processResult
    }
  }
  const checkoutModeError = getEphemeralVmRecipeCheckoutModeError(args.recipe, parsed.result)
  if (checkoutModeError) {
    return {
      ok: false,
      context,
      error: checkoutModeError,
      recipeResult: parsed.result,
      ...processResult
    }
  }

  return {
    ok: true,
    context,
    result: parsed.result,
    stdout: processResult.stdout,
    stderr: processResult.stderr
  }
}

export async function runEphemeralVmRecipeCleanup(
  args: EphemeralVmRecipeCleanupArgs
): Promise<EphemeralVmRecipeCleanupResult> {
  assertRecipeRepoPath(args.repoPath)
  if (args.recipe.destroyDisabled || !args.recipe.destroy) {
    return { ok: true, skipped: true, stdout: '', stderr: '', exitCode: null, signal: null }
  }

  const processResult = await runEphemeralVmRecipeLifecycleProcess(
    args,
    'destroy',
    args.recipe.destroy
  )
  const failure = getEphemeralVmRecipeDestroyFailure(processResult)
  if (failure) {
    return failure
  }

  return { ok: true, skipped: false, ...processResult }
}

export function runEphemeralVmRecipeAdopt(
  args: EphemeralVmRecipeLifecycleArgs
): Promise<EphemeralVmRecipeCleanupResult> {
  return runEphemeralVmRecipeLifecycleCommand(args, 'adopt')
}

export function runEphemeralVmRecipeSuspend(
  args: EphemeralVmRecipeLifecycleArgs
): Promise<EphemeralVmRecipeCleanupResult> {
  return runEphemeralVmRecipeLifecycleCommand(args, 'suspend')
}

export async function runEphemeralVmRecipeResume(
  args: EphemeralVmRecipeLifecycleArgs
): Promise<EphemeralVmRecipeResumeResult> {
  assertRecipeRepoPath(args.repoPath)
  if (!args.recipe.resume) {
    return {
      ok: true,
      skipped: true,
      context: args.context,
      stdout: '',
      stderr: ''
    }
  }

  const processResult = await runEphemeralVmRecipeLifecycleProcess(
    args,
    'resume',
    args.recipe.resume
  )
  if (processResult.exitCode !== 0) {
    return {
      ok: false,
      skipped: false,
      context: args.context,
      error: `Resume exited with code ${processResult.exitCode ?? 'unknown'}.`,
      ...processResult
    }
  }

  const parsed = parseEphemeralVmRecipeResult(processResult.stdout)
  if (!parsed.ok) {
    return {
      ok: false,
      skipped: false,
      context: args.context,
      error: parsed.error,
      ...processResult
    }
  }
  const checkoutModeError = getEphemeralVmRecipeCheckoutModeError(args.recipe, parsed.result)
  if (checkoutModeError) {
    return {
      ok: false,
      skipped: false,
      context: args.context,
      error: checkoutModeError,
      recipeResult: parsed.result,
      ...processResult
    }
  }

  return {
    ok: true,
    skipped: false,
    context: args.context,
    result: parsed.result,
    stdout: processResult.stdout,
    stderr: processResult.stderr
  }
}

function buildRecipeContext(
  recipe: OrcaVmRecipe,
  repoPath: string,
  context: EphemeralVmRecipeStartArgs['context'] = {}
): EphemeralVmRecipeContext {
  return {
    ...context,
    instanceId: context.instanceId ?? `orca-${randomUUID()}`,
    recipeId: recipe.id,
    repoPath
  }
}

function withPersistedRecipeUserData(
  env: NodeJS.ProcessEnv | undefined,
  values: JsonValue[] | undefined
): NodeJS.ProcessEnv | undefined {
  if (!values) {
    return env
  }
  const serialized = JSON.stringify(values)
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PERSISTED_RECIPE_USER_DATA_BYTES) {
    throw new Error('Persisted recipe user data exceeds the 8 KiB process environment limit.')
  }
  return { ...env, ORCA_VM_PERSISTED_RECIPE_USER_DATA: serialized }
}
