import { z } from 'zod'
import type { ThermalAirflowBasis } from '@permitzip/bim-pack-thermal'

/** A solved number. Null or absent: the solver did not report it, so its space is left out rather than filled in. */
const load = z.number().nullish()

const airflowBasisSchema: z.ZodType<ThermalAirflowBasis> = z.looseObject({
  governedBy: z.enum(['cooling', 'heating', 'ventilation']),
  roomCoolingSensibleW: z.number(),
  roomHeatingW: z.number(),
  coolingM3PerS: z.number(),
  heatingM3PerS: z.number(),
  ventilationM3PerS: z.number(),
  coolingSupplyDeltaTC: z.number(),
  heatingSupplyDeltaTC: z.number(),
  coolingSupplyTempC: z.number(),
  heatingSupplyTempC: z.number(),
})

/** What the panel reads from `POST /api/thermal/run`. */
export const loadRunSchema = z.looseObject({
  ok: z.boolean().optional(),
  mode: z.string().optional(),
  engineVersion: z.string().optional(),
  counts: z.looseObject({ zones: z.number().optional(), surfaces: z.number().optional(), designDays: z.number().optional() }).optional(),
  result: z.looseObject({
    status: z.string().optional(),
    engineVersion: z.string().optional(),
    durationMs: z.number().optional(),
    spaces: z.array(z.looseObject({
      spaceId: z.string(),
      coolingSensibleW: load,
      coolingLatentW: load,
      coolingTotalW: load,
      heatingTotalW: load,
      supplyAirflowM3PerS: load,
      outdoorAirM3PerS: load,
      airflowBasis: airflowBasisSchema.optional(),
      loadBasis: z.string().optional(),
    })).optional(),
  }).optional(),
})

/** Whether the solver gave a load a space can use. */
export const solved = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
