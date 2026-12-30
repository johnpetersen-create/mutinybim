// SPDX-License-Identifier: Apache-2.0
/**
 * A finish recipe worked out on the model's own faces (#215): each line names what drives it (a net face, one of the
 * element's layers, the edges of its openings, its outline, or the element itself), what one package covers and the
 * waste. Installed quantity, waste and what to buy stay separate.
 *
 * Coverage, waste and product names are the caller's, with a source and a revision. A line with no coverage still gives
 * its installed quantity and no package count. Whatever can't be measured is listed, never counted as zero.
 */
import { isLiveElement } from "../store";
import { completeSum } from "../math/complete-sum";
import { slabIsSloped } from "../placement/slab-top";
import { measuredPlanRings } from "../placement/plan-rings";
import { ceilingSlope } from "../ceilings/read";
import { hostVoidsOf } from "../hosting/voids";
import { axisRectangle } from "../spaces/rectangle-coverage";
import type { BimElement, Vec2 } from "../types";
import { layerTakeoff } from "./layer-takeoff";
import { measureElement } from "./measure";
import { wholePackages } from "./whole-packages";

type Elements = Readonly<Record<string, BimElement>>;

export type FinishEdge = "head" | "jambs" | "sill";
export type FinishDriver =
  /** A wall's net face, or a floor's or ceiling's surface along its slope. `faces: 2` counts both sides of a wall. */
  | { readonly kind: "face"; readonly faces?: 1 | 2 }
  /** The element's own layers of this material. Two such layers count twice. */
  | { readonly kind: "layer"; readonly materialId: string; readonly thicknessMm?: number }
  /** The length of these edges of a wall's openings, for one face. A door on the floor has no sill. */
  | { readonly kind: "opening_edges"; readonly edges: readonly FinishEdge[] }
  /** A flat floor's or ceiling's outline, with the outlines of its holes. */
  | { readonly kind: "outline" }
  /** One for each element. */
  | { readonly kind: "each" };

export type FinishUnit = "m2" | "m" | "ea";

export interface FinishRecipeLine {
  /** What is bought. The same component in two recipes is bought once, together. */
  readonly component: string;
  readonly name: string;
  readonly driver: FinishDriver;
  /** How many times over: two coats, three screws. 1 when left out. */
  readonly times?: number;
  /** How much of the installed quantity one package covers, in the driver's unit (m², m or each). Absent: not known. */
  readonly coversPerPackage?: number;
  /** What one package is: "50 lb bag". */
  readonly packageName?: string;
  /** Added to the installed quantity: 0.1 is 10 %. */
  readonly wasteRatio: number;
  /** Where the coverage and waste come from. */
  readonly source: string;
}

export interface FinishBuildUp {
  readonly id: string;
  readonly revision: string;
  readonly lines: readonly FinishRecipeLine[];
}

export interface FinishAssignment { readonly recipe: FinishBuildUp; readonly elementIds: readonly string[] }

export type FinishNotMeasuredReason = "not_found" | "wrong_kind" | "no_area" | "no_such_layer" | "sloped" | "opening_shape" | "stepped_wall";

/** One recipe line on the elements it was given. */
export interface FinishLineQuantity {
  readonly recipeId: string;
  readonly revision: string;
  readonly component: string;
  readonly unit: FinishUnit;
  readonly installed: number;
  readonly elements: readonly { readonly elementId: string; readonly quantity: number }[];
}

/** What to buy of one component, over every recipe that uses it. */
export interface FinishPurchase {
  readonly component: string;
  readonly name: string;
  readonly unit: FinishUnit;
  readonly installed: number;
  readonly waste: number;
  /** Null: nobody stated what a package covers. */
  readonly packages: number | null;
  readonly packageName: string | null;
  readonly coversPerPackage: number | null;
  /** What the whole packages cover beyond the installed quantity and its waste. */
  readonly spare: number | null;
  readonly sources: readonly string[];
  /** Every recipe and revision behind it. */
  readonly recipes: readonly { readonly id: string; readonly revision: string }[];
}

export interface FinishAssemblyTakeoff {
  readonly lines: readonly FinishLineQuantity[];
  readonly purchases: readonly FinishPurchase[];
  readonly notMeasured: readonly { readonly recipeId: string; readonly component: string; readonly elementId: string; readonly reason: FinishNotMeasuredReason }[];
  readonly basis: readonly string[];
}

const BASIS: readonly string[] = [
  "A wall's face is one side between its base and top, less its openings. A floor's or ceiling's is its surface along the slope, less its holes.",
  "Edges of openings are lengths in the wall's face, for one side. Returns into the opening are not an area here.",
  "Waste is added to the installed quantity. Packages are rounded up once for everything that uses the component.",
  "Laps, joints, patterns, corners and cuts are not laid out.",
];

const UNIT: Readonly<Record<FinishDriver["kind"], FinishUnit>> = { face: "m2", layer: "m2", opening_edges: "m", outline: "m", each: "ea" };
/** Two edges nearer than this are the same edge, mm. */
const SAME_MM = 0.5;

function ringMm(ring: readonly Vec2[]): number {
  return ring.reduce((sum, p, i) => {
    const q = ring[(i + 1) % ring.length] ?? p;
    return sum + Math.hypot(q.x - p.x, q.y - p.y);
  }, 0);
}

function openingEdgesMm(elements: Elements, el: BimElement, edges: readonly FinishEdge[]): number | FinishNotMeasuredReason {
  if (el.kind !== "wall") return "wrong_kind";
  if (el.bodyProfile) return "stepped_wall";
  const boxes: NonNullable<ReturnType<typeof axisRectangle>>[] = [];
  for (const v of hostVoidsOf(elements, el.id)) {
    const box = axisRectangle(v.profile);
    if (!box) return "opening_shape";
    boxes.push(box);
  }
  if (!boxes.length) return 0;
  // Use the same developed length as the net wall face, including a curved path.
  const lengthM = measureElement(elements, el)?.values["qto.length"];
  if (lengthM === undefined || !Number.isFinite(lengthM) || lengthM <= 0) return "opening_shape";
  const length = lengthM * 1000;
  // Two openings that touch share an edge that isn't there.
  const touch = boxes.some((a, i) => boxes.slice(i + 1).some((b) => a.minX <= b.maxX + SAME_MM && b.minX <= a.maxX + SAME_MM && a.minY <= b.maxY + SAME_MM && b.minY <= a.maxY + SAME_MM));
  if (touch) return "opening_shape";
  return boxes.reduce((sum, b) => {
    const top = Math.min(b.maxY, el.height), bottom = Math.max(b.minY, 0);
    const start = Math.max(0, b.minX), end = Math.min(b.maxX, length);
    if (top <= bottom || end <= start) return sum;
    // A cut flush with the end has no jamb there, just as a door has no sill at the floor.
    const jambs = Number(start > SAME_MM) + Number(end < length - SAME_MM);
    return sum + (edges.includes("head") && top < el.height - SAME_MM ? end - start : 0)
      + (edges.includes("sill") && bottom > SAME_MM ? end - start : 0)
      + (edges.includes("jambs") ? jambs * (top - bottom) : 0);
  }, 0);
}

function quantityOf(elements: Elements, elementId: string, driver: FinishDriver): number | FinishNotMeasuredReason {
  const el = Object.hasOwn(elements, elementId) ? elements[elementId] : undefined;
  if (!isLiveElement(el)) return "not_found";
  switch (driver.kind) {
    case "each":
      return 1;
    case "face": {
      if (el.kind !== "wall" && el.kind !== "slab" && el.kind !== "ceiling") return "wrong_kind";
      if (driver.faces === 2 && el.kind !== "wall") return "wrong_kind";
      const values = measureElement(elements, el)?.values ?? {};
      const area = el.kind === "wall" ? values["qto.area_net"] : values["qto.area_surface"];
      return area === undefined || !Number.isFinite(area) ? "no_area" : area * (driver.faces ?? 1);
    }
    case "layer": {
      const { lines, notMeasured } = layerTakeoff(elements, { elementIds: [elementId] });
      const [missing] = notMeasured;
      if (missing) return missing.reason === "no_area" ? "no_area" : missing.reason === "not_layered" ? "wrong_kind" : "no_such_layer";
      const mine = lines.filter((l) => l.materialId === driver.materialId && (driver.thicknessMm === undefined || Math.abs(l.thicknessMm - driver.thicknessMm) <= 0.2));
      return mine.length ? mine.reduce((sum, l) => sum + l.areaM2, 0) : "no_such_layer";
    }
    case "opening_edges": {
      const mm = openingEdgesMm(elements, el, driver.edges);
      return typeof mm === "number" ? mm / 1000 : mm;
    }
    case "outline": {
      if (el.kind !== "slab" && el.kind !== "ceiling") return "wrong_kind";
      if (el.kind === "slab" ? slabIsSloped(el) : ceilingSlope(el) !== null) return "sloped";
      const plan = measuredPlanRings(el);
      return plan ? [plan.outline, ...(plan.holes ?? [])].reduce((sum, ring) => sum + ringMm(ring), 0) / 1000 : "no_area";
    }
  }
}

const said = (r: FinishBuildUp): string => `${r.id} ${r.revision}`;

function check(assignments: readonly FinishAssignment[]): void {
  if (assignments.length === 0) throw new RangeError("Give at least one recipe and the elements it goes on.");
  const revisions = new Map<string, string>();
  const byComponent = new Map<string, FinishRecipeLine>();
  const claimed = new Map<string, string>();
  for (const { recipe, elementIds } of assignments) {
    if (!recipe.id.trim() || !recipe.revision.trim()) throw new RangeError("Each recipe needs an id and a revision.");
    const known = revisions.get(recipe.id);
    if (known !== undefined && known !== recipe.revision) throw new RangeError(`Recipe ${recipe.id} is here in two revisions, ${known} and ${recipe.revision}. Use one.`);
    revisions.set(recipe.id, recipe.revision);
    if (recipe.lines.length === 0) throw new RangeError(`Recipe ${said(recipe)} has no lines.`);
    if (elementIds.length === 0) throw new RangeError(`Recipe ${said(recipe)} has no elements to go on.`);
    if (new Set(elementIds).size !== elementIds.length) throw new RangeError(`Recipe ${said(recipe)} lists an element twice, so it would be counted twice.`);
    for (const line of recipe.lines) {
      const what = `Recipe ${said(recipe)}, ${line.component || "a line"}`;
      if (!line.component.trim() || !line.name.trim()) throw new RangeError(`${what}: give the component an id and a name.`);
      if (!line.source.trim()) throw new RangeError(`${what}: say where its coverage and waste come from.`);
      if (!(Number.isFinite(line.wasteRatio) && line.wasteRatio >= 0 && line.wasteRatio <= 10)) throw new RangeError(`${what}: waste must be 0 to 1000 %.`);
      if (line.times !== undefined && !(Number.isFinite(line.times) && line.times > 0)) throw new RangeError(`${what}: times must be more than 0.`);
      if (line.coversPerPackage !== undefined && !(Number.isFinite(line.coversPerPackage) && line.coversPerPackage > 0)) throw new RangeError(`${what}: what one package covers must be more than 0.`);
      if (line.driver.kind === "layer" && line.driver.thicknessMm !== undefined && !(Number.isFinite(line.driver.thicknessMm) && line.driver.thicknessMm > 0)) throw new RangeError(`${what}: layer thickness must be more than 0.`);
      if (line.driver.kind === "opening_edges" && line.driver.edges.length === 0) throw new RangeError(`${what}: name the edges: head, jambs or sill.`);
      const first = byComponent.get(line.component);
      if (first && (first.name !== line.name || UNIT[first.driver.kind] !== UNIT[line.driver.kind] || first.coversPerPackage !== line.coversPerPackage || first.packageName !== line.packageName || first.wasteRatio !== line.wasteRatio))
        throw new RangeError(`${what}: the same component has another name, unit, coverage, package or waste elsewhere. Make them agree, or give it its own id.`);
      byComponent.set(line.component, line);
      for (const id of elementIds) {
        const key = JSON.stringify([line.component, line.driver.kind, line.driver.kind === "layer" ? line.driver.materialId : "", id]);
        const other = claimed.get(key);
        if (other !== undefined) throw new RangeError(`${line.component} is taken from ${id} twice in the same way, by ${other} and ${said(recipe)}. Keep one, or use times.`);
        claimed.set(key, said(recipe));
      }
    }
  }
}

/** Repeated faces can accumulate enough error to buy another package at an exact multiple. */
function total(values: readonly number[], component: string): number {
  const sum = completeSum(values);
  if (sum === null) throw new RangeError(`The quantity of ${component} is too large to add up.`);
  return sum;
}

/** Throws a `RangeError` saying which input is wrong. */
export function finishAssemblyTakeoff(elements: Elements, assignments: readonly FinishAssignment[]): FinishAssemblyTakeoff {
  check(assignments);
  const lines: (FinishLineQuantity & { readonly line: FinishRecipeLine })[] = [];
  const notMeasured: { recipeId: string; component: string; elementId: string; reason: FinishNotMeasuredReason }[] = [];
  for (const { recipe, elementIds } of assignments) {
    for (const line of recipe.lines) {
      const each: { elementId: string; quantity: number }[] = [];
      for (const elementId of elementIds) {
        const q = quantityOf(elements, elementId, line.driver);
        if (typeof q === "string") notMeasured.push({ recipeId: recipe.id, component: line.component, elementId, reason: q });
        else each.push({ elementId, quantity: q * (line.times ?? 1) });
      }
      lines.push({ recipeId: recipe.id, revision: recipe.revision, component: line.component, unit: UNIT[line.driver.kind], installed: total(each.map((e) => e.quantity), line.component), elements: each, line });
    }
  }
  const byComponent = new Map<string, typeof lines>();
  for (const line of lines) {
    const group = byComponent.get(line.component);
    if (group) group.push(line);
    else byComponent.set(line.component, [line]);
  }
  const purchases = [...byComponent].flatMap(([component, mine]): FinishPurchase[] => {
    const [first] = mine;
    if (!first) return [];
    const installed = total(mine.map((l) => l.installed), component);
    const waste = installed * first.line.wasteRatio;
    const covers = first.line.coversPerPackage ?? null;
    const packages = covers === null ? null : wholePackages((installed + waste) / covers);
    return [{
      component, name: first.line.name, unit: first.unit, installed, waste, packages, packageName: first.line.packageName ?? null, coversPerPackage: covers,
      spare: covers === null || packages === null ? null : Math.max(0, packages * covers - installed - waste),
      sources: [...new Set(mine.map((l) => l.line.source))],
      recipes: [...new Map(mine.map((l) => [l.recipeId, { id: l.recipeId, revision: l.revision }])).values()],
    }];
  });
  return { lines: lines.map(({ line: _line, ...rest }) => rest), purchases, notMeasured, basis: BASIS };
}
