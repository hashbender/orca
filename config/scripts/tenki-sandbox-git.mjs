import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runTenkiJson } from './tenki-sandbox-process.mjs'

const execFileAsync = promisify(execFile)
const COMMIT_PATTERN = /^[0-9a-f]{40,64}$/i
const SAFE_REF_PATTERN = /^(?!-)[^\0\r\n\s~^:?*\\]+$/

export async function resolveProvisionSource(env = process.env, cwd = process.cwd()) {
  const explicit = {
    repoUrl: env.ORCA_REPO_URL?.trim(),
    ref: env.ORCA_REPO_REF?.trim(),
    head: env.ORCA_REPO_REF_HEAD?.trim(),
    branch: env.ORCA_REPO_BRANCH?.trim()
  }
  if (explicit.repoUrl || explicit.ref || explicit.head || explicit.branch) {
    assertCompleteSource(explicit)
    return normalizeSource(explicit)
  }
  return resolveDoctorSource(cwd)
}

export async function provisionRepository(sessionId, source, options = {}) {
  const homeResult = await runRemoteCommand(sessionId, 'printf \'%s\' "$HOME"', options)
  const home = homeResult.stdout.trim()
  if (!home.startsWith('/')) {
    throw new Error('Tenki sandbox did not return an absolute home directory.')
  }
  const projectRoot = `${home.replace(/\/$/, '')}/workspaces/orca`
  const script = [
    'set -eu',
    `root=${quotePosix(projectRoot)}`,
    `repo=${quotePosix(source.repoUrl)}`,
    `ref=${quotePosix(source.ref)}`,
    `head=${quotePosix(source.head)}`,
    `branch=${quotePosix(source.branch)}`,
    'mkdir -p "$(dirname "$root")"',
    'if [ ! -d "$root/.git" ]; then git clone --no-checkout "$repo" "$root"; fi',
    'cd "$root"',
    'git remote set-url origin "$repo"',
    'git fetch --no-tags origin "$ref"',
    'git cat-file -e "${head}^{commit}"',
    'git checkout -B "$branch" "$head"',
    'test "$(git rev-parse HEAD)" = "$head"'
  ].join('\n')
  await runRemoteCommand(sessionId, script, { ...options, timeout: '3m' })
  return projectRoot
}

export async function runRemoteCommand(sessionId, script, options = {}) {
  const value = await runTenkiJson(
    [
      'sandbox',
      'exec',
      '--session',
      sessionId,
      '--timeout',
      options.timeout || '30s',
      '--json',
      '--',
      'sh',
      '-lc',
      script
    ],
    options
  )
  const exitCode = value?.exit_code ?? value?.exitCode ?? value?.result?.exit_code
  const stdout = value?.stdout ?? value?.result?.stdout ?? ''
  const stderr = value?.stderr ?? value?.result?.stderr ?? ''
  if (!Number.isInteger(exitCode) || exitCode !== 0) {
    const detail = typeof stderr === 'string' ? stderr.trim().slice(0, 2_000) : ''
    throw new Error(`Tenki sandbox command failed${detail ? `: ${detail}` : '.'}`)
  }
  return { stdout: String(stdout), stderr: String(stderr) }
}

export function normalizePublicRepoUrl(value) {
  let normalized = value
  const scp = value.match(/^git@([^:]+):(.+)$/)
  if (scp) {
    normalized = `https://${scp[1]}/${scp[2]}`
  } else if (value.startsWith('ssh://')) {
    let sshUrl
    try {
      sshUrl = new URL(value)
    } catch {
      throw new Error('Tenki provisioned-root currently requires a public HTTPS Git remote.')
    }
    if (sshUrl.port) {
      throw new Error('SSH remotes with explicit ports require an explicit public HTTPS remote.')
    }
    normalized = `https://${sshUrl.hostname}${sshUrl.pathname}`
  }
  let parsed
  try {
    parsed = new URL(normalized)
  } catch {
    throw new Error('Tenki provisioned-root currently requires a public HTTPS Git remote.')
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('Tenki provisioned-root currently requires a public HTTPS Git remote.')
  }
  return parsed.toString()
}

function normalizeSource(source) {
  if (!COMMIT_PATTERN.test(source.head)) {
    throw new Error('ORCA_REPO_REF_HEAD must be a full commit ID.')
  }
  if (!SAFE_REF_PATTERN.test(source.ref) || !SAFE_REF_PATTERN.test(source.branch)) {
    throw new Error('Orca provided an unsafe Git ref or branch name.')
  }
  return { ...source, repoUrl: normalizePublicRepoUrl(source.repoUrl) }
}

function assertCompleteSource(source) {
  if (!source.repoUrl || !source.ref || !source.head || !source.branch) {
    throw new Error('Tenki provisioned-root requires Orca repository URL, ref, head, and branch.')
  }
}

async function resolveDoctorSource(cwd) {
  const repoUrl = await readGit(cwd, ['config', '--get', 'remote.origin.url'])
  const remoteHead = await readGit(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  const remoteBranch = remoteHead.replace(/^origin\//, '')
  const head = await readGit(cwd, ['rev-parse', `origin/${remoteBranch}^{commit}`])
  return normalizeSource({
    repoUrl,
    ref: `refs/heads/${remoteBranch}`,
    head,
    branch: 'orca-tenki-doctor'
  })
}

async function readGit(cwd, args) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      windowsHide: true
    })
    const value = stdout.trim()
    if (!value) {
      throw new Error('empty output')
    }
    return value
  } catch {
    throw new Error('Could not derive the default origin source for Tenki recipe doctor.')
  }
}

function quotePosix(value) {
  if (value.includes('\0') || value.includes('\r') || value.includes('\n')) {
    throw new Error('Remote command values cannot contain control characters.')
  }
  return `'${value.replaceAll("'", "'\\''")}'`
}
