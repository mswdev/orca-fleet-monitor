// What runs on a machine that is read over SSH: the plugin's own readers, writing the same lines
// the plugin writes to its log, but to stdout. src/ssh.ts sends this file, and those it imports,
// down the connection; nothing is written to that machine's disk. It runs until it can write no
// more, which is when the connection closes, and takes what its readers keep running with it.
import { randomBytes } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { localReaders } from './local-readers.ts'
import { Readings } from './readings.ts'

export function run(version: string | null): void {
  const readers = localReaders()
  const readings = new Readings({
    now: () => performance.now(),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    ...readers,
    run: randomBytes(4).toString('hex'),
    version,
    write: (line) => void process.stdout.write(`${line}\n`)
  })
  const stop = (): void => {
    readings.stop()
    readers.dispose()
    process.exit()
  }
  process.stdout.on('error', stop)
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) process.on(signal, stop)
}
