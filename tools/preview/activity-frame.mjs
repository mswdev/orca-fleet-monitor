// Boots the real panel (panel/view.mjs) on the invented 1.2 sample (activity-sample.mjs) and puts
// it in one of the 1.2 states, the way a person would get there: open a machine, click Activity,
// type a search, pick a sort, open a row.
//
// Query: state=<one of STATES>, or machine=<id> [tab=activity] [install=open]; theme=light|dark or
// host=<token set> (host-themes.mjs); fahrenheit=1 for the Show temperatures in Fahrenheit setting;
// lang=en|zh-CN (the panel's language)
import { applyHealthContrast } from '../../panel/contrast.mjs'
import { createFleetBinding } from '../../panel/fleet-binding.mjs'
import { setLanguage } from '../../panel/i18n.mjs'
import { mountFleetView } from '../../panel/view.mjs'
import { sampleActivitySnapshot, sampleProcesses } from './activity-sample.mjs'
import { STATES } from './activity-states.mjs'
import { applyTheme } from './host-themes.mjs'

const params = new URLSearchParams(location.search)
document.documentElement.lang = setLanguage(params.get('lang') ?? 'en')
applyTheme(params)
applyHealthContrast()

// A named state, or the old frame's way of asking: machine=<id> (its detail), tab=activity,
// install=open (a basic machine's install row), and nothing for the overview.
const state = STATES[params.get('state') ?? ''] ?? {
  machine: params.get('machine') ?? null,
  tab: params.get('tab') === 'activity' ? 'activity' : undefined,
  open: params.get('install') === 'open'
}
// One clock for the page, stopped, so its charts and times are the same in every picture.
const base = Date.UTC(2026, 0, 15, 10, 0, 0)
const now = () => base
const snapshot = { ...sampleActivitySnapshot(base, state.scene ?? '', state.diskSpace !== false, state.ssh), fahrenheit: params.get('fahrenheit') === '1', gpuOnCards: state.gpuOnCards === true }
/** A stand-in for the frame's `window.orca`, answering as the worker does; the real binding
 *  (fleet-binding.mjs) runs over it, so the preview goes through toFleet and watchProcesses. */
const orca = {
  api: Object.freeze({ major: 1, minor: 6 }),
  host: { has: () => false },
  plugin: {
    request(name, input) {
      if (name === 'fleet.snapshot') return Promise.resolve({ ...snapshot, seq: 1 })
      if (name === 'fleet.heartbeat') return Promise.resolve({ ok: true, mode: 'fast', seq: 1 })
      if (name === 'fleet.processes') return state.loading ? new Promise(() => {}) : Promise.resolve(sampleProcesses(input?.id, base))
      if (name === 'fleet.ssh') return Promise.resolve({ ok: false })
      return Promise.reject(Object.assign(new Error(`no handler for ${name}`), { code: 'unknown_method' }))
    },
    on: () => ({ dispose() {} })
  }
}
const binding = createFleetBinding(orca, { now })
// Every frame of a gallery shares one localStorage: the orders and folded sections are the state's own.
const kept = (ids) => ({ load: () => ids ?? null, save() {} })
const panel = mountFleetView(document.getElementById('app'), {
  binding,
  now,
  folds: kept(state.folds),
  orders: { machines: kept(state.orders?.machines), overview: kept(state.orders?.overview), activity: kept(state.orders?.activity) }
})
await binding.ready

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()))
async function act() {
  if (state.machine) panel.show(state.machine)
  if (state.tab) panel.showTab(state.tab)
  if (state.open) document.querySelector('[data-action="access"]')?.click()
  await frame()
  if (state.search) {
    const input = document.querySelector('[data-input="search"]')
    input.value = state.search
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  if (state.address !== undefined) {
    const input = document.querySelector('[data-input="ssh"]')
    input.value = state.address
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  if (state.connect) document.querySelector('[data-action="ssh-connect"]').click()
  // This stand-in says no to both.
  if (state.stop) document.querySelector('[data-action="ssh-disconnect"]').click()
  if (state.sort) {
    const select = document.querySelector('[data-input="sort"]')
    select.value = state.sort
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  // The first list arrives a moment after the tab opens.
  if (state.tab && !state.loading) for (let i = 0; i < 50 && !document.querySelector('.fm-proc-row, .fm-proc-empty'); i += 1) await frame()
  if (state.open !== undefined) document.querySelectorAll('.fm-proc-row')[state.open]?.click()
  // Nothing keeps focus or hover in a picture.
  document.activeElement?.blur?.()
  await frame()
  await frame()
  document.documentElement.setAttribute('data-preview-ready', '')
}
void act()
