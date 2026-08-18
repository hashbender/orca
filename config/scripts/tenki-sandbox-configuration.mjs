export function buildCreateArgs(env = process.env) {
  const args = [
    'sandbox',
    'create',
    '--json',
    '--no-wait',
    '--name',
    sandboxName(env),
    '--tags',
    'orca',
    '--cpu',
    positiveInteger(env.TENKI_ORCA_CPU, 4, 'TENKI_ORCA_CPU'),
    '--memory-mb',
    positiveInteger(env.TENKI_ORCA_MEMORY_MB, 8192, 'TENKI_ORCA_MEMORY_MB'),
    '--disk-size-gb',
    positiveInteger(env.TENKI_ORCA_DISK_SIZE_GB, 50, 'TENKI_ORCA_DISK_SIZE_GB'),
    '--max-duration',
    duration(env.TENKI_ORCA_MAX_DURATION, '8h', 'TENKI_ORCA_MAX_DURATION'),
    '--pause-retention',
    duration(env.TENKI_ORCA_PAUSE_RETENTION, '168h', 'TENKI_ORCA_PAUSE_RETENTION')
  ]
  const sources = [
    ['--from-template-spec', env.TENKI_ORCA_TEMPLATE],
    ['--snapshot', env.TENKI_ORCA_SNAPSHOT],
    ['--image', env.TENKI_ORCA_IMAGE]
  ].filter(([, value]) => value?.trim())
  if (sources.length > 1) {
    throw new Error(
      'Set only one of TENKI_ORCA_TEMPLATE, TENKI_ORCA_SNAPSHOT, or TENKI_ORCA_IMAGE.'
    )
  }
  if (sources[0]) {
    args.push(sources[0][0], sources[0][1].trim())
  }
  if (env.TENKI_ORCA_POLICY?.trim()) {
    args.push('--policy', env.TENKI_ORCA_POLICY.trim())
  }
  return args
}

export function assertSupportedPlatform(platform = process.platform) {
  if (platform === 'win32') {
    throw new Error(
      'The Tenki CLI does not currently support native Windows. Run Orca on macOS or Linux.'
    )
  }
}

function positiveInteger(value, fallback, name) {
  const parsed = value?.trim() || String(fallback)
  if (!/^[1-9]\d*$/.test(parsed)) {
    throw new Error(`${name} must be a positive integer.`)
  }
  return parsed
}

function duration(value, fallback, name) {
  const parsed = value?.trim() || fallback
  if (!/^[1-9]\d*(?:s|m|h)$/.test(parsed)) {
    throw new Error(`${name} must be a positive duration such as 30m or 8h.`)
  }
  return parsed
}

function sandboxName(env) {
  const source = env.ORCA_WORKSPACE_NAME || env.ORCA_VM_INSTANCE_ID || 'workspace'
  const slug = source
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 36)
  const instance = (env.ORCA_VM_INSTANCE_ID || 'manual').replace(/[^a-zA-Z0-9]/g, '')
  return `orca-${slug || 'workspace'}-${instance.slice(-8).toLowerCase()}`
}
