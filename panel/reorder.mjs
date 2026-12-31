// A person's own order: of the machines' cards, and of the sections on a machine's two tabs. A card
// is dragged to a new place (a mouse or a pen moves it at once, a finger after a short press, so a
// swipe still scrolls), or moved with Alt and an arrow key while it has focus; a section the same
// way, by its heading. Nothing turns it on: before anyone moves a card the overview keeps the
// worker's order (this computer first, then by name), and machines the saved order does not name
// (paired since) follow the ones it does. The sections have one order for every machine, though
// not every machine has them all: fillOrder() and moveAmong() keep a place for each.
//
// "Card" below is either. What can be moved carries `data-move` (its id in the order), and what it
// is held by `data-grip`: the whole of a machine's card, or a section's heading line.
//
// The order is this frame's to keep: localStorage, which Orca's desktop app gives each plugin's
// frames in a partition of their own that lasts across updates. Where a frame has no storage of
// its own (Orca's browser and mobile clients), it lasts until the panel closes. The sections a
// person folds on a machine's page are kept there the same way.

import { place } from './dom.mjs'

/** Where each order is kept, and the folded sections. */
export const ORDER_KEYS = { machines: 'fleet-monitor.order', overview: 'fleet-monitor.order.overview', activity: 'fleet-monitor.order.activity' }
export const FOLD_KEY = 'fleet-monitor.folded'
/** More ids than any fleet has, and longer than any id: a stored value past these is cut. */
const MAX_IDS = 500
const MAX_ID_LENGTH = 512

/** How far a mouse or pen moves before a press becomes a drag (a shorter move is still a click). */
export const DRAG_PX = 5
/** How long a finger rests on a card before it lifts, and how far it may stray meanwhile. */
export const TOUCH_HOLD_MS = 350
export const TOUCH_SLOP_PX = 10
/** How close to the top or bottom of the panel a dragged card scrolls it, and how fast at most:
 *  per millisecond, so a 120 Hz display scrolls no faster than a 60 Hz one (about 840 px/s). */
const EDGE_PX = 48
const SCROLL_PX_PER_MS = 14 / 16.7
/** The room a card moved from the keyboard keeps from the header and from the panel's foot. */
export const REVEAL_PX = 8
/** How long a dropped card takes to settle into its place. */
export const DROP_MS = 180

/** Ids only, as stored: strings, no repeats, within bounds. */
function cleanIds(value) {
  if (!Array.isArray(value)) return []
  const out = []
  const seen = new Set()
  for (const id of value) {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= MAX_IDS) break
  }
  return out
}

/** `machines` (anything with an `id`) in `order`; those it does not name follow, as they came. */
export function inOrder(machines, order) {
  if (!Array.isArray(order) || order.length === 0) return machines
  const rank = new Map(order.map((id, i) => [id, i]))
  const named = machines.filter((m) => rank.has(m.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id))
  return [...named, ...machines.filter((m) => !rank.has(m.id))]
}

/** `ids` with `id` taken out and put back at index `to`. */
export function moved(ids, id, to) {
  const rest = ids.filter((x) => x !== id)
  const at = Math.max(0, Math.min(rest.length, to))
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}

/** The order to keep: the cards as they now stand, then machines saved before that are not on
 *  screen now (unpaired for a while), so they come back where they were last. */
export function mergeOrder(shown, saved) {
  const here = new Set(shown)
  return cleanIds([...shown, ...(saved ?? []).filter((id) => !here.has(id))])
}

/** `order` with every id of `usual`: one it does not name goes after the one it usually follows. */
export function fillOrder(order, usual) {
  const all = [...order]
  usual.forEach((id, i) => {
    if (!all.includes(id)) all.splice(all.indexOf(usual[i - 1]) + 1, 0, id)
  })
  return all
}

/** `order`, which may name sections this machine lacks, with `id` where `shown` (the ones on screen)
 *  now has it: after the one before it, or first of them. All the others keep their places. */
export function moveAmong(order, shown, id) {
  const rest = order.filter((x) => x !== id)
  const at = shown.indexOf(id)
  return moved(rest, id, at > 0 ? rest.indexOf(shown[at - 1]) + 1 : rest.indexOf(shown[1]))
}

function frameStorage() {
  try {
    // Reading the property throws in a frame with an opaque origin. The window's, not a global:
    // Node's own (in tests) warns when read.
    return globalThis.window?.localStorage ?? null
  } catch {
    return null
  }
}

/** A list of ids kept under `key`: `load()` is null when nothing was kept. A frame whose storage
 *  refuses keeps it in memory instead, for as long as the panel is open. */
function createListStore(key, storage) {
  let memory = null
  return {
    load() {
      try {
        const raw = storage?.getItem(key)
        if (typeof raw === 'string') return cleanIds(JSON.parse(raw))
      } catch {
        // Unreadable or refused: what this panel kept, if anything.
      }
      return memory
    },
    save(ids) {
      memory = cleanIds(ids)
      try {
        storage?.setItem(key, JSON.stringify(memory))
      } catch {
        // Refused (no storage here, or full): kept in memory.
      }
    },
    /** Another Fleet Monitor panel (another window) changed the list. */
    onChange(listener) {
      const target = globalThis.window
      if (!storage || typeof target?.addEventListener !== 'function') return () => {}
      const handler = (event) => {
        if (event.key === key || event.key === null) listener()
      }
      target.addEventListener('storage', handler)
      return () => target.removeEventListener?.('storage', handler)
    }
  }
}

/** The order of the overview's cards, by machine id, and of the sections on a machine's two tabs. */
export const createOrderStores = (storage = frameStorage()) =>
  Object.fromEntries(Object.entries(ORDER_KEYS).map(([list, key]) => [list, createListStore(key, storage)]))
/** Which sections of a machine's page are folded, on every machine: "cpu", "gpu:2", … */
export const createFoldStore = (storage = frameStorage()) => createListStore(FOLD_KEY, storage)

const num = (value) => (Number.isFinite(value) ? value : 0)

/** The cards on screen, in their order: only one list of them is shown at a time. */
export const cardsIn = (root) => [...root.querySelectorAll('[data-move]')]
export const cardId = (card) => card.getAttribute('data-move')

/** A card's place in its list's layout, which a transform (its own, or a neighbour's slide) does
 *  not change: the list is the cards' offset parent. */
function box(el) {
  return { x: num(el.offsetLeft), y: num(el.offsetTop), w: num(el.offsetWidth), h: num(el.offsetHeight) }
}

/** Where an element is in the panel's window, or 0s where that cannot be told (no layout). */
function rectOf(el) {
  const r = typeof el?.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null
  return { top: num(r?.top), bottom: num(r?.bottom), left: num(r?.left) }
}

/**
 * Scrolls the panel just enough that `card` (moved from the keyboard) is in view, clear of the
 * sticky header. Measured from the card's place in the layout, not from where a slide has it now.
 */
export function revealCard(root, card, win = globalThis.window) {
  const height = num(win?.innerHeight)
  if (!card || height <= 0 || typeof win?.scrollBy !== 'function') return
  const above = rectOf(root.querySelector('.fm-top')).bottom
  const top = rectOf(card.parentNode).top + box(card).y
  const bottom = top + box(card).h
  let by = 0
  if (top < above + REVEAL_PX) by = top - above - REVEAL_PX
  // Its top stays in view however tall it is.
  else if (bottom > height - REVEAL_PX) by = Math.min(bottom - height + REVEAL_PX, top - above - REVEAL_PX)
  if (by !== 0) win.scrollBy({ top: by, behavior: 'instant' })
}

/**
 * The card's box at each place it could have among `cards`: it is put there, measured, and put back,
 * all before the next paint. So the page's own layout decides, whatever it is (rows, two columns, a
 * row that wraps), and a place does not depend on where the card is now.
 */
function placesOf(card, cards, win) {
  const list = card.parentNode
  const next = card.nextSibling
  const others = cards.filter((c) => c !== card)
  const at = (before) => {
    place(list, card, before)
    return box(card)
  }
  const focused = card.ownerDocument.activeElement
  const y = win?.scrollY
  const places = [...others.map(at), at(others.at(-1)?.nextSibling ?? null)]
  place(list, card, next)
  // A page that was shorter for a moment has scrolled, and a browser that cannot move a node in
  // place has dropped the focus in it.
  if (win?.scrollY !== y) win.scrollTo(0, y)
  if (card.ownerDocument.activeElement !== focused) focused?.focus?.({ preventScroll: true })
  return places
}

/**
 * Which of `places` a card at place `now` should take, held by its point `grab` (how far across it,
 * and how far down) with the pointer at `p`: the one whose own such point is nearest. Another has to
 * be nearer by more than a hand trembles, or two would trade back and forth on the line between them.
 */
export function nearestPlace(places, now, p, grab) {
  const far = (at) => Math.hypot(at.x + grab.across * at.w - p.x, at.y + grab.y - p.y)
  return places.reduce((best, at, i) => (far(at) < far(places[best]) - DRAG_PX ? i : best), now)
}

/**
 * Drags the cards on screen. The view keeps the order and draws it; this follows the pointer:
 * `begin(id)` when a card lifts, `move(ids)` each time it should take another place, `end(commit)`
 * when it is dropped (`true`) or the drag is called off (`false`: Escape, a lost pointer, the
 * window losing focus). `sync()` runs after every draw, which puts the lifted card back under the
 * pointer (a draw rewrites its attributes).
 */
export function createCardDrag({
  root,
  doc = root.ownerDocument,
  win = globalThis.window,
  canDrag = () => true,
  begin = () => {},
  move = () => {},
  end = () => {},
  later = setTimeout,
  frame = null,
  motion = () => false
}) {
  /** A press that may become a drag: { id, pointerId, touch, x, y, token }. */
  let press = null
  /** The drag: { id, pointerId, grab: {across, y}, x, y, offset: {x, y}, places }. */
  let drag = null
  /** A drag just ended: the click its release makes must not open or fold the card. */
  let swallow = false
  let scrolling = false

  const cardOf = (id) => cardsIn(root).find((c) => cardId(c) === id) ?? null
  /** The list the cards are in. */
  const grid = () => cardsIn(root)[0]?.parentNode ?? null

  /** The pointer in the list's coordinates (the page may have scrolled since it moved). */
  function local(x, y) {
    const r = rectOf(grid())
    return { x: x - r.left, y: y - r.top }
  }

  /** Puts the lifted card under the pointer, wherever the layout has its place now. It stays
   *  within the list: past its edge it would widen the page, or lengthen it as it scrolls. */
  function follow() {
    if (!drag) return
    const card = cardOf(drag.id)
    if (!card) return
    const p = local(drag.x, drag.y)
    const home = box(card)
    const g = box(grid() ?? card)
    const within = (value, size, room) => (room > 0 ? Math.max(0, Math.min(Math.max(0, room - size), value)) : value)
    const x = within(p.x - drag.grab.across * home.w, home.w, g.w)
    const y = within(p.y - drag.grab.y, home.h, g.h)
    drag.offset = { x: x - home.x, y: y - home.y }
    card.style.setProperty('transform', `translate(${drag.offset.x}px, ${drag.offset.y}px)`)
  }

  /** Moves the lifted card to the place nearest to where it is held, if that is another one. */
  function track() {
    if (!drag || !cardOf(drag.id)) return
    const ids = cardsIn(root).map(cardId)
    const now = ids.indexOf(drag.id)
    const to = nearestPlace(drag.places, now, local(drag.x, drag.y), drag.grab)
    if (to !== now) move(moved(ids, drag.id, to))
    follow()
  }

  function start(id, pointerId, x, y) {
    const card = cardOf(id)
    if (!card) return
    const home = box(card)
    const p = local(press.x, press.y)
    drag = { id, pointerId, grab: { across: home.w > 0 ? (p.x - home.x) / home.w : 0, y: p.y - home.y }, x, y, offset: { x: 0, y: 0 }, places: [] }
    press = null
    try {
      // The root, which no draw moves: a card that changes place could lose the capture.
      root.setPointerCapture?.(pointerId)
    } catch {
      // Not capturable (the pointer is already gone): moves still bubble from where it is.
    }
    root.dataset.reordering = ''
    begin(id)
    follow()
  }

  function finish(commit) {
    if (!drag) {
      press = null
      return
    }
    const { id, pointerId, offset } = drag
    // Where the card is on screen now: its place in the layout, and the pointer's offset from it.
    const lifted = cardOf(id)
    const from = lifted ? box(lifted) : null
    drag = null
    scrolling = false
    // Until the next press: the click the release makes is the only one in between.
    swallow = true
    delete root.dataset.reordering
    try {
      root.releasePointerCapture?.(pointerId)
    } catch {
      // Released already.
    }
    end(commit)
    // The draw just took the card's transform away and put it in its place: dropped, the one it
    // took; called off, the one it had. It settles there from where it was on screen.
    const card = cardOf(id)
    const to = card ? box(card) : null
    const dx = from && to ? from.x + offset.x - to.x : 0
    const dy = from && to ? from.y + offset.y - to.y : 0
    if (card && typeof card.animate === 'function' && motion() && (dx !== 0 || dy !== 0)) {
      card.animate([{ transform: `translate(${dx}px, ${dy}px)`, zIndex: 1 }, { transform: 'none', zIndex: 1 }], {
        duration: DROP_MS,
        easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)'
      })
    }
  }

  /** The frame time edgeScroll last ran at, for a step that follows time rather than frames. */
  let scrolledAt = null

  /** Near the top or bottom of the panel, a dragged card scrolls it, faster the closer it is.
   *  `at` is the frame's time; the first step, from a pointer move, has none. */
  function edgeScroll(at) {
    if (!drag || typeof frame !== 'function' || typeof win?.scrollBy !== 'function') {
      scrolling = false
      scrolledAt = null
      return
    }
    const elapsed = Number.isFinite(at) && scrolledAt !== null ? Math.max(0, Math.min(50, at - scrolledAt)) : 16.7
    scrolledAt = Number.isFinite(at) ? at : null
    const most = SCROLL_PX_PER_MS * elapsed
    const height = num(win.innerHeight)
    const topEdge = rectOf(root.querySelector('.fm-top')).bottom + EDGE_PX
    const bottomEdge = height - EDGE_PX
    let by = 0
    if (drag.y < topEdge) by = -Math.ceil(Math.min(1, (topEdge - drag.y) / EDGE_PX) * most)
    else if (height > 0 && drag.y > bottomEdge) by = Math.ceil(Math.min(1, (drag.y - bottomEdge) / EDGE_PX) * most)
    if (by === 0) {
      scrolling = false
      scrolledAt = null
      return
    }
    const before = win.scrollY
    win.scrollBy({ top: by, behavior: 'instant' })
    if (win.scrollY === before) {
      // At the end already.
      scrolling = false
      scrolledAt = null
      return
    }
    track()
    frame(edgeScroll)
  }

  function onPointerDown(event) {
    swallow = false
    if (drag || !event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey) return
    const card = event.target instanceof Element ? event.target.closest('[data-grip]')?.closest('[data-move]') : null
    if (!card || !root.contains(card) || !canDrag()) return
    const touch = event.pointerType === 'touch'
    const token = {}
    press = { id: cardId(card), pointerId: event.pointerId, touch, x: event.clientX, y: event.clientY, token }
    if (touch) {
      later(() => {
        if (press?.token === token && canDrag()) start(press.id, press.pointerId, press.x, press.y)
      }, TOUCH_HOLD_MS)
    }
  }

  function onPointerMove(event) {
    // A mouse moving with no button held: the release was missed (it happened outside the panel).
    const released = event.pointerType === 'mouse' && event.buttons === 0
    if (drag) {
      if (event.pointerId !== drag.pointerId) return
      if (released) {
        finish(true)
        return
      }
      drag.x = event.clientX
      drag.y = event.clientY
      track()
      if (!scrolling) {
        scrolling = true
        edgeScroll()
      }
      return
    }
    if (!press || event.pointerId !== press.pointerId) return
    if (released) {
      press = null
      return
    }
    const far = Math.hypot(event.clientX - press.x, event.clientY - press.y)
    if (press.touch) {
      // Moved before the hold: a swipe, which scrolls.
      if (far > TOUCH_SLOP_PX) press = null
      return
    }
    if (far >= DRAG_PX) {
      if (!canDrag()) {
        press = null
        return
      }
      start(press.id, press.pointerId, event.clientX, event.clientY)
      track()
    }
  }

  function onPointerUp(event) {
    if (drag && event.pointerId === drag.pointerId) finish(true)
    else if (press && event.pointerId === press.pointerId) press = null
  }

  function onPointerCancel(event) {
    if (drag && event.pointerId === drag.pointerId) finish(false)
    else if (press && event.pointerId === press.pointerId) press = null
  }

  /** A lifted card holds the page still under a finger: the move is the card's, not a scroll. */
  function onTouchMove(event) {
    if (drag) event.preventDefault?.()
  }

  /** A long press is a right-click on some touch screens: not while it lifts a card. */
  function onContextMenu(event) {
    if (drag || swallow || press?.touch) event.preventDefault?.()
  }

  function onDragStart(event) {
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('[data-grip]')) event.preventDefault?.()
  }

  const onBlur = () => finish(false)
  const onScroll = () => {
    if (drag) track()
  }

  root.addEventListener('pointerdown', onPointerDown)
  root.addEventListener('contextmenu', onContextMenu)
  root.addEventListener('dragstart', onDragStart)
  doc.addEventListener('pointermove', onPointerMove)
  doc.addEventListener('pointerup', onPointerUp)
  doc.addEventListener('pointercancel', onPointerCancel)
  doc.addEventListener('touchmove', onTouchMove, { passive: false })
  win?.addEventListener?.('blur', onBlur)
  win?.addEventListener?.('scroll', onScroll, { passive: true })

  return {
    /** The id of the lifted card, or null. */
    dragging: () => drag?.id ?? null,
    /** After a draw: the lifted card back under the pointer and its places measured again (a card
     *  may be taller, or gone), or the drag called off when its card is gone (the machine left the
     *  fleet, or the screen changed). */
    sync() {
      if (!drag) return
      const card = cardOf(drag.id)
      if (!card) {
        finish(false)
        return
      }
      drag.places = placesOf(card, cardsIn(root), win)
      follow()
    },
    /** True for the click a drag's release makes (or a release after Escape called the drag off),
     *  which must not open or fold the card. A click from the keyboard (`detail` 0) is never one. */
    consumeClick(event) {
      if (!swallow || event?.detail === 0) return false
      swallow = false
      return true
    },
    /** Escape: calls a drag off. True when there was one. */
    cancel() {
      if (!drag) return false
      finish(false)
      return true
    },
    dispose() {
      press = null
      if (drag) finish(false)
      root.removeEventListener('pointerdown', onPointerDown)
      root.removeEventListener('contextmenu', onContextMenu)
      root.removeEventListener('dragstart', onDragStart)
      doc.removeEventListener('pointermove', onPointerMove)
      doc.removeEventListener('pointerup', onPointerUp)
      doc.removeEventListener('pointercancel', onPointerCancel)
      doc.removeEventListener('touchmove', onTouchMove)
      win?.removeEventListener?.('blur', onBlur)
      win?.removeEventListener?.('scroll', onScroll)
    }
  }
}
