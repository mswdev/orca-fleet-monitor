// Types for reorder.mjs.
/** The lists that have an order: the machines' cards, and the sections of a machine's two tabs. */
export type OrderName = 'machines' | 'overview' | 'activity'
export const ORDER_KEYS: Record<OrderName, string>
export const FOLD_KEY: string
export const DRAG_PX: number
export const TOUCH_HOLD_MS: number
export const TOUCH_SLOP_PX: number
export const DROP_MS: number
export const REVEAL_PX: number

export function inOrder<T extends { id: string }>(machines: T[], order: string[] | null | undefined): T[]
export function moved(ids: string[], id: string, to: number): string[]
export function mergeOrder(shown: string[], saved: string[] | null | undefined): string[]
export function fillOrder(order: readonly string[], usual: readonly string[]): string[]
export function moveAmong(order: readonly string[], shown: readonly string[], id: string): string[]

/** A kept list of ids: the cards' order, or the folded sections. */
export type ListStore = {
  /** The kept list, or null when nothing was kept. */
  load(): string[] | null
  save(ids: string[]): void
  /** Another panel changed it; returns a function that stops listening. */
  onChange?(listener: () => void): () => void
}

export function createOrderStores(storage?: Pick<Storage, 'getItem' | 'setItem'> | null): Record<OrderName, Required<ListStore>>
export function createFoldStore(storage?: Pick<Storage, 'getItem' | 'setItem'> | null): Required<ListStore>

export function cardsIn(root: ParentNode): Element[]
export function cardId(card: Element): string
export function revealCard(root: ParentNode, card: Element | null, win?: Window | null): void

export function nearestPlace(places: { x: number; y: number; w: number }[], now: number, point: { x: number; y: number }, grab: { across: number; y: number }): number

export type CardDrag = {
  dragging(): string | null
  sync(): void
  consumeClick(event?: { detail?: number }): boolean
  cancel(): boolean
  dispose(): void
}

export function createCardDrag(options: {
  root: HTMLElement
  doc?: Document
  win?: Window | null
  canDrag?: () => boolean
  begin?: (id: string) => void
  move?: (ids: string[]) => void
  end?: (commit: boolean) => void
  later?: (fn: () => void, ms: number) => unknown
  frame?: ((fn: () => void) => unknown) | null
  motion?: () => boolean
}): CardDrag
