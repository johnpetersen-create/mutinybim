/**
 * @jest-environment node
 *
 * Showcase S-620: stated wind uplift on S-611's house carried to its footings,
 * and the connectors checked for it. The sheet prints clean.
 */
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { GRAVITY_TRANSFER_GROUP } from "../src/seed/showcase-gravity-transfer";
import { ROOF_UPLIFT_GROUP, ROOF_UPLIFT_IDS as IDS, ROOF_UPLIFT_SHEET_S620 } from "../src/seed/showcase-roof-uplift";
import { playCopy, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { connectorSetOf, roofUpliftOf, upliftChecksOf, upliftLoadPathOf } from "@permitzip/bim-pack-structural";

const model = guestStudy("showcase-s620", GRAVITY_TRANSFER_GROUP, ROOF_UPLIFT_GROUP);
const inPack = <T>(f: () => T): T => withModelStatePacks(model, f);

describe("Showcase S-620", () => {
  it("prints clean", () => {
    expect(inPack(() => sheetProof(model, ROOF_UPLIFT_SHEET_S620).findings)).toEqual([]);
  });
  it("carries every pound to a footing", () => {
    const r = inPack(() => roofUpliftOf(model.elements, model.elements[IDS.uplift]!)!);
    expect(r.complete).toBe(true);
    for (const b of r.balance) expect(b.rows[1]!.wind).toBeCloseTo(b.rows[0]!.wind, 2);
    expect(r.findings).toEqual([]);
  });
  it("has every connection chosen and passing", () => {
    const c = inPack(() => connectorSetOf(model.elements, model.elements[IDS.set]!)!);
    expect(c.connections.map((x) => [x.id, x.status, x.choice])).toEqual([["UP1", "ok", "current"], ["UP2", "ok", "current"], ["UP3", "ok", "current"], ["UP4", "ok", "current"], ["HD1", "ok", "current"]]);
    expect(c.findings.filter((f) => f.severity === "error")).toEqual([]);
  });
  it("adds the roof's uplift to the two stories' overturning and loses none of it", () => {
    const c = inPack(() => upliftChecksOf(model.elements, model.elements[IDS.uplift]!)!);
    expect(c.balance).toHaveLength(4);
    for (const b of c.balance) expect(Math.abs(b.residual)).toBeLessThan(1);
    expect(c.members.every((m) => m.status === "ok")).toBe(true);
    // Its hold-downs are checked for the sum, not for overturning alone.
    const hd = inPack(() => connectorSetOf(model.elements, model.elements[IDS.set]!)!).connections.find((x) => x.id === "HD1")!;
    expect(hd.checks.length).toBeGreaterThan(8);
    for (const x of c.chords) for (const k of hd.checks.filter((y) => y.point.endsWith(`/${x.chord}`))) expect(x.forces.some((f) => Math.abs(f.net / 4.4482216152605 - k.demand.lb) < 0.01)).toBe(true);
  });
  it("says what is not resolved, and does not call the path complete", () => {
    const p = inPack(() => upliftLoadPathOf(model.elements, model.elements[IDS.uplift]!)!);
    expect(p.complete).toBe(false);
    expect(p.unresolved.join(" ")).toMatch(/no connector is on them/);
    expect(new Set(p.links.map((l) => l.step))).toEqual(new Set(["load", "member", "seat", "joint", "wall", "hold_down", "footing"]));
  });
  it("gives a guest none of the stated loads or products", () => {
    const guest = inPack(() => playCopy(model, GUEST_STUDY)).model.elements;
    expect(JSON.stringify([guest[IDS.uplift] ?? null, guest[IDS.set] ?? null])).not.toMatch(/SYN-|Synthetic|capacit|psf|speedMph|roof_uplift_details|solePlates|footingStrength/);
  });
});
