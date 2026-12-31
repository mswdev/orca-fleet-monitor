// Disk space (1.7): the rule that says how full is too full (panel/disks.mjs), and what follows from
// it in health, the status bar and the alerts, fed by the poller. Every value is invented.
import { assert, describe, test } from 'orca/testing'
import { MemoryAlerts, type AlertNotice, type DisksReading } from '../src/alerts.ts'
import { decodeBeacon, encodeBeacon } from '../src/beacon.ts'
import { DEFAULT_HEALTH } from '../src/health.ts'
import { mergeMachine } from '../src/merge.ts'
import type { DiskReading, MacSystem, MachineState, VolumeReading } from '../src/model.ts'
import { FleetPoller, LOCAL_ID } from '../src/poller.ts'
import { readSettings } from '../src/settings.ts'
import { statusBarView } from '../src/status-bar.ts'
import { diskLevel, diskSize, disksOf, worstDisk } from '../panel/disks.mjs'
import * as v161 from './fixtures/beacon-1.6.1.ts'
import { diagnosticsFor, envelope, FakeTime, flush, localSample, machineOf, okResult, timeoutResult } from './helpers.ts'

const START = 1_800_000_000_000
const GIB = 2 ** 30
const KEY = 'example-owner.fleet-monitor'
/** A volume of `gb` with `free` GB free. */
const vol = (name: string, gb: number, free: number, over: Partial<VolumeReading> = {}): VolumeReading => ({ name, totalBytes: gb * 1e9, usedBytes: (gb - free) * 1e9, ...over })
const main = (gb: number, free: number) => vol('Macintosh HD', gb, free, { main: true })
const diskOf = (...volumes: VolumeReading[]): DiskReading => ({ totalBytes: volumes[0]!.totalBytes, usedBytes: volumes[0]!.usedBytes, readBytesPerSec: null, writeBytesPerSec: null, volumes })
const systemOf = (disk: DiskReading | null): MacSystem => ({ net: null, disk, gpu: null, battery: null })

describe('the level of a disk', () => {
  const level = (gb: number, free: number) => diskLevel((gb - free) * 1e9, gb * 1e9)

  test('both must hold: how much is used, and how little is free', () => {
    const cases: [gb: number, free: number, expected: string][] = [
      [994, 582, 'ok'],
      [4_000, 200, 'ok'], // 95% used, 200 GB free
      [16, 9, 'ok'], // 9 GB free of a small disk that is half empty
      [250, 50, 'busy'], // exactly 80% and 50 GB
      [250, 50.1, 'ok'],
      [240, 49, 'ok'], // 79.6%
      [200, 20, 'strained'], // exactly 90% and 20 GB
      [200, 20.1, 'busy'],
      [190, 19.5, 'busy'], // 89.7%
      [200, 10, 'critical'], // exactly 95% and 10 GB
      [200, 10.1, 'strained'],
      [190, 9.6, 'strained'], // 94.9%
      [1_000, 9, 'critical'],
      [32, 1, 'critical'],
      [500, 0, 'critical']
    ]
    for (const [gb, free, expected] of cases) assert.equal(level(gb, free), expected, `${free} of ${gb} GB free`)
  })

  test('the disks of a reading: the main one first, unnamed where the list is without it', () => {
    const disks = disksOf(diskOf(main(1_000, 45), vol('Media', 4_000, 200)))
    assert.deepEqual(disks.map((d) => [d.name, d.usedPct, d.freeBytes, d.level, d.main]), [['Macintosh HD', 95, 45e9, 'busy', true], ['Media', 95, 200e9, 'ok', false]])
    const own = { totalBytes: 500e9, usedBytes: 495e9 }
    assert.deepEqual(disksOf({ ...own, volumes: [vol('Media', 4_000, 200)] }).map((d) => [d.name, d.level]), [[null, 'critical'], ['Media', 'ok']])
    assert.deepEqual(disksOf(own).map((d) => [d.name, d.level, d.main]), [[null, 'critical', true]], 'before 1.4: only the main volume')
    for (const none of [null, undefined, { totalBytes: null, usedBytes: null }]) assert.deepEqual(disksOf(none), [])
    assert.equal(disksOf({ totalBytes: 1e12, usedBytes: 0.999e12 })[0]!.usedPct, 99, 'rounded down: 100% is full')
  })

  test('the one to name: the highest level, then the least free; a Time Machine disk is not judged', () => {
    const worst = (...volumes: VolumeReading[]) => worstDisk(disksOf(diskOf(...volumes)))?.name
    assert.equal(worst(main(1_000, 45), vol('Media', 4_000, 20), vol('Small', 64, 40)), 'Media')
    assert.equal(worst(main(1_000, 500), vol('Media', 4_000, 200)), 'Media')
    const backup = vol('Backups', 2_000, 3, { unjudged: true })
    assert.equal(worst(main(1_000, 500), backup), 'Macintosh HD')
    assert.equal(disksOf(diskOf(main(1_000, 500), backup))[1]!.level, 'ok')
    assert.equal(worstDisk([]), null)
  })

  test('sizes as the machine’s own system shows them: in 1000s, and in 1024s on Windows', () => {
    assert.deepEqual([8.24e9, 582e9, 99.96e9, 1.42e12, 2e12, 999.6e9, 0].map((bytes) => diskSize(bytes)), ['8.2 GB', '582 GB', '100 GB', '1.42 TB', '2 TB', '1 TB', '0 GB'])
    // As Explorer has them: 1 TB is sold as such and reads 931 GB, and what is not shown is left off.
    assert.deepEqual([864e9, 1e12, 2e12, 107.3e9, 10.79 * GIB, 1_010 * GIB, 0].map((bytes) => diskSize(bytes, true)), ['804 GB', '931 GB', '1.81 TB', '99.9 GB', '10.7 GB', '0.98 TB', '0 GB'])
  })

  test('a level goes by the GB that is shown, so "10 GB free" is always "10 GB or less"', () => {
    for (const platform of ['win32', 'darwin', 'linux']) {
      for (let free = 9.5e9; free < 11.5e9; free += 0.013e9) {
        const [disk] = disksOf({ totalBytes: 500e9, usedBytes: 500e9 - free }, platform)
        const shown = diskSize(disk!.freeBytes, disk!.windows)
        assert.equal(disk!.level, Number.parseFloat(shown) <= 10 ? 'critical' : 'strained', `${platform}: ${shown} free`)
      }
    }
  })
})

/** A paired machine whose beacon has `disk`. */
function stateOf(disk: DiskReading | null, over: Partial<Parameters<typeof mergeMachine>[0]> = {}, platform = 'darwin'): MachineState {
  const memory = { total: 16 * 2 ** 30, free: 10 * 2 ** 30 }
  const latest = decodeBeacon(encodeBeacon(localSample({ platform, memory, system: systemOf(disk) }), { run: 'r', seq: 1, intervalMs: 5_000 }))
  return mergeMachine({
    id: 'env-a', name: 'Build Box', kind: 'remote', now: 0, status: 'online', lastSeenAt: 0, latencyMs: 1, error: null,
    beacon: { latest, fresh: true, ageMs: 0, pluginKey: KEY, remotePlugin: 'running' },
    health: DEFAULT_HEALTH,
    ...over
  })
}

describe('in the health of a machine', () => {
  test('the worst disk sets the level, and the reason names it', () => {
    const { health } = stateOf(diskOf(main(994, 582), vol('Scratch', 1_000, 8)))
    assert.deepEqual([health.level, health.disk, health.reasons], ['critical', 'critical', ['disk Scratch 99% used, 8 GB free']])
    const fine = stateOf(diskOf(main(994, 582), vol('Media', 4_000, 200)))
    assert.deepEqual([fine.health.level, fine.health.disk, fine.health.reasons], ['ok', 'ok', []])
  })

  test('a machine that sends only its main volume is judged by it', () => {
    const { health } = stateOf({ totalBytes: 500e9, usedBytes: 485e9, readBytesPerSec: null, writeBytesPerSec: null })
    assert.deepEqual(health.reasons, ['startup disk 97% used, 15 GB free'])
  })

  test('a Windows machine’s disk is judged and named in the GB Windows shows', () => {
    const disk = diskOf(vol('C:', 1_000, 10.73, { main: true }))
    const state = stateOf(disk, {}, 'win32')
    assert.deepEqual([state.health.level, state.health.reasons], ['critical', ['disk C: 98% used, 9.9 GB free']])
    assert.match(statusBarView([state]).tooltip, /disk C: 98% used, 9\.9 GB free/)
    assert.deepEqual(stateOf(disk).health.reasons, ['disk C: 98% used, 10.7 GB free'], 'a Mac’s, for the same bytes')
  })

  test('no reading, an offline machine and the setting off: no disk in it', () => {
    const full = diskOf(main(500, 1))
    for (const state of [stateOf(null), stateOf(full, { status: 'offline' }), stateOf(full, { diskSpace: false })]) {
      assert.equal('disk' in state.health, false)
      assert.ok(!state.health.reasons.some((r) => /disk/.test(r)))
    }
    assert.equal(stateOf(full, { diskSpace: false }).health.level, 'ok')
  })

  test('the status bar names a disk where it alone sets the level', () => {
    const full = stateOf(diskOf(main(500, 1)))
    const bar = statusBarView([full])
    assert.deepEqual([bar.text, bar.tone], ['Build Box disk critical', 'danger'])
    assert.match(bar.tooltip, /disk Macintosh HD 99% used, 1 GB free/)
    const both = { ...full, health: { ...full.health, cpu: 'critical' as const } }
    assert.equal(statusBarView([both]).text, 'Build Box critical')
    assert.equal(statusBarView([{ ...full, health: { ...full.health, memory: 'critical' as const } }]).text, 'Build Box critical')
  })
})

describe('alerts', () => {
  function alerts(enabled = { memory: true, disks: true }) {
    let now = 0
    const a = new MemoryAlerts({ now: () => now, enabled: () => enabled.memory, disksEnabled: () => enabled.disks, health: () => DEFAULT_HEALTH, memoryRules: () => undefined })
    /** A reading of `volumes` at `min` minutes. */
    const at = (min: number, ...volumes: VolumeReading[]) => {
      now = min * 60_000
      const reading: DisksReading = { id: 'env-a', name: 'Build Box', at: now, disks: disksOf(diskOf(...volumes)) }
      return a.observeDisks(reading)
    }
    return { a, at }
  }

  test('critical on one reading, with what is left of what', () => {
    const notice = alerts().at(0, main(500, 8.2))!
    assert.deepEqual([notice.level, notice.kind, notice.title], ['critical', 'critical', 'Build Box: disk critical'])
    assert.equal(notice.body, 'Macintosh HD: 98% used, 8.2 GB free of 500 GB.')
  })

  test('strained on two; the same figures carried on count once, until they can only be a new reading', () => {
    const { at } = alerts()
    assert.equal(at(0, main(500, 15)), null)
    assert.equal(at(0.5, main(500, 15)), null)
    assert.equal(at(2.9, main(500, 15)), null, 'could still be the first one, carried')
    assert.equal(at(3, main(500, 15))?.title, 'Build Box: disk strained')
    const { at: moving } = alerts()
    assert.equal(moving(0, main(500, 15)), null)
    assert.equal(moving(1, main(500, 14.9))?.level, 'strained', 'other figures are another reading')
  })

  test('busy says nothing; no reminder while it stays full; worse is told', () => {
    const { at } = alerts()
    for (const min of [0, 3, 6]) assert.equal(at(min, main(500, 40)), null)
    assert.equal(at(9, main(500, 15)), null)
    assert.equal(at(12, main(500, 15))?.level, 'strained')
    for (let min = 13; min < 60; min += 1) assert.equal(at(min, main(500, 15 - min / 100)), null)
    assert.equal(at(61, main(500, 5))?.level, 'critical')
    for (let min = 62; min < 600; min += 3) assert.equal(at(min, main(500, 5)), null)
  })

  test('told again only once it has been out of trouble for two minutes', () => {
    const { at } = alerts()
    assert.ok(at(0, main(500, 5)))
    assert.equal(at(1, main(500, 25)), null)
    assert.equal(at(2, main(500, 5)), null, 'one reading above the line does not re-arm it')
    assert.equal(at(3, main(500, 25)), null)
    assert.equal(at(5, main(500, 26)), null)
    assert.equal(at(6, main(500, 5))?.level, 'critical')
  })

  test('a gap in the readings changes nothing, whatever it hid', () => {
    const { at } = alerts()
    assert.equal(at(0, main(500, 15)), null)
    assert.equal(at(600, main(500, 14))?.level, 'strained', 'two readings, ten hours apart')
    assert.equal(at(1_200, main(500, 13)), null, 'back, and still full: already told')
    assert.equal(at(1_201, vol('Media', 4_000, 900, { main: true })), null)
  })

  test('each disk has its own; several at once are one notification', () => {
    const { at } = alerts()
    assert.match(at(0, main(500, 5), vol('Media', 2_000, 900))!.body, /^Macintosh HD/)
    assert.equal(at(1, main(500, 5), vol('Media', 2_000, 6))?.body, 'Media: 99% used, 6 GB free of 2 TB.', 'the second one filling is told too')
    const { at: both } = alerts()
    assert.equal(both(0, main(500, 5), vol('Media', 2_000, 6))?.body, 'Macintosh HD: 99% used, 5 GB free of 500 GB. Media: 99% used, 6 GB free of 2 TB.')
    // Taken out and put back while still full: the same disk, already told.
    assert.equal(both(5, main(500, 5)), null)
    assert.equal(both(9, main(500, 5), vol('Media', 2_000, 6)), null)
  })

  test('two disks with one name are two disks', () => {
    const { at } = alerts()
    const named = (first: number, second: number) => [main(500, 400), vol('NO NAME', 500, first), vol('NO NAME', 500, second)]
    assert.equal(at(0, ...named(15, 300)), null)
    assert.equal(at(3, ...named(15, 300))?.level, 'strained')
    assert.equal(at(6, ...named(15, 5))?.body, 'NO NAME: 99% used, 5 GB free of 500 GB.')
  })

  test('one that is not judged for a while is a gap: already told, it is not told again', () => {
    const { at } = alerts()
    assert.ok(at(0, main(500, 5)))
    for (const min of [3, 6]) assert.equal(at(min, { ...main(500, 1), unjudged: true }), null)
    assert.equal(at(9, main(500, 5)), null)
  })

  test('however many disks come and go, one still full is not forgotten', () => {
    const { at } = alerts()
    assert.ok(at(0, main(500, 5)))
    for (let min = 1; min <= 40; min += 1) assert.equal(at(min, main(500, 5 - min / 100), vol(`Card ${min}`, 64, 60)), null)
  })

  test('never takes the place of a critical memory alert: three an hour', () => {
    const { a, at } = alerts()
    const sent = [0, 1, 2, 3, 4].map((min) => at(min, main(500, 100), vol(`Disk ${min}`, 500, 5))).filter(Boolean)
    assert.equal(sent.length, 3)
    assert.equal(a.observe({ id: 'env-a', name: 'Build Box', level: 'critical', at: 300_000, memory: null })?.level, 'critical')
  })

  test('its own setting: the memory one does not turn it off, and off nothing counts as told', () => {
    const enabled = { memory: false, disks: true }
    const { at } = alerts(enabled)
    assert.ok(at(0, main(500, 5)))
    const off = { memory: true, disks: false }
    const { at: quiet } = alerts(off)
    assert.equal(quiet(0, main(500, 5)), null)
    off.disks = true
    assert.equal(quiet(1, main(500, 5))?.level, 'critical')
  })

  test('a disk named by another machine is one line of plain text', () => {
    const notice = alerts().at(0, main(500, 400), vol('Me\ndia\u202e\u0007', 500, 5))!
    assert.ok(!/[\u0000-\u001f\u202e]/.test(notice.body), JSON.stringify(notice.body))
  })
})

describe('from the poller', () => {
  /** This computer, and a paired machine whose Fleet Monitor writes a beacon every 5 s, on `encode`'s version. */
  function fleet(options: { remote?: (t: number) => DiskReading | null; local?: (t: number) => DiskReading | null; hang?: () => boolean; encode?: typeof encodeBeacon; platform?: string }) {
    const time = new FakeTime(START)
    const encode = options.encode ?? encodeBeacon
    const readings: DisksReading[] = []
    const notices: AlertNotice[] = []
    let alerts = new MemoryAlerts({ now: time.now, enabled: () => true, disksEnabled: () => true, health: () => DEFAULT_HEALTH, memoryRules: () => undefined })
    const sample = (t: number, disk: DiskReading | null, platform = 'darwin') => localSample({ t, platform, system: systemOf(disk) })
    const log = () => {
      const since = START - 10 * 60_000
      const total = Math.floor((time.now() - since) / 5_000)
      const lines = []
      for (let seq = Math.max(1, total - 199); seq <= total; seq += 1) {
        const t = since + seq * 5_000
        lines.push({ ts: t + 2, level: 'info', line: encode(sample(t, options.remote!(t), options.platform), { run: 'run-a', seq, intervalMs: 5_000 })! })
      }
      return envelope({ pluginKey: KEY, lines, cursor: 'c:1' })
    }
    const answer = (args: string[]) => {
      const remote = machineOf(args) === 'env-mini'
      if (args[0] === 'environment') return envelope({ environments: options.remote ? [{ id: 'env-mini', name: 'Mac mini', runtimeId: 'rt-mini' }] : [] }, { runtimeId: 'rt-local' })
      if (args[0] === 'host') return envelope({ hosts: [] })
      if (args[0] === 'diagnostics') return diagnosticsFor({ collectedAt: time.now(), runtimeId: remote ? 'rt-mini' : 'rt-local', memoryPercent: 40 })
      if (args[0] === 'plugin' && args[1] === 'list') return envelope({ plugins: remote ? [{ pluginKey: KEY, status: 'running', isDev: false }] : [] })
      return args[1] === 'logs' && remote ? log() : envelope(null)
    }
    let current = sample(START, options.local?.(START) ?? null)
    const start = () =>
      new FleetPoller(
        {
          run: (args) =>
            new Promise((resolve) => {
              if (!(machineOf([...args]) === 'env-mini' && options.hang?.())) time.setTimeout(() => resolve(okResult(answer([...args]))), 350)
              else time.setTimeout(() => resolve(timeoutResult()), 15_000)
            }),
          now: time.now,
          localSample: () => current,
          localName: () => 'desk',
          localPlatform: 'darwin',
          pluginId: 'fleet-monitor',
          onDisksReading: (reading) => {
            readings.push(reading)
            const notice = alerts.observeDisks(reading)
            if (notice) notices.push(notice)
          }
        },
        readSettings({})
      )
    let poller = start()
    time.setInterval(() => poller.tick(), 1_000)
    time.setInterval(() => {
      current = sample(time.now(), options.local?.(time.now()) ?? null)
      poller.onLocalSample()
    }, 5_000)
    poller.tick()
    return {
      time, readings, notices,
      state: (id: string) => poller.entries().find((e) => e.state.id === id)!.state,
      /** Orca, or the plugin, started again. */
      restart: () => {
        alerts = new MemoryAlerts({ now: time.now, enabled: () => true, disksEnabled: () => true, health: () => DEFAULT_HEALTH, memoryRules: () => undefined })
        poller = start()
      },
      advance: async (ms: number) => {
        for (let done = 0; done < ms; done += 50) {
          time.advance(50)
          await flush(2)
        }
      }
    }
  }
  /** Read once a minute, on the half minute, and sent in every beacon until the next, as the readers do. */
  const minutely = (free: (minute: number) => number) => (t: number) => diskOf(main(500, free(Math.floor((t - START + 30_000) / 60_000))))

  test('the twelve beacons that carry one reading of a disk are one reading: strained waits for the next', async () => {
    const sim = fleet({ remote: minutely((minute) => (minute < 2 ? 100 : 15 - minute / 10)) })
    await sim.advance(2 * 60_000 + 20_000)
    assert.ok(sim.readings.filter((r) => r.disks[0]!.level === 'strained').length > 1, 'more than one beacon with it has been read')
    assert.equal(sim.notices.length, 0)
    await sim.advance(60_000)
    assert.deepEqual(sim.notices.map((n) => n.title), ['Mac mini: disk strained'])
  })

  test('a Windows machine’s alert, sent by a Mac, has its sizes as Windows shows them', async () => {
    const sim = fleet({ remote: minutely(() => 5), local: minutely(() => 5), platform: 'win32' })
    await sim.advance(70_000)
    assert.deepEqual(Object.fromEntries(sim.notices.map((n) => [n.id, n.body])), {
      [LOCAL_ID]: 'Macintosh HD: 99% used, 5 GB free of 500 GB.',
      'env-mini': 'Macintosh HD: 99% used, 4.6 GB free of 465 GB.'
    })
  })

  test('a machine that stops answering with a full disk: no alert, and none again when it is back', async () => {
    let away = false
    const sim = fleet({ remote: minutely(() => 5), hang: () => away })
    await sim.advance(70_000)
    assert.deepEqual(sim.notices.map((n) => n.title), ['Mac mini: disk critical'])
    away = true
    await sim.advance(5 * 60_000)
    assert.equal(sim.state('env-mini').online, false)
    assert.equal('disk' in sim.state('env-mini').health, false)
    away = false
    await sim.advance(5 * 60_000)
    assert.deepEqual([sim.state('env-mini').online, sim.state('env-mini').health.disk, sim.notices.length], [true, 'critical', 1])
  })

  test('started again with a disk still full: told once more, from the first log read, as memory is', async () => {
    const sim = fleet({ remote: minutely(() => 5), local: minutely(() => 4) })
    await sim.advance(70_000)
    assert.deepEqual(sim.notices.map((n) => n.id).sort(), ['env-mini', LOCAL_ID].sort())
    sim.restart()
    await sim.advance(5 * 60_000)
    assert.deepEqual(sim.notices.slice(2).map((n) => n.id).sort(), ['env-mini', LOCAL_ID].sort())
  })

  test('a machine on 1.6 is judged and alerted on as well, but for a Mac, which counted as used what macOS clears by itself', async () => {
    for (const [platform, level, alerts] of [['linux', 'critical', 1], ['darwin', 'ok', 0]] as const) {
      const sim = fleet({ remote: minutely(() => 5), encode: v161.encodeBeacon as typeof encodeBeacon, platform })
      await sim.advance(70_000)
      const { health, system } = sim.state('env-mini')
      assert.deepEqual([health.disk, sim.notices.length, system?.disk?.volumes?.length], [level, alerts, 1], platform)
    }
  })
})
