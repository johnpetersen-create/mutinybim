// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod'
import {
  CARBON_DECLARED_UNITS,
  CARBON_MODULES,
  type CarbonFactor,
  type CarbonFactorSourceDef,
} from '@permitzip/bim-kernel'
import type { EditorCarbonSourcePort } from '@permitzip/bim-editor-host'

/** Session-only summary of a readable carbon factor source (never stored in the model). */
export interface CarbonFactorSourceSummary {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly illustrative: boolean
  readonly note?: string
}

const summarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  illustrative: z.boolean().optional(),
  note: z.string().optional(),
})

const factorSchema = z.object({
  id: z.string().min(1),
  materialId: z.string().min(1),
  module: z.enum(CARBON_MODULES).optional(),
  kgCo2ePerUnit: z.number().finite().nonnegative(),
  biogenicKgCo2ePerUnit: z.number().finite().optional(),
  moduleDKgCo2ePerUnit: z.number().finite().optional(),
  declaredUnit: z.enum(CARBON_DECLARED_UNITS),
  source: z.string().min(1),
  sourceVersion: z.string().min(1),
})

const listReplySchema = z.object({
  sources: z.array(summarySchema),
})

const readReplySchema = z.object({
  source: summarySchema.extend({
    factors: z.array(factorSchema),
  }),
})

export interface CarbonSourcesApi {
  list(projectId: string | null): Promise<{ readonly sources: readonly CarbonFactorSourceSummary[] }>
  read(id: string, projectId: string | null): Promise<CarbonFactorSourceDef>
}

async function request<S extends z.ZodType>(
  schema: S,
  what: string,
  send: () => Promise<{ readonly ok: boolean; readonly status: number; text(): Promise<string> }>,
): Promise<z.infer<S>> {
  const res = await send()
  const raw = await res.text()
  let body: unknown = null
  if (raw.trim().length > 0) {
    try {
      body = JSON.parse(raw)
    } catch {
      throw new Error(`Invalid response from carbon factor source (HTTP ${res.status}).`)
    }
  }
  if (!res.ok) {
    const msg =
      typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
        ? body.error
        : `Carbon factor source request failed (HTTP ${res.status}).`
    throw new Error(msg)
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new Error(`${what} could not be read.`)
  return parsed.data
}

/** Reader for an optional `EditorCarbonSourcePort`. When absent, returns an empty list cleanly. */
export function carbonSourcesApiFrom(port: EditorCarbonSourcePort | undefined): CarbonSourcesApi {
  if (!port) {
    return {
      list: async () => ({ sources: [] }),
      read: async () => {
        throw new Error('No embodied carbon factor source service is connected.')
      },
    }
  }
  return {
    async list(projectId) {
      const data = await request(listReplySchema, 'Carbon factor source list', () => port.list({ projectId }))
      return {
        sources: data.sources.map((s) => ({
          id: s.id,
          name: s.name,
          version: s.version,
          illustrative: s.illustrative === true,
          ...(s.note !== undefined ? { note: s.note } : {}),
        })),
      }
    },
    async read(id, projectId) {
      const data = await request(readReplySchema, 'Carbon factor source', () => port.read({ id, projectId }))
      const s = data.source
      const factors: readonly CarbonFactor[] = s.factors.map((f) => ({
        id: f.id,
        materialId: f.materialId,
        ...(f.module !== undefined ? { module: f.module } : {}),
        kgCo2ePerUnit: f.kgCo2ePerUnit,
        ...(f.biogenicKgCo2ePerUnit !== undefined ? { biogenicKgCo2ePerUnit: f.biogenicKgCo2ePerUnit } : {}),
        ...(f.moduleDKgCo2ePerUnit !== undefined ? { moduleDKgCo2ePerUnit: f.moduleDKgCo2ePerUnit } : {}),
        declaredUnit: f.declaredUnit,
        source: f.source,
        sourceVersion: f.sourceVersion,
      }))
      return {
        id: s.id,
        name: s.name,
        version: s.version,
        illustrative: s.illustrative === true,
        ...(s.note !== undefined ? { note: s.note } : {}),
        factors: () => factors,
      }
    },
  }
}
