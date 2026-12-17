/**
 * @jest-environment node
 *
 * The Showcase project's own sanitary system, sized live (#1113, #1114).
 *
 * Its Level 2 header and lavatory drains were routed at 1/4 in per ft and are
 * stored a hair under it (0.24998, 0.24999). The sizing reports no drain as
 * beyond the table or needing a size up, holds the stack at 3 in., and the
 * block on sheet P-102 says so. Its typical 1-bedroom unit (load template
 * UNIT-1BR) carries its water closet's 3 in. waste connection, and one of
 * its sanitary load points is piped to the Level 2 header above the stack.
 */
import { asElementId, elementsOfKind, loadPointQuantities, runEndOf, loadTemplateNames, resolveLoadTemplate, slopeInPerFt, type DeterminationElement } from "@permitzip/bim-kernel";
import { evaluateCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { plumbingDiagramGraph, sanitarySizingSpec, SANITARY_SIZING_TEMPLATE_ID, type PipeSystemSizing } from "../src";

installFirstPartyAddOns();

describe("Showcase sanitary system", () => {
  const model = createShowcaseDemoModel("showcase-sanitary-sizing");
  const size = () => {
    const r = builtinCalcRegistry().run({ calc: "plumbing.size_system", inputs: { system_id: "sys-san" }, model, plumbingEdition: "2021" });
    if (!r.ok) throw new Error(r.reason);
    return { run: r.run, sizing: r.run.detail as PipeSystemSizing };
  };

  it("has drains stored a hair under the 1/4 in per ft they were laid at", () => {
    const under = elementsOfKind(model.elements, "run_segment").filter((s) => s.systemId === "sys-san" && slopeInPerFt(s) < 0.25 && slopeInPerFt(s) > 0.2499);
    expect(under.length).toBeGreaterThan(0);
  });

  it("sizes with no error: nothing beyond the table, nothing told to go up", () => {
    const { run, sizing } = size();
    expect(run.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(sizing.findings.filter((f) => f.code === "no_size_fits" || f.code === "undersized_pipe")).toEqual([]);
    expect(sizing.proposals.filter((p) => p.change === "up")).toEqual([]);
  });

  it("preserves a nominal quarter-inch fall over the stack offset after a vertical leg", () => {
    const offset = model.elements["san-stack-s3"];
    if (offset?.kind !== "run_segment") throw new Error("stack offset missing");
    expect(offset.end.z - offset.start.z).toBeCloseTo(10.167, 6);
    const { sizing } = size();
    expect(sizing.findings.filter((f) => f.code === "slope_precision" && f.elementId === offset.id)).toEqual([]);
  });

  it("the typical 1BR unit's template keeps its water closet's 3 in. waste connection, and the stack is 3 in.", () => {
    const lp = model.elements["lp-typical-unit-201-san"];
    if (lp?.kind !== "load_point") throw new Error("lp-typical-unit-201-san is missing");
    expect(resolveLoadTemplate(model.elements, "UNIT-1BR", { service: "sanitary" })?.bag).toEqual({ dfu: 7, sizes: { w: '3"' } });
    expect(loadPointQuantities(model.elements, lp)).toMatchObject({ dfu: 7, sizes: { w: '3"' } });
    // IPC Table 709.1: a bathroom group with a 1.6 gpf water closet is 5 DFU, and the kitchen sink 2.
    expect(loadTemplateNames(model.elements, "UNIT-1BR", "sanitary")).toContain("Bathroom group waste (water closet 1.6 gpf, lavatory, shower)");

    const { sizing } = size();
    // 2 water closets and 2 lavatories on each floor (10 DFU each), the kitchen sink's 2, and the typical unit's 7 on the Level 2 header.
    expect(sizing.totalLoad).toBe(29);
    expect(runEndOf(lp)).toEqual({ elementId: "san-stack-s4", port: "end" });
    const stack = sizing.proposals.filter((p) => p.segmentId.startsWith("san-stack-"));
    expect(stack.length).toBeGreaterThan(0);
    expect(stack.map((p) => [p.proposedIn, p.change])).toEqual(stack.map(() => [3, "same"]));
    // Every piece of the stack below the Level 2 header carries the header's 10 DFU of fixtures and the unit's 7.
    expect(stack.every((p) => p.carries.startsWith("17 DFU"))).toBe(true);
  });

  it("the live block on sheet P-102 passes", () => {
    const block = model.elements["calc-sanitary-sizing"];
    expect(block).toBeDefined();
    const spec = sanitarySizingSpec(model, { subjectId: asElementId("sys-san") });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(SANITARY_SIZING_TEMPLATE_ID);
    const evaluated = evaluateCalcSheet(model, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    expect(evaluated.missing).toEqual([]);
    // One UNIT-1BR load point (U-201) is piped to the Level 2 header; the other is still an unhosted row.
    // The manhole the system drains to has no fixture units of its own; an outfall receives, so that is not an unread load.
    expect(evaluated.values).toMatchObject({ dfu: 29, typical_units: 1, min_below_wc: 3, undersized: 0, beyond_table: 0, not_checked: 0, passes: 1 });
  });

  it("a level drain fails the sheet even when every pipe is large enough", () => {
    const segment = elementsOfKind(model.elements, "run_segment").find((s) => s.systemId === "sys-san" && slopeInPerFt(s) > 0.2499 && slopeInPerFt(s) < 0.25);
    if (!segment) throw new Error("Showcase has no sloped header");
    const level = { ...segment, end: { ...segment.end, z: segment.start.z } };
    const changed = { ...model, elements: { ...model.elements, [segment.id]: level } };
    const spec = sanitarySizingSpec(changed, { subjectId: asElementId("sys-san") });
    if ("refused" in spec) throw new Error(spec.refused);
    const evaluated = evaluateCalcSheet(changed, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    expect(evaluated.values).toMatchObject({ undersized: 0, beyond_table: 0, level_drains: 1, passes: 0 });
  });

  it("names the project's adopted code, and refuses when there is none or the tables don't cover it", () => {
    const spec = sanitarySizingSpec(model, { subjectId: asElementId("sys-san") });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.citations[0]?.section).toBe("IPC 2021: Tables 710.1(1) and 710.1(2); 704.1 and 704.2");

    const study = elementsOfKind(model.elements, "determination").find((d) => d.determination?.key === "code_of_record.plumbing");
    if (!study?.determination) throw new Error("Showcase records no plumbing code");
    const { [study.id]: _gone, ...without } = model.elements;
    expect(sanitarySizingSpec({ ...model, elements: without }, { subjectId: asElementId("sys-san") })).toEqual({
      refused: "Record the project's plumbing code in the Code Study first: this sheet sizes by the adopted code and names it",
    });
    for (const [value, edition, words] of [["UPC 2021", "2021", "UPC 2021"], ["IPC 2024", "2024", "IPC 2024"]] as const) {
      const other = { ...study, determination: { ...study.determination, value, edition } };
      expect(sanitarySizingSpec({ ...model, elements: { ...model.elements, [study.id]: other } }, { subjectId: asElementId("sys-san") })).toEqual({
        refused: `This project's plumbing code is ${words}; this sheet holds the 2021 IPC drain tables only, so it can't size by that code`,
      });
    }
  });

  it("withholds a pass for draft, local or conflicting plumbing decisions", () => {
    const study = model.elements["det-code-plumbing"];
    if (study?.kind !== "determination") throw new Error("No plumbing Code Study");
    const { [study.id]: _removed, ...rest } = model.elements;
    const check = (...records: DeterminationElement[]) => sanitarySizingSpec(
      { elements: { ...rest, ...Object.fromEntries(records.map((r) => [r.id, r])) } },
      { subjectId: asElementId("sys-san") },
    );
    const draft = { ...study, determination: { ...study.determination, status: "draft" } };
    const other = { ...study, id: asElementId("other"), determination: { ...study.determination, value: "UPC 2021" } };
    const local = { ...other, determination: { ...study.determination, subject: { kind: "element" as const, id: "sheet-p001" } } };
    for (const records of [[draft], [local], [study, other], [other, study]]) {
      expect(check(...records)).toHaveProperty("refused");
    }
    expect(check(draft, other)).toMatchObject({ refused: expect.stringContaining("UPC 2021") });
    expect(check(local, study)).not.toHaveProperty("refused");
  });

  it.each(["West Virginia Plumbing Code 2021", "IPC 2024"])("refuses unrelated or conflicting adoption %s with edition 2021", (value) => {
    const study = elementsOfKind(model.elements, "determination").find((d) => d.determination?.key === "code_of_record.plumbing");
    if (!study?.determination) throw new Error("Showcase records no plumbing code");
    const other = { ...study, determination: { ...study.determination, value, edition: "2021" } };
    const result = sanitarySizingSpec({ ...model, elements: { ...model.elements, [study.id]: other } }, { subjectId: asElementId("sys-san") });
    expect("refused" in result).toBe(true);
  });

  it.each(["VPC", "2021 Virginia Plumbing Code", "International Plumbing Code 2021"])("recognizes %s with edition 2021", (value) => {
    const study = model.elements["det-code-plumbing"];
    if (study?.kind !== "determination" || !study.determination) throw new Error("Showcase records no plumbing code");
    const other = { ...study, determination: { ...study.determination, value, edition: "2021" } };
    const result = sanitarySizingSpec({ ...model, elements: { ...model.elements, [study.id]: other } }, { subjectId: asElementId("sys-san") });
    expect("refused" in result).toBe(false);
  });

  it("withholds a drain without a matching catalog product and marks P-102 incomplete", () => {
    const seg = elementsOfKind(model.elements, "run_segment").find((s) => s.id.startsWith("san-stack-"));
    if (!seg || seg.size.shape !== "pipe") throw new Error("Missing sanitary stack");
    const unlisted = { ...seg, size: { ...seg.size, spec: "missing-product" } };
    const changed = { ...model, elements: { ...model.elements, [seg.id]: unlisted } };
    const r = builtinCalcRegistry().run({ calc: "plumbing.size_system", inputs: { system_id: "sys-san" }, model: changed, plumbingEdition: "2021" });
    if (!r.ok) throw new Error(r.reason);
    const sizing = r.run.detail as PipeSystemSizing;
    expect(sizing.proposals.some((p) => p.segmentId === seg.id)).toBe(false);
    expect(sizing.findings.some((f) => f.elementId === seg.id && f.code === "not_sized_here")).toBe(true);
    const spec = sanitarySizingSpec(changed, { subjectId: asElementId("sys-san") });
    if ("refused" in spec) throw new Error(spec.refused);
    const evaluated = evaluateCalcSheet(changed, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    expect(evaluated.values.not_checked).toBeGreaterThan(0);
    expect(evaluated.values.passes).toBe(0);
  });

  it("a fixture whose fixture units can't be read fails the sheet: its drain is reported, not sized as 0 DFU", () => {
    // The kitchenette sink's part type goes missing, so the walk can read no drainage fixture units for it.
    const sink = elementsOfKind(model.elements, "part").find((p) => p.mark === "KS-1");
    if (!sink) throw new Error("Showcase has no KS-1");
    const changed = { ...model, elements: { ...model.elements, [sink.id]: { ...sink, typeId: "type-that-is-not-in-the-model" } } } as typeof model;
    const r = builtinCalcRegistry().run({ calc: "plumbing.size_system", inputs: { system_id: "sys-san" }, model: changed, plumbingEdition: "2021" });
    if (!r.ok) throw new Error(r.reason);
    const sizing = r.run.detail as PipeSystemSizing;
    expect(sizing.findings.filter((f) => f.code === "walk" && f.elementId === sink.id)).toHaveLength(1);
    const unsized = sizing.findings.filter((f) => f.code === "not_sized_here");
    expect(unsized.length).toBeGreaterThan(0);
    expect(unsized.every((f) => f.severity === "warning")).toBe(true);
    expect(unsized.some((f) => /drains a fixture with no drainage fixture units, so it isn't sized/.test(f.message))).toBe(true);
    // The branch meets known loads downstream. Leave that common run alone, but size the unaffected stack.
    const shared = size().sizing.proposals.filter((p) => parseFloat(p.carries) > 2);
    expect(unsized.some((f) => shared.some((p) => p.segmentId === f.elementId) && /upstream load/.test(f.message))).toBe(true);
    expect(sizing.proposals.some((p) => p.segmentId.startsWith("san-stack-"))).toBe(true);
    // None of those drains is proposed a size, up or down.
    expect(sizing.proposals.filter((p) => unsized.some((f) => f.elementId === p.segmentId))).toEqual([]);

    const spec = sanitarySizingSpec(changed, { subjectId: asElementId("sys-san") });
    if ("refused" in spec) throw new Error(spec.refused);
    const evaluated = evaluateCalcSheet(changed, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    expect(evaluated.values.not_checked).toBe(1 + unsized.length);
    expect(evaluated.values).toMatchObject({ undersized: 0, level_drains: 0, beyond_table: 0, passes: 0 });
  });

  it("the riser diagram draws the piped typical unit as one fixture with its load, not as an open end", () => {
    const graph = plumbingDiagramGraph(model.elements, { systemKinds: ["sanitary", "vent"] });
    const all: (typeof graph.roots)[number][] = [];
    const walk = (n: (typeof graph.roots)[number]) => {
      all.push(n);
      n.children.forEach(walk);
    };
    graph.roots.forEach(walk);
    const unit = all.filter((n) => n.id === "lp-typical-unit-201-san");
    expect(unit.map((n) => [n.role, n.name, (n.lines ?? []).map((l) => l.text)])).toEqual([["terminal", "U-201", ["U-201", "7 DFU"]]]);
    // The header's end is the unit, so no "OPEN END" stands there, and nothing is left as an unnamed branch.
    expect(all.filter((n) => n.name === "OPEN END" && n.id.startsWith("san-stack-"))).toEqual([]);
    expect(all.filter((n) => n.name === "BRANCH")).toEqual([]);
  });

  it("roots the fully connected vent at its declared roof outlet, even with no free pipe ends", () => {
    const graph = plumbingDiagramGraph(model.elements, { systemKinds: ["vent"] });
    expect(graph.roots.find((n) => n.elementId === "vtr-1")).toMatchObject({ name: "VTR-1", role: "source" });
  });

  it("control: the block refuses a system that isn't sanitary", () => {
    const water = elementsOfKind(model.elements, "mep_system").find((s) => s.systemKind === "domestic_cold_water");
    if (!water) throw new Error("Showcase has no cold water system");
    expect(sanitarySizingSpec(model, { subjectId: water.id })).toEqual({ refused: "Sanitary drain sizing needs a sanitary pipe system" });
  });
});
