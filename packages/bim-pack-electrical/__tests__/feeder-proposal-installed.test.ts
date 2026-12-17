/**
 * @jest-environment node
 *
 * electrical.feeder_proposal never sizes from a zero load, and never proposes
 * a breaker smaller than the installed one without saying so: it shows the
 * installed feeder next to the proposal.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { ELECTRICAL_SCRIPT_READS } from "@permitzip/bim-pack-electrical";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const propose = (model: ModelState, panel: string) => ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.feeder_proposal")!.run(model, { panel, nec_edition: "2023" }) as Record<string, unknown> & { issues?: string[] };

describe("electrical.feeder_proposal against the installed feeder", () => {
  it("refuses a board with no load instead of proposing the smallest feeder", () => {
    const b = referenceDistribution();
    // H1 is fed by a 225 A breaker and has one circuit whose device records a verified zero.
    b.place("spare", "receptacle", { voltage: 277, load_va: 0 }, "X-1");
    b.ok({ type: "create_service_link", linkId: "c-x1", sourceId: "h1", positions: [1], members: [{ elementId: "spare" }] });
    const out = propose(b.head, "H1");
    expect(out).toMatchObject({ for: "H1", refused: expect.stringContaining("no load to size a feeder from") });
    expect(out.refused).toContain("installed 225 A feeder");
    expect(out.installed).toMatchObject({ link: "MDP-1,3,5", from: "MDP", breakerA: 225, feederType: "F225" });
    expect(out.entry).toBeUndefined();
  });

  it("shows installed against proposed, and says so when the proposal is smaller", () => {
    const b = referenceDistribution();
    b.place("rtu", "mech3", { voltage: 480, load_va: 9_000 }, "RTU-9");
    b.ok({ type: "create_service_link", linkId: "c-rtu", sourceId: "h1", positions: [1, 3, 5], members: [{ elementId: "rtu" }] });
    const out = propose(b.head, "H1") as { entry: { ratingA: number }; comparison: { installedBreakerA: number; proposedBreakerA: number; smallerThanInstalled: boolean }; issues: string[] };
    expect(out.entry.ratingA).toBeLessThan(225);
    expect(out.comparison).toEqual({ installedBreakerA: 225, proposedBreakerA: out.entry.ratingA, smallerThanInstalled: true });
    expect(out.issues[0]).toBe(`The proposed ${out.entry.ratingA} A feeder is smaller than the 225 A breaker installed on MDP-1,3,5. Keep the installed feeder unless the load is verified complete and the smaller size is intended.`);
  });

  it("a board with incomplete loads is still refused before sizing", () => {
    const b = referenceDistribution();
    b.place("unknown", "receptacle", { voltage: 277 }, "X-2");
    b.ok({ type: "create_service_link", linkId: "c-x2", sourceId: "h1", positions: [1], members: [{ elementId: "unknown" }] });
    expect(propose(b.head, "H1")).toMatchObject({ refused: expect.stringContaining("incomplete loads") });
  });
});
