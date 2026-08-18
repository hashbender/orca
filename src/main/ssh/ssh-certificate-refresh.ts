import { exec } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { SshTarget } from '../../shared/ssh-types'

const execAsync = promisify(exec)
const CERTIFICATE_REFRESH_AGE_MS = 4 * 60 * 1000
const CERTIFICATE_REFRESH_TIMEOUT_MS = 60 * 1000
const refreshes = new Map<string, Promise<void>>()

type RefreshOptions = {
  signal?: AbortSignal
  now?: number
  readModifiedAt?: (path: string) => Promise<number>
  runCommand?: (command: string, signal?: AbortSignal) => Promise<void>
}

export async function ensureFreshSshCertificate(
  target: SshTarget,
  options: RefreshOptions = {}
): Promise<void> {
  if (!target.certificateFile || !target.certificateRefreshCommand) {
    return
  }
  const now = options.now ?? Date.now()
  const readModifiedAt = options.readModifiedAt ?? modifiedAt
  const modifiedAtMs = await readModifiedAt(target.certificateFile).catch(() => 0)
  if (now - modifiedAtMs < CERTIFICATE_REFRESH_AGE_MS) {
    return
  }
  const key = `${target.certificateFile}\0${target.certificateRefreshCommand}`
  const existing = refreshes.get(key)
  if (existing) {
    return existing
  }
  const refresh = (async () => {
    await (options.runCommand ?? runRefreshCommand)(
      target.certificateRefreshCommand!,
      options.signal
    )
    const refreshedAt = await readModifiedAt(target.certificateFile!)
    if (now - refreshedAt >= CERTIFICATE_REFRESH_AGE_MS) {
      throw new Error('The SSH certificate refresh command did not update its certificate file.')
    }
  })().finally(() => refreshes.delete(key))
  refreshes.set(key, refresh)
  return refresh
}

async function modifiedAt(path: string): Promise<number> {
  return (await stat(path)).mtimeMs
}

async function runRefreshCommand(command: string, signal?: AbortSignal): Promise<void> {
  try {
    await execAsync(command, {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      timeout: CERTIFICATE_REFRESH_TIMEOUT_MS,
      windowsHide: true,
      ...(signal ? { signal } : {})
    })
  } catch (error) {
    throw new Error('Could not refresh the SSH certificate.', { cause: error })
  }
}
