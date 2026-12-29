/**
 * @jest-environment node
 *
 * Drawing isolation: a view that selects no graphics profile draws exactly as
 * it did before profiles existed. One small detail view per discipline, using
 * the shared drafting and annotation features, compared as scene, SVG, the PDF's
 * drawing operators and the stored records the commands write.
 *
 * The baseline holds digests. A change to shared drawing code that is meant to
 * move these rewrites it with GRAPHICS_BASELINE_WRITE=1; say why in the PR.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { asElementId, asRevision, buildViewScene, commandSchema, DEFAULT_SETTINGS, executeCommand, PEN_MM, sceneToSvg, withUpgradePolicy, type ModelState, type SheetScene } from "@permitzip/bim-kernel";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";

const BASELINE_FILE = path.join(__dirname, "fixtures", "graphics-isolation-baseline.json");
const DISCIPLINES = ["architecture", "mechanical", "electrical", "plumbing", "structure"] as const;

beforeAll(() => installFirstPartyAddOns());

function run(model: ModelState, command: unknown): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

/** Every shared drafting and annotation feature a detail view draws, the same for each discipline. */
function detail(discipline: (typeof DISCIPLINES)[number]): ModelState {
  let m: ModelState = { modelId: `iso-${discipline}`, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const v = "v";
  // Declined, so a discipline with a default profile is still measured without one.
  m = run(m, { type: "create_view", viewId: v, name: "DETAIL", viewType: "detail", props: { scale: 16, discipline, graphicsProfile: null } });
  m = run(m, { type: "create_graphic_style", styleId: "gs-bar", name: "Bar", projectionPen: "wide" });
  m = run(m, { type: "create_graphic_style", styleId: "gs-cut", name: "Cut", fill: "opaque", cutPen: "heavy" });
  const add = (itemId: string, shape: string, points: ReadonlyArray<readonly [number, number]>, extra: Record<string, unknown> = {}) => {
    m = run(m, { type: "add_drawing_item", itemId, ownerId: v, shape, points: points.map(([x, y]) => ({ x, y })), ...extra });
  };
  ["thin", "medium", "wide", "heavy"].forEach((weight, i) => add(`ln-${weight}`, "line", [[0, i * 100], [900, i * 100]], { lineStyle: { weight } }));
  add("ln-default", "line", [[0, 400], [900, 400]]);
  add("ln-dashed", "line", [[0, 500], [900, 500]], { lineStyle: { pattern: "dashed", tone: "halftone" } });
  add("ln-styled", "line", [[0, 600], [900, 600]], { styleRef: "gs-bar" });
  add("rect", "rect", [[1000, 0], [1400, 300]]);
  add("circle", "circle", [[1200, 500], [1300, 500]]);
  add("poly", "polyline", [[0, 700], [300, 900], [600, 700]]);
  add("rg-concrete", "region", [[1500, 0], [2000, 0], [2000, 500], [1500, 500]], { fill: { pattern: "concrete" } });
  add("rg-earth", "region", [[1500, 600], [2000, 600], [2000, 900], [1500, 900]], { fill: { pattern: "earth" } });
  add("rg-styled", "region", [[2100, 0], [2500, 0], [2500, 500], [2100, 500]], { styleRef: "gs-cut" });
  add("brk", "component", [[1000, 700]], { component: { symbolId: "break_line", widthMm: 400, heightMm: 100 } });
  add("dim", "dimension", [[0, 0], [900, 0]], { dim: { kind: "linear", direction: "horizontal", offsetMm: -200 } });
  add("spot", "dimension", [[1000, 900], [1150, 1100]], { dim: { kind: "spot_elevation", offsetMm: 0 } });
  m = run(m, {
    type: "create_text_note", itemId: "note", ownerId: v, at: { x: 2700, y: 800 }, width: 40, textSize: 2.38,
    paragraphs: [{ runs: [{ text: "ANCHOR PLATE, TWO LINES OF WORDING" }] }],
    leaders: [{ to: { x: 2500, y: 250 }, arrow: "filled_arrow" }, { to: { x: 2000, y: 750 }, arrow: "dot", route: "auto" }],
  });
  return m;
}

const digest = (x: string | Uint8Array): string => createHash("sha256").update(x).digest("hex").slice(0, 32);

/** The PDF's inflated streams that draw, so producer, dates and object numbering don't count. */
async function pdfOperators(scene: SheetScene): Promise<string> {
  const { bytes } = await renderSheetPdf(scene, { title: "iso", snapshotSha256: "0".repeat(64), modelRevision: 1, renderer: "iso" });
  const raw = Buffer.from(bytes).toString("latin1");
  const out: string[] = [];
  for (const [, body] of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let text: string;
    try { text = inflateSync(Buffer.from(body ?? "", "latin1")).toString("latin1"); } catch { continue; }
    if (/(^|\s)(re|l|Tj)(\s|$)/.test(text) && /\sw(\s|$)/.test(text)) out.push(text);
  }
  if (out.length === 0) throw new Error("no drawing stream found in the PDF");
  return out.join("\n");
}

interface Digests { readonly stored: string; readonly scene: string; readonly svg: string; readonly pdf: string }

async function digests(model: ModelState): Promise<Digests> {
  const { scene } = buildViewScene(model, asElementId("v"));
  return { stored: digest(JSON.stringify(model.elements)), scene: digest(JSON.stringify(scene)), svg: digest(sceneToSvg(scene)), pdf: digest(await pdfOperators(scene)) };
}

it("keeps the shared pens", () => {
  expect(PEN_MM).toEqual({ thin: 0.18, medium: 0.35, wide: 0.5, heavy: 0.7 });
});

it("draws an unprofiled detail of every discipline as the baseline does", async () => {
  const now: Record<string, Digests> = {};
  for (const discipline of DISCIPLINES) now[discipline] = await digests(detail(discipline));
  if (process.env.GRAPHICS_BASELINE_WRITE === "1") writeFileSync(BASELINE_FILE, `${JSON.stringify(now, null, 2)}\n`);
  expect(now).toEqual(JSON.parse(readFileSync(BASELINE_FILE, "utf8")));
});
