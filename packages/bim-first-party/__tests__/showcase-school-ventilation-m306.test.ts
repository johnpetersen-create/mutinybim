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
    expect(sheet).toContain("SPACE USE AREA ft² PEOPLE RP cfm/PERSON RA cfm/ft² VBZ cfm EZ VOZ cfm EXHAUST cfm VOZ BY STANDARD");
    expect(sheet).toContain("S101 CLASSROOM (AGES 5-8) CLASSROOMS (AGES 5 TO 8) 900 23 10 0.12 338 1 338 — IMC 338 / 62.1 338");
    expect(sheet).toContain("S102 ART ROOM ART CLASSROOMS 1,000 20 10 0.18 380 1 380 700 IMC 380 / 62.1 380");
    expect(sheet).toContain("S103 GYM GYM, STADIUM AND ARENA PLAY AREAS 5,000 35 20 0.18 1,600 1 1,600 — IMC 1,600 / 62.1 1,600");
  });

  it("cites the table row each rate comes from and says the rates are not verified", () => {
    expect(sheet).toContain("S101: IMC 2021 TABLE 403.3.1.1 (EDUCATION: CLASSROOMS (AGES 5-8)).");
    expect(sheet).toContain("S102: IMC 2021 TABLE 403.3.1.1 (EDUCATION: ART CLASSROOM).");
    expect(sheet).toContain("S103: IMC 2021 TABLE 403.3.1.1 (SPORTS AND AMUSEMENT: GYM, STADIUM, ARENA (PLAY AREA)).");
    expect(sheet).toContain("(IMC 2021 TABLE 403.3.1.1 NOTE G; 403.2.1 ITEM 4)");
    expect(sheet).toContain("NONE IS VERIFIED AGAINST A CODE LIBRARY RECORD");
  });

  it("prints the recirculation check with the required exhaust and with the fan raised", () => {
    expect(sheet).toContain("WITH EF-S1 AT 700 cfm, THE EXHAUST THE USE REQUIRES: RTU-S1: UP TO 10.8% OF ITS SUPPLY AIR CAN BE AIR RECIRCULATED FROM S102 ART ROOM; THE LIMIT IS 10%");
    expect(sheet).toContain("WITH EF-S1 RAISED TO 900 cfm: RTU-S1: WITHIN THE LIMIT. UP TO 8.1% OF ITS SUPPLY AIR CAN BE AIR RECIRCULATED FROM THE ART ROOM (1,500 cfm SUPPLIED, LESS 900 cfm OF EXHAUST); THE LIMIT IS 10%.");
    // One zone, three rooms: the art room keeps its own 1,500 cfm of supply and its own two grilles, 2 × 450 cfm. 600 / 7,400 = 8.1%.
    expect(sheet).toContain("TWO GRILLES IN THE ART ROOM: RTU-S1: AT MOST 8.1% OF ITS SUPPLY AIR CAN BE AIR FROM S102 ART ROOM (1,500 cfm SUPPLIED TO S102 ART ROOM, LESS 900 cfm OF CREDITED EXHAUST, AGAINST 7,400 cfm OF SUPPLY); THE LIMIT IS 10%. EF-S2 TAKES 900 cfm FROM S102 ART ROOM THROUGH EG-S1 AND EG-S2.");
    expect(sheet).toContain("RTU-S1 OUTDOOR AIR: 3,000 cfm AGAINST A REQUIRED INTAKE OF 2,472 cfm (MEETS).");
  });

  it("prints what loads take when the use comes from a firm's own code table", () => {
    expect(sheet).toContain("CLASSROOMS (AGES 5-8) CLASSROOMS (AGES 5 TO 8) ROW NAME 120 (USE) 0.71 (USE) 0.60 (USE)");
    // 369 W: EnergyPlus's exercise rate. The built-in gym row has no lighting or equipment value.
    expect(sheet).toContain("GYM, STADIUM, ARENA (PLAY AREA) GYM, STADIUM AND ARENA PLAY AREAS ROW NAME 369 (USE) 0.64 (GENERAL DEFAULT) 0.75 (GENERAL DEFAULT)");
    expect(sheet).toContain("MAKER SPACE NONE: NOT RECOGNIZED — 120 (GENERAL DEFAULT) 0.64 (GENERAL DEFAULT) 0.75 (GENERAL DEFAULT)");
    expect(sheet).toContain("MAKER SPACE ART CLASSROOMS STATED LINK 120 (USE) 0.64 (GENERAL DEFAULT) 0.75 (GENERAL DEFAULT)");
  });

  it("prints both counts of an entered occupancy, and a footnote with its reason and approval", () => {
    // Gym: 5,000 ft² × 7 per 1,000 = 35 by the table, 12 entered: 20 × 12 + 0.18 × 5,000 = 1,140 cfm, over Ez 0.8 = 1,425 cfm.
    expect(sheet).toContain("S103 GYM GYM, STADIUM AND ARENA PLAY AREAS 5,000 12 (TABLE 35) [2] 20 0.18 1,140 0.8 [3] 1,425");
    expect(sheet).toContain("S101 CLASSROOM (AGES 5-8) CLASSROOMS (AGES 5 TO 8) 900 30 (TABLE 23) [1] 10 0.12 408");
    expect(sheet).toContain("[1] S101 CLASSROOM (AGES 5-8): 30 PEOPLE ENTERED, 7 MORE THAN THE TABLE'S 23. OWNER'S COUNT: TWO SECTIONS SHARE THE ROOM FOR TESTING. REFERENCE: OWNER'S PROGRAM.");
    expect(sheet).toContain("[2] S103 GYM: 12 PEOPLE ENTERED, 23 FEWER THAN THE TABLE'S 35. OWNER'S COUNT: CLASSES ARE LIMITED TO 12 PEOPLE. REFERENCE: OWNER'S CLASS SCHEDULE. APPROVAL REQUESTED FROM THE CODE OFFICIAL, NOT GRANTED YET (IMC 2021 403.3.1.1, EXCEPTION (NOT VERIFIED)).");
    expect(sheet).toContain("[3] S103 GYM: EZ COOLING 1 (CEILING SUPPLY OF COOL AIR), HEATING 0.8 (CEILING SUPPLY OF WARM AIR, CEILING RETURN). HEATING SUPPLY GOVERNS.");
    expect(sheet).toContain("OCCUPANT DIVERSITY (D): D = 0.8, STORED ON RTU-S1: GYM CLASSES COME FROM THE CLASSROOMS.");
    expect(sheet).toContain("CHECK: THE SAME ABSENT PEOPLE MAY BE CREDITED TWICE: D = 0.8 LOWERS THE SYSTEM'S PEOPLE, AND S103 GYM (12 PEOPLE, 35 BY THE TABLE) IS ALREADY DESIGNED FOR FEWER PEOPLE THAN THE TABLE.");
    // Vou = 0.8 × (300 + 200 + 240) + (108 + 180 + 900) = 1,780 cfm; Xs = 1,780 / 8,300 = 0.2145.
    // Cooling: art Zp 380 / 1,500 = 0.2533, Ev 0.9611, 1,852 cfm. Heating: gym Zp 1,425 / 5,000 = 0.285, Ev 0.9295, 1,915 cfm.
    expect(sheet).toContain("HEATING SUPPLY NEEDS 1,915.1 cfm (EV 0.9295, CRITICAL ZONE SCHOOL · GYM). HEATING SUPPLY GOVERNS.");
    expect(sheet).toContain("RTU-S1 OUTDOOR AIR: 3,000 cfm AGAINST A REQUIRED INTAKE OF 1,915 cfm (MEETS).");
  });

  it("compares the unit with what its system needs when its rooms are one zone", () => {
    // D = 0.8: Vou = 0.8 × (230 + 200 + 700) + (108 + 180 + 900) = 2,092 cfm. Xs = 2,092 / 7,400 = 0.2827; classroom Zp 338 / 900 = 0.3756, Ev 0.9071.
    // Vot = 2,092 / 0.9071 = 2,306 cfm. The rooms' Voz add up to 338 + 380 + 1,600 = 2,318, which 2,310 was held to.
    expect(sheet).toContain("CASE TOTAL VOZ cfm VOZ BY STANDARD UNIT UNIT OUTDOOR AIR cfm UNIT NEEDS cfm RESULT");
    expect(sheet).toContain("2,310 cfm OF OUTDOOR AIR 2,318 IMC 2,318 / 62.1 2,318 RTU-S1 2,310 2,306 ENOUGH");
    expect(sheet).toContain("2,200 cfm OF OUTDOOR AIR 2,318 IMC 2,318 / 62.1 2,318 RTU-S1 2,200 2,306 SHORT");
    // RTU-S2 brings the gym no outdoor air while heating, so RTU-S1 carries all of it: 2,472 cfm, not its 80% share's 2,234.
    expect(sheet).toContain("WHILE HEATING, ONLY RTU-S1 BRINGS OUTDOOR AIR TO S103 GYM, SO THE ROOM'S WHOLE NEED IS COUNTED FOR IT THEN. IT NEEDS 2,472 cfm WHILE HEATING (SHORT).");
    // Warm supply air at Ez 0.8 in the gym needs more, and gets a verdict once RTU-S1 states an outdoor airflow for heating.
    expect(sheet).toContain("EZ 0.8 IN THE GYM, HEATING AIRFLOW NOT STATED 2,718 IMC 2,718 / 62.1 2,718 RTU-S1 2,310 2,306 (2,370 WITH WARM SUPPLY AIR) NOT COMPARED");
    expect(sheet).toContain("THE SAME, 2,400 cfm FOR HEATING 2,718 IMC 2,718 / 62.1 2,718 RTU-S1 2,310 (2,400 WITH WARM SUPPLY AIR) 2,306 (2,370 WITH WARM SUPPLY AIR) ENOUGH");
    expect(sheet).toContain("THE SAME, 2,350 cfm FOR HEATING 2,718 IMC 2,718 / 62.1 2,718 RTU-S1 2,310 (2,350 WITH WARM SUPPLY AIR) 2,306 (2,370 WITH WARM SUPPLY AIR) SHORT");
    expect(sheet).toContain("2,310 cfm, NO AIRFLOW STATED IN THE GYM 2,318 IMC 2,318 / 62.1 2,318 RTU-S1 2,310 — NOT COMPARED");
    expect(sheet).toContain("THE SUPPLY AIRFLOW OF S103 GYM ISN'T STATED");
  });

  it("splits the gym between two units, and doesn't count the second one's ceiling return grille as supply", () => {
    // Gym 1,600 × 5,000 / 6,250 = 1,280 cfm. Vou = 338 + 380 + 1,280 = 1,998; Xs = 0.27; classroom Zp 0.3756, Ev 0.8944; 2,234 cfm.
    expect(sheet).toContain("S103 GYM IS SHARED WITH RTU-S2. RTU-S1 BRINGS 80% OF THE SUPPLY AIR THERE");
    expect(sheet).toContain("RTU-S1 OUTDOOR AIR: 3,000 cfm AGAINST A REQUIRED INTAKE OF 2,234 cfm (MEETS).");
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
