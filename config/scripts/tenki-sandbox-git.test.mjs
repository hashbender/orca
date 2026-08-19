import { describe, expect, it } from 'vitest'
import { normalizePublicRepoUrl, resolveProvisionSource } from './tenki-sandbox-git.mjs'

const HEAD = 'a'.repeat(40)

describe('Tenki provisioned Git source', () => {
  it.each([
    ['git@github.com:hashbender/orca.git', 'https://github.com/hashbender/orca.git'],
    ['ssh://git@gitlab.com/group/orca.git', 'https://gitlab.com/group/orca.git'],
    ['https://codeberg.org/team/orca.git', 'https://codeberg.org/team/orca.git']
  ])('normalizes public remote %s', (source, expected) => {
    expect(normalizePublicRepoUrl(source)).toBe(expected)
  })

  it('rejects embedded credentials and local paths', () => {
    expect(() => normalizePublicRepoUrl('https://token@example.com/repo.git')).toThrow(
      'public HTTPS Git remote'
    )
    expect(() => normalizePublicRepoUrl('../repo')).toThrow('public HTTPS Git remote')
    expect(() => normalizePublicRepoUrl('ssh://git@gitlab.example:2222/group/repo.git')).toThrow(
      'explicit ports'
    )
  })

  it.each([
    'https://example.com/repo.git?access_token=secret',
    'https://example.com/repo.git#access_token=secret',
    'ssh://git:secret@example.com/repo.git',
    'ssh://git@example.com/repo.git?access_token=secret',
    'ssh://git@example.com/repo.git#access_token=secret'
  ])('rejects credential-bearing URL components in %s', (source) => {
    expect(() => normalizePublicRepoUrl(source)).toThrow('public HTTPS Git remote')
  })

  it('preserves Orca pinned source metadata', async () => {
    await expect(
      resolveProvisionSource({
        ORCA_REPO_URL: 'git@github.com:hashbender/orca.git',
        ORCA_REPO_REF: 'refs/heads/main',
        ORCA_REPO_REF_HEAD: HEAD,
        ORCA_REPO_BRANCH: 'feature/tenki'
      })
    ).resolves.toEqual({
      repoUrl: 'https://github.com/hashbender/orca.git',
      ref: 'refs/heads/main',
      head: HEAD,
      branch: 'feature/tenki'
    })
  })

  it('requires complete pinned source metadata', async () => {
    await expect(
      resolveProvisionSource({ ORCA_REPO_URL: 'https://example.com/repo.git' })
    ).rejects.toThrow('URL, ref, head, and branch')
  })
})
