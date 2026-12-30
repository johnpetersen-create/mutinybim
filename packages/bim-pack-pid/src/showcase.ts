import { asElementId, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { PID_KIND, PID_RECORD, PLACE_ON_PID, PID_VALUE } from "./ids";

/**
 * An example P&ID for the Showcase, and the pump skid it is read from. Every name and number is made up.
 *
 * Two pumps push rinse water through a check valve and an isolation valve each, into one header with a flow meter and
 * a drain valve. The diagram stores no tag, size or valve position of its own: change one in the model and it changes here.
 */
export const PID_SHOWCASE = { pid: "PID-EX1", sheetId: "pid-ex-sheet", viewId: "pid-ex-view", line: { header: "RW-EX1", standby: "RW-EX2" } } as const;

const IN = 25.4;
const SIZE = { shape: "pipe", nominalMm: 4 * IN, material: "copper" } as const;
const HEIGHT = 900;
/** South of the Showcase's site, clear of everything else on Level 1. */
const ORIGIN = { x: 0, y: -40_000 };
const SPACE = 1500;

const inline = (familyName: string, ends: "both" | "out" | "in"): PartTypeDefinition => ({
  familyName,
  typeName: '4"',
  category: ends === "out" ? "mechanical_equipment" : "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  tagFields: ["mark"],
  connectors: (["in", "out"] as const).filter((end) => ends === "both" || ends === end).map((end) => ({
    id: end, label: end === "in" ? "Inlet" : "Outlet", domain: "pipe" as const, systemKind: "domestic_cold_water" as const,
    position: [end === "in" ? -150 : 150, 0, 0] as [number, number, number], direction: [end === "in" ? -1 : 1, 0, 0] as [number, number, number],
    shape: "round" as const, diameter: 4 * IN, flowDirection: end,
  })),
  geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 240, 240] }],
  symbol: [{ kind: "polyline", closed: true, points: [[-150, -80], [150, 80], [150, -80], [-150, 80]] }],
  source: { kind: "builtin", libraryVersion: "pid-showcase" },
});

const TYPES = {
  pump: inline("Example end suction pump", "out"),
  check: inline("Example swing check valve", "both"),
  butterfly: inline("Example butterfly valve", "both"),
  meter: inline("Example magnetic flow meter", "both"),
  ball: inline("Example ball valve", "in"),
};

/** Tag, type, and place on the skid in steps along and across it. */
const DEVICES: readonly (readonly [mark: string, type: keyof typeof TYPES, along: number, across: number, closed?: boolean])[] = [
  ["P-EX1", "pump", 0, 0],
  ["CV-EX1", "check", 1, 0],
  ["V-EX1", "butterfly", 2, 0],
  ["FE-EX1", "meter", 4, 0],
  ["V-EX3", "ball", 5, 0, true],
  ["P-EX2", "pump", 0, 1],
  ["CV-EX2", "check", 1, 1],
  ["V-EX2", "butterfly", 2, 1],
];
const partId = (mark: string) => `pid-ex-${mark.toLowerCase()}`;

export function pidShowcaseCommands(levelId: string): readonly Record<string, unknown>[] {
  const at = (along: number, across: number) => ({ x: ORIGIN.x + along * SPACE, y: ORIGIN.y - across * SPACE });
  const system = { id: "pid-ex-rinse", kind: "domestic_cold_water", name: "Rinse water (example)" };
  const run = (n: number, from: string, to: string, more: Record<string, unknown> = {}) => ({
    type: "route_run", idPrefix: `pid-ex-run${n}`, levelId, domain: "pipe", size: SIZE, elevationMm: HEIGHT, system, points: [],
    from: { kind: "part", partId: partId(from), connectorId: "out" }, to: { kind: "part", partId: partId(to), connectorId: "in" }, ...more,
  });
  const record = (id: string, kind: string, values: Record<string, string>) => ({ id: `pid-ex-${id}`, kind, values });
  const tag = (mark: string, place: string, values: Record<string, string> = {}) => record(`tag-${mark.toLowerCase()}`, PID_RECORD.tag, { of: partId(mark), tag: mark, at: place, ...values });
  const markup = (n: number, form: string, values: Record<string, string>) => record(`mark-${n}`, PID_RECORD.markup, { form, ...values });
  return [
    ...DEVICES.map(([mark, type, along, across]) => ({ type: "place_part", partId: partId(mark), typeId: `pid-ex:${type}@1`, partType: TYPES[type], levelId, position: at(along, across), offsetMm: HEIGHT, mark })),
    run(1, "P-EX1", "CV-EX1"),
    run(2, "CV-EX1", "V-EX1"),
    run(3, "V-EX1", "FE-EX1"),
    run(4, "FE-EX1", "V-EX3"),
    run(5, "P-EX2", "CV-EX2"),
    run(6, "CV-EX2", "V-EX2"),
    run(7, "V-EX2", "", { points: [at(3, 1), at(3, 0)], to: { kind: "run_branch", segmentId: "pid-ex-run3-s1" } }),
    { type: "set_element_values", elementIds: DEVICES.map(([mark]) => asElementId(partId(mark))), values: { [PID_VALUE.drawnOn]: PID_SHOWCASE.pid } },
    { type: "set_element_values", elementIds: DEVICES.filter(([, , , , closed]) => closed).map(([mark]) => asElementId(partId(mark))), values: { [PID_VALUE.normalPosition]: "Closed" } },
    { type: "set_element_values", elementIds: ["pid-ex-run1-s1", "pid-ex-run2-s1", "pid-ex-run3-s1", "pid-ex-run4-s1"], values: { [PID_VALUE.lineNumber]: PID_SHOWCASE.line.header } },
    { type: "set_element_values", elementIds: ["pid-ex-run5-s1", "pid-ex-run6-s1", "pid-ex-run7-s1", "pid-ex-run7-s2"], values: { [PID_VALUE.lineNumber]: PID_SHOWCASE.line.standby } },
    {
      type: PLACE_ON_PID,
      diagram: PID_SHOWCASE.pid,
      records: [
        record("sheet-record", PID_RECORD.sheet, {}),
        // Both pipes name the symbols they run between, so they follow when somebody moves one.
        record("line-1", PID_RECORD.line, { line: PID_SHOWCASE.line.header, path: "@P-EX1 @CV-EX1 @V-EX1 @FE-EX1 @V-EX3", arrows: "290,@V-EX1/r 420,@V-EX1/r", dots: "330,@V-EX1", label_at: "370,142/middle" }),
        record("line-2", PID_RECORD.line, { line: PID_SHOWCASE.line.standby, path: "@P-EX2 @CV-EX2 @V-EX2 330,@V-EX2 330,@V-EX1", arrows: "290,@V-EX2/r", label_at: "262,222/middle" }),
        tag("P-EX1", "80,150"),
        tag("CV-EX1", "160,150"),
        tag("V-EX1", "240,150"),
        tag("FE-EX1", "470,150", { bubble: "470,122" }),
        tag("V-EX3", "560,150"),
        tag("P-EX2", "80,230"),
        tag("CV-EX2", "160,230"),
        tag("V-EX2", "240,230"),
        markup(1, "function", { path: "470,70", text: "FIC-EX1", style: "shared" }),
        markup(2, "signal", { path: "470,114 470,79" }),
        markup(3, "signal", { path: "461,70 @P-EX1,70 @P-EX1", style: "arrow" }),
        markup(4, "interlock", { path: "270,70", text: "I-1" }),
        markup(5, "text", { text: "MADE-UP EXAMPLE. TAGS, PIPE SIZES AND NORMAL POSITIONS ARE READ FROM THE MODEL.|MOVE A SYMBOL AND ITS PIPE FOLLOWS.", text_at: "60,290" }),
      ],
    },
    { type: "create_view", viewId: PID_SHOWCASE.viewId, name: "Example P&ID: Rinse Water", viewType: "detail", props: { diagram: { kind: PID_KIND, hints: { systemScope: PID_SHOWCASE.pid } } } },
    { type: "create_sheet", sheetId: PID_SHOWCASE.sheetId, number: PID_SHOWCASE.pid, name: "EXAMPLE P&ID: RINSE WATER (OPT-IN ADD-ON)", group: "P&IDs (add-on)", sortOrder: 903 },
    { type: "place_viewport", viewportId: "pid-ex-viewport", sheetId: PID_SHOWCASE.sheetId, viewId: PID_SHOWCASE.viewId, center: { x: 380, y: 300 }, scale: 1, title: "none" },
  ];
}
