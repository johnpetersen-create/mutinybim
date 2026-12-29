/**
 * @jest-environment node
 *
 * Short 45° drops on a condensate drain (#282), past a wall head for example. Between two fixed ends only a plumb leg
 * could take up the fall along the run, so every 45° drop was refused there, whatever its length.
 */
import { DEFAULT_SETTINGS, executeCommand, slopeInPerFt, straightPiece, validateModel, type Command, type ModelState, type Revision, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";

installFirstPartyAddOns();
const IN = 25.4;
const FT = 304.8;
const Z = 9 * FT;
const commit = (m: ModelState, c: Command): ModelState => {
  const r = executeCommand(m, c);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};
const base = commit({ modelId: "cond-282", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
const pipe = (nominalIn: number, material: "pvc" | "copper") => ({
  type: "route_run" as const, levelId: "L1", domain: "pipe" as const, size: { shape: "pipe" as const, nominalMm: nominalIn * IN, material },
  system: { id: "cd", kind: "condensate" as const, name: "CD" }, slopeInPerFt: 0.25,
});
/** A stub falling east from a wall head, and a drain going on from 7 ft, `dropIn` lower than a straight run at grade would arrive. */
function ends(nominalIn: number, material: "pvc" | "copper", dropIn: number) {
  const p = pipe(nominalIn, material);
  const low = Z - (1.75 + dropIn) * IN; // 7 ft at 1/4 in. per ft is 1.75 in.
  let m = commit(base, { ...p, idPrefix: "stub", elevationMm: Z, points: [{ x: 0, y: 0 }, { x: FT, y: 0 }] });
  m = commit(m, { ...p, idPrefix: "low", elevationMm: low, points: [{ x: 7 * FT, y: 0 }, { x: 12 * FT, y: 0 }] });
  const link = (extra: object = {}): Command => ({
    ...p, idPrefix: "link", riseStyle: "45", elevationMm: Z - 0.25 * IN,
    from: { kind: "run_end", elementId: "stub-s1", port: "end" }, to: { kind: "run_end", elementId: "low-s1", port: "start" },
    points: [{ x: 3 * FT, y: 0 }, { x: 3 * FT, y: 0, elevationMm: low }], ...extra,
  });
  return { m, link };
}
const segs = (m: ModelState) => Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("link-"));
const refusal = (m: ModelState, c: Command): string => {
  const r = executeCommand(m, c);
  if (r.ok) throw new Error("expected a refusal");
  return r.error.message;
};

describe("a 45° drop between two fixed ends", () => {
  it.each([[0.75, "pvc", 1.5], [0.75, "copper", 2], [1.25, "pvc", 1.5], [1.25, "pvc", 3], [1.25, "copper", 6]] as const)("%s in. %s dropping %s in. more than its grade", (dia, material, drop) => {
    const { m, link } = ends(dia, material, drop);
    const next = commit(m, link());
    const [before, fall, after] = segs(next);
    // The drop is still at 45°, and both runs keep at least the grade asked for, falling the way the water runs.
    expect(fall!.start.z - fall!.end.z).toBeCloseTo(fall!.end.x - fall!.start.x, 1);
    for (const s of [before!, after!]) {
      expect(slopeInPerFt(s)).toBeCloseTo(0.25, 2);
      expect(s.start.z).toBeGreaterThan(s.end.z);
    }
    expect(after!.end).toEqual((next.elements["low-s1"] as RunSegment).start);
    // The 1/8 bends' own take-outs leave a real straight piece.
    for (const s of segs(next)) expect(straightPiece(next.elements, s).lengthMm).toBeGreaterThan(-0.5);
    expect(validateModel(next)).toEqual([]);
  });

  it("takes the extra fall over a shorter graded run between the same two ends", () => {
    const { m, link } = ends(1.25, "pvc", 3);
    const [before, drop, after] = segs(commit(m, link()));
    if (!before || !drop || !after) throw new Error("expected three pieces");
    // A 45° drop replaces the same plan length at 1:48. It contributes 47/48 of its height beyond grade.
    const expected = 3 * IN * 48 / 47;
    expect(drop.end.x - drop.start.x).toBeCloseTo(expected, 2);
    expect(drop.start.z - drop.end.z).toBeCloseTo(expected, 2);
    expect(before.start.z - after.end.z).toBeCloseTo((6 * 0.25 + 3) * IN, 2);
    expect(after.end.x - before.start.x).toBeCloseTo(6 * FT, 2);
  });

  it("is refused when the drop is shorter than the pipe's shortest piece", () => {
    const { m, link } = ends(1.25, "pvc", 0.75);
    expect(refusal(m, link())).toMatch(/above the connection there|shortest straight piece/);
  });

  it("is refused when the far end is higher than the drain can reach: it never backfalls", () => {
    const { m, link } = ends(0.75, "pvc", -3);
    expect(refusal(m, link())).toMatch(/against the flow coming down the pipe above it/);
  });
});

describe("a square drop too short for its bends", () => {
  it("says that a 45° drop fits there", () => {
    const { m, link } = ends(1.25, "pvc", 6);
    expect(refusal(m, link({ riseStyle: "vertical" }))).toMatch(/two elbows there need .* Or give riseStyle: "45": this height change fits on a 45° slope\.$/);
  });
});
