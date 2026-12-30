/**
 * @jest-environment node
 *
 * MutinyBench FR-15: on the plumbing-riser example, `plumbing.proposeCleanouts`
 * on the sanitary system proposed one cleanout at the upper end of a 15 ft
 * branch and nothing on the 59 ft, 3" building drain, while the model check
 * (`cleanout-required-missing`) said that drain ran 59 ft without one (50 ft
 * is the most for a 3" drain). The proposer read only the first drain line of
 * what it was given; the kit gives it every horizontal drain of the system.
 *
 * Now every drain line in the selection is proposed on, and every spot the
 * check flags (base of a stack, spacing, change of direction, building exit)
 * gets a proposed cleanout. A stack drawn in several pieces has one base, at
 * its lowest piece. A fixture's own short drain gets no upper-end cleanout:
 * its trap is the way in.
 *
 * The upper end of a drain is a UPC 707.4 spot and the base of a stack an IPC 2015 708.3.4 one (#1303):
 * each test names the code edition whose spots it reads.
 */
import { asElementId, elementsOfKind, insertPartOnRun, straightPiece, withUpgradePolicy, type BimElement, type Command, type ModelState, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { acceptCleanoutsCommand, missingCleanoutFindings, proposeCleanouts, type CleanoutAnswer } from "../src";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

class TestBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };

/** The project's plumbing code: the edition decides whether a drain's upper end (UPC) or a stack's base (IPC 2015) needs a cleanout. */
const codeBasis = (b: TestBuilding, basis: string) => b.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: { codeBasis: basis } } });

function answer(m: ModelState, ids: readonly string[], spacingFt?: number): CleanoutAnswer {
  const a = proposeCleanouts(m, { roomIds: ids, ...(spacingFt ? { options: { spacingFt } } : {}) });
  if ("refused" in a) throw new Error(a.refused);
  return a;
}

const sanSegs = (m: ModelState): RunSegment[] => elementsOfKind(m.elements, "run_segment").filter((s) => s.systemId === SAN.id);
const horizontal = (s: RunSegment) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) >= Math.abs(s.end.z - s.start.z);
const lengthFt = (s: RunSegment) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y, s.end.z - s.start.z) / FT;

describe("cleanout proposer and the cleanout check agree", () => {
  it("proposes on every drain line it is given, not only the first (a 59 ft 3\" drain gets its 50 ft cleanout)", () => {
    const b = new TestBuilding();
    codeBasis(b, "UPC 2021");
    // A short 4" branch (its id sorts first) and a separate 59 ft 3" drain in the same system.
    b.ok({ type: "route_run", idPrefix: "a-branch", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 0, system: SAN, points: [{ x: 0, y: 0 }, { x: 15 * FT, y: 0 }] });
    b.ok({ type: "route_run", idPrefix: "b-drain", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 0, system: SAN, points: [{ x: 0, y: 10 * FT }, { x: 59 * FT, y: 10 * FT }] });
    const segs = sanSegs(b.head).sort((x, y) => x.id.localeCompare(y.id));
    const drain = segs.find((s) => lengthFt(s) > 50);
    expect(drain).toBeDefined();

    // The check flags the drain's spacing.
    const flagged = missingCleanoutFindings(b.head.elements, asElementId(SAN.id));
    expect(flagged.filter((f) => f.reason === "spacing").map((f) => f.elementId)).toEqual([drain?.id]);

    const a = answer(b.head, segs.map((s) => s.id), 50);
    const onDrain = a.ghosts.filter((g) => g.segmentId === drain?.id);
    expect(onDrain.map((g) => g.spot)).toContain("spacing");
    // The 15 ft branch still gets its upper-end cleanout, as before.
    expect(a.ghosts.some((g) => g.segmentId !== drain?.id && g.spot === "upper_end")).toBe(true);
  });

  it("the check reads a stack drawn in pieces as one stack, with its base at the lowest piece", () => {
    const b = new TestBuilding();
    codeBasis(b, "IPC 2015");
    // A 14 ft stack drawn as a 10 ft piece and a 4 ft one (the kernel splits it at the floor; the lower pieces are each under the 6 ft the check took a stack to need), turning into a 30 ft drain.
    b.ok({ type: "route_run", idPrefix: "stack-up", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 12 * FT, system: SAN, points: [{ x: 0, y: 0, elevationMm: 12 * FT }, { x: 0, y: 0, elevationMm: 2 * FT }] });
    const upper = sanSegs(b.head)[0] as RunSegment;
    b.ok({
      type: "route_run",
      idPrefix: "stack-low",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(4),
      elevationMm: -2 * FT,
      system: SAN,
      from: { kind: "run_end", elementId: upper.id, port: "end" },
      points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }],
    });
    const segs = sanSegs(b.head);
    expect(segs.filter((s) => !horizontal(s)).length).toBeGreaterThanOrEqual(2);

    const bases = missingCleanoutFindings(b.head.elements, asElementId(SAN.id)).filter((f) => f.reason === "stack_base");
    expect(bases).toHaveLength(1);
    expect(Math.round(bases[0]?.at.z ?? 0)).toBeLessThan(-2 * FT + 300);

    // The proposer's cleanout at the stack's base, on the drain beside it, answers the check.
    const a = answer(b.head, segs.filter(horizontal).map((s) => s.id));
    expect(a.ghosts.map((g) => g.spot)).toContain("stack_base");
    const apply = acceptCleanoutsCommand(b.head, a.ghosts);
    if (typeof apply === "string") throw new Error(apply);
    b.ok(apply);
    expect(missingCleanoutFindings(b.head.elements, asElementId(SAN.id)).filter((f) => f.reason === "stack_base")).toEqual([]);
  });

  it.each(["proposal", "check"] as const)("the %s looks through unrelated parts and fittings once, not once for every drain", (doing) => {
    const b = new TestBuilding();
    codeBasis(b, "UPC 2021");
    const lines = 8;
    for (let i = 0; i < lines; i += 1) {
      b.ok({ type: "route_run", idPrefix: `drain-${i}`, levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 0, system: SAN, points: [{ x: 0, y: (i + 1) * 10 * FT }, { x: 59 * FT, y: (i + 1) * 10 * FT }] });
    }
    b.manhole();
    b.ok({ type: "route_run", idPrefix: "other-elbow", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 0, system: { ...SAN, id: "other" }, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: -20 * FT }] });
    const records: Record<string, BimElement> = { ...b.head.elements };
    const part = b.head.elements["mh-1"];
    const fitting = elementsOfKind(b.head.elements, "run_fitting")[0];
    if (part?.kind !== "part" || !fitting) throw new Error("Missing unrelated parts and fittings");
    const candidates = 40;
    let partVisits = 0;
    let fittingVisits = 0;
    for (let i = 0; i < candidates; i += 1) {
      const partId = asElementId(`other-part-${i}`);
      const fittingId = asElementId(`other-fit-${i}`);
      records[partId] = Object.freeze({ ...part, id: partId, get kind() { partVisits += 1; return "part" as const; } });
      records[fittingId] = Object.freeze({ ...fitting, id: fittingId, get kind() { fittingVisits += 1; return "run_fitting" as const; } });
    }
    const model = { ...b.head, elements: records };
    const ids = sanSegs(model).map((s) => s.id); // Warm the kernel's kind index, then count work per call.
    partVisits = fittingVisits = 0;
    if (doing === "proposal") expect(answer(model, ids).ghosts).toHaveLength(2 * lines);
    else expect(missingCleanoutFindings(records, asElementId(SAN.id)).filter((f) => f.reason === "spacing")).toHaveLength(lines);
    expect(partVisits).toBeLessThanOrEqual(2 * candidates);
    expect(fittingVisits).toBeLessThanOrEqual(2 * candidates);
  });

  it.each(["start", "end"] as const)("can place a cleanout on a 600 mm pitched drain when the uphill %s is open", (uphill) => {
    const b = new TestBuilding();
    codeBasis(b, "UPC 2021");
    b.ok({ type: "route_run", idPrefix: "short-open", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 300, slopeInPerFt: 0.25, system: SAN, points: [{ x: 0, y: 0 }, { x: 600, y: 0 }] });
    if (uphill === "end") b.ok({ type: "set_slope", segmentId: sanSegs(b.head)[0]!.id, inPerFt: 0.25, flow: "toward_start", keep: "upstream" });
    const seg = sanSegs(b.head)[0]!;
    expect(seg.links[uphill]).toBeUndefined();
    expect(seg[uphill].z).toBeGreaterThan(seg[uphill === "start" ? "end" : "start"].z);
    const a = answer(b.head, [seg.id]);
    expect(a.notes).toEqual([]);
    expect(a.ghosts).toHaveLength(1);
    const along = a.ghosts[0]!.atMm;
    expect(uphill === "start" ? along : lengthFt(seg) * FT - along).toBeCloseTo(252.6);
    const apply = acceptCleanoutsCommand(b.head, a.ghosts);
    if (typeof apply === "string") throw new Error(apply);
    b.ok(apply);
  });

  it("keeps the same uphill spool when another drain has already pinned the cleanout type", () => {
    const b = new TestBuilding();
    codeBasis(b, "UPC 2021");
    const place = (idPrefix: string, y: number) => {
      b.ok({ type: "route_run", idPrefix, levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 1200, slopeInPerFt: 0.25, system: SAN,
        points: [{ x: 0, y, elevationMm: 1200 }, { x: 0, y, elevationMm: 300 }, { x: 1200, y }] });
      const seg = sanSegs(b.head).find(s => horizontal(s) && s.start.y === y)!;
      const a = answer(b.head, [seg.id]);
      expect(a.ghosts).toHaveLength(1);
      const g = a.ghosts[0]!;
      const apply = acceptCleanoutsCommand(b.head, a.ghosts, { idPrefix: `${idPrefix}-co` });
      if (typeof apply === "string") throw new Error(apply);
      b.ok(apply);
      return { typeId: g.typeId, atMm: g.atMm };
    };
    const first = place("first-stack", 0);
    expect(b.head.elements[first.typeId]?.kind).toBe("part_type");
    expect(place("second-stack", 20 * FT)).toEqual(first);
  });

  it("still leaves room for a pitched spool when a stack holds the uphill end in place", () => {
    const b = new TestBuilding();
    codeBasis(b, "UPC 2021");
    b.ok({ type: "route_run", idPrefix: "stack-guard", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 1200, slopeInPerFt: 0.25, system: SAN, points: [{ x: 0, y: 0, elevationMm: 1200 }, { x: 0, y: 0, elevationMm: 300 }, { x: 1200, y: 0 }] });
    const seg = sanSegs(b.head).find(horizontal)!;
    expect(seg.links.start).toBeDefined();
    expect(seg.end.z).toBeLessThan(seg.start.z);
    const a = answer(b.head, [seg.id]);
    expect(a.ghosts).toHaveLength(1);
    const g = a.ghosts[0]!;
    const endRoom = Math.max(b.head.settings.minStraightMm, straightPiece(b.head.elements, seg).cutStart);
    const nearStation = endRoom + Number(g.partType.typeValues.width) / 2 + 1;
    expect(insertPartOnRun(b.head, { runId: seg.id, atMm: nearStation, partDefinitionId: g.typeId, partType: g.partType })).toMatchObject({ refused: expect.stringContaining("uphill side") });
    expect(g.atMm).toBeGreaterThan(nearStation);
    const apply = acceptCleanoutsCommand(b.head, a.ghosts);
    if (typeof apply === "string") throw new Error(apply);
    b.ok(apply);
  });
});
