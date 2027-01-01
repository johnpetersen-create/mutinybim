/**
 * @jest-environment node
 *
 * Showcase S-610: wood roof framing derived from a gable on a south eave beam and north wall and a ridge beam on posts, with a rafter and
 * a ridge beam piece checked under the NDS 2018 Code of Record.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { commandSchema, executeCommand, sheetProof, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { gravityTransferOf, NO_FORCE, ROOF_KEYS, roofFramingOf, roofFramingSheetSpec, roofSchedule, woodDesignRecords, woodDesignSheetSpec, woodDesignState } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { ROOF_FRAMING_GROUP, ROOF_FRAMING_IDS, ROOF_FRAMING_SHEET, S610_RAFTER, S610_RIDGE } from "../src/seed/showcase-roof-framing";

const model = createShowcaseDemoModel("showcase-s610");
const ids = ROOF_FRAMING_IDS;
const IN = 25.4;
const el = (m: ModelState, id: string): BimElement => {
  const e = m.elements[id];
  if (!e) throw new Error(`${id} missing`);
  return e;
};
const read = (m: ModelState) => withModelStatePacks(m, () => roofFramingOf(m.elements, el(m, ids.framing)));
const withEl = (m: ModelState, e: BimElement): ModelState => ({ ...m, elements: { ...m.elements, [e.id]: e } });
// Keep the full campus audit for the complete model. Each edit exercises
// just the framing rules on the same model, with all nearby geometry intact.
const findings = (m: ModelState, fullAudit = false) => withModelStatePacks(m, () => {
  const engine = new LintEngine(fullAudit ? null : activeLintRules().filter(r => r.id.startsWith("struct.roof_framing_")));
  engine.build(m, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.includes(ids.framing));
});

describe("Showcase S-610: wood roof framing", () => {
  it("frames both planes on the eave beam, north wall and ridge beam, with 2 in. heels and 4 in. seats", () => {
    const r = read(model);
    expect(r?.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r?.complete).toBe(true);
    const rows = roofSchedule(r?.members ?? []).map((x) => `${x.role} ${x.size} x${x.count}`);
    expect(rows).toEqual(expect.arrayContaining(["rafter 2x8 x48", "ridge_beam 2x12 x9", "post 6x6 x4"]));
    const r5 = r?.members.find((m) => m.key === S610_RAFTER);
    expect(r5?.heelMm).toBeCloseTo(2 * IN, 0);
    expect(r5?.bearingMm?.[0]).toBeCloseTo(4 * IN, 0);
    expect(r5?.bearsOn).toEqual([ids.beam, "RB1"]);
  });

  it("carries the south eave to its two timber posts and strip, without a third bearing on the infill", () => {
    const path = withModelStatePacks(model, () => gravityTransferOf(model.elements, el(model, ids.transfer)));
    if (!path) throw Error("Missing S-610 roof transfer");
    expect(path.result.foundations.map(f => f.id)).toEqual(expect.arrayContaining([ids.strip, ids.ridgeStrip, ids.northStrip]));
    expect(path.findings.filter(f => f.severity === "error")).toEqual([]);
    expect(path.complete).toBe(true);
    const beam = path.result.spans.find(s => s.id === ids.beam)!;
    expect(beam.between).toEqual([]);
    expect(beam.supports).toEqual(ids.posts.map(id => ({ kind: "node", id })));
    const strip = path.result.foundations.find(f => f.id === ids.strip)!;
    expect(strip.from).toEqual([...ids.posts].sort());
    expect(strip.load.dead).toBeGreaterThan(0);
    expect(strip.load.dead).toBeCloseTo(beam.reactionA.dead + beam.reactionB.dead, 6);
    for (const id of [ids.ridgeStrip, ids.northStrip]) {
      expect(path.result.foundations.find(f => f.id === id)?.load.dead).toBeGreaterThan(0);
    }
    expect(path.result.handoffs).toEqual([]);
    expect(path.result.equilibrium.residual).toEqual(NO_FORCE);
  });

  it("the checks find nothing on the sheet's complete framing", () => {
    expect(findings(model, true).map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
  });

  it("lists each pitch as a rise in 12, and in degrees in a metric model", () => {
    const pitches = (m: ModelState) => withModelStatePacks(m, () => {
      const spec = roofFramingSheetSpec(m, { subjectId: ids.framing } as Parameters<typeof roofFramingSheetSpec>[1]);
      if ("refused" in spec) throw new Error(spec.refused);
      return new Set((spec.sections ?? []).flatMap((s) => { const at = s.headers.indexOf("Pitch"); return at < 0 ? [] : s.rows.map((r) => r[at]); }));
    });
    expect(pitches(model)).toEqual(new Set(["6/12", "level"]));
    expect(pitches({ ...model, settings: { ...model.settings, unitSystem: "metric" } })).toEqual(new Set(["26.6°", "level"]));
  });

  it.each([
    [0.1666, "16.66%", "2/12"],
    [0.16666, "16.67%", "2/12"],
    [0.25 / 12, "2.08%", "0.25/12"],
    [2 / 12, "9.5°", "2/12"],
  ] as const)("agrees on the pitch of the roof planes and their rafters at rise %s", (rise, metric, imperial) => {
    const roof = el(model, ids.roof);
    const changed = withEl(model, { ...roof, slope: { directionDeg: 90, rise } } as BimElement);
    for (const unitSystem of ["imperial", "metric"] as const) {
      const m = { ...changed, settings: { ...changed.settings, unitSystem } };
      const spec = withModelStatePacks(m, () => roofFramingSheetSpec(m, { subjectId: ids.framing } as Parameters<typeof roofFramingSheetSpec>[1]));
      if ("refused" in spec) throw new Error(spec.refused);
      const planes = spec.sections?.find((s) => s.title === "Roof planes")?.rows ?? [];
      const cuts = spec.sections?.find((s) => s.title.startsWith("Cut list"))?.rows.filter((r) => r[1] === "rafter") ?? [];
      const expected = unitSystem === "metric" ? metric : imperial;
      expect(planes.map((row) => row[1])).toEqual([expected, expected]);
      expect(cuts.length).toBeGreaterThan(0);
      expect(new Set(cuts.map((row) => row[3]))).toEqual(new Set([expected]));
    }
  });

  it("reports an unstated spacing as an error and a wall too low to seat the rafters", () => {
    const f = el(model, ids.framing);
    if (f.kind !== "component") throw new Error("S-610 framing changed kind");
    const { [ROOF_KEYS.spacing]: _gone, ...rest } = f.values ?? {};
    expect(findings(withEl(model, { ...f, values: rest })).some((x) => x.rule === "struct.roof_framing_inputs")).toBe(true);
    const w = el(model, ids.walls[1]);
    if (w.kind !== "wall") throw new Error("S-610 wall changed kind");
    const low = findings(withEl(model, { ...w, height: w.height - 6 * IN }));
    expect(low.some((x) => x.rule === "struct.roof_framing_inputs" && /No listed wall under R\d+-f1/.test(x.message))).toBe(true);
  });

  it("reports a ridge board's thrust for review", () => {
    // The same rafters on a ridge board: it carries nothing, so they push out at the walls.
    const f = el(model, ids.framing);
    if (f.kind !== "component") throw new Error("S-610 framing changed kind");
    const board = findings(withEl(model, { ...f, values: { ...f.values, [ROOF_KEYS.ridge]: "board" } }));
    const review = board.filter((x) => x.rule === "struct.roof_framing_review");
    expect(review.some((x) => x.severity === "warning" && /^The rafters meet ridge board /.test(x.message))).toBe(true);
  });

  it("reports a beam pushed through the rafters, and cuts nothing", () => {
    // A 5-1/2 x 12 in. beam under rafter R8's line, rising into the rafters.
    const res = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "create_element", elementId: "s610-clash-beam", levelId: "L1", kind: "beam",
      placement: { kind: "line", start: { x: 850_000 + (0.75 + 16 * 7) * IN, y: 820_000 + 24 * IN }, end: { x: 850_000 + (0.75 + 16 * 7) * IN, y: 820_000 + 120 * IN }},
      size: { widthMm: 140, depthMm: 286 }, baseOffsetMm: 140 * IN, values: { "material.id": "architecture.wood" },
    } as Command));
    if (!res.ok) throw new Error(res.error.message);
    const clash = findings(res.model).filter((x) => x.rule === "struct.roof_framing_clash");
    expect(clash.length).toBeGreaterThan(0);
    expect(clash[0]?.message).toMatch(/^Roof framing member R8-f0 \(rafter, 2x8\) overlaps/);
    expect(read(res.model)?.members.length).toBe(read(model)?.members.length);
  });

  it("keeps the rafter and ridge designs current under NDS 2018, and the rafter's stale once the rafters change", () => {
    const records = withModelStatePacks(model, () => woodDesignRecords(model.elements, ids.framing));
    expect(records.map((r) => r.memberKey).sort()).toEqual([S610_RAFTER, S610_RIDGE].sort());
    for (const r of records) {
      expect(r.member).toBe("roof_member");
      expect(r.status).toBe("passes");
      expect(r.codeOfRecord.edition).toBe("2018");
      expect(withModelStatePacks(model, () => woodDesignState(model.elements, r)).stale).toBe(false);
    }
    // The ridge design is of all three plies, so it carries the whole 12 ft of roof: 12 and 20 psf.
    expect(records.find((r) => r.memberKey === S610_RIDGE)?.input).toMatchObject({ plies: 3, dead_plf: 12 * 12, live_plf: 12 * 20 });
    expect(records.find((r) => r.memberKey === S610_RAFTER)?.input).toMatchObject({ bearing_seat_in: 2, stated_bearing_at: "the end, hung from RB1" });
    const f = el(model, ids.framing);
    if (f.kind !== "component") throw new Error("S-610 framing changed kind");
    const rafter = records.find((r) => r.memberKey === S610_RAFTER);
    if (!rafter) throw new Error("no rafter design");
    const deeper = withEl(model, { ...f, values: { ...f.values, [ROOF_KEYS.rafterSize]: "2x10" } });
    const s = withModelStatePacks(deeper, () => woodDesignState(deeper.elements, rafter));
    expect(s.stale).toBe(true);
    expect(s.reasons.join(" ")).toMatch(/depth_in/);
  });

  it("prints the schedule and both designs as calc blocks", () => {
    withModelStatePacks(model, () => {
      const sched = roofFramingSheetSpec(model, { subjectId: ids.framing as never, options: {} });
      if ("refused" in sched) throw new Error(sched.refused);
      expect(sched.sections?.map((s) => s.title)).toEqual(expect.arrayContaining(["Member schedule"]));
      for (const member of [S610_RAFTER, S610_RIDGE]) {
        const d = woodDesignSheetSpec(model, { subjectId: ids.framing as never, options: { member } });
        if ("refused" in d) throw new Error(d.refused);
        expect(d.title).not.toMatch(/STALE/);
        expect(d.citations.map((c) => c.section)).toContain("Not for construction");
      }
    });
  });

  it("is hidden outside its sheet and kept out of the building's wall schedule", () => {
    expect(model.elements[ROOF_FRAMING_GROUP]).toMatchObject({ entry: { type: "group", defaultVisibility: "hide" } });
    const schedule = model.elements["view-sched-walls"];
    if (schedule?.kind !== "view" || !schedule.props?.scheduleV2) throw new Error("A-103 wall schedule missing");
    const rows = openScheduleWithFallback(model, schedule.props.scheduleV2, { viewId: schedule.id, revision: model.revision }).rows();
    for (const w of ids.walls) expect(rows.rowElementIds?.flat()).not.toContain(w);
  });

  it("prints with nothing overlapping or cut off", () => {
    const proof = sheetProof(model, ROOF_FRAMING_SHEET, { projectName: "Showcase" });
    expect(proof.counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });

  it("prints the scheduled spacing in model units once the model is metric", () => {
    const r = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!r.ok) throw new Error(r.error.message);
    const proof = sheetProof(r.model, ROOF_FRAMING_SHEET, { projectName: "Showcase" });
    expect(proof.findings.filter((f) => f.kind === "unit_leak").map((f) => f.message)).toEqual([]);
  });
});
