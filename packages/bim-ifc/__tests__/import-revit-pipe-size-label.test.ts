/**
 * @jest-environment node
 *
 * A Revit size label can confirm a catalog outside diameter. A label of DN 15 on a 12.7 mm copper body
 * contradicts its listed outside diameter of 15.875 mm. With no label 12.7 mm is the listed OD for ⅜ in.
 */
import { keptSetsCurrent, keptSetsOf, landImport, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource, scoreIfcImport } from "../src";
import { hostModel } from "./i9-fixtures";
import { READ, linkedReasons, material, plan, segment, start } from "./revit-mep-fixtures";

const COLD = { "System Classification": "Domestic Cold Water", "System Name": "Domestic Cold Water 1" };
const nominals = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => (r.size.shape === "pipe" ? r.size.nominalMm : null));

describe("a pipe's Revit size label", () => {
  it.each([12.7, 15.875])("retains source evidence but exports dimensions only for an unchanged %s mm body", (drawnMm) => {
    const t = start();
    const pipe = segment(t, "IFCPIPESEGMENT", "Copper", [0, 0, 3000], [3000, 0, 3000], { r: drawnMm / 2 });
    material(t, "Copper", [pipe.id]);
    t.pset("Mechanical", [pipe.id], COLD);
    t.pset("Dimensions", [pipe.id], { Size: '1/2"' });
    const length = t.add("IFCQUANTITYLENGTH", "'Length',$,$,3000.,$");
    const lengths = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_PipeSegmentBaseQuantities',$,$,(#${length})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${pipe.id}),#${lengths}`);
    const q = t.add("IFCQUANTITYLENGTH", `'OriginalOutsideDiameter',$,$,${drawnMm},$`);
    const set = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_Manufacturer',$,$,(#${q})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${pipe.id}),#${set}`);
    const first = plan(t);
    const group = first.report.pipeSizeReview?.groups[0];
    const chosen = group ? importIfc(t.text(), { model: hostModel(), ...READ, reviewedPipeSizeGroups: [group.id] }) : first;
    const { model } = landImport(hostModel(), chosen.records);
    const run = Object.values(model.elements).find((el) => el.kind === "run_segment");
    if (!run) throw new Error("Expected the catalog pipe to land");
    expect(keptSetsOf(run, model.elements).map((s) => s.name)).toContain("Qto_Manufacturer");
    expect(keptSetsCurrent(run, model.elements)).toBe(drawnMm === 15.875);
    const out = exportIfc({ model, project: { id: "test", name: "Pipe" }, timeStamp: "2026-12-20T00:00:00" });
    expect(out.text.includes("OriginalOutsideDiameter")).toBe(drawnMm === 15.875);
    const source = readIfcSource(out.text, READ);
    const exported = source.products.find((item) => item.entity === "IfcPipeSegment");
    expect(exported?.runLength).toBe(3000);
    expect(exported?.geometry.extrusions[0]?.circle?.radius).toBeCloseTo(15.875 / 2, 6);
    if (group) expect(out.report.warnings.join(" ")).toContain("1 quantity set kept from imported files left out");
  });

  it("matches DN and inch labels to the listed outside diameter", () => {
    const t = start();
    const labels = ["15 mmø", "15 mm\\X\\F8", '1/2"ø'];
    const ids = labels.map((label, i) => {
      const a = segment(t, "IFCPIPESEGMENT", `½ in ${i}`, [0, i * 1000, 3000], [3000, i * 1000, 3000], { r: 15.875 / 2 });
      t.pset("Dimensions", [a.id], { Size: label });
      return a.id;
    });
    // No label: the body is its outside diameter, as IFC says.
    const bare = segment(t, "IFCPIPESEGMENT", "⅜ in", [0, 5000, 3000], [3000, 5000, 3000], { r: 6.35 });
    t.pset("Mechanical", [...ids, bare.id], COLD);
    material(t, "Copper", [...ids, bare.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(nominals(p)).toEqual([12.7, 12.7, 12.7, 9.525]);
  });

  it.each(['0.5"', '0.5"ø', '0.500"\\X\\F8', '1/2"⌀', '15 mm⌀', 'DN15', 'DN 15ø', '½″', '1/2 in'])("retains the review for a nominal copper body labelled %s", (label) => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Nominal", [0, 0, 3000], [3000, 0, 3000], { r: 12.7 / 2 });
    t.pset("Dimensions", [a.id], { Size: label });
    t.pset("Mechanical", [a.id], COLD);
    material(t, "Copper", [a.id]);
    const p = plan(t);
    // The same body could be the outside diameter of a smaller pipe.
    expect(nominals(p)).toEqual([]);
    expect(p.report.pipeSizeReview?.groups).toMatchObject([{ nominalMm: 12.7, outsideMm: 15.875, reviewed: false }]);
  });

  it.each(["DN15", '½"', '0.5"'])("keeps conflicting size labels linked in either order (%s)", (half) => {
    for (const reverse of [false, true]) {
      const t = start();
      const a = segment(t, "IFCPIPESEGMENT", "Conflicting labels", [0, 0, 3000], [3000, 0, 3000], { r: 6.35 });
      const labels = [["Dimensions", half], ["PSet_Revit_Dimensions", '3/8"']] as const;
      for (const [set, Size] of reverse ? [...labels].reverse() : labels) t.pset(set, [a.id], { Size });
      t.pset("Mechanical", [a.id], COLD);
      material(t, "Copper", [a.id]);
      const p = plan(t);
      expect(nominals(p)).toEqual([]);
      expect(linkedReasons(p)).toEqual(["its size labels give different nominal diameters"]);
      expect(p.report.pipeSizeReview?.total ?? 0).toBe(0);
    }
  });

  it.each([false, true])("keeps conflicting IFC nominal diameters linked before label or OD fallback (reverse %s)", (reverse) => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Conflicting diameters", [0, 0, 3000], [3000, 0, 3000], { r: 6.35 });
    for (const mm of reverse ? [12.7, 9.525] : [9.525, 12.7]) {
      const diameter = t.add("IFCPROPERTYSINGLEVALUE", `'NominalDiameter',$,IFCLENGTHMEASURE(${mm}),$`);
      const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_PipeSegmentTypeCommon',$,(#${diameter})`);
      t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${a.id}),#${set}`);
    }
    t.pset("Dimensions", [a.id], { Size: '0.5"' });
    t.pset("Mechanical", [a.id], COLD);
    material(t, "Copper", [a.id]);
    const p = plan(t);
    expect(nominals(p)).toEqual([]);
    expect(linkedReasons(p)).toEqual(["its stated nominal diameters disagree"]);
    expect(p.report.pipeSizeReview?.total ?? 0).toBe(0);
  });

  it("accepts the same explicit nominal in different units before a size label", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Same nominal", [0, 0, 3000], [3000, 0, 3000], { r: 6.35 });
    const metres = t.add("IFCSIUNIT", "*,.LENGTHUNIT.,$,.METRE.");
    for (const [value, unit] of [[9.525, "$"], [0.009525, `#${metres}`]] as const) {
      const diameter = t.add("IFCPROPERTYSINGLEVALUE", `'NominalDiameter',$,IFCLENGTHMEASURE(${value}),${unit}`);
      const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_PipeSegmentTypeCommon',$,(#${diameter})`);
      t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${a.id}),#${set}`);
    }
    t.pset("Dimensions", [a.id], { Size: '0.5"' });
    t.pset("Mechanical", [a.id], COLD);
    material(t, "Copper", [a.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(nominals(p)).toEqual([9.525]);
  });

  it("requires the same review for an explicit IFC nominal as for the matching label", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Nominal body", [0, 0, 3000], [3000, 0, 3000], { r: 6.35 });
    const diameter = t.add("IFCPROPERTYSINGLEVALUE", "'NominalDiameter',$,IFCLENGTHMEASURE(12.7),$");
    const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_PipeSegmentTypeCommon',$,(#${diameter})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${a.id}),#${set}`);
    t.pset("Mechanical", [a.id], COLD);
    material(t, "Copper", [a.id]);
    const text = t.text();
    const run = (reviewedPipeSizeGroups: string[]) => importIfc(text, { model: hostModel(), ...READ, reviewedPipeSizeGroups });
    const pending = run([]);
    expect(nominals(pending)).toEqual([]);
    const group = pending.report.pipeSizeReview?.groups[0];
    expect(group).toMatchObject({ nominalMm: 12.7, outsideMm: 15.875, reviewed: false, planned: 0 });
    if (!group) throw new Error("No review group");
    expect(nominals(run([group.id]))).toEqual([12.7]);
  });

  it("uses the kernel DN mapping above DN400 before an outside diameter can settle the size", () => {
    const t = start();
    // The 15.875 mm OD alone matches half-inch copper. DN450 explicitly says 18 inches.
    for (const [i, labels] of [["450 mm"], ["450 mm", "15 mm"], ["15 mm", "450 mm"]].entries()) {
      const pipe = segment(t, "IFCPIPESEGMENT", "Oversize " + i, [0, i * 1000, 3000], [3000, i * 1000, 3000], { r: 15.875 / 2 });
      t.pset("Mechanical", [pipe.id], { ...COLD, Material: "Copper" });
      for (const [j, Size] of labels.entries()) t.pset(j ? "PSet_Revit_Dimensions" : "Dimensions", [pipe.id], { Size });
    }
    expect(nominals(plan(t))).toEqual([]);
    const score = scoreIfcImport(t.text(), { fileName: "oversize.ifc", host: hostModel() });
    expect(score.counts).toMatchObject({ native: 0, linked: 3 });
    expect(score.objects.filter((o) => o.reason === "its size labels give different nominal diameters")).toHaveLength(2);
  });

  it.each(['1/2"', "15 mmø"])("accepts matching decimal and %s labels", (label) => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Matching labels", [0, 0, 3000], [3000, 0, 3000], { r: 15.875 / 2 });
    t.pset("Dimensions", [a.id], { Size: '0.5"' });
    t.pset("PSet_Revit_Dimensions", [a.id], { Size: label });
    t.pset("Mechanical", [a.id], COLD);
    material(t, "Copper", [a.id]);
    expect(nominals(plan(t))).toEqual([12.7]);
  });

  it.each(["15 mm", '½"', '1/2"'])("compares DN 15 and %s in either order, keeping the smaller body linked", (label) => {
    for (const reverse of [false, true]) {
      const t = start();
      const a = segment(t, "IFCPIPESEGMENT", "Matching labels", [0, 0, 3000], [3000, 0, 3000], { r: 6.35 });
      const labels = [["Dimensions", "DN 15"], ["PSet_Revit_Dimensions", label]] as const;
      for (const [set, Size] of reverse ? [...labels].reverse() : labels) t.pset(set, [a.id], { Size });
      t.pset("Mechanical", [a.id], COLD);
      material(t, "Copper", [a.id]);
      const p = plan(t);
      expect(nominals(p)).toEqual([]);
      expect(p.report.pipeSizeReview?.groups).toMatchObject([{ nominalMm: 12.7, outsideMm: 15.875, reviewed: false }]);
    }
  });

  it("does not widen a nominal-diameter body to the labelled product's outside diameter", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "½ in", [0, 0, 3000], [3000, 0, 3000], { r: 12.7 / 2 });
    t.pset("Dimensions", [a.id], { Size: "15 mmø" });
    t.pset("Mechanical", [a.id], COLD);
    material(t, "Copper", [a.id]);
    const p = plan(t);
    expect(nominals(p)).toEqual([]);
    expect(linkedReasons(p)).toEqual(["the size its label gives doesn't match how wide the file draws it"]);
  });

  it("only proposes a reviewed catalog size for a nominal body and reports the clearance change", () => {
    const t = start();
    const pipe = (y: number, diameter: number, label: string, name = "Copper") => {
      const a = segment(t, "IFCPIPESEGMENT", "Pipe", [0, y, 3000], [3000, y, 3000], { r: diameter / 2 });
      t.pset("Dimensions", [a.id], { Size: label });
      t.pset("Mechanical", [a.id], COLD);
      material(t, name, [a.id]);
    };
    pipe(0, 12.7, "15 mmø");
    pipe(1000, 12.8, '1/2"');
    pipe(2000, 12.801, "15 mmø");
    pipe(3000, 19.05, "20 mmø");
    pipe(4000, 12.7, "15 mmø", "Plastic");
    pipe(5000, 12.7, "15 mmø", "PVC");
    const text = t.text();
    const run = (reviewedPipeSizeGroups: string[]) => importIfc(text, { model: hostModel(), ...READ, reviewedPipeSizeGroups });
    const initial = run([]);
    expect(nominals(initial)).toEqual([]);
    const review = initial.report.pipeSizeReview!;
    expect(review.total).toBe(2);
    const group = review.groups.find((g) => g.nominalMm === 12.7)!;
    expect(group).toMatchObject({ product: "Copper tube, type L", count: 2, reviewed: false, planned: 0 });
    expect(group.examples).toHaveLength(2);
    expect(group.minDrawnMm).toBeCloseTo(12.7, 6);
    expect(group.maxDrawnMm).toBeCloseTo(12.8, 6);
    expect((group.outsideMm - group.minDrawnMm) / 2).toBeCloseTo(1.5875, 6);
    expect(nominals(run([group.id + "changed"]))).toEqual([]);
    const chosen = run([group.id]);
    expect(nominals(chosen)).toEqual([12.7, 12.7]);
    expect(chosen.report.pipeSizeReview?.groups).toContainEqual({ ...group, reviewed: true, planned: 2 });
    expect(nominals(run([]))).toEqual([]);
  });

  it("reads an imperial label with a whole and a fraction, and leaves a fitting's label of several sizes and an unknown DN unread", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "1½ in", [0, 0, 3000], [3000, 0, 3000], { r: 41.275 / 2 });
    t.pset("PSet_Revit_Dimensions", [a.id], { Size: '1 1/2"ø' });
    // Neither label says anything: the outside diameter (¾ in copper, 22.225) does.
    const b = segment(t, "IFCPIPESEGMENT", "Several", [0, 1000, 3000], [3000, 1000, 3000], { r: 22.225 / 2 });
    t.pset("Dimensions", [b.id], { Size: "20 mmø-15 mmø" });
    const c = segment(t, "IFCPIPESEGMENT", "DN 13", [0, 2000, 3000], [3000, 2000, 3000], { r: 22.225 / 2 });
    t.pset("Dimensions", [c.id], { Size: "13 mmø" });
    t.pset("Mechanical", [a.id, b.id, c.id], COLD);
    material(t, "Copper", [a.id, b.id, c.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(nominals(p)).toEqual([38.1, 19.05, 19.05]);
  });

  it("keeps a pipe linked when its label names a size its material doesn't list, or one the body isn't drawn at", () => {
    // Revit's DN 6 is ⅛ in, and ⅛ in copper tube is 6.35 outside, as drawn; but this model lists no ⅛ in copper, so
    // here it would be drawn at 3.175. A 1 in plastic (PVC) pipe drawn 33.4 across: PVC here starts at 1¼ in. A ¾ in
    // copper label on a body 28.575 across (1 in copper) is neither the listed outside diameter nor the nominal size.
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "⅛ in", [0, 0, 3000], [3000, 0, 3000], { r: 6.35 / 2 });
    t.pset("PSet_Revit_Dimensions", [a.id], { Size: "6 mm\\X\\F8" });
    const b = segment(t, "IFCPIPESEGMENT", "¾ in", [0, 1000, 3000], [3000, 1000, 3000], { r: 28.575 / 2 });
    t.pset("Dimensions", [b.id], { Size: "20 mmø" });
    material(t, "Copper", [a.id, b.id]);
    const c = segment(t, "IFCPIPESEGMENT", "1 in", [0, 2000, 3000], [3000, 2000, 3000], { r: 33.4 / 2 });
    t.pset("Dimensions", [c.id], { Size: "25 mmø" });
    material(t, "PVC", [c.id]);
    t.pset("Mechanical", [a.id, b.id, c.id], COLD);
    const p = plan(t);
    expect(nominals(p)).toEqual([]);
    expect(linkedReasons(p).sort()).toEqual([
      "the size its label gives doesn't match how wide the file draws it",
      "the size its label gives isn't one this model lists for Copper tube, type L",
      "the size its label gives isn't one this model lists for PVC DWV, schedule 40",
    ]);
  });
});
