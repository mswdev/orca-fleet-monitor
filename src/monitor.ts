// Wires the pieces together inside a worker. Everything that touches the outside world comes in
// through `MonitorDeps`, so tests run the real wiring with a fake CLI and a fake clock.
import type { OrcaWorkerApi } from 'orca/worker'
import { MemoryAlerts, type AlertNotice } from './alerts.ts'
import { PanelBridge } from './bridge.ts'
import { localAnswer, remoteAnswer, unavailableAnswer } from './process-answer.ts'
import { largestProcess, type ProcessTable } from './processes.ts'
import { Readings, type ProcessSource, type SampleSource } from './readings.ts'
import type { StarSource } from './star.ts'
import type { TopProcess } from './model.ts'
import { cliLauncherName, type CliResolution, type CommandRunner } from './cli.ts'
import { SshLinks, type SshDeps } from './ssh.ts'
import type { CliInfo } from './model.ts'
import { openOwnPanel, pluginKeyFromPath, SHOW_COMMAND_ID } from './open-panel.ts'
import { isPluginKey, isSshAddress, oneLine } from './bounds.ts'
import { FleetPoller, LOCAL_ID } from './poller.ts'
import { readSettings, SSH_SETTING, type FleetSettings } from './settings.ts'
import { WorkerLanguage } from './language.ts'
import { STATUS_BAR_ID, statusBarView, type StatusBarView } from './status-bar.ts'
// src/protocol.ts types `fleet.*` requests and posts; tsconfig includes it, nothing imports it.

export const PLUGIN_ID = 'fleet-monitor'
/** "Fleet Monitor: Send a test alert": a labelled test notification, through the alerts' own path. */
export const TEST_ALERT_COMMAND_ID = 'fleet.testAlert'
const TICK_MS = 1_000
const STATUS_BAR_DEBOUNCE_MS = 1_000
/** `statusBar.update` failing with `unavailable` for this long, without a success in between,
 *  means this Orca has no status bar. Orca's own desktop and `orca serve` both construct the
 *  status bar service at start-up (src/main/startup/main-process-plugins.ts), so this is a guard
 *  for hosts without one rather than an expected path. */
const HEADLESS_AFTER_MS = 2 * 60_000
/** While judged headless, the status bar is still tried this often. */
const HEADLESS_RETRY_MS = 60_000
const LOG_REPEAT_MS = 10 * 60_000

export type WorkerOrca = Pick<OrcaWorkerApi, 'settings' | 'panels' | 'host' | 'log' | 'commands'>

export type MonitorDeps = {
  now: () => number
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
  sampler: SampleSource
  resolveCli: (override: string | null) => CliResolution
  createRunner: (cliPath: () => string | null) => { run: CommandRunner; stop(): void }
  localName: () => string
  runId: () => string
  /** The worker's own file, from which "Show Fleet Monitor" works out this copy's plugin key. */
  workerFile?: string | null
  /** Worker commands the manifest declares; only those are registered. */
  declaredCommands?: readonly string[]
  /** This copy's version (its manifest's), shown at the foot of the panel. */
  version?: string | null
  /** This computer's platform; process.platform when not given. */
  platform?: string
  /** This computer's processes (src/processes.ts on a Mac, src/linux-processes.ts,
   *  src/win-processes.ts); absent where there are none to list. */
  processes?: ProcessSource | null
  /** Ends whatever the readers keep running that nothing else stops (Windows' PowerShell process). */
  dispose?: () => void
  /** Stars this plugin's repository with the person's `gh` when they press the panel's link
   *  (src/star.ts); absent where that is not offered. */
  star?: StarSource | null
  /** What reading a paired machine over SSH needs (src/ssh.ts); absent where that is not offered. */
  ssh?: Pick<SshDeps, 'program' | 'spawn' | 'kill' | 'platform'> | null
  /** Wall clock, epoch ms (process tables carry wall times); Date.now when not given. */
  wall?: () => number
  /** The operating system's locales, most preferred first, for when no panel has said Orca's
   *  (src/language.ts osLocales). */
  osLocales?: () => readonly string[]
}

/** A yes-or-no question that must not throw into a snapshot. */
function safely(ask: () => boolean): boolean {
  try {
    return ask()
  } catch {
    return false
  }
}

export type FleetMonitor = {
  poller: FleetPoller
  bridge: PanelBridge
  settings: () => FleetSettings
  /** The status bar fields last sent, or null. */
  statusBar: () => StatusBarView | null
  /** True once the status bar has been unavailable for a while: slow polling then stops. */
  headless: () => boolean
  /** True while slow-mode polling is off: background monitoring turned off, or no status bar. */
  idleWhenSlow: () => boolean
  /** Runs the sampler and beacon once, as the 5 s timer does; with a sampler that prepares, the
   *  promise settles once the beacon is written. */
  sampleNow: () => void | Promise<void>
  alerts: MemoryAlerts
  stop: () => Promise<void>
}

export async function startFleetMonitor(orca: WorkerOrca, deps: MonitorDeps): Promise<FleetMonitor> {
  const lastLogged = new Map<string, number>()
  const logOnce = (key: string, message: string): void => {
    const now = deps.now()
    if ((lastLogged.get(key) ?? Number.NEGATIVE_INFINITY) + LOG_REPEAT_MS > now) return
    lastLogged.set(key, now)
    orca.log(`fleet-monitor: ${message}`)
  }

  let settings = readSettings(await orca.settings.get().catch(() => ({})))
  // The status bar, alerts and health reasons are said in the panel's language: the setting, else
  // Orca's own language as a panel last reported it, else the operating system's.
  const language = new WorkerLanguage(deps.osLocales ?? (() => []))
  language.apply(settings.language)
  let cli = deps.resolveCli(settings.cliPath)
  if (cli.error) logOnce('cli', cli.error)
  const platform = deps.platform ?? process.platform
  const launcher = cliLauncherName(platform)
  let poller: FleetPoller | null = null
  const ownKey = deps.workerFile ? pluginKeyFromPath(deps.workerFile, PLUGIN_ID) : null
  const pluginKey = isPluginKey(ownKey, PLUGIN_ID) ? ownKey : null
  const cliInfo = (): CliInfo => ({
    path: cli.path,
    source: cli.source,
    error: cli.error,
    runError: poller?.environmentError() ?? null,
    launcher,
    ...(safely(() => deps.star?.available() === true) ? { canStar: true } : {}),
    ...(deps.version ? { version: deps.version } : {}),
    ...(pluginKey ? { pluginKey } : {})
  })
  const runner = deps.createRunner(() => cli.path)

  // Status bar: debounced, skipped when unchanged, and given up on where there is none.
  let statusTimer: unknown = null
  let sshSaving: Promise<void> = Promise.resolve()
  let lastStatus: StatusBarView | null = null
  let unavailableSince: number | null = null
  let nextStatusRetryAt = 0
  const headless = (): boolean => unavailableSince !== null && deps.now() - unavailableSince >= HEADLESS_AFTER_MS
  // Slow-mode reads only feed the status bar. With background monitoring off (a server that is
  // there to publish its beacon, say) or no status bar, they would go unused.
  const idleWhenSlow = (): boolean => !settings.backgroundMonitoring || headless()
  const pushStatus = async (): Promise<void> => {
    statusTimer = null
    if (!poller || (headless() && deps.now() < nextStatusRetryAt)) return
    const remotesPaused = !settings.backgroundMonitoring && poller.mode() === 'slow'
    const view = statusBarView(poller.entries().map((e) => e.state), { remotesPaused })
    if (lastStatus && JSON.stringify(lastStatus) === JSON.stringify(view)) return
    try {
      await orca.host.call('statusBar.update', { id: STATUS_BAR_ID, ...view })
      lastStatus = view
      unavailableSince = null
    } catch (error) {
      const code = (error as { code?: unknown }).code
      if (code === 'unavailable') {
        unavailableSince ??= deps.now()
        nextStatusRetryAt = deps.now() + HEADLESS_RETRY_MS
      } else {
        logOnce('status', `status bar update failed: ${String(code ?? error)}`)
      }
    }
  }
  const scheduleStatus = (): void => {
    if (statusTimer === null) statusTimer = deps.setTimeout(() => void pushStatus(), STATUS_BAR_DEBOUNCE_MS)
  }

  // Memory and disk space alerts, on every new reading of a machine.
  const alerts = new MemoryAlerts({
    now: deps.now,
    enabled: () => settings.memoryAlerts,
    disksEnabled: () => settings.diskSpace,
    health: () => settings.health,
    memoryRules: () => settings.memoryRules,
    log: (line) => orca.log(`fleet-monitor: ${oneLine(line)}`)
  })
  /** Shows one alert, and writes one line for it to the plugin log with what Orca answered, so
   *  delivery can be checked (`delivered: true` means Orca handed it to the system; Focus or
   *  macOS's notification settings can still hide it). The line never starts like a beacon: the
   *  machine's name in it is on one line, after "fleet-monitor:". */
  const showAlert = async (notice: AlertNotice): Promise<void> => {
    const what = oneLine(`${notice.kind} alert "${notice.title}"`).slice(0, 200)
    try {
      // Only `title` and `body`: Orca refuses a field it does not know.
      const result = (await orca.host.call('notifications.show', { title: notice.title, body: notice.body })) as { delivered?: unknown } | null
      const delivered = result && typeof result === 'object' ? result.delivered : undefined
      orca.log(`fleet-monitor: ${what} sent; Orca answered delivered: ${delivered === true ? 'true' : delivered === false ? 'false' : 'unknown'}`)
    } catch (error) {
      const code = (error as { code?: unknown }).code
      orca.log(`fleet-monitor: ${what} not sent; Orca answered ${oneLine(String(code ?? (error instanceof Error ? error.message : error))).slice(0, 120)}`)
    }
  }

  // One id per worker run: the beacon carries it, and so do the panel posts.
  const runId = deps.runId()
  const wall = deps.wall ?? Date.now
  const processes = deps.processes?.supported ? deps.processes : null
  /** A table's wall time on the worker's clock. */
  const onWorkerClock = (wallAt: number): number => deps.now() - Math.max(0, wall() - wallAt)
  /** When this computer's newest process list was read (worker clock), and its largest process,
   *  last known: replaced only by a newer reading that has memory figures, so it survives a pause
   *  of the sampling (src/merge.ts shows it with its age, and drops it after 15 minutes). The
   *  table itself is not kept for anything. */
  let localListAt: number | null = null
  let localLargest: { largest: TopProcess; at: number } | null = null
  const noteTable = (table: ProcessTable | null): void => {
    if (!table) return
    const takenAt = onWorkerClock(table.takenAt)
    localListAt = takenAt
    const largest = largestProcess(table.rows)
    if (!largest || table.memAgeMs === null) return
    const at = takenAt - table.memAgeMs
    if (!localLargest || at >= localLargest.at) localLargest = { largest, at }
  }
  let bridge: PanelBridge | null = null
  // Machines read over SSH, where this Orca lets a plugin keep their addresses.
  const ssh =
    deps.ssh && typeof orca.settings.set === 'function'
      ? new SshLinks({ ...deps.ssh, now: deps.now, onLines: (id, lines) => activePoller.onSshLines(id, lines), onChange: (id) => activePoller.onSshChange(id) })
      : null
  const activePoller: FleetPoller = new FleetPoller(
    {
      run: runner.run,
      now: deps.now,
      localSample: () => deps.sampler.latest(),
      localName: deps.localName,
      localPlatform: platform,
      pluginId: PLUGIN_ID,
      localProcesses: () => (localListAt === null && !localLargest ? null : { takenAt: localListAt, lastLargest: localLargest }),
      idleWhenSlow,
      ssh,
      onChange: () => {
        bridge?.notify()
        scheduleStatus()
      },
      onMemoryReading: (reading) => {
        const notice = alerts.observe(reading)
        if (notice) void showAlert(notice)
      },
      onDisksReading: (reading) => {
        const notice = alerts.observeDisks(reading)
        if (notice) void showAlert(notice)
      },
      onMemoryLost: (event) => {
        const notice = alerts.stopped(event)
        if (notice) void showAlert(notice)
      },
      log: (message) => logOnce(message.split(':')[0] ?? message, message)
    },
    settings
  )
  poller = activePoller
  bridge = new PanelBridge({
    source: activePoller,
    post: (payload) => orca.panels.post('fleet.update', payload),
    now: deps.now,
    cli: cliInfo,
    thresholds: () => ({ ...settings.health, ramUsedBusy: settings.memoryRules.ramUsedBusyPercent }),
    fahrenheit: () => settings.fahrenheit,
    starLink: () => settings.starLink,
    gpuOnCards: () => settings.gpuOnCards,
    diskSpace: () => settings.diskSpace,
    run: runId,
    setTimeout: deps.setTimeout,
    clearTimeout: deps.clearTimeout
  })
  const activeBridge = bridge

  /** A language change says the status bar again at once; health reasons follow on the next
   *  reading of each machine. */
  const languageChanged = (): void => {
    // The CLI's problem, if any, is said in the new language too.
    cli = deps.resolveCli(settings.cliPath)
    lastStatus = null
    // Every machine judged again, so its health reasons are in the new language at once.
    activePoller.updateSettings(settings)
    scheduleStatus()
  }
  /** Orca's language, as a panel reports it with its requests. */
  const noteLocale = (input: unknown): void => {
    const locale = input && typeof input === 'object' ? (input as { locale?: unknown }).locale : undefined
    if (language.noteOrca(locale, settings.language)) languageChanged()
  }
  const disposables: { dispose(): void }[] = []
  disposables.push(
    orca.panels.handle('fleet.snapshot', (input) => {
      noteLocale(input)
      activePoller.heartbeat()
      return activeBridge.snapshot()
    }),
    orca.panels.handle('fleet.heartbeat', (input) => {
      noteLocale(input)
      activePoller.heartbeat()
      return { ok: true as const, mode: activePoller.mode(), seq: activeBridge.currentSeq }
    }),
    // This computer's whole process list (read only while asked), or a paired Mac's newest top
    // list with its age. Counts as a heartbeat: a panel is open.
    orca.panels.handle('fleet.processes', async (input) => {
      const id = input && typeof input === 'object' && typeof input.id === 'string' ? input.id : null
      if (!id) throw Object.assign(new Error('fleet.processes needs { id }'), { code: 'invalid_params' })
      activePoller.heartbeat()
      if (id !== LOCAL_ID) return remoteAnswer(id, activePoller.stateOf(id), activePoller.processLineOf(id), deps.now())
      if (!processes) return unavailableAnswer(id, 'not-mac', 'full')
      if (processes.unavailable?.()) return unavailableAnswer(id, 'no-reader', 'full')
      const table = await processes.localTable()
      noteTable(table)
      activePoller.onLocalProcesses()
      return localAnswer(id, table, deps.now(), wall())
    }),
    // Only ever from a press of the panel's link; never on a timer, never for another repository.
    orca.panels.handle('fleet.star', async () => {
      let starred = false
      try {
        starred = (await deps.star?.star()) === true
      } catch {
        starred = false
      }
      return { starred }
    }),
    // "Connect", "Trust and connect" and "Disconnect" on a machine's page: keeps its address, or forgets it.
    orca.panels.handle('fleet.ssh', async (input) => {
      const id = input && typeof input === 'object' && typeof input.id === 'string' ? input.id : null
      const address = input && typeof input === 'object' && typeof input.address === 'string' ? input.address.trim() : null
      const trust = input && typeof input === 'object' && typeof input.trust === 'string' ? input.trust : ''
      if (!id || address === null) throw Object.assign(new Error('fleet.ssh needs { id, address }'), { code: 'invalid_params' })
      activePoller.heartbeat()
      if (!activePoller.stateOf(id)?.ssh || (address && !isSshAddress(address))) return { ok: false }
      // One at a time: each saves the whole list, with its own change in it.
      const saving = sshSaving.then(async () => {
        // Machines no longer paired are left out of what is saved.
        const saved = Object.entries({ ...settings.sshMachines, [id]: address }).filter(([key, value]) => value && activePoller.stateOf(key))
        await orca.settings.set(SSH_SETTING, saved.length > 0 ? JSON.stringify(Object.fromEntries(saved)) : '')
        await reloadSettings()
      })
      sshSaving = saving.catch(() => {})
      await saving
      activePoller.retrySsh(id, trust)
      return { ok: true }
    }),
    orca.panels.handle('fleet.retry', (input) => {
      const id = input && typeof input === 'object' && typeof input.id === 'string' ? input.id : null
      if (!id) throw Object.assign(new Error('fleet.retry needs { id }'), { code: 'invalid_params' })
      activePoller.heartbeat()
      return { ok: activePoller.retry(id) }
    })
  )

  const reloadSettings = async (): Promise<void> => {
    const next = readSettings(await orca.settings.get().catch(() => ({})))
    if (next.cliPath !== settings.cliPath) {
      cli = deps.resolveCli(next.cliPath)
      if (cli.error) logOnce('cli', cli.error)
    }
    settings = next
    if (language.apply(next.language)) languageChanged()
    activePoller.updateSettings(next)
    readings.syncProcesses()
  }
  disposables.push(orca.settings.onDidChange(() => void reloadSettings()))
  // "Show Fleet Monitor", run by the status bar item. Orca stops a worker that registers a command
  // its manifest does not declare, so it is registered only when declared.
  if (deps.declaredCommands?.includes(SHOW_COMMAND_ID)) {
    disposables.push(
      orca.commands.register(SHOW_COMMAND_ID, async () => {
        await openOwnPanel(runner.run, PLUGIN_ID, deps.workerFile ?? null)
      })
    )
  }
  // "Fleet Monitor: Send a test alert": so a person can check that this computer shows them.
  if (deps.declaredCommands?.includes(TEST_ALERT_COMMAND_ID)) {
    disposables.push(
      orca.commands.register(TEST_ALERT_COMMAND_ID, async () => {
        await showAlert(alerts.testNotice())
      })
    )
  }

  // The readings have their own timers, so a slow or hung CLI call never delays them.
  const readings = new Readings({
    ...deps,
    processes,
    run: runId,
    version: deps.version ?? null,
    write: (line) => orca.log(line),
    publishing: () => settings.beacon,
    watching: () => activePoller.mode() === 'fast',
    onSample: () => activePoller.onLocalSample(),
    onTable: (table) => {
      noteTable(table)
      activePoller.onLocalProcesses()
    }
  })
  const tickTimer = deps.setInterval(() => activePoller.tick(), TICK_MS)
  activePoller.tick()
  scheduleStatus()

  return {
    poller: activePoller,
    bridge: activeBridge,
    settings: () => settings,
    statusBar: () => lastStatus,
    headless,
    idleWhenSlow,
    sampleNow: () => readings.sampleNow(),
    alerts,
    stop: async () => {
      readings.stop()
      deps.clearInterval(tickTimer)
      deps.dispose?.()
      if (statusTimer !== null) deps.clearTimeout(statusTimer)
      activeBridge.dispose()
      activePoller.stop()
      ssh?.stop()
      runner.stop()
      for (const d of disposables) d.dispose()
    }
  }
}
