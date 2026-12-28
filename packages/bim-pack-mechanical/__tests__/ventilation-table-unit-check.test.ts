/**
 * @jest-environment node
 *
 * The ventilation table's verdict on a unit is the multi-zone calculation's.
 * Before this change the table summed the rooms' Voz with the worse Ez and
 * called a unit with one model zone a single-zone system, whatever rooms it
 * held. The first case printed SHORT for a unit that meets the calculation.
 *
 * Hand arithmetic, IMC 2021 (Rp cfm/person, Ra cfm/ft²), Ez 1:
 *   Classroom  1,000 ft², 30 people: 10 × 30 = 300, 0.12 × 1,000 = 120 → 420; 1,500 cfm of supply → Zpz 0.28
 *   Conference   500 ft², 25 people:  5 × 25 = 125, 0.06 ×   500 =  30 → 155;   600 cfm
 *   Office     1,000 ft²,  5 people:  5 ×  5 =  25, 0.06 × 1,000 =  60 →  85; 1,200 cfm
 *   Sum of Voz 660. Vps 3,300.
 *   D = 0.6: Vou = 0.6 × 450 + 210 = 480, Xs = 0.1455, Ev = 1 + 0.1455 − 0.28 = 0.8655, Vot = 554.6
 *   D = 1:   Vou = 660, Xs = 0.2, Ev = 0.92, Vot = 717.4
 *   Warm supply air at Ez 0.8, D = 1: Zpz 0.35, Ev = 0.85, Vot = 776.5
 */
import { pinSpaceUse } from "@permitzip/bim-calc";
import { asElementId, DEFAULT_SETTINGS, printable, registeredVentilationReader, type BimElement, type ModelState, type ParamValue, type PartInstance, type Space, type Zone } from "@permitzip/bim-kernel";
import { BUILTIN_SPACE_USES, SPACE_USE_LIBRARY_ID, SPACE_USE_RATE_TARGETS } from "@permitzip/bim-library";
import { to } from "@permitzip/bim-units";
import { EZ_COOLING_KEY, EZ_COOLING_REASON_KEY, EZ_HEATING_KEY, EZ_HEATING_REASON_KEY, evaluateMultiZoneSystemFromModel, OCCUPANT_DIVERSITY_KEY, OCCUPANT_DIVERSITY_REASON_KEY, renderVentilationTable } from "../src";

const FT = 304.8;
const L1 = asElementId("L1");
const base = { version: 1, authoredRev: {} } as const;

interface Room {
  readonly id: string;
  readonly name: string;
  readonly use: string;
  /** Position along the building, ft. Each room is 50 ft deep. */
  readonly x: number;
  readonly areaFt2: number;
  readonly people: number;
  readonly supply: number | null;
}
const CLASS: Room = { id: "class", name: "Classroom", use: "classroom_5_8", x: 0, areaFt2: 1000, people: 30, supply: 1500 };
const CONF: Room = { id: "conf", name: "Conference", use: "conference_meeting", x: 20, areaFt2: 500, people: 25, supply: 600 };
const OFFICE: Room = { id: "office", name: "Office", use: "office_space", x: 30, areaFt2: 1000, people: 5, supply: 1200 };
const ROOMS = [CLASS, CONF, OFFICE];

function pinned(useId: string) {
  const row = BUILTIN_SPACE_USES.find((u) => u.id === useId);
  if (!row) throw new Error(useId);
  const p = pinSpaceUse(SPACE_USE_LIBRARY_ID, row, SPACE_USE_RATE_TARGETS);
  if (typeof p === "string") throw new Error(p);
  return p;
}

function space(r: Room, values?: Record<string, ParamValue>): Space {
  const [x0, x1, d] = [r.x * FT, (r.x + r.areaFt2 / 50) * FT, 50 * FT];
  return { ...base, id: asElementId(r.id), kind: "space", number: "", name: r.name, levelId: L1, use: pinned(r.use), occupants: r.people, bounds: { kind: "outline", outline: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: d }, { x: x0, y: d }] }, origin: { kind: "drawn" }, ...(values ? { values } : {}) };
}
const part = (id: string, mark: string, x: number, values: Record<string, ParamValue>): PartInstance => ({ ...base, id: asElementId(id), kind: "part", typeId: asElementId(`type-${id}`), levelId: L1, position: { x: x * FT, y: 25 * FT }, offsetMm: 0, rotationDeg: 0, mark, values });
const diffusers = (rooms: readonly Room[]): PartInstance[] => rooms.flatMap((r) => (r.supply === null ? [] : [part(`sd-${r.id}`, `SD-${r.id}`, r.x + 5, { supply_cfm: r.supply })]));
const unit = (outdoor: number, values: Record<string, ParamValue> = {}, n = 1): PartInstance => part(`rtu-${n}`, `RTU-${n}`, -50 * n, { outdoor_cfm: outdoor, ...values });
const zone = (id: string, rooms: readonly Room[], servedBy = "rtu-1", values?: Record<string, ParamValue>): Zone => ({ ...base, id: asElementId(id), kind: "zone", name: id, purpose: "thermal", spaceIds: rooms.map((r) => asElementId(r.id)), servedBy: asElementId(servedBy), ...(values ? { values } : {}) });

function model(...els: readonly BimElement[]): ModelState {
  const elements: Record<string, BimElement> = { [L1]: { ...base, id: L1, kind: "level", name: "Level 1", elevationMm: 0 } };
  for (const el of els) elements[el.id] = el;
  return { modelId: "unit-check", revision: 0 as ModelState["revision"], elements, connections: [], settings: DEFAULT_SETTINGS };
}
const DIVERSITY = { [OCCUPANT_DIVERSITY_KEY]: 0.6, [OCCUPANT_DIVERSITY_REASON_KEY]: "Synthetic peak population" };
/** One model zone holding all three rooms. */
const building = (outdoor: number, unitValues: Record<string, ParamValue> = {}, rooms: readonly Room[] = ROOMS, roomValues?: Record<string, ParamValue>): ModelState =>
  model(...rooms.map((r) => space(r, roomValues)), ...diffusers(rooms), zone("Z1", rooms), unit(outdoor, unitValues));
const WARM = { [EZ_COOLING_KEY]: 1, [EZ_COOLING_REASON_KEY]: "Ceiling supply of cool air", [EZ_HEATING_KEY]: 0.8, [EZ_HEATING_REASON_KEY]: "Ceiling supply of warm air" };

function read(m: ModelState, zoneId = "Z1") {
  const z = registeredVentilationReader()?.zone(m.elements, asElementId(zoneId));
  const s = z?.servedBy;
  if (!z || !s) throw new Error("no unit");
  const calc = evaluateMultiZoneSystemFromModel(m.elements, s.id, { standard: "imc" });
  // The table and the calculation never disagree.
  expect(calc.unitComparison).toBe(s.comparison);
  const lines = renderVentilationTable(m, { kind: "ventilation", scope: { kind: "model" } }).text.split("\n");
  const row = lines.find((l) => l.startsWith(`${zoneId} |`))?.split(" | ") ?? [];
  return { z, s, calc, lines, row, needs: s.required ? to(s.required, "cfm") : null, result: row.at(-1) };
}

describe("rooms of different uses in one model zone", () => {
  it("a unit that meets the multi-zone calculation prints enough, not SHORT", () => {
    const r = read(building(600, DIVERSITY));
    expect(r.needs).toBeCloseTo(480 / (1 + 480 / 3300 - 0.28), 3);
    expect(r.row).toEqual(["Z1", "660", "IMC 660 / 62.1 660", "RTU-1", "600", "555", "enough"]);
    expect(r.calc).toMatchObject({ isSingleZone: false, occupantDiversityD: 0.6, criticalZoneName: "Classroom" });
    expect(r.calc.zones.map((z) => [z.zoneId, z.modelZoneId, z.primaryAirflowVpzCfm])).toEqual(expect.arrayContaining([["class", "Z1", 1500], ["conf", "Z1", 600], ["office", "Z1", 1200]]));
    expect(r.z.systemNote).toContain("RTU-1 serves 3 ventilation zones: Vot = Vou / Ev, with Ev 0.865 and D 0.6 (IMC 2021 403.3.1.1.2.3.3).");
    expect(r.z.systemNote).toContain("different uses");
  });

  it("a true shortfall prints SHORT", () => {
    expect(read(building(500, DIVERSITY)).result).toBe("SHORT");
    // 700 cfm covers the plain sum of 660, which printed enough before. The system needs 717.
    const r = read(building(700));
    expect(r.needs).toBeCloseTo(660 / 0.92, 3);
    expect(r.row.slice(4)).toEqual(["700", "717", "SHORT"]);
  });

  it("a shortfall smaller than a whole cfm prints the decimal that shows it", () => {
    expect(read(building(717)).row.slice(4)).toEqual(["717", "717.4", "SHORT"]);
  });

  it("without every room's supply airflow it says what is missing, and is SHORT only below Vou", () => {
    const rooms = [CLASS, CONF, { ...OFFICE, supply: null }];
    const r = read(building(700, {}, rooms));
    expect(r.result).toBe("not compared");
    expect(r.lines.join("\n")).toMatch(/they can't be worked out one by one: the supply airflow of Office isn't stated\. Place supply diffusers/);
    // Below Vou = 660 no set of airflows can make it enough.
    const low = read(building(600, {}, rooms));
    expect(low.row.slice(4)).toEqual(["600", "at least 660", "SHORT"]);
    // The stored diversity lowers Vou to 480, so 600 may be enough.
    expect(read(building(600, DIVERSITY, rooms)).result).toBe("not compared");
  });

  it("a zone airflow that disagrees with its diffusers is reported, not picked between", () => {
    const m = building(900);
    const z = m.elements.Z1 as Zone;
    const r = read({ ...m, elements: { ...m.elements, Z1: { ...z, values: { primary_airflow_cfm: 2000 } } } });
    expect(r.result).toBe("not compared");
    expect(r.z.systemNote).toMatch(/don't add up to the same number/);
  });

  it("a room that needs no outdoor air still counts its supply air in Vps", () => {
    const toilet: Room = { id: "toilet", name: "Toilet", use: "toilet_public", x: 60, areaFt2: 500, people: 0, supply: 100 };
    const r = read(building(900, {}, [...ROOMS, toilet]));
    expect(r.calc.zones.find((z) => z.zoneId === "toilet")).toMatchObject({ vozCfm: 0, evz: expect.any(Number) });
    expect(r.calc.vpsCfm).toBe(3400);
  });
});

describe("which rooms are one ventilation zone", () => {
  // Two offices, 1,000 ft² and 500 ft², both at 5 people per 1,000 ft².
  const small: Room = { ...OFFICE, id: "office-2", name: "Office 2", x: 60, areaFt2: 2000, people: 10, supply: 2400 };

  it("the same use, density, Ez and airflow per floor area are one zone, so Vot = Voz", () => {
    const r = read(building(255, {}, [OFFICE, small]));
    expect(r.calc).toMatchObject({ isSingleZone: true, votCfm: 255 });
    expect(r.result).toBe("enough");
    expect(r.z.systemNote).toBe("RTU-1 serves this zone only: single-zone system, Vot = Voz (IMC 2021 403.3.1.1.2.3.1).");
    expect(read(building(254, {}, [OFFICE, small])).result).toBe("SHORT");
  });

  it("another density is another zone", () => {
    const r = read(building(400, {}, [OFFICE, { ...small, people: 30 }]));
    expect(r.calc.isSingleZone).toBe(false);
    expect(r.z.systemNote).toContain("different occupant densities");
  });

  it("only another airflow per floor area: the engineer decides when that settles the answer", () => {
    const rooms = [OFFICE, { ...small, supply: 1000 }];
    // Together 255. Apart: Xs = 255 / 2,200 = 0.1159, Zpz = 170 / 1,000, Ev = 0.9459, Vot = 269.6.
    expect(read(building(260, {}, rooms)).z.systemNote).toMatch(/An engineer has to decide/);
    expect(read(building(260, {}, rooms)).result).toBe("not compared");
    expect(read(building(270, {}, rooms)).result).toBe("enough");
    expect(read(building(250, {}, rooms)).result).toBe("SHORT");
  });
});

describe("a unit with its own outdoor airflow for heating", () => {
  // Need: 717.4 cfm with cool supply air, 776.5 with warm at Ez 0.8 (hand arithmetic above).
  const type: BimElement = { ...base, id: asElementId("type-rtu-1"), kind: "part_type", definition: { familyName: "Unit", typeName: "Unit", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: ["outdoor_cfm", "heating_outdoor_cfm"].map((name) => ({ name, label: name, kind: "number" as const, unit: "cfm" as const })), connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" } } };
  const heating = (cool: number, warm: number | null, roomValues: Record<string, ParamValue> | undefined = WARM, rooms: readonly Room[] = ROOMS) => {
    const m = building(cool, warm === null ? {} : { heating_outdoor_cfm: warm }, rooms, roomValues);
    return read({ ...m, elements: { ...m.elements, [type.id]: type } });
  };
  const shortOf = (r: ReturnType<typeof read>) => r.calc.issues.filter((i) => i.code === "unit_short").map((i) => i.message);

  it("checks recirculation when only cooling uses all outdoor air", () => {
    const art = { ...CLASS, id: "art", name: "Art", use: "art_classroom", x: 20 };
    const screen = (cool: number, warm: number) => {
      const m = model(type, unit(cool, { heating_outdoor_cfm: warm }), space(CLASS), space(art),
        zone("Z1", [CLASS], "rtu-1", { supply_cfm: 1000 }), zone("Z2", [art], "rtu-1", { supply_cfm: 1000 }));
      return read(m).calc.recirculation;
    };
    // No exhaust fan drawn. The art room can return 1,000 of 2,000 cfm, above the 10% limit.
    expect(screen(2000, 1000)).toMatchObject({ status: "over", groups: [{ share: 0.5, maxSupplyFraction: 0.1 }] });
    expect(screen(1000, 2000)?.status).toBe("over");
    expect(screen(2000, 2000)?.status).toBe("not_applicable");
  });

  it("gets a verdict for warm supply air as well", () => {
    const none = heating(750, null);
    expect(none.row.slice(4)).toEqual(["750", "717 (776 with warm supply air)", "not compared"]);
    const enough = heating(750, 780);
    expect(enough.row.slice(4)).toEqual(["750 (780 with warm supply air)", "717 (776 with warm supply air)", "enough"]);
    expect(enough.calc.unitMarginCfm).toBeCloseTo(780 - 660 / 0.85, 3);
    expect(enough.calc.unitCheck?.heating).toMatchObject({ outdoorCfm: 780, comparison: "meets" });
    expect(enough.z.systemNote).toContain("Its outdoor air for heating is enough for the need with warm supply air.");
    expect(shortOf(enough)).toEqual([]);
  });

  it("is SHORT when either airflow is, and says which", () => {
    const warm = heating(750, 760);
    expect(warm.result).toBe("SHORT");
    expect(warm.calc.unitMarginCfm).toBeCloseTo(760 - 660 / 0.85, 3);
    expect(warm.z.systemNote).toContain("Its outdoor air for heating is short of the need with warm supply air.");
    expect(shortOf(warm)).toEqual(["RTU-1: unit outdoor air for heating (760 cfm) is short of required Vot with warm supply air (776.5 cfm) by 16.5 cfm."]);
    const cool = heating(700, 800);
    expect(cool.result).toBe("SHORT");
    expect(cool.calc.unitCheck?.heating?.comparison).toBe("meets");
    expect(shortOf(cool)).toEqual([expect.stringMatching(/^RTU-1: unit outdoor air \(700 cfm\) is short of required Vot with cool supply air/)]);
  });

  it("with no Ez stored, heating needs what cooling does, and a stated 0 is none", () => {
    expect(heating(750, 720, {}).result).toBe("enough");
    expect(heating(750, 700, {}).row.slice(4)).toEqual(["750 (700 with warm supply air)", "717", "SHORT"]);
    expect(heating(750, 0, {}).row.slice(4)).toEqual(["750 (0 with warm supply air)", "717", "SHORT"]);
  });

  it("without every room's airflow it is SHORT only below the least it can need", () => {
    const rooms = [CLASS, CONF, { ...OFFICE, supply: null }];
    expect(heating(700, 700, {}, rooms).result).toBe("not compared");
    const low = heating(700, 600, {}, rooms);
    expect(low.result).toBe("SHORT");
    expect(low.calc.unitCheck?.heating).toMatchObject({ votCfm: null, comparison: "short" });
    expect(low.calc.unitCheck?.heating?.atLeastCfm).toBeCloseTo(660, 3);
  });
});

describe("cool and warm supply air", () => {
  it("compares the unit's outdoor air with the cool supply case, and never calls it from the warm one", () => {
    const short = read(building(700, {}, ROOMS, WARM));
    expect(short.row.slice(4)).toEqual(["700", "717 (776 with warm supply air)", "SHORT"]);
    // 750 is enough with cool supply air (717) and not with warm (776). No heating airflow is stated to compare.
    const between = read(building(750, {}, ROOMS, WARM));
    expect(between.result).toBe("not compared");
    expect(between.z.systemNote).toContain("the model states no outdoor airflow for heating to compare with that");
    expect(read(building(780, {}, ROOMS, WARM)).result).toBe("enough");
  });

  it("says which of the airflow and the stated minimum meets the need only when the table gives a verdict", () => {
    const said = (m: ModelState, zoneId?: string) => {
      const { calc, result } = read(m, zoneId);
      const warning = calc.issues.filter((i) => i.message.includes("stated minimum outdoor air")).map((i) => i.message);
      // The conflict and its warning are one sentence, and it always names both figures.
      expect(calc.conflicts).toEqual(warning);
      expect(warning).toHaveLength(1);
      return { result, conflict: warning[0], issues: calc.issues.map((i) => i.message).join(" ") };
    };
    const minimum = { min_outdoor_cfm: 780 };
    // 750 covers cool supply air (717) and not warm (776): no verdict, and the minimum is still reported.
    const open = said(building(750, minimum, ROOMS, WARM));
    expect(open.result).toBe("not compared");
    expect(open.conflict).toContain("(750 cfm) is below the unit's stated minimum outdoor air (780 cfm); resolve");
    expect(`${open.conflict} ${open.issues}`).not.toMatch(/short of|meets Vot/);
    // 700 is short with cool supply air. 780 covers both cases, and 750 only the cool one.
    const short = said(building(700, minimum, ROOMS, WARM));
    expect(short.result).toBe("SHORT");
    expect(short.conflict).toContain("(commanded 700 cfm is short of Vot with cool supply air 717.4 cfm, whereas stated minimum 780 cfm meets Vot)");
    expect(short.issues).toContain("is short of required Vot with cool supply air (717.4 cfm)");
    expect(said(building(700, { min_outdoor_cfm: 750 }, ROOMS, WARM)).conflict).not.toContain("meets Vot");
    // One Ez: a verdict either way.
    expect(said(building(700, minimum)).conflict).toContain("(commanded 700 cfm is short of Vot 717.4 cfm, whereas stated minimum 780 cfm meets Vot)");
    expect(said(building(750, minimum))).toMatchObject({ result: "enough", conflict: expect.not.stringMatching(/short of|meets Vot/) });
    // A room with no airflow: 500 is under Vou, but whether 780 is enough isn't known.
    const least = said(building(500, minimum, [{ ...CLASS, supply: null }, CONF, OFFICE]));
    expect(least.result).toBe("SHORT");
    expect(least.conflict).not.toContain("meets Vot");
    // Rooms that may or may not be one zone: 255 together, 270 apart.
    const either = said(building(260, { min_outdoor_cfm: 300 }, [OFFICE, { ...OFFICE, id: "office-2", x: 60, areaFt2: 2000, people: 10, supply: 1000 }]));
    expect(either.result).toBe("not compared");
    expect(either.conflict).not.toMatch(/short of|meets Vot/);
  });
});

describe("a room two units supply", () => {
  // The conference room gets 300 cfm from RTU-1 and 100 from RTU-2.
  const conf = { ...CONF, supply: null };
  const shared = (second: number | null, oa2 = 200): ModelState =>
    model(space(CLASS), space(conf), space(OFFICE), ...diffusers([CLASS, OFFICE]), zone("Class", [CLASS]), zone("Conf 1", [conf], "rtu-1", { primary_airflow_cfm: 300 }), zone("Conf 2", [conf], "rtu-2", second === null ? {} : { primary_airflow_cfm: second }), zone("Office", [OFFICE], "rtu-2"), unit(700), unit(oa2, {}, 2));

  it("counts each unit's share of the supply air, and the shares make one whole room", () => {
    const m = shared(100);
    const one = read(m, "Conf 1");
    const two = read(m, "Conf 2");
    const voz = (r: typeof one) => r.calc.zones.find((z) => z.name.startsWith("Conf"))?.vozCfm ?? 0;
    expect(voz(one)).toBeCloseTo(155 * 0.75, 3);
    expect(voz(two)).toBeCloseTo(155 * 0.25, 3);
    expect(one.z.systemNote).toContain("Conference is shared with RTU-2. RTU-1 brings 75% of the supply air there");
  });

  it("counts the whole room when a share isn't known, says so, and never calls the unit SHORT from it", () => {
    const m = shared(null);
    const one = read(m, "Conf 1");
    expect(one.calc.zones.find((z) => z.name === "Conf 1")?.vozCfm).toBeCloseTo(155, 6);
    expect(one.z.systemNote).toMatch(/Its whole need is counted for RTU-1, because the model doesn't say how much/);
    const low = { ...m, elements: { ...m.elements, "rtu-1": unit(100) } };
    expect(read(low, "Conf 1").result).toBe("not compared");
  });

  it("a second unit with no outdoor air takes no share", () => {
    expect(read(shared(100, 0), "Conf 1").calc.zones.find((z) => z.name === "Conf 1")?.vozCfm).toBeCloseTo(155, 6);
  });
});

describe("a room whose units don't both bring outdoor air in both modes", () => {
  // The classroom needs 420 cfm. RTU-1 and RTU-2 each supply 750 cfm to it.
  type Rates = readonly [cool: number, heat: number | null];
  const params = ["outdoor_cfm", "heating_outdoor_cfm"].map((name) => ({ name, label: name, kind: "number" as const, unit: "cfm" as const }));
  const unitType = (n: number): BimElement => ({ ...base, id: asElementId(`type-rtu-${n}`), kind: "part_type", definition: { familyName: "Unit", typeName: "Unit", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: params, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" } } });
  const stated = ([cool, heat]: Rates, n: number) => unit(cool, heat === null ? {} : { heating_outdoor_cfm: heat }, n);
  const room = { ...CLASS, supply: null };
  const two = (first: Rates, second: Rates, more: readonly BimElement[] = [], secondSupply: number | null = 750) => model(
    unitType(1), unitType(2), stated(first, 1), stated(second, 2), space(room),
    zone("Z1", [room], "rtu-1", { primary_airflow_cfm: 750 }), zone("Z2", [room], "rtu-2", secondSupply === null ? {} : { primary_airflow_cfm: secondSupply }), ...more);
  const needs = (r: ReturnType<typeof read>) => [r.calc.unitCheck?.coolVotCfm, r.calc.unitCheck?.heating?.votCfm];

  it("counts the whole room for the unit left alone while heating", () => {
    const one = read(two([300, 300], [300, 0]));
    expect(needs(one)).toEqual([210, 420]);
    expect(one.row.slice(4)).toEqual(["300 (300 with warm supply air)", "210 (420 with warm supply air)", "SHORT"]);
    expect(one.z.systemNote).toContain("While heating, only RTU-1 brings outdoor air to Classroom, so the room's whole need is counted for it then.");
    expect(read(two([300, 420], [300, 0])).result).toBe("enough");
    // RTU-2 has no part of it while heating, so its 0 cfm isn't short.
    const other = read(two([300, 300], [300, 0]), "Z2");
    expect(needs(other)).toEqual([210, 0]);
    expect(other.result).toBe("enough");
    // Both still bring it: the shares hold.
    expect(needs(read(two([300, 300], [300, 300])))).toEqual([210, 210]);
  });

  it("counts a unit that brings outdoor air only while heating in that mode alone", () => {
    const one = read(two([420, 210], [0, 300]));
    expect(needs(one)).toEqual([420, 210]);
    expect(one.result).toBe("enough");
    expect(read(two([419, 210], [0, 300])).result).toBe("SHORT");
    const other = read(two([420, 210], [0, 210]), "Z2");
    expect(needs(other)).toEqual([0, 210]);
    expect(other.result).toBe("enough");
    expect(other.z.systemNote).toContain("RTU-2 brings it none while cooling");
    expect(read(two([420, 210], [0, 200]), "Z2").result).toBe("SHORT");
  });

  it("gives no positive verdict, and says why, when a share while heating isn't known", () => {
    // RTU-2 doesn't say what it brings while heating.
    const silent = read(two([300, 300], [300, null]));
    expect(silent.result).toBe("not compared");
    expect(silent.calc.unitCheck?.undecided.join(" ")).toContain("RTU-2 states no outdoor airflow for heating, so the units' shares while heating aren't known");
    // Enough for the whole room is enough whatever the share is.
    expect(read(two([300, 420], [300, null])).result).toBe("enough");
    // RTU-2's supply air there isn't stated.
    const supply = read(two([300, 300], [0, 300], [], null));
    expect(supply.result).toBe("SHORT");
    const noSupply = read(two([420, 300], [0, 300], [], null));
    expect(noSupply.result).toBe("not compared");
    expect(noSupply.calc.unitCheck?.undecided.join(" ")).toContain("the model doesn't say how much of the supply air there each one brings");
    // RTU-1 states nothing for heating, and RTU-2 leaves it alone there.
    const unstated = read(two([300, null], [300, 0]));
    expect(unstated.result).toBe("not compared");
    expect(unstated.calc.unitCheck?.warmVotCfm).toBe(420);
  });

  it("without any airflow stated for heating, the shares are the cooling ones", () => {
    const one = read(two([300, null], [300, null]));
    expect(one.row.slice(4)).toEqual(["300", "210", "enough"]);
    expect(one.calc.unitCheck).not.toHaveProperty("warmVotCfm");
    expect(one.z.systemNote).not.toContain("While heating");
  });

  it("carries the shares through Vou and Ev", () => {
    // RTU-1 also serves the office (85 cfm of 1,200). Vps 1,950.
    // Cooling: Vou 210 + 85 = 295, Xs 0.1513, Zpz 210/750 = 0.28, Ev 0.8713. Heating: 505, 0.2590, 0.56, 0.6990.
    const [cool, warm] = needs(read(two([300, 300], [300, 0], [space(OFFICE), ...diffusers([OFFICE]), zone("Office", [OFFICE])])));
    expect(cool).toBeCloseTo(295 / (1 + 295 / 1950 - 0.28), 3);
    expect(warm).toBeCloseTo(505 / (1 + 505 / 1950 - 0.56), 3);
  });
});

describe("how it prints", () => {
  it("cells don't repeat their heading, the zones are a table of their own, and every character is in the drawing font", () => {
    const { lines } = read(building(600, DIVERSITY));
    expect(lines).toContain("Classroom | Classrooms (ages 5 to 8) | 1,000 ft² | 30 (table 25) [1] | 10 | 0.12 | 420 | 1 | 420 | — | IMC 420 / 62.1 420");
    expect(lines).toContain("Section: Zones and their units");
    expect(lines).toContain("Zone | Total Voz cfm | Voz by standard | Unit | Unit outdoor air cfm | Unit needs cfm | Result");
    // The drawing font prints "?" for a character it lacks, on the sheet, in the PDF and in the browser.
    expect(printable("Σ")).toBe("?");
    expect([...lines.join("")].filter((ch) => printable(ch) !== ch)).toEqual([]);
  });

  it("the block depends on the diffusers and the unit it was compared with", () => {
    const m = building(600, DIVERSITY);
    const deps = renderVentilationTable(m, { kind: "ventilation", scope: { kind: "model" } }).dependsOn;
    expect(deps).toEqual(expect.arrayContaining(["rtu-1", "Z1", "class", "conf", "office"]));
  });
});
