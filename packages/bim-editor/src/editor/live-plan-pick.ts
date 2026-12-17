import type { Vec2 } from '@permitzip/bim-kernel'

/** Small cursor jitter doesn't discard an explicitly reviewed stack. */
export function staysAtPick(a: Vec2, b: Vec2): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= 3
}

/** Tab starts at the currently highlighted candidate and wraps in both directions. */
export function nextPlanPick(ids: readonly string[], current: string | null, direction: 1 | -1): { id: string; index: number } | null {
  if (ids.length < 2) return null
  const at = current === null ? -1 : ids.indexOf(current)
  const index = at < 0 ? (direction === 1 ? 0 : ids.length - 1) : (at + ids.length + direction) % ids.length
  const id = ids[index]
  return id === undefined ? null : { id, index }
}
