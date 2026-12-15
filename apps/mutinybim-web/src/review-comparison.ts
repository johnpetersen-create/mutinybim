import type { ModelState } from '@permitzip/bim-kernel'
import type { PublishedComparison, PublishedPartChange } from '@permitzip/bim-editor/editor/proposals/published-comparison'

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid comparison')
  return value as Record<string, unknown>
}
function label(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\p{Cc}\p{Cf}]/u.test(value)) throw Error('Invalid comparison text')
  return value.trim()
}
function id(value: unknown): string {
  const result = label(value, 160)
  if (!/^[a-zA-Z0-9_:@.-]+$/.test(result) || ['__proto__', 'constructor', 'prototype'].includes(result)) throw Error('Invalid comparison reference')
  return result
}
function finite(value: unknown, limit = 1e8): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) throw Error('Invalid comparison coordinate')
  return value
}
/** Reconstruct the published allowlist on both server and browser. Never spread
 * provider elements, metadata, URLs, type catalogs, commands or private notes. */
export function parseReviewComparison(value: unknown): PublishedComparison {
  const body = record(value)
  if (!Array.isArray(body.changes) || !body.changes.length || body.changes.length > 32) throw Error('Invalid comparison changes')
  const ids = new Set<string>()
  const changes = body.changes.map((value): PublishedPartChange => {
    const change = record(value), after = record(change.after), position = record(after.position)
    const key = id(change.id)
    if (ids.has(key) || after.kind !== 'part') throw Error('Invalid comparison part')
    ids.add(key)
    const partition = after.partition === undefined ? undefined : record(after.partition)
    const source = record(after.values), values: Record<string, string | number | boolean> = {}
    if (Object.keys(source).length > 24) throw Error('Too many published parameters')
    for (const [key, value] of Object.entries(source)) {
      id(key)
      if (typeof value === 'string') values[key] = label(value, 300)
      else if (typeof value === 'number') values[key] = finite(value)
      else if (typeof value === 'boolean') values[key] = value
      else throw Error('Invalid published parameter')
    }
    return { id: key, label: label(change.label, 160), rationale: label(change.rationale, 1000), after: {
      kind: 'part', typeId: id(after.typeId), levelId: id(after.levelId),
      position: { x: finite(position.x), y: finite(position.y) }, offsetMm: finite(after.offsetMm),
      rotationDeg: finite(after.rotationDeg, 3600), mark: label(after.mark, 160), values,
      ...(partition === undefined ? {} : { partition: { level: label(partition.level, 160), zone: label(partition.zone, 160),
        discipline: id(partition.discipline) as NonNullable<PublishedPartChange['after']['partition']>['discipline'] } }),
      ...(after.phaseCreated === undefined ? {} : { phaseCreated: id(after.phaseCreated) }),
    } }
  })
  return { title: label(body.title, 160), summary: label(body.summary, 2000), changes }
}

/** Check before transport: a published identifier cannot reveal a private type
 * or context catalog that the recipient's ordinary model does not contain. */
export function comparisonContextAvailable(comparison: PublishedComparison, model: ModelState): boolean {
  return comparison.changes.every(change => {
    const current = model.elements[change.id], part = change.after
    const type = model.elements[part.typeId], level = model.elements[part.levelId]
    const phase = part.phaseCreated ? model.elements[part.phaseCreated] : undefined
    return ![current, type, level, phase].some(item => item && 'deleted' in item && item.deleted === true) &&
      (!current ? !!part.partition : current.kind === 'part') && type?.kind === 'part_type' && level?.kind === 'level' &&
      (!part.phaseCreated || (phase?.kind === 'organization' && phase.entry.type === 'phase'))
  })
}
