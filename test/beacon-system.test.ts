// The beacon's 1.2 keys (src/beacon.ts): network, disk, GPU, battery and the process-line flag,
// round trip, hostile values, how a line too long sheds them, and 1.0.0 / 1.1.0 both ways.
import { assert, describe, test } from 'orca/testing'
import { BEACON_PREFIX, decodeBeacon, encodeBeacon } from '../src/beacon.ts'
import { gpuDevice } from '../src/mac-system.ts'
import type { GpuDevice, MacSystem } from '../src/model.ts'
import * as v100 from './fixtures/beacon-1.0.0.ts'
import * as v110 from './fixtures/beacon-1.1.0.ts'
import * as v161 from './fixtures/beacon-1.6.1.ts'
import { localSample, macMemory } from './helpers.ts'

const meta = { run: 'run-a', seq: 7, intervalMs: 5_000 }
const SYSTEM: MacSystem = {
  net: { iface: 'en0', rxBytesPerSec: 4_200_000, txBytesPerSec: 310_000 },
  disk: { totalBytes: 994_662_584_320, usedBytes: 412_000_000_000, spaceAgeMs: 35_000, readBytesPerSec: 2_100_000, writeBytesPerSec: 640_000, ioAgeMs: 5_000 },
  gpu: { percent: 12, ageMs: 10_000 },
  battery: { present: true, percent: 82, state: 'charging', source: 'ac', minutesRemaining: 38, ageMs: 20_000 }
}
const mac = () => localSample({ platform: 'darwin', macMemory: macMemory(), system: SYSTEM })

describe('the 1.2 keys', () => {
  test('round-trip, with ages and the process-line flag', () => {
    const line = encodeBeacon(mac(), { ...meta, processes: true })!
    assert.ok(line.length < 1_200, `${line.length} characters`)
    const back = decodeBeacon(line)!
    assert.deepEqual(back.system, SYSTEM)
    assert.equal(back.publishesProcesses, true)
    assert.equal(decodeBeacon(encodeBeacon(mac(), meta))!.publishesProcesses, undefined, 'absent unless set')
  })

  test('a Mac without a battery, and figures not read yet', () => {
    const system: MacSystem = { net: { iface: 'utun3', rxBytesPerSec: null, txBytesPerSec: null }, disk: { totalBytes: null, usedBytes: null, readBytesPerSec: 5, writeBytesPerSec: null }, gpu: null, battery: { present: false, percent: null, state: null, source: 'ac', minutesRemaining: null } }
    const back = decodeBeacon(encodeBeacon(localSample({ system }), meta))!
    assert.deepEqual(back.system, system)
  })

  test('a beacon without them decodes as before, without the keys', () => {
    const back = decodeBeacon(encodeBeacon(localSample(), meta))!
    assert.equal('system' in back, false)
    assert.equal('publishesProcesses' in back, false)
  })

  test('hostile values are bounded or dropped, never trusted', () => {
    const wire = (extra: Record<string, unknown>) => {
      const base = JSON.parse(encodeBeacon(localSample(), meta)!.slice(BEACON_PREFIX.length)) as Record<string, unknown>
      return decodeBeacon(BEACON_PREFIX + JSON.stringify({ ...base, ...extra }))!
    }
    assert.equal(wire({ nw: { i: 'en0;rm', r: 1 } }).system, undefined, 'an interface that is not plain')
    assert.deepEqual(wire({ nw: { i: 'en0', r: -5, t: 1e20, a: 'x' } }).system?.net, { iface: 'en0', rxBytesPerSec: null, txBytesPerSec: null, ageMs: 3_600_000 })
    assert.deepEqual(wire({ dk: { s: 100, u: 5_000, r: 'fast' } }).system, undefined, 'used past the size, and no rate: nothing')
    assert.deepEqual(wire({ dk: { s: 1_000, u: 400, sa: -9 } }).system?.disk, { totalBytes: 1_000, usedBytes: 400, spaceAgeMs: 0, readBytesPerSec: null, writeBytesPerSec: null })
    assert.equal(wire({ gp: { u: 101 } }).system, undefined)
    assert.equal(wire({ gp: [12] }).system, undefined)
    assert.deepEqual(wire({ bt: { b: 1, p: 250, st: 'toString', ps: 'constructor', m: -1 } }).system?.battery, { present: true, percent: null, state: null, source: null, minutesRemaining: null })
    assert.equal(wire({ bt: { b: 'yes' } }).system, undefined)
    assert.deepEqual(wire({ bt: { b: 0, p: 50, st: 'c', m: 10 } }).system?.battery, { present: false, percent: null, state: null, source: null, minutesRemaining: null }, 'no battery: no charge either')
    assert.equal(wire({ pl: true }).publishesProcesses, undefined, 'only the literal 1')
  })

  test('a line too long sheds per-core values, then these keys, before any text', () => {
    const big = localSample({ cores: 1_500, cpu: { total: 50, perCore: Array.from({ length: 1_500 }, () => 50) }, system: SYSTEM })
    const shed = decodeBeacon(encodeBeacon(big, meta)!)!
    assert.equal(shed.perCore, null)
    assert.deepEqual(shed.system, SYSTEM, 'per-core values went first')
    const tight = encodeBeacon(localSample({ hostname: 'h'.repeat(200), system: SYSTEM, macMemory: macMemory() }), meta, 700)!
    const back = decodeBeacon(tight)!
    assert.equal(back.system, undefined)
    assert.ok(back.macMemory, 'the memory figures stay')
  })
})

describe('compatibility', () => {
  test('1.0.0 and 1.1.0 read a 1.2 beacon as they always read beacons', () => {
    const line = encodeBeacon(mac(), { ...meta, processes: true })!
    const sample = mac()
    for (const old of [v100, v110]) {
      const back = old.decodeBeacon(line, 1_800_000_000_123)!
      assert.deepEqual([back.run, back.seq, back.cpu, back.memTotal, back.cores], ['run-a', 7, sample.cpu!.total, sample.memory.total, sample.cores])
      assert.equal(old.readBeacons([{ ts: 1, level: 'info', line }]).length, 1)
    }
    assert.deepEqual(v110.decodeBeacon(line)!.macMemory, decodeBeacon(line)!.macMemory, '1.1.0 still reads the Mac memory')
  })

  test('this version reads 1.0.0 and 1.1.0 beacons exactly as they did, with nothing of 1.2', () => {
    for (const old of [v100, v110]) {
      const line = old.encodeBeacon(localSample({ platform: 'darwin' }), meta)!
      const back = decodeBeacon(line)!
      assert.equal(back.system, undefined)
      assert.equal(back.publishesProcesses, undefined)
      assert.deepEqual({ ...back, macMemory: undefined }, { ...old.decodeBeacon(line)!, macMemory: undefined })
    }
    const withMemory = v110.encodeBeacon(localSample({ platform: 'darwin', macMemory: macMemory() }), meta)!
    assert.deepEqual(decodeBeacon(withMemory)!.macMemory, v110.decodeBeacon(withMemory)!.macMemory)
  })
})

describe('the 1.3 key: Windows memory', () => {
  const gb = 2 ** 30
  const WIN: MacSystem = {
    ...SYSTEM,
    battery: { present: false, percent: null, state: null, source: 'ac', minutesRemaining: null },
    winMemory: { available: 70 * gb, committed: 40 * gb, commitLimit: 110 * gb, cached: 50 * gb, pagedPool: gb, nonPagedPool: gb / 2 }
  }
  const win = (system: MacSystem = WIN) => localSample({ platform: 'win32', system })

  test('round-trip, with the age of a carried reading', () => {
    assert.deepEqual(decodeBeacon(encodeBeacon(win(), meta)!)!.system, WIN)
    const carried: MacSystem = { ...WIN, winMemory: { ...WIN.winMemory!, cached: null, ageMs: 5_000 } }
    assert.deepEqual(decodeBeacon(encodeBeacon(win(carried), meta)!)!.system, carried)
    const only: MacSystem = { net: null, disk: null, gpu: null, battery: null, winMemory: WIN.winMemory }
    assert.deepEqual(decodeBeacon(encodeBeacon(win(only), meta)!)!.system, only, 'on its own')
    assert.equal('winMemory' in decodeBeacon(encodeBeacon(mac(), meta)!)!.system!, false, 'absent elsewhere')
  })

  test('hostile values are bounded or dropped', () => {
    const line = (wm: unknown) => `${BEACON_PREFIX}${JSON.stringify({ ...JSON.parse(encodeBeacon(win(), meta)!.slice(BEACON_PREFIX.length)), wm })}`
    assert.equal(decodeBeacon(line({ a: -1 }))!.system!.winMemory, undefined, 'no available figure')
    assert.equal(decodeBeacon(line({ a: 2 ** 60 }))!.system!.winMemory, undefined)
    assert.equal(decodeBeacon(line('x'))!.system!.winMemory, undefined)
    const odd = decodeBeacon(line({ a: gb, c: 9 * gb, cl: 4 * gb, k: 'x', pp: -1, np: 2 ** 61, ag: 'old' }))!.system!.winMemory!
    assert.deepEqual(odd, { available: gb, committed: null, commitLimit: 4 * gb, cached: null, pagedPool: null, nonPagedPool: null, ageMs: 3_600_000 })
  })

  test('a line too long sheds it with the other system keys, and older versions ignore it', () => {
    const room = encodeBeacon(localSample({ platform: 'win32' }), meta)!.length + 10
    const tight = decodeBeacon(encodeBeacon(win(), meta, room)!)!
    assert.equal(tight.system, undefined)
    const line = encodeBeacon(win(), meta)!
    for (const old of [v100, v110]) assert.equal(old.decodeBeacon(line)!.memTotal, win().memory.total)
  })
})

describe('the 1.5 key: temperatures', () => {
  const HOT: MacSystem = { ...SYSTEM, temp: { cpuC: 68, gpuC: 75, ageMs: 10_000 } }
  const raw = (tp: unknown) => `${BEACON_PREFIX}${JSON.stringify({ ...JSON.parse(encodeBeacon(mac(), meta)!.slice(BEACON_PREFIX.length)), tp })}`

  test('round-trip: both figures, a thermal zone, a GPU at rest, on its own', () => {
    assert.deepEqual(decodeBeacon(encodeBeacon(localSample({ system: HOT }), meta)!)!.system, HOT)
    const zone: MacSystem = { ...SYSTEM, temp: { cpuC: 41, gpuC: null, cpuZone: true } }
    assert.deepEqual(decodeBeacon(encodeBeacon(localSample({ system: zone }), meta)!)!.system, zone)
    const off: MacSystem = { ...SYSTEM, temp: { cpuC: 53, gpuC: null, gpuOff: true } }
    assert.deepEqual(decodeBeacon(encodeBeacon(localSample({ system: off }), meta)!)!.system, off)
    const only: MacSystem = { net: null, disk: null, gpu: null, battery: null, temp: { cpuC: 50, gpuC: null } }
    assert.deepEqual(decodeBeacon(encodeBeacon(localSample({ system: only }), meta)!)!.system, only)
    assert.equal('temp' in decodeBeacon(encodeBeacon(mac(), meta)!)!.system!, false, 'absent when not read')
  })

  test('hostile values are bounded or dropped', () => {
    assert.equal(decodeBeacon(raw({ c: 300, g: -4 }))!.system!.temp, undefined)
    assert.equal(decodeBeacon(raw('hot'))!.system!.temp, undefined)
    assert.deepEqual(decodeBeacon(raw({ c: 61.6, z: 'yes', o: 1, g: 70 }))!.system!.temp, { cpuC: 62, gpuC: 70 }, 'a GPU with a figure is not off; only the literal 1')
    assert.deepEqual(decodeBeacon(raw({ g: 40, z: 1, a: 'old' }))!.system!.temp, { cpuC: null, gpuC: 40, ageMs: 3_600_000 }, 'no zone without a CPU figure')
  })

  test('a line too long sheds it with the other system keys, and older versions ignore it', () => {
    const room = encodeBeacon(localSample(), meta)!.length + 10
    assert.equal(decodeBeacon(encodeBeacon(localSample({ system: HOT }), meta, room)!)!.system, undefined)
    const line = encodeBeacon(localSample({ system: HOT }), meta)!
    for (const old of [v100, v110]) assert.equal(old.decodeBeacon(line)!.memTotal, localSample().memory.total)
  })
})

describe('the 1.7 key: each GPU', () => {
  const gb = 2 ** 30
  const A6000 = gpuDevice('0000:01:00.0', { name: 'NVIDIA RTX A6000', percent: 97, memUsedBytes: 41 * gb, memTotalBytes: 48 * gb, tempC: 84, powerW: 296.4, powerLimitW: 300 })
  const M1 = gpuDevice('0x100000b38', { name: 'Apple M1 Max', percent: 12, memUsedBytes: 1.5 * gb, powerW: 3.2, clockMhz: 648, cores: 32 })
  const withGpus = (...devices: GpuDevice[]): MacSystem => ({ ...SYSTEM, gpu: { percent: Math.max(...devices.map((d) => d.percent ?? 0)), devices, ageMs: 10_000 }, temp: { cpuC: 60, gpuC: 84 } })
  const line = (system: MacSystem, max?: number) => encodeBeacon(localSample({ system }), meta, max)!
  const wireOf = (text: string) => JSON.parse(text.slice(BEACON_PREFIX.length)) as Record<string, unknown>
  const raw = (gd: unknown, gp: unknown = undefined) => decodeBeacon(`${BEACON_PREFIX}${JSON.stringify({ ...wireOf(line(SYSTEM)), gp, gd })}`)!.system!.gpu
  /** `n` GPUs whose every figure is as long as it can be. */
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...A6000, id: `0000:${(i + 16).toString(16)}:00.0`, name: `NVIDIA RTX PRO 6000 Blackwell Max-Q Workstation ${i}`, clockMhz: 2_100, cores: 24_064 }))

  test('round-trip: a row each, nulls at the end left off', () => {
    const system = withGpus(A6000, M1, gpuDevice('0000:03:00.0', { percent: 4 }))
    assert.deepEqual(decodeBeacon(line(system))!.system, system)
    assert.deepEqual(wireOf(line(system)).gd, [
      ['0000:01:00.0', 'NVIDIA RTX A6000', 97, 41 * 1024, 48 * 1024, 84, 296.4, 300],
      ['0x100000b38', 'Apple M1 Max', 12, 1536, null, null, 3.2, null, 648, 32],
      ['0000:03:00.0', null, 4]
    ])
    const silent: MacSystem = { ...SYSTEM, gpu: { percent: null, devices: [gpuDevice('0000:00:09.0', { name: 'NVIDIA H100 80GB HBM3', tempC: 33 })], ageMs: 5_000 } }
    assert.deepEqual(decodeBeacon(line(silent))!.system, silent, 'none says how busy it is')
    assert.equal('gd' in wireOf(line(SYSTEM)), false, 'absent where only the one figure is known')
  })

  test('1.6 reads the busiest and the hottest from it as before; this version reads 1.6, with no list', () => {
    const system = withGpus(A6000, M1)
    const old = v161.decodeBeacon(line(system))!.system!
    assert.deepEqual(old, { ...system, gpu: { percent: 97, ageMs: 10_000 } })
    for (const older of [v100, v110]) assert.equal(older.decodeBeacon(line(system))!.memTotal, localSample().memory.total)
    const back = decodeBeacon(v161.encodeBeacon(localSample({ system: { ...SYSTEM, temp: { cpuC: 60, gpuC: 84 } } }), meta)!)!
    assert.deepEqual(back.system!.gpu, { percent: 12, ageMs: 10_000 })
    assert.deepEqual(back, v161.decodeBeacon(v161.encodeBeacon(localSample({ system: { ...SYSTEM, temp: { cpuC: 60, gpuC: 84 } } }), meta)!))
    const silent: MacSystem = { ...SYSTEM, gpu: { percent: null, devices: [gpuDevice('0000:00:09.0', { tempC: 33 })], ageMs: 5_000 } }
    assert.equal(v161.decodeBeacon(line(silent))!.system!.gpu, null, 'and takes a machine whose GPUs give no use for one without')
  })

  test('hostile rows are bounded or dropped; what a later version adds at the end is passed over', () => {
    const only = (row: unknown) => raw([row])?.devices?.[0]
    assert.deepEqual(only(['0000:01:00.0', 'A\u202eB', 101, -1, 2 ** 40, 300, 1e6, 0, 'fast', 0]), gpuDevice('0000:01:00.0', { name: only(['0x1', 'A\u202eB'])!.name }))
    assert.equal(only(['0x1', 'A\u202eB'])!.name!.includes('\u202e'), false)
    assert.equal(only(['0x1', 'n'.repeat(500)])!.name!.length, 48)
    assert.equal(only(['0x1', null, null, 2_048, 1_024])!.memUsedBytes, null, 'more used than there is')
    assert.deepEqual(only(['0x1', 'X', 5, 1, 2, 40, 6, 7, 8, 9, 'new', { more: 1 }]), gpuDevice('0x1', { name: 'X', percent: 5, memUsedBytes: 2 ** 20, memTotalBytes: 2 ** 21, tempC: 40, powerW: 6, powerLimitW: 7, clockMhz: 8, cores: 9 }))
    for (const id of ['__proto__', 'constructor', '', 7, null]) assert.equal(raw([[id, 'X', 5]]), null, String(id))
    for (const gd of ['x', {}, [], [7, null, 'x', {}]]) assert.equal(raw(gd), null, JSON.stringify(gd))
    assert.deepEqual(raw([['0x1', 'X', 5], ['0x1', 'Y', 9]])!.devices!.map((d) => d.name), ['X'], 'an id only once')
    assert.equal(raw(Array.from({ length: 40 }, (_, i) => [`0x${i}`, null, 1]))!.devices!.length, 16)
    assert.deepEqual(raw([['0x1', 'X', 5]], { u: 'x' }), { percent: null, devices: [gpuDevice('0x1', { name: 'X', percent: 5 })] })
  })

  test("a line too long sheds the GPUs' names first, then the list, before anything there was already", () => {
    const system = withGpus(...many(16))
    const whole = line(system)
    assert.ok(whole.length < 3_000, `${whole.length} characters for 16 GPUs`)
    const unnamed = decodeBeacon(line(system, whole.length - 1))!
    assert.deepEqual(unnamed.system!.gpu!.devices, system.gpu!.devices!.map((d) => ({ ...d, name: null })))
    const single = decodeBeacon(line(system, 1_000))!
    assert.deepEqual(single.system!.gpu, { percent: 97, ageMs: 10_000 }, 'the one figure stays')
    assert.notEqual(single.perCore, null)
    assert.deepEqual({ ...single.system, gpu: null }, { ...system, gpu: null })
  })
})
