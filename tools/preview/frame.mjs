// Boots the real panel (panel/view.mjs over panel/fleet-binding.mjs) on the fake window.orca,
// the way Orca's frame does: theme class on <html> and, optionally, host tokens in a style
// element ahead of the panel's stylesheet.
//
// Query: state=live|empty|connecting|loading|error  theme=light|dark  machine=<id> (opens its
// detail)  host=<token set> (pretend a user theme)  live=1 (moving data)  install=open (expands
// the basic machine's install row)  pair=open (opens the pairing hint)  version=<x.y.z> (the
// worker's version, at the foot)  orca=<x.y.z> (the version of Orca each machine runs, on its
// card)  ok=, busy=, strained=, critical=<colour> (the colour settings, such as ok=%230072b2 or
// critical=purple)  lang=en|zh-CN (the panel's language)
import { applyColors, colorsOf, COLOR_SETTINGS } from '../../panel/colors.mjs'
import { applyHealthContrast } from '../../panel/contrast.mjs'
import { createFleetBinding, externalOpener } from '../../panel/fleet-binding.mjs'
import { setLanguage } from '../../panel/i18n.mjs'
import { mountFleetView } from '../../panel/view.mjs'
import { createFakeOrca } from './fake-orca.mjs'
import { applyTheme } from './host-themes.mjs'

const params = new URLSearchParams(location.search)
document.documentElement.lang = setLanguage(params.get('lang') ?? 'en')
applyTheme(params)

applyColors(colorsOf(Object.fromEntries(Object.entries(COLOR_SETTINGS).map(([level, key]) => [key, params.get(level)]))))
applyHealthContrast()
const { orca } = createFakeOrca({
  state: params.get('state') ?? 'live',
  live: params.get('live') === '1',
  external: params.get('external') !== '0',
  version: params.get('version'),
  orcaVersion: params.get('orca')
})
window.orca = orca
const binding = createFleetBinding(orca)
const view = mountFleetView(document.getElementById('app'), { binding, openExternal: externalOpener(orca) })

binding.ready.then(() => {
  const machine = params.get('machine')
  if (machine) view.show(machine)
  if (params.get('install') === 'open') document.querySelector('[data-action="access"]')?.click()
  if (params.get('pair') === 'open') document.querySelector('[data-action="pair"]')?.click()
  // Let the page settle a frame, then say so (the capture scripts wait for it).
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.setAttribute('data-preview-ready', '')))
})
if (params.get('state') === 'loading') {
  requestAnimationFrame(() => document.documentElement.setAttribute('data-preview-ready', ''))
}
