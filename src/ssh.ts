// Reads a machine that cannot run the plugin over SSH, with the plugin's own readers: this
// computer's `ssh` starts Node there, src/remote-program.ts goes down the connection as its
// program, and the lines it prints are handed on like lines from a plugin's log. Nothing is
// installed or written there, and the program ends with the connection.
//
// One `ssh` per machine, without a shell on this side and without a prompt: the person's own ssh
// settings, keys and agent apply, and a machine that would ask for anything is a failure to show.
// A key this computer does not know is one: only once a person has seen its fingerprint and said
// so is that key, and no other, taken and kept where a terminal would look for it (`saveKey`).
// What a machine sends is held until src/poller.ts has compared it with what Orca says of that
// machine (`mismatch`), so an address that leads elsewhere never shows one machine's readings
// under another's name. Nothing here is logged: the plugin's log can be read by paired machines.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import path from 'node:path'
import { BEACON_PREFIX, decodeBeacon } from './beacon.ts'
import { clipText, COUNT_LIMITS, oneLine } from './bounds.ts'
import { killTree, type Spawner } from './cli.ts'
import type { BeaconRecord, DiagnosticsSample, SshProblem, SshView } from './model.ts'
import { PROCESS_PREFIX } from './process-line.ts'

/** A connection that has brought no line for this long is given up on. A machine sends one every
 *  5 s, and the first within about 10 s of connecting. */
export const SILENCE_MS = 45_000
/** The first wait before connecting again, doubling with each failure up to RETRY_MAX_MS. */
export const RETRY_MIN_MS = 5_000
export const RETRY_MAX_MS = 5 * 60_000
/** What a person has to put right: asked again only every RETRY_MAX_MS, so a machine that counts
 *  refused sign-ins does not shut this computer out. */
const NEEDS_PERSON: ReadonlySet<SshProblem['kind']> = new Set(['no-ssh', 'host-key', 'sign-in', 'no-node'])
/** Tried again only when a person asks: the address leads to another machine, or may. */
const NOT_BY_ITSELF: ReadonlySet<SshProblem['kind']> = new Set(['mismatch', 'key-changed'])
/** The launchers' exit code for "no Node here that can run the program". */
export const NO_NODE = 86
/** How far total memory may differ from what Orca reports: both read the same figure, but a
 *  virtual machine's can be moved a little while it runs. */
export const MEMORY_TOLERANCE = 0.02
const MAX_LINE = 16 * 1024
const MAX_ERRORS = 4 * 1024
const DETAIL_MAX = 200
const KEY_FILE = 'known_hosts'

// --- what goes there ----------------------------------------------------------------------------

const OPTIONS = [
  'BatchMode=yes',
  'ConnectTimeout=10',
  'ServerAliveInterval=15',
  'ServerAliveCountMax=3',
  // One channel, for the readings: these are the settings of a person's that would open others.
  'ClearAllForwardings=yes',
  'ForwardAgent=no',
  'ForwardX11=no',
  'Tunnel=no',
  'RemoteCommand=none',
  'PermitLocalCommand=no',
  // Its own connection: neither one a person's terminals share, nor one they would then share.
  'ControlPath=none',
  'Compression=yes',
  // The first level that names the key a machine offers (KEY_OFFERED). The rest is CHATTER.
  'LogLevel=DEBUG1'
]

/** Only a key this computer knows is taken; or, with `keyFile`, any, and written to that file alone.
 *  Its path is in quotes, as it can hold a space, and has no `\`, which `ssh` can read as more. */
export function sshArguments(address: string, windows: boolean, keyFile = ''): string[] {
  const keys = keyFile ? ['StrictHostKeyChecking=accept-new', `UserKnownHostsFile="${keyFile.replaceAll('\\', '/')}"`] : ['StrictHostKeyChecking=yes']
  const options = [...OPTIONS, ...keys]
  return ['-T', ...options.flatMap((option) => ['-o', option]), '--', address, windows ? WINDOWS_LAUNCHER : LAUNCHER]
}

/** Run by whichever Node is tried: does it have what the program needs (Node 22.15, 23.5, 24)? One
 *  that was built without the part that takes types out, as Debian builds it, fails here. */
const CAN_RUN = 'const m=require(process.argv[1]);m.stripTypeScriptTypes(String());process.exit(m.registerHooks?0:1)'
const PROGRAM_FROM_STDIN = '--no-warnings --input-type=module -'

/** Each place a Node may be, best first: the one Orca keeps there, one on the PATH or from
 *  Homebrew, and Orca's own app. Each is tried by running it: a home folder shared between
 *  machines can hold another's. */
const NODES = [
  '"$HOME"/.orca-remote/runtimes/node-*/bin/node',
  '"$HOME"/.orca-remote/hosts/*/.orca-remote/runtimes/node-*/bin/node',
  '"${XDG_DATA_HOME:-$HOME/.local/share}"/orca-server/current/runtimes/node-*/bin/node',
  'node',
  '/opt/homebrew/bin/node',
  '/usr/local/bin/node',
  '/home/linuxbrew/.linuxbrew/bin/node',
  '/Applications/Orca.app/Contents/MacOS/Orca',
  '"$HOME"/Applications/Orca.app/Contents/MacOS/Orca',
  '/opt/Orca/orca-ide'
]
/** One line with no single quote, backslash or `!` inside, so that every login shell hands it to
 *  `sh` as it is. */
const LAUNCHER = `sh -c '${[
  'export ELECTRON_RUN_AS_NODE=1',
  `for n in ${NODES.join(' ')}`,
  `do "$n" -e "${CAN_RUN}" module </dev/null >/dev/null 2>&1 && exec "$n" ${PROGRAM_FROM_STDIN}`,
  'done',
  `exit ${NO_NODE}`
].join('; ')}'`

const POWERSHELL = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$ProgressPreference='SilentlyContinue'",
  "$env:ELECTRON_RUN_AS_NODE='1'",
  `$r="$HOME\\.orca-remote"`,
  `$found=@(Get-Item "$r\\runtimes\\node-*\\node.exe","$r\\hosts\\*\\.orca-remote\\runtimes\\node-*\\node.exe")+@(Get-Command node -CommandType Application)+@(Get-Item "$env:LOCALAPPDATA\\Programs\\Orca\\Orca.exe","$env:ProgramFiles\\Orca\\Orca.exe")`,
  `foreach($f in $found){$n=if($f.Source){$f.Source}else{$f.FullName}`,
  `& $n -e '${CAN_RUN}' module 2>$null`,
  `if($LASTEXITCODE -eq 0){& $n ${PROGRAM_FROM_STDIN}`,
  'exit $LASTEXITCODE}}',
  `exit ${NO_NODE}`
].join(';')

/** The same for Windows, whose `ssh` server starts cmd or PowerShell. `-InputFormat None` leaves
 *  stdin, which holds the program, to Node. */
const WINDOWS_LAUNCHER = `powershell -NoProfile -NonInteractive -InputFormat None -EncodedCommand ${Buffer.from(POWERSHELL, 'utf16le').toString('base64')}`

/** Imports and re-exports of the plugin's own files, but for those of types alone. */
const OWN_IMPORTS = /^(?:import|export) (?!type\b)(?:[^'"{\n]*(?:\{[^}]*\})?[^'"{\n]* from )?'(\.[^']+)'/gm

/** The program for the far Node: src/remote-program.ts and every file it needs, as they are, with
 *  a loader that has that Node take the types out itself. */
export function remoteProgram(version: string | null, read = (file: string): string => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')): string {
  const files: Record<string, string> = {}
  const add = (file: string): void => {
    if (file in files) return
    files[file] = read(file)
    for (const [, path] of files[file].matchAll(OWN_IMPORTS)) add(new URL(path!, `fleet:///${file}`).pathname.slice(1))
  }
  add('src/remote-program.ts')
  return `import { registerHooks } from 'node:module'
const files = ${JSON.stringify(files)}
registerHooks({
  resolve: (name, context, next) => {
    const url = URL.parse(name, context.parentURL)?.href ?? ''
    return url.startsWith('fleet:') ? { url, shortCircuit: true } : next(name, context)
  },
  load: (url, context, next) => {
    const source = url.startsWith('fleet:') ? files[url.slice('fleet:///'.length)] : undefined
    return source === undefined ? next(url, context) : { source, format: url.endsWith('.ts') ? 'module-typescript' : 'module', shortCircuit: true }
  }
})
;(await import('fleet:///src/remote-program.ts')).run(${JSON.stringify(version)})
`
}

// --- what comes back ----------------------------------------------------------------------------

/** Why this cannot be the machine Orca means, or null. Cores and platform must be equal, and
 *  total memory within MEMORY_TOLERANCE. Orca names a machine's platform only where it was paired
 *  recently, and its answer reads one core where it gave no count, so neither is then compared. */
export function mismatch(there: Pick<BeaconRecord, 'platform' | 'cores' | 'memTotal'>, host: Pick<DiagnosticsSample['host'], 'totalMemory' | 'cores'>, platform: string | null): SshProblem | null {
  if (platform && platform !== there.platform) return { kind: 'mismatch', figure: 'platform', there: there.platform, orca: platform }
  if (host.cores > 1 && host.cores !== there.cores) return { kind: 'mismatch', figure: 'cores', there: there.cores, orca: host.cores }
  if (Math.abs(there.memTotal - host.totalMemory) > host.totalMemory * MEMORY_TOLERANCE) return { kind: 'mismatch', figure: 'memory', there: there.memTotal, orca: host.totalMemory }
  return null
}

/** The key a machine offers, as "ssh-ed25519 SHA256:…". Only the first such line is `ssh`'s own for
 *  certain: after it, the far side can write here too. */
const KEY_OFFERED = /^debug1: Server host key: (\S+ SHA256:[\w+/]+)\r?\n/m
/** What `ssh` says of itself at LogLevel=DEBUG1, rather than of what went wrong. */
const CHATTER = /^(debug\d: |OpenSSH_|\*\* |Warning: Permanently added |Transferred: |Bytes per second: )/

/** What went wrong, from how `ssh` ended: what it wrote to stderr, and the key it was offered. */
export function sshProblem(code: number | null, stderr: string, key: string): SshProblem {
  if (code === NO_NODE) return { kind: 'no-node' }
  // Once signed in, what came before no longer matters: a machine's greeting, above all.
  const lines = stderr.split(/^Authenticated to .*\r?\n/m).at(-1)!.split('\n').filter((line) => line.trim() && !CHATTER.test(line))
  const errors = lines.join('\n')
  if (/HOST IDENTIFICATION HAS CHANGED|^Host key for .* has changed|REVOKED HOST KEY/m.test(errors)) return { kind: 'key-changed' }
  // Without a key where `ssh` did not name it, or where it is a jump host's that is not known.
  if (/Host key verification failed|host key is known/i.test(errors)) return { kind: 'host-key', key: /^No \S+ host key is known for /m.test(errors) ? key : '' }
  if (/Permission denied \(|Too many authentication failures/i.test(errors)) return { kind: 'sign-in' }
  const detail = clipText(oneLine(lines.at(-1) ?? ''), DETAIL_MAX)
  const unreachable = /^ssh: (connect to host|could not resolve)|kex_exchange_identification|^Connection (closed|reset|timed out)/im.test(errors)
  return { kind: unreachable ? 'unreachable' : 'other', detail }
}

/** The fingerprint of the key in a line of a known_hosts file, as KEY_OFFERED has it. */
const fingerprint = (line: string): string => `SHA256:${createHash('sha256').update(Buffer.from(line.split(' ')[2] ?? '', 'base64')).digest('base64').slice(0, -1)}`

/** Where a person's `ssh` keeps the keys it learns, from what `ssh -G` prints: the first of its
 *  files, which stand in one line with nothing around a path that holds a space. Null for none.
 *  Before 8.4 `ssh` prints `~` as it is. */
export function knownHostsFile(settings: string): string | null {
  const file = /^userknownhostsfile (?!\/dev\/null)((?:~|[a-z]:)?[\\/].*?)(?= (?:~|[a-z]:)?[\\/]|\r?$)/im.exec(settings)?.[1]
  return file?.replace(/^~/, () => userInfo().homedir) ?? null
}

export type SshTarget = { address: string; windows: boolean }

type Link = SshTarget & {
  child: ChildProcess | null
  /** The end of what it last sent, up to the next line break; and the end of its stderr. */
  rest: string
  errors: string
  /** The key the machine offered on this connection (KEY_OFFERED). */
  key: string
  /** Lines not handed on yet: all of them until the machine is checked, then up to a beacon. */
  held: { line: string }[]
  /** The key a person was shown and said to trust, for the one connection that may take it; and
   *  the folder of the file `ssh` writes that connection's key to, until `saveKey`. */
  trust: string
  folder: string
  /** Its first beacon, until it has been compared with what Orca says of the machine. */
  unchecked: BeaconRecord | null
  checked: boolean
  /** When it was started, or last brought a line. */
  heardAt: number
  problem: SshProblem | null
  failures: number
  /** When to connect again; null for not until a person asks. */
  retryAt: number | null
}

export type SshDeps = {
  now: () => number
  program: () => string
  /** Lines of a checked machine, ending with a beacon, for src/poller.ts. */
  onLines: (id: string, lines: readonly unknown[]) => void
  /** Its view changed, or its first beacon waits to be checked. */
  onChange: (id: string) => void
  platform?: string
  spawn?: Spawner
  kill?: (child: ChildProcess) => void
}

export class SshLinks {
  private readonly deps: SshDeps
  private readonly links = new Map<string, Link>()

  constructor(deps: SshDeps) {
    this.deps = deps
  }

  /** Called every second with the machines to be connected to: starts and restarts what is due,
   *  and ends every other connection. */
  keep(wanted: ReadonlyMap<string, SshTarget>): void {
    const now = this.deps.now()
    for (const [id, link] of this.links) {
      if (wanted.get(id)?.address !== link.address) this.end(id)
    }
    for (const [id, target] of wanted) {
      let link = this.links.get(id)
      if (!link) {
        link = { ...target, child: null, rest: '', errors: '', key: '', trust: '', folder: '', held: [], unchecked: null, checked: false, heardAt: now, problem: null, failures: 0, retryAt: now }
        this.links.set(id, link)
      }
      link.windows = target.windows
      if (link.child) {
        if (now - link.heardAt > SILENCE_MS) this.fail(id, link, link.checked ? { kind: 'dropped' } : { kind: 'other', detail: '' })
      } else if (link.retryAt !== null && now >= link.retryAt) this.open(id, link)
    }
  }

  /** "Connect" pressed: forgets what went wrong, and connects at the next keep(). With `trust`
   *  ("Trust and connect"), the key that stands in the way, that connection takes it. */
  retry(id: string, trust = ''): void {
    const link = this.links.get(id)
    // Pressed twice: the first is under way.
    if (!link || link.checked || (trust && trust === link.trust)) return
    const shown = link.problem?.kind === 'host-key' ? link.problem.key : ''
    this.close(link)
    Object.assign(link, { problem: null, failures: 0, retryAt: this.deps.now(), trust: trust === shown ? trust : '' })
  }

  view(id: string): Pick<SshView, 'state' | 'problem'> {
    const link = this.links.get(id)
    if (!link) return { state: 'off' }
    if (link.checked) return { state: 'connected' }
    // A problem stands until it is gone, not only until it is tried again.
    return link.problem ? { state: 'failed', problem: link.problem } : { state: 'connecting' }
  }

  /** The first beacon of a connection, waiting to be compared with what Orca says. */
  unchecked(id: string): BeaconRecord | null {
    return this.links.get(id)?.unchecked ?? null
  }

  /** The comparison's outcome: the machine it should be (null), or why not. */
  settle(id: string, problem: SshProblem | null): void {
    const link = this.links.get(id)
    if (!link?.unchecked) return
    if (problem || (link.trust && !this.saveKey(link))) {
      this.fail(id, link, problem ?? { kind: 'key-changed' })
      return
    }
    link.unchecked = null
    link.checked = true
    link.problem = null
    link.failures = 0
    this.handOn(id, link)
  }

  stop(): void {
    for (const id of [...this.links.keys()]) this.end(id)
  }

  private open(id: string, link: Link): void {
    Object.assign(link, { rest: '', errors: '', key: '', heardAt: this.deps.now() })
    const platform = this.deps.platform ?? process.platform
    let child: ChildProcess
    try {
      if (link.trust) link.folder = mkdtempSync(path.join(tmpdir(), 'fleet-monitor-'))
      child = (this.deps.spawn ?? spawn)('ssh', sshArguments(link.address, link.windows, link.folder && path.join(link.folder, KEY_FILE)), {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
        // Its own process group on POSIX, so a proxy command it started goes with it.
        detached: platform !== 'win32'
      })
      link.child = child
      // Ended early (no Node there, a refused sign-in), it takes no more of the program.
      child.stdin?.on('error', () => {})
      child.stdin?.end(this.deps.program())
    } catch (error) {
      this.fail(id, link, { kind: 'other', detail: clipText(oneLine(String(error)), DETAIL_MAX) })
      return
    }
    child.stdout?.setEncoding('utf8').on('data', (text: string) => {
      if (link.child === child) this.read(id, link, text)
    })
    child.stderr?.setEncoding('utf8').on('data', (text: string) => {
      if (link.child !== child) return
      const errors = link.errors + text
      link.key ||= KEY_OFFERED.exec(errors)?.[1] ?? ''
      link.errors = errors.slice(-MAX_ERRORS)
      // Trusted for one key, and offered another.
      if (link.trust && link.key && link.key !== link.trust) this.fail(id, link, { kind: 'key-changed' })
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (link.child === child) this.fail(id, link, error.code === 'ENOENT' ? { kind: 'no-ssh' } : { kind: 'other', detail: clipText(oneLine(error.message), DETAIL_MAX) })
    })
    child.on('close', (code) => {
      if (link.child === child) this.fail(id, link, link.checked ? { kind: 'dropped' } : sshProblem(code, link.errors, link.key))
    })
  }

  private read(id: string, link: Link, text: string): void {
    const lines = (link.rest + text).split('\n')
    link.rest = lines.pop()!.slice(-MAX_LINE)
    for (const line of lines) {
      const beacon = line.startsWith(BEACON_PREFIX)
      // Anything else is what a login there prints.
      if (!beacon && !line.startsWith(PROCESS_PREFIX)) continue
      link.heardAt = this.deps.now()
      link.held.push({ line })
      if (link.held.length > COUNT_LIMITS.logLines) link.held.shift()
      if (!beacon) continue
      if (link.checked) this.handOn(id, link)
      else if (!link.unchecked && (link.unchecked = decodeBeacon(line))) this.deps.onChange(id)
    }
  }

  private handOn(id: string, link: Link): void {
    this.deps.onLines(id, link.held.splice(0))
  }

  private fail(id: string, link: Link, problem: SshProblem): void {
    this.close(link)
    link.failures += 1
    link.problem = problem
    const wait = NEEDS_PERSON.has(problem.kind) ? RETRY_MAX_MS : Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (link.failures - 1))
    link.retryAt = NOT_BY_ITSELF.has(problem.kind) ? null : this.deps.now() + wait
    link.trust = ''
    this.deps.onChange(id)
  }

  private end(id: string): void {
    const link = this.links.get(id)
    if (!link) return
    this.close(link)
    this.links.delete(id)
  }

  private close(link: Link): void {
    const { child } = link
    Object.assign(link, { child: null, held: [], unchecked: null, checked: false })
    if (child && child.exitCode === null && child.signalCode === null) (this.deps.kill ?? ((c) => killTree(c, this.deps.platform)))(child)
    this.saveKey(link)
  }

  /** Puts the key a person said to trust where their own `ssh` looks for it, and removes the file
   *  `ssh` wrote it to. False, and nothing is kept, if that file holds no such key: what `ssh`
   *  says of a key can be imitated on the way (KEY_OFFERED), and the key itself cannot. */
  private saveKey(link: Link): boolean {
    const { folder, trust, address } = link
    if (!folder) return false
    link.folder = ''
    let lines: string[] = []
    try {
      const written = path.join(folder, KEY_FILE)
      // Not there where the connection ended before there was a key.
      if (existsSync(written)) lines = readFileSync(written, 'utf8').split('\n').filter((line) => line && fingerprint(line) === trust.split(' ')[1])
      rmSync(folder, { recursive: true, force: true })
    } catch {
      // Windows does not remove a file while it is open. It holds no secret.
    }
    if (!lines.length) return false
    const child = (this.deps.spawn ?? spawn)('ssh', ['-G', '--', address], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: false, timeout: 10_000 })
    let settings = ''
    child.stdout?.setEncoding('utf8').on('data', (text: string) => (settings += text))
    child.on('error', () => {})
    child.on('close', () => {
      try {
        const file = knownHostsFile(settings)
        if (!file) return
        mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
        const unended = existsSync(file) && /[^\n]$/.test(readFileSync(file, 'utf8'))
        appendFileSync(file, `${unended ? '\n' : ''}${lines.join('\n')}\n`, { mode: 0o600 })
      } catch {
        // Not a file this person may write to: they are asked again next time, as by `ssh`.
      }
    })
    return true
  }
}
