// A Windows computer's network, disk, GPU and battery (src/win-system.ts), with invented answers
// from a fake PowerShell host.
import { assert, describe, test } from 'orca/testing'
import type { ExecFile } from '../src/mac-memory.ts'
import { gpuDevice, isInterfaceName, SYSTEM_CADENCE, SYSTEM_MAX_AGE } from '../src/mac-system.ts'
import type { SystemReader } from '../src/sampler.ts'
import { NVIDIA_SMI_GPU_ARGS } from '../src/linux-system.ts'
import { interfaceLabel, NVIDIA_RETRY_MS, NVIDIA_TRIES, nvidiaSmiEnv, nvidiaSmiPaths, parseBatteryAnswer, parseDiskAnswer, parseGpuAnswer, parseMemAnswer, parseNetAnswer, parseTempAnswer, systemDriveRoot, WindowsSystemReader, withNvidia } from '../src/win-system.ts'

describe('answers', () => {
  test('net: the adapter and its two counters, or nothing', () => {
    assert.deepEqual(parseNetAnswer({ n: 'Ethernet', rx: 802_678_695_260, tx: 40_040_855_250 }), { name: 'Ethernet', rx: 802_678_695_260, tx: 40_040_855_250 })
    assert.equal(parseNetAnswer({ n: 'x'.repeat(1_000), rx: 0, tx: 0 })?.name.length, 256)
    assert.equal(parseNetAnswer(null), null, 'no adapter with a default gateway, or the read failed')
    assert.equal(parseNetAnswer({ n: '', rx: 1, tx: 2 }), null)
    assert.equal(parseNetAnswer({ n: 7, rx: 1, tx: 2 }), null)
    assert.equal(parseNetAnswer({ n: 'Ethernet', rx: 1.5, tx: 2 }), null, 'not a whole number')
    assert.equal(parseNetAnswer({ n: 'Ethernet', rx: -1, tx: 2 }), null)
    assert.equal(parseNetAnswer({ n: 'Ethernet', rx: 1, tx: 9e20 }), null, 'past a safe integer')
    assert.equal(parseNetAnswer({ n: 'Ethernet', rx: '1', tx: 2 }), null)
    assert.equal(parseNetAnswer({ n: 'Ethernet', rx: 1 }), null)
    assert.equal(parseNetAnswer([{ n: 'Ethernet', rx: 1, tx: 2 }]), null)
    assert.equal(parseNetAnswer('Ethernet'), null)
  })

  test('an adapter name becomes a label a beacon can carry', () => {
    const cases: [string, string][] = [
      ['Ethernet', 'Ethernet'],
      ['Wi-Fi', 'Wi-Fi'],
      ['Ethernet 2', 'Ethernet-2'],
      ['vEthernet (Default Switch)', 'vEthernet-Defaul'],
      ['Local Area Connection* 12', 'Local-Area-Conne'],
      ['Wi-Fi (guest) ', 'Wi-Fi-guest'],
      ['2nd adapter', 'nd-adapter'],
      ['イーサネット 2', 'net'],
      ['Сеть', 'net'],
      ['---', 'net'],
      ['', 'net'],
      ['a', 'a'],
      ['up; rm -rf', 'up-rm--rf']
    ]
    for (const [name, label] of cases) {
      assert.equal(interfaceLabel(name), label, name)
      assert.equal(isInterfaceName(interfaceLabel(name)), true, name)
    }
    assert.equal(isInterfaceName(interfaceLabel('x'.repeat(300))), true)
  })

  test('disk and GPU', () => {
    assert.deepEqual(parseDiskAnswer({ r: 2_000, w: 1_000 }), { read: 2_000, write: 1_000 })
    assert.equal(parseDiskAnswer({ r: 2_000 }), null)
    assert.equal(parseDiskAnswer({ r: 2_000, w: -5 }), null)
    assert.equal(parseDiskAnswer({ r: 2 ** 60, w: 1 }), null)
    assert.equal(parseDiskAnswer(null), null)
    assert.deepEqual(parseGpuAnswer({ p: 37.4 }), { percent: 37 }, 'as a computer whose registry cannot be read answers')
    assert.deepEqual(parseGpuAnswer({ p: 0 }), { percent: 0 })
    assert.deepEqual(parseGpuAnswer({ p: 100, u: 'x', m: null, c: [null, 7, {}] }), { percent: 100 })
    assert.equal(parseGpuAnswer({ p: 250 }), null)
    assert.equal(parseGpuAnswer({ p: -1 }), null)
    assert.equal(parseGpuAnswer({ p: '12' }), null)
    assert.equal(parseGpuAnswer({ p: Number.NaN }), null)
    assert.equal(parseGpuAnswer(null), null, 'no GPU counters, or the first request')
    assert.equal(parseGpuAnswer(12), null)
  })

  const RTX = 'NVIDIA GeForce RTX 4090'
  const gb = 2 ** 30

  test('gpu: each adapter that both the counters and the registry have, by its LUID', () => {
    const answer = {
      p: 64.2,
      u: { '0x00000000_0x0000CB4A': 64.2, '0x00000000_0x00012F01': 0.4 },
      m: { '0x00000000_0x0000cb4a': 9.5 * gb, '0x00000000_0x00012F01': 0, '0x00000001_0x0000000A': 2 * gb, '0x00000000_0x0000CC11': 0, '0x00000000_0x0000DEAD': gb },
      c: [
        { l: 'cb4a', n: RTX, v: 0x10de, t: 24 * gb },
        { l: '9f2c', n: RTX, v: 0x10de, t: 24 * gb },
        { l: '12f01', n: 'AMD Radeon(TM) Graphics', v: 0x1002, t: gb / 2 },
        { l: '10000000a', n: 'AMD Radeon RX 7900 XTX', v: 0x1002, t: 24 * gb },
        { l: 'cc11', n: 'Microsoft Basic Render Driver', v: 0x1414, t: 0 }
      ]
    }
    assert.deepEqual(parseGpuAnswer(answer), {
      percent: 64,
      devices: [
        gpuDevice('0xcb4a', { name: RTX, percent: 64, memUsedBytes: 9.5 * gb, memTotalBytes: 24 * gb }),
        gpuDevice('0x12f01', { name: 'AMD Radeon(TM) Graphics', percent: 0 }),
        gpuDevice('0x10000000a', { name: 'AMD Radeon RX 7900 XTX', percent: 0, memUsedBytes: 2 * gb, memTotalBytes: 24 * gb })
      ]
    }, "an earlier start's entry, the software adapter and one the registry lacks are no GPUs; one nothing uses is at 0")
  })

  test("gpu: nvidia-smi's heat and power join by a name only one GPU has on each side", () => {
    const seen = (id: string, name: string | null) => gpuDevice(id, { name, percent: 5 })
    const smi = (id: string, name: string, tempC: number) => gpuDevice(id, { name, percent: 9, tempC, powerW: tempC / 2, powerLimitW: 450, memUsedBytes: 1 })
    const joined = (devices: ReturnType<typeof seen>[], nvidia: ReturnType<typeof smi>[]) => withNvidia(devices, nvidia).map((d) => [d.percent, d.tempC, d.powerW, d.powerLimitW, d.memUsedBytes])
    const none = [5, null, null, null, null]
    assert.deepEqual(joined([seen('0x1', RTX), seen('0x2', 'Intel(R) UHD Graphics 770')], [smi('0000:01:00.0', RTX, 60)]), [[5, 60, 30, 450, null], none], "only those: the rest are Windows' own")
    assert.deepEqual(joined([seen('0x1', RTX)], [smi('0000:01:00.0', 'GeForce RTX 4090', 60)]), [[5, 60, 30, 450, null]], "an older driver's spelling")
    assert.deepEqual(joined([seen('0x1', RTX), seen('0x2', RTX)], [smi('0000:01:00.0', RTX, 60), smi('0000:02:00.0', RTX, 70)]), [none, none], 'two of a name: neither')
    assert.deepEqual(joined([seen('0x1', RTX)], [smi('0000:01:00.0', RTX, 60), smi('0000:02:00.0', RTX, 70)]), [none])
    assert.deepEqual(joined([seen('0x1', null)], [smi('0000:01:00.0', RTX, 60)]), [none])
  })

  test('mem: Task Manager\'s memory figures; a figure out of shape is left out', () => {
    const gb = 2 ** 30
    assert.deepEqual(parseMemAnswer({ a: 70 * gb, c: 40 * gb, cl: 110 * gb, k: 50 * gb, pp: gb, np: gb / 2 }), {
      available: 70 * gb,
      committed: 40 * gb,
      commitLimit: 110 * gb,
      cached: 50 * gb,
      pagedPool: gb,
      nonPagedPool: gb / 2
    })
    assert.deepEqual(parseMemAnswer({ a: 70 * gb, c: null, cl: null, k: null, pp: null, np: null }), { available: 70 * gb, committed: null, commitLimit: null, cached: null, pagedPool: null, nonPagedPool: null }, 'a counter missing')
    assert.equal(parseMemAnswer({ a: 70 * gb, c: 120 * gb, cl: 110 * gb })?.committed, null, 'more committed than the limit')
    assert.equal(parseMemAnswer({ a: 70 * gb, k: -1 })?.cached, null)
    assert.equal(parseMemAnswer({ a: 70 * gb, pp: 1.5 })?.pagedPool, null)
    assert.equal(parseMemAnswer({ a: 2 ** 60 }), null, 'more than Windows can have')
    assert.equal(parseMemAnswer({ c: gb }), null, 'no available figure')
    assert.equal(parseMemAnswer(null), null)
    assert.equal(parseMemAnswer('70'), null)
  })

  test('battery: each state, a computer without one, and what Windows does not know', () => {
    assert.deepEqual(parseBatteryAnswer({ line: 1, flag: 8, pct: 81, secs: -1 }), { present: true, percent: 81, state: 'charging', source: 'ac', minutesRemaining: null })
    assert.deepEqual(parseBatteryAnswer({ line: 1, flag: 9, pct: 97, secs: 600 }), { present: true, percent: 97, state: 'charging', source: 'ac', minutesRemaining: null }, 'high and charging; time left is for a battery in use only')
    assert.deepEqual(parseBatteryAnswer({ line: 0, flag: 0, pct: 55, secs: 5_430 }), { present: true, percent: 55, state: 'discharging', source: 'battery', minutesRemaining: 91 })
    assert.deepEqual(parseBatteryAnswer({ line: 0, flag: 4, pct: 3, secs: -1 }), { present: true, percent: 3, state: 'discharging', source: 'battery', minutesRemaining: null }, 'critical, no estimate')
    assert.deepEqual(parseBatteryAnswer({ line: 1, flag: 1, pct: 100, secs: -1 }), { present: true, percent: 100, state: 'charged', source: 'ac', minutesRemaining: null })
    assert.deepEqual(parseBatteryAnswer({ line: 1, flag: 1, pct: 80, secs: -1 }), { present: true, percent: 80, state: 'not-charging', source: 'ac', minutesRemaining: null }, 'held at a charge limit')
    // A desktop.
    assert.deepEqual(parseBatteryAnswer({ line: 1, flag: 128, pct: 100, secs: -1 }), { present: false, percent: null, state: null, source: 'ac', minutesRemaining: null })
    assert.deepEqual(parseBatteryAnswer({ line: 255, flag: 128, pct: 255, secs: -1 }), { present: false, percent: null, state: null, source: null, minutesRemaining: null })
    assert.equal(parseBatteryAnswer({ line: 1, flag: 255, pct: 100, secs: -1 }), null, 'status unknown: no reading, not a full battery')
    assert.deepEqual(parseBatteryAnswer({ line: 255, flag: 2, pct: 255, secs: -1 }), { present: true, percent: null, state: null, source: null, minutesRemaining: null }, 'neither the line nor the charge known')
    assert.equal(parseBatteryAnswer({ line: 0, flag: 0, pct: 181, secs: 60 })?.percent, null)
    assert.equal(parseBatteryAnswer({ line: 0, flag: 0, pct: 50, secs: 0 })?.minutesRemaining, null)
    assert.equal(parseBatteryAnswer({ line: 0, flag: 0, pct: 50, secs: 1e12 })?.minutesRemaining, null, 'no estimate that long')
    assert.equal(parseBatteryAnswer({ line: 0, flag: 0, pct: 50, secs: '900' })?.minutesRemaining, null)
    assert.equal(parseBatteryAnswer({ line: 1, pct: 50, secs: -1 }), null, 'no flags')
    assert.equal(parseBatteryAnswer({ line: 1, flag: 1.5, pct: 50, secs: -1 }), null)
    assert.equal(parseBatteryAnswer({ line: 1, flag: 4096, pct: 50, secs: -1 }), null)
    assert.equal(parseBatteryAnswer(null), null)
    assert.equal(parseBatteryAnswer('charging'), null)
  })

  test('temp: the hottest thermal zone (kelvin), as a zone; never a GPU', () => {
    // The counter's raw value is whole kelvin.
    assert.deepEqual(parseTempAnswer({ z: 334 }), { cpuC: 61, gpuC: null, cpuZone: true })
    assert.deepEqual(parseTempAnswer({ z: 301, g: 652 }), { cpuC: 28, gpuC: null, cpuZone: true }, 'a GPU figure is not asked for, nor taken')
    assert.equal(parseTempAnswer({ z: null }), null, 'no thermal zone')
    assert.equal(parseTempAnswer({ z: 0 }), null, 'zero kelvin is no reading')
    assert.equal(parseTempAnswer({ z: 273.15 + 200 }), null, 'out of range')
    assert.equal(parseTempAnswer({ z: '330' }), null)
    assert.equal(parseTempAnswer(null), null)
    assert.equal(parseTempAnswer([330]), null)
  })

  test('the system drive, C: when the variable is not a drive', () => {
    assert.equal(systemDriveRoot({ SystemDrive: 'D:' }), 'D:\\')
    assert.equal(systemDriveRoot({ SYSTEMDRIVE: 'e:' }), 'e:\\')
    assert.equal(systemDriveRoot({}), 'C:\\')
    assert.equal(systemDriveRoot({ SystemDrive: 'C:\\Users' }), 'C:\\')
    assert.equal(systemDriveRoot({ SystemDrive: '..' }), 'C:\\')
  })
})

/** A scripted Windows computer: what PowerShell answers to each command now, and a clock that
 *  only moves when told. */
function fakeWindows(options: { heavyAllowed?: () => boolean; exec?: ExecFile } = {}) {
  const state = {
    t: 0,
    net: { n: 'Ethernet 2', rx: 1_000_000, tx: 50_000 } as unknown,
    disk: { r: 10_000_000, w: 5_000_000 } as unknown,
    gpu: { p: 20 } as unknown,
    bat: { line: 1, flag: 8, pct: 70, secs: -1 } as unknown,
    temp: null as unknown,
    fail: new Set<string>()
  }
  const calls: string[] = []
  const timeouts = new Set<number>()
  const host = {
    request: async (command: string, timeoutMs: number): Promise<unknown> => {
      calls.push(command)
      timeouts.add(timeoutMs)
      return state.fail.has(command) ? null : ((state as Record<string, unknown>)[command] ?? null)
    }
  }
  const paths: string[] = []
  const statfs = (path: string) => {
    paths.push(path)
    return { bsize: 4096, blocks: 250_000_000, bavail: 100_000_000 }
  }
  // No nvidia-smi unless a test gives one.
  const missing: ExecFile = async () => ({ error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }), stdout: '' })
  const reader = new WindowsSystemReader({ host, mono: () => state.t, statfs, platform: 'win32', env: { SystemDrive: 'D:' }, exec: missing, ...options })
  const count = (command: string) => calls.filter((c) => c === command).length
  return { state, calls, timeouts, paths, reader, count }
}

describe('WindowsSystemReader', () => {
  test('rates from counters between readings; the first reading has none', async () => {
    const win = fakeWindows()
    await win.reader.refresh()
    const first = win.reader.snapshot()!
    assert.deepEqual(first.net, { iface: 'Ethernet-2', rxBytesPerSec: null, txBytesPerSec: null })
    assert.equal(first.disk?.readBytesPerSec, null)
    assert.equal(first.disk?.totalBytes, 1_024_000_000_000)
    assert.equal(first.disk?.usedBytes, 614_400_000_000)
    assert.deepEqual(win.paths, ['D:\\'], 'the system drive')
    assert.equal(first.gpu?.percent, 20)
    assert.deepEqual(first.battery, { present: true, percent: 70, state: 'charging', source: 'ac', minutesRemaining: null })
    assert.deepEqual(win.calls, ['net', 'mem', 'disk', 'gpu', 'bat', 'vol', 'temp'], 'the network first (no counters), then the memory; the thermal zone last')
    win.state.t = 5_000
    win.state.net = { n: 'Ethernet 2', rx: 3_500_000, tx: 550_000 }
    await win.reader.refresh()
    const second = win.reader.snapshot()!
    assert.deepEqual([second.net?.rxBytesPerSec, second.net?.txBytesPerSec], [500_000, 100_000])
    assert.equal(second.net?.ageMs, undefined, 'just read')
    // The slow parts were not read again: they are carried, with their age.
    assert.equal(second.gpu?.ageMs, 5_000)
    assert.equal(second.battery?.ageMs, 5_000)
    assert.equal(second.disk?.spaceAgeMs, 5_000)
    assert.deepEqual([win.count('net'), win.count('disk'), win.count('gpu'), win.count('bat'), win.paths.length], [2, 1, 1, 1, 1])
    win.state.t = SYSTEM_CADENCE.diskIoMs
    const seconds = SYSTEM_CADENCE.diskIoMs / 1000
    win.state.disk = { r: 10_000_000 + seconds * 1_000_000, w: 5_000_000 + seconds * 100_000 }
    await win.reader.refresh()
    const third = win.reader.snapshot()!
    assert.deepEqual([third.disk?.readBytesPerSec, third.disk?.writeBytesPerSec], [1_000_000, 100_000])
    assert.equal(third.disk?.ioAgeMs, undefined, 'just read')
    assert.equal(win.timeouts.size, 1, 'one timeout for every request')
  })

  test('the first GPU answer is none, so the second is asked for with the next reading, once', async () => {
    const win = fakeWindows()
    win.state.gpu = null
    await win.reader.refresh()
    assert.equal(win.reader.snapshot()!.gpu, null)
    win.state.t = 5_000
    win.state.gpu = { p: 42.6 }
    await win.reader.refresh()
    assert.equal(win.count('gpu'), 2, 'not half a minute later')
    assert.deepEqual(win.reader.snapshot()!.gpu, { percent: 43 })
    win.state.t = 10_000
    await win.reader.refresh()
    assert.equal(win.count('gpu'), 2, 'then on its cadence')
    win.state.t = 5_000 + SYSTEM_CADENCE.gpuMs
    await win.reader.refresh()
    assert.equal(win.count('gpu'), 3)
    // A computer without the counters answers null every time: asked again once, then on cadence.
    const none = fakeWindows()
    none.state.gpu = null
    for (const t of [0, 5_000, 10_000, 15_000]) {
      none.state.t = t
      await none.reader.refresh()
    }
    assert.equal(none.count('gpu'), 2)
    assert.equal(none.reader.snapshot()!.gpu, null)
  })

  test('counters that go back, or another adapter, start the rates again', async () => {
    const win = fakeWindows()
    await win.reader.refresh()
    win.state.t = 5_000
    win.state.net = { n: 'Ethernet 2', rx: 10, tx: 50_000 }
    await win.reader.refresh()
    assert.equal(win.reader.snapshot()!.net?.rxBytesPerSec, null, 'the counter went back')
    win.state.t = 10_000
    win.state.net = { n: 'Ethernet 2', rx: 1_010, tx: 50_000 }
    await win.reader.refresh()
    assert.deepEqual([win.reader.snapshot()!.net?.rxBytesPerSec, win.reader.snapshot()!.net?.txBytesPerSec], [200, 0])
    // The default gateway moves to another adapter, whose counters happen to be higher.
    win.state.t = 15_000
    win.state.net = { n: 'Wi-Fi', rx: 9_000_000, tx: 9_000_000 }
    await win.reader.refresh()
    assert.deepEqual(win.reader.snapshot()!.net, { iface: 'Wi-Fi', rxBytesPerSec: null, txBytesPerSec: null })
    // Two adapters that share a label are still two adapters.
    win.state.t = 20_000
    win.state.net = { n: 'Wi-Fi!', rx: 9_500_000, tx: 9_500_000 }
    await win.reader.refresh()
    assert.deepEqual(win.reader.snapshot()!.net, { iface: 'Wi-Fi', rxBytesPerSec: null, txBytesPerSec: null })
    // Two readings on top of each other give no rate.
    win.state.t = 20_100
    await win.reader.refresh()
    assert.equal(win.reader.snapshot()!.net?.rxBytesPerSec, null)
  })

  test('a disk total that went back gives no rate for that reading', async () => {
    const win = fakeWindows()
    await win.reader.refresh()
    const seconds = SYSTEM_CADENCE.diskIoMs / 1000
    win.state.t = SYSTEM_CADENCE.diskIoMs
    win.state.disk = { r: 10_000_000 + seconds * 3_000, w: 5_000_000 + seconds * 2_000 }
    await win.reader.refresh()
    assert.deepEqual([win.reader.snapshot()!.disk?.readBytesPerSec, win.reader.snapshot()!.disk?.writeBytesPerSec], [3_000, 2_000])
    // A disk is taken out: its bytes leave the read total; writes on the others went on.
    win.state.t = 2 * SYSTEM_CADENCE.diskIoMs
    win.state.disk = { r: 500, w: 5_000_000 + seconds * 2_000 + seconds * 700 }
    await win.reader.refresh()
    assert.deepEqual([win.reader.snapshot()!.disk?.readBytesPerSec, win.reader.snapshot()!.disk?.writeBytesPerSec], [null, 700])
    win.state.t = 3 * SYSTEM_CADENCE.diskIoMs
    win.state.disk = { r: 100, w: 100 }
    await win.reader.refresh()
    const both = win.reader.snapshot()!.disk
    assert.deepEqual([both?.readBytesPerSec, both?.writeBytesPerSec, both?.ioAgeMs], [null, null, undefined], 'nothing carried from before')
    win.state.t = 4 * SYSTEM_CADENCE.diskIoMs
    win.state.disk = { r: 100 + seconds * 10, w: 100 }
    await win.reader.refresh()
    assert.deepEqual([win.reader.snapshot()!.disk?.readBytesPerSec, win.reader.snapshot()!.disk?.writeBytesPerSec], [10, 0])
  })

  test('a failed read carries the last value until it is too old', async () => {
    const win = fakeWindows()
    await win.reader.refresh()
    for (const command of ['net', 'disk', 'gpu', 'bat']) win.state.fail.add(command)
    win.state.t = 5_000
    await win.reader.refresh()
    assert.equal(win.reader.snapshot()!.net?.ageMs, 5_000)
    win.state.t = SYSTEM_MAX_AGE.netMs + 1
    assert.equal(win.reader.snapshot()!.net, null)
    win.state.t = SYSTEM_CADENCE.batteryMs
    await win.reader.refresh()
    assert.equal(win.count('bat'), 2, 'asked again when due')
    assert.equal(win.reader.snapshot()!.battery?.ageMs, SYSTEM_CADENCE.batteryMs)
    assert.equal(win.reader.snapshot()!.gpu?.ageMs, SYSTEM_CADENCE.batteryMs)
    win.state.t = SYSTEM_MAX_AGE.gpuMs + 1
    assert.equal(win.reader.snapshot()!.gpu, null)
    win.state.t = SYSTEM_MAX_AGE.batteryMs + 1
    assert.equal(win.reader.snapshot()!.battery, null)
    // The network comes back: a rate over the whole gap, from the counters kept.
    win.state.fail.delete('net')
    win.state.t = 200_000
    win.state.net = { n: 'Ethernet 2', rx: 1_000_000 + 200 * 1_000, tx: 50_000 }
    await win.reader.refresh()
    assert.equal(win.reader.snapshot()!.net?.rxBytesPerSec, 1_000)
  })

  test('the thermal zone: asked last, on its cadence, carried with its age, then dropped', async () => {
    const win = fakeWindows()
    win.state.temp = { z: 330 }
    await win.reader.refresh()
    assert.deepEqual(win.reader.snapshot()!.temp, { cpuC: 57, gpuC: null, cpuZone: true })
    win.state.t = 5_000
    await win.reader.refresh()
    assert.equal(win.count('temp'), 1, 'on its cadence')
    assert.equal(win.reader.snapshot()!.temp?.ageMs, 5_000)
    win.state.temp = null
    win.state.t = SYSTEM_CADENCE.tempMs
    await win.reader.refresh()
    assert.equal(win.reader.snapshot()!.temp?.ageMs, SYSTEM_CADENCE.tempMs, 'a failed read carries the last')
    win.state.t = SYSTEM_MAX_AGE.tempMs + 1
    await win.reader.refresh()
    assert.equal(win.reader.snapshot()!.temp, undefined, 'too old: gone')
  })

  /** nvidia-smi's lines for GPUs of which only the heat matters. */
  const smi = (...temps: number[]) => temps.map((temp, i) => `00000000:0${i + 1}:00.0, 31, 1024, 24564, ${temp}, 58.20, 450.00, NVIDIA GeForce RTX 4090\r\n`).join('')

  /** A desktop (no battery) whose nvidia-smi answers `answers` in turn, the last one ever after;
   *  null is a run that fails, 'missing' one that cannot start. */
  function nvidiaDesktop(answers: (string | null | 'missing')[], options: { battery?: unknown } = {}) {
    const runs: { file: string; args: readonly string[]; env: Record<string, string> | undefined }[] = []
    const exec: ExecFile = async (file, args, opts) => {
      runs.push({ file, args, env: opts.env })
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!
      if (answer === 'missing') return { error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }), stdout: '' }
      return answer === null ? { error: Object.assign(new Error('failed'), { code: 9 }), stdout: '' } : { error: null, stdout: answer }
    }
    const win = fakeWindows({ exec })
    win.state.bat = 'battery' in options ? options.battery : { line: 1, flag: 128, pct: 100, secs: -1 }
    return { ...win, runs }
  }
  const refreshAt = async (win: ReturnType<typeof fakeWindows>, t: number) => {
    win.state.t = t
    await win.reader.refresh()
  }

  test("nvidia-smi on a computer with no battery: the hottest NVIDIA GPU, by its full path, with the zone's row as it was", async () => {
    const win = nvidiaDesktop([smi(52, 47)])
    win.state.temp = { z: 301 }
    await refreshAt(win, 0)
    assert.equal(win.runs.length, 0, 'not before the battery has been read')
    await refreshAt(win, 5_000)
    assert.deepEqual(win.reader.snapshot()!.temp, { cpuC: 28, gpuC: 52, cpuZone: true, ageMs: 5_000 })
    assert.equal(win.runs[0]!.file, 'C:\\Windows\\System32\\nvidia-smi.exe')
    assert.deepEqual(win.runs[0]!.args, NVIDIA_SMI_GPU_ARGS)
    assert.equal(win.calls.filter((c) => c.includes('nvidia')).length, 0, 'never through PowerShell')
    await refreshAt(win, 10_000)
    assert.equal(win.runs.length, 1, 'on its cadence')
    const zoneless = nvidiaDesktop([smi(61)])
    await refreshAt(zoneless, 0)
    await refreshAt(zoneless, 5_000)
    assert.deepEqual(zoneless.reader.snapshot()!.temp, { cpuC: null, gpuC: 61 }, 'no thermal zone: the GPU alone')
  })

  test('the GPU has its heat and power from nvidia-smi while that is young enough', async () => {
    const win = nvidiaDesktop([smi(52), null])
    win.state.gpu = { p: 31, u: { '0x00000000_0x0000CB4A': 31 }, m: { '0x00000000_0x0000CB4A': 2 ** 30 }, c: [{ l: 'cb4a', n: 'NVIDIA GeForce RTX 4090', v: 0x10de, t: 24 * 2 ** 30 }] }
    await refreshAt(win, 0)
    assert.equal(win.reader.snapshot()!.gpu!.devices![0]!.tempC, null, 'not asked yet')
    await refreshAt(win, 5_000)
    const card = gpuDevice('0xcb4a', { name: 'NVIDIA GeForce RTX 4090', percent: 31, memUsedBytes: 2 ** 30, memTotalBytes: 24 * 2 ** 30, tempC: 52, powerW: 58.2, powerLimitW: 450 })
    assert.deepEqual(win.reader.snapshot()!.gpu, { percent: 31, devices: [card], ageMs: 5_000 })
    for (let i = 1; i <= 3; i++) await refreshAt(win, 5_000 + i * SYSTEM_CADENCE.tempMs)
    assert.deepEqual(win.reader.snapshot()!.gpu!.devices, [{ ...card, tempC: null, powerW: null, powerLimitW: null }])
  })

  test("nvidia-smi gets a ProgramFiles when the worker has none, as Orca's does; one there is kept", async () => {
    // Orca starts a worker with only a few variables, and NVML does not start without one of these.
    const win = nvidiaDesktop([smi(52)])
    await win.reader.refresh()
    win.state.t = 5_000
    await win.reader.refresh()
    assert.equal(win.runs[0]!.env!.ProgramFiles, 'C:\\Program Files')
    assert.equal(win.runs[0]!.env!.SystemDrive, 'D:', 'the rest as it was')
    const orca = { PATH: 'C:\\Windows\\system32', SYSTEMDRIVE: 'C:', SystemRoot: 'C:\\WINDOWS', ELECTRON_RUN_AS_NODE: '1' }
    assert.deepEqual(nvidiaSmiEnv(orca), { ...orca, ProgramFiles: 'C:\\Program Files' })
    assert.deepEqual(nvidiaSmiEnv({ ...orca, PROGRAMFILES: '' }), { ...orca, ProgramFiles: 'C:\\Program Files' }, 'an empty one is none, and not left beside it')
    assert.deepEqual(nvidiaSmiEnv({ ...orca, ProgramW6432: 'E:\\Programs' }), { ...orca, ProgramW6432: 'E:\\Programs' })
    assert.deepEqual(nvidiaSmiEnv({ ...orca, programfiles: 'E:\\Programs' }), { ...orca, programfiles: 'E:\\Programs' }, 'in any case')
    assert.deepEqual(nvidiaSmiEnv({ ...orca, ProgramFiles: 'E:\\Programs', ProgramW6432: 'F:\\Programs' }).ProgramW6432, 'F:\\Programs', 'what is there is not changed')
  })

  test('nvidia-smi is never run on a laptop, nor where the battery is not known', async () => {
    for (const battery of [{ line: 1, flag: 8, pct: 70, secs: -1 }, { line: 255, flag: 255, pct: 100, secs: -1 }, null]) {
      const win = nvidiaDesktop([smi(61)], { battery })
      for (let i = 0; i < 4; i++) await refreshAt(win, i * SYSTEM_CADENCE.batteryMs)
      assert.equal(win.runs.length, 0, JSON.stringify(battery))
    }
  })

  test('nvidia-smi: the Program Files copy where System32 has none; with neither, never again', async () => {
    assert.deepEqual(nvidiaSmiPaths({ SystemRoot: 'D:\\Win', ProgramW6432: 'E:\\Programs' }), ['D:\\Win\\System32\\nvidia-smi.exe', 'E:\\Programs\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'])
    const old = nvidiaDesktop(['missing', smi(45)])
    await refreshAt(old, 0)
    await refreshAt(old, 5_000)
    assert.deepEqual(old.runs.map((r) => r.file), ['C:\\Windows\\System32\\nvidia-smi.exe', 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'])
    assert.equal(old.reader.snapshot()!.temp?.gpuC, 45)
    const none = nvidiaDesktop(['missing'])
    for (let i = 0; i < 5; i++) await refreshAt(none, i * SYSTEM_CADENCE.tempMs + 5_000)
    assert.equal(none.runs.length, 2, 'each place tried once')
  })

  test('nvidia-smi that fails carries the last figure, and is asked less often after a few in a row', async () => {
    const win = nvidiaDesktop([smi(55), null, null, null, null, smi(58)])
    await refreshAt(win, 0)
    await refreshAt(win, 5_000)
    await refreshAt(win, 5_000 + SYSTEM_CADENCE.tempMs)
    assert.equal(win.reader.snapshot()!.temp?.gpuC, 55, 'carried')
    for (let i = 2; i <= NVIDIA_TRIES + 2; i++) await refreshAt(win, 5_000 + i * SYSTEM_CADENCE.tempMs)
    assert.equal(win.runs.length, 1 + NVIDIA_TRIES, 'after a few in a row, not on every cadence')
    assert.equal(win.reader.snapshot()!.temp, undefined, 'too old: gone')
    await refreshAt(win, 5_000 + NVIDIA_TRIES * SYSTEM_CADENCE.tempMs + NVIDIA_RETRY_MS)
    await refreshAt(win, 5_000 + NVIDIA_TRIES * SYSTEM_CADENCE.tempMs + 2 * NVIDIA_RETRY_MS)
    assert.equal(win.reader.snapshot()!.temp?.gpuC, 58, 'read again when it answers')
  })

  test('disk traffic and the GPU wait while optional work should', async () => {
    let heavy = false
    const win = fakeWindows({ heavyAllowed: () => heavy })
    await win.reader.refresh()
    assert.deepEqual(win.calls, ['net', 'mem', 'bat', 'vol'], 'the memory is not optional, nor the drives (no counters)')
    assert.equal(win.reader.snapshot()!.gpu, null)
    assert.equal(win.reader.snapshot()!.disk?.totalBytes, 1_024_000_000_000, 'space needs no request')
    heavy = true
    win.state.t = 5_000
    await win.reader.refresh()
    assert.deepEqual(win.calls, ['net', 'mem', 'bat', 'vol', 'net', 'mem', 'disk', 'gpu', 'temp'])
  })

  test('the memory: read with every reading, carried with its age, then dropped', async () => {
    const win = fakeWindows()
    const gb = 2 ** 30
    ;(win.state as Record<string, unknown>).mem = { a: 70 * gb, c: 40 * gb, cl: 110 * gb, k: 50 * gb, pp: gb, np: gb / 2 }
    await win.reader.refresh()
    assert.deepEqual(win.reader.snapshot()!.winMemory, { available: 70 * gb, committed: 40 * gb, commitLimit: 110 * gb, cached: 50 * gb, pagedPool: gb, nonPagedPool: gb / 2 })
    win.state.fail.add('mem')
    win.state.t = 5_000
    await win.reader.refresh()
    assert.equal(win.reader.snapshot()!.winMemory?.ageMs, 5_000)
    win.state.t = 12_001
    assert.equal(win.reader.snapshot()!.winMemory, undefined)
    assert.equal(win.count('mem'), 2)
  })

  test('a refresh still running is joined; anything but Windows asks nothing', async () => {
    const win = fakeWindows()
    // What the sampler asks of a system reader, checked by the compiler.
    const reader: SystemReader = win.reader
    const a = reader.refresh()
    const b = reader.refresh()
    assert.equal(a, b)
    await a
    assert.equal(win.count('net'), 1)
    const asked: string[] = []
    const mac = new WindowsSystemReader({ host: { request: async (command) => (asked.push(command), null) }, statfs: () => { throw new Error('must not run') }, platform: 'darwin' })
    await mac.refresh()
    assert.equal(mac.snapshot(), null)
    assert.deepEqual(asked, [])
  })

  test('a host that throws or answers nonsense, and a drive that cannot be read, give nothing rather than a guess', async () => {
    const throwing = new WindowsSystemReader({ host: { request: () => { throw new Error('gone') } }, mono: () => 0, statfs: () => { throw new Error('EIO') }, platform: 'win32', env: {} })
    await throwing.refresh()
    assert.deepEqual(throwing.snapshot(), { net: null, disk: null, gpu: null, battery: null })
    const rejecting = new WindowsSystemReader({ host: { request: () => Promise.reject(new Error('gone')) }, mono: () => 0, statfs: () => null, platform: 'win32', env: {} })
    await rejecting.refresh()
    assert.deepEqual(rejecting.snapshot(), { net: null, disk: null, gpu: null, battery: null })
    const nonsense = new WindowsSystemReader({ host: { request: async () => ({ n: ['x'], rx: 'many', r: {}, p: 'full', flag: 'on' }) }, mono: () => 0, statfs: () => ({ bsize: 0, blocks: 1, bavail: 0 }), platform: 'win32', env: {} })
    await nonsense.refresh()
    assert.deepEqual(nonsense.snapshot(), { net: null, disk: null, gpu: null, battery: null })
    const broken = new WindowsSystemReader({ host: { request: async () => null }, mono: () => 0, heavyAllowed: () => { throw new Error('no') }, statfs: () => null, platform: 'win32', env: {} })
    await broken.refresh()
    assert.equal(broken.snapshot()?.net, null)
  })
})
