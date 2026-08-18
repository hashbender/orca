import { chmodSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getProvisionedRootResumeIntegrityError } from './ephemeral-vm-resume-integrity'
import { ensureFreshSshCertificate } from './ssh/ssh-certificate-refresh'
import {
  runEphemeralVmRecipeAdopt,
  runEphemeralVmRecipeCleanup,
  runEphemeralVmRecipeResume,
  runEphemeralVmRecipeStart,
  runEphemeralVmRecipeSuspend
} from '../shared/ephemeral-vm-recipe-runner'
import { getEphemeralVmRecipeResultConnection } from '../shared/ephemeral-vm-recipes'

const SESSION_ID = '018f62b8-4bcc-7c87-a877-32d9bd9ab92a'
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('Tenki recipe process contract', () => {
  it('runs create, suspend, resume, certificate rotation, and destroy through Orca', async () => {
    const fixture = createFakeTenkiFixture()
    const recipe = {
      id: 'tenki-sandbox',
      name: 'Tenki Sandbox',
      checkoutMode: 'provisioned-root' as const,
      create: 'node ./config/scripts/tenki-sandbox-recipe.mjs create',
      adopt: 'node ./config/scripts/tenki-sandbox-recipe.mjs adopt',
      suspend: 'node ./config/scripts/tenki-sandbox-recipe.mjs suspend',
      resume: 'node ./config/scripts/tenki-sandbox-recipe.mjs resume',
      destroy: 'node ./config/scripts/tenki-sandbox-recipe.mjs destroy'
    }
    const env = {
      PATH: `${fixture.dir}${path.delimiter}${process.env.PATH ?? ''}`,
      TENKI_ORCA_COMMAND: fixture.tenkiPath,
      TENKI_ORCA_STATE_ROOT: fixture.sessionRoot,
      TENKI_FAKE_STATE: fixture.providerStatePath
    }
    const context = {
      repoUrl: 'https://github.com/hashbender/orca.git',
      ref: 'refs/heads/main',
      expectedRefHead: 'a'.repeat(40),
      branch: 'tenki-contract-test'
    }

    const started = await runEphemeralVmRecipeStart({
      recipe,
      repoPath: process.cwd(),
      context,
      env
    })
    expect(started.ok).toBe(true)
    if (!started.ok) {
      throw new Error(started.error)
    }
    const startedConnection = getEphemeralVmRecipeResultConnection(started.result)
    expect(startedConnection.type).toBe('ssh')
    if (startedConnection.type !== 'ssh') {
      throw new Error('Expected SSH connection')
    }
    const allocationPath = path.join(fixture.sessionRoot, SESSION_ID, 'allocation.json')
    expect(JSON.parse(readFileSync(allocationPath, 'utf8'))).toMatchObject({
      state: 'handoff',
      ownerPid: process.pid
    })
    const firstCertificate = readFileSync(startedConnection.target.certificateFile!, 'utf8')
    utimesSync(startedConnection.target.certificateFile!, new Date(0), new Date(0))
    await withEnvironment(
      {
        TENKI_FAKE_STATE: fixture.providerStatePath,
        TENKI_ORCA_STATE_ROOT: fixture.sessionRoot
      },
      () => ensureFreshSshCertificate({ ...startedConnection.target, id: 'tenki-contract-target' })
    )
    expect(readFileSync(startedConnection.target.certificateFile!, 'utf8')).not.toBe(
      firstCertificate
    )

    const adopted = await runEphemeralVmRecipeAdopt({
      recipe,
      repoPath: process.cwd(),
      context: started.context,
      recipeResult: started.result,
      env
    })
    expect(adopted.ok).toBe(true)
    expect(JSON.parse(readFileSync(allocationPath, 'utf8')).state).toBe('published')

    const suspended = await runEphemeralVmRecipeSuspend({
      recipe,
      repoPath: process.cwd(),
      context: started.context,
      recipeResult: started.result,
      env
    })
    expect(suspended.ok).toBe(true)

    const resumed = await runEphemeralVmRecipeResume({
      recipe,
      repoPath: process.cwd(),
      context: started.context,
      recipeResult: started.result,
      env
    })
    expect(resumed.ok).toBe(true)
    if (!resumed.ok || resumed.skipped) {
      throw new Error('Tenki resume failed')
    }
    expect(getProvisionedRootResumeIntegrityError(started.result, resumed.result)).toBeNull()
    const resumedConnection = getEphemeralVmRecipeResultConnection(resumed.result)
    expect(resumedConnection.type).toBe('ssh')
    if (resumedConnection.type !== 'ssh') {
      throw new Error('Expected SSH connection')
    }
    expect(readFileSync(resumedConnection.target.certificateFile!, 'utf8')).not.toBe(
      firstCertificate
    )

    const destroyed = await runEphemeralVmRecipeCleanup({
      recipe,
      repoPath: process.cwd(),
      context: started.context,
      recipeResult: resumed.result,
      env
    })
    expect(destroyed.ok).toBe(true)
    expect(JSON.parse(readFileSync(fixture.providerStatePath, 'utf8')).status).toBe('TERMINATED')
  })
})

async function withEnvironment<T>(
  values: Record<string, string>,
  run: () => Promise<T>
): Promise<T> {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  Object.assign(process.env, values)
  try {
    return await run()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

function createFakeTenkiFixture(): {
  dir: string
  tenkiPath: string
  sessionRoot: string
  providerStatePath: string
} {
  const dir = mkdtempSync(path.join(tmpdir(), 'orca-tenki-contract-'))
  tempDirs.push(dir)
  const providerStatePath = path.join(dir, 'provider-state.json')
  const sessionRoot = path.join(dir, 'sessions')
  const tenkiPath = path.join(dir, 'tenki')
  writeFileSync(providerStatePath, JSON.stringify({ status: 'NEW', certificate: 0 }))
  writeFileSync(
    tenkiPath,
    `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const statePath = process.env.TENKI_FAKE_STATE
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
const args = process.argv.slice(2)
const action = args[1]
const save = () => fs.writeFileSync(statePath, JSON.stringify(state))
if (action === 'create') { state.status = 'RUNNING'; save(); console.log(JSON.stringify({id:'${SESSION_ID}',status:state.status})) }
else if (action === 'get') console.log(JSON.stringify({id:'${SESSION_ID}',status:state.status}))
else if (action === 'exec') {
  const command = args.at(-1)
  console.log(JSON.stringify({exit_code:0,stdout:command.includes('printf')?'/home/tenki':'',stderr:''}))
}
else if (action === 'ssh-command') {
  state.certificate += 1; save()
  const cert = path.join(path.dirname(statePath), 'source-cert-' + state.certificate + '.pub')
  const identity = path.join(path.dirname(statePath), 'identity')
  fs.writeFileSync(cert, 'certificate-' + state.certificate)
  fs.writeFileSync(identity, 'identity')
  console.log(JSON.stringify({user:'tenki',port:2222,identity_file:identity,certificate_file:cert}))
}
else if (action === 'pause') { state.status = 'PAUSED'; save(); console.log(JSON.stringify(state)) }
else if (action === 'resume') { state.status = 'RUNNING'; save(); console.log(JSON.stringify(state)) }
else if (action === 'terminate') { state.status = 'TERMINATED'; save(); console.log(JSON.stringify(state)) }
else { console.error('unexpected action ' + action); process.exit(1) }
`
  )
  chmodSync(tenkiPath, 0o755)
  const sshPath = path.join(dir, 'ssh')
  writeFileSync(sshPath, '#!/usr/bin/env node\nprocess.exit(0)\n')
  chmodSync(sshPath, 0o755)
  return { dir, tenkiPath, sessionRoot, providerStatePath }
}
