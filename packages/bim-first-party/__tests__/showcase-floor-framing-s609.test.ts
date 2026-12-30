/**
 * @jest-environment node
 *
 * Showcase S-609: wood floor framing derived from a Level 2 deck with a stair hole, on two walls and a girder on two posts and an end wall,
 * with a joist and the hole's header checked under the NDS 2018 Code of Record.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { commandSchema, executeCommand, sheetProof, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { FLOOR_KEYS, floorFramingOf, floorFramingSheetSpec, floorSchedule, woodDesignRecords, woodDesignSheetSpec, woodDesignState } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { FLOOR_FRAMING_GROUP, FLOOR_FRAMING_IDS, FLOOR_FRAMING_SHEET, S609_HEADER, S609_JOIST } from "../src/seed/showcase-floor-framing";

const model = createShowcaseDemoModel("showcase-s609");
const ids = FLOOR_FRAMING_IDS;
const el = (m: ModelState, id: string): BimElement => {
  const e = m.elements[id];
  if (!e) throw new Error(`${id} missing`);
  return e;
};
const read = (m: ModelState) => withModelStatePacks(m, () => floorFramingOf(m.elements, el(m, ids.framing)));
const withEl = (m: ModelState, e: BimElement): ModelState => ({ ...m, elements: { ...m.elements, [e.id]: e } });

const findings = (m: ModelState) => withModelStatePacks(m, () => {
  const engine = new LintEngine();
  engine.build(m, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.includes(ids.framing));
});

describe("Showcase S-609: wood floor framing", () => {
  it("frames the whole floor round the hole, on the walls and the girder", () => {
    const r = read(model);
    expect(r?.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r?.complete).toBe(true);
    const rows = floorSchedule(r?.members ?? []).map((x) => `${x.role} ${x.size} x${x.count}`);
    expect(rows).toEqual(expect.arrayContaining(["girder 2x10 x6", "post 4x4 x2", "header 2x10 x4", "trimmer 2x10 x8", "rim_joist 2x10 x2", "band_joist 2x10 x2"]));
    const seated = r?.members.filter((m) => m.role === "girder" && m.bearsOn?.[1] === ids.walls[2]) ?? [];
    expect(seated).toHaveLength(3);
    for (const ply of seated) expect(Math.abs((ply.bearingMm?.[1] ?? 0) - 8 * 25.4)).toBeLessThan(1);
    expect(r?.members.some((m) => m.key === S609_JOIST)).toBe(true);
    expect(r?.members.filter((m) => m.role === "tail_joist").length).toBe(4);
    expect(r?.members.filter((m) => m.role === "blocking").length).toBeGreaterThan(0);
  });

  it("the checks find nothing on the sheet's complete framing", () => {
    expect(findings(model).map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
  });

  it("reports an unstated spacing as an error and a support that does not reach the joists as a warning", () => {
    const f = el(model, ids.framing);
    if (f.kind !== "component") throw new Error("S-609 framing changed kind");
    const { [FLOOR_KEYS.spacing]: _gone, ...rest } = f.values ?? {};
    const noSpacing = findings(withEl(model, { ...f, values: rest }));
    expect(noSpacing.find((x) => x.rule === "struct.floor_framing_inputs")?.message).toMatch(/State joist spacing/);
    const w = el(model, ids.walls[1]);
    if (w.kind !== "wall") throw new Error("S-609 wall changed kind");
    const low = findings(withEl(model, { ...w, height: w.height - 2 * 25.4 }));
    expect(low.find((x) => x.rule === "struct.floor_framing_review")?.message).toMatch(/s609-w-east is 0'-2" below the underside of the joists/);
  });

  it("reports a beam pushed through the joists, and cuts nothing", () => {
    // A 3-1/2 x 12 in. beam on Level 2, its top at the level: through the joists between the west wall and the girder.
    const res = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "create_element", elementId: "s609-clash-beam", levelId: "L2", kind: "beam",
      placement: { kind: "line", start: { x: 820_000 + 4 * 304.8, y: 820_000 + 304.8 }, end: { x: 820_000 + 4 * 304.8, y: 820_000 + 11 * 304.8 } },
      size: { widthMm: 89, depthMm: 305 },
    } as Command));
    if (!res.ok) throw new Error(res.error.message);
    const withBeam = res.model;
    const clash = findings(withBeam).filter((x) => x.rule === "struct.floor_framing_clash");
    expect(clash.length).toBeGreaterThan(0);
    expect(clash[0]?.message).toMatch(/^Floor framing member J\d+:s609-w-west>G1 \(joist, 2x10\) overlaps/);
    expect(read(withBeam)?.members.length).toBe(read(model)?.members.length);
  });

  it("keeps the joist and header designs current under NDS 2018, and the joist's stale once the girder moves", () => {
    const records = withModelStatePacks(model, () => woodDesignRecords(model.elements, ids.framing));
    expect(records.map((r) => r.memberKey).sort()).toEqual([S609_HEADER, S609_JOIST].sort());
    for (const r of records) {
      expect(r.status).toBe("passes");
      expect(r.codeOfRecord.edition).toBe("2018");
      expect(withModelStatePacks(model, () => woodDesignState(model.elements, r)).stale).toBe(false);
    }
    // Moving the girder a foot east changes J1's span: its design is stale.
    const f = el(model, ids.framing);
    if (f.kind !== "component") throw new Error("S-609 framing changed kind");
    const joist = records.find((r) => r.memberKey === S609_JOIST);
    if (!joist) throw new Error("no joist design");
    const girders = JSON.parse(String(f.values?.[FLOOR_KEYS.girders])) as Record<string, { x: number }>;
    const g1 = girders.G1;
    if (!g1) throw new Error("no G1");
    const shifted = withEl(model, { ...f, values: { ...f.values, [FLOOR_KEYS.girders]: JSON.stringify({ G1: { ...g1, x: g1.x + 304.8 } }) } });
    const s = withModelStatePacks(shifted, () => woodDesignState(shifted.elements, joist));
    expect(s.stale).toBe(true);
    expect(s.reasons.join(" ")).toMatch(/span_ft/);
  });

  it("prints the schedule and both designs as calc blocks", () => {
    withModelStatePacks(model, () => {
      const sched = floorFramingSheetSpec(model, { subjectId: ids.framing as never, options: {} });
      if ("refused" in sched) throw new Error(sched.refused);
      expect(sched.title).toMatch(/derived from the floor/);
      expect(sched.sections?.map((s) => s.title)).toEqual(["Member schedule", "Cut list (to the nearest 1/8 in.)", "Openings"]);
      for (const member of [S609_JOIST, S609_HEADER]) {
        const d = woodDesignSheetSpec(model, { subjectId: ids.framing as never, options: { member } });
        if ("refused" in d) throw new Error(d.refused);
        expect(d.title).not.toMatch(/STALE/);
        expect(d.citations.map((c) => c.section)).toContain("Not for construction");
      }
    });
  });

  it("is hidden outside its sheet and kept out of the building's wall schedule", () => {
    expect(model.elements[FLOOR_FRAMING_GROUP]).toMatchObject({ entry: { type: "group", defaultVisibility: "hide" } });
    const schedule = model.elements["view-sched-walls"];
    if (schedule?.kind !== "view" || !schedule.props?.scheduleV2) throw new Error("A-103 wall schedule missing");
    const rows = openScheduleWithFallback(model, schedule.props.scheduleV2, { viewId: schedule.id, revision: model.revision }).rows();
    for (const w of ids.walls) expect(rows.rowElementIds?.flat()).not.toContain(w);
  });

  it("prints with nothing overlapping or cut off", () => {
    const proof = sheetProof(model, FLOOR_FRAMING_SHEET, { projectName: "Showcase" });
    expect(proof.counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });

  it("prints no feet or inches once the model is metric: the schedule, cut list and checks follow the model's units", () => {
    const r = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!r.ok) throw new Error(r.error.message);
    const proof = sheetProof(r.model, FLOOR_FRAMING_SHEET, { projectName: "Showcase" });
    // The engineer's own words (load sources, the basis note) are theirs to write; the lengths the framing and the calc print are not.
    expect(proof.findings.filter((f) => f.kind === "unit_leak" && f.source === "generated").map((f) => f.message)).toEqual([]);
    const spec = withModelStatePacks(r.model, () => floorFramingSheetSpec(r.model, { subjectId: ids.framing, options: {} } as Parameters<typeof floorFramingSheetSpec>[1]));
    if ("refused" in spec) throw new Error(spec.refused);
    expect(JSON.stringify(spec.sections)).toMatch(/ mm|\d m\b/);
  });

  it("its bearing walls follow the deck, one joist depth under it, so no partition-head gap is reported on them", () => {
    const found = withModelStatePacks(model, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "wall-top-structure-gap" && f.elementIds.some((id) => (ids.walls as readonly string[]).includes(id)));
    });
    expect(found).toEqual([]);
    const joist = read(model)?.members.find((m) => m.key === S609_JOIST);
    expect(joist?.bearingMm?.[0]).toBeGreaterThan(0);
  });
});
