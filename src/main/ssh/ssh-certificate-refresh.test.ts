import { describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../shared/ssh-types'
import { ensureFreshSshCertificate } from './ssh-certificate-refresh'

function target(): SshTarget {
  return {
    id: 'tenki-target',
    label: 'Tenki',
    host: 'tenki-session',
    port: 22,
    username: 'tenki',
    certificateFile: '/certs/tenki.pub',
    certificateRefreshCommand: 'refresh-certificate'
  }
}

describe('ensureFreshSshCertificate', () => {
  it('skips a recently refreshed certificate', async () => {
    const runCommand = vi.fn(async () => undefined)

    await ensureFreshSshCertificate(target(), {
      now: 1_000_000,
      readModifiedAt: async () => 900_000,
      runCommand
    })

    expect(runCommand).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')('does not surface refresh command stderr', async () => {
    const secret = 'TENKI_API_KEY=secret-token'
    const command = [
      shellQuote(process.execPath),
      '-e',
      shellQuote(`process.stderr.write(${JSON.stringify(secret)}); process.exit(1)`)
    ].join(' ')
    const refresh = ensureFreshSshCertificate(
      { ...target(), certificateRefreshCommand: command },
      {
        now: 300_000,
        readModifiedAt: vi.fn(async () => 0)
      }
    )

    await expect(refresh).rejects.toThrow('Could not refresh')
    await refresh.catch((refreshError) => expect(String(refreshError)).not.toContain(secret))
  })

  it('refreshes an old certificate before use', async () => {
    const runCommand = vi.fn(async () => undefined)
    const readModifiedAt = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1_000_000)

    await ensureFreshSshCertificate(target(), { now: 1_000_000, readModifiedAt, runCommand })

    expect(runCommand).toHaveBeenCalledWith('refresh-certificate', undefined)
  })

  it('coalesces concurrent refreshes for one credential', async () => {
    let finish!: () => void
    const runCommand = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    const readModifiedAt = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1)
    const options = { now: 1_000_000, readModifiedAt, runCommand }

    const first = ensureFreshSshCertificate(target(), options)
    const second = ensureFreshSshCertificate(target(), options)
    await vi.waitFor(() => expect(runCommand).toHaveBeenCalledOnce())
    finish()
    readModifiedAt.mockResolvedValue(1_000_000)

    await Promise.all([first, second])
    expect(runCommand).toHaveBeenCalledOnce()
  })
})

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}
