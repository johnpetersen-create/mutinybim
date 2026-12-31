import { MAX_ELEMENT_IDS_PER_EDIT, lockOf, organizationOf, type Command, type ModelState } from '@permitzip/bim-kernel'

const CORE_LOCK_KINDS: ReadonlySet<string> = new Set(['wall', 'slab', 'room', 'column', 'beam', 'grid', 'opening'])

/** True when `elementId` is explicitly pinned/locked via either core element lock or organization `lockedElementIds`. */
export function isElementPinnedInModel(model: Pick<ModelState, 'elements'>, elementId: string): boolean {
  const el = model.elements[elementId]
  if (!el) return false
  if (lockOf(el) !== null) return true
  const org = organizationOf(model as ModelState)
  return org.lockedElementIds.has(el.id)
}

type BatchStep = Extract<Command, { type: 'batch_edits' }>['commands'][number]

/** `lock_elements` and `unlock_elements` take a limited number of ids each. */
function chunked(ids: readonly string[]): string[][] {
  return Array.from({ length: Math.ceil(ids.length / MAX_ELEMENT_IDS_PER_EDIT) }, (_, i) => ids.slice(i * MAX_ELEMENT_IDS_PER_EDIT, (i + 1) * MAX_ELEMENT_IDS_PER_EDIT))
}

/**
 * Resolve the kernel command to Pin/Lock (or Unpin/Unlock) one or more elements, toggling based on
 * whether every selected element is already pinned. Kinds in `CORE_LOCK_KINDS` are pinned with
 * `lock_elements` and all others with `set_element_locks`; unpinning clears whichever locks each element holds.
 * Several steps go as one batch, so they save and undo together.
 */
export function resolve3dPinCommands(
  model: Pick<ModelState, 'elements'>,
  elementIds: readonly string[],
): { readonly pinned: boolean; readonly nextLocked: boolean; readonly commands: readonly Command[]; readonly label: string } {
  const validIds = elementIds.filter((id) => model.elements[id] !== undefined)
  const pinned = validIds.length > 0 && validIds.every((id) => isElementPinnedInModel(model, id))
  const nextLocked = !pinned
  const steps: BatchStep[] = []
  if (nextLocked) {
    // What is already pinned keeps the lock it has.
    const unpinnedIds = validIds.filter((id) => !isElementPinnedInModel(model, id))
    const coreIds = unpinnedIds.filter((id) => CORE_LOCK_KINDS.has(model.elements[id]?.kind ?? ''))
    const otherIds = unpinnedIds.filter((id) => !CORE_LOCK_KINDS.has(model.elements[id]?.kind ?? ''))
    for (const elementIds of chunked(coreIds)) steps.push({ type: 'lock_elements', elementIds, state: 'existing', reason: 'Pinned by user' })
    if (otherIds.length > 0) steps.push({ type: 'set_element_locks', ids: otherIds, locked: true })
  } else {
    const { lockedElementIds } = organizationOf(model as ModelState)
    const organizationIds = validIds.filter((id) => lockedElementIds.has(id))
    const coreIds = validIds.filter((id) => lockOf(model.elements[id]) !== null)
    // First, because an element this holds refuses every change, its own unlock included.
    if (organizationIds.length > 0) steps.push({ type: 'set_element_locks', ids: organizationIds, locked: false })
    for (const elementIds of chunked(coreIds)) steps.push({ type: 'unlock_elements', elementIds })
  }
  const suffix = validIds.length > 1 ? ` (${validIds.length})` : ''
  const label = nextLocked ? `Pin / Lock${suffix}` : `Unpin / Unlock${suffix}`
  return { pinned, nextLocked, commands: steps.length > 1 ? [{ type: 'batch_edits', label, commands: steps }] : steps, label }
}
