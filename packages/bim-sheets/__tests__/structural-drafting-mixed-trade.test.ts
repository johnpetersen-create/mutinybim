/**
 * @jest-environment node
 *
 * Cross-trade regression for the structural drafting primitives: the real Showcase S-542 content (reinforcement, ground,
 * datum markers, callouts, graphic styles) sits in the same model, and on the same sheet, as an MEP and an architectural
 * detail. Neither trade's scene primitives, SVG or PDF may change by a byte.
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
import { showcaseStructuralReinforcement } from "../../bim-first-party/src/seed/showcase-structural-reinforcement";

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


function build(withStructural: boolean): ModelState {
  let m: ModelState = { modelId: "mt4", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  let n = 0;
  const add = (it: Record<string, unknown>) => { m = run(m, { type: "add_drawing_item", itemId: `i${++n}`, ...it }); };
  m = run(m, { type: "create_view", viewId: "v-mep", name: "RTU ON CURB", viewType: "detail", props: { scale: 16, discipline: "mechanical" } });
  m = run(m, { type: "create_view", viewId: "v-arch", name: "PARAPET", viewType: "detail", props: { scale: 16, discipline: "architecture" } });
  mepItems("v-mep").forEach(add); archItems("v-arch").forEach(add);
  m = run(m, { type: "create_sheet", sheetId: "sh", number: "X-1", name: "Mixed" });
  m = run(m, { type: "place_viewport", viewportId: "vp-mep", sheetId: "sh", viewId: "v-mep", center: { x: 150, y: 150 }, scale: 16 });
  m = run(m, { type: "place_viewport", viewportId: "vp-arch", sheetId: "sh", viewId: "v-arch", center: { x: 400, y: 150 }, scale: 16 });
  if (withStructural) {
    for (const c of showcaseStructuralReinforcement()) m = run(m, c);
    m = run(m, { type: "duplicate_view", viewId: "view-s542-pad", newViewId: "view-mixed-pad", name: "PAD ON MIXED SHEET" });
    m = run(m, { type: "place_viewport", viewportId: "vp-mixed-str", sheetId: "sh", viewId: "view-mixed-pad", center: { x: 275, y: 320 }, scale: 24 });
  }
  return m;
}
const sheet = (m: ModelState, id = "sh") => buildSheetSceneFor(m, id, { projectName: "t" });
const key = (p: Primitive) => JSON.stringify(p);
function contains(whole: readonly Primitive[], part: readonly Primitive[]): boolean {
  const c = new Map<string, number>();
  for (const p of whole) c.set(key(p), (c.get(key(p)) ?? 0) + 1);
  for (const p of part) { const n = c.get(key(p)) ?? 0; if (n === 0) return false; c.set(key(p), n - 1); }
  return true;
}

describe("reinforcement, ground and datum drafting beside MEP and architectural details", () => {
  const withS = build(true);
  const plain = build(false);

  it("leaves each MEP and architectural detail's scene primitives exactly as without the structural content", () => {
    for (const view of ["v-mep", "v-arch"]) {
      const a = buildViewScene(withS, view).scene;
      expect(a.primitives.length).toBeGreaterThan(8);
      expect(a.primitives).toEqual(buildViewScene(plain, view).scene.primitives);
      expect(a.graphicStyleUse).toBeUndefined();
    }
  });

  it("leaves the MEP and architectural content of the mixed sheet untouched, and the structural viewport adds to it", () => {
    const rest = sheet(plain).primitives;
    expect(rest.length).toBeGreaterThan(20);
    const mixed = sheet(withS).primitives;
    expect(mixed.length).toBeGreaterThan(rest.length);
    expect(contains(mixed, rest)).toBe(true);
  });

  it("renders the MEP/architectural sheet to the same SVG and PDF bytes with the structural content stored", async () => {
    const mepOnly = run(withS, { type: "remove_viewport", viewportId: "vp-mixed-str" });
    const a = sheet(mepOnly); const b = sheet(plain);
    expect(sceneToSvg(a)).toBe(sceneToSvg(b));
    const pa = await renderSheetPdf(a, META); const pb = await renderSheetPdf(b, META);
    expect(Buffer.from(pa.bytes).equals(Buffer.from(pb.bytes))).toBe(true);
  });

  it("prints the structural sheet and the mixed sheet, with every style resolved and no unsupported field", async () => {
    for (const id of ["sheet-s542", "sh"]) {
      const sc = sheet(withS, id);
      expect(sc.graphicStyleUse?.problems).toEqual([]);
      expect(sc.graphicStyleUse?.refs).toBeGreaterThan(5);
      expect((await renderSheetPdf(sc, META)).bytes.length).toBeGreaterThan(1000);
    }
  });

  it("draws the reinforcement at the style's pens, and the earth as a hatch, not a fill", () => {
    const s = buildViewScene(withS, "view-s542-pad").scene;
    expect(s.primitives.filter((p) => p.kind === "line" && p.pen === "wide").length).toBeGreaterThan(8);
    // concrete is opaque white; the earth is hatch linework, so most of the pad detail's lines are earth hatching
    expect(s.primitives.some((p) => p.kind === "fill" && p.grey === 1)).toBe(true);
    expect(s.primitives.filter((p) => p.kind === "line").length).toBeGreaterThan(150);
    expect(buildViewScene(withS, "view-s542-pad").scene.graphicStyleUse?.problems ?? []).toEqual([]);
  });
});
