import { execFile } from 'node:child_process'
import { chmod, copyFile, mkdir, rename } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { removeSandboxSessionState, sessionCertificatePath } from './tenki-sandbox-allocation.mjs'
import {
  assertSessionId,
  quoteCommandToken,
  resolveTenkiCommand,
  runTenkiJson,
  sanitizeTenkiEnvironment
} from './tenki-sandbox-process.mjs'

const execFileAsync = promisify(execFile)
const RECIPE_SCRIPT_PATH = fileURLToPath(new URL('./tenki-sandbox-recipe.mjs', import.meta.url))

export async function buildRecipeResult(sessionId, projectRoot, options = {}) {
  assertSessionId(sessionId)
  const ssh = await readSshDescriptor(sessionId, options)
  const certificateFile = await persistCertificate(sessionId, ssh.certificateFile, options)
  const target = {
    label: `Tenki ${sessionId.slice(0, 8)}`,
    host: `tenki-${sessionId}`,
    port: ssh.port,
    username: ssh.username,
    identityFile: ssh.identityFile,
    certificateFile,
    certificateRefreshCommand: buildRefreshCommand(sessionId, options),
    identitiesOnly: true,
    proxyCommand: buildProxyCommand(sessionId, options),
    relayGracePeriodSeconds: 0
  }
  if (options.preflight !== false) {
    await preflightSsh(target, options)
  }
  return {
    schemaVersion: 2,
    checkoutMode: 'provisioned-root',
    connection: { type: 'ssh', projectRoot, target },
    userData: { provider: 'tenki', sessionId }
  }
}

export async function removePersistedCertificate(sessionId, options = {}) {
  await removeSandboxSessionState(sessionId, options)
}

export function buildProxyCommand(sessionId, options = {}) {
  assertSessionId(sessionId)
  const command = options.command || resolveTenkiCommand(options.env)
  return [process.execPath, RECIPE_SCRIPT_PATH, 'proxy', sessionId, command]
    .map((token) => quoteCommandToken(token, options.platform))
    .join(' ')
}

export function buildRefreshCommand(sessionId, options = {}) {
  assertSessionId(sessionId)
  const command = options.command || resolveTenkiCommand(options.env)
  return [process.execPath, RECIPE_SCRIPT_PATH, 'refresh', sessionId, command]
    .map((token) => quoteCommandToken(token, options.platform))
    .join(' ')
}

export async function refreshCertificate(sessionId, options = {}) {
  const ssh = await readSshDescriptor(assertSessionId(sessionId), options)
  return persistCertificate(sessionId, ssh.certificateFile, options)
}

export async function readSshDescriptor(sessionId, options) {
  const value = await (options.runJson || runTenkiJson)(
    ['sandbox', 'ssh-command', '--json', '--session', sessionId],
    options
  )
  const username = value?.user ?? value?.username
  const port = Number(value?.port ?? 22)
  const identityFile = value?.identity_file ?? value?.identityFile
  const certificateFile = value?.certificate_file ?? value?.certificateFile
  if (
    typeof username !== 'string' ||
    !username ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    typeof identityFile !== 'string' ||
    !isAbsolute(identityFile) ||
    typeof certificateFile !== 'string' ||
    !isAbsolute(certificateFile)
  ) {
    throw new Error('Tenki returned incomplete SSH connection metadata.')
  }
  return { username, port, identityFile, certificateFile }
}

async function persistCertificate(sessionId, sourcePath, options = {}) {
  const targetPath = sessionCertificatePath(sessionId, options)
  const temporaryPath = `${targetPath}.${process.pid}.tmp`
  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 })
  await chmod(dirname(targetPath), 0o700)
  await copyFile(sourcePath, temporaryPath)
  await chmod(temporaryPath, 0o600)
  await rename(temporaryPath, targetPath)
  return targetPath
}

async function preflightSsh(target, options) {
  const args = [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=45',
    '-o',
    'ControlMaster=no',
    '-p',
    String(target.port),
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-i',
    target.identityFile,
    '-o',
    `CertificateFile=${target.certificateFile}`,
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    `ProxyCommand=${target.proxyCommand}`,
    '--',
    `${target.username}@${target.host}`,
    'true'
  ]
  try {
    await (options.runSsh || execFileAsync)(options.sshCommand || 'ssh', args, {
      encoding: 'utf8',
      env: sanitizeTenkiEnvironment(options.env),
      maxBuffer: 1024 * 1024,
      timeout: 60_000,
      windowsHide: true
    })
  } catch (error) {
    const detail = typeof error?.stderr === 'string' ? error.stderr.trim().slice(0, 1_000) : ''
    throw new Error(`OpenSSH could not connect to the Tenki sandbox${detail ? `: ${detail}` : '.'}`)
  }
}
