import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, normalizeHexColor, sanitizeSettings } from '../src/settings.ts'
import {
  AGENT_EDIT_CSS_VARS,
  buildAgentEditColorVars,
  clearDocumentAgentEdits,
  getDocumentAgentEdits,
  isAgentEditAnimationEnabled,
  notifyAgentEdit,
  setAgentEditAnimationEnabled,
} from '../src/editor/agent-edit/store.ts'

test('agent edit settings default to enabled with theme-default color', () => {
  assert.equal(DEFAULT_SETTINGS.agentEditAnimationEnabled, true)
  assert.equal(DEFAULT_SETTINGS.agentEditHighlightColor, '')
  const sanitized = sanitizeSettings({})
  assert.equal(sanitized.agentEditAnimationEnabled, true)
  assert.equal(sanitized.agentEditHighlightColor, '')
})

test('agent edit highlight color sanitizes valid #rrggbb and rejects invalid strings', () => {
  assert.equal(normalizeHexColor('#0EA5E9'), '#0ea5e9')
  assert.equal(normalizeHexColor('  #Ff5500  '), '#ff5500')
  assert.equal(normalizeHexColor(''), '')
  assert.equal(normalizeHexColor('#fff'), '')
  assert.equal(normalizeHexColor('magenta'), '')
  assert.equal(normalizeHexColor(42), '')
  assert.equal(sanitizeSettings({ agentEditHighlightColor: '#12AB34' }).agentEditHighlightColor, '#12ab34')
  assert.equal(sanitizeSettings({ agentEditHighlightColor: 'not-a-color' }).agentEditHighlightColor, '')
  assert.equal(sanitizeSettings({ agentEditAnimationEnabled: false }).agentEditAnimationEnabled, false)
  assert.equal(sanitizeSettings({ agentEditAnimationEnabled: 'no' }).agentEditAnimationEnabled, true)
})

test('buildAgentEditColorVars derives all CSS vars for custom hex and returns empty for default', () => {
  assert.deepEqual(buildAgentEditColorVars(''), {})
  assert.deepEqual(buildAgentEditColorVars('invalid'), {})
  const vars = buildAgentEditColorVars('#0ea5e9')
  for (const key of AGENT_EDIT_CSS_VARS) {
    assert.equal(typeof vars[key], 'string', key)
    assert.ok(vars[key].length > 0, key)
  }
  assert.equal(vars['--op-agent-accent'], '#0ea5e9')
  assert.match(vars['--op-agent-accent-light'], /^rgba\(14, 165, 233,/)
  assert.match(vars['--op-agent-halo'], /^rgba\(14, 165, 233,/)
})

test('disabling agent edit animation clears active markers and blocks new pulses', () => {
  const doc = { id: 'settings-test-doc' }
  try {
    setAgentEditAnimationEnabled(true)
    assert.equal(isAgentEditAnimationEnabled(), true)

    notifyAgentEdit({ documentId: doc, pageId: 'p1', nodeIds: ['n1', 'n2'], now: 1000 })
    assert.equal(getDocumentAgentEdits(doc).length, 2)

    setAgentEditAnimationEnabled(false)
    assert.equal(isAgentEditAnimationEnabled(), false)
    assert.equal(getDocumentAgentEdits(doc).length, 0)

    notifyAgentEdit({ documentId: doc, pageId: 'p1', nodeIds: ['n3'], now: 2000 })
    assert.equal(getDocumentAgentEdits(doc).length, 0)

    setAgentEditAnimationEnabled(true)
    notifyAgentEdit({ documentId: doc, pageId: 'p1', nodeIds: ['n4'], now: 3000 })
    assert.equal(getDocumentAgentEdits(doc).length, 1)
  } finally {
    clearDocumentAgentEdits(doc)
    setAgentEditAnimationEnabled(true)
  }
})
