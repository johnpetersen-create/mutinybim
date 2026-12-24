/**
 * @jest-environment node
 *
 * Air that can return from an art room drawn in one zone with a classroom. The
 * check counted the whole zone's supply and no exhaust: "up to 100%" for a room
 * whose own diffuser and exhaust grilles say 6.3%.
 *
 *   RTU-1 supplies 2,450 cfm: 1,875 to the classroom, 575 to the art room.
 *   EF-1 takes 2 × 210 = 420 cfm from the art room through EG-1 and EG-2.
 *   575 − 420 = 155 cfm can return. 155 / 2,450 = 6.3%, within note g's 10%.
 */
import { pinSpaceUse } from "@permitzip/bim-calc";
import { asElementId, DEFAULT_SETTINGS, type BimElement, type ModelState, type ParamValue, type PartConnector, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { BUILTIN_SPACE_USES, SPACE_USE_LIBRARY_ID, SPACE_USE_RATE_TARGETS, spaceUseCatalog } from "@permitzip/bim-library";
import { evaluateMultiZoneSystemFromModel, VentilationEngine, type RecirculationCheck } from "../src";

const FT = 304.8;
const L1 = asElementId("L1");
const base = { version: 1, authoredRev: {} } as const;

const port = (id: string, systemKind: string, flowDirection: "in" | "out", extra: Partial<PartConnector> = {}): PartConnector => ({ id, label: id, domain: "duct", systemKind, position: [0, 0, 0], direction: [0, 0, 1], shape: "round", diameter: 254, flowDirection, ...extra });
const NUMBERS = ["airflow", "supply_cfm", "outdoor_cfm", "heating_outdoor_cfm", "exhaust_cfm", "cooling_stage_1_airflow_cfm", "cooling_stage_2_airflow_cfm", "fan_speeds"].map((name) => ({ name, label: name, kind: "number" as const }));
const partType = (id: string, category: PartTypeDefinition["category"], connectors: PartConnector[]): BimElement => ({
  ...base, id: asElementId(id), kind: "part_type",
  definition: { familyName: id, typeName: id, category, typeParams: [], typeValues: {}, instanceParams: NUMBERS, connectors, geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" } },
});
const flow = { flow: { param: "airflow" } };
const TYPES = [
  partType("t-unit", "mechanical_equipment", [port("sa1", "supply_air", "out"), port("sa2", "supply_air", "out"), port("ra", "return_air", "in"), port("oa", "outside_air", "in")]),
  partType("t-diffuser", "air_terminal", [port("neck", "supply_air", "in", flow)]),
  partType("t-grille", "air_terminal", [port("neck", "exhaust_air", "out", flow)]),
  // A roof fan that blows straight out, as the library's downblast fan does.
  partType("t-fan", "mechanical_equipment", [port("in1", "exhaust_air", "in"), port("in2", "exhaust_air", "in"), port("discharge", "exhaust_air", "out", { openAsDesigned: true })]),
];
type Use = Extract<BimElement, { kind: "space" }>["use"];
const useOf = (useId: string): Use => {
  const row = BUILTIN_SPACE_USES.find((u) => u.id === useId);
  const use = row && pinSpaceUse(SPACE_USE_LIBRARY_ID, row, SPACE_USE_RATE_TARGETS);
  if (!row || !use || typeof use === "string") throw new Error(useId);
  return use;
};
const room = (id: string, number: string, name: string, use: Use, x: number, widthFt: number): BimElement => {
  const [x0, x1, d] = [x * FT, (x + widthFt) * FT, 25 * FT];
  return { ...base, id: asElementId(id), kind: "space", number, name, levelId: L1, ...(use ? { use } : {}), bounds: { kind: "outline", outline: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: d }, { x: x0, y: d }] }, origin: { kind: "drawn" } };
};
type Links = Readonly<Record<string, readonly [string, string]>>;
const part = (id: string, typeId: string, xFt: number, values: Record<string, ParamValue>, links: Links = {}): PartInstance => ({
  ...base, id: asElementId(id), kind: "part", typeId: asElementId(typeId), levelId: L1, position: { x: xFt * FT, y: 12 * FT }, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values,
  links: Object.fromEntries(Object.entries(links).map(([at, [elementId, to]]) => [at, { elementId: asElementId(elementId), port: to }])),
});
const zone = (id: string, name: string, spaceIds: readonly string[], servedBy: string): BimElement => ({ ...base, id: asElementId(id), kind: "zone", name, purpose: "thermal", spaceIds: spaceIds.map(asElementId), servedBy: asElementId(servedBy) });

interface Case {
  /** The art room's limit, when it isn't note g's 10%. */
  readonly limit?: number;
  readonly artCfm?: number;
  readonly fan?: Record<string, ParamValue>;
  readonly unit?: Record<string, ParamValue>;
  /** EG-2's airflow; null: it states none. */
  readonly second?: number | null;
  /** EG-2's neck is on no duct. */
  readonly loose?: boolean;
  readonly more?: readonly BimElement[];
}
function check(c: Case, unitId = "rtu-1"): RecirculationCheck | undefined {
  const second = c.second === undefined ? 210 : c.second;
  const all: readonly BimElement[] = [
    { ...base, id: L1, kind: "level", name: "Level 1", elevationMm: 0 }, ...TYPES,
    room("class", "104", "Classroom", useOf("classroom_5_8"), 0, 36), room("art", "105", "Art room", useOf("art_classroom"), 40, 40),
    part("rtu-1", "t-unit", -50, { outdoor_cfm: 700, ...c.unit }, { sa1: ["sd-1", "neck"], sa2: ["sd-2", "neck"] }),
    part("sd-1", "t-diffuser", 5, { airflow: 1875 }, { neck: ["rtu-1", "sa1"] }),
    part("sd-2", "t-diffuser", 45, { airflow: c.artCfm ?? 575 }, { neck: ["rtu-1", "sa2"] }),
    part("ef-1", "t-fan", -80, { ...c.fan }, { in1: ["eg-1", "neck"], ...(c.loose ? {} : { in2: ["eg-2", "neck"] as const }) }),
    part("eg-1", "t-grille", 60, { airflow: 210 }, { neck: ["ef-1", "in1"] }),
    part("eg-2", "t-grille", 70, second === null ? {} : { airflow: second }, c.loose ? {} : { neck: ["ef-1", "in2"] }),
    zone("z", "East rooms", ["class", "art"], "rtu-1"),
  ];
  const elements = Object.fromEntries([...all, ...(c.more ?? [])].map((el) => [el.id, el]));
  const m: ModelState = { modelId: "recirculation-rooms", revision: 0 as ModelState["revision"], elements, connections: [], settings: DEFAULT_SETTINGS };
  const { catalog } = spaceUseCatalog();
  const uses: typeof catalog = { ...catalog, get: (id) => {
    const row = catalog.get(id);
    return row?.recirculation && c.limit !== undefined ? { ...row, recirculation: { ...row.recirculation, maxSupplyFraction: c.limit } } : row;
  } };
  return evaluateMultiZoneSystemFromModel(m.elements, asElementId(unitId), { engine: new VentilationEngine({ uses }), standard: "imc" }).recirculation;
}
const words = (r: RecirculationCheck | undefined): string => [...(r?.steps ?? []).map((s) => s.detail), ...(r?.issues ?? []).map((i) => i.message)].join("\n");

describe("an art room in one zone with a classroom", () => {
  it("counts its own supply less its own exhaust: 155 of 2,450 cfm, 6.3%", () => {
    const r = check({});
    expect(r?.status).toBe("within");
    expect(r?.groups).toEqual([{ maxSupplyFraction: 0.1, spaceIds: ["art"], suppliedCfm: 575, requiredExhaustCfm: 700, exhaustCfm: 420, returnedCfm: 155, share: 155 / 2450, within: true }]);
    expect(words(r)).toBe("RTU-1: at most 6.3% of its supply air can be air from 105 Art room (575 cfm supplied to 105 Art room, less 420 cfm of credited exhaust, against 2,450 cfm of supply); the limit is 10%. EF-1 takes 420 cfm from 105 Art room through EG-1 and EG-2.");
  });

  it("warns when the room's own air is over the limit", () => {
    // 900 − 420 = 480 of 2,775 cfm: 17.3%.
    const r = check({ artCfm: 900 });
    expect(r?.status).toBe("over");
    expect(r?.groups[0]).toMatchObject({ suppliedCfm: 900, exhaustCfm: 420, returnedCfm: 480, within: false });
    expect(words(r)).toMatch(/^RTU-1: up to 17\.3% of its supply air/);
  });

  it("a use that allows none is within only when its exhaust takes all its supply", () => {
    expect(words(check({ limit: 0 }))).toMatch(/^RTU-1: no air from 105 Art room may be recirculated to other rooms, but 155 cfm of it can return to the unit/);
    expect(check({ limit: 0, artCfm: 421 })?.status).toBe("over");
    expect(check({ limit: 0, artCfm: 420 })).toMatchObject({ status: "within", groups: [{ exhaustCfm: 420, returnedCfm: 0 }] });
  });

  it("credits nothing for a grille on no duct, one with no airflow, or a fan too small for its grilles, and says which", () => {
    const loose = check({ loose: true });
    // EF-1's second inlet has no duct either, so its path isn't complete.
    expect(loose?.groups[0]).toMatchObject({ suppliedCfm: 575, exhaustCfm: 0, returnedCfm: 575, within: false });
    expect(words(loose)).toMatch(/Not credited in 105 Art room: the path from EG-1 through EF-1 to its discharge isn't complete; EG-2 isn't connected to an exhaust fan\./);
    expect(words(check({ second: null }))).toMatch(/less 0 cfm of credited exhaust.*EG-2 has no usable exhaust airflow/);
    expect(words(check({ fan: { exhaust_cfm: 300 } }))).toMatch(/less 0 cfm of credited exhaust.*EF-1 states 300 cfm and its grilles add up to 420 cfm/);
  });

  it("splits a room two units supply: each counts its own air and that share of the exhaust", () => {
    const more = [part("rtu-2", "t-unit", -100, { outdoor_cfm: 100 }, { sa1: ["sd-3", "neck"], sa2: ["sd-4", "neck"] }), part("sd-3", "t-diffuser", 50, { airflow: 191 }, { neck: ["rtu-2", "sa1"] }), room("office", "106", "Office", useOf("office_space"), 90, 20), part("sd-4", "t-diffuser", 95, { airflow: 809 }, { neck: ["rtu-2", "sa2"] }), zone("z2", "Office", ["office"], "rtu-2")];
    const [first, second] = [check({ artCfm: 574, more }), check({ artCfm: 574, more }, "rtu-2")];
    // 574 and 191 of 765 cfm: 315.1 and 104.9 of the 420 cfm.
    expect(first?.groups[0]?.exhaustCfm).toBeCloseTo((420 * 574) / 765, 6);
    expect(second?.groups[0]?.exhaustCfm).toBeCloseTo((420 * 191) / 765, 6);
    expect((first?.groups[0]?.exhaustCfm ?? 0) + (second?.groups[0]?.exhaustCfm ?? 0)).toBeCloseTo(420, 6);
    // RTU-2 supplies the art room too, though the room is in RTU-1's zone: 86.1 of 1,000 cfm.
    expect(second?.groups[0]).toMatchObject({ suppliedCfm: 191, within: true });
    expect(words(second)).toMatch(/RTU-2 brings 25% of the room's supply air, so that part is credited to it\./);
    // Without RTU-2's airflow there, neither the split nor the credit is known.
    const unknown = check({ artCfm: 574, more: more.map((el) => (el.id === "sd-3" ? part("sd-3", "t-diffuser", 50, {}, { neck: ["rtu-2", "sa1"] }) : el)) });
    expect(unknown?.groups[0]).toMatchObject({ suppliedCfm: 574, exhaustCfm: 0, within: false });
    expect(words(unknown)).toMatch(/The 420 cfm exhausted from 105 Art room isn't credited, because another unit supplies the room too/);
  });

  it("doesn't divide a room's exhaust by supply air when one of its units is an outdoor air unit in either mode", () => {
    const second = (values: Record<string, ParamValue>) => check({ artCfm: 574, more: [part("rtu-2", "t-unit", -100, { supply_cfm: 191, ...values }, { sa1: ["sd-3", "neck"] }), part("sd-3", "t-diffuser", 50, { airflow: 191 }, { neck: ["rtu-2", "sa1"] })] });
    expect(second({ outdoor_cfm: 50, heating_outdoor_cfm: 100 })?.groups[0]?.exhaustCfm).toBeCloseTo((420 * 574) / 765, 6);
    // It takes back none of the room's air in the mode where it supplies outdoor air only.
    expect(second({ outdoor_cfm: 191, heating_outdoor_cfm: 50 })?.groups[0]).toMatchObject({ exhaustCfm: 0, within: false });
    expect(second({ outdoor_cfm: 50, heating_outdoor_cfm: 191 })?.groups[0]).toMatchObject({ exhaustCfm: 0, within: false });
  });

  it("counts a fan's air once when it stands in one room and draws from two", () => {
    // RTU-1 supplies 500 cfm to each art room and 3,500 cfm to the classroom. EF-1 states 420 cfm, stands in the first
    // art room and takes 210 cfm from each: (2 × 500 − 420) / 4,500 = 12.9%, over the limit. Counting it twice gave 8.2%.
    const zones = (second: BimElement[]) => check({
      artCfm: 500,
      more: [
        part("rtu-1", "t-unit3", -50, { outdoor_cfm: 700 }, { sa1: ["sd-1", "neck"], sa2: ["sd-2", "neck"], sa3: ["sd-5", "neck"] }), partType("t-unit3", "mechanical_equipment", ["sa1", "sa2", "sa3"].map((id) => port(id, "supply_air", "out"))),
        part("sd-1", "t-diffuser", 5, { airflow: 3500 }, { neck: ["rtu-1", "sa1"] }),
        room("art-2", "107", "Art room", useOf("art_classroom"), 120, 40), part("sd-5", "t-diffuser", 125, { airflow: 500 }, { neck: ["rtu-1", "sa3"] }),
        part("ef-1", "t-fan", 50, { exhaust_cfm: 420 }, { in1: ["eg-1", "neck"], in2: ["eg-2", "neck"] }), part("eg-2", "t-grille", 140, { airflow: 210 }, { neck: ["ef-1", "in2"] }),
        ...second,
      ],
    });
    const apart = zones([zone("z", "Class", ["class"], "rtu-1"), zone("z2", "Art 1", ["art"], "rtu-1"), zone("z3", "Art 2", ["art-2"], "rtu-1")]);
    expect(apart?.groups).toEqual([{ maxSupplyFraction: 0.1, spaceIds: ["art", "art-2"], suppliedCfm: 1000, requiredExhaustCfm: 1400, exhaustCfm: 420, returnedCfm: 580, share: 580 / 4500, within: false }]);
    // The two art rooms in one zone, counted together: the same 420 cfm.
    const together = zones([zone("z", "Class", ["class"], "rtu-1"), zone("z2", "Art", ["art", "art-2"], "rtu-1")]);
    expect(together?.groups[0]).toMatchObject({ suppliedCfm: 1000, exhaustCfm: 420, within: false });
  });

  it("a fan's place in a room credits nothing when its grilles can't be counted", () => {
    // EF-1 stands in the art room, but its second grille states no airflow.
    const own = [zone("z", "Class", ["class"], "rtu-1"), zone("z2", "Art", ["art"], "rtu-1")];
    const inRoom = part("ef-1", "t-fan", 50, { exhaust_cfm: 420 }, { in1: ["eg-1", "neck"], in2: ["eg-2", "neck"] });
    expect(check({ second: null, more: [...own, inRoom] })?.groups[0]).toMatchObject({ exhaustCfm: 0, within: false });
    // With no grilles drawn, a fan in the room still counts at its own airflow.
    expect(check({ more: [...own, part("ef-1", "t-fan", 50, { exhaust_cfm: 420 }), part("eg-1", "t-grille", 300, {}), part("eg-2", "t-grille", 300, {})] })?.groups[0]).toMatchObject({ exhaustCfm: 420, within: true });
  });

  it("a fan assigned to the room's zone goes by its grilles too, credited or not", () => {
    // EF-1 serves the art room's zone and states 420 cfm, but EG-2 states no airflow, or is on no duct, or EF-1 is too small.
    const own = (exhaust_cfm: number, links: Links = { in1: ["eg-1", "neck"], in2: ["eg-2", "neck"] }) => [zone("z", "Class", ["class"], "rtu-1"), zone("z2", "Art", ["art"], "rtu-1"), zone("z3", "Art exhaust", ["art"], "ef-1"), part("ef-1", "t-fan", -80, { exhaust_cfm }, links)];
    for (const c of [{ second: null, more: own(420) }, { loose: true, more: own(420, { in1: ["eg-1", "neck"] }) }, { more: own(300) }]) {
      const r = check(c);
      expect(r?.groups[0]).toMatchObject({ exhaustCfm: 0, returnedCfm: 575, within: false });
      expect(words(r)).toMatch(/Not credited in 105 Art room: /);
    }
    expect(check({ more: own(420) })?.groups[0]).toMatchObject({ exhaustCfm: 420, within: true });
  });

  // Two art rooms in one zone, 500 cfm each when the second states its airflow, beside a classroom at 3,500 cfm.
  const twoArtRooms = (second: Record<string, ParamValue>, fan: readonly BimElement[]) => check({ artCfm: 500, more: [
    partType("t-unit3", "mechanical_equipment", ["sa1", "sa2", "sa3"].map((id) => port(id, "supply_air", "out"))),
    part("rtu-1", "t-unit3", -50, { outdoor_cfm: 700 }, { sa1: ["sd-1", "neck"], sa2: ["sd-2", "neck"], sa3: ["sd-5", "neck"] }),
    part("sd-1", "t-diffuser", 5, { airflow: 3500 }, { neck: ["rtu-1", "sa1"] }), part("sd-5", "t-diffuser", 125, second, { neck: ["rtu-1", "sa3"] }),
    room("art-2", "107", "Art room", useOf("art_classroom"), 120, 40), zone("z", "Class", ["class"], "rtu-1"), zone("z2", "Art", ["art", "art-2"], "rtu-1"), ...fan,
  ] });
  const zoneFan = [part("ef-1", "t-fan", 50, { exhaust_cfm: 800, fan_speeds: 2 }), part("eg-1", "t-grille", 300, {}), part("eg-2", "t-grille", 300, {})];

  it("says a lower speed isn't checked for a fan credited to rooms counted together", () => {
    const drawn = twoArtRooms({ airflow: 500 }, [part("ef-1", "t-fan", -80, { fan_speeds: 2 }, { in1: ["eg-1", "neck"], in2: ["eg-2", "neck"] })]);
    expect(drawn?.groups[0]).toMatchObject({ suppliedCfm: 1000, exhaustCfm: 420 });
    expect(words(drawn)).toMatch(/EF-1 states 2 fan speeds, and that isn't checked\.$/);
    // 1,000 − 800 = 200 of 4,500 cfm.
    const byZone = twoArtRooms({ airflow: 500 }, zoneFan);
    expect(byZone?.groups[0]).toMatchObject({ suppliedCfm: 1000, exhaustCfm: 800, within: true });
    expect(words(byZone)).toMatch(/EF-1 states 2 fan speeds, and that isn't checked\.$/);
  });

  it("credits nothing, and says why, when one of the rooms counted together has no supply air stated", () => {
    // 800 cfm set against the first room's 500 cfm alone would say nothing comes back. 500 of 4,000 cfm is over already.
    const r = twoArtRooms({}, zoneFan);
    expect(r?.status).toBe("over");
    expect(r?.groups[0]).toMatchObject({ suppliedCfm: 500, exhaustCfm: 0, returnedCfm: 500, within: false });
    expect(words(r)).toMatch(/No exhaust is credited in Art, because the model doesn't state the supply air of 107 Art room\.$/);
    // 300 of 3,800 cfm is 7.9%, but the second room's air isn't in it, so it isn't "within" either.
    const less = twoArtRooms({}, [...zoneFan, part("sd-2", "t-diffuser", 45, { airflow: 300 }, { neck: ["rtu-1", "sa2"] })]);
    expect(less).toMatchObject({ status: "unknown", steps: [], groups: [{ suppliedCfm: 300, exhaustCfm: 0, within: false }] });
    expect(words(less)).toMatch(/^RTU-1: how much of its supply air can be air from 105 Art room and 107 Art room can't be worked out, because the model doesn't state all the supply air of 107 Art room\. The limit is 10%\. What is stated comes to 7\.9%/);
  });

  it("counts the whole zone, and says why, when the rooms can't be told apart", () => {
    const r = check({ artCfm: 0, more: [{ ...(zone("z", "East rooms", ["class", "art"], "rtu-1") as Extract<BimElement, { kind: "zone" }>), values: { supply_cfm: 2450 } }] });
    expect(r?.groups[0]).toMatchObject({ suppliedCfm: 2450, exhaustCfm: 0, share: 1, within: false });
    expect(words(r)).toMatch(/All the air supplied to East rooms is counted and no exhaust is credited, because its rooms are counted as one ventilation zone\./);
  });

  it("says a stated lower speed isn't checked", () => {
    const r = check({ unit: { cooling_stage_1_airflow_cfm: 1600, cooling_stage_2_airflow_cfm: 2450 }, fan: { fan_speeds: 2 } });
    expect(r?.status).toBe("within");
    expect(words(r)).toMatch(/This is at the design airflows only: RTU-1 states 1,600 cfm at its lowest cooling stage and EF-1 states 2 fan speeds, and that isn't checked\.$/);
  });
});
