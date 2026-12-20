// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet M-217: one supply system (a rooftop unit into a two-outlet fitting, a main with a
 * volume damper in every diffuser branch, capped trunk ends, a 13 7/8" wide trunk) drawn as a live
 * air schematic fitted to the width asked, with its title and notes, and as sheet 2 of 2.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, documentIndex, evaluateDiagram, frameForViewport, layoutNote, sceneToSvg, sheetViewportOverhangs, sheetViewportOverlaps, unitSystemOf, type ViewElement } from "@permitzip/bim-kernel";
import {
  AIR_SCHEMATIC_FIT_GROUP,
  AIR_SCHEMATIC_FIT_SHEET,
  AIR_SCHEMATIC_FIT_SHEET_2_VIEW,
  AIR_SCHEMATIC_FIT_SPLITTER,
  AIR_SCHEMATIC_FIT_STEPS,
  AIR_SCHEMATIC_FIT_SYSTEM,
  AIR_SCHEMATIC_FIT_UNIT,
  AIR_SCHEMATIC_FIT_VIEW,
  AIR_SCHEMATIC_FIT_WIDTH_MM,
} from "../src/seed/showcase-air-schematic-fit";

installFirstPartyAddOns();

describe("Showcase M-217: an air schematic fitted to its sheet", () => {
  const m = createShowcaseDemoModel();
  const view = (id: string): ViewElement => {
    const v = m.elements[id];
    if (v?.kind !== "view") throw new Error(`missing view ${id}`);
    return v;
  };
  const evaluate = (id: string) => {
    const ev = evaluateDiagram(m.elements, view(id), unitSystemOf(m));
    if (!ev) throw new Error(`${id} did not draw`);
    return ev;
  };
  /** Every block of text the diagram prints, laid out in the sheet font. */
  const printed = (id: string): string[] =>
    evaluate(id).items.flatMap((it) => (it.shape === "text" && it.note ? [layoutNote(it.note.paragraphs, { width: it.note.box.width, height: null, size: it.textSize ?? 2.4 }).lines.map((l) => l.pieces.map((p) => p.text).join("")).join("\n")] : []));

  it("the system is its own group, hidden everywhere but M-217", () => {
    const members = Object.values(m.elements).filter((el) => /^m217-/.test(el.id) && (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting"));
    expect(members.length).toBeGreaterThan(40);
    for (const el of members) expect("groupId" in el ? el.groupId : undefined).toBe(AIR_SCHEMATIC_FIT_GROUP);
    // The building's own air schematic leaves it out.
    const building = view("view-diag-air");
    expect(building.props?.diagram?.hints?.hidden).toContain(AIR_SCHEMATIC_FIT_SYSTEM);
    expect(printed("view-diag-air").some((t) => /P-RTU|P-VD|P-SD/.test(t))).toBe(false);
  });

  it("its schematics draw only the M-217 unit (roots), so an air system added later stays off them", () => {
    for (const id of [AIR_SCHEMATIC_FIT_VIEW, AIR_SCHEMATIC_FIT_SHEET_2_VIEW]) expect(view(id).props?.diagram?.hints?.roots).toEqual([AIR_SCHEMATIC_FIT_UNIT]);
    // Without roots the Showcase's other supply systems join the drawing, as one added by a script would.
    const { roots: _roots, ...rest } = view(AIR_SCHEMATIC_FIT_VIEW).props?.diagram?.hints ?? {};
    const everything = evaluateDiagram(m.elements, { ...view(AIR_SCHEMATIC_FIT_VIEW), props: { ...view(AIR_SCHEMATIC_FIT_VIEW).props, diagram: { kind: "air_schematic", hints: rest } } }, unitSystemOf(m));
    expect(everything!.equipment.some((id) => !/^m217-/.test(id))).toBe(true);
    expect(evaluate(AIR_SCHEMATIC_FIT_VIEW).equipment.every((id) => /^m217-/.test(id))).toBe(true);
  });

  it("every viewport on M-217 is inside the sheet's drawing area, and none overlap", () => {
    expect(sheetViewportOverhangs(m, AIR_SCHEMATIC_FIT_SHEET)).toEqual([]);
    expect(sheetViewportOverlaps(m, AIR_SCHEMATIC_FIT_SHEET)).toEqual([]);
  });

  it("the schematic fits the width asked, and its printed frame is that plus the margin", () => {
    const ev = evaluate(AIR_SCHEMATIC_FIT_VIEW);
    expect(ev.extent.max.x - ev.extent.min.x).toBeLessThanOrEqual(AIR_SCHEMATIC_FIT_WIDTH_MM);
    const vp = documentIndex(m).viewportByView.get(view(AIR_SCHEMATIC_FIT_VIEW).id);
    if (!vp) throw new Error("the fitted schematic is not placed");
    const frame = frameForViewport(m, vp, view(AIR_SCHEMATIC_FIT_VIEW));
    expect(frame.size.x).toBeLessThanOrEqual(AIR_SCHEMATIC_FIT_WIDTH_MM + 16);
    // Without the width it is wider than asked: the hint did the fitting.
    const { maxWidthMm: _fit, ...rest } = view(AIR_SCHEMATIC_FIT_VIEW).props?.diagram?.hints ?? {};
    const natural = evaluateDiagram(m.elements, { ...view(AIR_SCHEMATIC_FIT_VIEW), props: { ...view(AIR_SCHEMATIC_FIT_VIEW).props, diagram: { kind: "air_schematic", hints: rest } } }, unitSystemOf(m));
    expect(natural!.extent.max.x - natural!.extent.min.x).toBeGreaterThan(AIR_SCHEMATIC_FIT_WIDTH_MM);
  });

  it("prints its title, its numbered notes, one mark per part, caps with no airflow, and 13-7/8 for the fraction", () => {
    const texts = printed(AIR_SCHEMATIC_FIT_VIEW);
    expect(texts).toContain("SUPPLY AIR SCHEMATIC");
    expect(texts.some((t) => t.startsWith("NOTES:\n1. BALANCE EVERY VOLUME DAMPER"))).toBe(true);
    for (let k = 1; k <= AIR_SCHEMATIC_FIT_STEPS; k++) expect(texts.filter((t) => t === `P-VD${k}`)).toHaveLength(1);
    expect(texts.filter((t) => t === "P-Y")).toHaveLength(1);
    expect(evaluate(AIR_SCHEMATIC_FIT_VIEW).equipment.filter((id) => id === AIR_SCHEMATIC_FIT_SPLITTER)).toHaveLength(1);
    expect(texts.filter((t) => /\b0 CFM\b/.test(t))).toEqual([]);
    expect(texts.some((t) => t.includes('13-7/8"x10"'))).toBe(true);
    expect(texts.filter((t) => t.includes("?"))).toEqual([]);
    // Wrapped onto rows: every line that leaves a row is picked up below.
    expect(texts.filter((t) => t === "CONT. BELOW").length).toBe(texts.filter((t) => t === "CONT. FROM ABOVE").length);
    // The critical end is a diffuser, ringed once.
    expect(texts.filter((t) => t.includes("CRIT · ΔP"))).toHaveLength(1);
    expect(texts.find((t) => t.includes("CRIT · ΔP"))).toMatch(/^P-SD\d/);
  });

  it("the second sheet names the sheet each line comes from", () => {
    const texts = printed(AIR_SCHEMATIC_FIT_SHEET_2_VIEW);
    expect(texts).toContain("SUPPLY AIR SCHEMATIC (SHEET 2 OF 2)");
    expect(texts.filter((t) => t === "CONT. FROM SHEET 1").length).toBeGreaterThan(0);
    expect(texts).not.toContain("P-RTU");
  });

  it("the sheet draws, black on white, with both schematics and the plan", () => {
    const scene = buildSheetSceneFor(m, AIR_SCHEMATIC_FIT_SHEET, { projectName: "Sample Building" });
    const svg = sceneToSvg(scene, { monochrome: true });
    expect(svg).toContain("M-217");
    expect(svg).not.toMatch(/(fill|stroke)="#(?!000000|ffffff|000\b|fff\b)[0-9a-fA-F]{3,6}"/);
    const sheet = m.elements[AIR_SCHEMATIC_FIT_SHEET];
    if (sheet?.kind !== "sheet") throw new Error("no M-217");
    expect(documentIndex(m).viewportsBySheet.get(sheet.id)?.length).toBe(3);
  });

  it("leaves the air-schematic-fit example's view names and sheet numbers free, so the example runs on the Showcase", () => {
    // packages/bim-script/examples/air-schematic-fit.ts creates these; a view name or sheet number already taken refuses it.
    const names = new Set(Object.values(m.elements).flatMap((e) => (e.kind === "view" && !e.deleted ? [e.name] : [])));
    for (const name of ["Supply air schematic, as drawn", "Supply air schematic, fitted", "Supply air schematic, sheet 2 of 2"]) expect(names.has(name)).toBe(false);
    const numbers = new Set(Object.values(m.elements).flatMap((e) => (e.kind === "sheet" && !e.deleted ? [e.number] : [])));
    for (const number of ["M-602", "M-603"]) expect(numbers.has(number)).toBe(false);
    for (const id of ["sa-fit-demo", "fit-rtu", "fit-y", "fit-sd-1", "fit-vd1"]) expect(m.elements[id]).toBeUndefined();
  });
});
