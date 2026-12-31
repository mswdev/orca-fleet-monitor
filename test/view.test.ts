// The panel's drawing (panel/view.mjs over panel/dom.mjs) in a small fake DOM (test/fake-dom.ts),
// which refuses and records any attempt to parse a string as markup. Every value is invented.
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing'
import { externalOpener, type FleetReadyView, type FleetView } from '../panel/fleet-binding.mjs'
import { createFoldStore, type ListStore } from '../panel/reorder.mjs'
import { mountFleetView } from '../panel/view.mjs'
import { DEFAULT_HEALTH } from '../src/health.ts'
import type { GpuDevice, MachineView } from '../src/model.ts'
import { installFakeDom, texts, type FakeDocument, type FakeElement } from './fake-dom.ts'

const NOW = 1_800_000_000_000
const GIB = 2 ** 30
const XSS = '<img src=x onerror="globalThis.__xss=1"><script>globalThis.__xss=1</script>'

function machine(over: Partial<MachineView> = {}): MachineView {
  return {
    id: 'env-a',
    name: 'Build Box',
    kind: 'remote',
    tier: 'full',
    status: 'online',
    online: true,
    lastSeenAt: NOW - 2_000,
    latencyMs: 300,
    error: null,
    host: { hostname: 'build-box', platform: 'linux', arch: 'x64', cpuModel: 'Example CPU', cores: 4, uptimeSec: 90_000 },
    cpu: { percent: 40, source: 'beacon', perCore: [40, 41, 39, 40], groups: null },
    memory: { total: 32 * GIB, used: 8 * GIB, available: 24 * GIB, percent: 25, source: 'orca', reliable: true },
    load: { one: 1.5, five: 1.25, fifteen: 1 },
    orca: { cpu: 8, memory: GIB, totalCpu: 20, totalMemory: 2 * GIB },
    workspaces: { byCpu: [], byMemory: [] },
    health: { level: 'ok', reasons: [], cpu: 'ok', memory: 'ok' },
    beacon: { state: 'fresh', ageMs: 1_000, seq: 9, pluginKey: 'local.fleet-monitor', remotePlugin: 'running' },
    updatedAt: NOW,
    history: { t: [], cpu: [], mem: [] },
    ...over
  }
}

const local = (over: Partial<MachineView> = {}): MachineView =>
  machine({ id: 'local', kind: 'local', name: 'This desk', host: { ...machine().host, platform: 'darwin' }, cpu: { percent: 12, source: 'sampler', perCore: [12, 12], groups: null }, ...over })

const basic = (over: Partial<MachineView> = {}): MachineView =>
  machine({
    tier: 'basic',
    cpu: { percent: 97, source: 'load', perCore: null, groups: null },
    load: { one: 3.9, five: null, fifteen: null },
    host: { hostname: null, platform: null, arch: null, cpuModel: null, cores: 4, uptimeSec: null },
    beacon: { state: 'absent', ageMs: null, seq: null, pluginKey: null, remotePlugin: 'absent' },
    ...over
  })

function viewOf(machines: MachineView[], over: Partial<FleetReadyView> = {}): FleetReadyView {
  return {
    ready: true,
    error: null,
    seq: 1,
    generatedAt: NOW,
    mode: 'fast',
    intervalMs: 5_000,
    historyWindowMs: 30 * 60_000,
    cli: { path: '/x/orca', source: 'bundled', error: null },
    thresholds: DEFAULT_HEALTH,
    machines,
    ...over
  }
}

let dom: ReturnType<typeof installFakeDom>

beforeEach(() => {
  dom = installFakeDom()
})

afterEach(() => {
  dom.restore()
})

/** Mounts the view on a binding that answers `view`, then whatever is pushed; timers run only when told to. */
function mount(
  view: FleetView,
  openExternal: ((url: string) => unknown) | null = null,
  star: (() => Promise<boolean>) | null = null,
  ssh: (id: string, address: string, trust?: string) => Promise<boolean | null> = async () => null,
  folds?: ListStore
) {
  const timers: (() => void)[] = []
  const retries: string[] = []
  let push: (v: FleetView) => void = () => {}
  const binding = {
    ...(star ? { star } : {}),
    ssh,
    ready: Promise.resolve(),
    current: () => view,
    subscribe: (listener: (v: FleetView) => void) => {
      push = listener
      listener(view)
      return () => {}
    },
    refresh: () => Promise.resolve(),
    retry: (id: string) => {
      retries.push(id)
      return Promise.resolve(true)
    },
    dispose: () => {},
    _heartbeat: () => {}
  }
  const handle = mountFleetView(dom.root as unknown as HTMLElement, {
    binding,
    now: () => NOW,
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: ((fn: () => void) => {
      timers.push(fn)
      return 0
    }) as unknown as typeof setTimeout,
    openExternal,
    folds
  })
  const runTimers = () => {
    for (const fn of timers.splice(0)) fn()
  }
  return { handle, root: dom.root, document: dom.document as FakeDocument, runTimers, retries, push: (next: FleetView) => push(next) }
}

/** The machine page's parts, top to bottom, without what is only spoken. */
const parts = (root: FakeElement) => $(root, '.fm-sections')!.childNodes.map((n) => (n as FakeElement).getAttribute('data-key')).filter((key) => key !== 'ssh-status')

const $ = (root: FakeElement, selector: string): FakeElement | null => root.querySelector(selector)
const text = (root: FakeElement): string => texts(root).join('')
const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('remote text is never parsed as markup', () => {
  test('names, errors, workspaces, chips and CLI errors from other machines are drawn as text', () => {
    const hostile = machine({
      id: 'env-x',
      name: XSS,
      host: { ...machine().host, cpuModel: XSS },
      workspaces: { byCpu: [{ id: `w${XSS}`, name: XSS, repo: XSS, cpu: 300, memory: 2 * GIB, sessions: 1 }], byMemory: [] },
      health: { level: 'strained', reasons: [XSS], cpu: 'strained', memory: 'ok' },
      system: { gpu: { percent: 5, devices: [{ id: XSS, name: XSS, percent: 5 }] } } as unknown as MachineView['system']
    })
    const offline = machine({ id: 'env-y', name: `${XSS} offline`, online: false, status: 'offline', error: XSS })
    const v = mount(viewOf([local(), hostile, offline, basic({ id: 'env-z', name: XSS })], { cli: { path: null, source: null, error: null, runError: XSS } }))
    const screens = [
      () => v.handle.show(null),
      () => v.handle.show('env-x'),
      () => v.handle.show('env-y'),
      () => {
        v.handle.show('env-z')
        $(v.root, '[data-action="access"]')!.click()
      }
    ]
    for (const show of screens) {
      show()
      assert.deepEqual(v.document.markupWrites, [], 'no string was parsed as markup')
      assert.ok(!v.document.created.includes('img') && !v.document.created.includes('script'), 'no element came from the text')
      assert.ok(text(v.root).includes(XSS) || v.root.querySelectorAll('[aria-label]').some((n) => (n.getAttribute('aria-label') ?? '').includes(XSS)))
    }
    v.handle.show('env-x')
    assert.ok(texts(v.root).includes(XSS), 'the name is one text node, verbatim')
    assert.equal((globalThis as { __xss?: number }).__xss, undefined)
  })
})

describe('the overview', () => {
  test('a CLI that cannot be found is shown as the problem, not as "nothing paired"', () => {
    const v = mount(viewOf([local()], { cli: { path: null, source: null, error: 'Could not find the Orca CLI; set its path in Fleet Monitor settings' } }))
    const all = text(v.root)
    assert.match(all, /Fleet Monitor cannot use the Orca CLI/)
    assert.match(all, /Could not find the Orca CLI/)
    assert.ok(!/No other machines paired|Nothing paired/.test(all))
    assert.equal($(v.root, '.fm-summary')?.textContent, 'Cannot use the Orca CLI')
  })

  test('a CLI that runs but fails to list paired machines is shown too', () => {
    const v = mount(viewOf([local()], { cli: { path: '/x/orca', source: 'bundled', error: null, runError: 'spawn EACCES' } }))
    assert.match(text(v.root), /spawn EACCES/)
    assert.ok(!/No other machines paired/.test(text(v.root)))
    const withRemotes = mount(viewOf([local(), machine()], { cli: { path: '/x/orca', source: 'bundled', error: null, runError: 'timed out' } }))
    assert.match($(withRemotes.root, '[data-key="cli-error"]')?.textContent ?? '', /timed out/)
  })

  test('nothing paired, with a working CLI, still says so', () => {
    const v = mount(viewOf([local()]))
    assert.match(text(v.root), /No other machines paired/)
  })

  test('the pairing hint exists while closed, so aria-controls always names an element', () => {
    const v = mount(viewOf([local(), machine()]))
    const button = $(v.root, '[data-action="pair"]')!
    const target = $(v.root, `#${button.getAttribute('aria-controls')}`)
    assert.ok(target, 'target present while collapsed')
    assert.equal(target.hasAttribute('hidden'), true)
    button.click()
    assert.equal(button.getAttribute('aria-expanded'), 'true')
    assert.equal($(v.root, '#fm-pair-hint')?.hasAttribute('hidden'), false)
  })

  test('machines left out of the snapshot are counted', () => {
    const v = mount(viewOf([local()], { omitted: 3 }))
    assert.match(text(v.root), /3 paired machines are not shown/)
  })

  test('health reasons are in the card label and the badge', () => {
    const strained = machine({ memory: { ...machine().memory!, percent: 90 }, health: { level: 'strained', reasons: ['memory 90% ≥ 88%'], cpu: 'ok', memory: 'strained' } })
    const v = mount(viewOf([local(), strained]))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    assert.match(card.getAttribute('aria-label') ?? '', /Strained \(memory 90% ≥ 88%\)/)
    assert.equal($(card, '.fm-level')?.getAttribute('title'), 'memory 90% ≥ 88%')
  })
})

describe('the main header', () => {
  const at = (id: string, level: 'ok' | 'strained' | 'critical', over: Partial<MachineView> = {}) => machine({ id, name: id, health: { level, reasons: level === 'ok' ? [] : ['memory 97% ≥ 95%'], cpu: 'ok', memory: level }, ...over })
  const summary = (...machines: MachineView[]) => {
    const line = $(mount(viewOf([local(), ...machines])).root, '.fm-top .fm-summary')!
    return [line.textContent, $(line, '.fm-elevated')?.getAttribute('data-health') ?? null]
  }

  test('how many machines are Strained or Critical, of the highest level there is; nothing below that', () => {
    assert.deepEqual(summary(at('a', 'ok')), ['2 of 2 online', null])
    assert.deepEqual(summary(at('a', 'strained'), at('b', 'strained'), at('c', 'ok')), ['4 of 4 online · 2 Strained', 'strained'])
    assert.deepEqual(summary(at('a', 'strained'), at('b', 'critical')), ['3 of 3 online · 1 Critical', 'critical'])
    const alone = mount(viewOf([local({ health: { level: 'critical', reasons: ['memory 97% ≥ 95%'], cpu: 'ok', memory: 'critical' } })]))
    assert.equal($(alone.root, '.fm-top .fm-summary')?.textContent, 'Nothing paired yet', 'its one card is right there')
    // One that stopped answering is counted at the level its card shows; one that is only offline is not.
    const lost = { how: 'unanswered' as const, since: NOW, lastReadingAt: NOW, level: 'critical' as const, summary: 'memory 97%' }
    const gone = { online: false, status: 'offline' as const }
    assert.deepEqual(summary(at('a', 'ok', { ...gone, lost }), at('b', 'ok', gone)), ['1 of 3 online · 1 Critical', 'critical'])
  })

  test('its height is kept for what scrolls under it, on either screen and at any width', () => {
    let resized = () => {}
    let watched: unknown = null
    const had = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      constructor(fn: () => void) {
        resized = fn
      }
      observe(el: unknown) {
        watched = el
      }
      disconnect() {
        watched = null
      }
    }
    try {
      const v = mount(viewOf([local(), at('a', 'strained')]))
      assert.equal(watched === v.root, true)
      v.document.layout = (el) => (el.getAttribute('class')?.startsWith('fm-top') ? { left: 0, top: 0, width: 300, height: el.getAttribute('class')!.includes('detail') ? 96 : 52 } : null)
      const kept = () => (v.document.documentElement as unknown as { style: { getPropertyValue(name: string): string } }).style.getPropertyValue('--fm-top')
      resized()
      assert.equal(kept(), '52px')
      v.handle.show('a')
      resized()
      assert.equal(kept(), '96px')
      v.handle.dispose()
      assert.equal(watched, null)
    } finally {
      ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = had
    }
  })
})

describe('a machine', () => {
  test('its health reasons are shown under its header, on both tabs, and are not part of what stays at the top', () => {
    const system = { disk: { totalBytes: 1e12, usedBytes: 4e11, readBytesPerSec: 0, writeBytesPerSec: 0 } } as unknown as MachineView['system']
    const strained = machine({ system, health: { level: 'strained', reasons: ['CPU 88% ≥ 85%'], cpu: 'strained', memory: 'ok' } })
    const v = mount(viewOf([local(), strained]))
    v.handle.show('env-a')
    for (const tab of ['overview', 'activity'] as const) {
      v.handle.showTab(tab)
      const line = $(v.root, '.fm-reasons')!
      assert.equal(line.textContent, 'Strained: CPU 88% ≥ 85%')
      assert.equal(line.parentNode === v.root, true)
      assert.equal(v.root.childNodes.indexOf(line), 1, 'between the header and the sections')
    }
    v.handle.show('local')
    assert.ok($(v.root, '.fm-reasons') === null, 'none for a machine that is fine')
  })

  test('an estimate is labelled and not coloured by the CPU thresholds', () => {
    const v = mount(viewOf([local(), basic()]))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    assert.equal($(card, '.fm-metric')?.getAttribute('data-tone'), 'ok', '97% estimated is not critical')
    assert.match(card.getAttribute('aria-label') ?? '', /estimated, not counted in health/)
    v.handle.show('env-a')
    assert.match(text(v.root), /so only memory counts towards this machine’s health/)
    assert.equal($(v.root, '.fm-top .fm-summary')?.textContent, 'Updated 2s ago', 'its tag says Basic')
  })

  test('a machine without a load average has no estimate rather than 0%', () => {
    const v = mount(viewOf([local(), basic({ cpu: { percent: null, source: 'load', perCore: null, groups: null }, load: null })]))
    v.handle.show('env-a')
    assert.match(text(v.root), /No estimate: this machine reports no load average/)
    assert.equal($(v.root, '[data-key="cpu"] .fm-big')?.textContent, '–%')
  })

  test('128 cores wrap onto rows of at most 32, so a narrow panel never scrolls sideways', () => {
    const perCore = Array.from({ length: 128 }, (_, i) => (i * 37) % 100)
    const v = mount(viewOf([local(), machine({ host: { ...machine().host, cores: 128 }, cpu: { percent: 50, source: 'beacon', perCore, groups: null } })]))
    v.handle.show('env-a')
    const rows = v.root.querySelectorAll('.fm-core-bars')
    assert.equal(rows.length, 4)
    assert.ok(rows.every((row) => row.querySelectorAll('.fm-core').length <= 32))
    assert.equal(v.root.querySelectorAll('.fm-core').length, 128)
  })

  test('with one reading so far, neither the sparklines nor the detail charts draw a lone dot', () => {
    const history = { t: [NOW - 1_000], cpu: [40], mem: [25] }
    const v = mount(viewOf([local({ history }), machine({ history })]))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    const sparks = card.querySelectorAll('.fm-spark .fm-line').map((p) => p.getAttribute('d'))
    assert.deepEqual(sparks, ['M0 0', 'M0 0'])
    assert.deepEqual(card.querySelectorAll('.fm-spark .fm-area').map((p) => p.getAttribute('d')), ['M0 0', 'M0 0'])
    v.handle.show('env-a')
    const charts = v.root.querySelectorAll('.fm-plot .fm-line').map((p) => p.getAttribute('d'))
    assert.deepEqual(charts, ['M0 0', 'M0 0'])
    assert.equal($(v.root, '[data-key="cpu"] .fm-big')?.textContent, '40%', 'the reading itself is still shown')
  })

  test('System: CPU and GPU temperature rows in °C, or °F with the setting; a thermal zone says what it is', () => {
    const system = (temp: unknown) => ({ net: null, disk: null, gpu: null, battery: null, temp }) as MachineView['system']
    const rows = (temp: unknown, over: Partial<FleetReadyView> = {}) => {
      const v = mount(viewOf([local(), machine({ system: system(temp) })], over))
      v.handle.show('env-a')
      return $(v.root, '[data-key="system"]')!
    }
    const facts = (section: FakeElement) => section.querySelectorAll('.fm-fact').map((f) => [f.querySelector('dt')!.textContent, f.querySelector('dd')!.textContent])
    const names = (section: FakeElement) => facts(section).map(([k]) => k)
    const both = rows({ cpuC: 62, gpuC: 55 })
    assert.deepEqual(facts(both).filter(([k]) => k!.endsWith('temperature')), [['CPU temperature', '62 °C'], ['GPU temperature', '55 °C']])
    assert.equal(names(both).indexOf('CPU temperature'), names(both).indexOf('Load avg') + 1, 'after the load average')
    assert.equal(both.querySelectorAll('[title]').length, 0, 'nothing only a pointer can read')
    const f = rows({ cpuC: 62, gpuC: 55 }, { fahrenheit: true })
    assert.deepEqual(facts(f).filter(([k]) => k!.endsWith('temperature')), [['CPU temperature', '144 °F'], ['GPU temperature', '131 °F']])
    const zone = rows({ cpuC: 41, gpuC: null, cpuZone: true })
    assert.deepEqual(facts(zone).find(([k]) => k === 'Thermal zone'), ['Thermal zone', '41 °CACPI, may not be the CPU'])
    assert.equal(names(zone).some((n) => n!.endsWith('temperature')), false, 'not called the CPU, and no GPU figure: no GPU row')
    const off = rows({ cpuC: 53, gpuC: null, gpuOff: true })
    assert.deepEqual(facts(off).find(([k]) => k === 'GPU temperature'), ['GPU temperature', '–idle'])
    assert.equal(names(rows(undefined)).some((n) => /temperature|Thermal/.test(n!)), false, 'a machine that reports none has no rows')
  })

  test('Overview: a section for each GPU, last, with its use, its chart, its memory and what else it reports', () => {
    const times = [NOW - 90_000, NOW - 30_000]
    const blank = { name: null, percent: null, memUsedBytes: null, memTotalBytes: null, tempC: null, powerW: null, powerLimitW: null, clockMhz: null, cores: null }
    const sections = (devices: Partial<GpuDevice>[], over: Partial<FleetReadyView> = {}) => {
      const system = { net: null, disk: null, battery: null, gpu: { percent: 97, devices: devices.map((d, i) => ({ ...blank, id: `0000:0${i + 1}:00.0`, ...d })) }, temp: { cpuC: 60, gpuC: 84 } } as MachineView['system']
      const v = mount(viewOf([local(), machine({ system, history: { t: times, cpu: [40, 40], mem: [25, 25], gpus: { '0000:01:00.0': [95, 97], '0000:02:00.0': [4, 0] } } })], over))
      v.handle.show('env-a')
      return { v, all: v.root.querySelectorAll('.fm-gpu') }
    }
    const facts = (section: FakeElement) => section.querySelectorAll('.fm-fact').map((f) => [f.querySelector('dt')!.textContent, f.querySelector('dd')!.textContent])
    const card = { name: 'NVIDIA RTX A6000', memTotalBytes: 48 * GIB, powerLimitW: 300 }
    const two = sections([{ ...card, percent: 97, memUsedBytes: 46.1 * GIB, tempC: 84, powerW: 296.4 }, { ...card, percent: 0, memUsedBytes: 0.4 * GIB, tempC: 38, powerW: 9.64 }])
    assert.deepEqual(parts(two.v.root), ['cpu', 'memory', 'system', 'gpu:0000:01:00.0', 'gpu:0000:02:00.0'])
    const [first, second] = two.all as [FakeElement, FakeElement]
    assert.deepEqual(two.all.map((s) => [$(s, 'h2')?.textContent, $(s, '.fm-big')?.textContent, s.getAttribute('aria-label')]), [['GPU 1', '97%', 'GPU 1, NVIDIA RTX A6000'], ['GPU 2', '0%', 'GPU 2, NVIDIA RTX A6000']])
    assert.equal($(second, '.fm-plot svg')?.getAttribute('aria-label'), 'GPU 2 over the last 30 minutes: now 0%, average 2%, peak 4%', 'its own history')
    assert.deepEqual([facts(first), facts(second)], [[['Temperature', '84 °C'], ['Power', '296 / 300 W']], [['Temperature', '38 °C'], ['Power', '9.6 / 300 W']]])
    // The bar's colour says how full; so do the figures beside it, and a screen reader hears a sentence.
    const meter = $(first, '.fm-vol')!
    assert.deepEqual([meter.getAttribute('data-tone'), $(second, '.fm-vol')!.getAttribute('data-tone')], ['strained', 'ok'])
    assert.equal($(meter, '.fm-sr')?.textContent, 'Memory: 96% used, 46.1 / 48 GB, strained')
    assert.deepEqual([$(meter, '.fm-vol-row')?.getAttribute('aria-hidden'), $(meter, '.fm-ws-bar')?.getAttribute('aria-hidden')], ['true', 'true'])
    assert.equal(two.v.root.querySelectorAll('[data-key="system"] dt').some((dt) => dt.textContent === 'GPU temperature'), false, 'in one place only')

    const mac = sections([{ name: 'Apple M1 Max', percent: 12, memUsedBytes: 235_847_680, powerW: 0, clockMhz: 647.6, cores: 32 }], { fahrenheit: true }).all[0]!
    assert.deepEqual([$(mac, 'h2')?.textContent, $(mac, '.fm-section-head .fm-sub')?.textContent, $(mac, '.fm-vol')], ['GPU', 'Apple M1 Max · 32 cores', null])
    assert.deepEqual(facts(mac), [['Memory in use', '225 MB'], ['Temperature', '183 °F'], ['Power', '0 W'], ['Clock', '648 MHz']], "the machine's one GPU temperature is its one GPU's")

    const silent = sections([{}, {}, { name: 'NVIDIA H100', tempC: 33 }]).all[2]!
    assert.deepEqual([$(silent, '.fm-big'), $(silent, '.fm-plot'), facts(silent)], [null, null, [['Temperature', '33 °C']]], 'one that never says how busy it is')
  })

  test('machine cards: a GPU line only with the setting on, and only where there is a reading', () => {
    const device = (id: string, percent: number | null) => ({ id, name: null, percent, memUsedBytes: null, memTotalBytes: null, tempC: null, powerW: null, powerLimitW: null, clockMhz: null, cores: null })
    const system = (gpu: unknown) => ({ net: null, disk: null, battery: null, gpu }) as MachineView['system']
    const machines = [
      local(),
      machine({ id: 'env-one', system: system({ percent: 12 }) }),
      machine({ id: 'env-four', system: system({ percent: 97, devices: [device('0x1', 3), device('0x2', 97), device('0x3', 0), device('0x4', 0)] }) }),
      machine({ id: 'env-silent', system: system({ percent: null, devices: [device('0x1', null)] }) })
    ]
    const metrics = (v: ReturnType<typeof mount>, id: string) => $(v.root, `[data-id="${id}"]`)!.querySelectorAll('.fm-metric').map((m) => m.childNodes.slice(0, 2).map((n) => (n as FakeElement).textContent))
    const layout = (v: ReturnType<typeof mount>, id: string) => $(v.root, `[data-id="${id}"] .fm-metrics`)!.getAttribute('class')
    const off = mount(viewOf(machines))
    assert.equal(layout(off, 'env-one'), 'fm-metrics')
    for (const id of ['local', 'env-one', 'env-four']) assert.deepEqual(metrics(off, id).map(([label]) => label), ['CPU', 'Memory'])
    assert.ok(!/GPU/.test($(off.root, '[data-id="env-one"]')!.getAttribute('aria-label') ?? ''))
    const on = mount(viewOf(machines, { gpuOnCards: true }))
    assert.deepEqual([layout(on, 'env-one'), layout(on, 'local')], ['fm-metrics fm-metrics--three', 'fm-metrics'])
    assert.deepEqual(metrics(on, 'env-one')[2], ['GPU', '12%'])
    assert.deepEqual(metrics(on, 'env-four')[2], ['GPU', '97%busiest of 4'])
    assert.match($(on.root, '[data-id="env-one"]')!.getAttribute('aria-label') ?? '', /memory 25%, GPU 12%\./)
    assert.match($(on.root, '[data-id="env-four"]')!.getAttribute('aria-label') ?? '', /memory 25%, busiest of 4 GPUs 97%\./)
    for (const id of ['local', 'env-silent']) assert.equal(metrics(on, id).length, 2)
  })

  test('disk space: the worst disk on the card, every disk on the page, and nothing with the setting off or no reading', () => {
    const volumes = [
      { name: 'Macintosh HD', totalBytes: 994e9, usedBytes: 412e9, main: true },
      { name: 'Media', totalBytes: 4e12, usedBytes: 3.8e12 },
      { name: 'Scratch', totalBytes: 1e12, usedBytes: 0.992e12 }
    ]
    const disk = (list: unknown[]) => ({ net: null, gpu: null, battery: null, disk: { totalBytes: 994e9, usedBytes: 412e9, readBytesPerSec: null, writeBytesPerSec: null, volumes: list } }) as unknown as MachineView['system']
    const machines = [local(), machine({ id: 'env-one', system: disk(volumes.slice(0, 1)) }), machine({ id: 'env-three', system: disk(volumes) }), basic({ id: 'env-basic' })]
    const row = (root: FakeElement) => root.querySelectorAll('.fm-vol').map((r) => [$(r, '.fm-vol-label')!.textContent, $(r, '.fm-vol-pct')!.textContent, $(r, '.fm-vol-space')!.textContent, r.getAttribute('data-tone')])
    const v = mount(viewOf(machines, { diskSpace: true }))
    const cardOf = (view: ReturnType<typeof mount>, id: string) => $(view.root, `[data-id="${id}"]`)!
    assert.deepEqual(row(cardOf(v, 'env-one')), [['Macintosh HD', '41% used', '582 GB free', 'ok']])
    assert.deepEqual(row(cardOf(v, 'env-three')), [['Scratch', '99% used', '8 GB free', 'critical']])
    assert.match(cardOf(v, 'env-three').getAttribute('aria-label') ?? '', /memory 25%, disk Scratch 99% used, 8 GB free, critical\./)
    assert.deepEqual([$(cardOf(v, 'env-one'), '.fm-vol .fm-metric-label')?.textContent, $(cardOf(v, 'env-one'), '.fm-vol-label')?.getAttribute('title')], ['Disk', 'Macintosh HD'], 'labelled as CPU and memory are')
    for (const id of ['local', 'env-basic']) assert.deepEqual(row(cardOf(v, id)), [], id)
    v.handle.show('env-three')
    const section = $(v.root, '[data-key="disks"]')!
    assert.equal(section.getAttribute('aria-label'), 'Disks')
    assert.deepEqual(row(section).map((r) => [r[0], r[3]]), [['Macintosh HD', 'ok'], ['Media', 'ok'], ['Scratch', 'critical']], '95% of 4 TB with 200 GB free is fine')
    v.handle.show('env-one')
    assert.equal($(v.root, '[data-key="disks"]')!.getAttribute('aria-label'), 'Disk')
    v.handle.show('env-basic')
    assert.equal($(v.root, '[data-key="disks"]'), null)
    const off = mount(viewOf(machines))
    assert.equal(off.root.querySelectorAll('.fm-vol').length, 0)
    off.handle.show('env-three')
    assert.equal($(off.root, '[data-key="disks"]'), null)
  })

  test('more than 256 cores: one quiet line says per-core load is not drawn', () => {
    const perCore = Array.from({ length: 300 }, () => 40)
    const v = mount(viewOf([local(), machine({ host: { ...machine().host, cores: 300 }, cpu: { percent: 40, source: 'beacon', perCore, groups: null } })]))
    v.handle.show('env-a')
    assert.equal(v.root.querySelectorAll('.fm-core').length, 0)
    assert.equal($(v.root, '[data-key="cores-hidden"]')?.textContent, 'Per-core load is not drawn above 256 cores.')
    assert.match($(v.root, '[data-key="cpu"] .fm-section-head')?.textContent ?? '', /300 cores/)
  })

  test('an online card says how long ago its newest reading came, in a short form that keeps its width', () => {
    const v = mount(viewOf([local(), machine({ history: { t: [NOW - 62 * 60_000, NOW - 2_000], cpu: [30, 40], mem: [20, 25] } })]))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    const ago = $(card, '.fm-card-ago')!
    assert.equal(ago.textContent, '2s ago')
    assert.deepEqual([ago.getAttribute('data-since'), ago.getAttribute('data-template')], [String(NOW - 2_000), '{ago:short}'])
    assert.equal(ago.getAttribute('aria-hidden'), 'true', 'not rewritten every second for a screen reader…')
    assert.match(card.getAttribute('aria-label') ?? '', /Newest reading 2s ago\. Open details\.$/, '…which hears it in the card\'s name as of each reading')
  })

  test('no age on a card before its first reading', () => {
    const v = mount(viewOf([local(), machine({ history: { t: [], cpu: [], mem: [] } })]))
    assert.equal($(v.root, '[data-action="open"][data-id="env-a"] .fm-card-ago'), null)
  })

  test("an offline card's label says when it was last seen on the worker clock, as its text does", () => {
    // The worker's clock runs an hour ahead of this frame's; it last saw the machine 61 minutes ago.
    const ahead = 3_600_000
    const offline = machine({ online: false, status: 'offline', lastSeenAt: NOW + ahead - 61 * 60_000, health: { level: 'unknown', reasons: ['offline'], cpu: null, memory: null } })
    const v = mount(viewOf([local(), offline], { clockOffsetMs: ahead }))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    assert.equal($(card, '.fm-card-note')?.textContent, 'Last seen 1h 1m ago')
    assert.match(card.getAttribute('aria-label') ?? '', /Last seen 1h 1m ago\./)
  })

  test('history on the worker clock is drawn against the worker clock', () => {
    // The worker's clock runs an hour ahead of this frame's (its wall clock was set back).
    const ahead = 3_600_000
    const t = Array.from({ length: 180 }, (_, i) => NOW + ahead - (179 - i) * 10_000)
    const history = { t, cpu: t.map(() => 30), mem: t.map(() => 40) }
    const v = mount(viewOf([local(), machine({ history, lastSeenAt: NOW + ahead })], { clockOffsetMs: ahead }))
    const line = $(v.root, '[data-id="env-a"] .fm-spark .fm-line')?.getAttribute('d') ?? ''
    assert.ok((line.match(/[LC]/g) ?? []).length >= 25, `the spark spans the 30 minutes (${line.slice(0, 40)}…)`)
  })
})

describe('full readings: installing Fleet Monitor there', () => {
  const absent = (name: string, id = '00000000-0000-4000-8000-000000000001') => basic({ id, name })

  test('quotes a plain name; uses the id for a name a shell would read as code', () => {
    const v = mount(viewOf([local(), absent('Build Box'), absent('Build Box”; Write-Output injected; #', 'env-b')]))
    v.handle.show('00000000-0000-4000-8000-000000000001')
    $(v.root, '[data-action="access"]')!.click()
    assert.equal($(v.root, '[data-command]')?.textContent, 'orca plugin install mswdev.fleet-monitor --environment "Build Box"')
    v.handle.show('env-b')
    $(v.root, '[data-action="access"]')!.click()
    assert.equal($(v.root, '[data-command]')?.textContent, 'orca plugin install mswdev.fleet-monitor --environment=env-b')
  })

  test('with neither a safe name nor a safe id there is no command, only words', () => {
    const v = mount(viewOf([local(), absent('$(id)', '-bad id')]))
    v.handle.show('-bad id')
    $(v.root, '[data-action="access"]')!.click()
    assert.ok($(v.root, '[data-command]') === null, 'no command')
    assert.ok($(v.root, '[data-action="copy"]') === null, 'no copy button')
    assert.match(text(v.root), /cannot be put in a command safely/)
  })

  test('uses the launcher this computer has (orca-ide on Linux)', () => {
    const v = mount(viewOf([local(), absent('Build Box')], { cli: { path: '/x', source: 'bundled', error: null, launcher: 'orca-ide' } }))
    v.handle.show('00000000-0000-4000-8000-000000000001')
    $(v.root, '[data-action="access"]')!.click()
    assert.match($(v.root, '[data-command]')?.textContent ?? '', /^orca-ide plugin install /)
  })

  test('the body exists while collapsed, and "Copied" is announced', () => {
    const v = mount(viewOf([local(), absent('Build Box')]))
    v.handle.show('00000000-0000-4000-8000-000000000001')
    const toggle = $(v.root, '[data-action="access"]')!
    const body = $(v.root, `#${toggle.getAttribute('aria-controls')}`)
    assert.ok(body, 'aria-controls names an element while collapsed')
    assert.equal(body.hasAttribute('hidden'), true)
    toggle.click()
    const status = $(v.root, '[role="status"][aria-live="polite"]')
    assert.ok(status, 'the live region is there before anything is copied')
    assert.equal(status.textContent, '')
    $(v.root, '[data-action="copy"]')!.click()
    assert.equal(v.document.copied[0], 'orca plugin install mswdev.fleet-monitor --environment "Build Box"')
    assert.equal($(v.root, '[role="status"][aria-live="polite"]')?.textContent, 'Command copied')
  })
})

describe('reading a machine over SSH', () => {
  type Ssh = NonNullable<MachineView['ssh']>
  const over = (ssh: Partial<Ssh>) => basic({ ssh: { address: null, suggested: '192.0.2.7', state: 'off', ...ssh } })
  const failed = (problem: Ssh['problem']) => over({ address: 'build@far.example', state: 'failed', problem })
  const page = (m: MachineView, ssh?: (id: string, address: string, trust?: string) => Promise<boolean | null>) => {
    const v = mount(viewOf([local(), m]), null, null, ssh)
    v.handle.show('env-a')
    return v
  }
  const field = (root: FakeElement) => $(root, '[data-input="ssh"]')!

  test('one row under the header that opens to both ways, installing first, with the address it was paired at', () => {
    const v = page(over({}))
    assert.deepEqual(parts(v.root), ['access', 'cpu', 'memory', 'system'])
    const toggle = $(v.root, '[data-action="access"]')!
    const body = $(v.root, `#${toggle.getAttribute('aria-controls')}`)!
    const open = () => [toggle.getAttribute('aria-expanded'), body.hasAttribute('hidden')]
    assert.deepEqual([text(toggle), ...open()], ['Get full readings from this machine', 'false', true])
    toggle.click()
    assert.deepEqual(open(), ['true', false])
    assert.deepEqual(body.querySelectorAll('h2').map(text), [
      'Install Fleet Monitor on this machine for measured CPU, activity and processes',
      'Use SSH if it cannot run plugins, like a headless server'
    ])
    assert.equal(field(v.root).value, '192.0.2.7')
    assert.equal(text(field(v.root).parentNode as FakeElement), 'SSH address', 'the field has a label')
    toggle.click()
    assert.deepEqual(open(), ['false', true])
  })

  test('SSH alone where Orca lists no plugins (its headless server); installing alone where SSH cannot be offered', () => {
    const ways = (m: MachineView) => {
      const row = $(page(m).root, '[data-key="access"]')!
      return [row.querySelectorAll('h2').map((title) => text(title).split(' ')[0]), $(row, '[data-input="ssh"]') !== null, row.querySelector('svg')!.querySelectorAll('path').map((p) => p.getAttribute('d')).join()]
    }
    const both = ways(over({}))
    const ssh = ways({ ...over({}), beacon: { ...basic().beacon, remotePlugin: 'unknown' } })
    const install = ways(basic())
    assert.deepEqual([both, ssh, install].map(([titles, field]) => [titles, field]), [
      [['Install', 'Use'], true],
      [[], true],
      [['Install'], false]
    ], 'the one way there is needs no title of its own')
    assert.deepEqual([install[2] === both[2], ssh[2] === both[2]], [true, false], 'nor is SSH a download')
  })

  test('Enter and Connect send the address as typed; an answer of no is said at the field', async () => {
    const sent: [string, string][] = []
    let answer: boolean | null = false
    const v = page(over({}), async (id, address) => {
      sent.push([id, address])
      return answer
    })
    $(v.root, '[data-action="access"]')!.click()
    const type = (value: string) => {
      field(v.root).value = value
      field(v.root).dispatchEvent({ type: 'input', target: field(v.root) })
    }
    type(' build@far.example ')
    field(v.root).dispatchEvent({ type: 'keydown', key: 'Enter', target: field(v.root), preventDefault: () => {} } as never)
    assert.equal($(v.root, '[data-action="ssh-connect"]')!.getAttribute('aria-disabled'), 'true', 'working')
    await settle()
    assert.deepEqual(sent, [['env-a', 'build@far.example']])
    assert.equal(field(v.root).getAttribute('aria-invalid'), 'true')
    const error = $(v.root, `#${field(v.root).getAttribute('aria-describedby')}`)!
    assert.match(text(error), /^SSH cannot use that address/)
    assert.ok(v.root.querySelectorAll('[role="status"]').some((s) => text(s) === text(error)), 'and it is spoken')
    assert.equal(field(v.root).value, ' build@far.example ', 'what was typed stays')
    answer = null
    $(v.root, '[data-action="ssh-connect"]')!.click()
    await settle()
    assert.match(text($(v.root, '.fm-ssh-error')!), /could not be saved/)
    type('')
    $(v.root, '[data-action="ssh-connect"]')!.click()
    await settle()
    assert.equal(sent.length, 2, 'an empty field is not sent: that would be Disconnect')
    assert.match(text($(v.root, '.fm-ssh-error')!), /^SSH cannot use that address/)
  })

  test('each failure, in the same row: what it is, what to do next, the address to correct, and Cancel', () => {
    const cases: [Ssh['problem'], RegExp, RegExp][] = [
      [{ kind: 'no-ssh' }, /^This computer has no ssh command/, /Install OpenSSH/],
      [{ kind: 'host-key', key: '' }, /does not know the SSH key at build@far.example/, /Connect once from a terminal/],
      [{ kind: 'key-changed' }, /has changed$/, /Another machine may be answering.*in a terminal/],
      [{ kind: 'sign-in' }, /did not let this computer sign in/, /passphrase has to be added to your ssh agent first, with ssh-add/],
      [{ kind: 'unreachable', detail: 'ssh: connect to host far.example port 22: Connection refused' }, /cannot be reached/, /Connection refused/],
      [{ kind: 'no-node' }, /^No Node\.js/, /Install Node\.js 24/],
      [{ kind: 'dropped' }, /dropped/, /connecting again/],
      [{ kind: 'other', detail: XSS }, /did not work/, /<img src=x/],
      [{ kind: 'mismatch', figure: 'platform', there: 'linux', orca: 'darwin' }, /is another machine/, /It runs Linux, and Orca says Build Box runs macOS/],
      [{ kind: 'mismatch', figure: 'cores', there: 4, orca: 8 }, /is another machine/, /It has 4 cores, and Orca says Build Box has 8/],
      [{ kind: 'mismatch', figure: 'memory', there: 16 * GIB, orca: 32 * GIB }, /is another machine/, /It has 16 GB of memory, and Orca says Build Box has 32 GB/]
    ]
    for (const [problem, title, body] of cases) {
      const v = page(failed(problem))
      assert.deepEqual(parts(v.root), ['access', 'cpu', 'memory', 'system'], 'and neither way is offered beside it')
      const row = $(v.root, '.fm-access')!
      assert.match(text($(row, '.fm-access-text')!), title)
      assert.match(text($(row, '.fm-access-body')!), body)
      assert.equal(field(v.root).value, 'build@far.example')
      assert.deepEqual(row.querySelectorAll('button').map(text), ['Cancel', 'Connect'])
      const spoken = $(v.root, '[data-key="ssh-status"]')!.childNodes.map((line) => line.textContent)
      assert.deepEqual([spoken.length, title.test(spoken[0]!)], [2, true], 'spoken as two sentences')
      assert.equal(/Update |orca plugin/.test(text(v.root)), false)
    }
    assert.deepEqual(dom.document.markupWrites, [])
  })

  test('connected: the page of a full machine, with SSH a fact in System and Disconnect beside it', async () => {
    const sent: string[] = []
    const beacon = { ...machine().beacon, pluginKey: null, remotePlugin: 'absent' as const, overSsh: true as const, version: '1.0.0' }
    const v = page(machine({ beacon, ssh: { address: 'build@far.example', suggested: '', state: 'connected' } }), async (_id, address) => {
      sent.push(address)
      return true
    })
    assert.deepEqual(parts(v.root), ['cpu', 'memory', 'system'])
    assert.equal(text(v.root.querySelectorAll('[data-key="system"] .fm-fact').at(-1)!), 'ConnectionSSH, build@far.exampleDisconnect')
    assert.equal(text($(v.root, '[data-key="ssh-status"]')!), 'Read over SSH from build@far.example', 'spoken')
    assert.equal($(v.root, '[data-input="ssh"]'), null)
    assert.equal(/Update Fleet|out of date|Install Fleet Monitor/i.exec(text(v.root)), null)
    $(v.root, '[data-action="ssh-disconnect"]')!.click()
    await settle()
    assert.deepEqual(sent, [''])
  })

  test('focus: on the row while it connects, never on Cancel; then on what stood under it; and in System after Disconnect', async () => {
    const v = page(over({}), async () => true)
    $(v.root, '[data-action="access"]')!.click()
    const connecting = over({ address: 'build@far.example', state: 'off' })
    $(v.root, '[data-action="ssh-connect"]')!.focus()
    $(v.root, '[data-action="ssh-connect"]')!.click()
    v.push(viewOf([local(), connecting]))
    await settle()
    assert.deepEqual(parts(v.root), ['access', 'cpu', 'memory', 'system'])
    assert.equal(text($(v.root, '.fm-access')!), 'Connecting to build@far.example over SSH…Cancel')
    const focused = () => v.document.activeElement?.getAttribute('data-key') ?? v.document.activeElement?.getAttribute('data-id') ?? v.document.activeElement?.tagName
    assert.equal(focused(), 'access')
    const connected = viewOf([local(), machine({ beacon: { ...machine().beacon, overSsh: true as const }, ssh: { address: 'build@far.example', suggested: '', state: 'connected' } })])
    v.push(connected)
    assert.equal(parts(v.root)[0], 'cpu')
    assert.equal(focused(), 'cpu')
    $(v.root, '[data-action="ssh-disconnect"]')!.focus()
    v.push(viewOf([local(), over({})]))
    assert.equal(focused(), 'system')

    v.push(connected)
    $(v.root, '[data-action="ssh-disconnect"]')!.focus()
    v.document.focused = false
    v.push(viewOf([local(), over({})]))
    assert.equal(focused(), 'BODY', 'never taken from a terminal being typed in')
  })

  test('a key not known yet: shown whole, with what to compare it with; trusting sends that key, once', async () => {
    const key = 'ssh-ed25519 SHA256:w7SxhL2U/OEdVVR17JmbmdBuCtmEEzU/p/vtzCcxUd8'
    const sent: unknown[][] = []
    let kept: boolean | null = null
    const v = page(failed({ kind: 'host-key', key }), async (...args) => {
      sent.push(args)
      return kept
    })
    const row = $(v.root, '.fm-access')!
    assert.match(text(row), /Run this on Build Box\. Trust the key below only if it shows the same SHA256 text\./)
    assert.deepEqual(row.querySelectorAll('button').map(text), ['Cancel', 'Copy', 'Trust and connect'], 'and no address beside it')
    $(row, '[data-action="copy"]')!.click()
    assert.deepEqual(v.document.copied, ['ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub'])
    const trust = () => $(v.root, '[data-action="ssh-trust"]')!
    assert.equal(text($(v.root, `#${trust().getAttribute('aria-describedby')}`)!), key)
    trust().click()
    trust().click()
    await settle()
    assert.deepEqual(sent, [['env-a', 'build@far.example', key]])
    assert.match(text($(v.root, '.fm-ssh-error')!), /could not be saved/)
    kept = true
    trust().click()
    await settle()
    assert.equal(sent.length, 2)

    const command = (offered: string, windows?: boolean) => {
      const m = failed({ kind: 'host-key', key: offered })
      return $(page({ ...m, ssh: { ...m.ssh!, windows } }).root, '[data-command]')?.textContent
    }
    assert.equal(command('ecdsa-sha2-nistp256 SHA256:x', true), 'ssh-keygen -lf C:\\ProgramData\\ssh\\ssh_host_ecdsa_key.pub')
    assert.equal(command('ssh-rsa SHA256:x'), 'ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub')
  })

  for (const [how, label] of [['connected', 'Disconnect'], ['offline', 'Stop using SSH'], ['connecting', 'Cancel'], ['failed', 'Cancel']] as const) {
    test(`a stop that fails while ${how} says so beside "${label}" and aloud, never of the address`, async () => {
      const FAILED = 'Could not confirm that SSH was turned off. Try again.'
      const m = {
        connected: machine({ beacon: { ...machine().beacon, overSsh: true as const }, ssh: { address: 'build@far.example', suggested: '', state: 'connected' } }),
        offline: { ...over({ address: 'build@far.example' }), online: false, status: 'offline' as const },
        connecting: over({ address: 'build@far.example' }),
        failed: failed({ kind: 'sign-in' })
      }[how]
      let answer: boolean | null = false
      const v = page(m, async () => answer)
      const stop = () => $(v.root, '[data-action="ssh-disconnect"]')!
      const said = () => $(v.root, '[data-key="ssh-status"]')!.textContent
      // The worker says no, then does not answer.
      for (answer of [false, null]) {
        stop().focus()
        stop().click()
        assert.equal(stop().getAttribute('aria-disabled'), 'true')
        assert.notEqual(said(), FAILED, 'so the second time is heard too')
        assert.equal(text(v.root).includes('Connecting…'), false)
        await settle()
        v.runTimers()
        const error = $(v.root, `#${stop().getAttribute('aria-describedby')}`)!
        assert.deepEqual([stop().textContent, error.textContent, said()], [label, FAILED, FAILED])
        assert.equal(error.parentNode === stop().parentNode, true, 'beside it')
        assert.equal(v.document.activeElement === stop(), true)
        assert.equal(v.root.querySelectorAll('.fm-ssh-error').length, 1)
        assert.notEqual($(v.root, '[data-input="ssh"]')?.getAttribute('aria-invalid'), 'true')
      }
      // It had stopped after all.
      v.push(viewOf([local(), over({})]))
      assert.equal(v.root.querySelectorAll('.fm-ssh-error').length, 0)
      assert.equal(said(), '')
    })
  }

  test('offline: an address kept for it is said, and can be given up', async () => {
    const sent: string[] = []
    const offline = (ssh?: Partial<Ssh>) => ({ ...over(ssh ?? {}), online: false, status: 'offline' as const })
    const v = page(offline({ address: 'build@far.example' }), async (_id, address) => {
      sent.push(address)
      return true
    })
    assert.deepEqual(parts(v.root).slice(0, 2), ['access', 'offline'])
    assert.equal(text($(v.root, '.fm-access')!), 'Connects to build@far.example over SSH once it is back onlineStop using SSH', 'not Cancel: nothing is being tried')
    $(v.root, '[data-action="ssh-disconnect"]')!.focus()
    $(v.root, '[data-action="ssh-disconnect"]')!.click()
    v.push(viewOf([local(), offline()]))
    await settle()
    v.runTimers()
    assert.deepEqual(sent, [''])
    assert.equal(parts(v.root).includes('access'), false, 'nothing is offered while it is offline')
    assert.equal(v.document.activeElement?.getAttribute('data-action'), 'retry')
  })
})

describe("a machine's page", () => {
  const disk = (name: string, usedPct: number, main = false) => ({ name, totalBytes: 100e9, usedBytes: usedPct * 1e9, ...(main ? { main: true as const } : {}) })
  const gpu = (id: string, percent: number, mem: number | null = null) => ({ id, name: 'NVIDIA RTX A6000', percent, memUsedBytes: mem && mem * GIB, memTotalBytes: mem && 100 * GIB, tempC: null, powerW: null, powerLimitW: null, clockMhz: null, cores: null })
  const system = { net: null, battery: null, gpu: { percent: 97, devices: [gpu('0000:01:00.0', 97, 96), gpu('0000:02:00.0', 3, 40)] }, disk: { volumes: [disk('/', 40, true), disk('/scratch', 97)] } } as unknown as MachineView['system']
  const workspaces = { byCpu: [{ id: 'w', name: 'payments-api', repo: '', cpu: 88, memory: 2 * GIB, sessions: 1 }], byMemory: [] } as MachineView['workspaces']
  /** Strained CPU, macOS's memory pressure critical, a full disk, and an Orca older than this desk's. */
  const troubled = (over: Partial<MachineView> = {}) =>
    machine({
      system,
      workspaces,
      orcaVersion: '1.4.300',
      health: { level: 'critical', reasons: ['CPU 86% ≥ 85%'], cpu: 'strained', memory: 'critical' },
      cpu: { percent: 86, source: 'beacon', perCore: [86, 86, 86, 86], groups: null },
      memory: { total: 16 * GIB, used: 15 * GIB, available: GIB, percent: 94, source: 'beacon', reliable: true, kind: 'used', pressurePercent: 90, mac: { total: 16 * GIB, used: 15 * GIB, pressure: 'critical' } } as unknown as MachineView['memory'],
      ...over
    })
  const viewWith = (...machines: MachineView[]) => viewOf([local({ orcaVersion: '1.4.328' }), ...machines], { diskSpace: true })
  const fold = (root: FakeElement, id: string) => $(root, `[data-action="fold"][data-id="${id}"]`)!
  const section = (root: FakeElement, key: string) => $(root, `[data-key="${key}"]`)!

  test('one order: what is wrong, CPU, memory, disk, System, then the lists that grow', () => {
    const lost = { how: 'stale' as const, since: NOW, lastReadingAt: NOW, level: 'critical' as const, summary: 'x' }
    const v = mount(viewWith(troubled({ lost })))
    v.handle.show('env-a')
    assert.deepEqual(parts(v.root), ['lost', 'cpu', 'memory', 'disks', 'system', 'gpu:0000:01:00.0', 'gpu:0000:02:00.0', 'workspaces'])
  })

  test("a section's heading folds it to its name, its level in words and its main figure", () => {
    const v = mount(viewWith(troubled()))
    v.handle.show('env-a')
    const ids = v.root.querySelectorAll('[data-action="fold"]').map((b) => b.getAttribute('data-id')!)
    assert.deepEqual(ids, ['cpu', 'memory', 'disks', 'system', 'gpu:1', 'gpu:2', 'workspaces'])
    for (const id of ids) {
      const button = fold(v.root, id)
      assert.deepEqual([button.tagName.toLowerCase(), (button.parentNode as FakeElement).tagName.toLowerCase(), button.getAttribute('aria-expanded')], ['button', 'h2', 'true'], 'a real button in the heading, open at first')
      button.focus()
      button.click()
      assert.equal(button.getAttribute('aria-expanded'), 'false')
      assert.ok(v.document.activeElement === button, 'focus stays on it')
    }
    const line = (key: string) => [text(section(v.root, key)), section(v.root, key).getAttribute('data-tone')]
    assert.deepEqual(line('cpu'), ['CPUStrained86%', 'strained'])
    assert.deepEqual(line('memory'), ['MemoryCriticalpressure critical94%', 'critical'])
    assert.deepEqual(line('disks'), ['DisksCritical/scratch97% used', 'critical'])
    assert.deepEqual(line('system'), ['SystemOrca 1.4.300 is out of date: This desk runs 1.4.328', null])
    assert.deepEqual(line('gpu:0000:01:00.0'), ['GPU 1StrainedMemory 96% ·Load 97%', 'ok'], 'nearly full memory is still said, and which figure is which')
    assert.deepEqual(line('gpu:0000:02:00.0'), ['GPU 23%', 'ok'])
    assert.deepEqual(line('workspaces'), ['Top workspacespayments-api22%', null])
    assert.equal(v.root.querySelectorAll('.fm-plot').length, 0, 'and nothing under them is drawn')
    fold(v.root, 'cpu').click()
    assert.equal(fold(v.root, 'cpu').getAttribute('aria-expanded'), 'true')
    assert.equal(section(v.root, 'cpu').querySelectorAll('.fm-plot').length, 1)
  })

  test('folded is folded on every machine, GPUs by their number, and is kept for the next panel', () => {
    const items = new Map<string, string>()
    const storage = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) }
    const other = troubled({ id: 'env-b', name: 'Second Box', system: { ...system, gpu: { percent: 5, devices: [gpu('0000:0a:00.0', 5), gpu('0000:0b:00.0', 6), gpu('0000:0c:00.0', 7)] } } as MachineView['system'] })
    const view = viewWith(troubled(), other)
    const v = mount(view, null, null, undefined, createFoldStore(storage))
    v.handle.show('env-a')
    fold(v.root, 'gpu:2').click()
    fold(v.root, 'system').click()
    assert.equal(items.get('fleet-monitor.folded'), '["gpu:2","system"]')
    const folded = (root: FakeElement) => root.querySelectorAll('.is-folded').map((s) => s.getAttribute('data-key'))
    v.handle.show('env-b')
    assert.deepEqual(folded(v.root), ['system', 'gpu:0000:0b:00.0'])
    dom.restore()
    dom = installFakeDom()
    const next = mount(view, null, null, undefined, createFoldStore(storage))
    next.handle.show('env-a')
    assert.deepEqual(folded(next.root), ['system', 'gpu:0000:02:00.0'])
  })

  test('a section folded in another window is folded here', () => {
    let kept: string[] = []
    let changed = () => {}
    const store: ListStore = { load: () => kept, save: () => {}, onChange: (listener) => ((changed = listener), () => {}) }
    const v = mount(viewWith(troubled()), null, null, undefined, store)
    v.handle.show('env-a')
    assert.equal(fold(v.root, 'memory').getAttribute('aria-expanded'), 'true')
    kept = ['memory']
    changed()
    assert.equal(fold(v.root, 'memory').getAttribute('aria-expanded'), 'false')
  })
})

test('Retry keeps keyboard focus while it works and after', async () => {
  const v = mount(viewOf([local(), machine({ online: false, status: 'offline', error: 'timed out' })]))
  v.handle.show('env-a')
  const button = $(v.root, '[data-action="retry"]')!
  button.focus()
  assert.ok(v.document.activeElement === button, 'focused')
  button.click()
  assert.deepEqual(v.retries, ['env-a'])
  assert.equal(button.textContent, 'Retrying…')
  assert.equal(button.getAttribute('aria-disabled'), 'true')
  assert.ok(v.document.activeElement === button, 'focus stays while retrying')
  button.click()
  assert.deepEqual(v.retries, ['env-a'], 'a second press while retrying does nothing')
  await settle()
  v.runTimers()
  assert.equal(button.textContent, 'Retry connection')
  assert.ok(v.document.activeElement === button, 'and after')
})

test('morphing keeps a focused card focused across redraws', () => {
  const v = mount(viewOf([local(), machine()]))
  const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
  card.focus()
  v.handle.show(null)
  v.handle.show(null)
  assert.ok(v.document.activeElement === card, 'still focused')
})

describe('memory (1.1)', () => {
  const reading = {
    total: 16 * GIB,
    used: 15.1 * GIB,
    app: 9.6 * GIB,
    wired: 2.5 * GIB,
    compressed: 3 * GIB,
    cached: 1.2 * GIB,
    swapUsed: 6.2 * GIB,
    swapTotal: 7 * GIB,
    pressure: 'warning' as const,
    availablePercent: 12,
    pageSize: 16_384,
    swapInsPerSec: 2,
    swapOutsPerSec: 120,
    sustainedSwapOutsPerSec: 100
  }
  const history = { t: [NOW - 120_000, NOW - 60_000, NOW - 1_000], cpu: [20, 21, 22], mem: [80, 85, 88], ram: [90, 92, 94.4] }
  /** A remote Mac with Fleet Monitor 1.1: RAM in use from its own reading. */
  const mini = (over: Partial<MachineView> = {}): MachineView =>
    machine({
      id: 'env-mini',
      name: 'Mac mini',
      host: { ...machine().host, platform: 'darwin' },
      memory: { total: 16 * GIB, used: 15.1 * GIB, available: 0.9 * GIB, percent: 94.4, source: 'beacon', reliable: true, kind: 'used', pressurePercent: 88, mac: reading },
      health: { level: 'strained', reasons: ['macOS memory pressure warning, 12% available'], cpu: 'ok', memory: 'strained' },
      history,
      ...over
    })
  /** A Mac without Fleet Monitor: Orca's memory pressure reading. */
  const pressureMac = (over: Partial<MachineView> = {}): MachineView =>
    basic({
      id: 'env-b',
      name: 'Studio Two',
      memory: { total: 32 * GIB, used: 28.8 * GIB, available: 3.2 * GIB, percent: 90, source: 'orca', reliable: true, kind: 'pressure', pressurePercent: 90 },
      health: { level: 'strained', reasons: ['memory pressure 90% ≥ 88%'], cpu: null, memory: 'strained' },
      history: { t: [NOW - 60_000, NOW - 1_000], cpu: [50, 60], mem: [89, 90] },
      ...over
    })

  test('a card with RAM in use: used %, used / total GB, and a quiet pressure marker', () => {
    const v = mount(viewOf([local(), mini()]))
    const card = $(v.root, '[data-action="open"][data-id="env-mini"]')!
    const memory = card.querySelectorAll('.fm-metric')[1]!
    assert.equal(text($(memory, '.fm-metric-label')!), 'Memorypressure warning')
    assert.equal($(memory, '.fm-pressure')?.getAttribute('data-health'), 'strained')
    assert.equal(text($(memory, '.fm-big')!), '94%')
    assert.equal(text($(memory, '.fm-sub')!), '15.1/16 GB')
    assert.equal(memory.getAttribute('data-tone'), 'strained')
    assert.match(card.getAttribute('aria-label') ?? '', /RAM 94% used \(15\.1 of 16 GB\), memory pressure warning/)
    const fine = mount(viewOf([local(), mini({ memory: { ...mini().memory!, mac: { ...reading, pressure: 'normal' } } })]))
    assert.equal($(fine.root, '.fm-pressure'), null, 'no marker while pressure is normal')
  })

  test("a card with only Orca's reading of a Mac: memory pressure, and nothing called used", () => {
    const v = mount(viewOf([local(), pressureMac()]))
    const card = $(v.root, '[data-action="open"][data-id="env-b"]')!
    const memory = card.querySelectorAll('.fm-metric')[1]!
    assert.equal(text($(memory, '.fm-metric-label')!), 'Memory pressure')
    assert.equal(text($(memory, '.fm-big')!), '90%')
    assert.equal(text($(memory, '.fm-sub')!), '32 GB', 'how much RAM there is, not a "used" figure')
    assert.ok(!/used|28\.8/i.test(text(card) + (card.getAttribute('aria-label') ?? '')))
    assert.match(card.getAttribute('aria-label') ?? '', /memory pressure 90%/)
  })

  test('the detail of a Mac with RAM in use: used % with average and peak, its chart, and the rows', () => {
    const v = mount(viewOf([local(), mini()]))
    v.handle.show('env-mini')
    const section = $(v.root, '[data-key="memory"]')!
    assert.equal(text($(section, 'h2')!), 'Memory')
    assert.equal(text($(section, '.fm-section-head .fm-sub')!), '15.1 / 16 GB')
    assert.equal(text($(section, '.fm-reading')!), '94%usedavg 92% · peak 94%')
    assert.equal(
      $(section, '.fm-plot svg')?.getAttribute('aria-label'),
      'RAM used over the last 30 minutes: now 94%, average 92%, peak 94%',
      'drawn from RAM in use, not from pressure'
    )
    const rows = $(section, '[data-key="mem-facts"]')!.querySelectorAll('.fm-fact').map((row) => [text($(row, 'dt')!), text($(row, 'dd')!)])
    assert.deepEqual(rows, [
      ['App memory', '9.6 GB'],
      ['Wired', '2.5 GB'],
      ['Compressed', '3 GB'],
      ['Cached files', '1.2 GB'],
      ['Swap used', '6.2 GBof 7 GB · 2 in · 120 out pages/s'],
      ['Memory pressure', 'Warning · 12% available']
    ])
    assert.equal($(section, '.fm-pressure-value')?.getAttribute('data-health'), 'strained')
    assert.equal(text($(v.root, '.fm-reasons')!), 'Strained: macOS memory pressure warning, 12% available')
  })

  test('the detail of a Windows computer: RAM in use, and Task Manager\'s memory rows', () => {
    const gb = 2 ** 30
    const pc = machine({
      id: 'env-pc',
      name: 'PC',
      host: { hostname: 'pc', platform: 'win32', arch: 'x64', cpuModel: 'AMD Ryzen 9', cores: 32, uptimeSec: 100 },
      memory: { total: 96 * gb, used: 26 * gb, available: 70 * gb, percent: 27.1, source: 'orca', reliable: true },
      system: { net: null, disk: null, gpu: null, battery: null, winMemory: { available: 70 * gb, committed: 40 * gb, commitLimit: 110 * gb, cached: 50 * gb, pagedPool: gb, nonPagedPool: gb / 2 } }
    })
    const v = mount(viewOf([local(), pc]))
    v.handle.show('env-pc')
    const section = $(v.root, '[data-key="memory"]')!
    assert.equal(text($(section, 'h2')!), 'Memory')
    assert.match(text($(section, '.fm-reading')!), /^27%used/)
    const rows = $(section, '[data-key="mem-facts"]')!.querySelectorAll('.fm-fact').map((row) => [text($(row, 'dt')!), text($(row, 'dd')!)])
    assert.deepEqual(rows, [
      ['In use', '26 GB'],
      ['Available', '70 GB'],
      ['Committed', '40 GBof 110 GB'],
      ['Cached', '50 GB'],
      ['Paged pool', '1 GB'],
      ['Non-paged pool', '512 MB']
    ])
    // Without the reading (1.2 there, or not read yet): no rows, and nothing called used.
    const older = mount(viewOf([local(), { ...pc, system: null }]))
    older.handle.show('env-pc')
    assert.equal($($(older.root, '[data-key="memory"]')!, '[data-key="mem-facts"]'), null)
    assert.ok(!/used/.test(text($(older.root, '[data-key="memory"] .fm-reading')!)))
  })

  test('the detail of a basic Mac: memory pressure, and what installing Fleet Monitor there adds', () => {
    const v = mount(viewOf([local(), pressureMac()]))
    v.handle.show('env-b')
    const section = $(v.root, '[data-key="memory"]')!
    assert.equal(text($(section, 'h2')!), 'Memory pressure')
    // The install row says what installing adds; the note beside the figure does not repeat it.
    assert.equal(text($(section, '[data-key="pressure-note"]')!), 'Memory pressure as Orca reads it, not RAM in use.')
    assert.equal(text($(v.root, '.fm-access-body h2')!), 'Install Fleet Monitor on this machine for real RAM usage, activity and processes')
    assert.equal($(section, '[data-key="mem-facts"]'), null)
    assert.ok(!/\bused\b/i.test(text(section).replace('not RAM in use', '')))
    // Not known yet whether Fleet Monitor is there (no install row): the note says it instead.
    const unknown = mount(viewOf([local(), pressureMac({ beacon: { state: 'absent', ageMs: null, seq: null, pluginKey: null, remotePlugin: 'unknown' } })]))
    unknown.handle.show('env-b')
    assert.equal($(unknown.root, '[data-action="access"]'), null)
    assert.equal(
      text($(unknown.root, '[data-key="pressure-note"]')!),
      'Memory pressure as Orca reads it, not RAM in use. Installing Fleet Monitor on that machine adds real RAM usage, swap and pressure.'
    )
    const overSsh = mount(viewOf([local(), pressureMac({ ssh: { address: 'build@far.example', suggested: '', state: 'failed', problem: { kind: 'dropped' } } })]))
    overSsh.handle.show('env-b')
    assert.equal(text($(overSsh.root, '[data-key="pressure-note"]')!), 'Memory pressure as Orca reads it, not RAM in use.', 'nor where SSH was chosen instead')
    const installed = mount(viewOf([local(), pressureMac({ beacon: { state: 'absent', ageMs: null, seq: null, pluginKey: null, remotePlugin: 'installed' } })]))
    installed.handle.show('env-b')
    assert.match(text($(installed.root, '[data-key="pressure-note"]')!), /Turning Fleet Monitor on there adds real RAM usage, swap and pressure\.$/)
  })

  test('a Mac still on 1.0.0 is full tier with only the pressure reading: updating there adds RAM in use', () => {
    const old = machine({
      id: 'env-old',
      host: { ...machine().host, platform: 'darwin' },
      memory: { total: 16 * GIB, used: 9 * GIB, available: 7 * GIB, percent: 56, source: 'orca', reliable: true, kind: 'pressure', pressurePercent: 56 }
    })
    const v = mount(viewOf([local(), old]))
    v.handle.show('env-old')
    assert.match(text($(v.root, '[data-key="pressure-note"]')!), /Updating Fleet Monitor there to 1\.1 or later adds real RAM usage, swap and pressure\.$/)
  })

  test('Linux and other machines keep their memory figure and its wording', () => {
    const v = mount(viewOf([local(), machine(), basic({ id: 'env-l', name: 'Linux Box' })]))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    const memory = card.querySelectorAll('.fm-metric')[1]!
    assert.deepEqual([text($(memory, '.fm-metric-label')!), text($(memory, '.fm-big')!), text($(memory, '.fm-sub')!)], ['Memory', '25%', '8/32 GB'])
    v.handle.show('env-l')
    assert.equal(text($(v.root, '.fm-access-body h2')!), 'Install Fleet Monitor on this machine for measured CPU, activity and processes')
    assert.equal($(v.root, '[data-key="pressure-note"]'), null)
  })

  test('an offline Mac: its last known RAM in use comes from its own history column', () => {
    const v = mount(viewOf([local(), mini({ online: false, status: 'offline', health: { level: 'unknown', reasons: ['offline'], cpu: null, memory: null } })]))
    v.handle.show('env-mini')
    const facts = $(v.root, '[data-key="last-known"]')!.querySelectorAll('.fm-fact').map((row) => [text($(row, 'dt')!), text($(row, 'dd')!)])
    assert.deepEqual(facts.find((f) => f[0] === 'Memory'), ['Memory', '94% · 15.1 / 16 GB'])
  })
})

describe('a machine that stopped answering while its memory was short', () => {
  const lost = { how: 'unanswered' as const, since: NOW - 10_000, lastReadingAt: NOW - 25_000, level: 'critical' as const, summary: 'memory pressure critical, 15.8 of 16 GB used, swap 9.1 GB' }

  test('its card says so, at the level of its last reading, with that reading', () => {
    const off = machine({ online: false, status: 'offline', lost, health: { level: 'unknown', reasons: ['offline', 'stopped answering; last reading: memory pressure critical, 15.8 of 16 GB used, swap 9.1 GB'], cpu: null, memory: null } })
    const v = mount(viewOf([local(), off]))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    assert.equal(card.getAttribute('data-health'), 'critical')
    assert.match(text(card), /Stopped answering/)
    assert.equal($(card, '.fm-lost-note')?.textContent, 'Last reading 25s ago: memory pressure critical, 15.8 of 16 GB used, swap 9.1 GB')
    assert.match(card.getAttribute('aria-label') ?? '', /Stopped answering while its memory was elevated\. Last reading 25s ago: memory pressure critical/)
  })

  test('its detail opens on what stopped, and an online one whose readings stopped says so above its figures', async () => {
    const stale = machine({ lost: { ...lost, how: 'stale', level: 'strained' }, health: { level: 'strained', reasons: ['readings stopped; last reading: memory pressure warning'], cpu: 'ok', memory: 'ok' } })
    const v = mount(viewOf([local(), stale]))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    assert.match($(card, '.fm-lost-line')?.textContent ?? '', /^Readings stopped · Last reading 25s ago: memory pressure critical/)
    card.click()
    await settle()
    const section = $(v.root, '.fm-lost')!
    assert.ok(section, 'a notice at the top of the detail')
    assert.match(text(section), /Build Box’s readings stopped/)
  })

  test('memory Orca cannot give for a Mac is said to be unavailable', async () => {
    const m = machine({ memory: { total: 64 * GIB, used: 63 * GIB, available: GIB, percent: 98, source: 'orca', reliable: false, kind: 'unavailable' }, health: { level: 'ok', reasons: [], cpu: 'ok', memory: null } })
    const v = mount(viewOf([local(), m]))
    $(v.root, '[data-action="open"][data-id="env-a"]')!.click()
    await settle()
    assert.match(text($(v.root, '[data-key="unavailable-note"]')!), /^Memory unavailable/)
    assert.ok(!/98/.test(text($(v.root, '[data-key="memory"]')!)), 'no figure shown')
  })
})

describe('the version of Orca each machine runs', () => {
  const fleetOf = (...remotes: MachineView[]) => viewOf([local({ orcaVersion: '1.4.287' }), ...remotes])

  test('a card shows it small at its bottom right, its title on hover, and its label says it', () => {
    const v = mount(fleetOf(machine({ orcaVersion: '1.4.287' })))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    const foot = (card.childNodes as FakeElement[]).at(-1)!
    assert.equal(foot.getAttribute('class'), 'fm-card-orca', 'last, below the readings')
    assert.equal(text(foot), 'Orca 1.4.287')
    assert.equal(foot.getAttribute('title'), 'Orca 1.4.287: none of your machines runs a newer one')
    assert.equal(foot.getAttribute('aria-hidden'), 'true')
    assert.match(card.getAttribute('aria-label') ?? '', / Orca 1\.4\.287\. Open details\.$/)
  })

  test('out of date, it is red, and its title and label name the machine that runs the newest', () => {
    const v = mount(fleetOf(machine({ orcaVersion: '1.4.280' })))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    const foot = $(card, '.fm-card-orca')!
    assert.equal(foot.getAttribute('class'), 'fm-card-orca fm-card-orca--old')
    assert.equal(foot.getAttribute('title'), 'Orca 1.4.280 is out of date: This desk runs 1.4.287')
    assert.match(card.getAttribute('aria-label') ?? '', /Orca 1\.4\.280, out of date: This desk runs 1\.4\.287\./)
    assert.equal($(v.root, '[data-id="local"] .fm-card-orca--old'), null, 'not on the one up to date')
    v.handle.show('env-a')
    const row = v.root.querySelectorAll('.fm-fact').find((r) => text($(r, 'dt')!) === 'Orca version')!
    assert.equal(text($(row, '.fm-version-old')!), '1.4.280')
    assert.match(text(row), /out of date · 1\.4\.287 on This desk/)
  })

  test('none where it is not known, and none on an offline card, whose detail keeps the last known', () => {
    const v = mount(fleetOf(machine({ id: 'env-b', name: 'Quiet' }), machine({ orcaVersion: '1.4.280', online: false, status: 'offline' })))
    assert.equal($(v.root, '[data-id="env-b"] .fm-card-orca'), null)
    assert.ok(!/Orca/.test($(v.root, '[data-id="env-b"]')!.getAttribute('aria-label') ?? ''), 'nor in its label')
    assert.equal($(v.root, '[data-id="env-a"] .fm-card-orca'), null)
    v.handle.show('env-a')
    const row = v.root.querySelectorAll('.fm-fact').find((r) => text($(r, 'dt')!) === 'Orca version')!
    assert.equal(text($(row, 'dd')!), '1.4.280')
  })
})

describe('Fleet Monitor out of date on a machine', () => {
  const versioned = (version: string | null) =>
    machine({ beacon: { state: 'fresh', ageMs: 1_000, seq: 9, pluginKey: 'local.fleet-monitor', remotePlugin: 'running', version } })
  const fleetOf = (version: string | null) => viewOf([local(), versioned(version)], { cli: { path: '/x/orca', source: 'bundled', error: null, version: '1.4.0' } as never })

  test('its detail says so in red at the top, with the command that updates it', async () => {
    const v = mount(fleetOf('1.3.9'))
    v.handle.show('env-a')
    const warn = $(v.root, '[data-key="version-warn"]')!
    assert.ok(warn, 'shown')
    const sections = (($(v.root, '.fm-sections')!.childNodes) as FakeElement[]).map((n) => n.getAttribute('data-key'))
    assert.equal(sections[0], 'version-warn', 'first, above the charts')
    assert.equal(text($(warn, 'h2')!), 'Fleet Monitor is out of date here')
    assert.match(text(warn), /This machine runs Fleet Monitor 1\.3\.9; This desk runs 1\.4\.0\./)
    assert.equal($(warn, '[data-command]')!.textContent, 'orca plugin update local.fleet-monitor --environment "Build Box"', 'the key it is installed under there')
    const row = v.root.querySelectorAll('.fm-fact').find((r) => text($(r, 'dt')!) === 'Fleet Monitor')!
    assert.equal(text($(row, '.fm-version-old')!), '1.3.9')
    assert.match(text(row), /out of date · 1\.4\.0 is newest/)
  })

  test('its card carries a small red tag, and its label says why', () => {
    const v = mount(fleetOf('1.3.9'))
    const card = $(v.root, '[data-action="open"][data-id="env-a"]')!
    assert.equal(text($(card, '.fm-tag--warn')!), 'Outdated Version')
    const title = ($(card, '.fm-card-title')!.childNodes as FakeElement[]).map((n) => n.getAttribute('class'))
    assert.deepEqual(title, ['fm-name', 'fm-tag fm-tag--warn'], 'right after the name')
    assert.ok(($(card, '.fm-card-head')!.childNodes as FakeElement[]).at(-1)!.getAttribute('class') === 'fm-card-status', 'the ticking time at the right, apart from them')
    assert.match(card.getAttribute('aria-label') ?? '', /Fleet Monitor is out of date there\. Open details\.$/)
    assert.equal($(v.root, '[data-action="open"][data-id="local"] .fm-tag--warn'), null, 'not on the machine that is up to date')
  })

  test('one too old to name its version is out of date too; one up to date shows its version and no warning', () => {
    const old = mount(fleetOf(null))
    old.handle.show('env-a')
    assert.match(text($(old.root, '[data-key="version-warn"]')!), /This machine runs a Fleet Monitor older than 1\.4\.0/)
    dom.restore()
    dom = installFakeDom()
    const current = mount(fleetOf('1.4.0'))
    current.handle.show('env-a')
    assert.equal($(current.root, '[data-key="version-warn"]'), null)
    const row = current.root.querySelectorAll('.fm-fact').find((r) => text($(r, 'dt')!) === 'Fleet Monitor')!
    assert.equal(text($(row, 'dd')!), '1.4.0')
  })
})

describe('the "Star on GitHub" link', () => {
  /** A frame API as Orca gives it, offering `shell.openExternal` or not. */
  const frame = (offered: boolean) => {
    const opened: string[] = []
    const orca = {
      host: { has: (name: string) => offered && name === 'shell.openExternal', call: async () => null },
      shell: { openExternal: async (url: string) => {
        opened.push(url)
        return { opened: true }
      } }
    }
    return { orca, opened }
  }

  test('is drawn only where the frame offers shell.openExternal, and opens exactly the repository', () => {
    const offered = frame(true)
    const v = mount(viewOf([local()]), externalOpener(offered.orca))
    const link = $(v.root, '[data-action="star"]')!
    assert.ok(link, 'drawn')
    assert.equal(link.textContent, 'Star on GitHub')
    assert.equal(link.getAttribute('href'), null, 'a button, so the frame itself never navigates')
    link.click()
    assert.deepEqual(offered.opened, ['https://github.com/mswdev/orca-fleet-monitor'])
    dom.restore()
    dom = installFakeDom()
    const missing = frame(false)
    assert.equal(externalOpener(missing.orca), null)
    const w = mount(viewOf([local()]), externalOpener(missing.orca))
    assert.equal($(w.root, '[data-action="star"]'), null, 'not drawn without it')
    assert.equal(externalOpener({}), null, 'an Orca without host.has')
    assert.equal(externalOpener({ host: { has: () => true } }), null, 'or without shell.openExternal')
  })

  const starrable = () => viewOf([local()], { cli: { path: '/x/orca', source: 'bundled', error: null, canStar: true } })

  test('with the GitHub CLI on this computer, a press stars the project and says so, and opens nothing', async () => {
    const offered = frame(true)
    let asked = 0
    let answer: (starred: boolean) => void = () => {}
    const v = mount(starrable(), externalOpener(offered.orca), () => {
      asked += 1
      return new Promise<boolean>((resolve) => (answer = resolve))
    })
    const link = $(v.root, '[data-action="star"]')!
    link.focus()
    link.click()
    await settle()
    assert.equal(asked, 1)
    const busy = $(v.root, '[data-action="star"]')!
    assert.ok(busy === link && v.document.activeElement === link, 'the same button, still focused, while it works')
    assert.deepEqual([busy.textContent, busy.getAttribute('aria-disabled')], ['Starring…', 'true'])
    busy.click()
    await settle()
    assert.equal(asked, 1, 'a second press while it works asks nothing more')
    answer(true)
    await settle()
    // The same button, so the keyboard's focus stays where it was; it does nothing more.
    const done = $(v.root, '[data-action="star"]')!
    assert.ok(done === link && v.document.activeElement === link, 'and after: focus never drops to the page')
    assert.deepEqual([done.textContent, done.getAttribute('aria-disabled')], ['Starred on GitHub. Thank you.', 'true'])
    assert.equal($(v.root, '[data-key="foot-star"]')!.getAttribute('aria-live'), 'polite')
    done.click()
    await settle()
    assert.equal(asked, 1)
    assert.deepEqual(offered.opened, [], 'the page is not opened as well')
  })

  test('where starring fails, the project’s page opens at once, and the link is as it was', async () => {
    for (const fail of [() => Promise.reject(new Error('worker away')), async () => false]) {
      const offered = frame(true)
      const v = mount(starrable(), externalOpener(offered.orca), fail)
      $(v.root, '[data-action="star"]')!.click()
      await settle()
      assert.deepEqual(offered.opened, ['https://github.com/mswdev/orca-fleet-monitor'])
      assert.equal($(v.root, '[data-action="star"]')!.textContent, 'Star on GitHub')
      assert.equal($(v.root, '[data-action="star-open"]'), null)
      dom.restore()
      dom = installFakeDom()
    }
  })

  test('when Orca will not open it by then (the press is too old), the page is offered as a link of its own', async () => {
    let refuse = true
    const opened: string[] = []
    const open = async (url: string) => {
      if (refuse) throw Object.assign(new Error('needs a click'), { code: 'user_activation_required' })
      opened.push(url)
      return { opened: true }
    }
    const v = mount(starrable(), open, async () => false)
    $(v.root, '[data-action="star"]')!.click()
    await settle()
    const link = $(v.root, '[data-action="star-open"]')!
    assert.equal(link.textContent, 'Could not star from here. Open it on GitHub')
    refuse = false
    link.click()
    await settle()
    assert.deepEqual(opened, ['https://github.com/mswdev/orca-fleet-monitor'])
    assert.equal($(v.root, '[data-action="star"]')!.textContent, 'Star on GitHub', 'and the link is as it was')
  })

  test('a person who says no to opening the page is not told it failed', async () => {
    const v = mount(starrable(), async () => ({ opened: false, reason: 'cancelled' }), async () => false)
    $(v.root, '[data-action="star"]')!.click()
    await settle()
    assert.equal($(v.root, '[data-action="star-open"]'), null)
    assert.equal($(v.root, '[data-action="star"]')!.textContent, 'Star on GitHub')
  })

  test('without the GitHub CLI the link opens the page as before, and the worker is not asked', async () => {
    const offered = frame(true)
    let asked = 0
    const v = mount(viewOf([local()]), externalOpener(offered.orca), async () => {
      asked += 1
      return true
    })
    $(v.root, '[data-action="star"]')!.click()
    await settle()
    assert.equal(asked, 0)
    assert.deepEqual(offered.opened, ['https://github.com/mswdev/orca-fleet-monitor'])
  })

  test('where the frame cannot open a page (Orca in a browser or on a phone) there is no link, GitHub CLI or not', async () => {
    let asked = 0
    const star = async () => {
      asked += 1
      return true
    }
    const none = mount(viewOf([local()]), null, star)
    assert.equal($(none.root, '[data-key="foot"]'), null)
    dom.restore()
    dom = installFakeDom()
    const v = mount(starrable(), null, star)
    assert.equal($(v.root, '[data-key="foot"]'), null, 'a press there would star from the computer the worker runs on')
    assert.equal(asked, 0)
  })

  test('the foot names the running version on the right, the link on the left', () => {
    const offered = frame(true)
    const versioned = (cli: Record<string, unknown>) => viewOf([local()], { cli: { path: '/x/orca', source: 'bundled', error: null, ...cli } as never })
    const v = mount(versioned({ version: '1.4.0' }), externalOpener(offered.orca))
    const foot = $(v.root, '[data-key="foot"]')!
    assert.deepEqual(
      (foot.childNodes as FakeElement[]).map((n) => n.getAttribute('data-key')),
      ['foot-star', 'version']
    )
    assert.equal($(foot, '[data-key="version"]')!.textContent, 'v1.4.0')
    assert.equal($(foot, '[data-key="version"]')!.getAttribute('title'), 'Fleet Monitor 1.4.0')
    dom.restore()
    dom = installFakeDom()
    const browser = mount(versioned({ version: '1.4.0' }), null)
    assert.equal($(browser.root, '[data-key="version"]')?.textContent, 'v1.4.0', 'shown even where there is no link')
    assert.equal($(browser.root, '[data-action="star"]'), null)
    dom.restore()
    dom = installFakeDom()
    const odd = mount(versioned({ version: '<b>9</b>' }), null)
    assert.equal($(odd.root, '[data-key="foot"]'), null, 'anything but a plain version is not shown')
  })

  test('the Show Star on GitHub setting turned off hides the link; the version stays', () => {
    const offered = frame(true)
    const off = viewOf([local()], { cli: { path: '/x/orca', source: 'bundled', error: null, version: '1.5.1' } as never, starLink: false })
    const v = mount(off, externalOpener(offered.orca))
    assert.equal($(v.root, '[data-action="star"]'), null)
    assert.equal($(v.root, '[data-key="version"]')?.textContent, 'v1.5.1')
    dom.restore()
    dom = installFakeDom()
    const quiet = mount(viewOf([local()], { starLink: false }), externalOpener(offered.orca))
    assert.equal($(quiet.root, '[data-key="foot"]'), null, 'nothing left to show: no foot')
  })

  test('sits at the foot of the overview, not on a machine’s detail', async () => {
    const v = mount(viewOf([local(), machine()]), externalOpener(frame(true).orca))
    const nodes = v.root.childNodes as FakeElement[]
    assert.equal(nodes[nodes.length - 1]?.getAttribute('data-key'), 'foot', 'last on the overview')
    $(v.root, '[data-action="open"][data-id="env-a"]')!.click()
    await settle()
    assert.equal($(v.root, '[data-action="star"]'), null)
  })
})

