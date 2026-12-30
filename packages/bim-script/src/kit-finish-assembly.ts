// SPDX-License-Identifier: Apache-2.0
/** `cost.finishAssembly` (#215): finish recipes worked out on the model's own faces, layers and openings. */
import { finishAssemblyTakeoff, type FinishAssemblyTakeoff, type FinishDriver, type FinishBuildUp } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * What the quantity comes from. `face`: a wall's net face (faces: 2 for both sides), or a floor's or ceiling's surface.
 * `layer`: the element's own layers of one material. `opening_edges`: lengths of the edges of a wall's openings, one
 * side. `outline`: a flat floor's or ceiling's edges, holes included. `each`: one for each element.
 */
export type FinishAssemblyDriver =
  | { readonly kind: "face"; readonly faces?: 1 | 2 }
  | { readonly kind: "layer"; readonly materialId: string; readonly thickness?: Measure }
  | { readonly kind: "opening_edges"; readonly edges: readonly ("head" | "jambs" | "sill")[] }
  | { readonly kind: "outline" }
  | { readonly kind: "each" };

export interface FinishAssemblyLine {
  /** Your id for what is bought. Lines and recipes with the same component are bought together, rounded up once. */
  readonly component: string;
  readonly name: string;
  readonly driver: FinishAssemblyDriver;
  /** How many times over: two coats, six screws for each. Default 1. */
  readonly times?: number;
  /** What one package covers: an area for a face or layer, a length for edges and outlines, a number for each. Left out, no packages are counted. */
  readonly covers?: Measure | number;
  /** What one package is, such as "50 lb bag". */
  readonly package?: string;
  /** Added to the installed quantity, such as units.of("ratio", 10, "%"). */
  readonly waste: Measure;
  /** Where the coverage and waste come from: a data sheet and its revision. Printed back, not looked up. */
  readonly source: string;
}
export interface FinishAssemblyRecipe {
  readonly id: string;
  /** Change it when you change the recipe. Every quantity carries it. */
  readonly revision: string;
  readonly lines: readonly FinishAssemblyLine[];
  /** The walls, floors or ceilings it goes on. */
  readonly elementIds: readonly string[];
}
export interface FinishAssemblySpec { readonly recipes: readonly FinishAssemblyRecipe[] }

const HELPER = "cost.finishAssembly";
const OPTIONS = knownOptionKeys<FinishAssemblySpec>({ recipes: true });
const RECIPE_OPTIONS = knownOptionKeys<FinishAssemblyRecipe>({ id: true, revision: true, lines: true, elementIds: true });
const LINE_OPTIONS = knownOptionKeys<FinishAssemblyLine>({ component: true, name: true, driver: true, times: true, covers: true, package: true, waste: true, source: true });
const DRIVER_OPTIONS = {
  face: knownOptionKeys<Extract<FinishAssemblyDriver, { kind: "face" }>>({ kind: true, faces: true }),
  layer: knownOptionKeys<Extract<FinishAssemblyDriver, { kind: "layer" }>>({ kind: true, materialId: true, thickness: true }),
  opening_edges: knownOptionKeys<Extract<FinishAssemblyDriver, { kind: "opening_edges" }>>({ kind: true, edges: true }),
  outline: knownOptionKeys<Extract<FinishAssemblyDriver, { kind: "outline" }>>({ kind: true }),
  each: knownOptionKeys<Extract<FinishAssemblyDriver, { kind: "each" }>>({ kind: true }),
};
const EDGES: ReadonlySet<string> = new Set(["head", "jambs", "sill"]);
const fail = (message: string): never => { throw new ScriptRunError(`${HELPER}: ${message}`); };
const text = (value: unknown, what: string): string => (typeof value === "string" && value.trim() ? value : fail(`${what} is missing.`));

function read(value: Measure | number | undefined, unit: "mm" | "m" | "m2" | "1", why: string): number {
  if (value === undefined || typeof value === "number") return fail(why);
  try {
    return measureIn(value, unit);
  } catch {
    return fail(why);
  }
}

/** Scripts can pass anything, so the list is checked before it is read. */
const isEdgeList = (edges: unknown): boolean => Array.isArray(edges) && edges.every((e: unknown) => typeof e === "string" && EDGES.has(e));

function driverOf(line: FinishAssemblyLine, what: string): FinishDriver {
  const d = line.driver;
  const options = d && Object.hasOwn(DRIVER_OPTIONS, d.kind) ? DRIVER_OPTIONS[d.kind] : fail(`${what}: driver.kind is "face", "layer", "opening_edges", "outline" or "each".`);
  assertKnownOptions(d, options, `${what} driver`);
  if (d.kind === "face" && d.faces !== undefined && d.faces !== 1 && d.faces !== 2) return fail(`${what}: faces is 1 or 2.`);
  if (d.kind === "layer") {
    return { kind: "layer", materialId: text(d.materialId, `${what}: materialId`), ...(d.thickness !== undefined ? { thicknessMm: read(d.thickness, "mm", `${what}: thickness must be a length.`) } : {}) };
  }
  if (d.kind === "opening_edges" && !isEdgeList(d.edges)) return fail(`${what}: edges is a list of "head", "jambs" and "sill".`);
  return d;
}

function coversOf(line: FinishAssemblyLine, driver: FinishDriver, what: string): number | undefined {
  if (line.covers === undefined) return undefined;
  if (driver.kind === "each") return typeof line.covers === "number" ? line.covers : fail(`${what}: covers is a number for this driver.`);
  return driver.kind === "face" || driver.kind === "layer"
    ? read(line.covers, "m2", `${what}: covers must be an area for this driver, such as units.of("area", 32, "ft2").`)
    : read(line.covers, "m", `${what}: covers must be a length for this driver, such as units.ft(10).`);
}

export function finishAssembly(ctx: ScriptContext, spec: FinishAssemblySpec): FinishAssemblyTakeoff {
  assertKnownOptions(spec, OPTIONS, HELPER);
  if (!Array.isArray(spec.recipes)) fail("give recipes, a list like [{ id, revision, lines, elementIds }].");
  const assignments = spec.recipes.map((r) => {
    assertKnownOptions(r, RECIPE_OPTIONS, `${HELPER} recipe`);
    const id = text(r.id, "a recipe's id"), revision = text(r.revision, `recipe ${r.id}: revision`);
    if (!Array.isArray(r.lines) || !Array.isArray(r.elementIds) || !r.elementIds.every((e) => typeof e === "string")) fail(`recipe ${id} needs lines and elementIds, each a list.`);
    const recipe: FinishBuildUp = {
      id, revision,
      lines: r.lines.map((line) => {
        const what = `recipe ${id}, ${line.component}`;
        assertKnownOptions(line, LINE_OPTIONS, `${HELPER} ${what}`);
        const driver = driverOf(line, what), covers = coversOf(line, driver, what);
        return {
          component: text(line.component, `recipe ${id}: a component id`), name: text(line.name, `${what}: name`), source: text(line.source, `${what}: source, where its coverage and waste come from,`), driver,
          wasteRatio: read(line.waste, "1", `${what}: give waste as a ratio, such as units.of("ratio", 10, "%").`),
          ...(line.times !== undefined ? { times: line.times } : {}), ...(covers !== undefined ? { coversPerPackage: covers } : {}), ...(line.package ? { packageName: line.package } : {}),
        };
      }),
    };
    return { recipe, elementIds: r.elementIds };
  });
  return onCompleteWorking(ctx, HELPER, (model) => {
    try {
      return finishAssemblyTakeoff(model.elements, assignments);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  });
}
