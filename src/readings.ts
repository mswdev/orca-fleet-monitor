// A machine's readings of itself: a sample every 5 s and its busiest processes every 30 s, each
// written as one line. The plugin writes them to its log, where paired computers read them
// (src/monitor.ts); on a machine read over SSH they are printed (src/remote-program.ts).
import { BEACON_INTERVAL_MS, encodeBeacon } from './beacon.ts'
import type { LocalSample } from './model.ts'
import { encodeProcessLine, PROCESS_INTERVAL_MS } from './process-line.ts'
import type { ProcessTable } from './processes.ts'

/** Longest wait for the sampler's own reads (a Mac's memory) before a sample is taken anyway. */
const PREPARE_WAIT_MS = 3_000
/** After memory pressure was last critical, process reads wait this long (one slow `top` beat). */
export const CRITICAL_HOLD_MS = 120_000

/** `prepare`, when there is one, reads what a sample needs that takes a child process (a Mac's
 *  memory) and is awaited before each `sample()`. */
export type SampleSource = { sample(): LocalSample; latest(): LocalSample | null; prepare?(): Promise<void> }

/** What the readings need of src/processes.ts's ProcessSampler. */
export type ProcessSource = {
  readonly supported: boolean
  setPublishing(on: boolean): void
  localTable(): Promise<ProcessTable | null>
  publishTable(): Promise<ProcessTable | null>
  stop(): void
  /** True while the list cannot be read on this computer at all (Windows, when PowerShell cannot
   *  run the reader); nothing is published then, and the panel says why. */
  unavailable?(): boolean
}

export type ReadingsDeps = {
  now: () => number
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
  sampler: SampleSource
  /** Null where there are no processes to list. */
  processes: ProcessSource | null
  /** One id per run; every line carries it. */
  run: string
  /** This copy's version; null when it could not be read. */
  version: string | null
  write: (line: string) => void
  /** Whether the lines are written at all (the beacon setting); they are when not given. */
  publishing?: () => boolean
  /** Whether the process list is also wanted here (a panel is open). */
  watching?: () => boolean
  onSample?: () => void
  onTable?: (table: ProcessTable) => void
}

export class Readings {
  private readonly deps: ReadingsDeps
  private readonly timers: unknown[]
  private seq = 0
  private processSeq = 0
  private preparing = false
  private stopped = false
  private criticalUntil = Number.NEGATIVE_INFINITY

  /** Starts the two beats. */
  constructor(deps: ReadingsDeps) {
    this.deps = deps
    this.timers = [
      deps.setInterval(() => void this.sampleNow(), BEACON_INTERVAL_MS),
      deps.setInterval(() => void this.publishProcesses(), PROCESS_INTERVAL_MS)
    ]
    this.syncProcesses()
  }

  /** Takes one sample and writes its beacon, as the 5 s timer does; with a sampler that prepares,
   *  the promise settles once the beacon is written. */
  sampleNow(): void | Promise<void> {
    const { sampler } = this.deps
    if (!sampler.prepare) {
      this.takeSample()
      return
    }
    // One sample per read. A read still running (each command has a 2 s timeout) takes this
    // tick's sample when it ends; one that somehow never ends is not waited for past
    // PREPARE_WAIT_MS, so the beacon never stops.
    if (this.preparing) return
    this.preparing = true
    const reading = sampler.prepare()
    return new Promise<void>((resolve) => {
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        this.preparing = false
        this.deps.clearTimeout(timer)
        this.takeSample()
        resolve()
      }
      const timer = this.deps.setTimeout(finish, PREPARE_WAIT_MS)
      reading.then(finish, finish)
    })
  }

  /** Has the process sampler run, or rest, as processBeat() says now. */
  syncProcesses(): void {
    this.deps.processes?.setPublishing(this.processBeat())
  }

  stop(): void {
    this.stopped = true
    for (const timer of this.timers) this.deps.clearInterval(timer)
    this.deps.processes?.stop()
  }

  private takeSample(): void {
    if (this.stopped) return
    const { sampler, processes, run, version } = this.deps
    const sample = sampler.sample()
    this.syncProcesses()
    if (this.publishing()) {
      this.seq += 1
      const line = encodeBeacon(sample, {
        run,
        seq: this.seq,
        intervalMs: BEACON_INTERVAL_MS,
        processes: processes?.unavailable?.() ? 'unavailable' : this.publishingProcesses(),
        version
      })
      if (line) this.deps.write(line)
    }
    this.deps.onSample?.()
  }

  /** One process beat: this computer's processes read, and its top list written while publishing. */
  private async publishProcesses(): Promise<void> {
    this.syncProcesses()
    const { processes, run } = this.deps
    if (this.stopped || !processes || !this.processBeat()) return
    const table = await processes.publishTable()
    if (this.stopped || !table) return
    if (this.publishingProcesses()) {
      this.processSeq += 1
      const line = encodeProcessLine(table, { run, seq: this.processSeq, intervalMs: PROCESS_INTERVAL_MS })
      if (line) this.deps.write(line)
    }
    this.deps.onTable?.(table)
  }

  private publishing(): boolean {
    return this.deps.publishing?.() !== false
  }

  /** This computer publishes its top processes along with its readings (the beacon setting),
   *  where it can read them. */
  private publishingProcesses(): boolean {
    const { processes } = this.deps
    return processes !== null && this.publishing() && !processes.unavailable?.()
  }

  /** The process beat (one `ps` every PROCESS_INTERVAL_MS, with the slow `top` stream) runs while
   *  the list is published, and while a panel is open here (for this computer's largest process,
   *  which the overview names); not while memory is critical (memoryCritical). An open process
   *  list keeps the fast stream going regardless, until 20 s after its last request. */
  private processBeat(): boolean {
    return this.deps.processes !== null && (this.publishingProcesses() || this.deps.watching?.() === true) && !this.memoryCritical()
  }

  /** The background process beat waits while macOS memory pressure is critical, and for
   *  CRITICAL_HOLD_MS after it was last seen critical: a Mac flipping between warning and critical
   *  would otherwise restart `top` (about 2 s of CPU each time) every few seconds, just when it
   *  can least afford it. A reading that says nothing about pressure (none came, or no level in
   *  it) keeps a hold going rather than ending it. A person asking for this computer's list is
   *  still answered (src/processes.ts localTable), critical or not: someone is looking. */
  private memoryCritical(): boolean {
    const now = this.deps.now()
    const pressure = this.deps.sampler.latest()?.macMemory?.pressure ?? null
    if (pressure === 'critical' || (pressure === null && now < this.criticalUntil)) this.criticalUntil = now + CRITICAL_HOLD_MS
    return now < this.criticalUntil
  }
}
