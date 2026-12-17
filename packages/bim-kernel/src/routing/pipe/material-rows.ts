import { rawRegistryWords } from "../../ids";
import { defineExtensionPoint } from "../../packs/contract";
import { activePackSet } from "../../packs/scope";
import { PIPE_MATERIALS, type PipeMaterial, type RunSize } from "../types";

/**
 * Pipe materials beyond the kernel's twelve (FOUNDATION-COVERAGE §2.5: a storm
 * pack's reinforced concrete). A pack contributes a row with its own id and
 * the built-in material the kernel's tables treat it as (`fallback`: sizes,
 * specs, fittings, hydraulics and every older reader). A pipe size then
 * stores both: `material` is the fallback and `materialId` the pack row, so a
 * peer without the pack still reads a pipe, and the pack's own calcs (a
 * Manning n) read the row.
 */
export interface PipeMaterialRow {
  /** `<pack>.<name>`; built-in rows are the bare `PIPE_MATERIALS`. */
  readonly id: string;
  readonly label: string;
  /** Short trade abbreviation used in pipe tags and schedules (e.g. `"C"` for copper, `"CI"` for cast iron, `"CS"` for black steel). */
  readonly code?: string;
  /** For materials sold without separate product rows, nominal inch sizes with a DN designation. */
  readonly dnSizesIn?: readonly number[];
  /** What the kernel's own tables use for it. */
  readonly fallback: PipeMaterial;
  readonly description?: string;
}

/** Built-in short trade codes for the twelve kernel pipe materials. */
export const BUILTIN_PIPE_MATERIAL_CODES: Readonly<Record<PipeMaterial, string>> = {
  copper: "C",
  pex: "PEX",
  cpvc: "CPVC",
  cast_iron: "CI",
  pvc: "PVC",
  abs: "ABS",
  steel: "CS",
  black_steel: "CS",
  galvanized: "GALV",
  pp_r: "PP",
  csst: "CSST",
  pe: "HDPE",
};

/** Fallback uppercase short code for custom/pack pipe materials that omit an explicit `code`. */
function fallbackPipeMaterialCode(id: string): string {
  const bare = id.includes(".") ? id.slice(id.indexOf(".") + 1) : id;
  const cleaned = bare.replace(/[^a-z0-9]/gi, "").toUpperCase();
  if (!cleaned) return "";
  return cleaned.length <= 4 ? cleaned : cleaned.slice(0, 4);
}

export const PIPE_MATERIAL_POINT = defineExtensionPoint<PipeMaterialRow>({
  id: "kernel.pipe_material",
  version: 1,
  label: "Pipe materials",
  idOf: (row) => row.id,
  builtins: () => PIPE_MATERIALS.map((m) => ({ id: m, label: rawRegistryWords(m), code: BUILTIN_PIPE_MATERIAL_CODES[m], fallback: m })),
});

/** The row of the pack set in force with this id, or null. */
export function pipeMaterialRow(id: string): PipeMaterialRow | null {
  const set = activePackSet();
  const rows = set.memo("kernel.pipe_material.rows", () => new Map(set.items(PIPE_MATERIAL_POINT).map((r) => [r.id, r])));
  return rows.get(id) ?? null;
}

/** Short trade abbreviation for a pipe size's material (`"C"`, `"PEX"`, `"CI"`, `"PVC"`, or pack `code`). */
export function pipeMaterialShortCode(size: Extract<RunSize, { shape: "pipe" }>): string {
  const id = size.materialId ?? size.material;
  const row = pipeMaterialRow(id);
  return row?.code?.trim() || (size.materialId === undefined ? BUILTIN_PIPE_MATERIAL_CODES[size.material] : fallbackPipeMaterialCode(id));
}

/** A pipe size's material as readers take it: the pack row's id and label when the size names one (kept even when this host lacks the pack), else the built-in material. */
export function pipeMaterialOf(size: Extract<RunSize, { shape: "pipe" }>): { readonly id: string; readonly label: string; readonly fallback: PipeMaterial; readonly known: boolean } {
  const id = size.materialId ?? size.material;
  const row = pipeMaterialRow(id);
  return { id, label: row?.label ?? rawRegistryWords(id), fallback: size.material, known: row !== null };
}
