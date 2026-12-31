// This computer's own readers, by platform: the one place that knows which of them go together.
// The plugin reads this computer with them (src/worker.ts), and a machine without the plugin is
// read with the same ones over SSH (src/remote-program.ts).
import os from 'node:os'
import { readCoreGroups } from './core-groups.ts'
import { LinuxProcessSampler } from './linux-processes.ts'
import { LinuxSystemReader } from './linux-system.ts'
import { MacMemoryReader } from './mac-memory.ts'
import { MacSystemReader } from './mac-system.ts'
import { ProcessSampler } from './processes.ts'
import type { ProcessSource } from './readings.ts'
import { LocalSampler, realOs, type SystemReader } from './sampler.ts'
import { PowerShellHost } from './win-host.ts'
import { WindowsOwners } from './win-owners.ts'
import { WindowsProcessSampler } from './win-processes.ts'
import { WindowsSystemReader } from './win-system.ts'

/** On a Mac, each sample also reads memory as Activity Monitor counts it (one vm_stat, one
 *  sysctl). On a Mac, Linux and Windows it reads network, disk, GPU, battery and temperatures on
 *  their own cadences, and the process list when asked: each platform has its own readers
 *  (src/mac-system.ts and src/processes.ts, src/linux-*.ts, src/win-*.ts). Any other platform has
 *  neither. `dispose` ends what they keep running that nothing else stops. */
export function localReaders(): { sampler: LocalSampler; processes: ProcessSource | null; dispose: () => void } {
  const platform = os.platform()
  const mac = platform === 'darwin'
  const memory = mac ? new MacMemoryReader({ osTotal: () => os.totalmem() }) : null
  const own: { sampler: LocalSampler | null } = { sampler: null }
  const cores = (): number => os.cpus().length
  // Windows: one PowerShell process answers both readers (src/win-host.ts); nothing starts until
  // the first reading is asked for.
  const host = platform === 'win32' ? new PowerShellHost() : null
  let system: SystemReader | null = null
  let processes: ProcessSource | null = null
  if (mac) {
    // The I/O Kit reads wait while macOS memory pressure is critical.
    system = new MacSystemReader({ heavyAllowed: () => own.sampler?.latest()?.macMemory?.pressure !== 'critical' })
    processes = new ProcessSampler({ cores })
  } else if (platform === 'linux') {
    system = new LinuxSystemReader()
    processes = new LinuxProcessSampler({ cores })
  } else if (host) {
    system = new WindowsSystemReader({ host })
    processes = new WindowsProcessSampler({ host, cores, owners: new WindowsOwners() })
  }
  const sampler = new LocalSampler(realOs, memory, undefined, {}, system)
  own.sampler = sampler
  // Once per start; until it answers (and wherever there is no split) cores are one group.
  void readCoreGroups(platform, cores()).then((groups) => sampler.setCoreGroups(groups))
  return { sampler, processes, dispose: () => host?.stop() }
}
