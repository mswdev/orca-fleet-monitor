// Reading a machine over SSH (src/ssh.ts): what is run and sent, how a connection is kept, checked
// and ended, and the whole way from "Connect" to a machine's readings through the real wiring
// (src/monitor.ts). `ssh` is a stand-in everywhere; the program that is sent is run for real, by
// another Node, once. Every address and name here is invented.
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { toFleet } from '../panel/fleet-binding.mjs'
import { decodeBeacon, encodeBeacon } from '../src/beacon.ts'
import { COUNT_LIMITS, isSshAddress } from '../src/bounds.ts'
import type { Spawner } from '../src/cli.ts'
import type { FleetSnapshot, LocalSample, ProcessList, SshProblem } from '../src/model.ts'
import { startFleetMonitor, type FleetMonitor } from '../src/monitor.ts'
import { encodeProcessLine } from '../src/process-line.ts'
import { readSettings } from '../src/settings.ts'
import { knownHostsFile, mismatch, MEMORY_TOLERANCE, NO_NODE, remoteProgram, RETRY_MAX_MS, RETRY_MIN_MS, SILENCE_MS, sshArguments, SshLinks, sshProblem, type SshTarget } from '../src/ssh.ts'
import { beaconLogs, diagnosticsFor, envelope, errorResult, FakeCli, FakeTime, flush, isLogs, localSample, macMemory, okResult } from './helpers.ts'

const GIB = 2 ** 30
const ADDRESS = 'build@far.example'

class FakeSsh extends EventEmitter {
  pid = 4242
  exitCode: number | null = null
  signalCode: string | null = null
  sent = ''
  killed = false
  stdin = Object.assign(new EventEmitter(), { end: (text: string) => void (this.sent += text) })
  stdout = Object.assign(new EventEmitter(), { setEncoding: () => this.stdout })
  stderr = Object.assign(new EventEmitter(), { setEncoding: () => this.stderr })
  args: readonly string[]

  constructor(args: readonly string[]) {
    super()
    this.args = args
  }

  say(text: string): void {
    this.stdout.emit('data', text)
  }

  /** The file it was given to write a new key to. */
  get keyFile(): string {
    return this.args.map((arg) => /^UserKnownHostsFile="(.+)"$/.exec(arg)?.[1]).find(Boolean) ?? ''
  }

  /** A machine names its key, and `ssh` takes and writes it. */
  offer(named: string, line = ''): void {
    if (line && this.keyFile) writeFileSync(this.keyFile, `${line}\n`)
    this.stderr.emit('data', named)
  }

  exit(code: number | null, errors = ''): void {
    if (errors) this.stderr.emit('data', errors)
    this.exitCode = code
    this.emit('close', code)
  }
}

/** Every `ssh` that was started, and what `SshLinks` and the monitor need to start one. */
function fakeSpawn() {
  const started: FakeSsh[] = []
  const options: unknown[] = []
  const spawner = ((file: string, args: readonly string[], spawnOptions: unknown) => {
    const child = new FakeSsh(args)
    started.push(child)
    options.push({ file, ...(spawnOptions as object) })
    return child
  }) as unknown as Spawner
  const kill = (child: unknown): void => void ((child as FakeSsh).killed = true)
  return { started, options, spawn: spawner, kill, open: () => started.filter((c) => !c.killed && c.exitCode === null), last: () => started.at(-1)! }
}

/** What the machine that `diagnosticsFor` describes writes: 8 cores and 32 GB, on Linux. */
function farLine(t: number, over: { seq?: number; run?: string; cores?: number; total?: number; platform?: string; cpu?: number; macMemory?: LocalSample['macMemory'] } = {}): string {
  const cores = over.cores ?? 8
  const sample = localSample({
    t,
    platform: over.platform ?? 'linux',
    cores,
    cpu: { total: over.cpu ?? 61, perCore: Array.from({ length: cores }, () => over.cpu ?? 61) },
    memory: { total: over.total ?? 32 * GIB, free: 8 * GIB },
    macMemory: over.macMemory
  })
  return `${encodeBeacon(sample, { run: over.run ?? 'far1', seq: over.seq ?? 1, intervalMs: 5_000, processes: true, version: '9.9.9' })!}\n`
}

describe('the address', () => {
  test('a host, an alias, a user, a port and IPv6 are passed on; an option or a second argument never is', () => {
    for (const good of ['far', 'far.example', 'build@far.example', 'ssh://build@far.example:2222', '2001:db8::7', 'build@2001:db8::7', 'ssh://build@[2001:db8::7]:22', 'fe80::1%en0', 'räksmörgås']) {
      assert.equal(isSshAddress(good), true, good)
    }
    for (const bad of ['', ' ', '-oProxyCommand=id', '-', 'far example', ' far', 'far ', 'far\tid', 'far\nid', 'far\u0000', 'far\u007f', 'far\u009b', 'far\u202e', 'far\u2028', 'DOMAIN\\sam@far', ...[...'\'"`\\$;&|<>(){}*?!'].flatMap((c) => [`far${c}`, `${c}far`, `sam${c}@far`]), 'x'.repeat(256), null, undefined, 7, ['far']]) {
      assert.equal(isSshAddress(bad), false, JSON.stringify(bad))
    }
  })

  test('kept as one JSON setting; anything in it that is not an address for a machine is left out', () => {
    const read = (value: unknown) => readSettings({ sshMachines: value as JsonValue }).sshMachines
    assert.deepEqual(read(JSON.stringify({ 'env-a': ADDRESS, 'env-b': '-oProxyCommand=id', 'env-c': 7, '--x': 'far' })), { 'env-a': ADDRESS })
    for (const nothing of [undefined, '', '{', '[]', '"far"', 'null', '7', 7, { 'env-a': ADDRESS }]) assert.deepEqual(read(nothing), {}, JSON.stringify(nothing))
  })
})

describe('what is run', () => {
  test('the exact arguments: no prompt, no unknown key, nothing forwarded, a connection of its own', () => {
    const args = sshArguments(ADDRESS, false)
    assert.deepEqual(args.slice(0, -1), [
      '-T',
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=10',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ClearAllForwardings=yes',
      '-o', 'ForwardAgent=no',
      '-o', 'ForwardX11=no',
      '-o', 'Tunnel=no',
      '-o', 'RemoteCommand=none',
      '-o', 'PermitLocalCommand=no',
      '-o', 'ControlPath=none',
      '-o', 'Compression=yes',
      '-o', 'LogLevel=DEBUG1',
      '-o', 'StrictHostKeyChecking=yes',
      '--',
      ADDRESS
    ])
    assert.deepEqual(
      sshArguments(ADDRESS, false, 'C:\\Users\\Sam Doe\\known_hosts'),
      args.flatMap((arg) => (arg === 'StrictHostKeyChecking=yes' ? ['StrictHostKeyChecking=accept-new', '-o', 'UserKnownHostsFile="C:/Users/Sam Doe/known_hosts"'] : [arg])),
      'a new key goes to a file of its own, whose path ssh reads whole'
    )
  })

  test('a Node is taken only if it can take the types out, which one can be built without', () => {
    const check = / -e "([^"]*)" module /.exec(sshArguments(ADDRESS, false).at(-1)!)![1]!
    assert.equal(/['"\\!]/.test(check), false)
    const without = "const m = require('node:module'); m.stripTypeScriptTypes = () => { throw new Error('ERR_NO_TYPESCRIPT') }; "
    const status = (before: string) => spawnSync(process.execPath, ['-e', before + check, 'module'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' }).status
    assert.deepEqual([status(''), status(without)], [0, 1])
  })

  test('the launcher reads the same in every login shell', () => {
    const launcher = sshArguments(ADDRESS, false).at(-1)!
    const inside = /^sh -c '([^']*)'$/.exec(launcher)?.[1]
    assert.ok(inside, 'one quoted argument for sh')
    assert.equal(/[\\!\n]/.test(inside), false, 'nothing fish, tcsh or an interactive bash would change')
    assert.ok(inside.includes('/.orca-remote/runtimes/node-*/bin/node') && inside.endsWith(`exit ${NO_NODE}`))
  })

  test('Windows: an encoded command short enough for cmd, with the same check in it', () => {
    const launcher = sshArguments(ADDRESS, true).at(-1)!
    const encoded = /^powershell -NoProfile -NonInteractive -InputFormat None -EncodedCommand ([\w+/=]+)$/.exec(launcher)?.[1]
    assert.ok(encoded)
    assert.ok(launcher.length < 8_000, `${launcher.length} characters; cmd takes 8,191`)
    const script = Buffer.from(encoded, 'base64').toString('utf16le')
    assert.ok(script.includes('registerHooks') && script.includes('.orca-remote') && script.endsWith(`exit ${NO_NODE}`))
  })
})

describe('the program that is sent', () => {
  const files = (program: string): string[] => Object.keys(JSON.parse(/^const files = (.*)$/m.exec(program)![1]!) as object)

  test('only the readers: no view, no locale, no poller, nothing that reads its own files', () => {
    const program = remoteProgram('9.9.9')
    const packed = files(program)
    assert.ok(packed.includes('src/remote-program.ts') && packed.includes('src/linux-system.ts') && packed.includes('src/win-host.ts'))
    assert.deepEqual(packed.filter((f) => !f.startsWith('src/')), ['panel/disks.mjs'], 'of the panel, only the disk rules')
    for (const f of ['src/worker.ts', 'src/monitor.ts', 'src/poller.ts', 'src/ssh.ts', 'src/model.ts', 'src/star.ts']) assert.equal(packed.includes(f), false, f)
    assert.equal(program.includes('import.meta'), false, 'a file that looks for others beside it finds none there')
    assert.ok(program.length < 450_000, `${program.length} characters`)
  })

  test('follows every way a file can name another, and never a type', () => {
    const sources: Record<string, string> = {
      'src/remote-program.ts': "import { a,\n  b } from './one.ts'\nimport type { T } from './types.ts'\nimport '../panel/effect.mjs'\nimport fs from 'node:fs'\nexport { a }\nimport type { U } from './types.ts'\n",
      'src/one.ts': "import * as two from './two.ts'\nexport { c } from './three.ts'\nexport * from './four.ts'\nexport type { T } from './types.ts'\n",
      'panel/effect.mjs': "import one, { x } from './five.mjs'\n",
      ...Object.fromEntries(['src/two.ts', 'src/three.ts', 'src/four.ts', 'panel/five.mjs'].map((f) => [f, "import './one.ts'\n".replace('./one.ts', f.startsWith('src') ? './one.ts' : './effect.mjs')]))
    }
    assert.deepEqual(files(remoteProgram(null, (file) => sources[file] ?? assert.fail(file))).sort(), Object.keys(sources).sort())
  })

  test('runs in another Node, from a folder that has nothing to do with it, and ends with its reader', async () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_V8_COVERAGE: '' }
    const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-'], { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'] })
    let errors = ''
    child.stderr.setEncoding('utf8').on('data', (text: string) => (errors += text))
    const ended = once(child, 'close')
    const giveUp = setTimeout(() => child.kill('SIGKILL'), 30_000)
    try {
      child.stdin.end(remoteProgram('9.9.9'))
      const lines = createInterface(child.stdout)
      const line = await Promise.race([once(lines, 'line').then(([first]) => String(first)), ended.then(() => null)])
      const beacon = decodeBeacon(line ?? '')
      assert.ok(beacon, `no beacon: ${errors.slice(0, 2_000)}`)
      assert.deepEqual([beacon.platform, beacon.cores, beacon.memTotal], [process.platform, os.cpus().length, os.totalmem()])
      child.stdout.destroy()
      const [code] = (await ended) as [number | null]
      assert.equal(code, 0, 'it ends by itself on its next line')
    } finally {
      clearTimeout(giveUp)
      child.kill('SIGKILL')
    }
  })
})

describe('is it the machine Orca means?', () => {
  const host = { totalMemory: 32 * GIB, cores: 8 }
  const there = { platform: 'linux', cores: 8, memTotal: 32 * GIB }

  test('cores and platform must be equal, and memory within the tolerance', () => {
    assert.equal(mismatch(there, host, null), null)
    assert.equal(mismatch(there, host, 'linux'), null)
    assert.equal(mismatch({ ...there, memTotal: host.totalMemory * (1 + MEMORY_TOLERANCE * 0.9) }, host, null), null)
    assert.deepEqual(mismatch({ ...there, memTotal: 64 * GIB }, host, null), { kind: 'mismatch', figure: 'memory', there: 64 * GIB, orca: 32 * GIB })
    assert.deepEqual(mismatch({ ...there, memTotal: host.totalMemory * (1 - MEMORY_TOLERANCE * 1.1) }, host, null)?.kind, 'mismatch')
    assert.deepEqual(mismatch({ ...there, cores: 7 }, host, null), { kind: 'mismatch', figure: 'cores', there: 7, orca: 8 })
    assert.deepEqual(mismatch(there, host, 'darwin'), { kind: 'mismatch', figure: 'platform', there: 'linux', orca: 'darwin' })
  })

  test('one core is also how Orca’s answer reads with no count in it, so it is not compared', () => {
    assert.equal(mismatch(there, { ...host, cores: 1 }, null), null)
  })
})

/** Two real keys, made for this: as `ssh` names them, and as it writes them. */
const KEY = 'ssh-ed25519 SHA256:rZNP2XixHbV+oTo4wcZjmPX9ZhMkgXekuw9zycJJlkU'
const KEY_LINE = 'far.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFZKnlKuZi4b5OOFsNJ8D1x/AWedsEeQE0KOxhIGJ0ak'
const OTHER_KEY = 'ssh-ed25519 SHA256:XEb6ggOl7P8OENqpzkkq6bBEByuHXQ8q01ZIOm4a8gc'
const OTHER_LINE = 'far.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDfUdQMZxawHWeimxDqj1SAuH22h2YQsDlmIMB9ZU6OT'
const OFFERED = `debug1: Server host key: ${KEY}\r\n`
const OFFERED_OTHER = `debug1: Server host key: ${OTHER_KEY}\r\n`
const UNKNOWN_KEY = 'No ED25519 host key is known for [127.0.0.1]:22931 and you have requested strict checking.\r\nHost key verification failed.\r\n'
const CHANGED_KEY =
  '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\r\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\nOffending ED25519 key in /home/sam/.ssh/known_hosts:1\r\nHost key for [127.0.0.1]:22931 has changed and you have requested strict checking.\r\nHost key verification failed.\r\n'

test('what went wrong, from what ssh really says', () => {
  const cases: [number | null, string, SshProblem][] = [
    [NO_NODE, '', { kind: 'no-node' }],
    [255, UNKNOWN_KEY, { kind: 'host-key', key: KEY }],
    [255, CHANGED_KEY, { kind: 'key-changed' }],
    // A jump host on the way that is not known: the key is not the one to trust.
    [255, 'Host key verification failed.\r\nkex_exchange_identification: Connection closed by remote host\r\nConnection closed by UNKNOWN port 65535\r\n', { kind: 'host-key', key: '' }],
    [255, 'debug1: Exit status 255\r\ncommand-line line 0: unsupported option "accept-new".\r\n', { kind: 'other', detail: 'command-line line 0: unsupported option "accept-new".' }],
    // What ssh says of itself, and a machine's greeting, are not what went wrong.
    [1, 'Welcome\r\nAuthenticated to far.example ([192.0.2.7]:22) using "publickey".\r\ndebug1: Exit status 1\r\nTransferred: sent 1, received 1 bytes, in 0.0 seconds\r\n', { kind: 'other', detail: '' }],
    [255, 'build@far.example: Permission denied (publickey,password).\r\n', { kind: 'sign-in' }],
    [255, 'Received disconnect from 192.0.2.7 port 22:2: Too many authentication failures\r\nDisconnected from 192.0.2.7 port 22\r\n', { kind: 'sign-in' }],
    [255, 'ssh: connect to host far.example port 22: Connection refused\r\n', { kind: 'unreachable', detail: 'ssh: connect to host far.example port 22: Connection refused' }],
    [255, 'ssh: Could not resolve hostname far.example: nodename nor servname provided, or not known\r\n', { kind: 'unreachable', detail: 'ssh: Could not resolve hostname far.example: nodename nor servname provided, or not known' }],
    [255, 'Connection timed out during banner exchange\r\nConnection to 192.0.2.7 port 22 timed out\r\n', { kind: 'unreachable', detail: 'Connection to 192.0.2.7 port 22 timed out' }],
    [127, 'motd\nsh: \u001b[31mnot found\u001b[0m\u0007\n', { kind: 'other', detail: 'sh: [31mnot found[0m' }],
    [1, '', { kind: 'other', detail: '' }]
  ]
  for (const [code, errors, expected] of cases) {
    const got = sshProblem(code, errors, KEY)
    if (expected.kind === 'other' && expected.detail) assert.equal(/[\u0000-\u001f]/.test((got as { detail: string }).detail), false, 'no control character is shown')
    else assert.deepEqual(got, expected)
    assert.equal(got.kind, expected.kind)
  }
  assert.ok((sshProblem(1, 'x'.repeat(9_000), '') as { detail: string }).detail.length <= 201, 'and clipped')
})

describe('a connection', () => {
  function links() {
    const time = new FakeTime()
    const ssh = fakeSpawn()
    const handed: string[][] = []
    const changes: string[] = []
    const all = new SshLinks({
      now: time.now,
      program: () => 'the program',
      platform: 'linux',
      spawn: ssh.spawn,
      kill: ssh.kill,
      onLines: (_id, lines) => void handed.push(lines.map((l) => (l as { line: string }).line)),
      onChange: (id) => void changes.push(id)
    })
    const wanted = new Map<string, SshTarget>([['env-a', { address: ADDRESS, windows: false }]])
    /** Seconds pass, each with the poller's call. */
    const run = (ms: number): void => {
      for (let at = 0; at < ms; at += 1_000) {
        time.advance(1_000)
        all.keep(wanted)
      }
    }
    /** "Connect", or with a key "Trust and connect". */
    const press = (trust?: string): void => {
      all.retry('env-a', trust)
      all.keep(wanted)
    }
    all.keep(wanted)
    return { time, ssh, handed, changes, all, wanted, run, press }
  }

  test('started without a shell, given the program on stdin, and only once', () => {
    const t = links()
    t.run(3_000)
    assert.equal(t.ssh.started.length, 1)
    assert.deepEqual(t.ssh.options[0], { file: 'ssh', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false, detached: true })
    assert.deepEqual(t.ssh.last().args, sshArguments(ADDRESS, false))
    assert.equal(t.ssh.last().sent, 'the program')
    assert.deepEqual(t.all.view('env-a'), { state: 'connecting' })
    assert.deepEqual(t.all.view('env-b'), { state: 'off' })
  })

  test('nothing is handed on before the machine is checked; then everything it had said', () => {
    const t = links()
    const first = farLine(t.time.now())
    t.ssh.last().say(`Welcome to far\n${first.slice(0, 40)}`)
    t.ssh.last().say(`${first.slice(40)}FLEETPS1 {}\nFLEETPS1 {}`)
    assert.equal(t.all.unchecked('env-a')?.cores, 8)
    assert.deepEqual([t.handed.length, t.all.view('env-a').state], [0, 'connecting'])
    assert.deepEqual(t.changes, ['env-a'], 'and the poller was told a beacon waits')
    t.all.settle('env-a', null)
    assert.deepEqual(t.handed, [[first.trim(), 'FLEETPS1 {}']], 'not what the login printed')
    assert.deepEqual(t.all.view('env-a'), { state: 'connected' })
    const second = farLine(t.time.now(), { seq: 2 })
    t.ssh.last().say(`\n${second}`)
    assert.deepEqual(t.handed[1], ['FLEETPS1 {}', second.trim()], 'a process line goes with the next beacon')
  })

  test('what it sends is bounded, whatever it sends', () => {
    const t = links()
    const child = t.ssh.last()
    for (let i = 0; i < 50; i += 1) child.say('x'.repeat(64 * 1024))
    child.say(`\n${farLine(t.time.now())}`)
    for (let i = 0; i < 3 * COUNT_LIMITS.logLines; i += 1) child.say(`FLEETPS1 ${i}\n`)
    t.all.settle('env-a', null)
    assert.equal(t.handed[0]!.length, COUNT_LIMITS.logLines)
    assert.equal(t.handed[0]!.at(-1), `FLEETPS1 ${3 * COUNT_LIMITS.logLines - 1}`, 'the newest are kept')
  })

  test('tried again after 5 s, then twice as long each time up to 5 minutes, and from 5 s after it worked', () => {
    const t = links()
    const waits: number[] = []
    for (let i = 0; i < 9; i += 1) {
      const from = t.time.now()
      t.ssh.last().exit(255, 'ssh: connect to host far.example port 22: Connection refused\n')
      const before = t.ssh.started.length
      while (t.ssh.started.length === before) t.run(1_000)
      waits.push(t.time.now() - from)
      assert.equal(t.all.view('env-a').state, 'failed', 'what went wrong stays in view while it is tried')
    }
    assert.deepEqual(waits, [5, 10, 20, 40, 80, 160, 300, 300, 300].map((s) => s * 1_000))
    t.ssh.last().say(farLine(t.time.now()))
    t.all.settle('env-a', null)
    t.ssh.last().exit(255)
    assert.deepEqual(t.all.view('env-a'), { state: 'failed', problem: { kind: 'dropped' } })
    t.run(RETRY_MIN_MS)
    assert.equal(t.ssh.open().length, 1)
  })

  test('what a person has to put right is not hammered: a refused sign-in waits 5 minutes', () => {
    const t = links()
    t.ssh.last().exit(255, 'build@far.example: Permission denied (publickey).\n')
    t.run(RETRY_MAX_MS - 1_000)
    assert.equal(t.ssh.started.length, 1)
    t.run(1_000)
    assert.equal(t.ssh.started.length, 2)
    t.ssh.last().exit(NO_NODE)
    t.all.retry('env-a')
    t.run(1_000)
    assert.equal(t.ssh.started.length, 3, '"Connect" does not wait')
  })

  const refused = (errors: string) => `debug1: ${'x'.repeat(6_000)}\r\n${OFFERED}debug1: ${'y'.repeat(3_000)}\r\n${errors}`
  const checking = (child: FakeSsh) => child.args.find((arg) => arg.startsWith('StrictHostKeyChecking='))

  test('a new key: shown, and taken only by the one connection a person says so for', () => {
    const t = links()
    t.ssh.last().exit(255, refused(UNKNOWN_KEY))
    assert.deepEqual(t.all.view('env-a'), { state: 'failed', problem: { kind: 'host-key', key: KEY } })
    t.press()
    t.ssh.last().exit(255, refused(UNKNOWN_KEY))
    t.press('ssh-ed25519 SHA256:another')
    assert.equal(checking(t.ssh.last()), 'StrictHostKeyChecking=yes', 'only the key that was shown')
    t.ssh.last().exit(255, refused(UNKNOWN_KEY))

    const before = t.ssh.started.length
    t.press(KEY)
    t.press(KEY)
    assert.equal(t.ssh.started.length, before + 1, 'pressed twice, connected once')
    assert.equal(checking(t.ssh.last()), 'StrictHostKeyChecking=accept-new')
    const trusted = t.ssh.last()
    trusted.offer(OFFERED, KEY_LINE)
    trusted.say(farLine(t.time.now()))
    t.all.settle('env-a', null)
    assert.equal(t.all.view('env-a').state, 'connected')
    trusted.exit(255)
    t.run(RETRY_MIN_MS)
    assert.equal(checking(t.ssh.last()), 'StrictHostKeyChecking=yes', 'and never again')
  })

  /** "Trust and connect" pressed for KEY; `file` is the person's own known_hosts, in a home whose
   *  path holds a space, and `asked` answers `ssh -G` with it, if it was run. */
  function trusted(key = KEY) {
    const t = links()
    const home = mkdtempSync(path.join(os.tmpdir(), 'fleet monitor test '))
    const file = path.join(home, '.ssh', 'known_hosts')
    t.ssh.last().exit(255, refused(UNKNOWN_KEY).replace(KEY, key))
    t.press(key)
    const child = t.ssh.last()
    const asked = (): readonly string[] | null => {
      const last = t.ssh.last()
      if (last === child) return null
      last.say(`user build\nuserknownhostsfile ${file} ${file}2\nport 22\n`)
      last.exit(0)
      return last.args
    }
    const done = (): void => {
      assert.equal(existsSync(path.dirname(child.keyFile)), false, 'the file made for it is gone')
      rmSync(home, { recursive: true })
    }
    return { ...t, child, file, asked, done }
  }

  test('the key a person said to trust is kept where their own ssh looks, whether or not it lets them in', () => {
    for (const before of [null, '', 'old.example ssh-ed25519 AAAA\n', 'old.example ssh-ed25519 AAAA']) {
      const t = trusted()
      if (before !== null) {
        mkdirSync(path.dirname(t.file))
        writeFileSync(t.file, before)
      }
      // A second key, as `UpdateHostKeys` would add one, was not shown to anyone.
      t.child.offer(OFFERED, `${KEY_LINE}\n${OTHER_LINE}`)
      if (before === null) t.child.exit(255, 'build@far.example: Permission denied (publickey).\n')
      else {
        t.child.say(farLine(t.time.now()))
        t.all.settle('env-a', null)
      }
      assert.equal(t.all.view('env-a').state, before === null ? 'failed' : 'connected')
      assert.deepEqual(t.asked(), ['-G', '--', ADDRESS])
      assert.equal(readFileSync(t.file, 'utf8'), `${before ? `${before.trim()}\n` : ''}${KEY_LINE}\n`)
      if (before === null && process.platform !== 'win32') assert.deepEqual([t.file, path.dirname(t.file)].map((made) => statSync(made).mode & 0o777), [0o600, 0o700])
      t.done()
    }
  })

  test('another key answers after trust: ended as soon as ssh names it, known_hosts untouched, until a person asks', () => {
    const t = trusted()
    t.child.offer(OFFERED_OTHER, OTHER_LINE)
    assert.equal(t.child.killed, true, 'before it has said anything')
    assert.deepEqual(t.all.view('env-a'), { state: 'failed', problem: { kind: 'key-changed' } })
    t.child.say(farLine(t.time.now()))
    t.child.exit(255, `${OFFERED}build@far.example: Permission denied (publickey).\n`)
    t.all.settle('env-a', null)
    const { length } = t.ssh.started
    t.run(RETRY_MAX_MS * 2)
    assert.deepEqual([t.handed, t.ssh.started.length, t.asked(), existsSync(t.file)], [[], length, null, false])
    assert.deepEqual(t.all.view('env-a').problem, { kind: 'key-changed' })
    t.press()
    assert.equal(checking(t.ssh.last()), 'StrictHostKeyChecking=yes')
    t.done()
  })

  test('the key is checked in what ssh wrote, not only in what it seemed to say', () => {
    // The last is the fingerprint of nothing at all, which is what an empty line holds.
    for (const [key, line] of [[KEY, ''], [KEY, OTHER_LINE], ['ssh-ed25519 SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU', OTHER_LINE]] as const) {
      const t = trusted(key)
      t.child.offer(OFFERED.replace(KEY, key), line)
      t.child.say(farLine(t.time.now()))
      t.all.settle('env-a', null)
      assert.deepEqual([t.all.view('env-a').problem, t.child.killed, t.handed, t.asked()], [{ kind: 'key-changed' }, true, [], null])
      t.done()
    }
  })

  test('trusted, and it ended before there was a key: tried again, without taking one', () => {
    const t = trusted()
    t.child.exit(255, 'ssh: connect to host far.example port 22: Connection refused\r\n')
    assert.equal(t.all.view('env-a').problem?.kind, 'unreachable')
    assert.equal(t.asked(), null)
    t.run(RETRY_MAX_MS)
    assert.equal(checking(t.ssh.last()), 'StrictHostKeyChecking=yes')
    t.done()
  })

  test('where ssh keeps the keys it learns, from what it says of its settings', () => {
    const cases: [string, string | null][] = [
      ['/home/sam/.ssh/known_hosts /home/sam/.ssh/known_hosts2', '/home/sam/.ssh/known_hosts'],
      ['/Users/Sam Doe/my keys/known_hosts /Users/Sam Doe/my keys/known_hosts2', '/Users/Sam Doe/my keys/known_hosts'],
      ['C:\\Users\\Sam Doe/.ssh/known_hosts C:\\Users\\Sam Doe/.ssh/known_hosts2', 'C:\\Users\\Sam Doe/.ssh/known_hosts'],
      ['~/.ssh/known_hosts ~/.ssh/known_hosts2', `${os.userInfo().homedir}/.ssh/known_hosts`],
      ['/home/sam/one', '/home/sam/one'],
      ['none', null],
      ['/dev/null', null]
    ]
    for (const [files, expected] of cases) for (const end of ['\n', '\r\n']) assert.equal(knownHostsFile(`port 22${end}globalknownhostsfile /etc/ssh/ssh_known_hosts${end}userknownhostsfile ${files}${end}tunnel false${end}`), expected, files)
    assert.equal(knownHostsFile(''), null)
  })

  test('a changed key is never taken', () => {
    const t = links()
    t.ssh.last().exit(255, refused(CHANGED_KEY))
    assert.deepEqual(t.all.view('env-a'), { state: 'failed', problem: { kind: 'key-changed' } })
    t.press(KEY)
    assert.equal(checking(t.ssh.last()), 'StrictHostKeyChecking=yes')
  })

  test('no ssh on this computer', () => {
    const t = links()
    t.ssh.last().emit('error', Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' }))
    assert.deepEqual(t.all.view('env-a'), { state: 'failed', problem: { kind: 'no-ssh' } })
  })

  test('another machine: ended, nothing handed on, and not tried again until a person asks', () => {
    const t = links()
    t.ssh.last().say(farLine(t.time.now(), { cores: 4 }))
    const problem = { kind: 'mismatch', figure: 'cores', there: 4, orca: 8 } as const
    t.all.settle('env-a', problem)
    assert.equal(t.ssh.last().killed, true)
    t.ssh.last().say(farLine(t.time.now(), { seq: 2 }))
    t.ssh.last().exit(null)
    t.run(3 * RETRY_MAX_MS)
    assert.deepEqual([t.ssh.started.length, t.handed.length, t.all.view('env-a')], [1, 0, { state: 'failed', problem }])
    t.all.retry('env-a')
    t.run(1_000)
    assert.equal(t.ssh.started.length, 2)
  })

  test('every new connection is checked again: an address can lead elsewhere by then', () => {
    const t = links()
    t.ssh.last().say(farLine(t.time.now()))
    t.all.settle('env-a', null)
    t.ssh.last().exit(255)
    t.run(RETRY_MIN_MS)
    t.ssh.last().say(farLine(t.time.now(), { cores: 4, run: 'other' }))
    assert.equal(t.handed.length, 1)
    assert.equal(t.all.unchecked('env-a')?.cores, 4)
  })

  test('one that goes silent is given up on, and what a dead one still sends is not heard', () => {
    const t = links()
    const first = t.ssh.last()
    first.say(farLine(t.time.now()))
    t.all.settle('env-a', null)
    t.run(SILENCE_MS)
    assert.equal(first.killed, false)
    t.run(1_000)
    assert.equal(first.killed, true)
    assert.deepEqual(t.all.view('env-a'), { state: 'failed', problem: { kind: 'dropped' } })
    first.say(farLine(t.time.now(), { seq: 2 }))
    assert.equal(t.handed.length, 1)
  })

  test('ended when it is no longer wanted, when its address changes, and on stop', () => {
    const t = links()
    t.wanted.set('env-a', { address: 'elsewhere.example', windows: true })
    t.run(1_000)
    assert.deepEqual([t.ssh.started[0]!.killed, t.ssh.started[1]!.args], [true, sshArguments('elsewhere.example', true)])
    t.wanted.clear()
    t.run(1_000)
    assert.deepEqual([t.ssh.open().length, t.all.view('env-a').state], [0, 'off'])
    t.wanted.set('env-a', { address: ADDRESS, windows: false })
    t.wanted.set('env-b', { address: 'b.example', windows: false })
    t.run(1_000)
    assert.equal(t.ssh.open().length, 2)
    t.all.stop()
    assert.equal(t.ssh.open().length, 0)
  })
})

describe('from "Connect" to the readings', () => {
  async function fleet(options: { settings?: Record<string, JsonValue>; offered?: boolean; mayKeep?: boolean } = {}) {
    const time = new FakeTime()
    const ssh = fakeSpawn()
    const far = { paired: true, diag: true, plugin: false, cores: 8, platform: undefined as string | undefined, second: false, memoryPercent: 40 }
    const cli = new FakeCli(time, (args) => {
      if (args[0] === 'environment') {
        const env = { id: 'env-a', name: 'Render Farm', runtimeId: 'rt-a', hostPlatform: far.platform, endpoints: [{ id: 'e', endpoint: 'ws://192.0.2.7:6768' }], preferredEndpointId: 'e' }
        return okResult(envelope({ environments: far.paired ? [env, ...(far.second ? [{ ...env, id: 'env-b', name: 'Render Farm 2', runtimeId: 'rt-b' }] : [])] : [] }, { runtimeId: 'local' }))
      }
      if (args[0] === 'diagnostics') return far.diag || !args.includes('--environment') ? okResult(diagnosticsFor({ collectedAt: time.now(), load1: 4, cores: far.cores, memoryPercent: far.memoryPercent })) : errorResult('unavailable', 'no answer')
      if (args[0] === 'plugin' && args[1] === 'list') return okResult(envelope({ plugins: far.plugin && args.includes('--environment') ? [{ pluginKey: 'local.fleet-monitor', status: 'running' }] : [] }))
      if (isLogs('env-a')(args)) return okResult(beaconLogs({ key: 'local.fleet-monitor', lastT: time.now() - 1_000, count: 4, run: 'plugin', cpu: 12 }))
      return okResult(envelope(null))
    })
    let monitor: FleetMonitor | null = null
    let worker: OrcaWorkerApi | null = null
    const host = mockHost({ settings: options.settings ?? {} })
    const mounted = await mountWorker(
      {
        default: async (orca) => {
          worker = orca
          const mine = options.mayKeep === false ? { ...orca, settings: { ...orca.settings, set: undefined } } : orca
          monitor = await startFleetMonitor(mine as typeof orca, {
            now: time.now,
            wall: time.now,
            setInterval: time.setInterval,
            clearInterval: time.clearInterval,
            setTimeout: time.setTimeout,
            clearTimeout: time.clearTimeout,
            sampler: { sample: () => localSample({ t: time.now() }), latest: () => null },
            resolveCli: () => ({ path: '/fake/orca', source: 'bundled', tried: [], error: null }),
            createRunner: () => ({ run: cli.run, stop: () => {} }),
            localName: () => 'this-desktop',
            runId: () => 'cafe03',
            declaredCommands: [],
            platform: 'linux',
            ssh: options.offered === false ? null : { program: () => 'the program', spawn: ssh.spawn, kill: ssh.kill, platform: 'linux' }
          })
        },
        deactivate: async () => monitor?.stop()
      },
      { host }
    )
    /** Seconds pass; with `watch`, the panel's heartbeat comes every ten. */
    const run = async (ms: number, watch = true): Promise<void> => {
      for (let at = 0; at < ms; at += 1_000) {
        if (watch && at % 10_000 === 0) await mounted.request('fleet.heartbeat')
        time.advance(1_000)
        await flush(3)
      }
    }
    /** The same, with the far machine writing its line every 5 s. */
    let seq = 0
    const runWith = async (ms: number, line: Parameters<typeof farLine>[1] = {}): Promise<void> => {
      for (let at = 0; at < ms; at += 5_000) {
        ssh.open().at(-1)?.say(farLine(time.now(), { seq: (seq += 1), ...line }))
        await run(5_000)
      }
    }
    const connect = (address: string, id = 'env-a') => mounted.request('fleet.ssh', { id, address }) as Promise<{ ok: boolean }>
    const machine = async () => ((await mounted.request('fleet.snapshot')) as FleetSnapshot).machines.find((m) => m.id === 'env-a')!
    const page = async () => toFleet({ ...((await mounted.request('fleet.snapshot')) as FleetSnapshot), ready: true, error: null }, time.now()).machines.find((m) => m.id === 'env-a')!
    await run(5_000)
    return { time, ssh, cli, far, mounted, host, run, runWith, connect, machine, page, monitor: () => monitor!, orca: () => worker! }
  }

  const kept = async (t: Awaited<ReturnType<typeof fleet>>): Promise<unknown> => t.monitor().settings().sshMachines

  test('nothing connects until it is asked for; the address it was paired at is offered', async () => {
    const t = await fleet()
    await t.run(60_000)
    assert.equal(t.ssh.started.length, 0)
    assert.deepEqual((await t.machine()).ssh, { address: null, suggested: '192.0.2.7', state: 'off' })
    assert.equal((await t.page()).tier, 'basic')
    await t.mounted.deactivate()
  })

  test('connected: the machine reads as it would with the plugin, and is not asked to install it', async () => {
    const t = await fleet()
    assert.deepEqual(await t.connect(`  ${ADDRESS} `), { ok: true })
    assert.deepEqual(await kept(t), { 'env-a': ADDRESS })
    assert.equal((await t.machine()).ssh?.state, 'connecting')
    await t.runWith(20_000)
    const table = { takenAt: t.time.now(), rows: [{ pid: 70, ppid: 1, name: 'Far Big', user: 'example', cpu: 9, mem: GIB, energy: null, start: 1_800_000_000 }], cpuWindowMs: 3_000, memAgeMs: 1_000, energyWindowMs: null, total: 12 }
    t.ssh.last().say(`${encodeProcessLine(table, { run: 'far1', seq: 1, intervalMs: 30_000 })!}\n`)
    await t.runWith(10_000)
    const m = await t.machine()
    assert.deepEqual([m.tier, m.cpu.percent, m.cpu.source, m.host.cores, m.beacon.state, m.beacon.overSsh], ['full', 61, 'beacon', 8, 'fresh', true])
    assert.deepEqual(m.ssh, { address: ADDRESS, suggested: '192.0.2.7', state: 'connected' })
    const list = (await t.mounted.request('fleet.processes', { id: 'env-a' })) as ProcessList
    assert.deepEqual([list.state, list.columns.name], ['ok', ['Far Big']])
    const page = await t.page()
    assert.deepEqual([page.tier, page.install, page.fleetMonitor, page.ssh?.state], ['full', null, null, 'connected'])
    assert.equal(t.cli.count(isLogs('env-a')), 0, 'there is no log to read')
    await t.mounted.deactivate()
  })

  test('the wrong machine is refused, with what differs, and none of it is ever shown', async () => {
    const wrong: [Parameters<typeof farLine>[1], string | undefined, SshProblem][] = [
      [{ cores: 4 }, undefined, { kind: 'mismatch', figure: 'cores', there: 4, orca: 8 }],
      [{ total: 16 * GIB }, undefined, { kind: 'mismatch', figure: 'memory', there: 16 * GIB, orca: 32 * GIB }],
      [{}, 'darwin', { kind: 'mismatch', figure: 'platform', there: 'linux', orca: 'darwin' }]
    ]
    for (const [line, platform, problem] of wrong) {
      const t = await fleet()
      t.far.platform = platform
      await t.run(60_000)
      await t.connect(ADDRESS)
      await t.runWith(60_000, line)
      const m = await t.machine()
      assert.deepEqual([m.tier, m.ssh?.state, m.ssh?.problem, t.ssh.started.length, t.ssh.open().length], ['basic', 'failed', problem, 1, 0])
      assert.equal(m.history.cpu.includes(61), false)
      await t.mounted.deactivate()
    }
  })

  test('held for as long as Orca cannot say what the machine is', async () => {
    const t = await fleet()
    await t.connect(ADDRESS)
    t.far.diag = false
    await t.runWith(10_000)
    assert.equal((await t.machine()).tier, 'basic')
    t.far.diag = true
    await t.runWith(60_000)
    assert.equal((await t.machine()).tier, 'full')
    await t.mounted.deactivate()
  })

  test('its own plugin always comes first, and ssh is then closed', async () => {
    const t = await fleet()
    await t.connect(ADDRESS)
    await t.runWith(20_000)
    assert.equal((await t.machine()).beacon.overSsh, true)
    t.far.plugin = true
    await t.runWith(6 * 60_000)
    const m = await t.machine()
    assert.deepEqual([m.tier, m.cpu.percent, m.beacon.overSsh, m.beacon.pluginKey], ['full', 12, undefined, 'local.fleet-monitor'])
    assert.equal(t.ssh.open().length, 0)
    assert.equal((await t.page()).ssh, null, 'nothing about SSH on its page')
    await t.mounted.deactivate()
  })

  test('a connection that drops: said, tried again, and the readings go on by themselves', async () => {
    const t = await fleet()
    await t.connect(ADDRESS)
    await t.runWith(20_000)
    t.ssh.last().exit(255, 'Connection to far.example closed by remote host.\n')
    assert.deepEqual((await t.machine()).ssh?.problem, { kind: 'dropped' })
    await t.run(6_000)
    await t.runWith(20_000, { run: 'far2' })
    assert.deepEqual([(await t.machine()).tier, (await t.machine()).ssh?.state, t.ssh.started.length], ['full', 'connected', 2])
    await t.mounted.deactivate()
  })

  test('a new key: the page shows it, and “Trust and connect” reads the machine', async () => {
    const t = await fleet()
    await t.connect(ADDRESS)
    t.ssh.last().exit(255, OFFERED + UNKNOWN_KEY)
    assert.deepEqual((await t.machine()).ssh?.problem, { kind: 'host-key', key: KEY })
    for (let press = 0; press < 2; press += 1) await t.mounted.request('fleet.ssh', { id: 'env-a', address: ADDRESS, trust: KEY })
    assert.equal(t.ssh.started.length, 2)
    assert.ok(t.ssh.last().args.includes('StrictHostKeyChecking=accept-new'))
    t.ssh.last().offer(OFFERED, KEY_LINE)
    await t.runWith(10_000)
    assert.equal((await t.machine()).ssh?.state, 'connected')
  })

  test('a Windows machine that has sent nothing yet: its key is compared with a command it has', async () => {
    const t = await fleet()
    t.far.platform = 'win32'
    await t.run(60_000)
    await t.connect(ADDRESS)
    t.ssh.last().exit(255, OFFERED + UNKNOWN_KEY)
    assert.equal((await t.machine()).host.platform, null)
    assert.equal((await t.page()).ssh?.problem?.command, 'ssh-keygen -lf C:\\ProgramData\\ssh\\ssh_host_ed25519_key.pub')
    await t.mounted.deactivate()
  })

  test('two machines connected at once: both addresses are kept', async () => {
    const t = await fleet()
    t.far.second = true
    await t.run(60_000)
    await Promise.all([t.connect(ADDRESS), t.connect('b.example', 'env-b')])
    assert.deepEqual(await kept(t), { 'env-a': ADDRESS, 'env-b': 'b.example' })
    await t.mounted.deactivate()
  })

  test('readings that stopped while memory was critical are not missed any more after Disconnect', async () => {
    const t = await fleet()
    t.far.platform = 'darwin'
    await t.connect(ADDRESS)
    await t.runWith(20_000, { platform: 'darwin', macMemory: macMemory({ total: 32 * GIB, pressure: 'critical', availablePercent: 4 }) })
    t.ssh.last().exit(255)
    await t.run(60_000)
    const before = await t.machine()
    assert.deepEqual([before.lost?.how, before.health.level], ['stale', 'critical'])
    await t.connect('')
    await t.run(2_000)
    const after = await t.machine()
    assert.deepEqual([after.lost ?? null, after.health.level], [null, 'ok'])
    await t.mounted.deactivate()
  })

  test('and still are after a pause, when nothing is read for a while', async () => {
    const t = await fleet({ settings: { backgroundMonitoring: false, sshMachines: JSON.stringify({ 'env-a': ADDRESS }) } })
    t.far.platform = 'darwin'
    await t.runWith(20_000, { platform: 'darwin', macMemory: macMemory({ total: 32 * GIB, pressure: 'critical', availablePercent: 4 }) })
    t.ssh.last().exit(255)
    await t.run(60_000)
    const said = async () => [(await t.machine()).lost?.how, (await t.machine()).health.level]
    assert.deepEqual(await said(), ['stale', 'critical'])
    await t.run(5 * 60_000, false)
    assert.equal(t.ssh.open().length, 0, 'paused')
    await t.run(2_000)
    assert.deepEqual(await said(), ['stale', 'critical'])
    await t.mounted.deactivate()
  })

  test('Disconnect after a pause, with ssh not back: nothing is missed, and a calm figure ends the alert', async () => {
    const t = await fleet({ settings: { backgroundMonitoring: false, sshMachines: JSON.stringify({ 'env-a': ADDRESS }) } })
    t.far.platform = 'darwin'
    const told = () => t.host.callsOf('notifications.show').length
    await t.runWith(20_000, { platform: 'darwin', macMemory: macMemory({ total: 32 * GIB, pressure: 'critical', availablePercent: 4 }) })
    t.ssh.last().exit(255)
    await t.run(60_000)
    assert.ok(told() > 0)
    await t.run(5 * 60_000, false)
    await t.run(2_000)
    assert.equal((await t.machine()).lost?.how, 'stale')
    await t.connect('')
    await t.run(4 * 60_000)
    assert.deepEqual([(await t.machine()).lost ?? null, (await t.machine()).health.level], [null, 'ok'])
    const before = told()
    t.far.memoryPercent = 99
    await t.run(3 * 60_000)
    assert.equal(told(), before + 1, 'the alert was over: a new one is told')
    await t.mounted.deactivate()
  })

  test('readings that went silent just before a long pause, with a call still out, are not called lost after it', async () => {
    const t = await fleet({ settings: { backgroundMonitoring: false, sshMachines: JSON.stringify({ 'env-a': ADDRESS }) } })
    t.far.platform = 'darwin'
    await t.runWith(20_000, { platform: 'darwin', macMemory: macMemory({ total: 32 * GIB, pressure: 'critical', availablePercent: 4 }) })
    const told = t.host.callsOf('notifications.show').length
    t.cli.hold = true
    await t.run(20_000)
    await t.run(60_000, false)
    t.cli.hold = false
    t.cli.release()
    await t.run(60 * 60_000, false)
    t.far.diag = false
    await t.run(60_000)
    assert.deepEqual([(await t.machine()).lost ?? null, t.host.callsOf('notifications.show').length], [null, told])
    await t.mounted.deactivate()
  })

  test('its own plugin has taken over: removing the address takes nothing from it', async () => {
    const t = await fleet()
    await t.connect(ADDRESS)
    await t.runWith(20_000)
    t.far.plugin = true
    await t.runWith(6 * 60_000)
    const says = async () => {
      const m = await t.machine()
      return [m.tier, m.cpu.percent, m.beacon.pluginKey]
    }
    assert.deepEqual(await says(), ['full', 12, 'local.fleet-monitor'])
    await t.orca().settings.set('sshMachines', '')
    await t.run(1_000)
    assert.deepEqual([await kept(t), await says()], [{}, ['full', 12, 'local.fleet-monitor']])
    await t.mounted.deactivate()
  })

  test('a machine that stopped answering Orca as well still has after Disconnect', async () => {
    const t = await fleet()
    t.far.platform = 'darwin'
    await t.connect(ADDRESS)
    await t.runWith(20_000, { platform: 'darwin', macMemory: macMemory({ total: 32 * GIB, pressure: 'critical', availablePercent: 4 }) })
    t.ssh.last().exit(255)
    t.far.diag = false
    await t.run(3 * 60_000)
    assert.equal((await t.machine()).lost?.how, 'unanswered')
    await t.connect('')
    await t.run(2_000)
    assert.equal((await t.machine()).lost?.how, 'unanswered')
    t.far.diag = true
    await t.run(3 * 60_000)
    assert.equal((await t.machine()).lost ?? null, null, 'until it answers')
    await t.mounted.deactivate()
  })

  test('closed by Disconnect, by a cleared setting, by unpairing and by stopping', async () => {
    const ways: [string, (t: Awaited<ReturnType<typeof fleet>>) => Promise<unknown>][] = [
      ['Disconnect', (t) => t.connect('')],
      ['the setting', (t) => t.orca().settings.set('sshMachines', '')],
      ['unpaired', async (t) => (t.far.paired = false)],
      ['stopped', (t) => t.mounted.deactivate()]
    ]
    for (const [way, close] of ways) {
      const t = await fleet()
      await t.connect(ADDRESS)
      await t.runWith(20_000)
      assert.equal(t.ssh.open().length, 1, way)
      await close(t)
      if (way !== 'stopped') await t.run(60_000)
      assert.equal(t.ssh.open().length, 0, way)
      if (way === 'Disconnect') {
        const m = await t.machine()
        assert.deepEqual([m.tier, m.lost ?? null, m.ssh?.address, t.ssh.started.length], ['basic', null, null, 1], 'closed on purpose: no reading is missed')
        assert.deepEqual(await kept(t), {})
      }
      if (way !== 'stopped') await t.mounted.deactivate()
    }
  })

  test('a saved machine that is offline: its page says so, and it can still be turned off', async () => {
    const t = await fleet({ settings: { sshMachines: JSON.stringify({ 'env-a': ADDRESS }) } })
    assert.deepEqual([(await t.page()).ssh?.state, (await t.page()).install], ['connecting', null], 'nor is installing offered beside it')
    t.far.diag = false
    await t.run(3 * 60_000)
    const page = await t.page()
    assert.deepEqual([page.online, page.ssh?.address, page.ssh?.state, page.ssh?.problem], [false, ADDRESS, 'waiting', null])
    assert.deepEqual(await t.connect(''), { ok: true })
    assert.deepEqual([await kept(t), (await t.page()).ssh], [{}, null], 'and nothing is offered while it is offline')
    await t.mounted.deactivate()
  })

  test('not kept open while nothing is read: background monitoring off, and no panel', async () => {
    const t = await fleet({ settings: { backgroundMonitoring: false, sshMachines: JSON.stringify({ 'env-a': ADDRESS }) } })
    await t.runWith(20_000)
    assert.equal(t.ssh.open().length, 1, 'a saved machine connects by itself')
    await t.run(10 * 60_000, false)
    assert.equal(t.ssh.open().length, 0)
    await t.runWith(20_000, { run: 'far2' })
    assert.equal((await t.machine()).tier, 'full')
    await t.mounted.deactivate()
  })

  test('an address ssh could take for something else is refused, and so is a machine that is not there', async () => {
    const t = await fleet()
    for (const bad of ['-oProxyCommand=id', 'far example', 'far\nid']) assert.deepEqual(await t.connect(bad), { ok: false }, bad)
    assert.deepEqual(await t.connect(ADDRESS, 'env-z'), { ok: false })
    assert.deepEqual(await t.connect(ADDRESS, 'local'), { ok: false })
    await t.run(5_000)
    assert.deepEqual([t.ssh.started.length, await kept(t)], [0, {}])
    await t.mounted.deactivate()
  })

  test('an Orca that cannot keep the address: the Basic page as it was, and nothing about SSH', async () => {
    const t = await fleet({ mayKeep: false, settings: { sshMachines: JSON.stringify({ 'env-a': ADDRESS }) } })
    const m = await t.machine()
    assert.deepEqual([m.tier, m.ssh, t.ssh.started.length], ['basic', undefined, 0])
    const page = await t.page()
    assert.deepEqual([page.ssh, page.install?.reason], [null, 'absent'])
    await t.mounted.deactivate()
  })

  test('the plugin’s log, which paired machines can read, never holds the address or what ssh said', async () => {
    const t = await fleet()
    await t.connect('secretuser@secrethost.example')
    await t.runWith(20_000)
    t.ssh.last().exit(255, 'secretword: broken\n')
    await t.run(6_000)
    for (const errors of ['secretword: Permission denied (publickey).\n', 'ssh: connect to host secrethost.example port 22: refused\n', 'secretword\n']) {
      t.ssh.last().exit(255, errors)
      await t.connect('secretuser@secrethost.example')
      await t.run(2_000)
    }
    t.ssh.last().emit('error', new Error('secretword'))
    await t.runWith(10_000, { cores: 4 })
    await t.connect('')
    await t.run(60_000)
    assert.ok(t.mounted.logs.length > 0)
    assert.equal(/secret/i.test(t.mounted.logs.join('\n')), false)
    await t.mounted.deactivate()
  })
})
