// A machine's disks: which there are, the level each is at, and the one to name. The panel and the
// worker (health, alerts, the status bar) both use this, so they never disagree about a disk.

/** The most disks shown and judged for a machine (src/mac-system.ts). */
export const MAX_VOLUMES = 8

/** A disk is at a level when at least this much of it is used and at most this much is free, in the
 *  decimal GB disks are sold and shown in. Both: a big disk at 95% with 200 GB free is fine, and so
 *  is a small one that is half empty. */
const LIMITS = [
  { level: 'critical', usedPct: 95, freeGb: 10 },
  { level: 'strained', usedPct: 90, freeGb: 20 },
  { level: 'busy', usedPct: 80, freeGb: 50 }
]
const RANK = ['ok', 'busy', 'strained', 'critical']

/** The level of a disk with `usedBytes` of `totalBytes` used. */
export function diskLevel(usedBytes, totalBytes) {
  const at = LIMITS.find((l) => usedBytes * 100 >= totalBytes * l.usedPct && totalBytes - usedBytes <= l.freeGb * 1e9)
  return at?.level ?? 'ok'
}

/**
 * A machine's disks from its disk reading, each with its level, the main one first: every volume it
 * lists, after its own disk's figures where the list is without the main volume (it did not answer
 * in time, or a Fleet Monitor before 1.4 sent no list), which have no name. A Time Machine disk
 * (`backup`) fills up on purpose, so it is always `ok`. The percentage is rounded down: 100 is full.
 */
export function disksOf(disk) {
  const list = disk?.volumes ?? []
  const own = !list.some((v) => v.main) && disk?.totalBytes > 0 && typeof disk.usedBytes === 'number'
  return [...(own ? [{ name: null, totalBytes: disk.totalBytes, usedBytes: disk.usedBytes, main: true }] : []), ...list].slice(0, MAX_VOLUMES).map((v) => ({
    name: v.name,
    totalBytes: v.totalBytes,
    usedBytes: v.usedBytes,
    freeBytes: v.totalBytes - v.usedBytes,
    usedPct: Math.floor((v.usedBytes * 100) / v.totalBytes),
    level: v.backup ? 'ok' : diskLevel(v.usedBytes, v.totalBytes),
    main: v.main === true,
    backup: v.backup === true
  }))
}

/** The disk to name: the one at the highest level, then with the least free; a Time Machine disk
 *  only where there is no other. Null for none. */
export function worstDisk(disks) {
  const rank = (d) => (d.backup ? -1 : RANK.indexOf(d.level))
  return disks.reduce((worst, d) => (worst === null || rank(d) > rank(worst) || (rank(d) === rank(worst) && d.freeBytes < worst.freeBytes) ? d : worst), null)
}
