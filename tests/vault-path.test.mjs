// toVaultPath: the SDK sends absolute document paths; Obsidian's vault API takes vault-relative ones (spec 36, QA on d16d426).
import test from 'node:test'
import assert from 'node:assert/strict'
import { toVaultPath } from '../src/mcp/vault-path.ts'

const base = '/Users/me/test_vault'

test('an absolute path inside the vault becomes vault-relative', () => {
  assert.equal(toVaultPath(base, '/Users/me/test_vault/Design/a.fig'), 'Design/a.fig')
})

test('a relative path passes through unchanged', () => {
  assert.equal(toVaultPath(base, 'Design/a.fig'), 'Design/a.fig')
  assert.equal(toVaultPath(base, 'qa-36-test.fig'), 'qa-36-test.fig')
})

test('a path that only shares the base as a prefix is not stripped', () => {
  assert.equal(toVaultPath(base, '/Users/me/test_vault2/a.fig'), '/Users/me/test_vault2/a.fig')
})

test('a trailing slash on the base and Windows separators are handled', () => {
  assert.equal(toVaultPath('C:\\Vault\\', 'C:\\Vault\\Design\\a.pen'), 'Design/a.pen')
})

test('an empty base leaves paths unchanged', () => {
  assert.equal(toVaultPath('', '/abs/a.fig'), '/abs/a.fig')
})
