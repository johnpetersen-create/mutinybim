// SPDX-License-Identifier: Apache-2.0
import { ANNOTATION_TEXT_STYLES_FEATURE, CATEGORY_OVERRIDES_FEATURE, VIEW_HIDDEN_ELEMENTS_FEATURE, DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { masonrySolids, masonryWallOf, type MasonryWallRead } from "@permitzip/bim-pack-structural";
import { checks, defineScript, runScript, sliceModel, units, type ClashReport, type MasonryWallSpec, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";

/** Masonry walls in a model through the script kit, for the tests of what they meet and stand on. */

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, "graph:determinations", ANNOTATION_TEXT_STYLES_FEATURE, VIEW_HIDDEN_ELEMENTS_FEATURE, CATEGORY_OVERRIDES_FEATURE];
export const empty = (): ModelState => ({ modelId: "masonry-wall", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
export async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ output: ScriptOutput; model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:masonry-wall" }));
  let cur = model;
  if (output.kind === "edits") withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches) {
      const r = executeCommand(cur, cmd);
      if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return { output, model: cur };
}
export const at = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });
export const read = (model: ModelState, id: string): MasonryWallRead => withModelStatePacks(model, () => masonryWallOf(model.elements, model.elements[id] as BimElement)!);
export const codes = (r: { readonly findings: readonly { readonly code: string }[] }) => r.findings.map((f) => f.code);
/** Hard clashes that name either of these. */
export async function clashesOf(model: ModelState, ids: readonly string[]): Promise<readonly unknown[]> {
  const { output } = await run(model, (ctx) => { ctx.report("clash", checks.clashReport(ctx, { scope: "all", types: ["hard"], detail: "full", maxFindings: 200 })); });
  const r = output.report?.find((x) => x.label === "clash")?.value as unknown as ClashReport;
  return (r.findings ?? []).filter((f) => ids.every((id) => f.elementIds.includes(id)));
}
/** Units, grout or bars of two walls that fill one place. A bar is meant to pass through the other wall's units and grout, so only like is compared with like. Boxes along the axes only. */
export function shared(a: MasonryWallRead, b: MasonryWallRead, parts: readonly ("unit" | "grout" | "bar")[] = ["unit", "grout", "bar"]): string[] {
  const boxes = (r: MasonryWallRead) => masonrySolids(r).filter((s) => (parts as readonly string[]).includes(s.part)).map((s) => ({ key: s.key, part: s.part, x0: Math.min(...s.outline.map((p) => p.x)), x1: Math.max(...s.outline.map((p) => p.x)), y0: Math.min(...s.outline.map((p) => p.y)), y1: Math.max(...s.outline.map((p) => p.y)), z0: s.z0, z1: s.z1 }));
  const [p, q] = [boxes(a), boxes(b)];
  return p.flatMap((x) => q.filter((y) => x.part === y.part && Math.min(x.x1, y.x1) - Math.max(x.x0, y.x0) > 0.5 && Math.min(x.y1, y.y1) - Math.max(x.y0, y.y0) > 0.5 && Math.min(x.z1, y.z1) - Math.max(x.z0, y.z0) > 0.5).map((y) => `${x.key} ${y.key}`));
}
export const LAYOUT: MasonryWallSpec["layout"] = {
  unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, densityPcf: 115, source: "Synthetic unit", status: "unverified" }, bearing: "bearing", grout: "partial", vertical: { size: 5, spacingIn: 32 },
  bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }], lintel: { courses: 1, bearingIn: 7.625, bars: { size: 5, count: 1 } }, groutPcf: 140,
};
