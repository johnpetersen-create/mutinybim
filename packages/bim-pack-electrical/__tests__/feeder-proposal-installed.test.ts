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
  it("withholds the balanced proposal when one phase already carries more than its rating", () => {
    const b = referenceDistribution();
    // 5,400 VA on 208Y/120 V gives 14.99 A balanced. Two 1,500 VA loads
    // on phase B instead put 25 A on that leg alone (NEC 215.2, 215.3).
    for (const [slot, va] of [[1, 1200], [3, 1500], [5, 1200], [9, 1500]] as const) {
      const id = "load-" + slot;
      b.place(id, "receptacle", { voltage: 120, load_va: va });
      b.ok({ type: "create_service_link", linkId: "branch-" + slot, sourceId: "l1", positions: [slot], members: [{ elementId: id }] });
    }
    const out = propose(b.head, "L1");
    expect(out.refused).toContain("phase B");
    expect(out.refused).toContain("25 A");
    expect(out.entry).toBeUndefined();
    // T1's secondary currents do not describe its 480 V primary.
    expect(propose(b.head, "T1")).toMatchObject({ entry: expect.any(Object), issues: expect.arrayContaining([expect.stringContaining("Check each phase")]) });
    // Same total, 1,800 VA per leg, exactly 15 A.
    for (const [slot, va] of [[1, 1800], [3, 900], [5, 1800], [9, 900]] as const) {
      b.ok({ type: "set_parameters", id: "load-" + slot, scope: "instance", values: { load_va: va } });
    }
    expect(propose(b.head, "L1")).toMatchObject({ entry: { ratingA: 15 } });
  });

  it("counts continuous load on its own phase even when the connected current fits", () => {
    const b = referenceDistribution();
    // 13 A connected on phase C, 16.25 A at 125%. Even with 1,200 VA
    // on each other leg, balanced sizing calls for only a 15 A breaker.
    for (const [slot, va] of [[1, 1200], [3, 1200], [5, 1560]] as const) {
      const id = "load-" + slot;
      b.place(id, slot === 5 ? "light" : "receptacle", { voltage: 120, load_va: va });
      b.ok({ type: "create_service_link", linkId: "branch-" + slot, sourceId: "l1", positions: [slot], members: [{ elementId: id }] });
    }
    expect(propose(b.head, "L1")).toMatchObject({ refused: expect.stringContaining("16.25 A on phase C") });
  });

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
    expect(out.issues).toContainEqual(expect.stringContaining("Check each phase"));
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
