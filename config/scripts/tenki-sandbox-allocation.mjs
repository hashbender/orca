import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { assertSessionId } from './tenki-sandbox-process.mjs'

const ALLOCATION_FILE = 'allocation.json'
const ALLOCATION_STATES = ['pending', 'handoff', 'published', 'cleanup_failed']
const RECOVERABLE_STATES = ['pending', 'handoff', 'cleanup_failed']

export async function recordSandboxAllocation(sessionId, options = {}) {
  await writeAllocation(
    {
      version: 1,
      provider: 'tenki',
      sessionId,
      state: 'pending',
      ownerPid: options.ownerPid ?? process.pid,
      createdAt: options.now ?? Date.now()
    },
    options
  )
}

export async function markSandboxAllocation(sessionId, state, options = {}) {
  const existing = await readAllocation(sessionId, options)
  await writeAllocation(
    {
      ...existing,
      state,
      ownerPid: options.ownerPid ?? process.pid,
      updatedAt: options.now ?? Date.now(),
      ...(options.lastError ? { lastError: String(options.lastError).slice(0, 2_000) } : {})
    },
    options
  )
}

export async function listRecoverableAllocations(options = {}) {
  const root = allocationRoot(options)
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return []
    }
    throw error
  }
  const allocations = []
  for (const entry of entries) {
    if (entry.isDirectory()) {
      allocations.push(await readAllocation(entry.name, options).catch(() => null))
    }
  }
  return allocations
    .filter(
      (allocation) =>
        allocation &&
        RECOVERABLE_STATES.includes(allocation.state) &&
        !isProcessAlive(allocation.ownerPid)
    )
    .sort((left, right) => left.createdAt - right.createdAt)
}

export async function removeSandboxSessionState(sessionId, options = {}) {
  await rm(sessionStateDirectory(sessionId, options), { recursive: true, force: true })
}

export function sessionCertificatePath(sessionId, options = {}) {
  return join(sessionStateDirectory(sessionId, options), 'identity-cert.pub')
}

export function sessionStateDirectory(sessionId, options = {}) {
  assertSessionId(sessionId)
  return join(allocationRoot(options), sessionId)
}

/** Why chmod after mkdir: mkdir's mode is umask-subject and skipped for an existing directory. */
export async function ensurePrivateSessionDirectory(sessionId, options = {}) {
  const directory = sessionStateDirectory(sessionId, options)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700)
  return directory
}

async function readAllocation(sessionId, options) {
  const value = JSON.parse(
    await readFile(join(sessionStateDirectory(sessionId, options), ALLOCATION_FILE), 'utf8')
  )
  if (
    value?.version !== 1 ||
    value?.provider !== 'tenki' ||
    value?.sessionId !== sessionId ||
    !ALLOCATION_STATES.includes(value?.state) ||
    !Number.isInteger(value?.ownerPid) ||
    !Number.isFinite(value?.createdAt)
  ) {
    throw new Error(`Invalid Tenki allocation journal for ${sessionId}.`)
  }
  return value
}

async function writeAllocation(value, options) {
  const directory = await ensurePrivateSessionDirectory(value.sessionId, options)
  const temporaryPath = join(directory, `.allocation-${process.pid}-${Date.now()}.tmp`)
  await writeFile(temporaryPath, `${JSON.stringify(value)}\n`, { mode: 0o600 })
  await rename(temporaryPath, join(directory, ALLOCATION_FILE))
}

function allocationRoot(options) {
  return (
    options.stateRoot ||
    process.env.TENKI_ORCA_STATE_ROOT ||
    join(homedir(), '.orca', 'tenki-sessions')
  )
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}
