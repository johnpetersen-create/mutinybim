import {
  createPolicyContext,
  createUnavailablePolicyContext,
  designLimitSchema,
  lookupTableSchema,
  type DesignLimit,
  type LookupTable,
  type PolicyContext,
  type PolicyInvalidLookupTable,
} from '@permitzip/bim-kernel/policy'
import type { EditorDataHost } from '@permitzip/bim-editor-host'

type LibraryPort = EditorDataHost['firmLibrary']

interface ScopedTables {
  readonly tables: readonly LookupTable[]
  readonly invalid: readonly PolicyInvalidLookupTable[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function listLookupTables(port: NonNullable<LibraryPort>, scope: string, layer: 'firm' | 'project', projectId: string | null): Promise<ScopedTables> {
  const res = await port.listOfType({ scope, type: 'lookup_table' })
  if (!res.ok) throw new Error(`the library answered ${res.status}`)
  const body: unknown = await res.json()
  const items = isRecord(body) && Array.isArray(body.items) ? (body.items as unknown[]) : null
  if (!items) throw new Error('the library sent no item list')
  const tables: LookupTable[] = []
  const invalid: PolicyInvalidLookupTable[] = []
  for (const rawItem of items) {
    if (!isRecord(rawItem) || rawItem.deprecated === true) continue
    if (typeof rawItem.invalidReason === 'string' && rawItem.invalidReason.length > 0) {
      invalid.push({
        ...(typeof rawItem.slot === 'string' && rawItem.slot ? { slot: rawItem.slot } : {}),
        ...(typeof rawItem.id === 'string' && rawItem.id ? { id: rawItem.id } : {}),
        layer,
        reason: rawItem.invalidReason,
      })
      continue
    }
    let candidate: unknown = rawItem.table
    if (candidate === undefined && typeof rawItem.id === 'string' && typeof rawItem.revision === 'number' && port.get) {
      const got = await port.get({ id: rawItem.id, revision: rawItem.revision, ...(projectId ? { projectId } : {}) })
      if (got.ok) {
        const gotBody: unknown = await got.json()
        const stored = isRecord(gotBody) && isRecord(gotBody.item) && isRecord(gotBody.item.body) ? gotBody.item.body : null
        if (stored) {
          candidate = {
            id: typeof stored.key === 'string' ? stored.key : rawItem.id,
            slot: stored.slot,
            name: stored.name,
            columns: stored.columns,
            rows: stored.rows,
            citation: stored.citation,
            ...(stored.stages ? { stages: stored.stages } : {}),
          }
        }
      }
    }
    const parsed = lookupTableSchema.safeParse(candidate)
    if (parsed.success) {
      tables.push(parsed.data)
    } else {
      const slot =
        typeof rawItem.slot === 'string' && rawItem.slot
          ? rawItem.slot
          : isRecord(candidate) && typeof candidate.slot === 'string' && candidate.slot
            ? candidate.slot
            : undefined
      invalid.push({
        ...(slot ? { slot } : {}),
        ...(typeof rawItem.id === 'string' && rawItem.id ? { id: rawItem.id } : {}),
        layer,
        reason: parsed.error.issues.map((i) => `${i.path.join('.') || 'table'}: ${i.message}`).join('; '),
      })
    }
  }
  return { tables, invalid }
}

async function listDesignLimits(port: NonNullable<LibraryPort>, scope: string, projectId: string | null): Promise<readonly DesignLimit[]> {
  const res = await port.listOfType({ scope, type: 'design_limit' })
  if (!res.ok) throw new Error(`the library answered ${res.status}`)
  const body: unknown = await res.json()
  const items = isRecord(body) && Array.isArray(body.items) ? (body.items as unknown[]) : null
  if (!items) throw new Error('the library sent no item list')
  const out: DesignLimit[] = []
  for (const rawItem of items) {
    if (!isRecord(rawItem) || rawItem.deprecated === true) continue
    let candidate: unknown = rawItem.limit
    if (candidate === undefined && typeof rawItem.id === 'string' && typeof rawItem.revision === 'number' && port.get) {
      const got = await port.get({ id: rawItem.id, revision: rawItem.revision, ...(projectId ? { projectId } : {}) })
      if (got.ok) {
        const gotBody: unknown = await got.json()
        const stored = isRecord(gotBody) && isRecord(gotBody.item) && isRecord(gotBody.item.body) ? gotBody.item.body : null
        if (stored) {
          candidate = {
            id: typeof stored.key === 'string' ? stored.key : rawItem.id,
            label: stored.label,
            quantity: stored.quantity,
            unit: stored.unit,
            appliesTo: stored.appliesTo,
            band: stored.band,
            severity: stored.severity,
            citation: stored.citation,
            ...(stored.stages ? { stages: stored.stages } : {}),
            ...(stored.setBy ? { setBy: stored.setBy } : {}),
          }
        }
      }
    }
    const parsed = designLimitSchema.safeParse(candidate)
    if (parsed.success) out.push(parsed.data)
  }
  return out
}

/**
 * Load one project/model-scoped `PolicyContext` snapshot from the host's
 * `firmLibrary` port for Inspector, schedules, route checks, and Coordination.
 *
 * When the library port is absent or fails to load, returns an explicit
 * `unavailable` snapshot instead of pretending the library is empty.
 */
export async function loadPolicyContextFrom(
  port: LibraryPort,
  projectId: string | null,
  modelId: string | null,
): Promise<PolicyContext> {
  const scopeKey = projectId ? `project:${projectId}` : modelId ? `model:${modelId}` : 'firm'
  if (!port) {
    return createUnavailablePolicyContext({
      scopeKey,
      projectId,
      modelId,
      reason: 'The firm library service is not connected in this host.',
    })
  }
  try {
    const projectScope = projectId ? `project:${projectId}` : null
    const [firmTables, projectTables, firmLimits, projectLimits] = await Promise.all([
      listLookupTables(port, 'firm', 'firm', projectId),
      projectScope ? listLookupTables(port, projectScope, 'project', projectId) : Promise.resolve<ScopedTables>({ tables: [], invalid: [] }),
      listDesignLimits(port, 'firm', projectId),
      projectScope ? listDesignLimits(port, projectScope, projectId) : Promise.resolve<readonly DesignLimit[]>([]),
    ])
    const invalidLookupTables = [...projectTables.invalid, ...firmTables.invalid]
    return createPolicyContext({
      scopeKey,
      projectId,
      modelId,
      availability: 'ready',
      lookupTables: {
        ...(projectTables.tables.length > 0 ? { project: projectTables.tables } : {}),
        ...(firmTables.tables.length > 0 ? { firm: firmTables.tables } : {}),
      },
      ...(invalidLookupTables.length > 0 ? { invalidLookupTables } : {}),
      designLimits: {
        ...(projectLimits.length > 0 ? { project: projectLimits } : {}),
        ...(firmLimits.length > 0 ? { firm: firmLimits } : {}),
      },
    })
  } catch (err) {
    return createUnavailablePolicyContext({
      scopeKey,
      projectId,
      modelId,
      reason: `Could not load the firm/project policy library: ${err instanceof Error ? err.message : String(err)}`,
    })
  }
}
