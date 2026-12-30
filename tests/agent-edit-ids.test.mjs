import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_IDS_PER_EVENT, collectMcpNodeIds } from '../src/editor/agent-edit/timing.ts'

test('collects unique IDs from args and result fields', () => {
  const ids = collectMcpNodeIds(
    {
      node_id: '1:1',
      nodeId: '1:1',
      ids: ['1:2', '1:3', '1:2'],
      parent_id: '1:0',
      sourceNodeId: '2:1',
      destinationId: '2:2',
    },
    {
      id: '3:1',
      createdIds: ['3:2', '1:2'],
      nodes: [{ id: '3:3' }, { nodeId: '3:4' }],
    },
  )

  assert.deepEqual(ids, ['1:1', '1:2', '1:3', '1:0', '2:1', '2:2', '3:1', '3:2', '3:3', '3:4'])
})

test('ignores empty/non-string values and safely handles missing args/result', () => {
  assert.deepEqual(collectMcpNodeIds(undefined, undefined), [])
  assert.deepEqual(
    collectMcpNodeIds({ node_id: '  ', ids: ['', null, 42, 'a:1'] }, { id: 123 }),
    ['a:1'],
  )
})

test('caps collected IDs at 200 without throwing', () => {
  const many = Array.from({ length: 260 }, (_, i) => `n:${i}`)
  const ids = collectMcpNodeIds({ ids: many }, null)
  assert.equal(ids.length, MAX_IDS_PER_EVENT)
  assert.equal(ids[0], 'n:0')
  assert.equal(ids[199], 'n:199')
})
