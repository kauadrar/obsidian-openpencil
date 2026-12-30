import test from 'node:test'
import assert from 'node:assert/strict'
import { TransactionManager } from '../src/mcp/transaction.ts'

test('TransactionManager begins, records steps, and commits cleanly', () => {
  let now = 1000
  const mgr = new TransactionManager({
    now: () => now,
    isoNow: () => '2026-12-30T12:00:00.000Z',
    makeId: () => 'tx-1',
  })
  const started = mgr.begin('a.fig', '  Batch icons  ', 'page-1')
  assert.deepEqual(started, {
    transaction_id: 'tx-1',
    name: 'Batch icons',
    started_at: '2026-12-30T12:00:00.000Z',
  })
  assert.equal(mgr.hasActiveTransaction('a.fig'), true)
  assert.equal(mgr.hasActiveTransaction('b.fig'), false)

  now = 2000
  mgr.recordStep('tx-1')
  now = 3000
  mgr.recordStep('tx-1')
  mgr.recordStep('tx-1')

  const committed = mgr.commit('tx-1')
  assert.deepEqual(committed, {
    committed: true,
    transaction_id: 'tx-1',
    steps: 3,
    documentPath: 'a.fig',
  })
  assert.equal(mgr.hasActiveTransaction('a.fig'), false)
  assert.throws(() => mgr.commit('tx-1'), /TRANSACTION_NOT_FOUND/)
})

test('TransactionManager refuses second active transaction on same document', () => {
  let seq = 0
  const mgr = new TransactionManager({ makeId: () => `tx-${++seq}` })
  mgr.begin('a.fig', 'First')
  assert.throws(() => mgr.begin('a.fig', 'Second'), /TRANSACTION_ACTIVE.*tx-1/)
  // Another document can still have its own transaction concurrently.
  const other = mgr.begin('b.fig', 'Other')
  assert.equal(other.transaction_id, 'tx-2')
})

test('TransactionManager validates transaction name length', () => {
  const mgr = new TransactionManager()
  assert.throws(() => mgr.begin('a.fig', '   '), /INVALID_ARGUMENT/)
  assert.throws(() => mgr.begin('a.fig', 'x'.repeat(61)), /INVALID_ARGUMENT/)
})

test('TransactionManager rolls back and frees the document', () => {
  const mgr = new TransactionManager({ makeId: () => 'tx-rb' })
  mgr.begin('a.fig', 'Try')
  mgr.recordStep('tx-rb')
  mgr.recordStep('tx-rb')
  const rolled = mgr.rollback('tx-rb')
  assert.deepEqual(rolled, {
    rolled_back: true,
    transaction_id: 'tx-rb',
    steps: 2,
    documentPath: 'a.fig',
  })
  assert.equal(mgr.hasActiveTransaction('a.fig'), false)
})

test('TransactionManager peekActive keeps transaction held if save throws SAVE_FAILED during commit', async () => {
  const mgr = new TransactionManager({ makeId: () => 'tx-save' })
  mgr.begin('a.fig', 'Save guarded')
  mgr.recordStep('tx-save')

  let held = true
  let failSave = true
  const commitWithSave = async (txId) => {
    const active = mgr.peekActive(txId)
    assert.equal(active.documentPath, 'a.fig')
    if (failSave) throw new Error('SAVE_FAILED: disk full')
    const committed = mgr.commit(txId)
    held = false
    return committed
  }

  await assert.rejects(commitWithSave('tx-save'), /SAVE_FAILED/)
  assert.equal(mgr.hasActiveTransaction('a.fig'), true, 'transaction stays active on SAVE_FAILED')
  assert.equal(held, true, 'autosave stays held on SAVE_FAILED')

  failSave = false
  const committed = await commitWithSave('tx-save')
  assert.equal(committed.committed, true)
  assert.equal(mgr.hasActiveTransaction('a.fig'), false)
  assert.equal(held, false)
})

test('TransactionManager auto-expires idle transactions after 120s and fires callback', () => {
  let now = 0
  const expired = []
  const mgr = new TransactionManager({
    idleTimeoutMs: 120_000,
    now: () => now,
    makeId: () => 'tx-exp',
    onAutoExpire: (rec) => expired.push(rec),
  })
  mgr.begin('a.fig', 'Slow')
  now = 100_000
  mgr.recordStep('tx-exp') // refreshes idle timer
  now = 210_000 // only 110s idle -> still active
  assert.equal(mgr.hasActiveTransaction('a.fig'), true)
  assert.equal(expired.length, 0)

  now = 220_001 // 120.001s idle -> expired
  assert.throws(() => mgr.commit('tx-exp'), /TRANSACTION_EXPIRED/)
  assert.equal(expired.length, 1)
  assert.equal(expired[0].steps, 1)
  assert.equal(mgr.hasActiveTransaction('a.fig'), false)
})
