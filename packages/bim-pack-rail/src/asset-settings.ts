import { z } from "zod";
import { RAIL_PARAM } from "./ids";

// Authoring supplies defaults. Imported design properties must stand on
// their own, since a bounding box cannot establish a frog ratio or voltage.
export const turnoutDetails = z.object({
  turnoutType: z.enum(["simple", "crossover", "diamond", "slip"]),
  hand: z.enum(["left", "right", "symmetrical"]),
  frogRatio: z.string().trim().min(1).max(24),
  divergingRadiusMm: z.number().finite().min(100_000).max(10_000_000),
  lengthMm: z.number().finite().min(5000).max(200_000),
  switchBladeLengthMm: z.number().finite().positive().optional(),
  maxDivergingSpeedKmh: z.number().finite().positive().optional(),
});
export const mastDetails = z.object({
  structureType: z.enum(["single_mast", "twin_cantilever", "portal", "headspan", "bridge_mount"]),
  voltageKv: z.number().finite().positive(),
  mastHeightMm: z.number().finite().min(4000).max(15_000),
  cantileverArmMm: z.number().finite().positive().optional(),
  foundationType: z.enum(["piled", "pad", "bridge_anchor"]),
});
export const signalDetails = z.object({
  aspectOrModel: z.string().trim().min(1).max(80).optional(),
});

const identity = z.object({
  assetId: z.string().trim().min(1).max(120).optional(),
  uniclassCode: z.string().trim().min(1).max(60).optional(),
});

type Details = typeof turnoutDetails | typeof mastDetails | typeof signalDetails | typeof identity;

export function assetParameters<S extends Details>(schema: S, input: z.infer<S>): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  for (const key of Object.keys(schema.shape)) {
    const value: unknown = Reflect.get(input, key);
    if (typeof value === "number" || typeof value === "string") values[RAIL_PARAM[key as keyof typeof RAIL_PARAM]] = value;
  }
  return values;
}

function read<S extends Details>(schema: S, props: Readonly<Record<string, unknown>>) {
  const entries = Object.keys(schema.shape).flatMap(key => {
    const name = RAIL_PARAM[key as keyof typeof RAIL_PARAM];
    return name in props ? [[key, props[name]]] : [];
  });
  if (!entries.length) return undefined;
  const parsed = schema.safeParse(Object.fromEntries(entries));
  return parsed.success ? parsed.data as z.infer<S> : null;
}

export function readAsset<S extends Exclude<Details, typeof identity>>(schema: S, props: Readonly<Record<string, unknown>> = {}) {
  const details = read(schema, props);
  const meta = read(identity, props);
  if (details === null || meta === null) return null;
  return {
    details, meta,
    values: { ...(details ? assetParameters(schema, details) : {}), ...(meta ? assetParameters(identity, meta) : {}) },
  };
}
