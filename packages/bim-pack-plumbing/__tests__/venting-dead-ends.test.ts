/**
 * @jest-environment node
 *
 * Four mistakes of the venting checks, each with a model that must be reported and the same model
 * put right, which must not be:
 *
 *  1. a vent capped at every end counted as a vent;
 *  2. a vent that ends open inside a room, with no roof modeled over it, drew no warning;
 *  3. a water closet on a wet vent from a dry-vented bathtub was reported as unvented;
 *  4. so was a second lavatory on a wet vent from a dry-vented one.
 *
 * Fails on the old code: a capped vent pipe was a vent, only a lavatory could wet vent, and a lavatory
 * could not be wet vented (`checkTrapVenting`); an open vent was compared with a modeled roof only.
 */
import type { Command, LinkedSurfaceSource, ModelState, PartTypeDefinition } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, linkedIndexesFromSources, type Finding } from "@permitzip/bim-lint";
import { analyzeVentLayout, plumbingRules } from "../src";
import { checkTrapVenting } from "../src/checks/trap-venting";
import { fixtureClassOf, wetVentClassOf } from "../src/checks/vent-layout";
import { plumbingStarterTypes } from "../src/library/plumbing";
import { FT, IN, PVC, SAN, VENT, VentBuilding, aavType, fixtureType } from "./issue-1128-fixtures";

const TRAP = "unvented-fixture-trap";
const REVIEW = "vent-roof-review";
const CAPPED = "fixture_vent_capped";
const INSIDE = "vent_pipe_open_below_level";

const vented = (name: string, dfu: number, wasteIn: number) => fixtureType(name, { dfu, wasteIn, vent: true, ventZMm: 0, rimMm: 150 });
const plain = (name: string, dfu: number, wasteIn: number) => fixtureType(name, { dfu, wasteIn, rimMm: 150 });
const LAV = vented("Lavatory", 1, 1.25);
const TUB = vented("Bathtub", 2, 1.5);
const PLAIN_LAV = plain("Lavatory", 1, 1.25);
const WC = plain("Water Closet", 4, 3);

/** The drain every scene hangs on: 3 in., 1 ft under the floor, falling 1/4 in. per ft towards +x. */
function trunk(b: VentBuilding, prefix = "trunk", y = 0): void {
  b.ok({ type: "route_run", idPrefix: prefix, levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: -12 * IN, slopeInPerFt: 0.25, system: SAN, points: [{ x: 0, y }, { x: 30 * FT, y }] });
}

/** A fixture 2 ft off the trunk, `xFt` along it. */
function fixture(b: VentBuilding, id: string, type: PartTypeDefinition, xFt: number, opts: { readonly mark?: string } = {}): void {
  const x = xFt * FT;
  const waste = type.connectors.find((c) => c.id === "waste")?.diameter;
  const sizeIn = Math.max(1.5, (typeof waste === "number" ? waste : 0) / IN);
  b.place(id, `pt-${id}`, type, { x, y: -2 * FT }, 0, "lvl-1", opts.mark);
  b.ok({
    type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(sizeIn), elevationMm: -12 * IN - xFt * 0.25 * IN + 0.5 * IN, slopeInPerFt: 0.25, system: SAN,
    from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x, y: -2 * FT }, { x, y: 0 }], to: { kind: "run_branch", segmentId: "trunk-s1" },
  });
}

/** The fixture's own vent: up to 7 ft, 4 ft over, then up to `topFt` (null: it ends there, pointing sideways). */
function vent(b: VentBuilding, id: string, xFt: number, opts: { readonly capped?: boolean; readonly topFt?: number | null } = {}): void {
  const x = xFt * FT;
  const { capped = false, topFt = 12 } = opts;
  b.ok({
    type: "route_run", idPrefix: `${id}-v`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 7 * FT, system: VENT, from: { kind: "part", partId: id, connectorId: "v" }, capEnd: capped,
    points: [{ x, y: -2 * FT, elevationMm: 7 * FT }, { x, y: -6 * FT, elevationMm: 7 * FT }, ...(topFt === null ? [] : [{ x, y: -6 * FT, elevationMm: topFt * FT }])],
  });
}

function lint(m: ModelState, linked: readonly LinkedSurfaceSource[] = []): Finding[] {
  const e = new LintEngine(plumbingRules);
  e.build(m, linkedIndexesFromSources(linked));
  return e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } });
}
const trap = (b: VentBuilding): Finding[] => lint(b.head).filter((f) => f.rule === TRAP);
const review = (b: VentBuilding, linked: readonly LinkedSurfaceSource[] = []): Finding[] => lint(b.head, linked).filter((f) => f.rule === REVIEW);
/** The capped-vent findings as the fixtures each lists. */
const partsOf = (m: ModelState, f: Finding): string[] => f.elementIds.filter((id) => m.elements[id]?.kind === "part").sort();
const capsOf = (m: ModelState): string[] => Object.values(m.elements).flatMap((el) => (el.kind === "run_fitting" && el.fittingType === "cap" ? [el.id] : []));
const uncap = (b: VentBuilding): void => void b.ok({ type: "delete_elements", ids: capsOf(b.head), policy: "disconnect" });

function room(...build: ((b: VentBuilding) => void)[]): VentBuilding {
  const b = new VentBuilding();
  trunk(b);
  for (const step of build) step(b);
  return b;
}

describe("1. a vent capped at every end is no vent", () => {
  const lav = (capped: boolean) => room((b) => fixture(b, "lav-1", LAV, 5), (b) => vent(b, "lav-1", 5, { capped }));

  it("is an error on the fixture, with its own subject and the clause in its words", () => {
    const b = lav(true);
    const hits = trap(b);
    expect(hits).toMatchObject([{ severity: "error", subject: CAPPED }]);
    expect(partsOf(b.head, hits[0] as Finding)).toEqual(["lav-1"]);
    expect(hits[0]?.elementIds).toEqual(expect.arrayContaining(capsOf(b.head)));
    expect(hits[0]?.message).toBe("LAV-1's vent is capped at every end, so no air reaches its trap (IPC 901.2 / 904.1)");
  });

  it("the rule is at version 2, so findings accepted under the old check open again", () => {
    expect(plumbingRules.find((r) => r.id === TRAP)?.version).toBe(2);
    expect(plumbingRules.find((r) => r.id === REVIEW)?.version).toBe(3);
  });

  it("the same vent left open to the air: no finding", () => {
    expect(trap(lav(false))).toEqual([]);
  });

  it("taking the cap off clears it", () => {
    const b = lav(true);
    uncap(b);
    expect(trap(b)).toEqual([]);
  });

  it("the fixture whose vent is capped cannot wet vent another: one finding covers both", () => {
    const scene = (capped: boolean) => room((b) => fixture(b, "tub-1", TUB, 5), (b) => vent(b, "tub-1", 5, { capped }), (b) => fixture(b, "wc-1", WC, 10));
    expect(trap(scene(false))).toEqual([]);
    const b = scene(true);
    const hits = trap(b);
    expect(hits).toMatchObject([{ subject: CAPPED, message: expect.stringMatching(/^The vent serving TUB-1, WC-1 is capped at every end, so no air reaches their traps \(IPC/) }]);
    expect(partsOf(b.head, hits[0] as Finding)).toEqual(["tub-1", "wc-1"]);
  });

  it("a fixture with a capped vent is still wet vented by another fixture's open one", () => {
    expect(trap(room((b) => fixture(b, "lav-1", LAV, 5), (b) => vent(b, "lav-1", 5), (b) => fixture(b, "lav-2", LAV, 10), (b) => vent(b, "lav-2", 10, { capped: true })))).toEqual([]);
  });

  it("a capped vent taken off the drain leaves the fixtures on that drain without one", () => {
    const scene = (capEnd: boolean) => room((b) => fixture(b, "sink-1", plain("Kitchen Sink", 2, 1.5), 5), (b) => void b.ok({
      type: "route_run", idPrefix: "bv", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 6 * FT, system: VENT, from: { kind: "run_branch", segmentId: "trunk-s1", face: "top" }, points: [{ x: 15 * FT, y: 0 }, { x: 15 * FT, y: 0, elevationMm: 12 * FT }], capEnd,
    } as Command));
    expect(trap(scene(false))).toEqual([]);
    const b = scene(true);
    expect(trap(b)).toMatchObject([{ subject: CAPPED }]);
  });

  describe("two vents joined to one header", () => {
    /** lav-1's vent is the header (capped or not); lav-2's vent joins it, with a capped stub going on past the joint. */
    function header(topCapped: boolean): VentBuilding {
      const b = room((r) => fixture(r, "lav-1", LAV, 5), (r) => fixture(r, "lav-2", LAV, 10), (r) => vent(r, "lav-1", 5, { capped: topCapped }));
      const across = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("lav-1-v") && el.start.z === el.end.z);
      if (!across) throw new Error("no level piece on lav-1's vent");
      b.ok({ type: "route_run", idPrefix: "lav-2-v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 7 * FT, system: VENT, from: { kind: "part", partId: "lav-2", connectorId: "v" }, points: [{ x: 10 * FT, y: -2 * FT, elevationMm: 7 * FT }, { x: 10 * FT, y: -4 * FT, elevationMm: 7 * FT }, { x: 5 * FT, y: -4 * FT, elevationMm: 7 * FT }], to: { kind: "run_branch", segmentId: across.id } } as Command);
      const joined = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("lav-2-v") && Math.abs(el.start.y - el.end.y) < 1 && Math.abs(el.start.z - el.end.z) < 1);
      if (!joined) throw new Error("no level piece on lav-2's vent");
      b.ok({ type: "route_run", idPrefix: "stub", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 8 * FT, system: VENT, from: { kind: "run_branch", segmentId: joined.id, face: "top" }, points: [{ x: 8 * FT, y: -4 * FT }, { x: 8 * FT, y: -4 * FT, elevationMm: 8 * FT }], capEnd: true } as Command);
      return b;
    }

    it("one capped branch is fine while the header is open", () => {
      const b = header(false);
      expect(capsOf(b.head)).toHaveLength(1);
      expect(trap(b)).toEqual([]);
    });

    it("capping the header too is one error for both fixtures, and uncapping clears it", () => {
      const b = header(true);
      const hits = trap(b);
      expect(hits).toMatchObject([{ subject: CAPPED }]);
      expect(partsOf(b.head, hits[0] as Finding)).toEqual(["lav-1", "lav-2"]);
      uncap(b);
      expect(trap(b)).toEqual([]);
    });
  });

  it("a capped stack vent does not vent a one-story stack", () => {
    const scene = (capEnd: boolean) => {
      const b = new VentBuilding();
      b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 6 * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: 6 * FT }, { x: 0, y: 0, elevationMm: -2 * FT }, { x: 20 * FT, y: 0, elevationMm: -2 * FT }] });
      b.ok({ type: "route_run", idPrefix: "sv", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 6 * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: 6 * FT }, { x: 0, y: 0, elevationMm: 14 * FT }], capEnd });
      for (const [id, y] of [["sink-1", 4], ["sink-2", -4]] as const) {
        b.place(id, "pt-sink", plain("Kitchen Sink", 2, 1.5), { x: 0, y: y * FT }, 3 * FT);
        b.ok({ type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: (id === "sink-1" ? 2 : 1) * FT, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x: 0, y: y * FT }, { x: 0, y: 0 }], to: { kind: "run_branch", segmentId: "stk-s1" } } as Command);
      }
      return b;
    };
    expect(trap(scene(false))).toEqual([]);
    const b = scene(true);
    const hits = trap(b);
    expect(hits).toMatchObject([{ subject: CAPPED }]);
    expect(partsOf(b.head, hits[0] as Finding)).toEqual(["sink-1", "sink-2"]);
  });

  describe("where the drain leaves the building at a drain outfall or a sewer connection", () => {
    const starter = (role: string): PartTypeDefinition => {
      const found = plumbingStarterTypes("test").find(({ definition }) => definition.typeValues["drainage_role"] === role);
      if (!found) throw new Error(`no ${role} in the library`);
      return found.definition;
    };
    /** The library's part with a 3 in. inlet, on its side as in the library or facing up. */
    const drainEnd = (role: string, up = false): PartTypeDefinition => {
      const type = starter(role);
      const [inlet] = type.connectors;
      if (!inlet) throw new Error("no inlet");
      return { ...type, connectors: [{ ...inlet, id: "in", position: [0, 0, 0], direction: up ? [0, 0, 1] : [-1, 0, 0], diameter: 3 * IN }] };
    };

    /** Pipe from the drain's one open low end into the part. */
    const joinToEnd = (b: VentBuilding, slopeInPerFt?: number): void => {
      const low = Object.values(b.head.elements).flatMap((el) => (el.kind === "run_segment" && el.systemId === SAN.id ? (["start", "end"] as const).flatMap((end) => (el.links[end] ? [] : [{ id: el.id, end, z: el[end].z }])) : [])).sort((p, q) => p.z - q.z)[0];
      if (!low) throw new Error("no open drain end");
      b.ok({ type: "route_run", idPrefix: "out", levelId: "lvl-1", domain: "pipe", size: PVC(3), system: SAN, ...(slopeInPerFt ? { slopeInPerFt } : {}), from: { kind: "run_end", elementId: low.id, port: low.end }, points: [], to: { kind: "part", partId: "poc-1", connectorId: "in" } } as unknown as Command);
    };

    it("at the low end of the building drain, it changes nothing in what the checks say", () => {
      const scene = (capped: boolean, role: string | null) => {
        const b = room((r) => fixture(r, "lav-1", LAV, 5), (r) => vent(r, "lav-1", 5, { capped, topFt: 14 }));
        if (!role) return b;
        b.place("poc-1", "pt-poc", drainEnd(role), { x: 32 * FT, y: 0 }, -20 * IN);
        joinToEnd(b, 0.25);
        return b;
      };
      const said = (b: VentBuilding) => lint(b.head).filter((f) => f.rule === TRAP || f.rule === REVIEW).map((f) => [f.rule, f.subject, f.elementIds]);
      for (const role of ["drain_outfall", "sewer_connection"]) {
        const b = scene(true, role);
        expect(b.head.elements["poc-1"]).toMatchObject({ links: { in: {} } });
        expect(said(b)).toEqual(said(scene(true, null)));
        expect(said(b)).toMatchObject([[TRAP, CAPPED, expect.anything()]]);
        expect(said(scene(false, role))).toEqual([]);
      }
    });

    it.each(["drain_outfall", "sewer_connection"])("right under a stack, a %s brings no air to the stack's capped vent", (role) => {
      const scene = (capEnd: boolean) => {
        const b = new VentBuilding();
        b.place("poc-1", "pt-poc", drainEnd(role, true), { x: 0, y: 0 }, -2 * FT);
        b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 6 * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: 6 * FT }, { x: 0, y: 0, elevationMm: -1 * FT }] } as Command);
        joinToEnd(b);
        b.ok({ type: "route_run", idPrefix: "sv", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 6 * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: 6 * FT }, { x: 0, y: 0, elevationMm: 14 * FT }], capEnd });
        b.place("sink-1", "pt-sink", plain("Kitchen Sink", 2, 1.5), { x: 0, y: 4 * FT }, 3 * FT);
        b.ok({ type: "route_run", idPrefix: "sink-1-d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 2 * FT, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: "sink-1", connectorId: "waste" }, points: [{ x: 0, y: 4 * FT }, { x: 0, y: 0 }], to: { kind: "run_branch", segmentId: "stk-s1" } } as Command);
        return b;
      };
      expect(trap(scene(true))).toMatchObject([{ subject: CAPPED }]);
      expect(trap(scene(false))).toEqual([]);
    });
  });

  it("a vent going up from the top of a fixture's own drop: capped is reported, open is not", () => {
    const scene = (capEnd: boolean) => {
      const b = new VentBuilding();
      trunk(b);
      const x = 10 * FT;
      const branchZ = -12 * IN - 2.5 * IN;
      b.ok({ type: "route_run", idPrefix: "drop", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 29 * IN, flow: "with_points", system: SAN, points: [{ x, y: -2 * FT, elevationMm: 29 * IN }, { x, y: -2 * FT, elevationMm: branchZ }, { x, y: 0, elevationMm: branchZ }], to: { kind: "run_branch", segmentId: "trunk-s1" } });
      b.place("sink-1", "pt-sink", fixtureType("Kitchen Sink", { dfu: 2, wasteIn: 1.5, waste: "side", sideZMm: 0, rimMm: 300 }), { x, y: -4 * FT }, 19.5 * IN);
      b.ok({ type: "route_run", idPrefix: "sink-1-d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 19.5 * IN, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: "sink-1", connectorId: "waste" }, points: [{ x, y: -4 * FT }, { x, y: -2 * FT }], to: { kind: "run_branch", segmentId: "drop-s1" } });
      b.ok({ type: "route_run", idPrefix: "up", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 12 * FT, system: VENT, from: { kind: "run_end", elementId: "drop-s1", port: "start" }, points: [{ x, y: -2 * FT, elevationMm: 12 * FT }], capEnd });
      return b;
    };
    expect(trap(scene(false))).toEqual([]);
    const b = scene(true);
    const hits = trap(b);
    expect(hits).toMatchObject([{ subject: CAPPED }]);
    expect(partsOf(b.head, hits[0] as Finding)).toEqual(["sink-1"]);
  });

  it("vent piping that loops back on itself is walked once", () => {
    const b = lav(true);
    const pipes = Object.values(b.head.elements).flatMap((el) => (el.kind === "run_segment" && el.id.startsWith("lav-1-v") ? [el] : []));
    const level = pipes.find((p) => Math.abs(p.start.z - p.end.z) < 1);
    const riser = pipes.find((p) => p.start.z < 8.5 * FT && p.end.z > 8.5 * FT && p.end.y < -5 * FT);
    if (!level || !riser) throw new Error(`lav-1's vent has no level piece and riser: ${JSON.stringify(pipes.map((p) => [p.id, p.start, p.end]))}`);
    const x = 5 * FT;
    b.ok({ type: "route_run", idPrefix: "loop", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 8.5 * FT, system: VENT, from: { kind: "run_branch", segmentId: level.id, face: "top" }, points: [{ x, y: -4 * FT }, { x, y: -4 * FT, elevationMm: 8.5 * FT }, { x, y: -6 * FT, elevationMm: 8.5 * FT }], to: { kind: "run_branch", segmentId: riser.id } } as Command);
    expect(trap(b)).toMatchObject([{ subject: CAPPED }]);
    uncap(b);
    expect(trap(b)).toEqual([]);
  });

  it("what else may be on the end counts as air: a valve, a roof outlet, a connection point, a missing part", () => {
    const at = { x: 5 * FT, y: -6 * FT };
    const onPart = (type: PartTypeDefinition) => room((b) => fixture(b, "lav-1", LAV, 5), (b) => b.place("end-1", "pt-end", type, at, 8 * FT), (b) => void b.ok({
      type: "route_run", idPrefix: "lav-1-v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 7 * FT, system: VENT, from: { kind: "part", partId: "lav-1", connectorId: "v" }, to: { kind: "part", partId: "end-1", connectorId: "vent_in" }, points: [{ x: at.x, y: -2 * FT }, at],
    } as Command));
    const valve = onPart(aavType());
    expect(trap(valve)).toEqual([]);
    expect(trap(onPart({ ...aavType(), familyName: "Vent through roof", typeValues: { default_connection_type: "VTR" } }))).toEqual([]);
    const { "end-1": _gone, ...rest } = valve.head.elements;
    expect(lint({ ...valve.head, elements: rest }).filter((f) => f.rule === TRAP)).toEqual([]);

    const handedOff = lav(false);
    const [riser] = Object.values(handedOff.head.elements).filter((el) => el.kind === "run_segment" && el.id.startsWith("lav-1-v")).reverse();
    handedOff.ok({ type: "create_load_point", points: [{ hostId: riser?.id, port: "end", connectionType: "", mark: "By others" }] } as unknown as Command);
    expect(trap(handedOff)).toEqual([]);
  });

  it("a vent with more fixtures than a finding lists keeps them all in its group", () => {
    const scene = (lavatories: number) => room((r) => fixture(r, "tub-1", TUB, 1), (r) => vent(r, "tub-1", 1, { capped: true }), ...Array.from({ length: lavatories }, (_, i) => (r: VentBuilding) => fixture(r, `lav-${i}`, PLAIN_LAV, 3 + 2 * i)));
    const b = scene(10);
    const [hit, ...more] = trap(b);
    expect(more).toEqual([]);
    expect(hit?.message).toMatch(/ and 8 more is capped at every end, so no air reaches their traps \(IPC 901\.2 \/ 904\.1\)$/);
    expect(hit?.message.length).toBeLessThanOrEqual(160);
    // One fixture fewer, and not one of those listed: the same elements are shown, but it is another finding.
    const [fewer] = trap(scene(9));
    expect(fewer?.elementIds).toEqual(hit?.elementIds);
    expect(fewer?.id).not.toBe(hit?.id);
    const [raw] = checkTrapVenting(b.head).filter((f) => f.code === CAPPED);
    expect(raw?.elementIds).toHaveLength(8);
    expect([...(raw?.group?.ids ?? [])].sort()).toEqual([...Object.values(b.head.elements).filter((el) => el.kind === "part").map((el) => el.id), ...capsOf(b.head)].sort());
  });

  /** Two sinks on one story-high stack. Its stack vent goes up from the top, and a second vent leaves its side at 4 ft. */
  const twoVents = (top: "open" | "capped", side: "open" | "capped") => {
    const b = new VentBuilding();
    b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 6 * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: 6 * FT }, { x: 0, y: 0, elevationMm: -2 * FT }, { x: 20 * FT, y: 0, elevationMm: -2 * FT }] });
    b.ok({ type: "route_run", idPrefix: "sv", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 6 * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: 6 * FT }, { x: 0, y: 0, elevationMm: 14 * FT }], capEnd: top === "capped" });
    b.ok({ type: "route_run", idPrefix: "side", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 4 * FT, system: VENT, from: { kind: "run_branch", segmentId: "stk-s1" }, points: [{ x: 0, y: 0 }, { x: -2 * FT, y: 0 }, { x: -2 * FT, y: 0, elevationMm: 14 * FT }], capEnd: side === "capped" } as Command);
    for (const [id, y, z] of [["sink-1", 4, 2], ["sink-2", -4, 1]] as const) {
      b.place(id, "pt-sink", plain("Kitchen Sink", 2, 1.5), { x: 0, y: y * FT }, 3 * FT);
      b.ok({ type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: z * FT, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x: 0, y: y * FT }, { x: 0, y: 0 }], to: { kind: "run_branch", segmentId: "stk-s1" } } as Command);
    }
    return b;
  };

  it("two capped vents on one stack do not count as air for each other", () => {
    const b = twoVents("capped", "capped");
    const hits = trap(b);
    expect(hits.map((f) => f.subject)).toEqual([CAPPED]);
    expect(partsOf(b.head, hits[0] as Finding)).toEqual(["sink-1", "sink-2"]);
  });

  it.each([["open", "capped"], ["capped", "open"]] as const)("a stack vent %s and a side vent %s: air comes down the stack from the open one", (top, side) => {
    expect(trap(twoVents(top, side))).toEqual([]);
  });

  it("a capped stack vent over two stories leaves the fixtures of both reported", () => {
    const b = new VentBuilding();
    b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 16 * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: 16 * FT }, { x: 0, y: 0, elevationMm: -2 * FT }, { x: 20 * FT, y: 0, elevationMm: -2 * FT }] });
    b.ok({ type: "route_run", idPrefix: "sv", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 16 * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: 16 * FT }, { x: 0, y: 0, elevationMm: 24 * FT }], capEnd: true });
    const stackAt = (z: number): string => {
      const seg = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("stk") && Math.min(el.start.z, el.end.z) < z && Math.max(el.start.z, el.end.z) > z);
      if (!seg) throw new Error(`no stack pipe at ${z}`);
      return seg.id;
    };
    for (const [id, level, up] of [["sink-1", "lvl-1", 0], ["sink-2", "lvl-2", 10]] as const) {
      b.place(id, "pt-sink", plain("Kitchen Sink", 2, 1.5), { x: 0, y: 4 * FT }, 3 * FT, level);
      // The stack is one run on Level 1, so both branches are drawn on that level.
      b.ok({ type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: (up + 2) * FT, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x: 0, y: 4 * FT }, { x: 0, y: 0 }], to: { kind: "run_branch", segmentId: stackAt((up + 2) * FT) } } as Command);
    }
    expect([...new Set(trap(b).flatMap((f) => partsOf(b.head, f)))].sort()).toEqual(["sink-1", "sink-2"]);
  });

  describe.each([["sinks", plain("Kitchen Sink", 2, 1.5), 1.5], ["water closets", WC, 3]] as const)("a stack vent over %s, read by the stack check too", (_name, type, wasteIn) => {
    /** A 3 in. stack with one fixture high and one low on it, and a stack vent. `offset`: the stack steps 3 ft aside between the two. */
    const stack = (capEnd: boolean, offset: boolean) => {
      const b = new VentBuilding();
      const [top, foot] = offset ? [[[0, 9], [0, 6]], [[3, 5], [3, 0], [20, 0]]] : [[[0, 9]], [[0, 0], [20, 0]]];
      b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 9 * FT, flow: "with_points", system: SAN, points: [...top, ...foot].map(([x = 0, z = 0]) => ({ x: x * FT, y: 0, elevationMm: z * FT })) });
      b.ok({ type: "route_run", idPrefix: "sv", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 9 * FT, system: { ...VENT, name: "Stack vent" }, points: [{ x: 0, y: 0, elevationMm: 9 * FT }, { x: 0, y: 0, elevationMm: 24 * FT }], capEnd });
      for (const [id, y, z] of [["high", 4, 7.5], ["low", -4, 2]] as const) {
        const pipe = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("stk") && Math.abs(el.end.x - el.start.x) < 1 && Math.min(el.start.z, el.end.z) < z * FT && Math.max(el.start.z, el.end.z) > z * FT);
        if (pipe?.kind !== "run_segment") throw new Error(`no stack pipe at ${z}`);
        const { x } = pipe.start;
        b.place(id, "pt-f", type, { x, y: y * FT }, (z + 1) * FT);
        b.ok({ type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(wasteIn), elevationMm: z * FT, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x, y: y * FT }, { x, y: 0 }], to: { kind: "run_branch", segmentId: pipe.id } } as Command);
      }
      return b;
    };
    const stackCheck = (b: VentBuilding) => lint(b.head).filter((f) => f.rule === "stack-vent-check").map((f) => f.subject);

    it("capped: one error for both fixtures, and the stack check does not call the vent missing", () => {
      const b = stack(true, false);
      const hits = trap(b);
      expect(hits.map((f) => f.subject)).toEqual([CAPPED]);
      expect(partsOf(b.head, hits[0] as Finding)).toEqual(["high", "low"]);
      expect(stackCheck(b)).toEqual([]);
      const open = stack(false, false);
      expect([trap(open), stackCheck(open)]).toEqual([[], []]);
    });

    it("on a stack with an offset, the cap changes nothing in what the stack check says", () => {
      const b = stack(true, true);
      const hits = trap(b);
      const partsWhere = (capped: boolean) => hits.filter((f) => (f.subject === CAPPED) === capped).map((f) => partsOf(b.head, f));
      expect(partsWhere(true)).toEqual([["high"]]);
      // The trap check reads each straight piece alone: the fixture below the offset gets the plain "no vent" error.
      expect(partsWhere(false)).toEqual([["low"]]);
      expect(stackCheck(b)).toEqual(type === WC ? [] : ["stack_vent_offset_between_fixtures"]);
      expect(stackCheck(stack(false, true))).toEqual(stackCheck(b));
    });
  });

  it("a short piece of a stack with fixtures of two stories is not crossed to the other story's vent", () => {
    // 5 ft of stack, less than a story, from which a capped vent goes on up. The sink above has a vent of its own branch.
    const b = new VentBuilding();
    b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 9 * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: 9 * FT }, { x: 0, y: 0, elevationMm: 4 * FT }, { x: 20 * FT, y: 0, elevationMm: 4 * FT }] });
    b.ok({ type: "route_run", idPrefix: "sv", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 9 * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: 9 * FT }, { x: 0, y: 0, elevationMm: 24 * FT }], capEnd: true });
    for (const [id, level, y, baseFt, z] of [["sink-1", "lvl-1", 4, 6, 5], ["sink-2", "lvl-2", -8, 0, 8]] as const) {
      b.place(id, "pt-sink", plain("Kitchen Sink", 2, 1.5), { x: 0, y: y * FT }, baseFt * FT, level);
      b.ok({ type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: z * FT, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x: 0, y: y * FT }, { x: 0, y: 0 }], to: { kind: "run_branch", segmentId: "stk-s1" } } as Command);
    }
    const arm = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("sink-2-d") && Math.abs(el.end.y - el.start.y) > 2 * FT);
    b.ok({ type: "route_run", idPrefix: "bv", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 24 * FT, system: VENT, from: { kind: "run_branch", segmentId: arm?.id ?? "", face: "top" }, points: [{ x: 0, y: -4 * FT }, { x: 0, y: -4 * FT, elevationMm: 24 * FT }] } as Command);
    expect(trap(b).flatMap((f) => partsOf(b.head, f))).toEqual(["sink-1"]);
  });

  it("a vent with a capped stub, joined to a stack, has air while the stack's top is open", () => {
    const scene = (stackTop: "open" | "capped vent") => {
      const b = new VentBuilding();
      b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 9 * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: 9 * FT }, { x: 0, y: 0, elevationMm: 0 }, { x: 20 * FT, y: 0, elevationMm: 0 }] });
      if (stackTop === "capped vent") b.ok({ type: "route_run", idPrefix: "sv", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 9 * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: 9 * FT }, { x: 0, y: 0, elevationMm: 14 * FT }], capEnd: true });
      b.place("lav-1", "pt-lav-1", LAV, { x: 0, y: 6 * FT }, 3 * FT);
      b.ok({ type: "route_run", idPrefix: "lav-1-d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 2 * FT, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: 0, y: 6 * FT }, { x: 0, y: 0 }], to: { kind: "run_branch", segmentId: "stk-s1" } } as Command);
      b.ok({ type: "route_run", idPrefix: "lav-1-v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 7 * FT, system: VENT, from: { kind: "run_branch", segmentId: "stk-s1" }, points: [{ x: 0, y: 0 }, { x: 0, y: 6 * FT }], to: { kind: "part", partId: "lav-1", connectorId: "v" } } as Command);
      const level = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("lav-1-v") && Math.abs(el.end.y - el.start.y) > 2 * FT);
      b.ok({ type: "route_run", idPrefix: "stub", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 8 * FT, system: VENT, from: { kind: "run_branch", segmentId: level?.id ?? "", face: "top" }, points: [{ x: 0, y: 3 * FT }, { x: 0, y: 3 * FT, elevationMm: 8 * FT }], capEnd: true } as Command);
      return b;
    };
    expect(trap(scene("open"))).toEqual([]);
    expect(trap(scene("capped vent"))).toMatchObject([{ subject: CAPPED }]);
  });

  it("a capped vent on a drain with several fixtures, as a circuit vent is drawn, is one error for them all", () => {
    const scene = (capEnd: boolean) => room(...[5, 10, 15].map((x) => (b: VentBuilding) => fixture(b, `wc-${x}`, WC, x)), (b) => void b.ok({
      type: "route_run", idPrefix: "cv", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 12 * FT, system: VENT, from: { kind: "run_branch", segmentId: "trunk-s1", face: "top" }, points: [{ x: 7.5 * FT, y: 0 }, { x: 7.5 * FT, y: 0, elevationMm: 12 * FT }], capEnd,
    } as Command));
    expect(trap(scene(false))).toEqual([]);
    const b = scene(true);
    const hits = trap(b);
    expect(hits.map((f) => f.subject)).toEqual([CAPPED]);
    expect(partsOf(b.head, hits[0] as Finding)).toEqual(["wc-10", "wc-15", "wc-5"]);
  });

  it("fixtures on two drain systems give one finding, the same in whatever order the model holds them", () => {
    const b = room((r) => fixture(r, "lav-1", LAV, 5), (r) => vent(r, "lav-1", 5, { capped: true }));
    const x = 10 * FT;
    const y = -12 * FT;
    const other = { id: "sys-san-2", kind: "sanitary" as const, name: "Sanitary 2" };
    b.ok({ type: "route_run", idPrefix: "trunk-2", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: -12 * IN, slopeInPerFt: 0.25, system: other, points: [{ x: 0, y }, { x: 30 * FT, y }] });
    b.place("lav-2", "pt-lav-2", LAV, { x, y: y - 2 * FT }, 0);
    b.ok({ type: "route_run", idPrefix: "lav-2-d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: -12 * IN - 2 * IN, slopeInPerFt: 0.25, system: other, from: { kind: "part", partId: "lav-2", connectorId: "waste" }, points: [{ x, y: y - 2 * FT }, { x, y }], to: { kind: "run_branch", segmentId: "trunk-2-s1" } });
    const across = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("lav-1-v") && Math.abs(el.start.z - el.end.z) < 1);
    b.ok({ type: "route_run", idPrefix: "lav-2-v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 7 * FT, system: VENT, from: { kind: "part", partId: "lav-2", connectorId: "v" }, points: [{ x, y: y - 2 * FT, elevationMm: 7 * FT }, { x, y: -4 * FT, elevationMm: 7 * FT }, { x: 5 * FT, y: -4 * FT, elevationMm: 7 * FT }], to: { kind: "run_branch", segmentId: across?.id ?? "" } } as Command);
    const reversed: ModelState = { ...b.head, elements: Object.fromEntries(Object.entries(b.head.elements).reverse()) };
    const [one, two] = [b.head, reversed].map((m) => lint(m).filter((f) => f.rule === TRAP));
    expect(one?.map((f) => f.subject)).toEqual([CAPPED]);
    expect(partsOf(b.head, one?.[0] as Finding)).toEqual(["lav-1", "lav-2"]);
    // Filed under the drain system of the first fixture by id.
    expect(one?.[0]?.elementIds).toContain(SAN.id);
    expect(two?.map((f) => [f.id, f.message, f.elementIds])).toEqual(one?.map((f) => [f.id, f.message, f.elementIds]));
  });

  it("once a vented tub is disconnected and taken off the drawing, only the closet it vented is reported", () => {
    const b = room((r) => fixture(r, "tub-1", TUB, 5), (r) => vent(r, "tub-1", 5), (r) => fixture(r, "wc-1", WC, 10));
    expect(trap(b)).toEqual([]);
    const pipes = Object.values(b.head.elements).filter((el) => el.kind === "run_segment" && /^tub-1-[dv]/.test(el.id)).map((el) => el.id);
    b.ok({ type: "delete_elements", ids: pipes, policy: "disconnect" });
    b.ok({ type: "unplace_part", partId: "tub-1" });
    expect(trap(b).flatMap((f) => partsOf(b.head, f))).toEqual(["wc-1"]);
  });
});

describe("2. a vent that ends open inside the building", () => {
  const lav = (topFt: number | null) => room((b) => fixture(b, "lav-1", LAV, 5), (b) => vent(b, "lav-1", 5, { topFt }));

  it("below the next level, with no roof modeled: a warning with the distance and the level", () => {
    const hits = review(lav(8));
    expect(hits).toMatchObject([{ severity: "warning", subject: INSIDE }]);
    expect(hits[0]?.message).toMatch(/ends open 2'-0" below Level 2 and no roof is modeled over it\. Check that it goes on to the open air$/);
  });

  it("an end that points sideways is read the same way", () => {
    expect(review(lav(null))).toMatchObject([{ subject: INSIDE, message: expect.stringContaining(`3'-0" below Level 2`) }]);
  });

  it("above the top level: nothing to compare, so no finding", () => {
    expect(review(lav(12))).toEqual([]);
  });

  it("a level marked as no story of the building is not compared", () => {
    const b = lav(12);
    b.ok({ type: "create_level", levelId: "lvl-top", name: "Top of parapet", elevationMm: 14 * FT, buildingStory: false } as Command);
    expect(review(b)).toEqual([]);
    b.ok({ type: "create_level", levelId: "lvl-3", name: "Level 3", elevationMm: 20 * FT } as Command);
    expect(review(b)).toMatchObject([{ subject: INSIDE, message: expect.stringContaining(`8'-0" below Level 3`) }]);
  });

  it("a ceiling, parapet or steel level is no floor above it, but a roof level is", () => {
    const b = lav(12);
    for (const [i, name] of ["Level 2 Ceiling", "Parapet", "T.O. Steel"].entries()) b.ok({ type: "create_level", levelId: `lvl-ref-${i}`, name, elevationMm: (13 + i) * FT } as Command);
    expect(review(b)).toEqual([]);
    b.ok({ type: "create_level", levelId: "lvl-roof", name: "Roof", elevationMm: 20 * FT } as Command);
    expect(review(b)).toMatchObject([{ subject: INSIDE, message: expect.stringContaining(`8'-0" below Roof`) }]);
  });

  it("under a modeled roof the roof decides, also for an end that points sideways", () => {
    const roofed = (topFt: number | null, roofFt: number) => {
      const b = lav(topFt);
      b.ok({ type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "lvl-1", placement: { kind: "area", outline: [{ x: 4 * FT, y: -9 * FT }, { x: 6 * FT, y: -9 * FT }, { x: 6 * FT, y: -3 * FT }, { x: 4 * FT, y: -3 * FT }] }, size: { thicknessMm: 200 }, values: { "architecture.base_offset_mm": roofFt * FT - 200 } } as Command);
      return review(b).map((f) => f.subject);
    };
    expect(roofed(8, 7.5)).toEqual([]);
    expect(roofed(8, 9)).toEqual(["vent_pipe_open_below_roof"]);
    expect(roofed(null, 9)).toEqual(["vent_pipe_open_below_roof"]);
  });

  it("says what was not read when a linked model may hold the roof", () => {
    const b = lav(8);
    const e = new LintEngine(plumbingRules);
    e.build(b.head);
    const hits = e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, linkedGap: "left_out" }).filter((f) => f.rule === REVIEW);
    expect(hits).toMatchObject([{ subject: INSIDE, message: expect.stringContaining("its roof was not checked: linked models are left out of this check") }]);
  });

  it("one warning per vent system, however many vents end inside", () => {
    const hits = review(room((b) => fixture(b, "lav-1", LAV, 5), (b) => vent(b, "lav-1", 5, { topFt: 8 }), (b) => fixture(b, "lav-2", LAV, 10), (b) => vent(b, "lav-2", 10, { topFt: 8 })));
    expect(hits).toMatchObject([{ subject: INSIDE, message: expect.stringMatching(/^2 vents end open below a level \(.+: 2'-0" below Level 2\) and no roof is modeled over them\. Check that they go on to the open air$/) }]);
    expect(hits[0]?.elementIds).toHaveLength(2);
  });

  it("a vent that goes on in a pipe drawn to the same point, unjoined, is read to that pipe's end", () => {
    const upTo = (topFt: number) => {
      const b = lav(8);
      b.ok({ type: "route_run", idPrefix: "on", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 8 * FT, system: VENT, points: [{ x: 5 * FT, y: -6 * FT, elevationMm: 8 * FT }, { x: 5 * FT, y: -6 * FT, elevationMm: topFt * FT }] });
      return review(b);
    };
    expect(upTo(12)).toEqual([]);
    expect(upTo(9)).toMatchObject([{ subject: INSIDE, message: expect.stringContaining(`1'-0" below Level 2`) }]);
  });

  it("a vent pipe that serves nothing is left to the check for vents joined to no drain", () => {
    const b = room((r) => void r.ok({ type: "route_run", idPrefix: "loose", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 4 * FT, system: VENT, points: [{ x: 15 * FT, y: -6 * FT, elevationMm: 4 * FT }, { x: 15 * FT, y: -6 * FT, elevationMm: 8 * FT }] }));
    expect(review(b)).toEqual([]);
  });

  it("under a linked roof the linked roof decides, also for an end that points sideways", () => {
    const roofAt = (z: number): LinkedSurfaceSource => {
      const [a, c, d, e] = [[0, -9 * FT, z], [20 * FT, -9 * FT, z], [20 * FT, -3 * FT, z], [0, -3 * FT, z]] as [number[], number[], number[], number[]];
      return { modelId: "arch-v1", linkId: "arch", label: "Architect", elements: [{ globalId: "roof-guid", name: "Main roof", kind: "roof", ifcClass: "IFCROOF", box: [0, -9 * FT, z, 20 * FT, -3 * FT, z], trianglesMm: [...a, ...c, ...d, ...a, ...d, ...e] }] };
    };
    for (const topFt of [8, null]) {
      expect(review(lav(topFt), [roofAt(9 * FT)]).map((f) => f.subject)).toEqual(["vent_pipe_open_below_roof"]);
      expect(review(lav(topFt), [roofAt(6 * FT)])).toEqual([]);
    }
  });

  it("a long linked model name or level name is cut, never the advice", () => {
    const b = lav(8);
    const long = "Architectural model of the north wing and the parking structure, issued for coordination.ifc";
    b.ok({ type: "create_level", levelId: "lvl-mid", name: "Level 2 of the north wing and garage", elevationMm: 9 * FT });
    const e = new LintEngine(plumbingRules);
    e.build(b.head);
    const hits = e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, linkedGap: "not_read", linkedUnread: [long, "Second.ifc"] }).filter((f) => f.rule === REVIEW);
    expect(hits).toMatchObject([{ subject: INSIDE, message: expect.stringMatching(/its roof was not checked: .+\. Check that it goes on to the open air$/) }]);
    expect(hits[0]?.message.length).toBeLessThanOrEqual(160);
  });

  it("the hint names only what a vent allows: no end can be marked open on purpose", () => {
    const [found] = analyzeVentLayout(lav(8).head).findings.filter((f) => f.code === INSIDE);
    expect(found?.fixHint).toMatch(/^carry the vent on through the roof/);
    expect(found?.fixHint).not.toMatch(/on purpose/);
  });

  it("a capped vent is the trap check's error, not this warning", () => {
    expect(review(room((b) => fixture(b, "lav-1", LAV, 5), (b) => vent(b, "lav-1", 5, { capped: true, topFt: 8 })))).toEqual([]);
  });
});

describe("3 and 4. which fixtures a horizontal wet vent joins (IPC 912.1)", () => {
  const pair = (source: PartTypeDefinition, target: PartTypeDefinition, opts: { readonly vented?: boolean; readonly sourceMark?: string; readonly targetMark?: string } = {}) =>
    room((b) => fixture(b, "src", source, 5, { mark: opts.sourceMark }), (b) => (opts.vented === false ? undefined : vent(b, "src", 5)), (b) => fixture(b, "other", target, 10, { mark: opts.targetMark }));
  const reported = (b: VentBuilding) => trap(b).map((f) => partsOf(b.head, f)).flat().sort();

  it.each([
    ["a water closet by a bathtub", TUB, WC],
    ["a second lavatory by a lavatory", LAV, PLAIN_LAV],
    ["a bathtub by a shower", vented("Shower", 2, 2), plain("Bathtub", 2, 1.5)],
    ["a lavatory by a bidet", vented("Bidet", 1, 1.25), PLAIN_LAV],
    ["a floor drain by a lavatory", LAV, plain("Floor Drain", 2, 2)],
  ])("%s with its own dry vent: no finding, and both are reported when that vent is gone", (_what, source, target) => {
    expect(reported(pair(source, target))).toEqual([]);
    expect(reported(pair(source, target, { vented: false }))).toEqual(["other", "src"]);
  });

  it.each([
    ["a kitchen sink", vented("Kitchen Sink", 2, 1.5)],
    ["a laundry tub", vented("Laundry Tub", 2, 1.5)],
    ["a floor drain", vented("Floor Drain", 2, 2)],
    ["an emergency shower", vented("Emergency Shower", 2, 2)],
    ["a urinal", vented("Urinal", 4, 2)],
  ])("%s cannot wet vent a water closet", (_what, source) => {
    expect(reported(pair(source, WC))).toEqual(["other"]);
  });

  it("a kitchen sink or a laundry tub is not wet vented by a lavatory", () => {
    expect(reported(pair(LAV, plain("Kitchen Sink", 2, 1.5)))).toEqual(["other"]);
    expect(reported(pair(LAV, plain("Laundry Tub", 2, 1.5)))).toEqual(["other"]);
  });

  it("a urinal on a wet vent is reported once, by wet-vent-connections", () => {
    const b = pair(LAV, plain("Urinal", 4, 2));
    expect(reported(b)).toEqual([]);
    expect(lint(b.head).map((f) => f.rule)).toContain("wet-vent-connections");
  });

  it("a laundry tub on a wet vent is reported by both checks: it has no vent, and it may not be there", () => {
    const rules = lint(pair(LAV, plain("Laundry Tub", 2, 1.5)).head).map((f) => f.rule);
    expect(rules).toEqual(expect.arrayContaining([TRAP, "wet-vent-connections"]));
  });

  describe("a vented lavatory and a bathtub on one branch, a second lavatory on the building drain", () => {
    /** Branch A joins the building drain at 5 ft, with a vented lavatory and a bathtub on it. */
    function twoBranches(target: PartTypeDefinition, more: (b: VentBuilding) => void = () => undefined): VentBuilding {
      const b = room();
      const z = (yFt: number) => -12 * IN - 5 * 0.25 * IN + yFt * 0.25 * IN;
      b.ok({ type: "route_run", idPrefix: "a", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: z(9), slopeInPerFt: 0.25, flow: "with_points", system: SAN, points: [{ x: 5 * FT, y: -9 * FT }, { x: 5 * FT, y: 0 }], to: { kind: "run_branch", segmentId: "trunk-s1" } } as Command);
      for (const [id, type, yFt] of [["lav-1", LAV, 7], ["tub-1", plain("Bathtub", 2, 1.5), 4]] as const) {
        b.place(id, `pt-${id}`, type, { x: 3 * FT, y: -yFt * FT }, 0);
        b.ok({ type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: z(yFt) + 0.5 * IN, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x: 3 * FT, y: -yFt * FT }, { x: 5 * FT, y: -yFt * FT }], to: { kind: "run_branch", segmentId: "a-s1" } } as Command);
      }
      b.ok({ type: "route_run", idPrefix: "lav-1-v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 12 * FT, system: VENT, from: { kind: "part", partId: "lav-1", connectorId: "v" }, points: [{ x: 3 * FT, y: -7 * FT, elevationMm: 12 * FT }] });
      more(b);
      fixture(b, "other", target, 20);
      return b;
    }

    it.each([["lavatory", PLAIN_LAV], ["bidet", plain("Bidet", 1, 1.25)]])("the %s is reported: no vent is on its own way down the drain", (_what, target) => {
      expect(reported(twoBranches(target))).toEqual(["other"]);
    });

    it.each([
      ["laundry tub", vented("Laundry Tub", 2, 1.5)],
      ["floor drain", vented("Floor Drain", 2, 2)],
    ])("the %s on the building drain and the lavatory on branch A cannot together supply the other lavatory", (_label, type) => {
      const b = twoBranches(PLAIN_LAV, (net) => {
        fixture(net, "separate", type, 12);
        vent(net, "separate", 12);
      });
      expect(reported(b)).toEqual(["other"]);
    });

    it("a vented lavatory joining the building drain above it does wet vent it", () => {
      expect(reported(twoBranches(PLAIN_LAV, (b) => {
        fixture(b, "lav-3", LAV, 12);
        vent(b, "lav-3", 12);
      }))).toEqual([]);
    });
  });

  it("a wall hung sink described as a lavatory is one; a note about its neighbor changes nothing", () => {
    const described = (type: PartTypeDefinition, words: Record<string, string>): PartTypeDefinition => ({
      ...type, typeParams: [...(type.typeParams ?? []), ...Object.keys(words).map((name) => ({ name, label: name, kind: "text" as const }))], typeValues: { ...type.typeValues, ...words },
    });
    expect(reported(pair(described(vented("Sink Wall Hung", 1, 1.25), { description: "Lavatory" }), WC))).toEqual([]);
    expect(reported(pair(described(vented("Sink Wall Hung", 1, 1.25), { note: "beside the lavatory" }), WC))).toEqual(["other"]);
    expect(reported(pair(LAV, described(plain("Fixture A", 4, 3), { description: "Water closet" })))).toEqual([]);
    expect(reported(pair(LAV, described(plain("Fixture A", 4, 3), { note: "beside the water closet" })))).toEqual(["other"]);
  });

  it.each([["Trench Drain", "other"], ["Hub Drain", "other"], ["Floor Drain", "floor_drain"], ["Trench Floor Drain", "floor_drain"]])("%s is read as %s for a wet vent", (name, cls) => {
    const b = new VentBuilding();
    b.place("p", "pt-p", plain(name, 1, 2), { x: 0, y: 0 }, 0);
    const part = b.head.elements["p"];
    expect(part?.kind === "part" && wetVentClassOf(b.head.elements, part)).toBe(cls);
  });

  it("a fixture named only by its mark is still read by it", () => {
    expect(reported(pair(LAV, plain("Fixture A", 4, 3), { targetMark: "WC-1" }))).toEqual([]);
    expect(reported(pair(vented("Sink", 1, 1.25), WC, { sourceMark: "LAV-1" }))).toEqual([]);
    expect(reported(pair(vented("Sink", 1, 1.25), WC, { sourceMark: "KS-1" }))).toEqual(["other"]);
  });

  it.each([
    ["Laundry Tub", "sink"], ["Utility Tub", "sink"], ["Mop Service Tub", "sink"], ["Bathtub with wash wand", "bathtub"], ["Tub/Shower", "bathtub"],
    ["Emergency Shower", "other"], ["Shower with safety glass", "shower"], ["Emergency Floor Drain", "floor_drain"],
    ["Double Tub Sink", "sink"], ["Shower, emergency pull cord", "shower"], ["Safety Shower", "other"],
  ])("%s is read as %s", (name, cls) => {
    const b = new VentBuilding();
    b.place("p", "pt-p", plain(name, 1, 1.5), { x: 0, y: 0 }, 0);
    const part = b.head.elements["p"];
    expect(part?.kind === "part" && fixtureClassOf(b.head.elements, part)).toBe(cls);
  });
});

it("the layout reader still says how each fixture is joined: a capped vent is drawn at the fixture", () => {
  const b = room((r) => fixture(r, "lav-1", LAV, 5), (r) => vent(r, "lav-1", 5, { capped: true }));
  expect(analyzeVentLayout(b.head).fixtures.map((f) => f.ventedBy)).toEqual(["own"]);
});
