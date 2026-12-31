// The Fleet Monitor panel: an overview card per machine and a detail screen per machine, after
// the visual design (Main.dc.html in the design project). It draws toFleet() from
// fleet-binding.mjs and, for a machine's Activity tab and memory line, toActivityModel() from
// activity.mjs. Untrusted text (machine, workspace, process and error text) only ever becomes
// text nodes or attribute values; see dom.mjs.
import {
  arrangeRows,
  batteryPart,
  cardDisk,
  diskAria,
  diskFigure,
  diskList,
  diskPart,
  FIRST_ROWS,
  foldFigure,
  fullRow,
  fullTone,
  matchesSpoken,
  matchRows,
  networkPart,
  processesPart,
  segControl,
  SORT_SPOKEN,
  suggestLine,
  TAB_IDS,
  TAB_PANEL_ID,
  toActivityModel
} from './activity.mjs'
import { chartSlot, createCharts } from './chart-view.mjs'
import { frameOf } from './charts.mjs'
import { worstDisk } from './disks.mjs'
import { copyText, h, morphChildren, s, selectText } from './dom.mjs'
import { FIRST_VERSIONED, HISTORY_SLOTS, INSTALL_SOURCE, LEVEL_LABELS, MAX_CORES_DRAWN, SLOT_MS, toFleet } from './fleet-binding.mjs'
import { createMotion } from './motion.mjs'
import { cardId, cardsIn, createCardDrag, createFoldStore, createOrderStores, fillOrder, inOrder, mergeOrder, moveAmong, moved, revealCard } from './reorder.mjs'
import { ago, agoShort, duration, fillAgo, gb, loads, pct, share, size, temperature } from './format.mjs'
import { joinReasons, t } from './i18n.mjs'

/** Where Orca pairs another machine. There is no host call that opens it, so the panel says where.
 *  The English path; pairPath() gives it in the language in use. */
export const PAIR_PATH = 'Settings → Remote Orca servers → Add server'
const pairPath = () => t('view.pairPath')

/** `text` with its `{name}` placeholder replaced by an element: [before, node, after]. */
function withNode(text, name, node) {
  const at = text.indexOf(`{${name}}`)
  if (at < 0) return [text, node]
  return [text.slice(0, at) || null, node, text.slice(at + name.length + 2) || null]
}
/** The one address the panel opens: its source, from the quiet "Star on GitHub" link. */
export const REPOSITORY_URL = 'https://github.com/mswdev/orca-fleet-monitor'
const COPIED_MS = 2_000
const RETRY_SETTLE_MS = 1_500
/** The span every chart shows. */
export const WINDOW_MS = HISTORY_SLOTS * SLOT_MS

// --- icons (16 px, stroked, from the design) ----------------------------------------------------

function icon(body, extra = {}) {
  return s(
    'svg',
    {
      viewBox: '0 0 16 16',
      width: 16,
      height: 16,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.5,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      focusable: 'false',
      ...extra
    },
    body
  )
}
const iconPlus = () => icon(s('path', { d: 'M8 3v10M3 8h10' }))
const iconBack = () => icon(s('path', { d: 'M10 3L5 8l5 5' }))
const iconDownload = () => icon(s('path', { d: 'M8 2v8M4.5 6.5L8 10l3.5-3.5M3 13.5h10' }), { class: 'fm-flex-none' })
const iconTerminal = () => icon([s('rect', { x: 2, y: 3, width: 12, height: 10, rx: 1.5 }), s('path', { d: 'M4.5 6.5L6.5 8l-2 1.5M8.5 10h3' })], { class: 'fm-flex-none' })
const iconChevron = () => icon(s('path', { d: 'M6 3l5 5-5 5' }), { class: 'fm-chevron' })
const iconInfo = () =>
  icon([s('circle', { cx: 8, cy: 8, r: 5.5 }), s('path', { d: 'M8 7.25v3.5M8 5.25h.01' })], { class: 'fm-flex-none' })
const iconOffline = () =>
  icon([s('circle', { cx: 8, cy: 8, r: 5.5 }), s('path', { d: 'M4.1 4.1l7.8 7.8' })], { class: 'fm-offline-icon' })
const iconScreen = () =>
  s(
    'svg',
    {
      viewBox: '0 0 24 24',
      width: 36,
      height: 36,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.5,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      class: 'fm-empty-icon'
    },
    s('rect', { x: 3, y: 4, width: 18, height: 12, rx: 2 }),
    s('path', { d: 'M8 20h8M12 16v4' })
  )

// --- small pieces ------------------------------------------------------------------------------

/** One to four bars, so health never relies on colour alone. The reasons that set the level go
 *  in its tooltip and, for screen readers, after the label. */
function level(health, label, reasons = []) {
  const why = joinReasons(reasons)
  return h(
    'span',
    { class: 'fm-level', data: { health }, title: why || null },
    h('span', { class: 'fm-pips', 'aria-hidden': 'true' }, h('span'), h('span'), h('span'), h('span')),
    label,
    why ? h('span', { class: 'fm-sr' }, `: ${why}`) : null
  )
}

function dot(m) {
  return m.online
    ? h('span', { class: 'fm-dot', data: { health: m.health }, 'aria-hidden': 'true' })
    : h('span', { class: 'fm-dot fm-dot--hollow', 'aria-hidden': 'true' })
}

function tag(text) {
  return text ? h('span', { class: 'fm-tag' }, text) : null
}

/** On a card, how long ago its newest reading came ("3s ago"), kept current by the one-second
 *  ticker, so the overview shows each machine is updating without opening it. Visual only: the
 *  card's label is not rewritten every second, and its detail says the same at the top. */
function cardAgo(m, now) {
  // Only once there is a reading: a machine merely reached has nothing to be "just now".
  if (m.readingAt === null) return null
  return since('span', { class: 'fm-card-ago', title: t('view.cardAgoTitle'), 'aria-hidden': 'true' }, '{ago:short}', m.readingAt, now)
}

/** On a card, a small red tag where the machine's Fleet Monitor is behind the newest one in the
 *  fleet; its detail says which and how to update. The card's label says it too. */
function outdatedTag(m) {
  if (!m.fleetMonitor?.outdated) return null
  return h('span', { class: 'fm-tag fm-tag--warn', title: t('view.outdatedTitle'), 'aria-hidden': 'true' }, t('view.outdatedTag'))
}

/** On a card, the version of Orca the machine runs, small at the bottom right: in red when another
 *  machine runs a newer one, which its title (shown on hover) names. The card's label says it too. */
function cardOrca(m) {
  const o = m.orcaVersion
  if (!o) return null
  const title = o.outdated
    ? t('view.orcaOutdatedTitle', { version: o.version, newestOn: o.newestOn, newest: o.newest })
    : t('view.orcaCurrentTitle', { version: o.version })
  return h('span', { class: o.outdated ? 'fm-card-orca fm-card-orca--old' : 'fm-card-orca', title, 'aria-hidden': 'true' }, `Orca ${o.version}`)
}

/** A big percentage. Its figure counts to a new reading rather than jump to it (motion.mjs). */
function big(value, large = false) {
  const text = pct(value)
  return h(
    'span',
    { class: large ? 'fm-big fm-big--lg' : 'fm-big' },
    h('span', { class: 'fm-num', 'data-num': text === '–' ? null : text }, text),
    h('span', { class: 'fm-unit' }, '%')
  )
}

/** Text that says how long ago something was, kept current by the panel's one-second ticker. */
function since(tagName, props, template, at, now) {
  return h(tagName, { ...props, data: { ...(props.data ?? {}), since: at, template } }, fillAgo(template, at, now))
}

function coresText(m) {
  return m.cores ? t('view.cores', { count: m.cores }) : ''
}

/** Memory in use of all there is: "12.4 / 32 GB", or "12.4/32 GB" where there is little room. */
const usedOf = (used, total, spaced = true) => `${gb(used)}${spaced ? ' / ' : '/'}${gb(total)} GB`

function memText(m, spaced) {
  if (m.mem.usedBytes === null || m.mem.totalBytes === null) return ''
  return usedOf(m.mem.usedBytes, m.mem.totalBytes, spaced)
}

/** Beside the memory figure: used / total, or for a pressure reading only how much RAM there is
 *  (Orca's "used" on a Mac is pressure, not RAM in use). */
function memSub(m, spaced) {
  if (m.mem.kind === 'pressure') return m.mem.totalBytes === null ? '' : `${gb(m.mem.totalBytes)} GB`
  return memText(m, spaced)
}

/** macOS's pressure level as the memory facts name it: "Warning", "Critical", "Normal". */
const pressureWord = (level) => t(`view.pressureWord.${level}`)

/** A quiet word when macOS's memory pressure is not normal: yellow (warning) or red (critical). */
function pressureMarker(m) {
  const level = m.mem.mac?.pressure
  if (level !== 'warning' && level !== 'critical') return null
  return h('span', { class: 'fm-pressure', data: { health: level === 'critical' ? 'critical' : 'strained' } }, t('view.pressureMarker', { level: t(`pressure.${level}`) }))
}

/** Memory for a screen reader, named as the panel names it. */
function memAria(m) {
  if (m.mem.pct === null || !m.mem.reliable) return t('summary.unknown')
  if (m.mem.kind === 'used') {
    const pressure = m.mem.mac?.pressure && m.mem.mac.pressure !== 'normal' ? t('view.aria.pressure', { level: t(`pressure.${m.mem.mac.pressure}`) }) : ''
    return t('view.aria.ramUsed', { pct: pct(m.mem.pct), used: gb(m.mem.usedBytes), total: gb(m.mem.totalBytes), pressure })
  }
  if (m.mem.kind === 'pressure') return t('summary.pressure', { pct: pct(m.mem.pct) })
  return t('summary.memory', { pct: pct(m.mem.pct) })
}

function lastSeenText(m) {
  return m.lastSeenAt === null ? null : t('view.lastSeen')
}

// --- overview ----------------------------------------------------------------------------------

function summaryText(fleet) {
  if (fleet.state === 'loading') return t('view.summary.loading')
  if (fleet.state === 'error') return t('view.summary.error')
  if (fleet.remotes === 0) return fleet.cliError ? t('view.summary.cliError') : t('view.summary.nothingPaired')
  return [t('view.summary.online', { online: fleet.online, total: fleet.total }), elevatedCount(fleet)]
}

/** How many machines are at the highest level, where that is Strained or Critical: a card can be off
 *  the screen. */
function elevatedCount(fleet) {
  const health = ['critical', 'strained'].find((l) => fleet.machines.some((m) => m.health === l))
  if (!health) return null
  const count = fleet.machines.filter((m) => m.health === health).length
  return [' · ', h('span', { class: 'fm-elevated', data: { health } }, t('view.summary.elevated', { count, level: LEVEL_LABELS[health] }))]
}

function overviewHeader(fleet, ui) {
  return h(
    'header',
    { class: 'fm-top', 'data-key': 'top' },
    h(
      'div',
      { class: 'fm-top-text' },
      h('h1', { class: 'fm-title' }, 'Fleet Monitor'),
      h('p', { class: 'fm-summary', 'aria-live': 'polite' }, summaryText(fleet))
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'fm-icon-btn fm-ghost',
        'data-action': 'pair',
        'aria-label': t('view.pairButton'),
        'aria-expanded': ui.pairOpen ? 'true' : 'false',
        'aria-controls': 'fm-pair-hint',
        title: t('view.pairButton')
      },
      iconPlus()
    )
  )
}

/** Always drawn, hidden while closed, so the button's aria-controls names an element. */
function pairHint(open) {
  return h(
    'div',
    { class: 'fm-hint', id: 'fm-pair-hint', 'data-key': 'pair-hint', hidden: !open },
    iconInfo(),
    h('p', {}, withNode(t('view.pairHint'), 'path', h('strong', {}, pairPath())))
  )
}

/** A card's sparkline of one metric's last 30 minutes, each part in the colour of its level (where
 *  the metric is judged). A zero line runs under it all: a machine with a few minutes of history
 *  draws only at the right-hand end, and the line says the rest is time not yet seen. */
function spark(metricModel, now, key) {
  return chartSlot(
    { kind: 'spark', frame: frameOf(metricModel.trend, now, WINDOW_MS), rule: metricModel.rule, label: null, current: currentOf(metricModel) },
    { class: 'fm-spark-box', 'data-key': key }
  )
}

/** A metric's newest reading unrounded, for the level of the point its line ends on. */
function currentOf(metricModel) {
  return metricModel.reliable === false ? null : metricModel.pct
}

/** "Last reading 2 min ago: memory pressure critical, …", kept current. */
function lostNote(tagName, className, m, now) {
  const lost = m.lost
  const template = lost.lastReadingAt === null ? t('view.lastReading', { summary: lost.summary }) : t('view.lastReadingAgo', { summary: lost.summary })
  const props = { class: className, data: { health: lost.level } }
  return lost.lastReadingAt === null ? h(tagName, props, template) : since(tagName, props, template, lost.lastReadingAt, now)
}

/** A card's GPU line for a screen reader: the GPU, or the busiest of several. */
function gpuAria(gpu) {
  const count = gpu.devices.length
  return count > 1 ? t('view.aria.gpuBusiest', { count, pct: pct(gpu.pct) }) : t('view.aria.gpu', { pct: pct(gpu.pct) })
}

/** `now` is the worker's clock, as the card's own "Last seen" text uses; `gpu`, the GPU line's
 *  reading, and `disk`, the disk line's, where the card has them. */
function cardAria(m, now, gpu, disk) {
  if (m.status === 'connecting') return t('view.aria.connecting', { name: m.name })
  const lost = m.lost
    ? m.lost.lastReadingAt === null
      ? t('view.aria.lost', { label: m.lost.label, summary: m.lost.summary })
      : t('view.aria.lostAgo', { label: m.lost.label, ago: ago(m.lost.lastReadingAt, now), summary: m.lost.summary })
    : ''
  if (!m.online) {
    const seen = m.lastSeenAt === null ? '' : t('view.aria.lastSeen', { ago: ago(m.lastSeenAt, now) })
    return t('view.aria.offline', { name: m.name, lost, seen })
  }
  const cpu = m.cpu.estimated
    ? m.cpu.pct === null
      ? t('view.aria.cpuNoEstimate')
      : t('view.aria.cpuEstimate', { pct: pct(m.cpu.pct) })
    : m.cpu.pct === null
      ? t('view.aria.cpuUnknown')
      : t('view.aria.cpu', { pct: pct(m.cpu.pct) })
  const more = [gpu ? gpuAria(gpu) : null, disk ? diskAria(disk) : null]
  const mem = [memAria(m), ...more].filter(Boolean).join(t('punct.comma'))
  const why = m.reasons.length > 0 ? t('view.aria.why', { why: joinReasons(m.reasons) }) : ''
  const outdated = m.fleetMonitor?.outdated ? t('view.aria.outdated') : ''
  const o = m.orcaVersion
  const orca = o ? (o.outdated ? t('view.aria.orcaOutdated', { version: o.version, newestOn: o.newestOn, newest: o.newest }) : t('view.aria.orca', { version: o.version })) : ''
  // As of this draw (each new reading redraws the card), not ticking: a label is not a live region.
  const fresh = m.readingAt === null ? '' : t('view.aria.fresh', { ago: agoShort(m.readingAt, now) })
  const tagged = m.tag ? t('view.aria.tag', { tag: m.tag }) : ''
  return t('view.aria.card', { name: m.name, tag: tagged, health: m.healthLabel, why, cpu, mem, outdated, orca, fresh })
}

/** The card of a machine that stopped answering while its memory was elevated. */
function lostCard(m, now, props) {
  return h(
    'button',
    { ...props, class: 'fm-card fm-card--offline fm-card--lost', data: { health: m.lost.level } },
    h('span', { class: 'fm-card-head' }, dot(m), h('span', { class: 'fm-name' }, m.name), level(m.lost.level, m.lost.label, m.reasons)),
    lostNote('span', 'fm-card-note fm-lost-note', m, now)
  )
}

function metric(label, value, sub, tone, sparkline, marker = null) {
  return h(
    'span',
    { class: 'fm-metric', data: { tone } },
    h('span', { class: 'fm-metric-label' }, label, marker),
    h('span', { class: 'fm-metric-row' }, big(value), sub ? h('span', { class: 'fm-sub' }, sub) : null),
    sparkline
  )
}

function skeletonMetrics() {
  const column = (labelWidth) =>
    h(
      'div',
      { class: 'fm-skel-col' },
      h('div', { class: 'fm-skel-bar', style: { width: labelWidth, height: '9px' } }),
      h('div', { class: 'fm-skel-bar', style: { width: '54px', height: '18px' } }),
      h('div', { class: 'fm-skel-bar', style: { height: '34px' } })
    )
  return h('div', { class: 'fm-skel-row' }, column('30px'), column('44px'))
}

const MOVE_KEYS = 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight'

/** What can be moved: its id in the order, and whether it is the one lifted. */
const movable = (id, lifted) => ({ 'data-move': id, 'data-dragging': lifted ? '' : null })

/** `fleet`: for the settings of what a card shows. `drag`: whether this card is the one lifted, and
 *  whether there are others to move it among. */
function card(m, now, fleet, drag) {
  const gpu = fleet.gpuOnCards && m.gpu && m.gpu.pct !== null ? m.gpu : null
  const disk = fleet.diskSpace && m.disk ? worstDisk(m.disk.volumes) : null
  const props = {
    type: 'button',
    'data-key': `card:${m.id}`,
    ...movable(m.id, drag.lifted),
    'data-flip': '',
    'data-grip': '',
    'data-action': 'open',
    'data-id': m.id,
    'aria-label': cardAria(m, now, gpu, disk),
    'aria-keyshortcuts': drag.among ? MOVE_KEYS : null
  }
  if (m.status === 'connecting') {
    return h(
      'button',
      { ...props, class: 'fm-card fm-card--waiting' },
      h('span', { class: 'fm-card-head' }, dot(m), h('span', { class: 'fm-name' }, m.name), h('span', { class: 'fm-state' }, t('view.connecting'))),
      h('span', { class: 'fm-skel', 'aria-hidden': 'true' }, skeletonMetrics())
    )
  }
  if (!m.online && m.lost) return lostCard(m, now, props)
  if (!m.online) {
    const seen = lastSeenText(m)
    return h(
      'button',
      { ...props, class: 'fm-card fm-card--offline' },
      h('span', { class: 'fm-card-head' }, dot(m), h('span', { class: 'fm-name' }, m.name), h('span', { class: 'fm-state' }, t('view.offline'))),
      seen
        ? since('span', { class: 'fm-card-note' }, seen, m.lastSeenAt, now)
        : h('span', { class: 'fm-card-note' }, t('view.notReached'))
    )
  }
  return h(
    'button',
    { ...props, class: 'fm-card' },
    // Tags follow the name, which gives way (an ellipsis) before they do. The time and the level
    // stay together on the right at one width, so the ticking time never moves the name or tags,
    // and wrap together to a line of their own when the head is too narrow.
    h(
      'span',
      { class: 'fm-card-head' },
      dot(m),
      h('span', { class: 'fm-card-title' }, h('span', { class: 'fm-name' }, m.name), tag(m.tag), outdatedTag(m)),
      h('span', { class: 'fm-card-status' }, cardAgo(m, now), level(m.health, m.healthLabel, m.reasons))
    ),
    m.lost ? h('span', { class: 'fm-lost-line', data: { health: m.lost.level } }, m.lost.label, ' · ', lostNote('span', 'fm-lost-note', m, now)) : null,
    h(
      'span',
      { class: gpu ? 'fm-metrics fm-metrics--three' : 'fm-metrics' },
      metric('CPU', m.cpu.pct, m.cpu.estimated ? (m.cpu.pct === null ? t('view.noEstimate') : t('view.estimate')) : coresText(m), m.cpu.tone, spark(m.cpu, now, 'spark:cpu')),
      metric(m.mem.label, m.mem.reliable ? m.mem.pct : null, memSub(m, false), m.mem.tone, spark(m.mem, now, 'spark:mem'), pressureMarker(m)),
      gpu ? metric('GPU', gpu.pct, gpu.devices.length > 1 ? t('view.gpu.busiest', { count: gpu.devices.length }) : '', 'ok', spark(gpu, now, 'spark:gpu')) : null
    ),
    disk ? cardDisk(disk) : null,
    cardOrca(m)
  )
}

function loadingGrid() {
  return h(
    'div',
    { class: 'fm-grid', role: 'status', 'aria-label': t('view.loadingMachines'), 'data-key': 'loading' },
    [1, 2, 3].map(() =>
      h(
        'div',
        { class: 'fm-skel fm-skel-card' },
        h(
          'div',
          { class: 'fm-skel-head' },
          h('div', { class: 'fm-skel-bar fm-skel-dot' }),
          h('div', { class: 'fm-skel-bar', style: { width: '42%', height: '12px' } }),
          h('div', { class: 'fm-skel-bar fm-skel-end', style: { width: '48px', height: '12px' } })
        ),
        skeletonMetrics()
      )
    )
  )
}

function emptyBlock() {
  return h(
    'div',
    { class: 'fm-empty', 'data-key': 'empty' },
    iconScreen(),
    h('h2', {}, t('view.empty.title')),
    h('p', {}, t('view.empty.body')),
    h('p', { class: 'fm-path' }, pairPath())
  )
}

/** The Orca CLI cannot be found or run: nothing paired can be found or read, so say why rather
 *  than "nothing paired". */
function cliProblemBlock(fleet) {
  return h(
    'div',
    { class: 'fm-section fm-message', role: 'alert', 'data-key': 'cli-problem' },
    h('h2', {}, t('view.cliProblem.title')),
    h('p', { class: 'fm-error-text' }, fleet.cliError),
    h('p', {}, t('view.cliProblem.body'))
  )
}

function errorBlock(fleet) {
  return h(
    'div',
    { class: 'fm-section fm-message', 'data-key': 'error' },
    h('h2', {}, t('view.error.title')),
    h('p', {}, t('view.error.body', { detail: fleet.error ? t('view.error.detail', { error: fleet.error }) : '' })),
    h('button', { type: 'button', class: 'fm-btn fm-ghost', 'data-action': 'reload' }, t('view.error.retry'))
  )
}

function overview(fleet, ui, now) {
  const nodes = [overviewHeader(fleet, ui), pairHint(ui.pairOpen)]
  if (fleet.state === 'loading') {
    nodes.push(loadingGrid())
    return nodes
  }
  if (fleet.state === 'error') {
    nodes.push(errorBlock(fleet))
    return nodes
  }
  // In the person's order: the one being dragged, else the one kept (reorder.mjs).
  const among = fleet.machines.length > 1
  const machines = inOrder(fleet.machines, ui.drag?.order ?? ui.orders.machines)
  nodes.push(h('div', { class: 'fm-grid', 'data-key': 'grid' }, machines.map((m) => card(m, now, fleet, { lifted: ui.drag?.id === m.id, among }))))
  nodes.push(orderStatus(ui))
  if (fleet.remotes === 0) nodes.push(fleet.cliError ? cliProblemBlock(fleet) : emptyBlock())
  else if (fleet.cliError) {
    nodes.push(h('p', { class: 'fm-notice', role: 'status', 'data-key': 'cli-error' }, t('view.cliErrorNotice', { error: fleet.cliError })))
  }
  if (fleet.omitted > 0) {
    const n = fleet.omitted
    nodes.push(
      h('p', { class: 'fm-notice', 'data-key': 'omitted' }, t('view.omitted', { count: n }))
    )
  }
  const foot = starFoot(fleet, ui)
  if (foot) nodes.push(foot)
  return nodes
}

/** Where a moved card or section went, for screen readers; present before any move, so the change is
 *  heard. */
const orderStatus = (ui) => h('p', { class: 'fm-sr', role: 'status', 'aria-live': 'polite', 'data-key': 'order-status' }, ui.orderSpoken)

/**
 * The quiet "Star on GitHub" link, below everything. Where this computer has the GitHub CLI, a
 * press stars the project with it and the link says so; where that fails, or there is no CLI, it
 * opens the project's page (only where the frame can: the desktop app). Orca opens a page only
 * within a few seconds of a press, so when a failed try took longer than that, the page is offered
 * as a link of its own.
 */
function starFoot(fleet, ui) {
  const version = fleet.version ? h('span', { class: 'fm-version', 'data-key': 'version', title: `Fleet Monitor ${fleet.version}` }, `v${fleet.version}`) : null
  // The person can turn the link off in settings (Show Star on GitHub); the version stays.
  const star = fleet.starLink === false ? null : starLink(ui)
  if (!star && !version) return null
  // The link on the left, the version on the right; the link's part announces its changing words.
  return h(
    'footer',
    { class: 'fm-foot', 'data-key': 'foot' },
    h('span', { class: 'fm-foot-star', 'data-key': 'foot-star', 'aria-live': 'polite' }, star),
    version
  )
}

function starLink(ui) {
  // Only in the desktop app, where the frame can open the page: Orca's browser and mobile clients
  // never had the link, and a press there would star from whatever computer runs the worker.
  if (!ui.canOpenExternal) return null
  // One button throughout, so the keyboard's focus stays on it as its words change; the footer
  // announces them. aria-disabled, not disabled: a disabled button drops focus to the page.
  const link = (action, label, more = {}) => h('button', { type: 'button', class: 'fm-foot-link', 'data-action': action, 'data-key': 'star', ...more }, label)
  if (ui.star === 'done') return link('star', t('view.star.done'), { 'aria-disabled': 'true' })
  if (ui.star === 'busy') return link('star', t('view.star.busy'), { 'aria-disabled': 'true' })
  if (ui.star === 'failed') return link('star-open', t('view.star.failed'))
  return link('star', t('view.star.idle'))
}

// --- detail ------------------------------------------------------------------------------------

function detailHeader(m, now, act, tab) {
  let subtitle
  if (m.status === 'connecting') subtitle = h('p', { class: 'fm-summary' }, t('view.connecting'))
  else if (!m.online) {
    subtitle = m.lastSeenAt === null ? h('p', { class: 'fm-summary' }, t('view.notReached')) : since('p', { class: 'fm-summary' }, t('view.lastSeen'), m.lastSeenAt, now)
  } else if (m.updatedAt === null) subtitle = h('p', { class: 'fm-summary' }, t('view.waiting'))
  else subtitle = since('p', { class: 'fm-summary' }, t('view.updated'), m.updatedAt, now)
  return h(
    'header',
    { class: 'fm-top fm-top--detail', 'data-key': `detail-top:${m.id}` },
    h(
      'button',
      { type: 'button', class: 'fm-icon-btn fm-ghost fm-back', 'data-action': 'back', 'aria-label': t('view.backLabel'), title: t('view.back') },
      iconBack()
    ),
    h(
      'div',
      { class: 'fm-detail-id' },
      h('div', { class: 'fm-detail-name-row' }, dot(m), h('h1', { class: 'fm-detail-name', title: m.name }, m.name), tag(m.tag)),
      subtitle
    ),
    m.online ? level(m.health, m.healthLabel) : m.lost ? level(m.lost.level, m.lost.label) : h('span', { class: 'fm-state' }, m.status === 'connecting' ? t('view.connecting') : t('view.offline')),
    act?.tabs ? segControl(m.name, tab) : null
  )
}

/** Why the machine is at its level, in full: under the header on both tabs, and gone with the page as
 *  it scrolls. */
function reasonsLine(m) {
  if (!m.online || m.reasons.length === 0) return null
  return h('p', { class: 'fm-reasons', data: { health: m.health }, 'data-key': 'reasons' }, t('view.reasons', { level: m.healthLabel, why: joinReasons(m.reasons) }))
}

/**
 * A part of a machine's page. Its heading is a button that folds it to one line: its name, its main
 * figure and the level that figure is at, so a fold never hides that something is wrong. The
 * heading's line is also what it is moved by. `id` is what is remembered of both, for every machine:
 * no two sections share one, on either tab. `kind` is how it is laid out: in one of Overview's two
 * columns, or on Activity beside the other small ones, or across the page. `tools` go in the
 * heading's line; they and `body` are there only while it is open.
 */
function section(ui, { id, key = id, kind = 'fm-lane', title, label = title, sub = '', tone = null, figure = null, tools = null }, body) {
  const open = !ui.folded.includes(id)
  const elevated = tone !== null && tone !== 'ok'
  const head = h(
    'div',
    { class: 'fm-section-head', 'data-grip': '' },
    h(
      'h2',
      {},
      h(
        'button',
        { type: 'button', class: 'fm-fold fm-ghost', 'data-action': 'fold', 'data-id': id, 'aria-expanded': open ? 'true' : 'false', 'aria-keyshortcuts': MOVE_KEYS },
        h('span', { class: 'fm-fold-title' }, title),
        iconChevron(),
        open ? null : h('span', { class: 'fm-fold-line' }, elevated ? level(tone, LEVEL_LABELS[tone]) : null, figure)
      )
    ),
    open && sub ? h('span', { class: 'fm-sub' }, sub) : null
  )
  return h(
    'section',
    { class: ['fm-section', kind, open ? '' : 'is-folded'], data: { tone }, 'aria-label': label, 'data-key': key, ...movable(id, ui.drag?.id === id) },
    tools ? h('div', { class: 'fm-section-top' }, head, open ? tools : null) : head,
    open ? body() : null
  )
}

/** A tab's sections in their usual order, on this machine: the ones it lacks too (one GPU at least),
 *  so a kept order always has a place for them. */
function usualOrder(m, tab) {
  // One disk is a small section like the rest; several are a list, which goes after them.
  if (tab === 'activity') return ['network', 'disk', 'battery', 'volumes', 'processes']
  const gpus = Math.max(1, m.gpu?.devices.length ?? 0)
  return ['cpu', 'memory', 'disks', 'system', ...Array.from({ length: gpus }, (_, i) => `gpu:${i + 1}`), 'workspaces']
}

/** A tab's order: the one kept, with the section `drag` moves where that has it. */
function sectionOrder(ui, m, tab, drag = ui.drag) {
  const order = fillOrder(ui.orders[tab], usualOrder(m, tab))
  return drag ? moveAmong(order, drag.order, drag.id) : order
}
const foldPct = (value) => foldFigure(value === null ? '–' : `${pct(value)}%`)

/** At the top of a detail screen: this machine stopped answering, or its readings stopped, while
 *  its memory was elevated, with its last reading. */
function lostSection(m, now) {
  const lost = m.lost
  const heading = t(lost.how === 'stale' ? 'view.lost.staleTitle' : 'view.lost.goneTitle', { name: m.name })
  const why = t(lost.how === 'stale' ? 'view.lost.staleWhy' : 'view.lost.goneWhy')
  return h(
    'section',
    { class: 'fm-section fm-lost', role: 'status', data: { health: lost.level }, 'data-key': 'lost' },
    h('h2', {}, heading),
    lostNote('p', 'fm-lost-note', m, now),
    h('p', {}, why)
  )
}

/**
 * A section's chart of the last 30 minutes: each minute's mean as a line in the colour of its level,
 * bands at the thresholds health judges it on (where it is judged), the range of each minute's
 * readings behind the line, the window's peak, and a slider that reads any minute (hover, or the
 * arrow keys). `what` names it: "CPU", "RAM used".
 */
function chart(metricModel, what, label, now, key) {
  const frame = frameOf(metricModel.trend, now, WINDOW_MS)
  const stats = metricModel.stats
  const peak = stats && frame.count >= 2 && Number.isFinite(stats.peakAt) ? { t: stats.peakAt, v: stats.peak } : null
  return h(
    'div',
    { class: metricModel.rule ? 'fm-chart fm-chart--ruled' : 'fm-chart' },
    chartSlot(
      { kind: 'detail', frame, rule: metricModel.rule, label, peak, range: true, scrub: t('view.chart.scrub', { what }), current: currentOf(metricModel) },
      { class: 'fm-plot', 'data-key': key }
    ),
    h('div', { class: 'fm-xaxis', 'aria-hidden': 'true' }, h('span', {}, t('view.axis.30')), h('span', {}, t('view.axis.15')), h('span', {}, t('view.axis.now')))
  )
}

function statsText(stats) {
  return stats ? t('view.stats', { avg: pct(stats.avg), peak: pct(stats.peak) }) : t('view.noHistory')
}

function chartLabel(what, value, stats) {
  const now = value === null ? t('view.chart.nowUnknown') : t('view.chart.now', { pct: pct(value) })
  return t('view.chart.label', { what, now, stats: stats ? t('view.chart.stats', { avg: pct(stats.avg), peak: pct(stats.peak) }) : '' })
}

/** Bars per row: past this, a group's cores wrap onto more rows (a 128-core server is four rows
 *  of 32), so a narrow panel never has to fit more bars side by side than it has room for. */
const CORES_PER_ROW = 32

function chunk(values, size) {
  const rows = []
  for (let i = 0; i < values.length; i += size) rows.push(values.slice(i, i + size))
  return rows
}

function cores(groups) {
  const total = groups.reduce((n, g) => n + g.values.length, 0)
  const note = groups.length > 1 && groups.every((g) => g.short) ? groups.map((g) => `${g.values.length}${g.short}`).join(' + ') : t('view.cores', { count: total })
  const dense = total > 24
  // Every group gets the same number of rows, so bars keep one width across groups.
  const rowCount = Math.max(1, Math.ceil(total / CORES_PER_ROW))
  return h(
    'div',
    { class: 'fm-cores' },
    h('div', { class: 'fm-section-head fm-cores-head' }, h('h3', {}, t('view.perCore')), h('span', { class: 'fm-sub fm-sub--xs' }, note)),
    h(
      'div',
      { class: 'fm-core-groups' },
      groups.map((g) => {
        const perRow = Math.max(1, Math.ceil(g.values.length / rowCount))
        const tones = chunk(g.tones, perRow)
        return h(
          'div',
          { class: 'fm-core-group', style: { 'flex-grow': perRow } },
          h(
            'div',
            {
              class: rowCount > 1 ? 'fm-core-rows fm-core-rows--multi' : 'fm-core-rows',
              role: 'img',
              'aria-label': t('view.coreLoad', { label: g.label, values: g.values.map((v) => `${Math.round(v)}%`).join(t('punct.comma')) })
            },
            chunk(g.values, perRow).map((row, r) =>
              h(
                'div',
                { class: dense ? 'fm-core-bars fm-core-bars--dense' : 'fm-core-bars' },
                row.map((v, i) =>
                  h('div', { class: 'fm-core', data: { tone: tones[r][i] } }, h('div', { class: 'fm-core-fill', style: { transform: `scaleY(${Math.max(3, Math.min(100, v)) / 100})` } }))
                )
              )
            )
          ),
          h('div', { class: 'fm-core-label' }, g.label)
        )
      })
    )
  )
}

function estimateNote(m) {
  if (!m.cpu.estimated) return null
  return h(
    'p',
    { class: 'fm-note' },
    m.cpu.pct === null ? t('view.estimateNote.none') : t('view.estimateNote.load')
  )
}

function cpuSection(m, ui, now) {
  const estimate = m.cpu.estimated ? (m.cpu.pct === null ? t('view.noEstimate') : t('view.estimate')) : ''
  const figure = [estimate ? h('span', { class: 'fm-sub' }, estimate) : null, foldPct(m.cpu.pct)]
  return section(ui, { id: 'cpu', title: 'CPU', sub: [coresText(m), estimate].filter(Boolean).join(' · '), tone: m.cpu.tone, figure }, () => [
    h('div', { class: 'fm-reading' }, big(m.cpu.pct, true), h('span', { class: 'fm-sub' }, statsText(m.cpu.stats))),
    estimateNote(m),
    chart(m.cpu, m.cpu.estimated ? t('view.cpuEstimate') : 'CPU', chartLabel(m.cpu.estimated ? t('view.cpuEstimate') : 'CPU', m.cpu.pct, m.cpu.stats), now, 'chart:cpu'),
    m.cpu.groups
      ? cores(m.cpu.groups)
      : m.cpu.coresHidden > 0
        ? h('p', { class: 'fm-note', 'data-key': 'cores-hidden' }, t('view.coresHidden', { max: MAX_CORES_DRAWN }))
        : null
  ])
}

/** Page rates as a person reads them: "12", "0.4", "<0.1". */
function rate(value) {
  if (value === null || value === undefined) return '–'
  if (value > 0 && value < 0.1) return '<0.1'
  return value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
}

/** Rows under a Mac's own reading: what the RAM in use is made of, swap, and macOS's pressure. */
function macRows(m) {
  const mac = m.mem.mac
  const swapNote = [
    mac.swapTotalBytes !== null ? t('view.of', { size: size(mac.swapTotalBytes) }) : '',
    mac.swapInsPerSec || mac.swapOutsPerSec ? t('view.swapRates', { in: rate(mac.swapInsPerSec), out: rate(mac.swapOutsPerSec) }) : ''
  ]
    .filter(Boolean)
    .join(' · ')
  const level = mac.pressure
  const pressureValue = [
    level ? h('span', { class: 'fm-pressure-value', data: { health: level === 'critical' ? 'critical' : level === 'warning' ? 'strained' : 'ok' } }, pressureWord(level)) : null,
    level && mac.availablePct !== null ? ' · ' : null,
    mac.availablePct !== null ? t('view.available', { pct: pct(mac.availablePct) }) : null
  ]
  const rows = [
    { k: t('view.mac.app'), v: size(mac.appBytes) },
    { k: t('view.mac.wired'), v: size(mac.wiredBytes) },
    { k: t('view.mac.compressed'), v: size(mac.compressedBytes) },
    { k: t('view.mac.cached'), v: size(mac.cachedBytes) },
    { k: t('view.mac.swap'), v: size(mac.swapUsedBytes), note: swapNote },
    { k: t('view.mac.pressure'), v: level || mac.availablePct !== null ? pressureValue : '–' }
  ]
  return h('dl', { class: 'fm-facts fm-mem-facts', 'data-key': 'mem-facts' }, rows.map(factRow))
}

/** Rows under a Windows computer's own reading, as Task Manager's memory page has them. */
function winRows(m) {
  const w = m.mem.win
  const rows = [
    { k: t('view.win.inUse'), v: size(w.inUseBytes) },
    { k: t('view.win.available'), v: size(w.availableBytes) },
    { k: t('view.win.committed'), v: size(w.committedBytes), note: w.committedBytes !== null && w.commitLimitBytes !== null ? t('view.of', { size: size(w.commitLimitBytes) }) : '' },
    { k: t('view.win.cached'), v: size(w.cachedBytes) },
    { k: t('view.win.paged'), v: size(w.pagedPoolBytes) },
    { k: t('view.win.nonPaged'), v: size(w.nonPagedPoolBytes) }
  ]
  return h('dl', { class: 'fm-facts fm-mem-facts', 'data-key': 'mem-facts' }, rows.map(factRow))
}

/** Why a machine shows memory pressure rather than RAM in use: install, enable, quiet, update, own. */
const pressureNote = (why) => t(`view.pressureNote.${why}`)

function memorySection(m, ui, now, suggest = null) {
  const value = m.mem.reliable ? m.mem.pct : null
  // A Mac's own reading, or a Windows computer's: RAM in use, as Activity Monitor or Task Manager.
  const used = m.mem.kind === 'used' || Boolean(m.mem.win)
  // The row for full readings says what installing adds, and a machine read over SSH may not be able
  // to: the note says neither.
  const note =
    m.mem.kind === 'pressure' && m.mem.pressureNote ? (m.mem.pressureNote === 'install' && (m.install || m.ssh) ? '' : pressureNote(m.mem.pressureNote)) : null
  const figure = [pressureMarker(m), foldPct(value)]
  return section(ui, { id: 'memory', title: m.mem.label, sub: memSub(m, true), tone: m.mem.tone, figure }, () => [
    h('div', { class: 'fm-reading' }, big(value, true), used ? h('span', { class: 'fm-sub' }, t('view.used')) : null, h('span', { class: 'fm-sub' }, statsText(m.mem.stats))),
    suggestLine(suggest),
    note !== null ? h('p', { class: 'fm-note', 'data-key': 'pressure-note' }, `${t('view.pressureAsOrca')}${note ? `${t('punct.sentence')}${note}` : ''}`) : null,
    m.mem.kind === 'unavailable'
      ? h('p', { class: 'fm-note', 'data-key': 'unavailable-note' }, t('view.memUnavailable'))
      : null,
    used && m.mem.carriedSec !== null
      ? h('p', { class: 'fm-note', 'data-key': 'carried-note' }, t('view.carried', { sec: m.mem.carriedSec }))
      : null,
    chart(m.mem, used ? t('view.ramUsed') : m.mem.label, chartLabel(used ? t('view.ramUsed') : m.mem.label, value, m.mem.stats), now, 'chart:mem'),
    used && m.mem.mac ? macRows(m) : null,
    m.mem.win ? winRows(m) : null
  ])
}

/** What a GPU reports besides its use; no row for what it does not. */
function gpuFacts(gpu, fahrenheit) {
  const facts = []
  if (gpu.memPct === null && gpu.memUsedBytes !== null) facts.push({ k: t('view.gpu.memoryUsed'), v: size(gpu.memUsedBytes) })
  if (gpu.tempC !== null || gpu.off) facts.push({ k: t('view.gpu.temperature'), v: temperature(gpu.tempC, fahrenheit), note: gpu.off ? t('view.temp.idle') : '' })
  const watts = gpu.powerW === null ? null : gpu.powerW < 10 ? Math.round(gpu.powerW * 10) / 10 : Math.round(gpu.powerW)
  if (watts !== null) facts.push({ k: t('view.gpu.power'), v: gpu.powerLimitW ? `${watts} / ${Math.round(gpu.powerLimitW)} W` : `${watts} W` })
  if (gpu.clockMhz !== null) facts.push({ k: t('view.gpu.clock'), v: `${Math.round(gpu.clockMhz)} MHz` })
  return facts
}

/** A section for each GPU, in the shape of the CPU's: its use, the last 30 minutes, its memory and
 *  what else it reports. Numbered where there are several, as two of one model share a name; folded
 *  by that number, which means the same on every machine. */
function gpuSections(m, ui, now, fahrenheit) {
  const devices = m.gpu?.devices ?? []
  return devices.map((gpu, i) => {
    const key = `gpu:${gpu.id ?? 'only'}`
    const title = devices.length > 1 ? `GPU ${i + 1}` : 'GPU'
    const sub = [gpu.name, gpu.cores ? t('view.cores', { count: gpu.cores }) : ''].filter(Boolean).join(' · ')
    const facts = gpuFacts(gpu, fahrenheit)
    // Some never say how busy they are (one shared out in slices, most of Intel's on Linux).
    const measured = gpu.pct !== null || gpu.stats !== null
    const label = [title, gpu.name].filter(Boolean).join(t('punct.comma'))
    // How busy it is has no level; how full its memory is has one, which stays on the folded line.
    const memTone = fullTone(gpu.memPct ?? 0)
    // Then there are two figures, each with its label.
    const load = measured ? foldPct(gpu.pct) : null
    const labelled = (label, ...value) => h('span', {}, h('span', { class: 'fm-sub' }, `${label} `), value)
    const figure =
      memTone === 'ok'
        ? load
        : [
            level(memTone, LEVEL_LABELS[memTone]),
            labelled(t('bind.memory'), foldFigure(`${pct(gpu.memPct)}%`, memTone), load ? h('span', { class: 'fm-sub', 'aria-hidden': 'true' }, ' ·') : null),
            load ? labelled(t('view.gpu.load'), load) : null
          ]
    return section(ui, { id: `gpu:${i + 1}`, key, title, label, sub, tone: 'ok', figure, kind: 'fm-lane fm-gpu' }, () => [
      measured
        ? [
            h('div', { class: 'fm-reading' }, big(gpu.pct, true), h('span', { class: 'fm-sub' }, statsText(gpu.stats))),
            chart(gpu, title, chartLabel(title, gpu.pct, gpu.stats), now, `chart:${key}`)
          ]
        : null,
      gpu.memPct !== null || facts.length > 0
        ? h(
            'div',
            { class: 'fm-mem-facts fm-gpu-facts', 'data-key': 'gpu-facts' },
            gpu.memPct !== null ? fullRow('div', 'gpu-mem', { name: t('bind.memory'), pct: gpu.memPct, space: usedOf(gpu.memUsedBytes, gpu.memTotalBytes) }) : null,
            facts.length > 0 ? h('dl', { class: 'fm-facts', 'data-key': 'gpu-rows' }, facts.map(factRow)) : null
          )
        : null
    ])
  })
}

/** A row for each of the machine's disks; folded, the one its card names. */
function diskSection(m, ui) {
  const disks = m.disk?.volumes ?? []
  if (disks.length === 0) return null
  const kind = disks.length > 3 ? 'fm-lane' : 'fm-lane fm-short'
  return section(ui, { id: 'disks', kind, title: t(disks.length > 1 ? 'act.disks' : 'act.disk'), tone: worstDisk(disks).level, figure: diskFigure(disks) }, () => diskList(disks))
}

function workspacesSection(m, ui) {
  const [top] = m.workspaces
  const figure = [h('span', { class: 'fm-sub' }, top.name), foldFigure(share(top.cpuPct))]
  return section(ui, { id: 'workspaces', title: t('view.ws.title'), figure }, () => [
    h('div', { class: 'fm-ws-head', 'aria-hidden': 'true' }, h('span', {}, t('view.ws.workspace')), h('span', {}, 'CPU'), h('span', {}, t('view.ws.memory'))),
    h(
      'ol',
      { class: 'fm-ws-list' },
      m.workspaces.map((w) =>
        h(
          'li',
          { class: 'fm-ws', 'data-key': `ws:${w.id}`, 'data-flip': '', 'aria-label': t('view.ws.aria', { name: w.name, cpu: share(w.cpuPct), mem: size(w.memBytes) }) },
          h('span', { class: 'fm-ws-name', title: w.repo ? t('view.ws.repo', { name: w.name, repo: w.repo }) : w.name }, w.name),
          h('span', { class: 'fm-ws-cpu' }, share(w.cpuPct)),
          h('span', { class: 'fm-ws-mem' }, size(w.memBytes)),
          h('span', { class: 'fm-ws-bar', 'aria-hidden': 'true' }, h('span', { style: { width: `${Math.min(100, Math.max(2, w.cpuPct))}%` } }))
        )
      )
    )
  ])
}

// --- full readings from a machine that gives only basic ones: Fleet Monitor there, or SSH ----------

/** Fleet Monitor on that machine. On a Mac it also replaces Orca's memory pressure figure with RAM
 *  in use, so its title says so. */
function installChoice(m, ui) {
  const { reason, mac, command, launcher } = m.install
  return h(
    'div',
    {},
    h('h2', {}, t(mac && reason === 'absent' ? 'view.install.absentMac' : `view.install.${reason}`)),
    reason === 'installed' ? h('p', {}, t('view.install.installedBody')) : null,
    reason === 'quiet' ? h('p', {}, t('view.install.quietBody')) : null,
    command ? [h('p', {}, t('view.install.run')), commandBox(m, ui, command)] : null,
    // Neither its name nor its id can go into a command safely: say what to do instead.
    reason === 'absent' && !command ? h('p', {}, t('view.install.noCommand', { launcher: launcher ?? 'orca', source: INSTALL_SOURCE })) : null
  )
}

/**
 * The one row for this, under the header: what can be done, behind a line that opens; and once a
 * person has given an address, how that stands. Connected, it is a fact in System instead. Orca
 * lists no plugins on a machine that runs none (its headless server): SSH is then the only choice.
 */
function accessRow(m, ui) {
  const { install, ssh } = m
  if (ssh ? ssh.state === 'connected' : !install) return null
  const row = { role: 'group', tabindex: '-1', 'data-key': 'access' }
  if (ssh?.address) {
    const { title, body } = sshText(m)
    return h(
      'div',
      // A key not known yet is a question, not something wrong.
      { ...row, class: `fm-access${ssh.problem && !ssh.problem.key ? ' fm-access--problem' : ''}`, 'aria-label': title },
      h('div', { class: 'fm-access-head' }, iconTerminal(), h('span', { class: 'fm-access-text' }, title), sshStop(m, ui)),
      ssh.problem
        ? h('div', { class: 'fm-access-body' }, h('p', {}, body), ssh.problem.detail ? h('p', { class: 'fm-error-text' }, ssh.problem.detail) : null, ssh.problem.command ? commandBox(m, ui, ssh.problem.command) : null, sshForm(m, ui))
        : null
    )
  }
  const open = ui.accessOpen.has(m.id)
  return h(
    'div',
    { ...row, class: 'fm-access', 'aria-label': t('view.access') },
    h(
      'button',
      { type: 'button', class: 'fm-access-toggle fm-ghost', 'data-action': 'access', 'data-id': m.id, 'aria-expanded': open ? 'true' : 'false', 'aria-controls': ACCESS_ID },
      install ? iconDownload() : iconTerminal(),
      h('span', { class: 'fm-access-text' }, t('view.access')),
      iconChevron()
    ),
    // Drawn closed too (hidden), so the toggle's aria-controls names it.
    h(
      'div',
      { class: 'fm-access-body', id: ACCESS_ID, hidden: !open },
      install ? installChoice(m, ui) : null,
      ssh ? h('div', {}, install ? h('h2', {}, t('view.ssh.offer')) : null, h('p', {}, t('view.ssh.about')), sshForm(m, ui)) : null
    )
  )
}
const ACCESS_ID = 'fm-access-body'

const PLATFORM_NAMES = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }

/** How it stands, as a heading, and what to do about it where something is wrong. */
function sshText(m) {
  const { address, state, problem } = m.ssh
  if (!problem) return { title: t(`view.ssh.${state}`, { address }), body: '' }
  const title = t(`view.ssh.${problem.kind}.title`, { address })
  if (problem.key) return { title, body: t('view.ssh.host-key.compare', { name: m.name }) }
  if (problem.kind !== 'mismatch') return { title, body: t(`view.ssh.${problem.kind}.body`) }
  const say = { platform: (p) => PLATFORM_NAMES[p] ?? p, cores: String, memory: size }[problem.figure]
  return { title, body: t(`view.ssh.mismatch.${problem.figure}`, { name: m.name, there: say(problem.there), orca: say(problem.orca) }) }
}

/** The address field and Connect (Enter connects too); or a key that is not known yet, and "Trust
 *  and connect". */
function sshForm(m, ui) {
  const { busy, stopping } = ui.ssh
  const error = stopping ? '' : ui.ssh.error
  const key = m.ssh.problem?.key
  const button = (action, text, says = null) =>
    h('button', { type: 'button', class: 'fm-btn fm-ghost', 'data-action': action, 'data-id': m.id, 'aria-disabled': busy ? 'true' : null, 'aria-describedby': says }, busy && !stopping ? t('view.connecting') : text)
  return h(
    'div',
    { class: 'fm-ssh-form', 'data-key': key ? 'ssh-key' : 'ssh-form' },
    key
      ? [h('code', { id: SSH_KEY_ID }, key), button('ssh-trust', t('view.ssh.trust'), SSH_KEY_ID)]
      : [
          h(
            'label',
            {},
            t('view.ssh.address'),
            h('input', {
              type: 'text',
              class: 'fm-ssh-input',
              'data-input': 'ssh',
              placeholder: 'user@host',
              maxlength: 255,
              autocomplete: 'off',
              autocapitalize: 'off',
              spellcheck: 'false',
              'aria-invalid': error ? 'true' : null,
              'aria-describedby': error ? SSH_ERROR_ID : null
            })
          ),
          button('ssh-connect', t('view.ssh.connect'))
        ],
    error ? h('p', { class: 'fm-ssh-error', id: SSH_ERROR_ID }, error) : null
  )
}
const noSsh = () => ({ text: null, busy: false, stopping: false, error: '' })
const SSH_KEY_ID = 'fm-ssh-key'
const SSH_ERROR_ID = 'fm-ssh-error'

/** How it stands, said as it changes: on the page before it does, wherever its row is. */
function sshStatus(m, ui) {
  const { title, body } = m.ssh.address ? sshText(m) : { title: '', body: '' }
  // Not that it could not be stopped, once it has been.
  const error = ui.ssh.stopping && !m.ssh.address ? '' : ui.ssh.error
  const lines = error ? [error] : [title, body, m.ssh.problem?.command].filter(Boolean)
  return h('div', { class: 'fm-sr', role: 'status', 'aria-live': 'polite', 'data-key': 'ssh-status' }, lines.map((line) => h('p', {}, line)))
}

/** Ends reading it over SSH, or trying to; the address is forgotten, so where nothing is tried now
 *  (the machine is offline) it does not say "Cancel". And why it could not. */
function sshStop(m, ui) {
  const { busy, stopping, error } = ui.ssh
  const failed = stopping && error
  const label = { connected: 'view.ssh.disconnect', waiting: 'view.ssh.stop' }[m.ssh.state] ?? 'view.ssh.cancel'
  return [
    h('button', { type: 'button', class: 'fm-btn fm-ghost', 'data-action': 'ssh-disconnect', 'data-id': m.id, 'aria-disabled': busy ? 'true' : null, 'aria-describedby': failed ? SSH_ERROR_ID : null }, t(label)),
    failed ? h('p', { class: 'fm-ssh-error', id: SSH_ERROR_ID }, error) : null
  ]
}

/** A command to run, with a Copy button (the copy action finds it by the machine's id: its install
 *  command, what shows its SSH key, or the update command of an out-of-date one). */
function commandBox(m, ui, command) {
  const copied = (ui.copied.get(m.id) ?? 0) > Date.now()
  const failed = ui.copyFailed.has(m.id)
  return [
    h(
      'div',
      { class: 'fm-command' },
      // Short words stay whole when the command wraps (no break inside --environment); a word
      // too long for a narrow panel may still break, a path after a slash or an underscore first.
      h(
        'code',
        { 'data-command': m.id },
        command.split(' ').map((word, i) => [i > 0 ? ' ' : null, word.length <= 18 ? h('span', { class: 'fm-word' }, word) : word.split(/(?<=[/\\_])/).map((part) => [part, h('wbr')])])
      ),
      h(
        'button',
        { type: 'button', class: 'fm-copy fm-ghost', 'data-action': 'copy', 'data-id': m.id, 'aria-label': copied ? t('view.copy.copied') : t('view.copy.label') },
        copied ? t('view.copy.copied') : t('view.copy.button')
      )
    ),
    failed ? h('p', { class: 'fm-note' }, t('view.copy.failedNote')) : null,
    // Present before anything is copied, so the change is announced.
    h(
      'p',
      { class: 'fm-sr', role: 'status', 'aria-live': 'polite', 'data-key': 'copy-status' },
      copied ? t('view.copy.done') : failed ? t('view.copy.failed') : ''
    )
  ]
}

/**
 * At the top of a machine's detail when its Fleet Monitor is behind the newest one any machine runs:
 * which it runs, which is newer and where, and the command that updates it. Machines on different
 * versions read and report different things (an older one may lack activity, RAM in use, …).
 */
function versionWarning(m, ui) {
  const fm = m.fleetMonitor
  if (!fm?.outdated || !fm.newest) return null
  const runs = fm.version ? t('view.version.runs', { version: fm.version }) : t('view.version.runsOld', { first: FIRST_VERSIONED })
  const params = { runs, newestOn: fm.newestOn ?? t('view.version.anotherMachine'), newest: fm.newest }
  return h(
    'section',
    { class: 'fm-section fm-version-warn', 'aria-label': t('view.version.label'), 'data-key': 'version-warn' },
    h('h2', {}, t('view.version.title')),
    h('p', {}, t(m.local ? 'view.version.local' : 'view.version.remote', params)),
    fm.update
      ? commandBox(m, ui, fm.update)
      : h('p', { class: 'fm-note' }, t(m.local ? 'view.version.updateLocal' : 'view.version.updateRemote'))
  )
}

function factRow(f) {
  return h('div', { class: 'fm-fact' }, h('dt', {}, f.k), h('dd', {}, f.v, f.note ? h('span', { class: 'fm-fact-note' }, f.note) : null))
}

const factList = (facts) => h('dl', { class: 'fm-facts' }, facts.map(factRow))

function chipLabel(m) {
  return m.platform === 'darwin' && /apple/i.test(m.chip ?? '') ? t('view.chip') : 'CPU'
}

/** The CPU's and the GPU's temperature, in °C or, with the setting on, °F. A Windows machine's
 *  is its hottest ACPI thermal zone, which is often not the CPU's, so it says so. A GPU at rest
 *  whose sensors are off (Apple silicon) has its row, with a dash; a figure the machine does not
 *  report has none, nor does the GPU's where a GPU's own section has it. */
function tempFacts(m, fahrenheit) {
  const temp = m.temp
  if (!temp) return []
  const facts = []
  if (temp.cpuC !== null) {
    facts.push(
      temp.cpuZone
        ? { k: t('view.temp.zone'), v: temperature(temp.cpuC, fahrenheit), note: t('view.temp.zoneNote') }
        : { k: t('view.temp.cpu'), v: temperature(temp.cpuC, fahrenheit) }
    )
  }
  const inSection = m.gpu?.devices.some((gpu) => gpu.tempC !== null || gpu.off)
  if (!inSection && (temp.gpuC !== null || temp.gpuOff)) facts.push({ k: t('view.temp.gpu'), v: temperature(temp.gpuC, fahrenheit), note: temp.gpuOff ? t('view.temp.idle') : '' })
  return facts
}

function systemFacts(m, fahrenheit) {
  const facts = []
  if (m.tier === 'basic') {
    if (m.cores) facts.push({ k: t('view.fact.cores'), v: String(m.cores) })
  } else if (m.chip) facts.push({ k: chipLabel(m), v: m.chip })
  if (m.load) {
    const full = m.load.five !== null && m.load.fifteen !== null
    facts.push({ k: t('view.fact.load'), v: loads(m.load), note: full ? t('view.fact.loadFull') : t('view.fact.loadOne') })
  }
  facts.push(...tempFacts(m, fahrenheit))
  if (m.uptimeSec !== null) facts.push({ k: t('view.fact.uptime'), v: duration(m.uptimeSec) })
  if (m.orca) facts.push({ k: t('view.fact.orcaItself'), v: t('view.fact.orcaUse', { cpu: share(m.orca.cpuPct), mem: size(m.orca.memBytes) }) })
  const orca = m.orcaVersion
  if (orca) {
    facts.push({
      k: t('view.fact.orcaVersion'),
      v: orca.outdated ? h('span', { class: 'fm-version-old' }, orca.version) : orca.version,
      note: orca.outdated ? t('view.fact.orcaOutdated', { newest: orca.newest, newestOn: orca.newestOn }) : ''
    })
  }
  const fm = m.fleetMonitor
  if (fm) {
    const version = fm.version ?? (fm.legacy ? t('view.fact.olderThan', { first: FIRST_VERSIONED }) : t('view.fact.notKnown'))
    facts.push({
      k: 'Fleet Monitor',
      v: fm.outdated ? h('span', { class: 'fm-version-old' }, version) : version,
      note: fm.outdated ? t('view.fact.fmOutdated', { newest: fm.newest }) : ''
    })
  }
  return facts
}

/** What the machine is. Folded, how long it has been up, or that its Orca is out of date. */
function systemSection(m, ui, fahrenheit) {
  const facts = systemFacts(m, fahrenheit)
  if (m.ssh?.state === 'connected') facts.push({ k: t('view.fact.connection'), v: [t('view.fact.overSsh', { address: m.ssh.address }), sshStop(m, ui)] })
  if (facts.length === 0) return null
  const { orcaVersion: orca, uptimeSec } = m
  const figure = orca?.outdated
    ? h('span', { class: 'fm-version-old' }, t('view.orcaOutdatedTitle', orca))
    : uptimeSec !== null
      ? [h('span', { class: 'fm-sub' }, t('view.fact.uptime')), foldFigure(duration(uptimeSec))]
      : null
  return section(ui, { id: 'system', title: t('view.system'), figure }, () => factList(facts))
}

function offlineSection(m, ui, now) {
  const retrying = ui.retrying.has(m.id)
  const seen = m.lastSeenAt !== null
  return h(
    'section',
    { class: 'fm-section fm-offline', 'data-key': 'offline' },
    h(
      'div',
      { class: 'fm-offline-row' },
      iconOffline(),
      h(
        'div',
        { class: 'fm-offline-text' },
        h('h2', {}, t('view.offlineSection.title', { name: m.name })),
        seen
          ? since('p', {}, t('view.offlineSection.seen'), m.lastSeenAt, now)
          : h('p', {}, t('view.offlineSection.never')),
        m.error ? h('p', { class: 'fm-error-text' }, m.error) : null
      )
    ),
    h(
      'button',
      // aria-disabled, not disabled: a disabled button drops keyboard focus to the page.
      { type: 'button', class: 'fm-btn fm-ghost', 'data-action': 'retry', 'data-id': m.id, 'aria-disabled': retrying ? 'true' : null },
      retrying ? t('view.offlineSection.retrying') : t('view.offlineSection.retry')
    )
  )
}

function lastKnownFacts(m) {
  const facts = []
  if (m.lastKnown.cpuPct !== null) facts.push({ k: 'CPU', v: `${pct(m.lastKnown.cpuPct)}%` })
  if (m.lastKnown.memPct !== null) {
    const mem = memSub(m, true)
    facts.push({ k: m.mem.label, v: mem ? `${pct(m.lastKnown.memPct)}% · ${mem}` : `${pct(m.lastKnown.memPct)}%` })
  }
  if (m.chip) facts.push({ k: chipLabel(m), v: m.chip })
  if (m.orcaVersion) facts.push({ k: t('view.fact.orcaVersion'), v: m.orcaVersion.version })
  return facts
}

/** The Activity tab's sections. */
function activitySections(m, { tiles, processes }, ui, now, list) {
  const parts = [
    tiles.network ? networkPart(tiles.network) : null,
    tiles.disk ? diskPart(tiles.disk) : null,
    tiles.battery ? batteryPart(tiles.battery) : null,
    processes
      ? processesPart(processes, {
          ...list,
          open: ui.openKey,
          machineName: m.name,
          announce: ui.announce,
          since: (tagName, props, template, at) => since(tagName, props, template, at, now)
        })
      : null
  ]
  return parts.filter(Boolean).map((part) => section(ui, part, part.body))
}

/**
 * A machine's page. The same order on every machine: what is wrong, then the sections, in the
 * person's order (reorder.mjs) or their usual one: CPU, memory and disk, then what the machine is,
 * then the lists that grow with it (GPUs, workspaces).
 */
function detail(m, ui, now, act, list, fleet) {
  const tab = act?.tabs ? ui.tab : 'overview'
  const lost = m.lost ? lostSection(m, now) : null
  const access = accessRow(m, ui)
  const outdated = versionWarning(m, ui)
  // Why part of the Activity tab is missing (a Windows machine whose PowerShell cannot run the reader).
  const notice = act?.notice ? h('p', { class: 'fm-notice', 'data-key': 'activity-notice' }, act.notice) : null
  const order = sectionOrder(ui, m, tab)
  const place = (node) => order.indexOf(cardId(node))
  const inPlace = (nodes) => nodes.filter(Boolean).sort((a, b) => place(a) - place(b))
  let sections
  if (tab === 'activity') sections = [access, outdated, ...inPlace(activitySections(m, act, ui, now, list)), notice]
  else if (m.status === 'connecting') {
    sections = [h('section', { class: 'fm-section fm-skel', 'aria-label': t('view.connectingLabel'), 'data-key': 'waiting' }, skeletonMetrics())]
  } else if (!m.online) {
    const facts = lastKnownFacts(m)
    const known = t('view.lastKnown')
    sections = [
      access,
      lost,
      offlineSection(m, ui, now),
      facts.length > 0 ? h('section', { class: 'fm-section', 'aria-label': known, 'data-key': 'last-known' }, h('h2', {}, known), factList(facts)) : null
    ]
  } else {
    sections = [
      access,
      lost,
      outdated,
      ...inPlace([
        cpuSection(m, ui, now),
        memorySection(m, ui, now, act?.suggest ?? null),
        fleet.diskSpace ? diskSection(m, ui) : null,
        systemSection(m, ui, fleet.fahrenheit),
        ...gpuSections(m, ui, now, fleet.fahrenheit),
        m.workspaces.length > 0 ? workspacesSection(m, ui) : null
      ]),
      notice
    ]
  }
  const panel = act?.tabs ? { role: 'tabpanel', id: TAB_PANEL_ID, 'aria-labelledby': TAB_IDS[tab] } : {}
  const layout = tab === 'activity' ? 'fm-sections fm-sections--rows' : 'fm-sections'
  return [
    detailHeader(m, now, act, tab),
    reasonsLine(m),
    h('div', { class: layout, 'data-key': `sections:${m.id}`, ...panel }, sections, m.ssh ? sshStatus(m, ui) : null),
    orderStatus(ui)
  ].filter(Boolean)
}

// --- mounting ----------------------------------------------------------------------------------

/** A field, where a typed "/" is text rather than the search shortcut. */
function isField(node) {
  return node instanceof Element && (['INPUT', 'SELECT', 'TEXTAREA'].includes(node.tagName) || node.isContentEditable === true)
}

/** How long after typing stops the live region says how many processes match. */
const ANNOUNCE_MS = 500
const TAB_ORDER = ['overview', 'activity']

/**
 * Draws the panel into `root` and keeps it current. `binding` is createFleetBinding(...); a
 * machine's process list is watched through `binding.watchProcesses` only while that machine's
 * Activity tab is on screen.
 * Other options are test seams: `now`, `setInterval`, `clearInterval`, `setTimeout`.
 */
export function mountFleetView(
  root,
  {
    binding,
    now = () => Date.now(),
    setInterval: every = setInterval,
    clearInterval: stop = clearInterval,
    setTimeout: later = setTimeout,
    openExternal = null,
    frame = typeof globalThis.requestAnimationFrame === 'function' ? (fn) => globalThis.requestAnimationFrame(fn) : null,
    clock = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now()),
    reducedMotion = () => typeof globalThis.matchMedia !== 'function' || globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches,
    orders: orderStores = createOrderStores(),
    folds: foldStore = createFoldStore()
  } = {}
) {
  const doc = root.ownerDocument
  const motionOn = () => !reducedMotion()
  const hidden = () => doc.visibilityState === 'hidden'
  const charts = createCharts({ frame, clock, motion: motionOn, hidden })
  const motion = createMotion({ frame, clock, motion: motionOn, hidden })
  /** The screen last drawn: rows slide only within one screen. */
  let screen = null
  /** Counts changes of screen, so each knows whether it is still the newest. */
  let navSeq = 0
  const ui = {
    canOpenExternal: typeof openExternal === 'function',
    /** The binding can ask the worker to star; whether this computer can is the fleet's `canStar`. */
    canStar: typeof binding?.star === 'function',
    /** 'idle', then 'busy' while the worker tries, then 'done' or 'failed'. */
    star: 'idle',
    nav: { view: 'overview', id: null },
    pairOpen: false,
    /** The machines whose row for full readings is open. */
    accessOpen: new Set(),
    copied: new Map(),
    copyFailed: new Set(),
    retrying: new Set(),
    /** The SSH address being typed (null until it is), whether the worker is keeping one or
     *  (`stopping`) forgetting it, and why it could not. */
    ssh: noSsh(),
    overviewScroll: 0,
    // A machine's detail: its tab and its Processes card. All of it is forgotten when the machine
    // is left, so every machine opens on Overview with the list sorted by CPU.
    tab: 'overview',
    sort: 'cpu',
    sortShown: 'cpu',
    query: '',
    showAll: false,
    /** The open row's key; one at a time. */
    openKey: null,
    /** The row holding the list's one tab stop. */
    rowFocus: null,
    /** The list's last order, as keys: kept while a row is open or focus is inside the list. */
    held: null,
    matches: 0,
    announce: '',
    /** Machine id → the newest answer binding.watchProcesses gave for it. */
    lists: new Map(),
    /** The process list being watched: { id, stop }, or null. */
    watch: null,
    /** The orders as kept, each empty until something in it is first moved: of the overview's cards
     *  by machine id, and of the sections on a machine's two tabs, for every machine. */
    orders: Object.fromEntries(Object.entries(orderStores).map(([list, store]) => [list, store.load() ?? []])),
    /** The folded sections of a machine's page, on every machine: "cpu", "gpu:2", "network", … */
    folded: foldStore.load() ?? [],
    /** A card or a section being dragged: { id, from, order }, the order when it lifted and as it stands. */
    drag: null,
    /** Where the last one moved went, said once. */
    orderSpoken: ''
  }
  /** Drags the cards and the sections; made before the first draw, which it follows. */
  let cardDrag = null
  let announceToken = 0
  let view = binding.current()
  /** This frame's clock moved onto the worker's, which history and "last seen" times use. */
  const workerNow = () => now() + (Number.isFinite(view?.clockOffsetMs) ? view.clockOffsetMs : 0)
  let fleet = toFleet(view, workerNow())

  /**
   * Opens the project's page; resolves false when Orca would not. Orca opens a page only within a
   * few seconds of a press in this frame, and asks the person before a host the first time (their
   * "no" is an answer, not a failure).
   */
  function openRepository() {
    if (typeof openExternal !== 'function') return Promise.resolve(false)
    try {
      return Promise.resolve(openExternal(REPOSITORY_URL)).then(
        (answer) => !(answer && answer.opened === false && answer.reason !== 'cancelled'),
        () => false
      )
    } catch {
      // Not offered after all: nothing to open.
      return Promise.resolve(false)
    }
  }

  function resetActivity() {
    Object.assign(ui, { tab: 'overview', sort: 'cpu', sortShown: 'cpu', query: '', showAll: false, openKey: null, rowFocus: null, held: null, matches: 0, announce: '', ssh: noSsh() })
    ui.lists = new Map()
    announceToken += 1
  }

  /** The order holds still while a row is open or focus is inside the list. */
  function listHeld() {
    if (ui.openKey !== null) return true
    const list = root.querySelector('.fm-procs')
    const active = doc.activeElement
    return Boolean(list && active && list.contains(active))
  }

  /** The rows to draw (ordered, searched, cut), how many matched, and which row is the tab stop. */
  function arrange(p) {
    if (p.state !== 'ready') return { shown: [], matches: 0, tabStop: null }
    const ordered = arrangeRows(p.rows, p.sort, ui.held && listHeld() ? ui.held : null)
    ui.held = ordered.map((r) => r.key)
    const matched = matchRows(ordered, p.query)
    const shown = ui.showAll ? matched : matched.slice(0, FIRST_ROWS)
    const keys = new Set(shown.map((r) => r.key))
    if (ui.openKey !== null && !keys.has(ui.openKey)) ui.openKey = null
    ui.matches = matched.length
    const tabStop = [ui.rowFocus, ui.openKey].find((k) => k !== null && keys.has(k)) ?? shown[0]?.key ?? null
    return { shown, matches: matched.length, tabStop }
  }

  let drawing = false
  let redraw = false
  /** `moving`: the draw moves a card or a section, so they slide there. */
  function draw({ moving = false } = {}) {
    drawing = true
    try {
      drawOnce(moving)
    } finally {
      drawing = false
    }
    if (redraw) {
      redraw = false
      draw()
    }
  }

  function drawOnce(moving) {
    const workerAt = workerNow()
    fleet = toFleet(view, workerAt)
    if (ui.nav.view === 'detail' && fleet.state === 'live' && !fleet.machines.some((m) => m.id === ui.nav.id)) {
      ui.nav = { view: 'overview', id: null }
      resetActivity()
    }
    const machine = ui.nav.view === 'detail' ? fleet.machines.find((m) => m.id === ui.nav.id) : null
    let act = null
    let list = null
    if (machine) {
      act = toActivityModel({ machine, list: ui.lists.get(machine.id), ui: { sort: ui.sort, query: ui.query }, now: workerAt })
      if (!act.tabs) ui.tab = 'overview'
      if (ui.tab === 'activity' && act.processes) {
        ui.sortShown = act.processes.sort
        list = arrange(act.processes)
      }
    }
    const next = machine ? `detail:${machine.id}:${act?.tabs ? ui.tab : 'overview'}` : 'overview'
    const same = next === screen
    screen = next
    if (same) motion.measure(root, { moving })
    root.dataset.screen = machine ? 'detail' : 'overview'
    const place = same ? doc.activeElement?.closest?.('.fm-access, .fm-section') : null
    morphChildren(root, machine ? detail(machine, ui, workerAt, act, list, fleet) : overview(fleet, ui, workerAt))
    if (place && doc.activeElement === doc.body && doc.hasFocus()) {
      // The button that was pressed is gone. Focus stays in its row or section, or goes to the first
      // thing on the page where that went too: never to a button that undoes what was pressed.
      const near = place.isConnected ? (place.querySelector('[data-action="fold"]') ?? place) : root.querySelector('[data-action="retry"], [role="tab"][aria-selected="true"], [data-action="fold"]')
      near?.focus()
    }
    charts.sync(root)
    motion.settle(root, { moved: same })
    syncFields(machine)
    watch(machine, act)
    cardDrag?.sync()
  }

  /**
   * Changes screen (`update` draws the new one), sliding the old one out and the new one in where
   * the browser can (view transitions) and motion is welcome; `after` runs once the new screen is
   * in the page: scrolling and focus must wait for it. Without, it all happens at once.
   */
  function changeScreen(direction, update, after, animate = true) {
    const start = typeof doc.startViewTransition === 'function' && animate && motionOn() && !hidden()
    if (!start) {
      update()
      after()
      return
    }
    const html = doc.documentElement
    html.dataset.fmNav = direction
    // Only the newest change of screen owns the direction: an earlier one finishing late (it was
    // cut short by this one) must not clear it.
    const mine = (navSeq += 1)
    const clean = () => {
      if (navSeq === mine) delete html.dataset.fmNav
    }
    try {
      const transition = doc.startViewTransition(update)
      transition.updateCallbackDone.then(after, after)
      // A transition skipped by the next one (a quick back and forth) rejects these: nothing to do.
      transition.ready?.catch?.(() => {})
      transition.finished.then(clean, clean)
    } catch {
      // Refused (another transition, a hidden frame): change at once.
      delete html.dataset.fmNav
      update()
      after()
    }
  }

  /** Morphing sets attributes only: what a field holds is a property of it. */
  function syncFields(machine) {
    const address = root.querySelector('[data-input="ssh"]')
    const text = ui.ssh.text ?? machine?.ssh?.address ?? machine?.ssh?.suggested ?? ''
    if (address && address.value !== text) address.value = text
    const input = root.querySelector('[data-input="search"]')
    if (input && input.value !== ui.query) input.value = ui.query
    const select = root.querySelector('[data-input="sort"]')
    if (select && select.value !== ui.sortShown) select.value = ui.sortShown
  }

  /** Watches the shown machine's process list while its Activity tab is on screen (the binding
   *  asks for it on its own beat, never while the panel is hidden); stops when the tab hides or
   *  the machine changes. */
  function watch(machine, act) {
    const id = machine && ui.tab === 'activity' && act?.processes && typeof binding.watchProcesses === 'function' ? machine.id : null
    if (ui.watch?.id === id) return
    if (ui.watch) {
      // A list from before is not shown as current when the tab comes back: it loads again.
      ui.watch.stop()
      ui.lists.delete(ui.watch.id)
    }
    ui.watch = null
    if (id === null) return
    const run = { id, stop: () => {} }
    ui.watch = run
    run.stop = binding.watchProcesses(id, (answer) => {
      if (ui.watch !== run) return
      ui.lists.set(id, answer)
      if (drawing) redraw = true
      else draw()
    })
  }

  function focusSoon(selector) {
    const node = root.querySelector(selector)
    if (node instanceof HTMLElement) node.focus({ preventScroll: true })
  }

  /** Before a change of screen or tab: a drag is called off, and the last move is no longer said. */
  function endMoving() {
    cardDrag?.cancel()
    ui.orderSpoken = ''
  }

  /** `moveFocus` is for a person's click or key: focus follows to the new screen's control, and the
   *  screens slide. A call from code (the preview) changes at once. */
  function open(id, moveFocus = true) {
    endMoving()
    ui.overviewScroll = window.scrollY
    ui.nav = { view: 'detail', id }
    resetActivity()
    changeScreen(
      'forward',
      draw,
      () => {
        window.scrollTo(0, 0)
        if (moveFocus) focusSoon('[data-action="back"]')
      },
      moveFocus
    )
  }

  function back(moveFocus = true) {
    const id = ui.nav.id
    endMoving()
    ui.nav = { view: 'overview', id: null }
    resetActivity()
    const scroll = ui.overviewScroll
    changeScreen(
      'back',
      draw,
      () => {
        window.scrollTo(0, scroll)
        if (id && moveFocus) focusSoon(`[data-action="open"][data-id="${CSS.escape(id)}"]`)
      },
      moveFocus
    )
  }

  /** Overview or Activity. Switching keeps the header, scrolls to the top and closes an open row. */
  function selectTab(tab, moveFocus = false, animate = true) {
    const focus = () => {
      if (moveFocus) focusSoon(`#${TAB_IDS[ui.tab]}`)
    }
    if (ui.tab === tab) {
      focus()
      return
    }
    const direction = TAB_ORDER.indexOf(tab) > TAB_ORDER.indexOf(ui.tab) ? 'forward' : 'back'
    endMoving()
    ui.tab = tab
    ui.openKey = null
    ui.rowFocus = null
    ui.held = null
    ui.announce = ''
    changeScreen(
      direction,
      draw,
      () => {
        window.scrollTo(0, 0)
        focus()
      },
      animate
    )
  }

  function clearSearch(focusField) {
    ui.query = ''
    ui.announce = ''
    announceToken += 1
    draw()
    if (focusField) focusSoon('[data-input="search"]')
  }

  function copy(id) {
    const m = fleet.machines.find((x) => x.id === id)
    // A basic machine's install command, what shows its SSH key, or an out-of-date one's update
    // command: never two of them.
    const command = m?.install?.command ?? m?.ssh?.problem?.command ?? (m?.fleetMonitor?.outdated ? m.fleetMonitor.update : null)
    if (!command) return
    if (copyText(command)) {
      ui.copyFailed.delete(id)
      ui.copied.set(id, Date.now() + COPIED_MS)
      draw()
      later(draw, COPIED_MS + 50)
    } else {
      ui.copyFailed.add(id)
      draw()
      const code = root.querySelector(`[data-command="${CSS.escape(id)}"]`)
      if (code) selectText(code)
    }
  }

  function retry(id) {
    if (ui.retrying.has(id)) return
    ui.retrying.add(id)
    draw()
    void binding.retry(id).finally(() =>
      later(() => {
        ui.retrying.delete(id)
        draw()
      }, RETRY_SETTLE_MS)
    )
  }

  /** "Connect" at an address, for "Trust and connect" with the key that was shown; or "Disconnect"
   *  (null): the row is drawn anew once the worker has it. */
  function readOverSsh(id, address, trust) {
    const stopping = address === null
    const mine = (ui.ssh = { ...ui.ssh, busy: true, stopping, error: '' })
    draw()
    void (address === '' ? Promise.resolve(false) : binding.ssh(id, address ?? '', trust)).then(async (kept) => {
      if (kept) await binding.refresh()
      if (ui.ssh !== mine) return
      ui.ssh = kept ? noSsh() : { ...mine, busy: false, error: t(stopping ? 'view.ssh.notStopped' : kept === null ? 'view.ssh.notKept' : 'view.ssh.invalid') }
      draw()
      if (!kept && !stopping) focusSoon('[data-input="ssh"], [data-action="ssh-trust"]')
    })
  }

  // What takes the focus is scrolled clear of the header, which stays at the top (style.css), however
  // tall that is now.
  const headerWatch = typeof globalThis.ResizeObserver !== 'function' ? null : new globalThis.ResizeObserver(() => doc.documentElement.style.setProperty('--fm-top', `${root.querySelector('.fm-top')?.offsetHeight ?? 0}px`))
  headerWatch?.observe(root)

  /** The ids on screen, in their order. */
  const shownIds = () => cardsIn(root).map(cardId)

  /** Keeps `ids` as the order of what is on screen (the machines' cards, or a tab's sections), `id`
   *  the one that moved; said for screen readers: "Build Box, place 2 of 5". */
  function keepOrder(id, ids) {
    const machine = fleet.machines.find((m) => m.id === ui.nav.id)
    const list = machine ? ui.tab : 'machines'
    ui.orders[list] = machine ? sectionOrder(ui, machine, list, { id, order: ids }) : mergeOrder(ids, ui.orders.machines)
    orderStores[list].save(ui.orders[list])
    const name = cardsIn(root).find((c) => cardId(c) === id)?.querySelector('.fm-name, .fm-fold-title')?.textContent
    ui.orderSpoken = t('view.place', { name, place: ids.indexOf(id) + 1, total: ids.length })
  }

  /** A draw that moves cards, with the page held where it was: Chromium scrolls it when a focused
   *  card is moved (the CSS turns its scroll anchoring off in the grid too). */
  function drawInPlace() {
    const y = window.scrollY
    draw({ moving: true })
    if (window.scrollY !== y) window.scrollTo(0, y)
  }

  /** Alt and an arrow key on `grip` (a card, or a section's heading): one place earlier (up, left)
   *  or later (down, right). */
  function moveCard(grip, by) {
    const card = grip.closest('[data-move]')
    const id = cardId(card)
    const ids = shownIds()
    const to = ids.indexOf(id) + by
    if (to < 0 || to >= ids.length) return
    keepOrder(id, moved(ids, id, to))
    drawInPlace()
    // Moving a node can drop the focus held in it: it stays on the card, which stays in view.
    grip.focus({ preventScroll: true })
    revealCard(root, card)
  }

  cardDrag = createCardDrag({
    root,
    doc,
    later,
    frame,
    motion: () => motionOn() && !hidden(),
    canDrag: () => fleet.state === 'live' && shownIds().length > 1,
    begin(id) {
      const ids = shownIds()
      ui.drag = { id, from: ids, order: ids }
      drawInPlace()
    },
    move(ids) {
      if (!ui.drag) return
      ui.drag.order = ids
      drawInPlace()
    },
    end(commit) {
      const drag = ui.drag
      ui.drag = null
      // Kept only when it changed: a card put back where it was leaves the order as it was. As the
      // cards now stand: one may have come or gone meanwhile.
      if (commit && drag && drag.order.join('\n') !== drag.from.join('\n')) keepOrder(drag.id, shownIds())
      // Called off from inside a draw (its card is gone): drawn again once that one is done.
      if (drawing) redraw = true
      else drawInPlace()
    }
  })

  // Another Fleet Monitor panel (another window) moved a card or a section, or folded one.
  const stopOrderWatches = Object.entries(orderStores).map(
    ([list, store]) =>
      store.onChange?.(() => {
        ui.orders[list] = store.load() ?? []
        if (!ui.drag) draw()
      }) ?? (() => {})
  )
  const stopFoldWatch =
    foldStore.onChange?.(() => {
      ui.folded = foldStore.load() ?? []
      if (!ui.drag) draw()
    }) ?? (() => {})

  root.addEventListener('click', (event) => {
    // The release that ends a drag is not a press of the card.
    if (cardDrag.consumeClick(event)) return
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null
    if (!target || !root.contains(target) || target.hasAttribute('disabled') || target.getAttribute('aria-disabled') === 'true') return
    const id = target.getAttribute('data-id') ?? ''
    switch (target.getAttribute('data-action')) {
      case 'open':
        open(id)
        break
      case 'back':
        back()
        break
      case 'tab':
        if (TAB_ORDER.includes(target.getAttribute('data-tab'))) selectTab(target.getAttribute('data-tab'))
        break
      case 'proc':
        ui.openKey = ui.openKey === id ? null : id
        ui.rowFocus = id
        draw()
        break
      case 'clear-search':
        clearSearch(true)
        break
      case 'show-all':
        ui.showAll = true
        draw()
        break
      case 'show-fewer':
        // Back to the first rows; a row open or focused further down goes with the rest (arrange).
        ui.showAll = false
        draw()
        break
      case 'pair':
        ui.pairOpen = !ui.pairOpen
        draw()
        break
      case 'fold':
        ui.folded = ui.folded.includes(id) ? ui.folded.filter((x) => x !== id) : [...ui.folded, id]
        foldStore.save(ui.folded)
        draw()
        break
      case 'access':
        if (!ui.accessOpen.delete(id)) ui.accessOpen.add(id)
        draw()
        break
      case 'copy':
        copy(id)
        break
      case 'retry':
        retry(id)
        break
      case 'ssh-connect':
        readOverSsh(id, String(root.querySelector('[data-input="ssh"]')?.value ?? '').trim())
        break
      case 'ssh-trust': {
        const { address, problem } = fleet.machines.find((m) => m.id === id)?.ssh ?? {}
        if (problem?.key) readOverSsh(id, address, problem.key)
        break
      }
      case 'ssh-disconnect':
        readOverSsh(id, null)
        break
      case 'reload':
        void binding.refresh()
        break
      case 'star':
        // With the GitHub CLI on this computer, the worker stars the project for the person.
        if (ui.canStar && ui.star === 'idle' && fleet.canStar === true) {
          ui.star = 'busy'
          draw()
          void Promise.resolve()
            .then(() => binding.star())
            .catch(() => false)
            .then((starred) => {
              if (starred === true) return 'done'
              // Could not star from here: the page instead, at once. Orca opens it only while the
              // press is still fresh; past that, the link below offers it for a press of its own.
              return openRepository().then((opened) => (opened ? 'idle' : 'failed'))
            })
            .then((state) => {
              ui.star = state
              draw()
            })
          break
        }
        void openRepository()
        break
      case 'star-open':
        void openRepository().then((opened) => {
          if (!opened) return
          ui.star = 'idle'
          draw()
        })
        break
    }
  })

  // Search as typed; the live region says how many match once typing stops.
  root.addEventListener('input', (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (target?.getAttribute('data-input') === 'ssh') ui.ssh.text = String(target.value ?? '')
    if (target?.getAttribute('data-input') !== 'search') return
    ui.query = String(target.value ?? '')
    draw()
    const token = ++announceToken
    later(() => {
      if (token !== announceToken) return
      ui.announce = ui.query.trim() ? matchesSpoken(ui.matches, ui.query) : ''
      draw()
    }, ANNOUNCE_MS)
  })

  root.addEventListener('change', (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (target?.getAttribute('data-input') !== 'sort') return
    const sort = String(target.value ?? '')
    if (!SORT_SPOKEN[sort]) return
    ui.sort = sort
    // A sort a person chose applies at once, held order or not.
    ui.held = null
    ui.announce = SORT_SPOKEN[sort]
    draw()
  })

  // The list's one tab stop follows focus (roving tabindex).
  root.addEventListener('focusin', (event) => {
    const row = event.target instanceof Element ? event.target.closest('.fm-proc-row') : null
    const key = row?.getAttribute('data-id') ?? null
    if (key !== null && key !== ui.rowFocus) {
      ui.rowFocus = key
      draw()
    }
  })

  function onTabKey(target, event) {
    const at = TAB_ORDER.indexOf(target.getAttribute('data-tab') ?? '')
    const next = { ArrowRight: TAB_ORDER[(at + 1) % 2], ArrowLeft: TAB_ORDER[(at + 1) % 2], Home: 'overview', End: 'activity' }[event.key]
    if (!next || at < 0) return
    event.preventDefault?.()
    selectTab(next, true)
  }

  function onRowKey(target, event) {
    const rows = [...root.querySelectorAll('.fm-procs .fm-proc-row')]
    const at = rows.indexOf(target)
    if (at < 0) return
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[event.key]
    if (to === undefined) return
    event.preventDefault?.()
    const row = rows[Math.max(0, Math.min(rows.length - 1, to))]
    ui.rowFocus = row.getAttribute('data-id')
    draw()
    row.focus({ preventScroll: false })
  }

  /** Esc, innermost first: clear the search, else close the open row, else go back. */
  function onEscape(event) {
    if (ui.nav.view === 'detail') {
      const listOpen = ui.tab === 'activity' && !ui.folded.includes('processes')
      if (listOpen && ui.query) {
        event.preventDefault?.()
        const active = doc.activeElement
        clearSearch(active instanceof Element && active.getAttribute('data-input') === 'search')
        return
      }
      if (listOpen && ui.openKey !== null) {
        const key = ui.openKey
        ui.openKey = null
        draw()
        focusSoon(`.fm-proc-row[data-id="${CSS.escape(key)}"]`)
        return
      }
      back()
    } else if (ui.pairOpen) {
      ui.pairOpen = false
      draw()
      focusSoon('[data-action="pair"]')
    }
  }

  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      // A drag first: Escape puts the card back where it was.
      if (cardDrag.cancel()) {
        event.preventDefault?.()
        return
      }
      onEscape(event)
      return
    }
    const target = event.target instanceof Element && root.contains(event.target) ? event.target : null
    const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key]
    if (by && target?.closest('[data-grip]') && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !cardDrag.dragging()) {
      event.preventDefault?.()
      moveCard(target, by)
      return
    }
    if (ui.nav.view !== 'detail') return
    if (event.key === '/' && ui.tab === 'activity' && !isField(doc.activeElement) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const field = root.querySelector('[data-input="search"]')
      if (field instanceof HTMLElement) {
        event.preventDefault?.()
        field.focus()
      }
      return
    }
    if (event.key === 'Enter' && target?.getAttribute('data-input') === 'ssh') root.querySelector('[data-action="ssh-connect"]')?.click()
    else if (target?.getAttribute('role') === 'tab') onTabKey(target, event)
    else if (target?.matches('.fm-proc-row')) onRowKey(target, event)
  })

  // "Updated 4s ago" and friends move every second without redrawing the rest.
  const ticker = every(() => {
    if (doc.visibilityState === 'hidden') return
    const workerAt = workerNow()
    for (const node of root.querySelectorAll('[data-since]')) {
      const at = Number(node.getAttribute('data-since'))
      const text = fillAgo(node.getAttribute('data-template') ?? '{ago}', at, workerAt)
      if (node.textContent !== text) node.textContent = text
    }
  }, 1_000)

  const unsubscribe = binding.subscribe((next) => {
    view = next
    draw()
  })

  return {
    /** For tests and the preview: the model last drawn. */
    model: () => fleet,
    /** Draws everything again: after the language changes (i18n.mjs setLanguage). */
    redraw: () => draw(),
    /** Shows one machine's detail, or the overview with no id, without moving focus. */
    show: (id) => (id ? open(id, false) : back(false)),
    /** For the preview: shows a tab of the machine on screen, without moving focus. */
    showTab: (tab) => selectTab(tab, false, false),
    dispose() {
      stop(ticker)
      headerWatch?.disconnect()
      ui.watch?.stop()
      ui.watch = null
      cardDrag.dispose()
      for (const stopWatch of stopOrderWatches) stopWatch()
      stopFoldWatch()
      unsubscribe()
    }
  }
}
