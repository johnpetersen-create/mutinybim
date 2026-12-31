/**
 * @jest-environment node
 *
 * A vent outlet that the placed part declares as through the roof (`default_connection_type` VTR)
 * is checked against the roof modeled over it, whether or not the system has an air admittance
 * valve. Above the roof's top: quiet. At or below it: the vent does not clear the roof. No roof
 * modeled there: unverified, once per vent system. No height above the roof is applied.
 *
 * A vent pipe that ends open with no part on it is a warning when the roof over it is higher.
 *
 * Fails on the old code: only the air-admittance-valve check read the roof, and only for a system
 * with a valve, so a VTR below its roof drew no finding.
 */
import { elementsOfKind, highestRoofTopAt, type Command, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "@permitzip/bim-lint";
import { checkVentLayout, plumbingRules, type VentLayoutFinding } from "../src";
import { FT, IN, PVC, VENT, VentBuilding, aavType } from "./issue-1128-fixtures";
import { ROOF_THICKNESS, lavWithVent, roof, trunk } from "./vent-roof-scene";

const RULE = "vent-roof-terminal";
const REVIEW = "vent-roof-review";
const found = (m: ModelState): readonly VentLayoutFinding[] => checkVentLayout(m).filter((f) => f.rule === RULE || f.rule === REVIEW);
const lint = (m: ModelState): Finding[] => {
  const e = new LintEngine(plumbingRules);
  e.build(m);
  return e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule === RULE || f.rule === REVIEW);
};
/** One lavatory with a VTR outlet at 9 ft and a roof over it whose top is `topMm` above the floor (no roof when null). */
function scene(topMm: number | null): VentBuilding {
  const b = new VentBuilding();
  trunk(b);
  lavWithVent(b, "lav-1", 5 * FT, "vtr");
  if (topMm !== null) roof(b, "roof", 4 * FT, 6 * FT, topMm - ROOF_THICKNESS);
  return b;
}

describe("vent-roof-terminal: a declared roof vent outlet against the roof modeled over it", () => {
  it("above the roof's top: no finding", () => {
    expect(found(scene(9 * FT - 100).head)).toEqual([]);
  });

  it("below the roof's top: an error that says the vent does not clear the roof, with no height requirement named", () => {
    const hits = found(scene(10 * FT).head);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ code: "vent_terminal_below_roof", severity: "error", elementIds: ["lav-1-out"], anchorId: "lav-1-out" });
    expect(hits[0]?.message).toMatch(/^The vent outlet .+ is 1'-0" below the top of the roof modeled over it, so the vent does not clear the roof$/);
    expect(hits[0]?.fixHint).toMatch(/above the roof top/);
    expect(hits[0]?.message).not.toMatch(/\bIPC\b|\bin\. above\b/);
  });

  it("level with the roof's top counts as not clearing it", () => {
    const hits = found(scene(9 * FT).head);
    expect(hits.map((f) => f.code)).toEqual(["vent_terminal_below_roof"]);
    expect(hits[0]?.message).toContain("level with the top of the roof");
  });

  it("comes out of the lint engine under its own rule id", () => {
    expect(lint(scene(10 * FT).head)).toMatchObject([{ rule: RULE, subject: "vent_terminal_below_roof", severity: "error" }]);
    expect(lint(scene(9 * FT - 100).head)).toEqual([]);
  });

  it("no roof modeled at the outlet: unverified (a warning), not a violation", () => {
    const none = found(scene(null).head);
    expect(none).toMatchObject([{ code: "vent_terminal_roof_unverified", severity: "warning", elementIds: ["lav-1-out"] }]);
    expect(none[0]?.message).toMatch(/^No roof is modeled over the vent outlet .+, so whether it clears the roof is not checked$/);
    // A roof elsewhere in the model is not a roof over the outlet.
    const b = scene(null);
    roof(b, "far", 20 * FT, 22 * FT, 9 * FT);
    expect(found(b.head).map((f) => f.code)).toEqual(["vent_terminal_roof_unverified"]);
  });

  it("reports a missing roof separately from a terminal that fails to clear its roof", () => {
    const b = scene(10 * FT);
    lavWithVent(b, "lav-2", 15 * FT, "vtr");
    const hits = lint(b.head);
    expect(hits).toHaveLength(2);
    expect(hits).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: RULE, severity: "error", subject: "vent_terminal_below_roof", elementIds: ["lav-1-out"] }),
      expect.objectContaining({ rule: REVIEW, severity: "warning", subject: "vent_terminal_roof_unverified", elementIds: ["lav-2-out"] }),
    ]));
  });

  it("two outlets on one vent system with no roof are one finding naming both", () => {
    const b = new VentBuilding();
    trunk(b);
    lavWithVent(b, "lav-1", 5 * FT, "vtr");
    lavWithVent(b, "lav-2", 10 * FT, "vtr");
    const hits = found(b.head);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ code: "vent_terminal_roof_unverified", elementIds: ["lav-1-out", "lav-2-out"] });
    expect(hits[0]?.message).toMatch(/^No roof is modeled over the vent outlets .+, .+, so whether they clear the roof is not checked$/);
  });

  it("the roof is read where the outlet is: a high roof over one outlet and a low roof over another", () => {
    const b = new VentBuilding();
    trunk(b);
    lavWithVent(b, "lav-1", 5 * FT, "vtr");
    lavWithVent(b, "lav-2", 15 * FT, "vtr");
    roof(b, "low", 4 * FT, 6 * FT, 8 * FT - ROOF_THICKNESS);
    roof(b, "high", 14 * FT, 16 * FT, 10 * FT - ROOF_THICKNESS);
    const hits = found(b.head);
    expect(hits.map((f) => [f.code, f.elementIds])).toEqual([["vent_terminal_below_roof", ["lav-2-out"]]]);
  });

  it("a sloped roof: the same 9 ft outlet clears the low side and does not clear the high side", () => {
    const b = new VentBuilding();
    trunk(b);
    lavWithVent(b, "lav-1", 5 * FT, "vtr");
    lavWithVent(b, "lav-2", 15 * FT, "vtr");
    roof(b, "shed", 0, 20 * FT, 8 * FT - ROOF_THICKNESS, { "architecture.roof_form": "shed", "architecture.slope_rise": 1 / 12, "architecture.slope_direction_deg": 0 });
    const topAt = (x: number) => highestRoofTopAt(b.head, { x, y: -6 * FT });
    // The roof rises eastward, so the premise of this test is that its top passes the outlets' 9 ft between them.
    expect(topAt(5 * FT)).toBeLessThan(9 * FT);
    expect(topAt(15 * FT)).toBeGreaterThan(9 * FT);
    expect(found(b.head).map((f) => [f.code, f.elementIds])).toEqual([["vent_terminal_below_roof", ["lav-2-out"]]]);
  });

  it("a closed cap part is not a roof outlet, even under a roof that is higher", () => {
    const b = new VentBuilding();
    trunk(b);
    lavWithVent(b, "lav-1", 5 * FT, "closed-cap");
    roof(b, "roof", 4 * FT, 6 * FT, 10 * FT);
    expect(found(b.head)).toEqual([]);
  });
});

/**
 * A vent pipe drawn with a bare open top is read against the roof over it too.
 * Fails on the old code: the check read only parts declared as a roof outlet, so
 * a stack left open in an attic or over a ceiling drew no finding.
 */
describe("vent-roof-review: a vent pipe that ends open", () => {
  /** A lavatory whose vent pipe ends open at 9 ft, with a roof whose top is `topMm` over it (no roof when null). */
  function openVent(topMm: number | null): VentBuilding {
    const b = new VentBuilding();
    trunk(b);
    lavWithVent(b, "lav-1", 5 * FT, "open");
    if (topMm !== null) roof(b, "roof", 4 * FT, 6 * FT, topMm - ROOF_THICKNESS);
    return b;
  }
  /** The vertical vent pipe whose top is the open end: the highest of the lavatory's vent pipes. */
  const riserOf = (b: VentBuilding) => {
    const top = (s: RunSegment) => Math.max(s.start.z, s.end.z);
    const [riser] = elementsOfKind(b.head.elements, "run_segment").filter((s) => s.id.startsWith("lav-1-v")).sort((p, q) => top(q) - top(p));
    if (!riser) throw new Error("no open vent pipe");
    return { id: riser.id, end: riser.start.z > riser.end.z ? "start" : "end" };
  };

  it("in an attic, below the roof: a warning on that pipe, with the distance", () => {
    const b = openVent(13 * FT);
    const hits = lint(b.head);
    expect(hits).toMatchObject([{ rule: REVIEW, subject: "vent_pipe_open_below_roof", severity: "warning", elementIds: [riserOf(b).id] }]);
    expect(hits[0]?.message).toMatch(/ends open 4'-0" below the top of the roof modeled over it/);
    expect(hits[0]?.message).not.toMatch(/\bIPC\b|\bcode\b/i);
  });

  it("under a ceiling with the roof above: the same warning", () => {
    const b = openVent(13 * FT);
    b.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "lvl-1", outline: [{ x: 4 * FT, y: -9 * FT }, { x: 6 * FT, y: -9 * FT }, { x: 6 * FT, y: -3 * FT }, { x: 4 * FT, y: -3 * FT }], heightMm: 9.5 * FT }] } as Command);
    expect(lint(b.head).map((f) => f.subject)).toEqual(["vent_pipe_open_below_roof"]);
  });

  it("through the roof: no finding", () => {
    expect(lint(openVent(9 * FT - 100).head)).toEqual([]);
  });

  it("with no roof modeled over it and no level above it: nothing to compare, so no finding", () => {
    // 12 ft up, above Level 2. The same vent at 9 ft ends below Level 2, which is reported (venting-dead-ends.test.ts).
    const b = new VentBuilding();
    trunk(b);
    lavWithVent(b, "lav-1", 5 * FT, "open", 12);
    expect(lint(b.head)).toEqual([]);
  });

  it("capped for later: no finding", () => {
    const b = new VentBuilding();
    trunk(b);
    lavWithVent(b, "lav-1", 5 * FT, "capped");
    roof(b, "roof", 4 * FT, 6 * FT, 13 * FT - ROOF_THICKNESS);
    expect(lint(b.head)).toEqual([]);
  });

  it("joined to a connection point for piping outside this model: no finding", () => {
    const b = openVent(13 * FT);
    const riser = riserOf(b);
    b.ok({ type: "create_load_point", points: [{ hostId: riser.id, port: riser.end, connectionType: "", mark: "By others" }] } as Command);
    expect(lint(b.head)).toEqual([]);
  });

  it("one finding per open pipe, also for one drawn from its open top down", () => {
    const b = openVent(13 * FT);
    b.ok({ type: "route_run", idPrefix: "down", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 9 * FT, system: VENT, points: [{ x: 15 * FT, y: -6 * FT, elevationMm: 9 * FT }, { x: 15 * FT, y: -6 * FT, elevationMm: 4 * FT }], capEnd: true } as Command);
    roof(b, "roof-2", 14 * FT, 16 * FT, 13 * FT - ROOF_THICKNESS);
    const hits = lint(b.head);
    expect(hits.map((f) => f.elementIds)).toEqual(expect.arrayContaining([[riserOf(b).id], ["down-s1"]]));
    expect(hits).toHaveLength(2);
  });
});

describe("with air admittance valves on the same vent", () => {
  /** lav-1's VTR vent with a valve branched off it, 2 ft from the lavatory, and no roof modeled. */
  function withValve(): VentBuilding {
    const b = scene(null);
    b.place("aav-1", "pt-aav", aavType(), { x: 6 * FT, y: -3 * FT }, 7 * FT + 4 * IN);
    b.ok({
      type: "route_run", idPrefix: "aav", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 7 * FT, system: VENT,
      from: { kind: "run_branch", segmentId: "lav-1-v-s2" }, to: { kind: "part", partId: "aav-1", connectorId: "vent_in" }, points: [{ x: 5 * FT, y: -3 * FT }, { x: 6 * FT, y: -3 * FT }],
    } as Command);
    return b;
  }
  const all = (m: ModelState, rule: string) => checkVentLayout(m).filter((f) => f.rule === rule).map((f) => f.code);

  it("the valve check keeps its own roof review and this rule does not repeat it", () => {
    const b = withValve();
    expect(all(b.head, "air-admittance-valve-check")).toContain("aav_open_air_unverified");
    expect(found(b.head)).toEqual([]);
  });

  it("a pipe handed off above the roof cannot establish an outdoor path for a valve", () => {
    const b = withValve();
    lavWithVent(b, "lav-2", 15 * FT, "open");
    roof(b, "low", 14 * FT, 16 * FT, 8 * FT - ROOF_THICKNESS);
    expect(all(b.head, "air-admittance-valve-check")).not.toContain("aav_open_air_unverified");
    b.ok({ type: "create_load_point", points: [{ hostId: "lav-2-v-s3", port: "end", connectionType: "", mark: "By others" }] } as Command);
    expect(all(b.head, "air-admittance-valve-check")).toContain("aav_open_air_unverified");
    expect(all(b.head, REVIEW)).not.toContain("vent_pipe_open_below_roof");
  });

  it("a proven outdoor path on the same drain cannot hide a separate outlet with no roof", () => {
    const b = withValve();
    lavWithVent(b, "lav-2", 15 * FT, "vtr");
    roof(b, "low", 14 * FT, 16 * FT, 8 * FT - ROOF_THICKNESS);
    expect(all(b.head, "air-admittance-valve-check")).not.toContain("aav_open_air_unverified");
    expect(found(b.head)).toMatchObject([{ code: "vent_terminal_roof_unverified", elementIds: ["lav-1-out"] }]);
  });

  it("a VTR below its roof is still reported by this rule beside the valve check", () => {
    const b = withValve();
    roof(b, "roof", 4 * FT, 6 * FT, 10 * FT - ROOF_THICKNESS);
    expect(all(b.head, RULE)).toEqual(["vent_terminal_below_roof"]);
  });
});
