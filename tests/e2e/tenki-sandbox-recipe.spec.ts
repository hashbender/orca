import { expect, test } from './helpers/orca-app'
import { waitForSessionReady } from './helpers/store'

test.use({ seedTestRepo: false })

test('lists the Tenki sandbox recipe in the workspace picker', async ({ orcaPage }) => {
  await waitForSessionReady(orcaPage)
  await orcaPage.evaluate(async (repoPath) => {
    const result = await window.api.repos.add({ path: repoPath })
    if ('error' in result) {
      throw new Error(result.error)
    }
    const store = window.__store!
    await store.getState().fetchRepos()
    await store.getState().updateSettings({ experimentalEphemeralVms: true })
    store.getState().setActiveRepo(result.repo.id)
  }, process.cwd())

  await orcaPage.getByRole('button', { name: 'New workspace', exact: true }).click()
  const dialog = orcaPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
  await dialog.getByRole('combobox', { name: 'Run on' }).click()
  await orcaPage.getByRole('option', { name: /Per-Workspace Environment/ }).click()

  await expect(
    orcaPage
      .getByRole('listbox', { name: 'Per-Workspace Environment' })
      .getByText('Tenki Sandbox', { exact: true })
  ).toBeVisible()
})
