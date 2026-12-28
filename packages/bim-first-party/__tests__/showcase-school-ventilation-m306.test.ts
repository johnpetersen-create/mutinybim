/**
 * @jest-environment node
 *
 * M-306: a classroom for ages 5 to 8, an art room and a gym on RTU-S1. Each
 * room's people, outdoor air and exhaust come from its space use (IMC 2021
 * Table 403.3.1.1), and the art room's use limits how much of its air may
 * return to a unit it shares with other rooms. The rooms are drawn in a copy
 * of the Showcase; the sheet prints what the ventilation engine says of them.
 */
import { buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, sheetProof, withUpgradePolicy, type Command, type ElementId, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { evaluateMultiZoneSystemFromModel, renderPressurizationTable, renderVentilationTable } from "@permitzip/bim-pack-mechanical";
import { createShowcaseDemoModel } from "../src/seed";
import { SCHOOL_VENTILATION as S, schoolDuctedExhaustStudy, schoolVentilationStudy } from "../src/seed/showcase-school-ventilation";

function run(model: ModelState, commands: readonly Command[]): ModelState {
  let state = model;
  withUpgradePolicy(
    () => true,
    () => {
      for (const command of commands) {
        const res = executeCommand(state, command);
        if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
        state = { ...res.model, revision: (state.revision + 1) as Revision };
      }
    },
  );
  return state;
}

describe("Showcase M-306 school ventilation by space use", () => {
  const model = createShowcaseDemoModel("showcase-school-ventilation");
  // The sheet's words in reading order: text notes print with non-breaking spaces, one element per wrapped line.
  const sheet = sceneToSvg(buildSheetSceneFor(model, S.sheetId, { projectName: "Showcase" }))
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[\u00a0\s]+/g, " ");

  it("prints each room's people, outdoor air and exhaust as its use sets them", () => {
    // The pipe-separated lines of the engine's table print as a table: one cell per column.
    expect(sheet).toContain("SPACE USE AREA FT² PEOPLE RP CFM/PERSON RA CFM/FT² VBZ CFM EZ VOZ CFM EXHAUST CFM VOZ BY STANDARD");
    expect(sheet).toContain("S101 CLASSROOM (AGES 5-8) Classrooms (ages 5 to 8) 900 23 10 0.12 338 1 338 — IMC 338 / 62.1 338");
    expect(sheet).toContain("S102 ART ROOM Art classrooms 1,000 20 10 0.18 380 1 380 700 IMC 380 / 62.1 380");
    expect(sheet).toContain("S103 GYM Gym, stadium and arena play areas 5,000 35 20 0.18 1,600 1 1,600 — IMC 1,600 / 62.1 1,600");
  });

  it("cites the table row each rate comes from and says the rates are not verified", () => {
    expect(sheet).toContain("S101: IMC 2021 Table 403.3.1.1 (Education: Classrooms (ages 5-8)).");
    expect(sheet).toContain("S102: IMC 2021 Table 403.3.1.1 (Education: Art classroom).");
    expect(sheet).toContain("S103: IMC 2021 Table 403.3.1.1 (Sports and amusement: Gym, stadium, arena (play area)).");
    expect(sheet).toContain("(IMC 2021 Table 403.3.1.1 note g; 403.2.1 item 4)");
    expect(sheet).toContain("None is verified against a code library record");
  });

  it("prints the recirculation check with the required exhaust and with the fan raised", () => {
    expect(sheet).toContain("With EF-S1 at 700 cfm, the exhaust the use requires: RTU-S1: up to 10.8% of its supply air can be air recirculated from S102 ART ROOM; the limit is 10%");
    expect(sheet).toContain("With EF-S1 raised to 900 cfm: RTU-S1: within the limit. Up to 8.1% of its supply air can be air recirculated from the art room (1,500 cfm supplied, less 900 cfm of exhaust); the limit is 10%.");
    // One zone, three rooms: the art room keeps its own 1,500 cfm of supply and its own two grilles, 2 × 450 cfm. 600 / 7,400 = 8.1%.
    expect(sheet).toContain("two grilles in the art room: RTU-S1: at most 8.1% of its supply air can be air from S102 ART ROOM (1,500 cfm supplied to S102 ART ROOM, less 900 cfm of credited exhaust, against 7,400 cfm of supply); the limit is 10%. EF-S2 takes 900 cfm from S102 ART ROOM through EG-S1 and EG-S2.");
    expect(sheet).toContain("RTU-S1 outdoor air: 3,000 cfm against a required intake of 2,472 cfm (meets).");
  });

  it("prints what loads take when the use comes from a firm's own code table", () => {
    expect(sheet).toContain("Classrooms (ages 5-8) Classrooms (ages 5 to 8) Row name 120 (use) 0.71 (use) 0.60 (use)");
    // 369 W: EnergyPlus's exercise rate. The built-in gym row has no lighting or equipment value.
    expect(sheet).toContain("Gym, stadium, arena (play area) Gym, stadium and arena play areas Row name 369 (use) 0.64 (general default) 0.75 (general default)");
    expect(sheet).toContain("Maker space None: not recognized — 120 (general default) 0.64 (general default) 0.75 (general default)");
    expect(sheet).toContain("Maker space Art classrooms Stated link 120 (use) 0.64 (general default) 0.75 (general default)");
  });

  it("prints both counts of an entered occupancy, and a footnote with its reason and approval", () => {
    // Gym: 5,000 ft² × 7 per 1,000 = 35 by the table, 12 entered: 20 × 12 + 0.18 × 5,000 = 1,140 cfm, over Ez 0.8 = 1,425 cfm.
    expect(sheet).toContain("S103 GYM Gym, stadium and arena play areas 5,000 12 (table 35) [2] 20 0.18 1,140 0.8 [3] 1,425");
    expect(sheet).toContain("S101 CLASSROOM (AGES 5-8) Classrooms (ages 5 to 8) 900 30 (table 23) [1] 10 0.12 408");
    expect(sheet).toContain("[1] S101 CLASSROOM (AGES 5-8): 30 people entered, 7 more than the table's 23. Owner's count: Two sections share the room for testing. Reference: Owner's program.");
    expect(sheet).toContain("[2] S103 GYM: 12 people entered, 23 fewer than the table's 35. Owner's count: Classes are limited to 12 people. Reference: Owner's class schedule. Approval requested from the code official, not granted yet (IMC 2021 403.3.1.1, Exception (not verified)).");
    expect(sheet).toContain("[3] S103 GYM: Ez cooling 1 (Ceiling supply of cool air), heating 0.8 (Ceiling supply of warm air, ceiling return). Heating supply governs.");
    expect(sheet).toContain("Occupant diversity (D): D = 0.8, stored on RTU-S1: Gym classes come from the classrooms.");
    expect(sheet).toContain("Check: The same absent people may be credited twice: D = 0.8 lowers the system's people, and S103 GYM (12 people, 35 by the table) is already designed for fewer people than the table.");
    // Vou = 0.8 × (300 + 200 + 240) + (108 + 180 + 900) = 1,780 cfm; Xs = 1,780 / 8,300 = 0.2145.
    // Cooling: art Zp 380 / 1,500 = 0.2533, Ev 0.9611, 1,852 cfm. Heating: gym Zp 1,425 / 5,000 = 0.285, Ev 0.9295, 1,915 cfm.
    expect(sheet).toContain("heating supply needs 1,915.1 cfm (Ev 0.9295, critical zone School · Gym). Heating supply governs.");
    expect(sheet).toContain("RTU-S1 outdoor air: 3,000 cfm against a required intake of 1,915 cfm (meets).");
  });

  it("compares the unit with what its system needs when its rooms are one zone", () => {
    // D = 0.8: Vou = 0.8 × (230 + 200 + 700) + (108 + 180 + 900) = 2,092 cfm. Xs = 2,092 / 7,400 = 0.2827; classroom Zp 338 / 900 = 0.3756, Ev 0.9071.
    // Vot = 2,092 / 0.9071 = 2,306 cfm. The rooms' Voz add up to 338 + 380 + 1,600 = 2,318, which 2,310 was held to.
    expect(sheet).toContain("CASE TOTAL VOZ CFM VOZ BY STANDARD UNIT UNIT OUTDOOR AIR CFM UNIT NEEDS CFM RESULT");
    expect(sheet).toContain("2,310 cfm of outdoor air 2,318 IMC 2,318 / 62.1 2,318 RTU-S1 2,310 2,306 enough");
    expect(sheet).toContain("2,200 cfm of outdoor air 2,318 IMC 2,318 / 62.1 2,318 RTU-S1 2,200 2,306 SHORT");
    // RTU-S2 brings the gym no outdoor air while heating, so RTU-S1 carries all of it: 2,472 cfm, not its 80% share's 2,234.
    expect(sheet).toContain("While heating, only RTU-S1 brings outdoor air to S103 GYM, so the room's whole need is counted for it then. It needs 2,472 cfm while heating (short).");
    // Warm supply air at Ez 0.8 in the gym needs more, and gets a verdict once RTU-S1 states an outdoor airflow for heating.
    expect(sheet).toContain("Ez 0.8 in the gym, heating airflow not stated 2,718 IMC 2,718 / 62.1 2,718 RTU-S1 2,310 2,306 (2,370 with warm supply air) not compared");
    expect(sheet).toContain("The same, 2,400 cfm for heating 2,718 IMC 2,718 / 62.1 2,718 RTU-S1 2,310 (2,400 with warm supply air) 2,306 (2,370 with warm supply air) enough");
    expect(sheet).toContain("The same, 2,350 cfm for heating 2,718 IMC 2,718 / 62.1 2,718 RTU-S1 2,310 (2,350 with warm supply air) 2,306 (2,370 with warm supply air) SHORT");
    expect(sheet).toContain("2,310 cfm, no airflow stated in the gym 2,318 IMC 2,318 / 62.1 2,318 RTU-S1 2,310 — not compared");
    expect(sheet).toContain("the supply airflow of S103 GYM isn't stated");
  });

  it("splits the gym between two units, and doesn't count the second one's ceiling return grille as supply", () => {
    // Gym 1,600 × 5,000 / 6,250 = 1,280 cfm. Vou = 338 + 380 + 1,280 = 1,998; Xs = 0.27; classroom Zp 0.3756, Ev 0.8944; 2,234 cfm.
    expect(sheet).toContain("S103 GYM is shared with RTU-S2. RTU-S1 brings 80% of the supply air there");
    expect(sheet).toContain("RTU-S1 outdoor air: 3,000 cfm against a required intake of 2,234 cfm (meets).");
  });

  it("fits the sheet", () => {
    expect(sheet).toContain("M-306");
    const { counts } = sheetProof(model, S.sheetId, { projectName: "Showcase" });
    expect(counts.viewport_overhang).toBe(0);
    expect(counts.title_block_overflow).toBe(0);
    expect(counts.collision).toBe(0);
  });

  it("prints no measurement a metric model would take for one of its own in feet", () => {
    // The study is stored words in the units it was drawn in; the area's unit is in the column head.
    const metric = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!metric.ok) throw new Error(metric.error.message);
    const leaks = sheetProof(metric.model, S.sheetId, { projectName: "Showcase" }).findings.filter((f) => f.kind === "unit_leak" && f.source === "generated");
    expect(leaks).toEqual([]);
  });

  it("saves none of the study's rooms, zones or equipment in the campus", () => {
    for (const id of [...Object.values(S.spaces), ...Object.values(S.zones), S.unitId, S.fanId]) expect(model.elements[id]).toBeUndefined();
  });

  describe("the study, drawn in a copy", () => {
    const { asDrawn, fanRaised } = schoolVentilationStudy(model, run);
    const unit = S.unitId as ElementId;

    it("withholds both grilles' exhaust when the roof fan discharge is capped or reserved for later", () => {
      const ducted = schoolDuctedExhaustStudy(asDrawn, run);
      const check = (m: ModelState) => evaluateMultiZoneSystemFromModel(m.elements, unit, { standard: "imc" }).recirculation;
      const before = check(ducted);
      expect(before).toMatchObject({ status: "within", groups: [{ exhaustCfm: 900, returnedCfm: 600 }] });
      for (const status of ["capped", "future"] as const) {
        const change = { type: "set_parameters", id: "m306-ef-s2", scope: "instance" } as const;
        const closed = run(ducted, [{ ...change, connectorDispositions: { discharge: { status } } }]);
        // With no outlet, all 1,500 cfm of the art room's supply can return (20.3% of 7,400 cfm).
        expect(check(closed)).toMatchObject({ status: "over", groups: [{ exhaustCfm: 0, returnedCfm: 1500 }] });
        const restored = run(closed, [{ ...change, connectorDispositions: { discharge: null } }]);
        expect(check(restored)).toEqual(before);
      }
    });

    it("pins each room's use from the library", () => {
      const useOf = (id: string) => {
        const space = asDrawn.elements[id];
        return space?.kind === "space" ? space.use?.useId : undefined;
      };
      expect(useOf(S.spaces.classroom)).toBe("classroom_5_8");
      expect(useOf(S.spaces.art)).toBe("art_classroom");
      expect(useOf(S.spaces.gym)).toBe("gym_play_area");
    });

    it("reads the art room's table and its required exhaust against the fan drawn in it", () => {
      expect(renderVentilationTable(asDrawn, { kind: "ventilation", scope: { kind: "zone", zoneId: S.zones.art as ElementId } }).text).toContain("Total outdoor air 380 cfm; exhaust 700 cfm (IMC 2021).");
      const balance = renderPressurizationTable(asDrawn, { kind: "pressurization", scope: { kind: "zone", zoneId: S.zones.art as ElementId } }).text;
      expect(balance).toContain("EF-S1 | Exhaust | School · Art room | −700");
      expect(balance).toContain("exhaust required 700 cfm");
    });

    it("warns that too much of the art room's air can return to the shared unit, until the fan is raised", () => {
      const before = evaluateMultiZoneSystemFromModel(asDrawn.elements, unit, { standard: "imc" });
      expect(before.unitComparison).toBe("meets");
      expect(before.recirculation).toMatchObject({ status: "over", groups: [{ maxSupplyFraction: 0.1, spaceIds: [S.spaces.art], suppliedCfm: 1500, exhaustCfm: 700, returnedCfm: 800, within: false }] });
      const warnings = before.issues.filter((i) => i.severity === "warning");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.cite?.map((c) => c.clause)).toEqual(["Table 403.3.1.1 note g; 403.2.1 item 4"]);

      const after = evaluateMultiZoneSystemFromModel(fanRaised.elements, unit, { standard: "imc" });
      expect(after.recirculation).toMatchObject({ status: "within", groups: [{ exhaustCfm: 900, returnedCfm: 600, within: true }] });
      expect(after.issues.filter((i) => i.severity === "warning")).toHaveLength(0);
    });
  });
});
