// 1.2 in the panel's data-binding layer (panel/fleet-binding.mjs): network, disk, GPU and battery
// on each machine, the process list model, and asking for processes. Every value here is invented.
import { assert, describe, test } from 'orca/testing'
import { createFleetBinding, mergeColumns, toFleet, toProcessList, type FleetOrca } from '../panel/fleet-binding.mjs'
import { flush } from './helpers.ts'

const NOW = 1_800_000_000_000
const MIN = 60_000
const t30 = Array.from({ length: 30 }, (_, i) => NOW - (29 - i) * MIN)

const machine = (over: Record<string, unknown> = {}) => ({
  id: 'env-a',
  name: 'Studio',
  kind: 'remote',
  tier: 'full',
  status: 'online',
  online: true,
  host: { platform: 'darwin', cores: 8 },
  cpu: { percent: 10, source: 'beacon', perCore: null, groups: null },
  memory: { total: 64 * 2 ** 30, used: 32 * 2 ** 30, available: 32 * 2 ** 30, percent: 50, source: 'beacon', reliable: true },
  health: { level: 'ok', reasons: [], cpu: 'ok', memory: 'ok' },
  beacon: { state: 'fresh', remotePlugin: 'running' },
  workspaces: { byCpu: [], byMemory: [] },
  system: {
    net: { iface: 'en0', rxBytesPerSec: 4_200_000, txBytesPerSec: 310_000 },
    disk: { totalBytes: 1_000e9, usedBytes: 400e9, readBytesPerSec: 2_000, writeBytesPerSec: 3_000, ioAgeMs: 10_000 },
    gpu: { percent: 12, ageMs: 500 },
    battery: { present: true, percent: 82, state: 'charging', source: 'ac', minutesRemaining: 38, ageMs: 20_000 }
  },
  processes: { state: 'top', reason: null, takenAt: NOW - 8_000, memAgeMs: 50_000, largest: { pid: 70, name: 'Remote Big', mem: 16 * 2 ** 30 } },
  history: { t: t30, cpu: t30.map(() => 10), mem: t30.map(() => 40), rx: t30.map((_, i) => (i === 29 ? 5_000_000 : 1_000_000)), gpu: t30.map(() => 12) },
  ...over
})
const fleetOf = (...machines: unknown[]) => toFleet({ ready: true, error: null, seq: 1, generatedAt: NOW, mode: 'fast', intervalMs: 5_000, historyWindowMs: 30 * MIN, cli: null, thresholds: { cpu: { busy: 70, strained: 85, critical: 95 }, memory: { busy: 75, strained: 88, critical: 95 } }, machines } as never, NOW)

describe('a machine\'s network, disk, GPU and battery', () => {
  test('figures, ages and history series', () => {
    const m = fleetOf(machine()).machines[0]!
    assert.deepEqual([m.net?.iface, m.net?.rxBytesPerSec, m.net?.txBytesPerSec, m.net?.ageSec], ['en0', 4_200_000, 310_000, null])
    assert.equal(m.net?.rx.trend.live?.v, 5_000_000)
    assert.equal(m.net?.rx.stats?.peak, 5_000_000)
    assert.deepEqual([m.net?.tx.trend.points, m.net?.tx.trend.live], [[], null], 'no tx column: an empty series')
    assert.deepEqual([m.disk?.usedPct, m.disk?.freeBytes, m.disk?.ioAgeSec, m.disk?.spaceAgeSec], [40, 600e9, 10, null])
    assert.deepEqual([m.gpu?.pct, m.gpu?.ageSec, m.gpu?.trend.points[0]?.v], [12, null, 12])
    assert.deepEqual([m.battery?.present, m.battery?.pct, m.battery?.state, m.battery?.source, m.battery?.minutesRemaining, m.battery?.ageSec], [true, 82, 'charging', 'ac', 38, 20])
  })

  test('each GPU in the order of its id, with its own figures and history', () => {
    const gb = 2 ** 30
    const gpu = (over: Record<string, unknown>) => ({ percent: null, name: null, memUsedBytes: null, memTotalBytes: null, tempC: null, powerW: null, powerLimitW: null, clockMhz: null, cores: null, ...over })
    const devices = [
      gpu({ id: '0000:41:00.0', name: 'NVIDIA RTX A6000', percent: 0, memUsedBytes: 12 * gb, memTotalBytes: 48 * gb, tempC: 38.4, powerW: 22.6, powerLimitW: 300 }),
      gpu({ id: '0000:01:00.0', name: 'NVIDIA RTX A6000', percent: 97 })
    ]
    // The second GPU was idle until the last reading, and the first at work until then.
    const gpus = { '0000:01:00.0': t30.map((_, i) => (i === 29 ? 97 : 0)), '0000:41:00.0': t30.map((_, i) => (i === 29 ? 0 : 60)) }
    const m = fleetOf(machine({ system: { ...machine().system, gpu: { percent: 97, devices, ageMs: 5_000 }, temp: { cpuC: 60, gpuC: 84 } }, history: { t: t30, cpu: [], mem: [], gpus } })).machines[0]!
    const [first, second] = m.gpu!.devices
    assert.deepEqual([first?.id, first?.pct, first?.trend.live?.v, first?.stats?.peak], ['0000:01:00.0', 97, 97, 97])
    assert.deepEqual([first?.memUsedBytes, first?.memPct, first?.tempC, first?.powerW, first?.cores], [null, null, null, null, null], 'what it does not report is not 0')
    assert.deepEqual([second?.pct, second?.memPct, second?.tempC, second?.powerW, second?.powerLimitW, second?.stats?.peak], [0, 25, 38, 22.6, 300, 60])
    assert.deepEqual([m.gpu?.pct, m.gpu?.ageSec, m.gpu?.trend.live?.v, m.gpu?.stats?.peak, Math.round(m.gpu!.stats!.avg)], [97, 5, 97, 97, 61], 'the busiest at each reading')
    const hidden = fleetOf(machine({ system: { gpu: { percent: 88, devices: [gpu({ id: '0x1', percent: 5 })] } } })).machines[0]!
    assert.equal(hidden.gpu?.pct, 5, 'the busiest of those shown, never one that is not')
    const idle = fleetOf(machine({ system: { gpu: { percent: 0, devices: [gpu({ id: '0x1', percent: 0 })] } }, history: { t: t30, cpu: [], mem: [], gpus: { '0x1': t30.map(() => 0) } } })).machines[0]!
    assert.deepEqual([idle.gpu?.pct, idle.gpu?.trend.live?.v, idle.gpu?.trend.points.length], [0, 0, 29], 'idle is a reading, not a gap')
  })

  test('a machine that gives one percentage (before 1.7) has one GPU, with its history and the GPU temperature', () => {
    const m = fleetOf(machine({ system: { ...machine().system, temp: { cpuC: 60, gpuC: 71 } } })).machines[0]!
    assert.equal(m.gpu?.devices.length, 1)
    const [only] = m.gpu!.devices
    assert.deepEqual([only?.id, only?.name, only?.pct, only?.tempC, only?.off, only?.stats?.peak], [null, null, 12, 71, false, 12])
    const off = fleetOf(machine({ system: { ...machine().system, temp: { cpuC: 60, gpuC: null, gpuOff: true } } })).machines[0]!
    assert.deepEqual([off.gpu?.devices[0]?.tempC, off.gpu?.devices[0]?.off], [null, true])
  })

  test('GPUs that say nothing of their use have no busiest one; hostile ones are bounded', () => {
    const m = (gpu: unknown) => fleetOf(machine({ system: { gpu }, history: { t: [], cpu: [], mem: [] } })).machines[0]!.gpu
    assert.deepEqual([m({ percent: null, devices: [{ id: '0x1', name: 'NVIDIA H100' }] })?.pct, m({ percent: null, devices: [{ id: '0x1' }] })?.devices[0]?.pct], [null, null])
    assert.equal(m({ percent: null }), null)
    assert.equal(m({ percent: null, devices: 'x' }), null)
    const [d] = m({ percent: 5, devices: [{ id: '0x1', name: `A\u202eB${'n'.repeat(90)}`, percent: 900, memUsedBytes: 9, memTotalBytes: 3, tempC: 900, powerW: -1, clockMhz: 'fast' }, null, { id: 7 }] })!.devices
    assert.deepEqual([d?.name?.length, d?.name?.includes('\u202e'), d?.pct, d?.memPct, d?.tempC, d?.powerW, d?.clockMhz], [48, false, 100, 100, null, null, null])
    assert.equal(m({ percent: 5, devices: Array.from({ length: 40 }, (_, i) => ({ id: `0x${i}` })) })?.devices.length, 16)
  })

  test('temperatures: whole °C in range, the zone and powered-down flags, null offline', () => {
    const sys = (temp: unknown) => ({ ...machine().system, temp })
    const m = (temp: unknown, over: Record<string, unknown> = {}) => fleetOf(machine({ system: sys(temp), ...over })).machines[0]!.temp
    assert.deepEqual(m({ cpuC: 61.6, gpuC: 70, ageMs: 10_000 }), { cpuC: 62, gpuC: 70, cpuZone: false, gpuOff: false, ageSec: 10 })
    assert.deepEqual(m({ cpuC: 41, gpuC: null, cpuZone: true }), { cpuC: 41, gpuC: null, cpuZone: true, gpuOff: false, ageSec: null })
    assert.deepEqual(m({ cpuC: 53, gpuC: null, gpuOff: true }), { cpuC: 53, gpuC: null, cpuZone: false, gpuOff: true, ageSec: null })
    assert.deepEqual(m({ cpuC: null, gpuC: 66, cpuZone: true, gpuOff: true }), { cpuC: null, gpuC: 66, cpuZone: false, gpuOff: false, ageSec: null }, 'flags only with what they are about')
    assert.equal(m({ cpuC: 400, gpuC: '70' }), null, 'out of range or not a number')
    assert.equal(m('hot'), null)
    assert.equal(m(undefined), null)
    assert.equal(m({ cpuC: 60, gpuC: 60 }, { online: false, status: 'offline' }), null)
  })

  test('none for a machine without them, or offline', () => {
    const none = fleetOf(machine({ system: undefined }), machine({ id: 'env-b', online: false, status: 'offline' })).machines
    for (const m of none) assert.deepEqual([m.net, m.disk, m.gpu, m.battery], [null, null, null, null])
  })

  test('hostile figures are bounded, and text is plain', () => {
    const m = fleetOf(machine({ system: { net: { iface: 'en0‮evil', rxBytesPerSec: -5, txBytesPerSec: 'fast' }, disk: { totalBytes: 100, usedBytes: 500, readBytesPerSec: NaN }, gpu: { percent: 900 }, battery: { present: true, percent: -3, state: 'toString', source: 'constructor', minutesRemaining: -1 } } })).machines[0]!
    assert.deepEqual([m.net?.iface, m.net?.rxBytesPerSec, m.net?.txBytesPerSec], ['en0�evil', null, null])
    assert.deepEqual([m.disk?.usedBytes, m.disk?.usedPct, m.disk?.readBytesPerSec], [100, 100, null])
    assert.equal(m.gpu?.pct, 100)
    assert.deepEqual([m.battery?.pct, m.battery?.state, m.battery?.source, m.battery?.minutesRemaining], [0, null, null, null])
    const bare = fleetOf(machine({ system: { net: { iface: 5 }, disk: null, gpu: { percent: 'x' }, battery: { present: 'yes' } } })).machines[0]!
    assert.deepEqual([bare.net, bare.disk, bare.gpu, bare.battery], [null, null, null, null])
  })

  test('the process summary: top list, age, and the largest process with its share of RAM', () => {
    const m = fleetOf(machine()).machines[0]!
    assert.deepEqual(m.processes, { state: 'top', reason: null, topList: true, takenAt: NOW - 8_000, ageSec: 8, memAgeSec: 58, largest: { pid: 70, name: 'Remote Big', memBytes: 16 * 2 ** 30, memPct: 25 } })
    const outdated = fleetOf(machine({ processes: { state: 'unavailable', reason: 'outdated', takenAt: null } })).machines[0]!
    assert.deepEqual([outdated.processes.state, outdated.processes.reason, outdated.processes.largest], ['unavailable', 'outdated', null])
    const hostile = fleetOf(machine({ processes: { state: 'evil', reason: 'toString', largest: { pid: 1.5, name: 'x', mem: 5 } } })).machines[0]!
    assert.deepEqual([hostile.processes.state, hostile.processes.reason, hostile.processes.largest], ['unavailable', null, null])
    const carried = fleetOf(machine({ processes: { state: 'top', reason: null, takenAt: NOW - 8_000, largestAt: NOW - 180_000, memAgeMs: 170_000, largest: { pid: 70, name: 'Remote Big', mem: 2 ** 30 } } })).machines[0]!
    assert.equal(carried.processes.memAgeSec, 180, 'its real age, from when its figure was read')
    const expired = fleetOf(machine({ processes: { state: 'top', reason: null, takenAt: NOW, largestAt: null, memAgeMs: null, largest: null } })).machines[0]!
    assert.deepEqual([expired.processes.largest, expired.processes.memAgeSec], [null, null])
    const missing = fleetOf(machine({ processes: undefined })).machines[0]!
    assert.equal(missing.processes.state, 'unavailable')
  })

  test('history columns merge with the 1.2 ones kept where either side has them', () => {
    const merged = mergeColumns({ t: [1, 2], cpu: [1, 2], mem: [1, 2], gpu: [5, 6] }, { t: [3], cpu: [3], mem: [3], rx: [100] }, 60_000)
    assert.deepEqual(merged, { t: [1, 2, 3], cpu: [1, 2, 3], mem: [1, 2, 3], rx: [null, null, 100], gpu: [5, 6, null] })
  })

  test("each GPU's history merges by its id: a gap where it was not there, gone once it is all gap", () => {
    const at = (t: number[], gpus: Record<string, (number | null)[]>) => ({ t, cpu: t, mem: t, gpus })
    const merged = mergeColumns(at([1, 2], { '0x1': [10, 20], '0x2': [0, 90] }), at([3], { '0x1': [30], '0x3': [5] }), 60_000)
    assert.deepEqual(merged.gpus, { '0x1': [10, 20, 30], '0x2': [0, 90, null], '0x3': [null, null, 5] })
    assert.deepEqual(mergeColumns(merged, { t: [4], cpu: [4], mem: [4] }, 60_000).gpus?.['0x1'], [10, 20, 30, null])
    assert.deepEqual(mergeColumns(merged, at([10], { '0x1': [40] }), 7).gpus, { '0x1': [30, 40], '0x3': [5, null] }, 'the second has left the window')
    assert.equal(mergeColumns({ t: [1], cpu: [1], mem: [1] }, { t: [2], cpu: [2], mem: [2] }, 60_000).gpus, undefined)
    let restless = mergeColumns(undefined, undefined, 60_000)
    for (let i = 1; i <= 40; i += 1) restless = mergeColumns(restless, at([i], { [`0x${i}`]: [i] }), 60_000)
    assert.deepEqual([Object.keys(restless.gpus!).length, restless.gpus!['0x40']?.at(-1), restless.gpus!['0x1']], [16, 40, undefined], 'those seen last')
  })
})

const answer = (over: Record<string, unknown> = {}) => ({
  machineId: 'local',
  state: 'ok',
  reason: null,
  scope: 'full',
  takenAt: NOW - 2_000,
  ageMs: 0,
  cpuWindowMs: 5_000,
  memAgeMs: 1_000,
  energyWindowMs: 5_000,
  total: 4,
  columns: {
    pid: [10, 11, 12, 13],
    ppid: [1, 1, 10, 1],
    name: ['Example Editor', 'example-helper', 'Zeta', 'alpha'],
    user: ['example', 'root', 'example', null],
    cpu: [5, 50, null, 0.5],
    mem: [400, 900, 100, null],
    energy: [1, 9, null, 0],
    start: [100, 101, 102, 103]
  },
  ...over
})

describe('the process list model', () => {
  test('sorted by memory by default, the largest marked, ages in seconds', () => {
    const list = toProcessList(answer(), {}, NOW)
    assert.deepEqual(list.rows.map((r) => r.pid), [11, 10, 12, 13], 'no figure last')
    assert.deepEqual([list.sort, list.state, list.scope, list.topList, list.ageSec, list.cpuWindowSec, list.count, list.shown, list.total], [{ key: 'mem', dir: 'desc' }, 'ok', 'full', false, 2, 5, 4, 4, 4])
    assert.deepEqual(list.largest, { pid: 11, name: 'example-helper', memBytes: 900 })
    assert.deepEqual(list.rows.filter((r) => r.largest).map((r) => r.pid), [11])
  })

  test('every sort key, either way, with rows without a figure last whichever way', () => {
    const order = (sort: string, dir?: 'asc' | 'desc') => toProcessList(answer(), { sort: sort as never, dir }, NOW).rows.map((r) => r.pid)
    assert.deepEqual(order('name'), [13, 10, 11, 12], 'names ignore case')
    assert.deepEqual(order('name', 'desc'), [12, 11, 10, 13])
    assert.deepEqual(order('cpu'), [11, 10, 13, 12])
    assert.deepEqual(order('cpu', 'asc'), [13, 10, 11, 12])
    assert.deepEqual(order('user'), [10, 12, 11, 13])
    assert.deepEqual(order('pid', 'desc'), [13, 12, 11, 10])
    assert.deepEqual(order('energy'), [11, 10, 13, 12])
    assert.deepEqual(order('nonsense'), [11, 10, 12, 13], 'an unknown key sorts by memory')
  })

  test('a text filter on name, user or pid; the largest stays marked whatever is shown', () => {
    assert.deepEqual(toProcessList(answer(), { query: '  EXAMPLE ' }, NOW).rows.map((r) => r.pid), [11, 10, 12])
    assert.deepEqual(toProcessList(answer(), { query: 'root' }, NOW).rows.map((r) => r.pid), [11])
    assert.deepEqual(toProcessList(answer(), { query: '1' }, NOW).rows.map((r) => r.pid), [11, 10, 12, 13])
    const filtered = toProcessList(answer(), { query: 'zeta' }, NOW)
    assert.deepEqual([filtered.shown, filtered.count, filtered.largest?.pid], [1, 4, 11])
  })

  test('a paired Mac\'s top list says so, with how many processes it has in all', () => {
    const list = toProcessList(answer({ scope: 'top', total: 640, memAgeMs: 50_000 }), {}, NOW)
    assert.deepEqual([list.topList, list.total, list.count, list.memAgeSec], [true, 640, 4, 50])
  })

  test('hostile columns: bad pids and duplicates dropped, text plain, figures bounded', () => {
    const list = toProcessList(answer({ columns: { pid: [1, 1, -2, 2.5, '3', 4], name: ['a‮b\u0007', 'dup', 'neg', 'frac', 'str', 7], user: [{}, 'x', 'x', 'x', 'x', 'u'.repeat(99)], cpu: [-1, 0, 0, 0, 0, 'x'], mem: [Infinity, 0, 0, 0, 0, 5], energy: [], start: [] } }), {}, NOW)
    assert.deepEqual(list.rows.map((r) => r.pid), [4, 1])
    const first = list.rows.find((r) => r.pid === 1)!
    assert.deepEqual([first.name, first.user, first.cpuPct, first.memBytes], ['a�b', null, null, null])
    const four = list.rows.find((r) => r.pid === 4)!
    assert.deepEqual([four.name, four.user?.length, four.memBytes], ['4', 32, 5])
  })

  test('states: loading, waiting, unavailable with its reason, and errors', () => {
    assert.equal(toProcessList(null).state, 'loading')
    assert.deepEqual([toProcessList(answer({ state: 'waiting', columns: undefined })).state, toProcessList(answer({ state: 'waiting' })).rows.length], ['waiting', 0])
    const off = toProcessList(answer({ state: 'unavailable', reason: 'publishing-off' }))
    assert.deepEqual([off.state, off.reason, off.rows.length], ['unavailable', 'publishing-off', 0])
    assert.equal(toProcessList(answer({ state: 'unavailable', reason: '__proto__' })).reason, null)
    const failed = toProcessList({ state: 'error', error: 'timeout‮', machineId: 'local' })
    assert.deepEqual([failed.state, failed.error], ['error', 'timeout�'])
    assert.equal(toProcessList({ state: 'bogus' }).state, 'error')
  })
})

describe('asking for processes', () => {
  function setup() {
    const timers: { fn: () => void; ms: number; live: boolean }[] = []
    let visible = true
    let onVisible: (() => void) | null = null
    const requests: { name: string; input: unknown }[] = []
    let hold: ((value: unknown) => void) | null = null
    let fail = false
    const orca: FleetOrca = {
      plugin: {
        request: (name: string, input?: unknown) => {
          requests.push({ name, input })
          if (name === 'fleet.processes') {
            if (fail) return Promise.reject(Object.assign(new Error('no'), { code: 'timeout' }))
            return new Promise((resolve) => (hold = resolve))
          }
          return new Promise(() => {})
        },
        on: () => ({ dispose: () => {} })
      }
    }
    const binding = createFleetBinding(orca, {
      setInterval: (fn: () => void, ms: number) => {
        const timer = { fn, ms, live: true }
        timers.push(timer)
        return timer
      },
      clearInterval: (handle: unknown) => void ((handle as { live: boolean }).live = false),
      isVisible: () => visible,
      onVisibilityChange: (handler: () => void) => {
        onVisible = handler
        return () => (onVisible = null)
      }
    })
    const asks = () => requests.filter((r) => r.name === 'fleet.processes').length
    const answerWith = async (value: unknown) => {
      hold?.(value)
      hold = null
      await flush()
    }
    return { binding, timers, asks, answerWith, hide: () => (visible = false), show: () => { visible = true; onVisible?.() }, requests, failNext: () => (fail = true) }
  }

  test('now, then every 5 s for this computer and 10 s for a paired Mac, never two at once', async () => {
    const t = setup()
    const got: unknown[] = []
    const stop = t.binding.watchProcesses('local', (a) => got.push(a))
    assert.equal(t.asks(), 1)
    const timer = t.timers.find((x) => x.ms === 5_000 && x.live && x.fn.name !== 'heartbeat')!
    timer.fn()
    assert.equal(t.asks(), 1, 'one still out')
    await t.answerWith({ state: 'ok', machineId: 'local' })
    assert.equal(got.length, 1)
    timer.fn()
    assert.equal(t.asks(), 2)
    stop()
    assert.equal(timer.live, false)
    await t.answerWith({ state: 'ok' })
    assert.equal(got.length, 1, 'nothing after stop')
    t.binding.watchProcesses('env-a', () => {})
    assert.ok(t.timers.some((x) => x.ms === 10_000 && x.live))
    assert.deepEqual(t.requests.at(-1), { name: 'fleet.processes', input: { id: 'env-a' } })
  })

  test('not while hidden; at once when shown again', async () => {
    const t = setup()
    t.hide()
    t.binding.watchProcesses('local', () => {})
    assert.equal(t.asks(), 0)
    t.show()
    assert.equal(t.asks(), 1)
  })

  test('a failed request reaches the listener as an error, not a throw', async () => {
    const t = setup()
    t.failNext()
    const answers = await t.binding.processes('local')
    assert.deepEqual(answers, { state: 'error', error: 'timeout', machineId: 'local' })
    t.binding.dispose()
    assert.equal((await t.binding.processes('local')).state, 'error')
  })
})
