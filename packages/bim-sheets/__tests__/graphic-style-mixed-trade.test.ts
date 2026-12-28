/**
 * @jest-environment node
 *
 * Cross-trade regression: a sheet carrying a styled structural detail, an MEP detail and an architectural detail.
 * Storing and using structural graphic styles must leave the MEP and architectural details' scene primitives,
 * SVG and PDF exactly as they are without any style, while the structural detail keeps its style.
 */
import {
  DEFAULT_SETTINGS,
  asRevision,
  buildSheetSceneFor,
  buildViewScene,
  commandSchema,
  planCommit,
  sceneToSvg,
  withUpgradePolicy,
  type ModelState,
  type Primitive,
} from "@permitzip/bim-kernel";
import { renderSheetPdf } from "../src";

const actor = { id: "avery", name: "Avery", kind: "human" as const };
let seq = 0;
function run(head: ModelState, command: unknown): ModelState {
  seq += 1;
  const d = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `mt-${seq}`, baseRevision: head.revision, actor, command: commandSchema.parse(command) }, () => "2026-12-24T00:00:00Z"));
  if (!d.ok) throw new Error(`${(command as { type: string }).type}: ${d.error.message}`);
  return d.model;
}
const META = { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" };
const rect = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

/** MEP detail: halftone/screened hatches, a masking region, hidden clearances, wide/medium lines, a centerline, a note. */
function mepItems(owner: string): Array<Record<string, unknown>> {
  return [
    { ownerId: owner, shape: "region", points: rect(0, 0, 1500, 90), fill: { pattern: "metal_deck", tone: "halftone" }, lineStyle: { weight: "medium" } },
    { ownerId: owner, shape: "region", points: rect(0, 90, 1500, 90), fill: { pattern: "insulation_rigid", tone: "screened" }, lineStyle: { weight: "thin" } },
    { ownerId: owner, shape: "region", points: rect(300, 180, 200, 100), fill: { pattern: "solid", masking: true } },
    { ownerId: owner, shape: "rect", points: [{ x: -600, y: 180 }, { x: 0, y: 900 }], lineStyle: { weight: "thin", pattern: "hidden" } },
    { ownerId: owner, shape: "line", points: [{ x: 0, y: 180 }, { x: 1500, y: 180 }], lineStyle: { weight: "wide" } },
    { ownerId: owner, shape: "polyline", points: [{ x: 100, y: 300 }, { x: 600, y: 500 }, { x: 900, y: 300 }], lineStyle: { weight: "medium" } },
    { ownerId: owner, shape: "circle", points: [{ x: 1000, y: 600 }, { x: 1100, y: 600 }], lineStyle: { weight: "thin", pattern: "center" } },
    { ownerId: owner, shape: "text", points: [{ x: 700, y: 700 }], text: "RTU-1" },
  ];
}
const archItems = (owner: string) => [
  { ownerId: owner, shape: "region", points: rect(0, 0, 1200, 120), fill: { pattern: "diagonal", tone: "halftone" }, lineStyle: { weight: "medium" } },
  { ownerId: owner, shape: "region", points: rect(0, 120, 100, 900), fill: { pattern: "crosshatch" }, lineStyle: { weight: "wide" } },
  { ownerId: owner, shape: "line", points: [{ x: 100, y: 500 }, { x: 1200, y: 500 }], lineStyle: { weight: "thin", pattern: "dashed" } },
  { ownerId: owner, shape: "text", points: [{ x: 400, y: 700 }], text: "GYP. BD." },
];

const STRUCT = [
  { shape: "region", points: rect(0, 0, 900, 300), styleRef: "gs-conc" },
  { shape: "region", points: rect(300, 300, 300, 900), styleRef: "gs-conc" },
  { shape: "line", points: [{ x: -300, y: 300 }, { x: 300, y: 300 }], styleRef: "gs-grade" },
];

/** `styled` stores the styles and names them; without it the structural items stay but name no style, and no style is stored. */
function build(styled: boolean, opts: { structural: boolean } = { structural: true }): ModelState {
  let m: ModelState = { modelId: "mt", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  if (styled) {
    m = run(m, { type: "create_graphic_style", styleId: "gs-conc", name: "Concrete", fill: "opaque", cutPen: "heavy" });
    m = run(m, { type: "create_graphic_style", styleId: "gs-grade", name: "Grade", projectionPen: "wide" });
  }
  let n = 0;
  const add = (it: Record<string, unknown>) => { m = run(m, { type: "add_drawing_item", itemId: `i${++n}`, ...it }); };
  m = run(m, { type: "create_view", viewId: "v-mep", name: "RTU ON CURB", viewType: "detail", props: { scale: 16, discipline: "mechanical" } });
  m = run(m, { type: "create_view", viewId: "v-arch", name: "PARAPET", viewType: "detail", props: { scale: 16, discipline: "architecture" } });
  mepItems("v-mep").forEach(add); archItems("v-arch").forEach(add);
  if (opts.structural) {
    m = run(m, { type: "create_view", viewId: "v-str", name: "WALL ON FOOTING", viewType: "detail", props: { scale: 16, discipline: "structure" } });
    for (const s of STRUCT) { const { styleRef, ...rest } = s; add({ ownerId: "v-str", ...rest, ...(styled ? { styleRef } : {}) }); }
  }
  m = run(m, { type: "create_sheet", sheetId: "sh", number: "X-1", name: "Mixed" });
  m = run(m, { type: "place_viewport", viewportId: "vp-mep", sheetId: "sh", viewId: "v-mep", center: { x: 150, y: 150 }, scale: 16 });
  m = run(m, { type: "place_viewport", viewportId: "vp-arch", sheetId: "sh", viewId: "v-arch", center: { x: 400, y: 150 }, scale: 16 });
  if (opts.structural) m = run(m, { type: "place_viewport", viewportId: "vp-str", sheetId: "sh", viewId: "v-str", center: { x: 275, y: 320 }, scale: 16 });
  return m;
}
const sheet = (m: ModelState) => buildSheetSceneFor(m, "sh", { projectName: "t" });
const key = (p: Primitive) => JSON.stringify(p);
/** Multiset containment: every primitive of `part` appears in `whole` at least as often. */
function contains(whole: readonly Primitive[], part: readonly Primitive[]): boolean {
  const c = new Map<string, number>();
  for (const p of whole) c.set(key(p), (c.get(key(p)) ?? 0) + 1);
  for (const p of part) { const n = c.get(key(p)) ?? 0; if (n === 0) return false; c.set(key(p), n - 1); }
  return true;
}

describe("structural graphic styles beside MEP and architectural details", () => {
  const styled = build(true);
  const plain = build(false);

  it("leave each MEP and architectural detail's own scene primitives exactly as without styles", () => {
    for (const view of ["v-mep", "v-arch"]) {
      const a = buildViewScene(styled, view).scene;
      expect(a.primitives.length).toBeGreaterThan(8);
      expect(a.primitives).toEqual(buildViewScene(plain, view).scene.primitives);
      expect(a.graphicStyleUse).toBeUndefined();
    }
  });

  it("leave the MEP and architectural parts of the mixed sheet scene untouched", () => {
    // The same sheet without the structural viewport is the MEP + architectural + frame content.
    const without = (m: ModelState) => run(m, { type: "remove_viewport", viewportId: "vp-str" });
    const rest = sheet(without(styled)).primitives;
    expect(rest.length).toBeGreaterThan(20);
    expect(rest).toEqual(sheet(without(plain)).primitives);
    expect(contains(sheet(styled).primitives, rest)).toBe(true);
    expect(contains(sheet(plain).primitives, rest)).toBe(true);
  });

  it("render the MEP/architectural sheet to the same SVG and PDF bytes, styles stored or not", async () => {
    const mepOnly = (m: ModelState) => run(m, { type: "remove_viewport", viewportId: "vp-str" });
    const a = sheet(mepOnly(styled)); const b = sheet(mepOnly(plain));
    expect(sceneToSvg(a)).toBe(sceneToSvg(b));
    expect(a.graphicStyleUse).toBeUndefined();
    const pa = await renderSheetPdf(a, META); const pb = await renderSheetPdf(b, META);
    expect(Buffer.from(pa.bytes).equals(Buffer.from(pb.bytes))).toBe(true);
  });

  it("keep the structural detail styled, and the styled mixed sheet printable", async () => {
    const s = buildViewScene(styled, "v-str").scene;
    expect(s.primitives.some((p) => p.kind === "fill" && p.grey === 1)).toBe(true);
    expect(s.primitives.filter((p) => p.kind === "line" && p.pen === "heavy").length).toBe(8);
    expect(s.primitives.filter((p) => p.kind === "line" && p.pen === "wide").length).toBe(1);
    expect(buildViewScene(plain, "v-str").scene.primitives).not.toEqual(s.primitives);
    const sc = sheet(styled);
    expect(sc.graphicStyleUse).toEqual({ refs: 3, problems: [], surfaces: ["item:detail:line", "item:detail:region"] });
    expect((await renderSheetPdf(sc, META)).bytes.length).toBeGreaterThan(1000);
  });

  it("leave an MEP detail that is itself unstyled untouched even when a structural style set is stored", () => {
    let m = run(styled, { type: "create_graphic_style_set", setId: "gss", name: "Structure", version: 1, bindings: [{ match: { classIds: ["struct.footing", "struct.wall"] }, styleId: "gs-conc" }] });
    m = run(m, { type: "set_view_properties", viewId: "v-str", props: { graphicStyleSetId: "gss" } });
    for (const view of ["v-mep", "v-arch"]) expect(buildViewScene(m, view).scene.primitives).toEqual(buildViewScene(plain, view).scene.primitives);
  });
});
