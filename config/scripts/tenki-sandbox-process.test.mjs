import { describe, expect, it } from 'vitest'
import {
  assertSessionId,
  quoteCommandToken,
  sanitizeTenkiEnvironment,
  sessionIdFromJson
} from './tenki-sandbox-process.mjs'

const SESSION_ID = '018f62b8-4bcc-7c87-a877-32d9bd9ab92a'

describe('Tenki sandbox process boundary', () => {
  it('passes provider configuration without ambient repository credentials', () => {
    const result = sanitizeTenkiEnvironment({
      PATH: '/bin',
      HOME: '/home/user',
      TENKI_API_TOKEN: 'tenki-token',
      TENKI_ORCA_CPU: '4',
      GH_TOKEN: 'github-token',
      GITLAB_TOKEN: 'gitlab-token',
      OTHER_API_KEY: 'other-secret'
    })

    expect(result).toEqual({
      PATH: '/bin',
      HOME: '/home/user',
      TENKI_API_TOKEN: 'tenki-token',
      TENKI_ORCA_CPU: '4'
    })
  })

  it('accepts only exact Tenki session UUIDs', () => {
    expect(assertSessionId(SESSION_ID)).toBe(SESSION_ID)
    expect(() => assertSessionId(`${SESSION_ID} --paused`)).toThrow('invalid sandbox session ID')
  })

  it('reads session IDs from supported Tenki JSON shapes', () => {
    expect(sessionIdFromJson({ id: SESSION_ID })).toBe(SESSION_ID)
    expect(sessionIdFromJson({ session: { id: SESSION_ID } })).toBe(SESSION_ID)
  })

  it('quotes proxy command tokens for POSIX and Windows shells', () => {
    expect(quoteCommandToken("a'b", 'darwin')).toBe("'a'\\''b'")
    expect(quoteCommandToken('C:\\Program Files\\Tenki\\tenki.exe', 'win32')).toBe(
      '"C:\\Program Files\\Tenki\\tenki.exe"'
    )
  })
})
