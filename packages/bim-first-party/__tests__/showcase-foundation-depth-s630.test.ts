/**
 * @jest-environment node
 *
 * Showcase S-630: S-629's footings measured against sloping ground, and its
 * sill bolts and hold-downs. The sheet prints clean, nothing is left
 * unchecked, and one hold-down anchor fails on purpose.
 */
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { FOUNDATION_LAYOUT_GROUP } from "../src/seed/showcase-foundation-layout";
import { FOUNDATION_DEPTH_GROUP, FOUNDATION_DEPTH_IDS, FOUNDATION_DEPTH_SHEET_ID_S618 } from "../src/seed/showcase-foundation-depth";
import { buildSheetBaseScene, executeCommand, playCopy, sheetProof, updatePlayCopy, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { FOUNDATION_BOLTS_DRAWN_KEY, foundationDepthOf, readDrawnBolts } from "@permitzip/bim-pack-structural";

const model = guestStudy("showcase-s630", FOUNDATION_LAYOUT_GROUP, FOUNDATION_DEPTH_GROUP);
const read = withModelStatePacks(model, () => foundationDepthOf(model.elements, model.elements[FOUNDATION_DEPTH_IDS.review]!)!);

describe("Showcase S-630", () => {
  it("prints clean", () => {
    expect(withModelStatePacks(model, () => sheetProof(model, FOUNDATION_DEPTH_SHEET_ID_S618).findings)).toEqual([]);
  });
  it("makes the ground from its own four corners, not the campus grading", () => {
    for (const id of [FOUNDATION_DEPTH_IDS.undisturbed, FOUNDATION_DEPTH_IDS.finished]) expect(model.elements[id]).toMatchObject({ faces: { length: 18 } });
  });
  it("measures the ground at the footing, by hand", () => {
    // The undisturbed ground falls 12 in over 60 ft from x = -8 ft. S629-F1 stops at the garden strip, x = 36 ft: 44 / 5 = 8.8 in down.
    // Its strip is 10 in thick with its top 24 in down, so its bottom is 34 in down.
    const f1 = read.footings.find((f) => f.id === "s617-f-south")!;
    expect(f1.bottomMm / 25.4).toBeCloseTo(-34, 6);
    expect(-(f1.lowestGradeMm ?? 0) / 25.4).toBeCloseTo(8.8, 1);
    expect((f1.coverMm ?? 0) / 25.4).toBeCloseTo(25.2, 1);
    expect(read.complete).toBe(true);
    expect(read.footings.every((f) => f.frost.status === "met" || f.frost.status === "excepted")).toBe(true);
  });
  it("sees the bank to the south, and that every footing is far enough from it", () => {
    // 3 ft high: a third is 12 in. Level with S629-F4's bottom, 28 in below the finished ground, the bank is 30 ft + 28 / 6 out from y = 0.
    // F4 starts at y = 8 in, where F1 runs through under it.
    const f4 = read.footings.find((f) => f.id === "s617-f-west")!;
    expect(f4.slope.worst).toMatchObject({ kind: "descending", open: false });
    expect(f4.slope.worst!.requiredMm / 25.4).toBeCloseTo(12, 6);
    expect(f4.slope.worst!.distanceMm / 304.8).toBeGreaterThan(30 + 28 / 6 - 0.67 - 0.05);
    expect(read.footings.filter((f) => f.place === "exterior").every((f) => f.slope.status === "met")).toBe(true);
    expect(read.unreviewed).toEqual([]);
  });
  it("draws the ground and the measured depth in the section", () => {
    const scene = JSON.stringify(withModelStatePacks(model, () => buildSheetBaseScene(model, FOUNDATION_DEPTH_SHEET_ID_S618, { projectName: "Showcase" })));
    // At the cut, y = 6 ft, the east strip's outside face is 36 ft 8 in along: 34 - 44.667 / 5 = 25.07 in.
    expect(scene).toContain("2'-1 1/16");
  });
  it("passes every bolt under its stated load", () => {
    expect(read.bolts.every((b) => b.checks.length > 0 && b.checks.every((c) => c.status === "met"))).toBe(true);
  });
  it("follows two hold-downs to the footing, and fails the second at its adhesive anchor", () => {
    const [one, two] = read.holdDowns;
    expect(one).toMatchObject({ id: "HD1", status: "met", links: { length: 5 } });
    expect(two!.links.filter((l) => l.status !== "met").map((l) => `${l.key} ${l.status}`)).toEqual(["anchor over"]);
    // The stem is 7.99 in thick to 6 in of bond. cNa = 10 (0.625) sqrt(1000 / 1100) = 5.96 in, both ways along the wall and 4 in to each face.
    // ANa = (3 + 5.96) x 8, half way to the bolt 6 in off; ANa0 = 4 x 5.96^2; Nba = 500 pi 0.625 x 6 = 5,890 lb; edge 0.7 + 0.3 (4 / 5.96) = 0.90; phi 0.65.
    const cNa = 6.25 * Math.sqrt(1000 / 1100), byHand = 0.65 * (((3 + cNa) * 8) / (4 * cNa ** 2)) * (0.7 + (0.3 * 4) / cNa) * 500 * Math.PI * 0.625 * 6;
    const got = two!.checks.find((c) => c.key === "tension_bond")!.capacity!;
    expect(Math.abs(got - byHand) / byHand).toBeLessThan(0.002);
  });
  it("stands high enough over the gutter, and shows what insulation a deeper frost depth would take", () => {
    expect(read.drainage?.status).toBe("met");
    // At (18, -40) ft the ground is 3 ft down the bank from -6 in: -42 in. The south wall's far end is 43.86 ft off: -42 + 12 + 10.53 = -19.47 in.
    expect(read.drainage!.pointMm! / 25.4).toBeCloseTo(-42, 6);
    expect(read.drainage!.rows.find((r) => r.footingId === "s617-f-south")!.neededMm / 25.4).toBeCloseTo(-19.47, 1);
    const other = withModelStatePacks(model, () => foundationDepthOf(model.elements, model.elements[FOUNDATION_DEPTH_IDS.insulated]!)!);
    expect(other).toMatchObject({ complete: true, insulation: { status: "met" }, footings: [{ frost: { status: "met", requiredMm: 14 * 25.4 } }] });
  });
  it("puts every bolt in the stem wall", () => {
    expect(read.bolts.length).toBeGreaterThan(8);
    expect(read.bolts.every((b) => b.intoId?.startsWith("s617-s-"))).toBe(true);
  });
  it("gives a guest where the bolts are and none of the site's words", () => {
    const guest = withModelStatePacks(model, () => playCopy(model, GUEST_STUDY)).model.elements[FOUNDATION_DEPTH_IDS.review]!;
    expect(readDrawnBolts(guest)).toHaveLength(read.bolts.length + read.holdDowns.length);
    expect(guest.kind === "component" && Object.keys(guest.values ?? {})).toEqual([FOUNDATION_BOLTS_DRAWN_KEY]);
  });
  it("moves a guest's bolts when a door is cut in the wall", () => {
    withModelStatePacks(model, () => {
      const door: Command = { type: "create_hosted", elementId: "s618-test-door", kind: "opening", openingType: "door", hostId: FOUNDATION_DEPTH_IDS.walls[0], s: 3600, side: 1, size: { widthMm: 1800, heightMm: 2100 } } as Command;
      const done = withUpgradePolicy(() => true, () => executeCommand(model, door));
      if (!done.ok) throw new Error(done.error.message);
      const kept = updatePlayCopy(playCopy(model, GUEST_STUDY), done.model, ["s618-test-door"])?.copy;
      const drawn = (m: ModelState) => readDrawnBolts(m.elements[FOUNDATION_DEPTH_IDS.review]!);
      const fresh = drawn(playCopy(done.model, GUEST_STUDY).model);
      expect(fresh).not.toEqual(drawn(playCopy(model, GUEST_STUDY).model));
      expect(kept && drawn(kept.model)).toEqual(fresh);
    });
  });
  it("has no check against it but the hold-down and S-629's lower garden wall, which fail on purpose, and the framing at the bay and the wing wall, which meet a corner at an angle", () => {
    const alone: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id, e]) => id.startsWith("s617-") || id.startsWith("s618-") || e.kind === "level" || e.kind === "determination")) };
    const found = withModelStatePacks(alone, () => { const e = new LintEngine(); e.build(alone, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule.startsWith("struct.") && f.elementIds.some((id) => id.startsWith("s61"))); });
    expect(found.filter((f) => !(f.rule === "struct.wall_framing_review" && f.message.includes("with no corner or tee assembly"))).map((f) => `${f.rule}: ${f.message}`)).toEqual([
      "struct.foundation_depth_short: Hold-down HD2: anchor doesn't pass, 1.72 of its strength.",
      'struct.footing_step: Footing step S629-F6 to S629-F7: the step is 6", not a whole number of 8" courses.',
      'struct.footing_step: Footing step S629-F6 to S629-F7: the bottom drops right at the riser; keep the last drop 8" back.',
      "struct.foundation_check_stale: This footing was laid with bars at a junction that don't carry its own on.",
      "struct.foundation_check_stale: This footing was laid with a check that isn't met.",
    ]);
    expect(found.filter((f) => f.rule === "struct.foundation_check_stale").flatMap((f) => f.elementIds).filter((id) => !id.startsWith("s617-"))).toEqual([]);
    expect(found).toHaveLength(8);
  });
});
