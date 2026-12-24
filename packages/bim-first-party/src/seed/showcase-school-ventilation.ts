// SPDX-License-Identifier: Apache-2.0
import { showcaseTable } from "./showcase-table";
import { pinSpaceUse, pinnedUseForCommand } from "@permitzip/bim-calc";
import { partDefinition, type Command, type ElementId, type ModelState, type ParamDef, type PartConnector, type Vec2 } from "@permitzip/bim-kernel";
import { spaceUseCatalog, spaceUseRateTargets } from "@permitzip/bim-library";
import { EZ_COOLING_KEY, EZ_COOLING_REASON_KEY, EZ_HEATING_KEY, EZ_HEATING_REASON_KEY, evaluateMultiZoneSystemFromModel, OCCUPANT_DIVERSITY_KEY, OCCUPANT_DIVERSITY_REASON_KEY, ventilationTableLines, ventilationTableOf, type MultiZoneVentilationResult } from "@permitzip/bim-pack-mechanical";
import { resolveSpaceInternalLoads } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";

const FT = 304.8;
// Far outside the campus, north-east of every other study.
const X0 = 600_000;
const Y0 = 300_000;
const pt = (xFt: number, yFt: number): Vec2 => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });
const rect = (xFt: number, yFt: number, wFt: number, dFt: number): Vec2[] => [pt(xFt, yFt), pt(xFt + wFt, yFt), pt(xFt + wFt, yFt + dFt), pt(xFt, yFt + dFt)];

/**
 * M-306: three rooms of a school wing on one rooftop unit, each with a use from
 * the Education and Sports and amusement groups of IMC Table 403.3.1.1.
 *
 *   S101 classroom, ages 5 to 8   30 ft × 30 ft =   900 ft²   23 people   338 cfm
 *   S102 art room                 40 ft × 25 ft = 1,000 ft²   20 people   380 cfm, 700 cfm exhaust
 *   S103 gym floor               100 ft × 50 ft = 5,000 ft²   35 people 1,600 cfm
 *
 * The art room must be exhausted and little of its air may come back in a
 * shared supply airstream. EF-S1 draws the required 700 cfm, so 1,500 − 700 =
 * 800 cfm of the art zone's supply can return: 10.8% of RTU-S1's 7,400 cfm,
 * over the 10% limit. At 900 cfm the fan leaves 600 cfm (8.1%).
 *
 * With the three rooms in one zone, the art room is still judged by its own
 * diffuser and exhaust: two grilles ducted to EF-S2 take 900 cfm of its 1,500.
 *
 * The rooms are drawn in a copy of the model that is never saved. Every
 * whole-building check reads every room (lighting levels, the envelope, loads),
 * and three bare rooms would fail the campus's own. The sheet prints what the
 * ventilation engine says of them; the `school-ventilation` example draws them.
 *
 * "Occupant counts entered by hand" enters two counts in another copy: 30 in
 * the classroom (table 23) and 12 in the gym (table 35), each with its source
 * and justification, and stores the gym's Ez for warm air and RTU-S1's
 * occupant diversity. The gym then needs 20 × 12 + 0.18 × 5,000 = 1,140 cfm,
 * and still needs approval. The counts and reasons are made up.
 *
 * "One zone, three rooms" puts the rooms in one model zone, each with a supply
 * diffuser, in three more copies: outdoor air of 2,310 and 2,200 cfm, and the
 * gym's airflow left out. The rooms' Voz add up to 2,318 cfm, but with D = 0.8
 * and Ev the system needs 2,306, so 2,310 is enough and 2,200 is not.
 *
 * "Two units in the gym" adds RTU-S2 to another copy, with one 1,250 cfm
 * diffuser in the gym, and its ceiling return grille on the same link. The
 * grille supplies nothing, so RTU-S1 brings 5,000 of 6,250 cfm, 80%.
 *
 * The table of a firm's uses gives the rooms uses from a made-up firm's code table and
 * reads what their loads take by default (`library-use-loads` example).
 */
export const SCHOOL_VENTILATION = {
  sheetId: "sheet-m306-school-ventilation",
  levelId: "L1",
  unitId: "m306-rtu-s1",
  fanId: "m306-ef-s1",
  spaces: { classroom: "sp-m306-classroom", art: "sp-m306-art", gym: "sp-m306-gym" },
  zones: { classroom: "zone-m306-classroom", art: "zone-m306-art", gym: "zone-m306-gym" },
} as const;

const OCCUPANCY_ZONE = "zone-m306-entered-counts";
const { sheetId, levelId, unitId, fanId, spaces, zones } = SCHOOL_VENTILATION;

const airflow = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "cfm", min: 0 });

/** A plain box that states its airflows: enough for a zone to be served by it and for the air balance to read it. */
const statedAirflowType = (typeName: string, size: [number, number, number], params: readonly ParamDef[], category: "generic" | "mechanical_equipment" | "air_terminal" = "generic", connectors: PartConnector[] = []) =>
  partDefinition("School ventilation study", {
    typeName,
    category,
    typeParams: [],
    typeValues: {},
    instanceParams: [...params],
    connectors,
    geometry: [{ kind: "box", center: [0, 0, size[2] / 2], size }],
    symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "showcase" },
  });
const unitType = statedAirflowType("Rooftop unit · stated airflows", [2400, 1500, 1200], [airflow("supply_cfm", "Supply airflow"), airflow("outdoor_cfm", "Outdoor airflow"), airflow("heating_outdoor_cfm", "Outdoor airflow, heating")], "mechanical_equipment");
const diffuserType = statedAirflowType("Supply diffuser · stated airflow", [600, 600, 200], [airflow("supply_cfm", "Supply airflow")], "air_terminal");
const fanType = statedAirflowType("Exhaust fan · stated airflow", [600, 600, 450], [airflow("exhaust_cfm", "Exhaust airflow")]);

/** The rooms, their zones, the unit that serves them and the art room's fan. Run on a copy: see `showcaseSchoolVentilationSheet`. */
export function schoolVentilationStudyCommands(model: ModelState): readonly Command[] {
  if (model.elements[levelId]?.kind !== "level") throw new Error(`The school ventilation study needs the Showcase level ${levelId}`);
  const { catalog } = spaceUseCatalog();
  const targets = spaceUseRateTargets();
  const useOf = (useId: string) => {
    const row = catalog.get(useId);
    if (!row) throw new Error(`Missing built-in space use ${useId}`);
    const pinned = pinSpaceUse(catalog.libraryId, row, targets);
    if (typeof pinned === "string") throw new Error(pinned);
    return pinnedUseForCommand(pinned);
  };
  return [
    {
      type: "create_space",
      spaces: [
        { spaceId: spaces.classroom, levelId, number: "S101", name: "CLASSROOM (AGES 5-8)", use: useOf("classroom_5_8"), ceilingHeightMm: 2743, outline: rect(0, 0, 30, 30) },
        { spaceId: spaces.art, levelId, number: "S102", name: "ART ROOM", use: useOf("art_classroom"), ceilingHeightMm: 2743, outline: rect(40, 0, 40, 25) },
        { spaceId: spaces.gym, levelId, number: "S103", name: "GYM", use: useOf("gym_play_area"), ceilingHeightMm: 7315, outline: rect(90, 0, 100, 50) },
      ],
    },
    { type: "place_part", partId: unitId, typeId: "showcase:school-ventilation-unit@1", partType: unitType, levelId, position: pt(-12, 15), mark: "RTU-S1", values: { supply_cfm: 7400, outdoor_cfm: 3000 } },
    { type: "place_part", partId: fanId, typeId: "showcase:school-ventilation-fan@1", partType: fanType, levelId, position: pt(60, 12), offsetMm: 2743, mark: "EF-S1", values: { exhaust_cfm: 700 } },
    { type: "create_zone", zoneId: zones.classroom, name: "School · Classroom", purpose: "ventilation", spaceIds: [spaces.classroom], servedBy: unitId },
    { type: "create_zone", zoneId: zones.art, name: "School · Art room", purpose: "ventilation", spaceIds: [spaces.art], servedBy: unitId },
    { type: "create_zone", zoneId: zones.gym, name: "School · Gym", purpose: "ventilation", spaceIds: [spaces.gym], servedBy: unitId },
    { type: "set_element_values", elementIds: [zones.classroom], values: { supply_cfm: 900 } },
    { type: "set_element_values", elementIds: [zones.art], values: { supply_cfm: 1500 } },
    { type: "set_element_values", elementIds: [zones.gym], values: { supply_cfm: 5000 } },
  ];
}

/** Applies commands to a model and returns the result, as the seed's own runner does. */
export type SeedRunner = (model: ModelState, commands: readonly Command[]) => ModelState;

/** The study drawn in a copy of `model`, as built and with the fan raised to 900 cfm. Nothing is saved. */
export function schoolVentilationStudy(model: ModelState, run: SeedRunner): { readonly asDrawn: ModelState; readonly fanRaised: ModelState } {
  const asDrawn = run(model, schoolVentilationStudyCommands(model));
  const fanRaised = run(asDrawn, [{ type: "set_parameters", id: fanId, scope: "instance", values: { exhaust_cfm: 900 } }]);
  return { asDrawn, fanRaised };
}

/** The study with two counts entered by hand and their reasons, the gym's Ez for each supply case and the unit's diversity. */
export function schoolOccupancyStudy(asDrawn: ModelState, run: SeedRunner): ModelState {
  return run(asDrawn, [
    { type: "edit_space", spaceId: spaces.classroom, occupants: 30, occupantsBasis: { source: "owner_count", justification: "Two sections share the room for testing", reference: "Owner's program" } },
    { type: "edit_space", spaceId: spaces.gym, occupants: 12, occupantsBasis: { source: "owner_count", justification: "Classes are limited to 12 people", reference: "Owner's class schedule", approval: { status: "requested", by: "the code official" } } },
    { type: "set_element_values", elementIds: [spaces.gym], values: { [EZ_COOLING_KEY]: 1, [EZ_COOLING_REASON_KEY]: "Ceiling supply of cool air", [EZ_HEATING_KEY]: 0.8, [EZ_HEATING_REASON_KEY]: "Ceiling supply of warm air, ceiling return" } },
    { type: "set_element_values", elementIds: [unitId], values: { [OCCUPANT_DIVERSITY_KEY]: 0.8, [OCCUPANT_DIVERSITY_REASON_KEY]: "Gym classes come from the classrooms" } },
    // 30 people need more supply air than 23 did.
    { type: "set_element_values", elementIds: [zones.classroom], values: { supply_cfm: 1800 } },
    { type: "set_parameters", id: unitId, scope: "instance", values: { supply_cfm: 8300 } },
    { type: "create_zone", zoneId: OCCUPANCY_ZONE, name: "School · Entered counts", purpose: "thermal", spaceIds: [spaces.classroom, spaces.art, spaces.gym] },
  ]);
}

const ONE_ZONE = "zone-m306-one-zone";

/** The study with its three rooms in one model zone, each supplied by a diffuser: whether RTU-S1's outdoor air covers what the system needs. */
export function schoolOneZoneStudy(asDrawn: ModelState, run: SeedRunner, outdoorCfm: number, gymCfm = 5000): ModelState {
  const at = { classroom: pt(15, 15), art: pt(60, 5), gym: pt(140, 25) };
  const supply = { classroom: 900, art: 1500, gym: gymCfm };
  return run(asDrawn, [
    { type: "delete_elements", ids: Object.values(zones), policy: "refuse" },
    { type: "create_zone", zoneId: ONE_ZONE, name: "School · One zone", purpose: "thermal", spaceIds: Object.values(spaces), servedBy: unitId },
    ...(["classroom", "art", "gym"] as const).map((room): Command => ({ type: "place_part", partId: `m306-sd-${room}`, typeId: "showcase:school-ventilation-diffuser@1", partType: diffuserType, levelId, position: at[room], offsetMm: 2743, mark: `SD-${room}`, values: { supply_cfm: supply[room] } })),
    { type: "set_element_values", elementIds: [unitId], values: { [OCCUPANT_DIVERSITY_KEY]: 0.8, [OCCUPANT_DIVERSITY_REASON_KEY]: "Gym classes come from the classrooms" } },
    { type: "set_parameters", id: unitId, scope: "instance", values: { outdoor_cfm: outdoorCfm } },
  ]);
}

const collar = (id: string, label: string, flowDirection: "in" | "out", z: number, more: Partial<PartConnector> = {}): PartConnector => ({ id, label, domain: "duct", systemKind: "exhaust_air", position: [0, 0, z], direction: [0, 0, z > 0 ? 1 : -1], shape: "round", diameter: 304.8, flowDirection, ...more });
const roofFanType = statedAirflowType("Roof exhaust fan · ducted", [600, 600, 450], [airflow("exhaust_cfm", "Exhaust airflow")], "mechanical_equipment", [collar("inlet", "Inlet", "in", 0), collar("discharge", "Open discharge", "out", 450, { openAsDesigned: true })]);
const grilleType = statedAirflowType("Exhaust grille · neck", [600, 600, 200], [airflow("airflow", "Airflow")], "air_terminal", [collar("neck", "Neck", "out", 200, { flow: { param: "airflow" } })]);

/** The one-zone study with the art room's fan on the roof, ducted to two grilles in the room. */
export function schoolDuctedExhaustStudy(asDrawn: ModelState, run: SeedRunner): ModelState {
  const grille = (n: number, xFt: number): Command => ({ type: "place_part", partId: `m306-eg-s${n}`, typeId: "showcase:school-ventilation-exhaust-grille@1", partType: grilleType, levelId, position: pt(xFt, 18), offsetMm: 2743, mark: `EG-S${n}`, values: { airflow: 450 } });
  return run(schoolOneZoneStudy(asDrawn, run, 3000), [
    { type: "delete_elements", ids: [fanId], policy: "refuse" },
    { type: "place_part", partId: "m306-ef-s2", typeId: "showcase:school-ventilation-roof-fan@1", partType: roofFanType, levelId, position: pt(48, 18), offsetMm: 4267, mark: "EF-S2", values: { exhaust_cfm: 900 } },
    grille(1, 58),
    grille(2, 70),
    { type: "route_run", idPrefix: "m306-ea", levelId, domain: "duct", size: { shape: "round", diameter: 304.8 }, elevationMm: 3600, system: { id: "m306-exhaust", kind: "exhaust_air", name: "Art room exhaust" }, from: { kind: "part", partId: "m306-ef-s2", connectorId: "inlet" }, points: [pt(48, 18), pt(70, 18)], to: { kind: "part", partId: "m306-eg-s2", connectorId: "neck" } },
    { type: "connect_into", from: [{ elementId: "m306-eg-s1", port: "neck" }], into: "m306-ea-s2", idPrefix: "m306-eg-tap" },
  ]);
}

/** The one-zone study with warm supply air counted in the gym, and the outdoor airflow RTU-S1 states for heating. Null: none. */
export function schoolWarmSupplyStudy(asDrawn: ModelState, run: SeedRunner, heatingCfm: number | null): ModelState {
  return run(schoolOneZoneStudy(asDrawn, run, 2310), [
    { type: "set_element_values", elementIds: [spaces.gym], values: { [EZ_COOLING_KEY]: 1, [EZ_COOLING_REASON_KEY]: "Ceiling supply of cool air", [EZ_HEATING_KEY]: 0.8, [EZ_HEATING_REASON_KEY]: "Ceiling supply of warm air, ceiling return" } },
    ...(heatingCfm === null ? [] : [{ type: "set_parameters", id: unitId, scope: "instance", values: { heating_outdoor_cfm: heatingCfm } } satisfies Command]),
  ]);
}

const duct = (id: string, label: string, systemKind: string, flowDirection: "in" | "out", more: Partial<PartConnector> = {}): PartConnector => ({ id, label, domain: "duct", systemKind, position: [0, 0, 0], direction: [0, 0, 1], shape: "round", diameter: 12 * 25.4, flowDirection, ...more });
const [unit2Id, link2Id] = ["m306-rtu-s2", "m306-rtu-s2-air"] as const;
const ducted = {
  unit: statedAirflowType("Rooftop unit · supply port", [2400, 1500, 1200], [airflow("supply_cfm", "Supply airflow"), airflow("outdoor_cfm", "Outdoor airflow"), airflow("heating_outdoor_cfm", "Outdoor airflow, heating")], "mechanical_equipment", [duct("supply", "Supply", "supply_air", "out"), duct("return", "Return", "return_air", "in")]),
  diffuser: statedAirflowType("Supply diffuser · neck", [600, 600, 200], [airflow("airflow", "Airflow")], "air_terminal", [duct("neck", "Neck", "supply_air", "in", { flow: { param: "airflow" } })]),
  grille: statedAirflowType("Return grille · open to the ceiling", [600, 600, 200], [], "air_terminal", [duct("face", "Open to the ceiling", "return_air", "out", { openAsDesigned: true })]),
};

/** The study with a second unit in the gym. One link from its supply port holds its diffuser there and its ceiling return grille. `heating`: the outdoor airflow each unit states for heating. */
export function schoolSharedGymStudy(asDrawn: ModelState, run: SeedRunner, heating?: { readonly first: number; readonly second: number }): ModelState {
  return run(asDrawn, [
    { type: "place_part", partId: unit2Id, typeId: "showcase:school-ventilation-ducted-unit@1", partType: ducted.unit, levelId, position: pt(200, 25), mark: "RTU-S2", values: { supply_cfm: 1250, outdoor_cfm: 400 } },
    { type: "place_part", partId: "m306-sd-s2", typeId: "showcase:school-ventilation-ducted-diffuser@1", partType: ducted.diffuser, levelId, position: pt(180, 20), offsetMm: 2743, mark: "SD-S2", values: { airflow: 1250 } },
    { type: "place_part", partId: "m306-rg-s2", typeId: "showcase:school-ventilation-return-grille@1", partType: ducted.grille, levelId, position: pt(180, 35), offsetMm: 2743, mark: "RG-S2" },
    { type: "create_service_link", linkId: link2Id, adapter: "mechanical", sourceId: unit2Id, sourcePort: "supply", members: [{ elementId: "m306-sd-s2", connector: "neck" }, { elementId: "m306-rg-s2", connector: "face" }], description: "RTU-S2 air to and from the gym" },
    ...(heating ? ([[unitId, heating.first], [unit2Id, heating.second]] as const).map(([id, heating_outdoor_cfm]): Command => ({ type: "set_parameters", id, scope: "instance", values: { heating_outdoor_cfm } })) : []),
  ]);
}

const cfm = (value: number | null | undefined): string => (value === null || value === undefined ? "—" : `${Math.round(value).toLocaleString("en-US")} cfm`);
const multiZone = (model: ModelState): MultiZoneVentilationResult => evaluateMultiZoneSystemFromModel(model.elements, unitId as ElementId, { standard: "imc" });

/** What the recirculation check says of the unit, in one line. */
function recirculationLine(system: MultiZoneVentilationResult): string {
  const warning = system.issues.find((i) => i.severity === "warning" && /recirculated/.test(i.message));
  if (warning) return warning.message;
  const group = system.recirculation?.groups[0];
  if (!group) return "No room on RTU-S1 limits recirculation.";
  return `RTU-S1: within the limit. Up to ${(group.share * 100).toFixed(1)}% of its supply air can be air recirculated from the art room (${cfm(group.suppliedCfm)} supplied, less ${cfm(group.exhaustCfm)} of exhaust); the limit is ${group.maxSupplyFraction * 100}%.`;
}

/** The study's rooms with uses from a made-up firm's code table, which carries its own ids: what their loads take by default. */
const FIRM_USES = [
  { room: spaces.classroom, name: "Classrooms (ages 5-8)" },
  { room: spaces.gym, name: "Gym, stadium, arena (play area)" },
  { room: spaces.art, name: "Maker space" },
  { room: spaces.art, name: "Maker space", builtinUseId: "art_classroom" },
] as const;

/** One line per use: the built-in use it follows, and the heat its people, lights and equipment then give off. */
export function firmUseLoadLines(asDrawn: ModelState): string[] {
  const perFt2 = (wPerM2: number): string => convert(wPerM2, "W/m2", "W/ft2").toFixed(2);
  const from = (source: string): string => (source === "space_use" ? "use" : "general default");
  return [
    "Use in the firm's table | Built-in use it follows | Matched by | Heat per person W | Lights W/ft² | Equipment W/ft²",
    ...FIRM_USES.map(({ room, name, ...link }) => {
      const space = asDrawn.elements[room];
      if (space?.kind !== "space") throw new Error(`The school ventilation study has no room ${room}`);
      const { use, gains, lpdWPerM2, plugLoadWPerM2, sources } = resolveSpaceInternalLoads(asDrawn, { ...space, use: { libraryId: "example-code-table", useId: "example.use", name, rates: [], ...link } }, 100);
      const matched = use && "matchedBy" in use ? use : null;
      return [name, matched?.builtinName ?? "None: not recognized", matched ? (matched.matchedBy === "link" ? "Stated link" : "Row name") : "—", `${gains.people.heatW.value} (${from(gains.people.heatW.source)})`, `${perFt2(lpdWPerM2)} (${from(sources.lighting)})`, `${perFt2(plugLoadWPerM2)} (${from(sources.equipment)})`].join(" | ");
    }),
  ];
}

/**
 * The sheet. The study is drawn with `run` in a copy that is thrown away, so the campus keeps its rooms, its
 * lighting levels and its envelope.
 */
export function showcaseSchoolVentilationSheet(model: ModelState, run: SeedRunner): readonly Command[] {
  const { asDrawn, fanRaised } = schoolVentilationStudy(model, run);
  // The engine's own table for each zone: a governing-code line, the column heads, one line per room, the zone's totals and the source of the rates.
  const tables = [zones.classroom, zones.art, zones.gym].map((zoneId) => ventilationTableLines(ventilationTableOf(asDrawn.elements, { kind: "zone", zoneId: zoneId as ElementId })));
  // The study is stored words in the units it was drawn in, so the area's unit sits once in the column head, not on every number.
  const heads = (tables[0]?.find((line) => line.startsWith("Space | ")) ?? "").replace(" | Area | ", " | Area ft² | ");
  const roomLine = (line: string): string => line.replace(/ \| ([\d,]+) ft² \| /, " | $1 | ");
  const roomLines = tables.map((lines) => roomLine(lines.find((line) => /^S10\d /.test(line)) ?? ""));
  const entered = schoolOccupancyStudy(asDrawn, run);
  const enteredLines = ventilationTableLines(ventilationTableOf(entered.elements, { kind: "zone", zoneId: OCCUPANCY_ZONE as ElementId }));
  const enteredSystem = multiZone(entered);
  const oneZone = ([["2,310 cfm of outdoor air", 2310, 5000], ["2,200 cfm of outdoor air", 2200, 5000], ["2,310 cfm, no airflow stated in the gym", 2310, 0]] as const).map(([label, outdoor, gym]) => ({
    label,
    lines: ventilationTableLines(ventilationTableOf(schoolOneZoneStudy(asDrawn, run, outdoor, gym).elements, { kind: "zone", zoneId: ONE_ZONE as ElementId })),
  }));
  const warmSupply = ([["Ez 0.8 in the gym, heating airflow not stated", null], ["The same, 2,400 cfm for heating", 2400], ["The same, 2,350 cfm for heating", 2350]] as const).map(([label, heating]) => ({
    label,
    lines: ventilationTableLines(ventilationTableOf(schoolWarmSupplyStudy(asDrawn, run, heating).elements, { kind: "zone", zoneId: ONE_ZONE as ElementId })),
  }));
  const zoneHeads = oneZone[0]?.lines.find((line) => line.startsWith("Zone | ")) ?? "";
  const rates = tables[0]?.find((line) => line.startsWith("Rates: ")) ?? "";
  const { catalog } = spaceUseCatalog();
  const art = catalog.get("art_classroom");
  const citeOf = (useId: string): string => {
    const cite = catalog.get(useId)?.rates[0]?.cite;
    return cite ? `${cite.code} ${cite.edition ?? ""} ${cite.clause}`.replace(/\s+/g, " ") : "";
  };
  const before = multiZone(asDrawn);
  const sharedGym = multiZone(schoolSharedGymStudy(asDrawn, run));
  const gymAlone = multiZone(schoolSharedGymStudy(asDrawn, run, { first: 2400, second: 0 }));
  const after = multiZone(fanRaised);
  const ducted = multiZone(schoolDuctedExhaustStudy(asDrawn, run)).recirculation?.steps[0]?.detail ?? "";
  const note = (key: string, y: number, title: string, lines: readonly string[]): Command => ({
    type: "create_text_note",
    itemId: `note-m306-${key}`,
    ownerId: sheetId,
    at: { x: 45, y },
    width: 730,
    textSize: 3.2,
    paragraphs: [{ runs: [{ text: title, bold: true }] }, ...lines.filter((line) => line !== "").map((line) => ({ runs: [{ text: line }] }))],
  });
  return [
    { type: "create_sheet", sheetId, number: "M-306", name: "SCHOOL VENTILATION BY SPACE USE", discipline: "mechanical", group: "Mechanical", sortOrder: 405 },
    note("basis", 34, "SCHOOL VENTILATION BY SPACE USE (IMC 2021 TABLE 403.3.1.1)", [
      "Three rooms of a school wing on rooftop unit RTU-S1 (7,400 cfm supply, 3,000 cfm outdoor air). Each room takes its people, outdoor air and exhaust from its space use: classrooms for ages 5 to 8, art classrooms, and gym play areas. Nothing was typed on a room.",
      "The numbers below are the ventilation engine's, read from the three rooms drawn in a copy of this model when the Showcase was built. The rooms are not saved here: every whole-building check reads every room, and three bare rooms would count against the campus. This sheet does not change when the model does. Run the school-ventilation example to draw the rooms and read the same numbers live.",
    ]),
    showcaseTable(sheetId, "note-m306-rooms", 3.2, 45, 76, 680, "OUTDOOR AIR AND EXHAUST BY ROOM", [heads, ...roomLines, rates].filter(Boolean)),
    note("cites", 124, "WHERE EACH RATE COMES FROM", [
      `S101: ${citeOf("classroom_5_8")}.   S102: ${citeOf("art_classroom")}.   S103: ${citeOf("gym_play_area")}.`,
      art?.recirculation ? `Art classrooms: ${art.recirculation.why} (${art.recirculation.cite.code} ${art.recirculation.cite.edition ?? ""} ${art.recirculation.cite.clause})` : "",
      "Engineering defaults from the space-use library. None is verified against a code library record: check each against the adopted code before it is relied on.",
    ]),
    note("recirculation", 166, "RECIRCULATION FROM THE ART ROOM", [
      `With EF-S1 at 700 cfm, the exhaust the use requires: ${recirculationLine(before)}`,
      `With EF-S1 raised to 900 cfm: ${recirculationLine(after)}`,
      `With the three rooms in one zone and a roof fan ducted to two grilles in the art room: ${ducted}`,
      `RTU-S1 outdoor air: ${cfm(before.unitOutdoorAirCfm)} against a required intake of ${cfm(before.votCfm)} (${before.unitComparison}).`,
    ]),
    note("firm-uses", 206, "LOADS WHEN THE USE COMES FROM A FIRM'S OWN CODE TABLE", [
      "People, lights and equipment heat are kept by built-in use. A use from another library follows a stated link, or the built-in use with the same code table row name. Nothing is guessed from a similar name: an unmatched use keeps the general defaults, and the assumptions report names it. Some built-in uses have no lighting or equipment value yet and take the general default too.",
    ]),
    showcaseTable(sheetId, "note-m306-firm-use-loads", 3.2, 45, 226, 680, "LOAD DEFAULTS BY USE", firmUseLoadLines(asDrawn)),
    note("entered-counts", 282, "OCCUPANT COUNTS ENTERED BY HAND", [
      "The same three rooms with two counts entered in place of the table's, each with its source and justification. The classroom's supply is raised to 1,800 cfm and RTU-S1's to 8,300 cfm. The table prints both counts, and a footnote carries the reason and any approval still needed. The counts and reasons are made up.",
    ]),
    showcaseTable(sheetId, "note-m306-entered-counts-table", 3.2, 45, 300, 680, "OUTDOOR AIR WITH ENTERED COUNTS", [
      heads,
      // A field block reads [ ] as an optional group, so the footnote marks are escaped.
      ...enteredLines.filter((line) => /^S10\d /.test(line)).map((line) => roomLine(line).replace(/[[\]]/g, "\\$&")),
    ]),
    note("entered-counts-why", 340, "WHY EACH COUNT STANDS", [
      ...enteredLines.filter((line) => /^\[\d+\] /.test(line)),
      ...enteredSystem.steps.filter((step) => step.label === "Occupant diversity (D)" || step.label === "Cooling and heating supply").map((step) => `${step.label}: ${step.detail.replace(/[^.]$/, "$&.")}`),
      ...enteredSystem.issues.filter((issue) => /credited twice/.test(issue.message)).map((issue) => `Check: ${issue.message}`),
      `RTU-S1 outdoor air: ${cfm(enteredSystem.unitOutdoorAirCfm)} against a required intake of ${cfm(enteredSystem.votCfm)} (${enteredSystem.unitComparison}).`,
    ]),
    note("one-zone", 404, "ONE ZONE, THREE ROOMS", [
      "The same three rooms in one model zone, each with a supply diffuser. Their uses differ, so each is a ventilation zone of its own, and RTU-S1 is compared with what the multi-zone calculation says its system needs, not with the sum of the rooms. With D = 0.8 that is a little less than the sum. A unit below it is SHORT, and one whose rooms don't all state their airflow isn't compared unless it is below the least they can need. With warm supply air counted at Ez 0.8 in the gym, the need in heating is larger, and it is compared with the outdoor airflow RTU-S1 states for heating.",
    ]),
    showcaseTable(sheetId, "note-m306-one-zone-table", 3.2, 45, 426, 680, "RTU-S1 AGAINST WHAT ITS SYSTEM NEEDS", [
      zoneHeads.replace(/^Zone/, "Case"),
      ...[...oneZone, ...warmSupply].map(({ label, lines }) => (lines.find((line) => line.startsWith("School · One zone | ")) ?? "").replace(/^School · One zone/, label)),
    ]),
    note("one-zone-why", 487, "HOW THE NEED WAS FOUND", oneZone.filter((_, i) => i !== 1).map(({ label, lines }) => `${label}: ${lines.find((line) => line.startsWith("RTU-S1 serves ")) ?? ""}`)),
    note("shared-gym", 526, "TWO UNITS IN THE GYM", [
      "RTU-S2 is added with one 1,250 cfm diffuser in the gym. Its ceiling return grille is on the same supply link and supplies nothing, so it doesn't count.",
      ...(sharedGym.zoningNotes ?? []),
      `RTU-S1 outdoor air: ${cfm(sharedGym.unitOutdoorAirCfm)} against a required intake of ${cfm(sharedGym.votCfm)} (${sharedGym.unitComparison}).`,
      `With 2,400 cfm stated for heating on RTU-S1 and 0 on RTU-S2: ${(gymAlone.zoningNotes ?? []).filter((line) => line.startsWith("While heating")).join(" ")} It needs ${cfm(gymAlone.unitCheck?.heating?.votCfm ?? null)} while heating (${gymAlone.unitCheck?.heating?.comparison ?? "unknown"}).`,
    ]),
  ];
}
