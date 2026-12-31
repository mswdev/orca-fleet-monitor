// Types for disks.mjs.
export type DiskLevel = 'ok' | 'busy' | 'strained' | 'critical'
/** One disk; `name` null for the machine's own where it is only known by its figures. */
export type Disk = { name: string | null; totalBytes: number; usedBytes: number; freeBytes: number; usedPct: number; level: DiskLevel; main: boolean; backup: boolean }
type Volume = { name: string; totalBytes: number; usedBytes: number; main?: boolean; backup?: boolean }

export const MAX_VOLUMES: number
export function diskLevel(usedBytes: number, totalBytes: number): DiskLevel
export function disksOf(disk: { totalBytes: number | null; usedBytes: number | null; volumes?: readonly Volume[] } | null | undefined): Disk[]
export function worstDisk(disks: readonly Disk[]): Disk | null
