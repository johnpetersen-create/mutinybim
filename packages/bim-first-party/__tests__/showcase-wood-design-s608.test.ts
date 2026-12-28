/**
 * @jest-environment node
 *
 * Showcase S-608: a residential window header designed and a wall's studs checked from the framing (2018 NDS ASD), both designs saved beside the framing and the selected header size applied.
 */
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { commandSchema, executeCommand, sheetProof, unitSystemOf, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { cutList, FRAMING_KEYS, openingOverrideValues, saveWoodDesignCommand, wallFramingOf, WOOD_DESIGN_REVIEW_RULE_ID, woodDesignRecords, woodDesignSheetSpec, woodDesignState } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { S608_HEADER_LOADS, S608_STUD_LOADS, WOOD_DESIGN_GROUP, WOOD_DESIGN_IDS, WOOD_DESIGN_SHEET } from "../src/seed/showcase-wood-design";

const model = createShowcaseDemoModel("showcase-s608");
const ids = WOOD_DESIGN_IDS;

describe("Showcase S-608: wood header and stud design", () => {
  it("stores both designs, current, with the header's selected size applied to the framing", () => {
    const records = woodDesignRecords(model.elements, ids.framing);
    expect(records.map((r) => [r.member, r.status, r.selected, r.framingSize])).toEqual([["header", "selected", "2-2x10", "2-2x10"], ["stud", "passes", "2x6", null]]);
    for (const r of records) {
      const state = woodDesignState(model.elements, r, unitSystemOf(model));
      expect(state.stale).toBe(false);
    }
    expect(woodDesignState(model.elements, records[0]!, unitSystemOf(model)).applied).toBe(true);
    const framing = withModelStatePacks(model, () => wallFramingOf(model.elements, model.elements[ids.framing]!));
    expect(cutList(framing!.members).find((c) => c.role === "header")).toMatchObject({ size: "2x10", count: 2 });
  });

  const findings = (m: ModelState) => withModelStatePacks(m, () => {
    const engine = new LintEngine();
    engine.build(m, []);
    return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === WOOD_DESIGN_REVIEW_RULE_ID && f.elementIds.includes(ids.framing)).map((f) => `${f.severity}: ${f.message}`);
  });
  const edit = (m: ModelState, command: Command): ModelState => {
    // As a current model server takes it.
    const res = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!res.ok) throw new Error(res.error.message);
    return res.model;
  };
  const resave = (m: ModelState, openingId: string | null, input: Record<string, unknown>): ModelState => {
    const record = woodDesignRecords(m.elements, ids.framing).find((r) => r.openingId === openingId);
    if (!record) throw new Error("S-608 record missing");
    return edit(m, commandSchema.parse(saveWoodDesignCommand({ framingId: ids.framing, openingId, input: { ...record.input, ...input }, savedAt: "t", revision: "B" })));
  };

  it("raises no wood design finding on its framing", () => {
    expect(findings(model)).toEqual([]);
  });

  it("flags both designs once the framing changes under them", () => {
    const onePlate = edit(model, { type: "set_element_values", elementIds: [ids.framing], values: { [FRAMING_KEYS.topPlates]: 1 } });
    expect(findings(onePlate).sort()).toEqual([
      expect.stringMatching(/^warning: The W1 header design is stale: .*max_depth_in was 21\.024, now 22\.524/),
      expect.stringMatching(/^warning: The stud design is stale: .*length_in was 103\.5, now 105/),
    ]);
  });

  it("ran under the Showcase's NDS 2018 Code of Record, and flags both designs when it moves to NDS 2024", () => {
    for (const r of woodDesignRecords(model.elements, ids.framing)) expect(r.codeOfRecord).toMatchObject({ determinationId: "det-code-structural-nds", edition: "2018" });
    const old = model.elements["det-code-structural-nds"];
    if (old?.kind !== "determination") throw new Error("Missing the Showcase NDS Code of Record");
    const to2024 = edit(model, {
      type: "supersede_determination", determinationId: old.id, newDeterminationId: "det-code-structural-nds-2024",
      title: "Structural Code of Record — NDS 2024", value: "NDS 2024",
      inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: "2024" }, { key: "jurisdiction", value: "US-VA" }, { key: "source_reference", value: "Synthetic Showcase Data Hall Code Study record; illustrative only" }],
      reasoning: "Test: the project moves to NDS 2024.", decidedBy: "K. Example, PE", decidedAt: "2026-12-23T12:00:00Z", edition: "2024", confidence: "high",
    } as Command);
    expect([...findings(to2024)].sort()).toEqual([
      "warning: The W1 header design is stale: The NDS Code of Record changed since the design: NDS 2018, now NDS 2024.",
      "warning: The stud design is stale: The NDS Code of Record changed since the design: NDS 2018, now NDS 2024.",
    ]);
  });

  it("flags a header size set by hand that differs from the design's", () => {
    const values = openingOverrideValues({ [ids.window]: { headerSize: "2-2x12" } });
    if (!values) throw new Error("override does not fit");
    expect(findings(edit(model, { type: "set_element_values", elementIds: [ids.framing], values }))).toEqual([expect.stringMatching(/selected 2-2x10, but the framing uses 2-2x12/)]);
  });

  it("flags a header design where no size passes and a stud check that fails", () => {
    const heavy = resave(resave(model, ids.window, { live_plf: S608_HEADER_LOADS.live_plf * 12 }), null, { live_lbf: S608_STUD_LOADS.live_lbf * 30 });
    expect(findings(heavy).sort()).toEqual([expect.stringMatching(/^error: The W1 header design: no candidate size passes/), expect.stringMatching(/^error: The stud design: 2x6 is over a limit/)]);
  });

  it("prints both calc sheets, each labelled not for construction", () => {
    withModelStatePacks(model, () => {
      const header = woodDesignSheetSpec(model, { subjectId: ids.framing as never, options: { opening: ids.window } });
      const studs = woodDesignSheetSpec(model, { subjectId: ids.framing as never });
      if ("refused" in header || "refused" in studs) throw new Error("S-608 calc sheet refused");
      expect(header.title).toBe("Header design W1 header: 2-2x10");
      expect(header.sections?.[1]?.rows.map((r) => [r[0], r[1]])).toEqual([["2-2x6", "FAILS"], ["2-2x8", "FAILS"], ["2-2x10", "PASSES"], ["2-2x12", "PASSES"]]);
      for (const spec of [header, studs]) expect(spec.citations.some((c) => c.section === "Not for construction")).toBe(true);
    });
  });

  it("is hidden outside its sheet and kept out of the building's wall schedule", () => {
    expect(model.elements[WOOD_DESIGN_GROUP]).toMatchObject({ entry: { type: "group", defaultVisibility: "hide" } });
    const schedule = model.elements["view-sched-walls"];
    if (schedule?.kind !== "view" || !schedule.props?.scheduleV2) throw new Error("A-103 wall schedule missing");
    const rows = openScheduleWithFallback(model, schedule.props.scheduleV2, { viewId: schedule.id, revision: model.revision }).rows();
    expect(rows.rowElementIds?.flat()).not.toContain(ids.wall);
  });

  it("prints with nothing overlapping or cut off", () => {
    const proof = sheetProof(model, WOOD_DESIGN_SHEET, { projectName: "Showcase" });
    expect(proof.counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});
