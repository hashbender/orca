import { resolve } from 'node:path'
import { buildRecipeResult, refreshCertificate } from './tenki-sandbox-connection.mjs'
import {
  listRecoverableAllocations,
  markSandboxAllocation,
  recordSandboxAllocation,
  removeSandboxSessionState
} from './tenki-sandbox-allocation.mjs'
import { assertSupportedPlatform, buildCreateArgs } from './tenki-sandbox-configuration.mjs'
import { provisionRepository, resolveProvisionSource } from './tenki-sandbox-git.mjs'
import {
  assertSessionId,
  resolveTenkiCommand,
  runTenkiJson,
  runTenkiProxy,
  sessionIdFromJson
} from './tenki-sandbox-process.mjs'

const MAX_LIFECYCLE_INPUT_BYTES = 1024 * 1024
const SESSION_POLL_ATTEMPTS = 180
const SESSION_POLL_INTERVAL_MS = 1_000
const TERMINAL_STATUSES = new Set(['FAILED', 'TERMINATED', 'STOPPED'])

export async function createSandbox(options = {}) {
  const env = options.env || process.env
  assertSupportedPlatform(options.platform)
  const runJson = options.runJson || runTenkiJson
  const resolveSource = options.resolveSource || resolveProvisionSource
  const provision = options.provision || provisionRepository
  const buildResult = options.buildResult || buildRecipeResult
  if (env.ORCA_RECIPE_RESULT_SCHEMA_VERSION !== '2') {
    throw new Error('The Tenki recipe requires Orca provisioned-root schema version 2.')
  }
  await recoverAbandonedAllocations(options)
  const source = await resolveSource(env, options.cwd)
  const createValue = await runJson(buildCreateArgs(env), options)
  const sessionId = sessionIdFromJson(createValue)
  try {
    await (options.recordAllocation || recordSandboxAllocation)(sessionId, {
      ...options,
      ownerPid: process.pid
    })
    await waitForSessionStatus(sessionId, 'RUNNING', options)
    process.stderr.write(`Tenki sandbox ${sessionId.slice(0, 8)} is running.\n`)
    const projectRoot = await provision(sessionId, source, options)
    return await buildResult(sessionId, projectRoot, options)
  } catch (error) {
    const cleanupError = await terminateAndForgetSession(sessionId, {
      ...options,
      ownerPid: process.pid
    }).catch((failure) => failure)
    if (cleanupError !== undefined) {
      throw new Error(
        `${errorMessage(error)} Cleanup of Tenki sandbox ${sessionId} also failed: ${errorMessage(cleanupError)}`
      )
    }
    throw error
  }
}

export async function suspendSandbox(payload, options = {}) {
  const sessionId = sessionIdFromPayload(payload, 'suspend')
  if ((await getSessionStatus(sessionId, options)) === 'PAUSED') {
    return
  }
  await pauseSession(sessionId, options)
  process.stderr.write(`Paused Tenki sandbox ${sessionId.slice(0, 8)}.\n`)
}

export async function adoptSandbox(payload, options = {}) {
  const sessionId = sessionIdFromPayload(payload, 'adopt')
  await (options.markAllocation || markSandboxAllocation)(sessionId, 'published', options)
}

export async function resumeSandbox(payload, options = {}) {
  const sessionId = sessionIdFromPayload(payload, 'resume')
  try {
    await (options.runJson || runTenkiJson)(
      ['sandbox', 'resume', '--wait', '--json', '--session', sessionId],
      options
    )
    const projectRoot = payload.recipeResult?.connection?.projectRoot
    if (typeof projectRoot !== 'string' || !projectRoot.startsWith('/')) {
      throw new Error('The Tenki lifecycle payload is missing its provisioned project root.')
    }
    return await (options.buildResult || buildRecipeResult)(sessionId, projectRoot, options)
  } catch (error) {
    try {
      await compensateFailedResume(sessionId, options)
    } catch (pauseError) {
      throw new Error(
        `${errorMessage(error)} Tenki sandbox ${sessionId} could not be re-paused: ${errorMessage(pauseError)}`
      )
    }
    throw error
  }
}

async function compensateFailedResume(sessionId, options) {
  const status = await getSessionStatus(sessionId, options).catch(() => 'UNKNOWN')
  if (status === 'PAUSED' || TERMINAL_STATUSES.has(status)) {
    return
  }
  await pauseSession(sessionId, options)
}

export async function destroySandbox(payload, options = {}) {
  const sessionId = sessionIdFromPayload(payload, 'destroy')
  try {
    await terminateAndForgetSession(sessionId, options)
  } catch (error) {
    throw new Error(`Could not terminate Tenki sandbox ${sessionId}: ${errorMessage(error)}`)
  }
  process.stderr.write(`Terminated Tenki sandbox ${sessionId.slice(0, 8)}.\n`)
}

export function sessionIdFromPayload(payload, expectedMode) {
  if (payload?.schemaVersion !== 1 || payload?.mode !== expectedMode) {
    throw new Error(`Invalid Tenki ${expectedMode} lifecycle payload.`)
  }
  if (payload.recipeResult?.userData?.provider !== 'tenki') {
    throw new Error('The lifecycle payload is not owned by Tenki.')
  }
  return assertSessionId(payload.recipeResult.userData.sessionId)
}

export async function waitForSessionStatus(sessionId, expectedStatus, options = {}) {
  const attempts = options.pollAttempts || SESSION_POLL_ATTEMPTS
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const status = await getSessionStatus(sessionId, options)
    if (status === expectedStatus) {
      return status
    }
    if (TERMINAL_STATUSES.has(status)) {
      throw new Error(`Tenki sandbox ${sessionId} entered terminal state ${status}.`)
    }
    if (attempt + 1 < attempts) {
      await (options.sleep || delay)(options.pollIntervalMs || SESSION_POLL_INTERVAL_MS)
    }
  }
  throw new Error(`Tenki sandbox ${sessionId} did not reach ${expectedStatus} before timeout.`)
}

export async function recoverAbandonedAllocations(options = {}) {
  const allocations = await (options.listRecoverable || listRecoverableAllocations)(options)
  const persistedSessionIds = sessionIdsFromPersistedUserData(options.env || process.env)
  for (const allocation of allocations) {
    if (persistedSessionIds.has(allocation.sessionId)) {
      await (options.markAllocation || markSandboxAllocation)(
        allocation.sessionId,
        'published',
        options
      )
      continue
    }
    try {
      await terminateAndForgetSession(allocation.sessionId, { ...options, ownerPid: process.pid })
    } catch (error) {
      throw new Error(
        `Could not recover Tenki sandbox ${allocation.sessionId}: ${errorMessage(error)}`
      )
    }
  }
}

export function sessionIdsFromPersistedUserData(env) {
  const text = env.ORCA_VM_PERSISTED_RECIPE_USER_DATA
  if (!text) {
    return new Set()
  }
  let values
  try {
    values = JSON.parse(text)
  } catch {
    throw new Error('Orca provided invalid persisted recipe user data.')
  }
  if (!Array.isArray(values)) {
    throw new Error('Orca provided invalid persisted recipe user data.')
  }
  return new Set(
    values
      .filter((value) => value?.provider === 'tenki')
      .map((value) => assertSessionId(value.sessionId))
  )
}

async function getSessionStatus(sessionId, options) {
  const value = await (options.runJson || runTenkiJson)(
    ['sandbox', 'get', '--json', '--session', sessionId],
    options
  )
  const status = value?.status ?? value?.state ?? value?.session?.status ?? value?.sandbox?.status
  if (typeof status !== 'string' || !status.trim()) {
    throw new Error('Tenki returned a sandbox record without a status.')
  }
  return status.trim().toUpperCase()
}

async function pauseSession(sessionId, options) {
  await (options.runJson || runTenkiJson)(
    ['sandbox', 'pause', '--json', '--session', sessionId],
    options
  )
  await waitForSessionStatus(sessionId, 'PAUSED', options)
}

// A failed terminate keeps the exact UUID recoverable in a cleanup_failed journal.
async function terminateAndForgetSession(sessionId, options) {
  try {
    await (options.runJson || runTenkiJson)(
      ['sandbox', 'terminate', '--json', '--session', sessionId],
      options
    )
  } catch (error) {
    await markSandboxAllocation(sessionId, 'cleanup_failed', {
      ...options,
      lastError: errorMessage(error)
    }).catch(() => undefined)
    throw error
  }
  await (options.removeCertificate || removeSandboxSessionState)(sessionId, options)
}

async function readLifecyclePayload() {
  let text = ''
  for await (const chunk of process.stdin) {
    text += chunk
    if (Buffer.byteLength(text, 'utf8') > MAX_LIFECYCLE_INPUT_BYTES) {
      throw new Error('Tenki lifecycle payload exceeds the supported size.')
    }
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('Tenki lifecycle payload is not valid JSON.')
  }
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds))
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function writeStdoutLine(value) {
  return new Promise((resolveWrite, rejectWrite) => {
    process.stdout.write(`${JSON.stringify(value)}\n`, (error) => {
      if (error) {
        rejectWrite(error)
      } else {
        resolveWrite()
      }
    })
  })
}

async function main() {
  const [mode, sessionId, proxyCommand] = process.argv.slice(2)
  const options = {
    command: proxyCommand || resolveTenkiCommand(),
    ownerPid: recipeParentProcessId(process.env)
  }
  if (mode === 'proxy') {
    runTenkiProxy(sessionId, options)
    return
  }
  if (mode === 'refresh') {
    await refreshCertificate(sessionId, options)
    return
  }
  if (mode === 'create') {
    const result = await createSandbox(options)
    await writeStdoutLine(result)
    await markSandboxAllocation(result.userData.sessionId, 'handoff', options)
    return
  }
  const payload = await readLifecyclePayload()
  if (mode === 'adopt') {
    await adoptSandbox(payload, options)
  } else if (mode === 'suspend') {
    await suspendSandbox(payload, options)
  } else if (mode === 'resume') {
    await writeStdoutLine(await resumeSandbox(payload, options))
  } else if (mode === 'destroy') {
    await destroySandbox(payload, options)
  } else {
    throw new Error(
      'Usage: tenki-sandbox-recipe.mjs <create|adopt|suspend|resume|destroy|refresh|proxy>'
    )
  }
}

export function recipeParentProcessId(env) {
  if (!env.ORCA_VM_PARENT_PID) {
    return process.pid
  }
  const value = Number(env.ORCA_VM_PARENT_PID)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error('Orca provided an invalid recipe parent process ID.')
  }
  return value
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
