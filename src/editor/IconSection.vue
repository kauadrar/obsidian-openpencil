<script setup lang="ts">
// The Design panel's Icon section (spec 44): for a selected icon, its preview and name, a swap search,
// its tint colour, its set options, Reset when its paths were edited, and Detach. Shown only for an icon.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { Color } from '@open-pencil/scene-graph/primitives'
import { iconOptionApplies } from '@open-pencil/core/icons'
import { useIcon, useIconSearch } from '@open-pencil/vue/controls/icon'
import { useNodeProps } from '@open-pencil/vue/controls/node-props'
import { ColorField, NumField } from './fields'
import { decideSwap, iconControlsDisabled, iconPreviewUrl, iconSearchStatus, iconUnavailableNote } from './icon-section'
import { placePopover, type PopoverPlacement } from './popover-placement'

// Top-level refs are unwrapped in the template; nested ones are not, so the composables are destructured.
const { frameId, name, color, preview, options, controls, unavailable, modified, swap, reset, detach, setColor, setOption } =
  useIcon()
const { query, visible, loading, failed, found, previews, hasMore, loadMore, want, loadSets } = useIconSearch()
const { node } = useNodeProps()

const locked = computed(() => !!node.value?.locked)
const disabled = computed(() => iconControlsDisabled(unavailable.value, locked.value))
const note = computed(() => iconUnavailableNote(unavailable.value))
/** The panel's own text colour, so previews follow the theme instead of drawing black. */
function panelTextColor(): string {
  const el = swapWrap.value ?? document.querySelector('.op-shell')
  if (!el) return 'currentColor'
  const color = getComputedStyle(el).color
  return color || 'currentColor'
}

const previewSrc = computed(() => iconPreviewUrl(preview.value, panelTextColor()))
const shownOptions = computed(() => controls.value.filter((o) => iconOptionApplies(o, options.value)))
/** What the search shows under its field: a prompt while empty, else its results or its no-hit message. */
const searchState = computed(() =>
  iconSearchStatus({
    failed: failed.value,
    loading: loading.value,
    query: query.value,
    found: found.value,
  }),
)

const swapResults = computed(() => {
  const color = panelTextColor()
  return visible.value.map((n) => ({ name: n, src: iconPreviewUrl(previews.value.get(n) ?? null, color) }))
})

const swapOpen = ref(false)
const error = ref<string | null>(null)
const swapWrap = ref<HTMLElement | null>(null)
const swapPanel = ref<HTMLElement | null>(null)
const searchField = ref<HTMLInputElement | null>(null)
/** Where the panel sits inside the Design panel: flipped above, shifted off the panel's edge, and capped in height. */
const swapPlacement = ref<PopoverPlacement>({ above: false, offsetX: 0, offsetY: 0, maxHeight: 220 })
const swapStyle = computed(() => ({
  '--op-popover-shift': `${swapPlacement.value.offsetX}px`,
  '--op-popover-shift-y': `${swapPlacement.value.offsetY}px`,
  '--op-popover-max': `${swapPlacement.value.maxHeight}px`,
}))

// Previews for the swap results are drawn as they come into view.
watch(visible, (names) => want(names))

function toggleSwap() {
  swapOpen.value = !swapOpen.value
  if (swapOpen.value) void loadSets()
}

/**
 * Measures where the panel may sit, then focuses the search. A 230px panel right-aligned to its button crossed the
 * Design panel's left edge in a narrow window, and ran under the status bar near the bottom of the panel's scroll.
 */
async function fitSwapPanel() {
  const wrap = swapWrap.value
  const panel = swapPanel.value
  const design = wrap?.closest('.op-design') as HTMLElement | null
  if (!wrap || !panel || !design) return
  const button = wrap.querySelector('button')
  if (!button) return
  const rect = panel.getBoundingClientRect()
  swapPlacement.value = placePopover(
    {
      panel: design.getBoundingClientRect(),
      anchor: button.getBoundingClientRect(),
      viewportHeight: window.innerHeight,
    },
    rect.width || 244,
    rect.height || 260,
  )
}

// Opening the search measures and focuses it, so typing right away filters the list instead of reaching the canvas.
// Escape returns the focus to the Swap icon button, where it started.
watch(swapOpen, async (open) => {
  if (!open) return
  await nextTick()
  await fitSwapPanel()
  await nextTick()
  await fitSwapPanel()
  searchField.value?.focus()
})

// The window or the panel changing size moves the button, so the panel is placed again.
const onResize = () => {
  if (swapOpen.value) void fitSwapPanel()
}
watch(swapOpen, (open) => {
  if (open) window.addEventListener('resize', onResize)
  else window.removeEventListener('resize', onResize)
})
onBeforeUnmount(() => window.removeEventListener('resize', onResize))

/**
 * Escape closes the swap search without applying anything, as OpenPencil's does. The panel is inside the canvas
 * shell, whose own Escape handler clears the selection, so the event is stopped here; otherwise closing the search
 * also dropped what was selected.
 */
function onSwapKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  swapOpen.value = false
  query.value = ''
}

// A click anywhere outside the panel closes it, so it never sits open over the panel.
function onDocumentPointerDown(event: PointerEvent) {
  if (!swapOpen.value) return
  const wrap = swapWrap.value
  if (wrap && event.target instanceof Node && wrap.contains(event.target)) return
  swapOpen.value = false
}
watch(swapOpen, (open) => {
  if (open) document.addEventListener('pointerdown', onDocumentPointerDown, true)
  else document.removeEventListener('pointerdown', onDocumentPointerDown, true)
})
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown, true))

async function pick(next: string) {
  error.value = null
  if (!decideSwap(modified.value, () => window.confirm('Replace your edits?'))) return
  try {
    await swap(next)
    swapOpen.value = false
  } catch (e) {
    error.value = `Swap failed: ${e instanceof Error ? e.message : String(e)}`
  }
}

function setTint(c: Color) {
  setColor(c)
}

function setOpacity(a: number) {
  if (color.value) setColor({ ...color.value, a })
}
</script>

<template>
  <section v-if="frameId" class="op-prop op-icon-section">
    <div class="op-prop-head">
      <span>Icon</span>
      <!-- The swap panel is absolutely positioned, so it needs a positioned wrapper; without one it escaped to the
           page bottom, below the viewport, and the click looked like it did nothing. -->
      <div ref="swapWrap" class="op-add-wrap">
        <button type="button" class="op-text-btn" :aria-expanded="swapOpen" :disabled="disabled" @click="toggleSwap">
          Swap icon
        </button>
        <div
          v-if="swapOpen"
          ref="swapPanel"
          class="op-add-menu op-icon-swap"
          :class="{ 'is-above': swapPlacement.above }"
          :style="swapStyle"
          @keydown="onSwapKeydown"
        >
          <input
            ref="searchField"
            v-model="query"
            class="op-icon-search"
            type="search"
            placeholder="Search icons"
            aria-label="Search icons"
            @keydown.escape.stop.prevent="onSwapKeydown($event)"
          />
          <div v-if="searchState === 'failed'" class="op-icon-status">Icons unavailable. Iconify needs an internet connection.</div>
          <div v-else-if="searchState === 'loading'" class="op-icon-status">Searching…</div>
          <!-- An empty field searches for nothing, so it prompts rather than claiming nothing matched "". -->
          <div v-else-if="searchState === 'no-match'" class="op-icon-status">No icons match “{{ query.trim() }}”.</div>
          <div v-else-if="searchState === 'prompt'" class="op-icon-status">Type to search icons.</div>
          <ul v-else class="op-icon-results" role="menu">
            <li v-for="r in swapResults" :key="r.name">
              <button type="button" role="menuitem" class="op-add-item" @click="pick(r.name)">
                <img v-if="r.src" :src="r.src" alt="" />
                <span>{{ r.name }}</span>
              </button>
            </li>
          </ul>
          <button v-if="hasMore" type="button" class="op-text-btn" @click="loadMore()">Show more</button>
          <div v-if="error" class="op-prop-error" role="alert">{{ error }}</div>
        </div>
      </div>
    </div>
    <div class="op-icon-head">
      <img v-if="previewSrc" class="op-icon-preview" :src="previewSrc" :alt="name ?? 'Icon'" />
      <span class="op-icon-name">{{ name ?? '' }}</span>
    </div>
    <div v-if="note" class="op-prop-note" role="status">{{ note }}</div>

    <fieldset :disabled="disabled" class="op-icon-controls">
      <div v-if="color" class="op-paint">
        <ColorField :color="color" :opacity="color.a" @color="setTint" @opacity="setOpacity" />
      </div>

      <template v-for="o in shownOptions" :key="o.key">
        <NumField
          v-if="'min' in o"
          :label="o.name"
          :title="o.name"
          :min="o.min"
          :max="o.max"
          :step="o.step"
          :value="Number(options[o.key] ?? o.default)"
          @commit="(v: number) => setOption(o.key, v)"
        />
        <label v-else-if="'values' in o" class="op-field">
          <span>{{ o.name }}</span>
          <select
            :value="String(options[o.key] ?? o.default)"
            :aria-label="o.name"
            @change="(e: Event) => setOption(o.key, (e.target as HTMLSelectElement).value)"
          >
            <option v-for="v in o.values" :key="v" :value="v">{{ v }}</option>
          </select>
        </label>
      </template>

      <div v-if="modified" class="op-prop-note">Modified</div>
      <button v-if="modified" type="button" class="op-text-btn" @click="reset()">Reset to the original icon</button>
      <button type="button" class="op-text-btn" @click="detach()">Detach icon</button>
    </fieldset>
  </section>
</template>
