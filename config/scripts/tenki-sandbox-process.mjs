import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const MAX_PROVIDER_OUTPUT_BYTES = 2 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000
const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function sanitizeTenkiEnvironment(source = process.env) {
  const allowedNames = new Set([
    'APPDATA',
    'COMSPEC',
    'HOME',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'LANG',
    'LOCALAPPDATA',
    'NO_PROXY',
    'PATH',
    'PATHEXT',
    'SSL_CERT_DIR',
    'SSL_CERT_FILE',
    'SYSTEMROOT',
    'TEMP',
    'TMP',
    'TMPDIR',
    'USERPROFILE',
    'XDG_CONFIG_HOME'
  ])
  return Object.fromEntries(
    Object.entries(source).filter(
      ([name, value]) =>
        typeof value === 'string' &&
        (allowedNames.has(name.toUpperCase()) ||
          name.toUpperCase().startsWith('LC_') ||
          name.toUpperCase().startsWith('TENKI_'))
    )
  )
}

export function resolveTenkiCommand(env = process.env) {
  const command = env.TENKI_ORCA_COMMAND?.trim() || 'tenki'
  if (command.includes('\0') || command.includes('\r') || command.includes('\n')) {
    throw new Error('TENKI_ORCA_COMMAND must name one executable.')
  }
  return command
}

export async function runTenkiJson(args, options = {}) {
  const result = await runTenki(args, options)
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new Error(`Tenki returned invalid JSON for ${describeAction(args)}.`)
  }
}

export async function runTenki(args, options = {}) {
  const command = options.command || resolveTenkiCommand(options.env)
  try {
    const result = await execFileAsync(command, args, {
      encoding: 'utf8',
      env: sanitizeTenkiEnvironment(options.env),
      maxBuffer: MAX_PROVIDER_OUTPUT_BYTES,
      timeout: options.timeoutMs || DEFAULT_TIMEOUT_MS,
      windowsHide: true
    })
    return { stdout: result.stdout, stderr: result.stderr }
  } catch (error) {
    const stderr = cleanProviderError(error?.stderr)
    const suffix = stderr ? `: ${stderr}` : ''
    const wrapped = new Error(`Tenki ${describeAction(args)} failed${suffix}`)
    wrapped.cause = error
    wrapped.providerStdout = typeof error?.stdout === 'string' ? error.stdout : ''
    throw wrapped
  }
}

export function runTenkiProxy(sessionId, options = {}) {
  assertSessionId(sessionId)
  const command = options.command || resolveTenkiCommand(options.env)
  const child = spawn(command, ['sandbox', 'ssh-proxy', '--session', sessionId], {
    env: sanitizeTenkiEnvironment(options.env),
    stdio: 'inherit',
    windowsHide: true
  })
  child.once('error', (error) => {
    process.stderr.write(`Tenki SSH proxy failed: ${error.message}\n`)
  })
  child.once('exit', (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0)
  })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => child.kill(signal))
  }
}

export function assertSessionId(value) {
  if (typeof value !== 'string' || !SESSION_ID_PATTERN.test(value)) {
    throw new Error('Tenki returned an invalid sandbox session ID.')
  }
  return value
}

export function sessionIdFromJson(value) {
  const candidates = [
    value?.id,
    value?.session_id,
    value?.sessionId,
    value?.session?.id,
    value?.sandbox?.id
  ]
  const sessionId = candidates.find((candidate) => typeof candidate === 'string')
  return assertSessionId(sessionId)
}

export function quoteCommandToken(value, platform = process.platform) {
  if (value.includes('\0') || value.includes('\r') || value.includes('\n')) {
    throw new Error('Proxy command tokens cannot contain control characters.')
  }
  if (platform === 'win32') {
    return `"${value.replaceAll('%', '%%').replaceAll('"', '""')}"`
  }
  return `'${value.replaceAll("'", "'\\''")}'`
}

function describeAction(args) {
  return args.slice(0, 3).join(' ')
}

function cleanProviderError(value) {
  if (typeof value !== 'string') {
    return ''
  }
  return value.trim().replaceAll(/\s+/g, ' ').slice(0, 2_000)
}
