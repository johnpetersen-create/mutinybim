/**
 * @jest-environment node
 *
 * Showcase S-607: wood wall framing derived from a 16 ft x 12 ft room of 2x6 walls with a door and a window.
 */
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { resolveViewProps, sheetProof, visibleViewLevelElements, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { cutList, FRAMING_KEYS, WALL_FRAMING_ERRORS_RULE_ID, WALL_FRAMING_REVIEW_RULE_ID, wallFramingOf } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { WALL_FRAMING_GROUP, WALL_FRAMING_IDS, WALL_FRAMING_SHEET, WALL_FRAMING_TEMPLATE, WALL_FRAMING_VIEWS } from "../src/seed/showcase-wall-framing";

const model = createShowcaseDemoModel("showcase-s607");

describe("Showcase S-607: wood wall framing", () => {
  it("frames all four walls completely, with the window's override and every corner joined", () => {
    withModelStatePacks(model, () => {
      const reads = WALL_FRAMING_IDS.framing.map((id) => {
        const el = model.elements[id];
        if (!el) throw new Error(`${id} missing`);
        const read = wallFramingOf(model.elements, el);
        if (!read) throw new Error(`${id} doesn't read as framing`);
        return read;
      });
      for (const r of reads) {
        expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
        expect(r.complete).toBe(true);
        expect(r.saved).toBe(false);
      }
      // Two corners each: the through wall carries a corner stud, the butting one doesn't.
      expect(reads.flatMap((r) => r.members).filter((m) => m.role === "corner_stud")).toHaveLength(4);
      const north = reads[2]!;
      const header = cutList(north.members).find((c) => c.role === "header");
      expect(header).toMatchObject({ size: "2x12", count: 2 });
      expect(north.members.filter((m) => m.role === "jack_stud")).toHaveLength(4);
      const south = reads[0]!;
      expect(south.members.filter((m) => m.role === "bottom_plate")).toHaveLength(2);
    });
  });

  const framingFindings = (m: ModelState) => withModelStatePacks(m, () => {
    const engine = new LintEngine();
    engine.build(m, []);
    const mine = new Set<string>(WALL_FRAMING_IDS.framing);
    return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.some((id) => mine.has(id)));
  });

  it("the checks find nothing on the sheet's complete framing", () => {
    expect(framingFindings(model).map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
  });

  it("the checks report a missing stud size and a window jammed into a corner as errors, a defaulted sill as a warning", () => {
    // Edit the stored values directly: the checks read what is stored, whoever wrote it.
    const [south = "", , north = ""] = WALL_FRAMING_IDS.framing;
    const s = model.elements[south]!;
    const w = model.elements[WALL_FRAMING_IDS.window]!;
    if (s.kind !== "component" || w.kind !== "opening") throw new Error("S-607 elements changed kind");
    const { [FRAMING_KEYS.studSize]: _gone, ...rest } = s.values ?? {};
    // The north wall runs west from its start corner: centre the 5 ft window 2 ft 8 in. along it, 2 in. from the corner.
    const along = Math.round(32 * 25.4);
    const jammed: ModelState = { ...model, elements: { ...model.elements, [south]: { ...s, values: rest }, [w.id]: { ...w, offset: along, position: { x: w.position.x + (w.offset - along), y: w.position.y } } } };
    const errors = framingFindings(jammed);
    expect(errors.map((f) => [f.rule, f.severity, f.elementIds[0]]).sort()).toEqual([
      [WALL_FRAMING_ERRORS_RULE_ID, "error", north], [WALL_FRAMING_ERRORS_RULE_ID, "error", south],
    ]);
    expect(errors.find((f) => f.elementIds[0] === south)!.message).toMatch(/stud size/);
    const refused = errors.find((f) => f.elementIds[0] === north)!;
    expect(refused.elementIds).toContain(WALL_FRAMING_IDS.window);
    expect(refused.message).toMatch(/not framed/);

    const { "opening.sill_mm": _sill, ...noSill } = w.values ?? {};
    const defaulted = framingFindings({ ...model, elements: { ...model.elements, [w.id]: { ...w, values: noSill } } });
    expect(defaulted.map((f) => [f.rule, f.severity, f.elementIds[0]])).toEqual([[WALL_FRAMING_REVIEW_RULE_ID, "warning", north]]);
    expect(defaulted[0]!.elementIds).toContain(WALL_FRAMING_IDS.window);
  });

  it("is hidden outside its sheet and kept out of the building's wall schedule", () => {
    expect(model.elements[WALL_FRAMING_GROUP]).toMatchObject({ entry: { type: "group", defaultVisibility: "hide" } });
    const schedule = model.elements["view-sched-walls"];
    if (schedule?.kind !== "view" || !schedule.props?.scheduleV2) throw new Error("A-103 wall schedule missing");
    const rows = openScheduleWithFallback(model, schedule.props.scheduleV2, { viewId: schedule.id, revision: model.revision }).rows();
    for (const id of WALL_FRAMING_IDS.walls) expect(rows.rowElementIds?.flat()).not.toContain(id);
  });

  it("keeps its door and window out of the building's door and window schedules on A-103", () => {
    for (const [viewId, id] of [["view-sched-doors", WALL_FRAMING_IDS.door], ["view-sched-windows", WALL_FRAMING_IDS.window]] as const) {
      const schedule = model.elements[viewId];
      if (schedule?.kind !== "view" || !schedule.props?.scheduleV2) throw new Error(`${viewId} missing`);
      const rows = withModelStatePacks(model, () => openScheduleWithFallback(model, schedule.props!.scheduleV2!, { viewId: schedule.id, revision: model.revision }).rows());
      expect(rows.rowKeys.length).toBeGreaterThan(0);
      const listed = [...(rows.rowElementIds?.flat() ?? []), ...rows.rowKeys.map(String)].join(" ");
      expect(listed).not.toContain(id);
    }
  });

  it("the second 3D view follows a template that hides the walls and openings and leaves their framing", () => {
    const shown = (viewId: string) => {
      const view = model.elements[viewId];
      if (view?.kind !== "view") throw new Error(`${viewId} missing`);
      const ids = new Set<string>(withModelStatePacks(model, () => visibleViewLevelElements(model, view)).map((el) => el.id));
      return { template: resolveViewProps(model.elements, view).template?.id, ids };
    };
    const [whole, bare] = [shown(WALL_FRAMING_VIEWS.threeD), shown(WALL_FRAMING_VIEWS.bare)];
    expect([whole.template, bare.template]).toEqual([undefined, WALL_FRAMING_TEMPLATE]);
    for (const id of [...WALL_FRAMING_IDS.walls, WALL_FRAMING_IDS.door, WALL_FRAMING_IDS.window]) expect([id, whole.ids.has(id), bare.ids.has(id)]).toEqual([id, true, false]);
    for (const id of WALL_FRAMING_IDS.framing) expect([id, bare.ids.has(id)]).toEqual([id, true]);
  });

  it("prints with nothing overlapping or cut off", () => {
    const proof = sheetProof(model, WALL_FRAMING_SHEET, { projectName: "Showcase" });
    expect(proof.counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});
