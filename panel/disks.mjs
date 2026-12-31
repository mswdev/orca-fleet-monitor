// A machine's disks: which there are, their sizes in words, the level each is at, and the one to
// name. The panel and the worker (health, alerts, the status bar) both use this, so they never
// disagree about a disk.

/** The most disks shown and judged for a machine (src/mac-system.ts). */
export const MAX_VOLUMES = 8

/** A disk is at a level when at least this much of it is used and at most this much is free, in GB
 *  as they are shown (`diskSize`). Both: a big disk at 95% with 200 GB free is fine, and so is a small
 *  one that is half empty. */
const LIMITS = [
  { level: 'critical', usedPct: 95, freeGb: 10 },
  { level: 'strained', usedPct: 90, freeGb: 20 },
  { level: 'busy', usedPct: 80, freeGb: 50 }
]
const RANK = ['ok', 'busy', 'strained', 'critical']

/** A disk's space in GB, as the machine that has the disk shows it: Windows counts in 1024s and
 *  leaves off what it does not show, and the others count in 1000s and round. */
function diskGb(bytes, windows = false) {
  const gb = bytes / (windows ? 1024 : 1000) ** 3
  return cut(gb, gb < 100 ? 1 : 0, windows)
}
const cut = (value, digits, windows) => (windows ? Math.floor : Math.round)(value * 10 ** digits) / 10 ** digits

/** The same in words: "8.2 GB", "582 GB", "1.42 TB". */
export function diskSize(bytes, windows = false) {
  const gb = diskGb(bytes, windows)
  return gb >= 1000 ? `${cut(bytes / (windows ? 1024 : 1000) ** 4, 2, windows)} TB` : `${gb} GB`
}

/** The level of a disk with `usedBytes` of `totalBytes` used, on a machine that is Windows or not. */
export function diskLevel(usedBytes, totalBytes, windows = false) {
  const at = LIMITS.find((l) => usedBytes * 100 >= totalBytes * l.usedPct && diskGb(totalBytes - usedBytes, windows) <= l.freeGb)
  return at?.level ?? 'ok'
}

/**
 * A machine's disks from its disk reading, each with its level, the main one first: every volume it
 * lists, after its own disk's figures where the list is without the main volume (it did not answer
 * in time, or a Fleet Monitor before 1.4 sent no list), which have no name. One that is `unjudged`
 * (src/model.ts) is always `ok`. The percentage is rounded down: 100 is full.
 * `platform` is the machine's own, whatever draws it: each disk says if it is Windows', for diskSize.
 */
export function disksOf(disk, platform = null) {
  const windows = platform === 'win32'
  const list = disk?.volumes ?? []
  const own = !list.some((v) => v.main) && disk?.totalBytes > 0 && typeof disk.usedBytes === 'number'
  return [...(own ? [{ name: null, totalBytes: disk.totalBytes, usedBytes: disk.usedBytes, main: true, unjudged: disk.unjudged }] : []), ...list].slice(0, MAX_VOLUMES).map((v) => ({
    name: v.name,
    totalBytes: v.totalBytes,
    usedBytes: v.usedBytes,
    freeBytes: v.totalBytes - v.usedBytes,
    usedPct: Math.floor((v.usedBytes * 100) / v.totalBytes),
    level: v.unjudged ? 'ok' : diskLevel(v.usedBytes, v.totalBytes, windows),
    main: v.main === true,
    unjudged: v.unjudged === true,
    windows
  }))
}

/** The disk to name: the one at the highest level, then with the least free; one that is not judged
 *  only where there is no other. Null for none. */
export function worstDisk(disks) {
  const rank = (d) => (d.unjudged ? -1 : RANK.indexOf(d.level))
  return disks.reduce((worst, d) => (worst === null || rank(d) > rank(worst) || (rank(d) === rank(worst) && d.freeBytes < worst.freeBytes) ? d : worst), null)
}
