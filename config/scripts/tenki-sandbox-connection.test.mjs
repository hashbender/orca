import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildRecipeResult, refreshCertificate } from './tenki-sandbox-connection.mjs'

const SESSION_ID = '018f62b8-4bcc-7c87-a877-32d9bd9ab92a'
const temporaryPaths = []

afterEach(async () => {
  await Promise.all(
    temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  )
})

describe('Tenki sandbox SSH connection', () => {
  it('persists a stable certificate and preflights the provider port', async () => {
    const root = await temporaryDirectory()
    const sourceCertificate = join(root, 'source-cert.pub')
    await writeFile(sourceCertificate, 'first certificate')
    const runSsh = vi.fn(async () => ({ stdout: '', stderr: '' }))
    const options = {
      stateRoot: join(root, 'state'),
      runJson: vi.fn(async () => ({
        user: 'tenki',
        port: 2222,
        identity_file: join(root, 'identity'),
        certificate_file: sourceCertificate
      })),
      runSsh
    }

    const result = await buildRecipeResult(SESSION_ID, '/home/tenki/workspaces/orca', options)

    expect(result.connection.target).toMatchObject({
      port: 2222,
      certificateRefreshCommand: expect.stringContaining(`refresh`),
      proxyCommand: expect.stringContaining(`proxy`)
    })
    expect(await readFile(result.connection.target.certificateFile, 'utf8')).toBe(
      'first certificate'
    )
    expect(runSsh.mock.calls[0][1]).toEqual(expect.arrayContaining(['-p', '2222']))
  })

  it('atomically replaces the stable certificate during refresh', async () => {
    const root = await temporaryDirectory()
    const sourceCertificate = join(root, 'source-cert.pub')
    await writeFile(sourceCertificate, 'first certificate')
    const options = {
      stateRoot: join(root, 'state'),
      preflight: false,
      runJson: vi.fn(async () => ({
        user: 'tenki',
        port: 22,
        identity_file: join(root, 'identity'),
        certificate_file: sourceCertificate
      }))
    }
    const result = await buildRecipeResult(SESSION_ID, '/workspace/orca', options)
    await writeFile(sourceCertificate, 'second certificate')

    await refreshCertificate(SESSION_ID, options)

    expect(await readFile(result.connection.target.certificateFile, 'utf8')).toBe(
      'second certificate'
    )
  })
})

async function temporaryDirectory() {
  const path = await mkdtemp(join(tmpdir(), 'orca-tenki-connection-'))
  temporaryPaths.push(path)
  return path
}
