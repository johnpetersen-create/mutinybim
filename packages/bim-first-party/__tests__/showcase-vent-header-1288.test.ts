/**
 * @jest-environment node
 *
 * Showcase P-111 (#1288): three soil stacks whose stack vents join a vent
 * header to one roof terminal. The vent sizing reads each stack vent on the
 * DFU at its stack's base (VPC 2021 906.1) and the header on the sum of the
 * stacks and the length from the base of the most distant stack (904.5).
 */
import { asElementId, evaluateDiagram, sheetProof, unitSystemOf, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { analyzeVentLayout, stacksOf } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel } from "../src/seed";
import { VENT_HEADER_DRAIN_SYSTEM, VENT_HEADER_ELEVATION, VENT_HEADER_SYSTEM, VENT_HEADER_PLAN, VENT_HEADER_RISER, VENT_HEADER_SHEET, showcaseVentHeaderSheet, showcaseVentHeaderSizing } from "../src/seed/showcase-vent-header";

describe("Showcase P-111: a vent header joining three stacks", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  it("names three stacks of 8 DFU at their base", () => {
    const ours = stacksOf(m.elements).stacks.filter((s) => s.systemId === VENT_HEADER_DRAIN_SYSTEM);
    expect(ours.map((s) => [s.number, s.dfuAtBase])).toEqual([["1", 8], ["2", 8], ["3", 8]]);
  });

  it("sizes each stack vent on its stack's 8 DFU and the header on all 24, never below Table 906.1", () => {
    const proposals = showcaseVentHeaderSizing(m);
    const stackVents = proposals.filter((p) => p.ventKind === "stack_vent");
    const header = proposals.filter((p) => p.ventKind === "vent_header");
    expect(stackVents.length).toBeGreaterThanOrEqual(3);
    for (const p of stackVents) expect(p.dfu).toBe(8);
    expect(header.length).toBeGreaterThanOrEqual(1);
    for (const p of header) {
      expect(p.dfu).toBe(24);
      expect(p.stacks).toEqual(["stack 1", "stack 2", "stack 3"]);
      expect(p.governs).toMatch(/^904\.5 header, Table 906\.1/);
    }
    // Drawn 1-1/2" and sized in the seed: on 4" stacks every vent is at least 2" (half the stack), and sizing again changes nothing.
    for (const p of proposals) {
      expect(p.proposedIn).toBeGreaterThanOrEqual(2);
      expect(p.change).toBe("same");
    }
  });

  it("agrees with the venting layout rules: once sized, the vent header check (904.5) finds nothing", () => {
    const ours = analyzeVentLayout(m).findings.filter((f) => f.systemId === VENT_HEADER_SYSTEM || f.systemId === VENT_HEADER_DRAIN_SYSTEM);
    expect(ours).toEqual([]);
  });

  it("keeps a drain with the same historical ID prefix out of this sheet's group", () => {
    const run = Object.values(m.elements).find((el) => el.kind === "run_segment" && el.systemId === VENT_HEADER_SYSTEM);
    if (run?.kind !== "run_segment") throw new Error("missing vent segment");
    const other = { ...run, id: asElementId("p109-other-s1"), systemId: asElementId("other-system") };
    const model = { ...m, elements: { ...m.elements, [other.id]: other } };
    const group = showcaseVentHeaderSheet(model, []).find((c) => c.type === "assign_elements_to_group");
    if (group?.type !== "assign_elements_to_group") throw new Error("missing group assignment");
    expect(group.ids).toContain(run.id);
    expect(group.ids).not.toContain(other.id);
  });

  it("prints each stack's number on the P-111 riser, as the schedule lists it, and draws no other system there (#1120)", () => {
    const view = m.elements[VENT_HEADER_RISER];
    if (view?.kind !== "view") throw new Error("no riser view");
    const ev = evaluateDiagram(m.elements, view, unitSystemOf(m));
    if (!ev) throw new Error("no riser");
    expect(ev.texts.map((t) => t.text).filter((t) => t.startsWith("STACK")).sort()).toEqual(["STACK 1", "STACK 2", "STACK 3"]);
    const systems = ev.boxes.flatMap((b) => (b.pipe?.elementIds ?? []).flatMap((id) => {
      const el = m.elements[id];
      return el?.kind === "run_segment" ? [String(el.systemId)] : [];
    }));
    expect([...new Set(systems)]).toEqual([VENT_HEADER_DRAIN_SYSTEM]);
    const proof = sheetProof(m, VENT_HEADER_SHEET, { projectName: "MutinyBIM Showcase" });
    expect(proof.findings.filter((f) => f.kind === "collision" && f.viewId === VENT_HEADER_RISER)).toEqual([]);
    expect(proof.findings.filter((f) => f.kind === "viewport_overlap" || f.kind === "viewport_overhang")).toEqual([]);
  });

  it("raises no issue on the demo's runs, and is drawn only on its own sheet with a note from the sizing", () => {
    const ids = new Set(Object.values(m.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && (el.systemId === VENT_HEADER_SYSTEM || el.systemId === VENT_HEADER_DRAIN_SYSTEM)).map((el) => el.id));
    expect(ids.size).toBeGreaterThan(10);
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => ids.has(id)))).toEqual([]);
    expect(m.elements[VENT_HEADER_SHEET]).toMatchObject({ kind: "sheet", number: "P-111" });
    expect(m.elements[VENT_HEADER_PLAN]?.kind).toBe("view");
    expect(m.elements[VENT_HEADER_ELEVATION]?.kind).toBe("view");
    const note = Object.values(m.elements).find((el) => el.id === "note-p109-vent-header");
    const paragraphs = (note?.kind === "drawing_item" ? note.note?.paragraphs : undefined) ?? [];
    const text = paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join("\n");
    expect(text).toMatch(/24 DFU/);
    expect(text).toMatch(/needed against 1-1\/2" drawn/);
    expect(text).toMatch(/904\.5 header/);
  });
});
