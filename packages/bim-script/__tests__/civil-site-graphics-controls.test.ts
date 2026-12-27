/**
 * @jest-environment node
 *
 * Civil site-plan colour and graphics, per view. A view can keep coloured
 * boundaries and drop fills, contours, shading and labels, and hand-drawn lines take a colour. Assertions are on the
 * sheet's primitives and the PDF's colour operators.
 */
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { DEFAULT_SETTINGS, DRAFTING_LINE_COLOUR_FEATURE, buildSheetSceneFor, commandSchema, gatedRecordFeatures, planCommit, withUpgradePolicy, type ModelState, type Revision, type SheetScene } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "@permitzip/bim-pack-civil";
import { PROTOCOL_FEATURES, CLIENT_FEATURES, SERVER_FEATURES } from "@permitzip/bim-sync";
import { renderSheetPdfWith } from "../../bim-sheets/src/pdf-core";
import { checkScriptOutput, civil, defineScript, documents, drafting, building, runScript, searchReference, sliceModel, units } from "../src";
import graphicsExample from "../examples/civil-site-graphics";

const ft = units.ft;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const set = PackSet.create([CIVIL_PACK]);
type Prim = SheetScene["primitives"][number];

const PARCEL = "#0f172a";
const SETBACK = "#0369a1";

async function apply(script: ReturnType<typeof defineScript>, base?: ModelState): Promise<ModelState> {
  const modelId = "civil-site-graphics-controls";
  bindModelPacks(modelId, set);
  const start: ModelState = base ?? { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], features), scriptHash: `sha256:${modelId}`, values: {}, packs: set });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${JSON.stringify(out).slice(0, 600)}`);
  let after: ModelState | null = null;
  const checked = withPackSet(set, () => checkScriptOutput(start, out, { features, onAfterEdits: (m) => { after = m; } }));
  if (!checked.ok || !after) throw new Error(`script refused: ${JSON.stringify(checked).slice(0, 800)}`);
  return after;
}

/** One view per sheet, so each sheet's primitives are that view's. */
const site = defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "view"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Site", elevation: ft(0), id: "L1" });
    civil.siteZone(ctx, { id: "parcel", name: "Lot 7", purpose: "civil.parcel", level, outline: [xy(0, 0), xy(120, 0), xy(120, 80), xy(0, 80)] });
    civil.siteZone(ctx, { id: "setback", name: "Setback", purpose: "civil.setback", level, outline: [xy(10, 10), xy(110, 10), xy(110, 70), xy(10, 70)] });
    civil.siteZone(ctx, { id: "easement", name: "PUE", purpose: "civil.easement", level, outline: [xy(0, 62), xy(120, 62), xy(120, 76), xy(0, 76)] });
    civil.siteZone(ctx, { id: "drive", name: "Drive", purpose: "civil.pavement_area", level, outline: [xy(44, 0), xy(68, 0), xy(68, 40), xy(44, 40)] });
    for (const id of ["a", "b"]) {
      const plan = documents.planView(ctx, { level, name: `Site ${id}`, scale: 240, discipline: "civil", id: `v-${id}`, crop: { from: xy(-20, -20), to: xy(150, 140) } });
      civil.setSitePlanGraphics(ctx, plan, { mode: "site_plan", showMetesAndBounds: false });
      const sheet = documents.sheet(ctx, { number: `C-${id}`, name: `Site ${id}`, discipline: "civil", id: `s-${id}` });
      documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(220) });
    }
  },
});

const viewScript = (run: Parameters<typeof defineScript>[0]["run"]) => defineScript({ kind: "layout", reads: { levels: true, kinds: ["view", "sheet"] }, parameters: {}, run });

const scene = (m: ModelState, sheet: string) => withPackSet(set, () => buildSheetSceneFor(m, sheet, { projectName: "Test" }));
/** Without `clipId`: the sheet adds it only when something spills past the viewport, which hiding hatching changes. */
const prims = (m: ModelState, sheet = "s-a") => scene(m, sheet).primitives.map(({ clipId: _clip, ...p }) => p as Prim);
const lines = (all: readonly Prim[], color: string) => all.flatMap((p) => (p.kind === "line" && p.color === color ? [p] : []));
const fills = (all: readonly Prim[]) => all.filter((p) => p.kind === "fill");
const legendPens = (all: readonly Prim[], color: string) => new Set(lines(all, color).map((p) => p.pen));

async function pdfColours(m: ModelState, sheet: string, monochrome = false): Promise<string[]> {
  const { bytes } = await renderSheetPdfWith(scene(m, sheet), { title: sheet, modelRevision: 1, snapshotSha256: "0".repeat(64), renderer: "test" }, null, null, null, monochrome ? { monochrome } : {});
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPage(0).node.Contents();
  const streams: PDFRawStream[] = contents instanceof PDFRawStream ? [contents] : [];
  if (contents instanceof PDFArray) for (const ref of contents.asArray()) { const r = doc.context.lookup(ref); if (r instanceof PDFRawStream) streams.push(r); }
  const text = streams.map((s) => new TextDecoder().decode(decodePDFRawStream(s).decode())).join("\n");
  return [...text.matchAll(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+RG\b/g)].map((t) => "#" + [t[1], t[2], t[3]].map((v) => Math.round(Number(v) * 255).toString(16).padStart(2, "0")).join(""));
}

let base: ModelState;
beforeAll(async () => { base = await apply(site); });

describe("civil site graphics, per view", () => {
  it("finds the view settings when a script author asks for civil site controls", () => {
    expect(searchReference("civil site controls", 3).map((hit) => hit.name)).toContain("civil.setSitePlanGraphics");
  });

  it("keeps both C-110 legends clear of the parcel lines they key", async () => {
    const model = await apply(graphicsExample);
    const sheet = Object.values(model.elements).find((e) => e.kind === "sheet");
    if (!sheet) throw new Error("C-110 is missing");
    const all = prims(model, sheet.id);
    const legends = all.flatMap((p) => p.kind === "rect" && p.color === PARCEL ? [p.at.y + p.size.y] : []);
    const parcelEdges = [PARCEL, "#c2410c"].flatMap((ink) => lines(all, ink).filter((p) => Math.abs(p.a.x - p.b.x) > 100));
    expect(legends).toHaveLength(2);
    expect(parcelEdges).toHaveLength(4);
    expect(Math.max(...legends)).toBeLessThan(Math.min(...parcelEdges.map((p) => p.a.y)));
  });

  it("draws the standard overlay when nothing is overridden", () => {
    const all = prims(base);
    expect(lines(all, PARCEL).length).toBeGreaterThan(1);
    expect(fills(all).length).toBeGreaterThan(0);
    expect(lines(all, "#c4b5fd").length).toBeGreaterThan(0); // easement hatching
  });

  it("hides fills while outlines stay, then hatching, outlines and labels, each on its own", async () => {
    const standard = prims(base);
    const noFills = prims(await apply(viewScript((ctx) => { civil.setSitePlanGraphics(ctx, "v-a", { showFills: false }); }), base));
    expect(fills(noFills).length).toBeLessThan(fills(standard).length);
    expect(lines(noFills, PARCEL)).toEqual(lines(standard, PARCEL));
    expect(lines(noFills, "#c4b5fd")).toEqual(lines(standard, "#c4b5fd"));

    const noHatch = prims(await apply(viewScript((ctx) => { civil.setSitePlanGraphics(ctx, "v-a", { showHatching: false }); }), base));
    expect(lines(noHatch, "#c4b5fd")).toEqual([]);
    expect(lines(noHatch, SETBACK)).toEqual(lines(standard, SETBACK));

    const noOutlines = prims(await apply(viewScript((ctx) => { civil.setSitePlanGraphics(ctx, "v-a", { showOutlines: false }); }), base));
    expect(lines(noOutlines, PARCEL).length).toBe(1); // only the legend's sample is left
    expect(fills(noOutlines).length).toBe(fills(standard).length);

    const words = (all: readonly Prim[]) => all.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    const labelled = words(prims(await apply(viewScript((ctx) => { civil.setSitePlanGraphics(ctx, "v-a", { showMetesAndBounds: true }); }), base)));
    const noLabels = words(prims(await apply(viewScript((ctx) => { civil.setSitePlanGraphics(ctx, "v-a", { showMetesAndBounds: true, showZoneLabels: false }); }), base)));
    expect(labelled.length).toBeGreaterThan(noLabels.length);
    expect(words(standard)).toEqual(expect.arrayContaining(["PUE"]));
    expect(noLabels).not.toContain("PUE");
    expect(noLabels).toEqual(expect.arrayContaining(["Building Setback Line", "SITE PLAN LEGEND"])); // the legend stays
  });

  it("recolours and reweights one class independently, in the drawing and its legend", async () => {
    const colourOnly = await apply(viewScript((ctx) => { documents.setView(ctx, "v-a", { categoryOverrides: { "civil.parcel": { colour: "#c2410c" } } }); }), base);
    expect(lines(prims(colourOnly), PARCEL)).toEqual([]);
    expect(lines(prims(colourOnly), "#c2410c").length).toBe(lines(prims(base), PARCEL).length);
    expect(legendPens(prims(colourOnly), "#c2410c")).toEqual(new Set(["heavy", "medium"])); // outline, legend sample: weights untouched
    const weightOnly = await apply(viewScript((ctx) => { documents.setView(ctx, "v-a", { categoryOverrides: { "civil.parcel": { lineWeights: { projection: "thin" } } } }); }), base);
    expect(legendPens(prims(weightOnly), PARCEL)).toEqual(new Set(["thin"])); // outline and legend sample agree
    expect(lines(prims(weightOnly), SETBACK)).toEqual(lines(prims(base), SETBACK));
  });

  it("lets one zone beat its class, and the legend keys only what is drawn", async () => {
    const overridden = viewScript((ctx) => {
      documents.setView(ctx, "v-a", { categoryOverrides: { "civil.parcel": { colour: "#c2410c" } } });
      civil.setSitePlanGraphics(ctx, "v-a", { zoneStyles: { parcel: { colour: "#15803d", weight: "wide" } } });
    });
    // The only parcel is restyled: the class row takes its ink, and nothing keys a colour that isn't drawn.
    const one = prims(await apply(overridden, base));
    expect(legendPens(one, "#15803d")).toContain("wide");
    expect(lines(one, "#c2410c")).toEqual([]);
    expect(one.some((p) => p.kind === "text" && p.text === "Lot 7")).toBe(false);
    // A second parcel keeps the class ink, so each gets its own row.
    const two = await apply(viewScript((ctx) => { civil.siteZone(ctx, { id: "lot8", name: "Lot 8", purpose: "civil.parcel", level: "L1", outline: [xy(125, 0), xy(140, 0), xy(140, 80), xy(125, 80)] }); }), base);
    const both = prims(await apply(overridden, two));
    expect(lines(both, "#c2410c").length).toBeGreaterThan(1);
    expect(lines(both, "#15803d").length).toBeGreaterThan(1);
    expect(both.some((p) => p.kind === "text" && p.text === "Lot 7")).toBe(true);
  });

  it("changes only the view asked, and survives a JSON save and reload", async () => {
    const m = await apply(viewScript((ctx) => { civil.setSitePlanGraphics(ctx, "v-a", { showFills: false, showHatching: false }); }), base);
    expect(prims(m, "s-b")).toEqual(prims(base, "s-b"));
    expect(prims(m, "s-a")).not.toEqual(prims(base, "s-a"));
    expect(prims(JSON.parse(JSON.stringify(m)) as ModelState, "s-a")).toEqual(prims(m, "s-a"));
  });

  it("prints the chosen colours in PDF, and black only when the project says so", async () => {
    const m = await apply(viewScript((ctx) => {
      documents.setView(ctx, "v-a", { categoryOverrides: { "civil.parcel": { colour: "#c2410c" } } });
      drafting.line(ctx, { view: "v-a", from: xy(10, 40), to: xy(40, 40), colour: "#2563eb", id: "blue" });
    }), base);
    const colour = await pdfColours(m, "s-a");
    expect(colour).toEqual(expect.arrayContaining(["#c2410c", "#2563eb"]));
    const black = await pdfColours(m, "s-a", true);
    expect(black.length).toBeGreaterThan(0);
    expect(black.every((c) => c.slice(1, 3) === c.slice(3, 5) && c.slice(3, 5) === c.slice(5, 7))).toBe(true);
  });
});

const LANDXML = `<?xml version="1.0"?><LandXML version="1.2"><Units><Imperial linearUnit="foot"/></Units><Surfaces><Surface name="Existing Grade"><Definition surfType="TIN"><Pnts><P id="1">0 0 1</P><P id="2">80 0 1</P><P id="3">80 120 -4</P><P id="4">0 120 -4</P></Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces></LandXML>`;

describe("contours beside coloured parcels", () => {
  it("hides, recolours and reweights contours per view while the parcel stays", async () => {
    const graded = await apply(viewScript((ctx) => { civil.importLandXml(ctx, { landXml: LANDXML, level: "L1" }); }), base);
    const contourText = (m: ModelState) => prims(m).filter((p) => p.kind === "text" && p.text.startsWith("EG ")).length;
    expect(contourText(graded)).toBeGreaterThan(0);
    const hidden = await apply(viewScript((ctx) => { documents.setView(ctx, "v-a", { categoryOverrides: { "civil.grading_surface": { visible: false } } }); }), graded);
    expect(contourText(hidden)).toBe(0);
    expect(lines(prims(hidden), PARCEL)).toEqual(lines(prims(graded), PARCEL));
    const styled = await apply(viewScript((ctx) => { documents.setView(ctx, "v-a", { categoryOverrides: { "civil.grading_surface": { colour: "#92400e", lineWeights: { projection: "wide" } } } }); }), graded);
    const inked = lines(prims(styled), "#92400e");
    expect(inked.length).toBeGreaterThan(0);
    expect(new Set(inked.map((p) => p.pen))).toEqual(new Set(["wide"]));
    expect(lines(prims(styled, "s-b"), "#92400e")).toEqual([]);
  });
});

describe("coloured drafted lines", () => {
  it("persist, and ink view lines, rectangles and sheet lines; halftone stays grey-toned and plain lines are unchanged", async () => {
    const m = await apply(viewScript((ctx) => {
      drafting.line(ctx, { view: "v-a", from: xy(10, 30), to: xy(40, 30), id: "plain" });
      drafting.line(ctx, { view: "v-a", from: xy(10, 40), to: xy(40, 40), colour: "#2563eb", id: "blue" });
      drafting.line(ctx, { view: "v-a", from: xy(10, 50), to: xy(40, 50), colour: "#be123c", tone: "halftone", id: "ghost" });
      drafting.line(ctx, { view: "s-a", from: xy(1, 1), to: xy(2, 1), colour: "#7c2d12", id: "on-sheet" });
      drafting.rect(ctx, { view: "v-a", corner: xy(70, 30), opposite: xy(90, 50), colour: "#4d7c0f" });
      drafting.line(ctx, { view: "v-a", from: xy(10, 55), to: xy(40, 55), colour: "#0e7490", pattern: "dashed", id: "dashed" });
    }), base);
    const stored = JSON.parse(JSON.stringify(m)) as ModelState;
    expect((stored.elements["blue"] as { lineStyle?: unknown }).lineStyle).toEqual({ colour: "#2563eb" });
    const all = prims(stored);
    expect(lines(all, "#2563eb").length).toBe(1);
    expect(lines(all, "#4d7c0f").length).toBe(4);
    expect(lines(all, "#7c2d12").length).toBe(1);
    expect(lines(all, "#0e7490")[0]?.dash).toBeDefined();
    expect(lines(all, "#be123c")[0]?.tone).toBe("halftone");
    expect(await pdfColours(stored, "s-a")).not.toContain("#be123c");
    expect(all.some((p) => p.kind === "line" && !p.color)).toBe(true);
  });

  it("are refused on a peer that can't read them, and advertised by this release", () => {
    expect(CLIENT_FEATURES).toContain(DRAFTING_LINE_COLOUR_FEATURE);
    expect(SERVER_FEATURES).toContain(DRAFTING_LINE_COLOUR_FEATURE);
    const command = commandSchema.parse({ type: "add_drawing_item", itemId: "x", ownerId: "v-a", shape: "line", points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }], lineStyle: { colour: "#2563eb" } });
    const result = withUpgradePolicy((f) => f !== DRAFTING_LINE_COLOUR_FEATURE, () => planCommit(base, [], { idempotencyKey: "old-peer", baseRevision: base.revision, actor: { id: "a", name: "A", kind: "human" as const }, command }, () => "2026-12-24T00:00:00.000Z"));
    expect(result.ok ? "stored" : result.error.message).toMatch(/older version/);
  });
});

describe("the E&SC legend beside restyled seeding zones", () => {
  const TS = "#b91c1c";
  const PS = "#1d4ed8";
  const OWN = "#a21caf";

  it("keys each seeding code by its own zones, so quantities stay and no zone is listed twice", async () => {
    const seeded = await apply(viewScript((ctx) => {
      const zone = (id: string, name: string, x: number) => civil.siteZone(ctx, { id, name, purpose: "civil.esc_seeding_zone", level: "L1", outline: [xy(x, 90), xy(x + 20, 90), xy(x + 20, 110), xy(x, 110)] });
      zone("ts1", "North slope", 0);
      zone("ts2", "East slope", 30);
      zone("ps1", "Lawn", 60);
      ctx.edit({ type: "set_element_values", elementIds: ["ps1"], values: { "civil.seeding_type": "permanent_seeding" } } as never);
      civil.setSitePlanGraphics(ctx, "v-a", { mode: "esc", zoneStyles: { ts1: { colour: TS }, ts2: { colour: TS }, ps1: { colour: PS } } });
    }), base);
    const legend = (m: ModelState) => prims(m).flatMap((p) => (p.kind === "text" && /Seeding \(|^(North slope|East slope|Lawn)$/.test(p.text) ? [p.text] : []));
    expect(legend(seeded).map((t) => t.replace(/ \(.*/, "")).sort()).toEqual(["Permanent Seeding", "Temporary Seeding"]);
    expect(lines(prims(seeded), TS).length).toBeGreaterThan(0);
    expect(lines(prims(seeded), PS).length).toBeGreaterThan(0);

    // One temporary zone differs: it gets its own row, and both quantity rows keep their totals.
    const split = await apply(viewScript((ctx) => {
      civil.setSitePlanGraphics(ctx, "v-a", { zoneStyles: { ts1: { colour: OWN }, ps1: { colour: PS } } });
    }), seeded);
    const rows = legend(split);
    expect(rows.filter((t) => t === "North slope")).toHaveLength(1);
    expect(rows).not.toContain("East slope");
    expect(rows).not.toContain("Lawn");
    expect(rows.filter((t) => t.includes("Seeding (")).sort()).toEqual(legend(seeded).filter((t) => t.includes("Seeding (")).sort());
    expect(lines(prims(split), OWN).length).toBeGreaterThan(1); // the zone and its legend row
    expect(lines(prims(split), PS)).toEqual(lines(prims(seeded), PS));
  });
});
