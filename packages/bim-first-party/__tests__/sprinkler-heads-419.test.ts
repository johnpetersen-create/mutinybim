/** @jest-environment node */
import {
  asRevision, builtinFormTemplate, builtinPartType, builtinPartTypes, commandSchema, DEFAULT_SETTINGS, evaluateFormSchedule, executeCommand, readModelSnapshot, resolveConnectors, validateModel, withUpgradePolicy, worldConnector,
  type Command, type ModelState, type PartInstance, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { fpDeviceType } from "@permitzip/bim-library";
import { measure } from "@permitzip/bim-units";
import { readFpDevices } from "../src/fp-devices";
import { FP_MINIMUM } from "../src/fp-minimum";
import { installFirstPartyAddOns } from "../src";

/**
 * #419: a head was placed with no pipe connector. The library had no sprinkler
 * head at all: `fp.sprinkler_head` was a schedule class with no part behind it,
 * so every head was drawn by hand, and one drawn without a port could take no
 * pipe. The library now has three with a wet inlet.
 */
installFirstPartyAddOns();
type Edit = Command | Record<string, unknown>;
const attempt = (m: ModelState, c: Edit) => withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(c)));
const ok = (m: ModelState, ...edits: Edit[]) => edits.reduce<ModelState>((at, c) => {
  const r = attempt(at, c);
  if (!r.ok) throw Error(r.error.message);
  return r.model;
}, m);
const refusal = (m: ModelState, c: Edit) => { const r = attempt(m, c); return r.ok ? "accepted" : r.error.message; };

const STYLES = ["pendent", "upright", "sidewall"] as const;
type Style = (typeof STYLES)[number];
const typeId = (style: Style) => `builtin:fp-sprinkler-${style}@1`;
const definition = (style: Style): PartTypeDefinition => {
  const entry = builtinPartType(typeId(style));
  if (!entry) throw Error(`the library has no ${style} head`);
  return entry.definition;
};
const WET = { id: "wet", kind: "fire_protection_wet", name: "Wet" };
const run = (idPrefix: string, mm: number, points: readonly object[], extra: object = {}) =>
  ({ type: "route_run", idPrefix, levelId: "l", domain: "pipe", system: WET, elevationMm: 3000, size: { shape: "pipe", nominalMm: mm, material: "black_steel", spec: "sch40" }, points, ...extra });
const base = ok({ modelId: "heads", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  { type: "create_level", levelId: "l", name: "Level 1", elevationMm: 0 }, run("main", 50.8, [{ x: 0, y: 0 }, { x: 6000, y: 0 }]));
const HEIGHT = { pendent: 2700, upright: 3300, sidewall: 3000 } as const;
const place = (style: Style, rotationDeg = 0, partType = definition(style), id = typeId(style)) =>
  ({ type: "place_part", partId: "head", mark: "SP-1", typeId: id, partType, levelId: "l", position: { x: 3000, y: 2000 }, offsetMm: HEIGHT[style], rotationDeg, discipline: "fire_protection" });
const branch = (style: Style, mm: number, extra: object = {}) => run("arm", mm, style === "sidewall" ? [{ x: 3000, y: 0 }] : [{ x: 3000, y: 0 }, { x: 3000, y: 2000 }],
  { from: { kind: "run_branch", segmentId: "main-s1" }, to: { kind: "part", partId: "head", connectorId: "inlet" }, ...extra });
const head = (m: ModelState): PartInstance => { const e = m.elements.head; if (e?.kind !== "part") throw Error("no head"); return e; };
const inletOf = (part: PartInstance, d: PartTypeDefinition) => {
  const inlet = resolveConnectors(d, part.values).find((c) => c.id === "inlet");
  if (!inlet) throw Error("no inlet");
  return worldConnector(part, inlet);
};

describe("generic sprinkler heads (#419)", () => {
  it("are in the library, with an inlet and no rating or product", () => {
    expect(builtinPartTypes().filter((t) => /sprinkler/i.test(t.definition.familyName)).map((t) => t.id)).toEqual(STYLES.map(typeId));
    for (const style of STYLES) {
      const d = definition(style);
      expect(d.connectors).toHaveLength(1);
      expect(Object.keys(d.typeValues).sort()).toEqual(["accessory_role", "body_length", "deflector_diameter", "fp_device_kind", "inlet_size"]);
      expect(d.typeParams.map((p) => p.name)).not.toEqual(expect.arrayContaining(["manufacturer", "model"]));
    }
  });

  it.each(STYLES)("%s: the inlet is at the part's origin and turns with it", (style) => {
    for (const deg of [0, 90, 210]) {
      const at = inletOf(head(ok(base, place(style, deg))), definition(style));
      const rad = (deg * Math.PI) / 180;
      const back = { x: Math.sin(rad), y: -Math.cos(rad), z: 0 };
      const want = style === "pendent" ? { x: 0, y: 0, z: 1 } : style === "upright" ? { x: 0, y: 0, z: -1 } : back;
      expect(at.position).toEqual({ x: 3000, y: 2000, z: HEIGHT[style] });
      for (const axis of ["x", "y", "z"] as const) expect(at.direction[axis]).toBeCloseTo(want[axis], 6);
    }
  });

  it.each(STYLES)("%s: a branch ends on the inlet, and the link reads back both ways after a save", (style) => {
    for (const mm of [12.7, 25.4]) {
      const saved = ok(base, place(style), branch(style, mm));
      const m = readModelSnapshot(JSON.stringify(saved), "heads.json");
      const link = head(m).links?.inlet;
      const pipe = link && m.elements[link.elementId];
      if (!link || (pipe?.kind !== "run_segment" && pipe?.kind !== "run_fitting")) throw Error("the head has no pipe");
      const back = pipe.kind === "run_segment" ? pipe.links[link.port as "start" | "end"] : pipe.ports.find((p) => p.id === link.port)?.link;
      expect(back).toEqual({ elementId: "head", port: "inlet" });
      // A 1" arm reaches the 1/2" inlet through a reducer; a 1/2" one runs straight in.
      expect(pipe.kind === "run_fitting" ? pipe.fittingType : "straight").toBe(mm > 12.7 ? "transition" : "straight");
      expect(readFpDevices(m, "wet")).toEqual([{ id: "head", levelId: "l", systemId: "wet", runId: pipe.id, kind: "sprinkler", kGpmSqrtPsi: null, minPsi: null }]);
      expect(validateModel(m)).toEqual([]);
    }
  });

  it("refuses the wrong service, the wrong size and the wrong direction, and changes nothing", () => {
    const placed = ok(base, place("sidewall"));
    const loose = (kind: string, mm: number, material: string) => ok(placed, run("loose", mm, [{ x: 3000, y: 500 }, { x: 3000, y: 2000 }], { system: { id: "other", kind, name: "Other" }, size: { shape: "pipe", nominalMm: mm, material } }));
    const join = { type: "connect_runs", a: { elementId: "loose-s1", port: "end" }, b: { elementId: "head", port: "inlet" } };
    expect(refusal(loose("domestic_cold_water", 12.7, "copper"), join)).toBe("SP-1's sprinkler inlet is fire protection, wet; this run is Other");
    expect(refusal(loose("fire_protection_dry", 12.7, "black_steel"), join)).toBe("SP-1's sprinkler inlet is fire protection, wet; this run is Other");
    expect(refusal(loose("fire_protection_wet", 25.4, "black_steel"), join)).toMatch(/size|reducer|transition|1\/2/i);
    expect(refusal(ok(base, place("sidewall", 30)), branch("sidewall", 12.7))).toMatch(/straight into it/);
    expect(head(placed).links).toBeUndefined();
  });

  it("lets go cleanly when its pipe is deleted", () => {
    const m = ok(base, place("pendent"), branch("pendent", 12.7), { type: "delete_elements", ids: ["arm-s2"], policy: "disconnect" });
    expect(head(m).links?.inlet).toBeUndefined();
    expect(validateModel(m)).toEqual([]);
  });

  it("takes the chosen head's ratings, and the per-outlet list reads them", () => {
    const rated = fpDeviceType(definition("pendent"), "sprinkler", measure("k_factor", 5.6, "gpm/psi^0.5"), measure("pressure", 7, "psi"));
    const flow = (m: ModelState) => evaluateFormSchedule(m, { kind: FP_MINIMUM.kind, elementId: "wet", template: builtinFormTemplate(FP_MINIMUM.kind) }).grid.rows[0];
    expect(flow(ok(base, place("pendent"), branch("pendent", 25.4)))).toEqual(expect.arrayContaining(["Unrated"]));
    expect(flow(ok(base, place("pendent", 0, rated, "sp-k56"), branch("pendent", 25.4)))).toEqual(expect.arrayContaining(["14.82"]));
    expect(() => fpDeviceType(rated, "sprinkler", measure("k_factor", 8, "gpm/psi^0.5"))).toThrow(/Duplicate/);
    expect(() => fpDeviceType(definition("pendent"), "suppression")).toThrow(/Duplicate/);
  });
});
