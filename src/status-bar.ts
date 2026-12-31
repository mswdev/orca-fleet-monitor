// The one status bar item: the machine that most needs attention. A machine that stopped answering
// while its memory was elevated (`lost`) comes first: it may have run out of memory.
import { gbText, isMeasuredCpu, rank, worstMachine } from './health.ts'
import { lostLevel } from './merge.ts'
import type { MachineState } from './model.ts'
import { joinReasons, t } from '../panel/i18n.mjs'

export const STATUS_BAR_ID = 'fleet'
/** The most characters Orca takes: with either one longer it refuses the update, and the item stays
 *  as it was. */
const TEXT_MAX = 64
const TOOLTIP_MAX = 256

export type StatusBarView = {
  text: string
  icon: 'gauge'
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  tooltip: string
}

export type StatusBarOptions = {
  /** Background monitoring is off and no panel is open: paired machines are not being read, so
   *  their last readings would be stale. Only this computer is summed up. */
  remotesPaused?: boolean
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const pct = (value: number | null | undefined): string => (value === null || value === undefined ? '–' : `${Math.round(value)}%`)

function cpuText(m: MachineState): string {
  if (isMeasuredCpu(m.cpu.source)) return t('status.cpu', { pct: pct(m.cpu.percent) })
  if (m.cpu.source === 'load') return m.cpu.percent === null ? t('status.cpu', { pct: '–' }) : t('status.cpuEstimate', { pct: pct(m.cpu.percent) })
  return t('status.cpu', { pct: '–' })
}

/** Memory as the panel names it: RAM in use for a Mac's own reading, memory pressure for Orca's
 *  reading of a Mac (never "used"), and Orca's figure as before elsewhere. */
function memoryText(m: MachineState): string {
  if (m.memory?.kind === 'unavailable') return t('status.memUnavailable')
  const memory = m.memory && m.memory.reliable ? m.memory : null
  if (!memory) return t('status.mem', { pct: '–' })
  if (memory.kind === 'used') {
    const mac = memory.mac ?? null
    let text = t('status.ramUsed', { pct: pct(memory.percent), used: gbText(memory.used), total: gbText(memory.total) })
    if (mac?.swapUsed) text += t('status.swap', { gb: gbText(mac.swapUsed) })
    if (mac?.pressure === 'warning' || mac?.pressure === 'critical') text += t('status.pressureLevel', { level: t(`pressure.${mac.pressure}`) })
    return text
  }
  if (memory.kind === 'pressure') return t('status.pressure', { pct: pct(memory.percent) })
  return t('status.mem', { pct: pct(memory.percent) })
}

/** "stopped answering" or "readings stopped", for a lost machine. */
function lostWords(m: MachineState): string {
  return m.lost?.how === 'stale' ? t('lost.stale') : t('lost.gone')
}

/** The lost machine to name, if any: the one whose last level was worst, then the latest. */
function worstLost(machines: readonly MachineState[]): MachineState | null {
  let worst: MachineState | null = null
  for (const m of machines) {
    if (!m.lost) continue
    if (!worst || rank(lostLevel(m.lost)) > rank(lostLevel(worst.lost!)) || (rank(lostLevel(m.lost)) === rank(lostLevel(worst.lost!)) && m.lost.since > worst.lost!.since)) worst = m
  }
  return worst
}

/** The level and, when it is not ok, why. */
function levelText(m: MachineState): string {
  const why = m.health.level !== 'ok' && m.health.level !== 'unknown' ? m.health.reasons.filter(Boolean) : []
  const level = t(`level.${m.health.level}`)
  return why.length > 0 ? t('status.levelWhy', { level, why: joinReasons(why) }) : level
}

/** How the status bar names the machine: with what is wrong, where memory or a disk alone sets its
 *  level. */
function namedKey(m: MachineState): string {
  const { level, cpu, memory, disk } = m.health
  if (cpu === level || (memory === level && disk === level)) return 'status.named'
  return memory === level ? 'status.namedMemory' : disk === level ? 'status.namedDisk' : 'status.named'
}

/** How much a machine needs attention: by its level, a lost one before others at the same; then offline. */
const attention = (m: MachineState): number => (m.lost ? rank(lostLevel(m.lost)) + 0.5 : m.online ? rank(m.health.level) : 0.5)

/** `lines` as far as they fit, and how many more there are ("+2"), then `note`. The first is always
 *  there, cut short if it must be. */
function tooltipOf(lines: readonly string[], note: string[]): string {
  const text = (shown: readonly string[]): string => ['Fleet Monitor', ...shown, ...(shown.length < lines.length ? [`+${lines.length - shown.length}`] : []), ...note].join('\n')
  let shown = lines
  while (shown.length > 1 && text(shown).length > TOOLTIP_MAX) shown = shown.slice(0, -1)
  const over = text(shown).length - TOOLTIP_MAX
  return text(over > 0 ? shown.map((line) => clip(line, line.length - over)) : shown)
}

export function statusBarView(all: readonly MachineState[], options: StatusBarOptions = {}): StatusBarView {
  const machines = options.remotesPaused ? all.filter((m) => m.kind === 'local') : all
  const online = machines.filter((m) => m.online)
  const offline = machines.filter((m) => m.kind === 'remote' && m.status === 'offline')
  const worst = worstMachine(machines)
  const level = worst?.health.level ?? 'unknown'
  const lost = worstLost(machines)
  let text: string
  let tone: StatusBarView['tone']
  let named: MachineState | null = null
  /** The one the text is about: the tooltip starts with it. */
  let first: MachineState | null = null
  if (lost && (!worst || worst.lost || rank(lostLevel(lost.lost!)) >= rank(level))) {
    named = lost
    first = lost
    text = t('status.named', { name: clip(lost.name, 24), what: lostWords(lost) })
    tone = 'danger'
  } else if (worst && rank(level) > rank('ok')) {
    first = worst
    text = t(namedKey(worst), { name: clip(worst.name, 24), what: t(`level.${level}`) })
    tone = level === 'critical' ? 'danger' : level === 'strained' ? 'warning' : 'accent'
  } else {
    text = t('status.allOk', { count: online.length })
    tone = 'neutral'
  }
  const otherOffline = offline.filter((m) => m !== named).length
  if (otherOffline > 0) {
    text += t(named ? 'status.moreOffline' : 'status.offline', { count: otherOffline })
    if (tone === 'neutral' || tone === 'accent') tone = 'warning'
  }
  const lines = [...machines].sort((a, b) => Number(b === first) - Number(a === first) || attention(b) - attention(a)).map((m) => {
    const name = clip(m.name, 64)
    if (m.lost) {
      const now = m.online ? t('status.lineNow', { cpu: cpuText(m), mem: memoryText(m) }) : ''
      return t('status.lineLost', { name, what: lostWords(m), summary: m.lost.summary, now })
    }
    if (!m.online) return t('status.lineState', { name, state: t(`state.${m.status}`) })
    return t('status.line', { name, level: levelText(m), cpu: cpuText(m), mem: memoryText(m) })
  })
  const paused = all.length > machines.length
  return { text: clip(text, TEXT_MAX), icon: 'gauge', tone, tooltip: tooltipOf(lines, paused ? [t('status.paused')] : []) }
}
