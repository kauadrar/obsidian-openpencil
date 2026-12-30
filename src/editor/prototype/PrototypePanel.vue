<script setup lang="ts">
// Right-panel Prototype tab: interaction editor, flows, and presentation settings (spec 54).
import { computed } from 'vue'
import { useEditor } from '@open-pencil/vue'
import {
  ACTION_OPTIONS,
  ANIMATION_OPTIONS,
  clampDuration,
  createDefaultInteraction,
  DEFAULT_OVERLAY_OPTIONS,
  DEVICE_PRESETS,
  DIRECTION_OPTIONS,
  EASING_OPTIONS,
  FRAME_DEST_TYPES,
  makeId,
  nextFlowName,
  requiresDestination,
  TRIGGER_OPTIONS,
  usesDirection,
  type PrototypeInteraction,
} from './interactions'
import {
  readNodeInteractions,
  readPagePrototypeData,
  writeNodeInteractions,
  writePagePrototypeData,
} from './persist'

const editor = useEditor()

const selectedNode = computed(() => {
  editor.state.sceneVersion
  return editor.state.selectedIds.size === 1 ? editor.getSelectedNode() : null
})

const pageId = computed(() => editor.state.currentPageId)

const pageData = computed(() => {
  editor.state.sceneVersion
  return readPagePrototypeData(editor.graph, pageId.value)
})

const frames = computed(() => {
  editor.state.sceneVersion
  return editor.graph
    .getChildren(pageId.value)
    .filter((n) => FRAME_DEST_TYPES.has(n.type))
    .map((n) => ({ id: n.id, name: n.name }))
})

const interactions = computed<PrototypeInteraction[]>(() => {
  editor.state.sceneVersion
  return selectedNode.value ? readNodeInteractions(editor.graph, selectedNode.value.id) : []
})

function saveInteractions(next: PrototypeInteraction[], label: string) {
  const node = selectedNode.value
  if (!node) return
  editor.recordEdit({ label, selection: 'keep' }, () => {
    writeNodeInteractions(editor.graph, node.id, next)
  })
  editor.requestRender()
}

function addInteraction() {
  const firstDest = frames.value.find((f) => f.id !== selectedNode.value?.id)?.id ?? null
  saveInteractions([...interactions.value, createDefaultInteraction(firstDest)], 'Add interaction')
}

function removeInteraction(id: string) {
  saveInteractions(interactions.value.filter((ix) => ix.id !== id), 'Remove interaction')
}

function patchInteraction(id: string, fn: (ix: PrototypeInteraction) => PrototypeInteraction, label: string) {
  saveInteractions(interactions.value.map((ix) => (ix.id === id ? fn(structuredClone(ix)) : ix)), label)
}

function isMissingDestination(destId: string | null | undefined): boolean {
  if (!destId) return false
  return !editor.graph.getNode(destId)
}

function savePageData(next: typeof pageData.value, label: string) {
  editor.recordEdit({ label, selection: 'keep' }, () => {
    writePagePrototypeData(editor.graph, pageId.value, next)
  })
  editor.requestRender()
}

function addFlow() {
  const startId = selectedNode.value && FRAME_DEST_TYPES.has(selectedNode.value.type)
    ? selectedNode.value.id
    : frames.value[0]?.id
  if (!startId) return
  if (pageData.value.flows.some((f) => f.startNodeId === startId)) return
  savePageData({
    ...pageData.value,
    flows: [...pageData.value.flows, { id: makeId('flow'), name: nextFlowName(pageData.value.flows), startNodeId: startId }],
  }, 'Add flow')
}

function renameFlow(id: string, name: string) {
  savePageData({
    ...pageData.value,
    flows: pageData.value.flows.map((f) => (f.id === id ? { ...f, name: name.trim() || f.name } : f)),
  }, 'Rename flow')
}

function removeFlow(id: string) {
  savePageData({
    ...pageData.value,
    flows: pageData.value.flows.filter((f) => f.id !== id),
  }, 'Remove flow')
}

const customDeviceLabel = computed(() => {
  const { width, height } = pageData.value.settings
  return typeof width === 'number' && typeof height === 'number'
    ? `Custom (${width}×${height})`
    : 'Custom'
})

function setDevicePreset(value: string) {
  if (value === 'Custom') return
  savePageData({
    ...pageData.value,
    settings: {
      devicePreset: value,
      backgroundColor: pageData.value.settings.backgroundColor,
    },
  }, 'Change device preset')
}
</script>

<template>
  <div class="op-proto-panel">
    <template v-if="selectedNode">
      <section class="op-prop">
        <div class="op-prop-head op-proto-head">
          <span>Interactions</span>
          <button type="button" class="op-icon-btn" title="Add interaction" @click="addInteraction">+</button>
        </div>
        <div v-if="interactions.length === 0" class="op-prop-note">No interactions yet.</div>
        <div v-for="ix in interactions" :key="ix.id" class="op-proto-card">
          <div class="op-proto-card-row">
            <label class="op-proto-field">
              <span>Trigger</span>
              <select
                :value="ix.trigger.type"
                @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, trigger: { ...c.trigger, type: (e.target as HTMLSelectElement).value as any } }), 'Change trigger')"
              >
                <option v-for="o in TRIGGER_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </label>
            <button type="button" class="op-icon-btn" title="Remove interaction" @click="removeInteraction(ix.id)">×</button>
          </div>

          <label v-if="ix.trigger.type === 'AFTER_DELAY'" class="op-proto-field">
            <span>Delay (ms)</span>
            <input
              type="number"
              min="0"
              max="60000"
              :value="ix.trigger.delayMs ?? 1000"
              @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, trigger: { ...c.trigger, delayMs: Math.max(0, Number((e.target as HTMLInputElement).value) || 0) } }), 'Change delay')"
            />
          </label>

          <label v-if="ix.trigger.type === 'KEY'" class="op-proto-field">
            <span>Key</span>
            <input
              type="text"
              maxlength="12"
              placeholder="e.g. Enter, Space, a"
              :value="ix.trigger.key ?? ''"
              @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, trigger: { ...c.trigger, key: (e.target as HTMLInputElement).value } }), 'Change trigger key')"
            />
          </label>

          <label class="op-proto-field">
            <span>Action</span>
            <select
              :value="ix.action.type"
              @change="(e) => {
                const nextType = (e.target as HTMLSelectElement).value as any
                patchInteraction(ix.id, (c) => ({
                  ...c,
                  action: {
                    ...c.action,
                    type: nextType,
                    overlay: nextType === 'OPEN_OVERLAY' || nextType === 'SWAP_OVERLAY'
                      ? (c.action.overlay ?? { ...DEFAULT_OVERLAY_OPTIONS })
                      : c.action.overlay,
                  },
                }), 'Change action')
              }"
            >
              <option v-for="o in ACTION_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
          </label>

          <label v-if="requiresDestination(ix.action.type)" class="op-proto-field">
            <span>Destination</span>
            <select
              :value="ix.action.destinationId ?? ''"
              @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, action: { ...c.action, destinationId: (e.target as HTMLSelectElement).value || null } }), 'Change destination')"
            >
              <option value="">None</option>
              <option v-for="f in frames" :key="f.id" :value="f.id">{{ f.name }}</option>
            </select>
            <span v-if="isMissingDestination(ix.action.destinationId)" class="op-proto-missing">Missing destination</span>
          </label>

          <label v-if="ix.action.type === 'OPEN_LINK'" class="op-proto-field">
            <span>URL (https:// or http://)</span>
            <input
              type="text"
              placeholder="https://example.com"
              :value="ix.action.url ?? ''"
              @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, action: { ...c.action, url: (e.target as HTMLInputElement).value } }), 'Change link URL')"
            />
          </label>

          <template v-if="ix.action.type === 'OPEN_OVERLAY' || ix.action.type === 'SWAP_OVERLAY'">
            <label class="op-proto-check">
              <input
                type="checkbox"
                :checked="ix.action.overlay?.closeOnOutside ?? true"
                @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, action: { ...c.action, overlay: { ...(c.action.overlay ?? DEFAULT_OVERLAY_OPTIONS), closeOnOutside: (e.target as HTMLInputElement).checked } } }), 'Toggle close on outside')"
              />
              <span>Close on click outside</span>
            </label>
          </template>

          <label class="op-proto-field">
            <span>Animation</span>
            <select
              :value="ix.animation.type"
              @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, animation: { ...c.animation, type: (e.target as HTMLSelectElement).value as any } }), 'Change animation')"
            >
              <option v-for="o in ANIMATION_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
          </label>

          <label v-if="usesDirection(ix.animation.type)" class="op-proto-field">
            <span>Direction</span>
            <select
              :value="ix.animation.direction ?? 'LEFT'"
              @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, animation: { ...c.animation, direction: (e.target as HTMLSelectElement).value as any } }), 'Change direction')"
            >
              <option v-for="o in DIRECTION_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
          </label>

          <div v-if="ix.animation.type !== 'INSTANT'" class="op-grid2">
            <label class="op-proto-field">
              <span>Duration</span>
              <input
                type="number"
                min="0"
                max="3000"
                :value="ix.animation.durationMs"
                @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, animation: { ...c.animation, durationMs: clampDuration(Number((e.target as HTMLInputElement).value)) } }), 'Change duration')"
              />
            </label>
            <label class="op-proto-field">
              <span>Easing</span>
              <select
                :value="ix.animation.easing"
                @change="(e) => patchInteraction(ix.id, (c) => ({ ...c, animation: { ...c.animation, easing: (e.target as HTMLSelectElement).value as any } }), 'Change easing')"
              >
                <option v-for="o in EASING_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </label>
          </div>
        </div>
      </section>
    </template>

    <template v-else>
      <section class="op-prop">
        <div class="op-prop-head op-proto-head">
          <span>Flows</span>
          <button type="button" class="op-icon-btn" title="Add flow" @click="addFlow">+</button>
        </div>
        <div v-if="pageData.flows.length === 0" class="op-prop-note">No flows on this page.</div>
        <div v-for="flow in pageData.flows" :key="flow.id" class="op-proto-flow-row">
          <input
            type="text"
            class="op-proto-flow-name"
            :value="flow.name"
            @change="(e) => renameFlow(flow.id, (e.target as HTMLInputElement).value)"
          />
          <button type="button" class="op-icon-btn" title="Remove flow" @click="removeFlow(flow.id)">×</button>
        </div>
      </section>

      <section class="op-prop">
        <div class="op-prop-head">Presentation</div>
        <label class="op-proto-field">
          <span>Device</span>
          <select
            :value="pageData.settings.devicePreset"
            @change="(e) => setDevicePreset((e.target as HTMLSelectElement).value)"
          >
            <option v-for="d in DEVICE_PRESETS" :key="d.name" :value="d.name">{{ d.name }}</option>
            <option v-if="pageData.settings.devicePreset === 'Custom'" value="Custom">{{ customDeviceLabel }}</option>
          </select>
        </label>
        <label class="op-proto-field">
          <span>Background</span>
          <input
            type="text"
            :value="pageData.settings.backgroundColor"
            @change="(e) => savePageData({ ...pageData, settings: { ...pageData.settings, backgroundColor: (e.target as HTMLInputElement).value || '#FFFFFF' } }, 'Change presentation background')"
          />
        </label>
      </section>
    </template>
  </div>
</template>
