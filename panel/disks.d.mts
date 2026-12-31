// Types for disks.mjs.
export type DiskLevel = 'ok' | 'busy' | 'strained' | 'critical'
/** One disk; `name` null for the machine's own where it is only known by its figures. */
export type Disk = { name: string | null; totalBytes: number; usedBytes: number; freeBytes: number; usedPct: number; level: DiskLevel; main: boolean; unjudged: boolean; windows: boolean }
type Volume = { name: string; totalBytes: number; usedBytes: number; main?: boolean; unjudged?: boolean }

export const MAX_VOLUMES: number
export function diskSize(bytes: number, windows?: boolean): string
export function diskLevel(usedBytes: number, totalBytes: number, windows?: boolean): DiskLevel
export function disksOf(disk: { totalBytes: number | null; usedBytes: number | null; unjudged?: boolean; volumes?: readonly Volume[] } | null | undefined, platform?: string | null): Disk[]
export function worstDisk(disks: readonly Disk[]): Disk | null
