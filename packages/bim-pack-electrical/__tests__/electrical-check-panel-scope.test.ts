/**
 * @jest-environment node
 *
 * electrical.check takes `panel`: that panel and everything it feeds. Before,
 * the input was accepted and ignored, so every call returned the whole model.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { ELECTRICAL_SCRIPT_READS } from "@permitzip/bim-pack-electrical";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

type CheckOut = { items: { says: string; elementIds: string[] }[]; scope?: { panel: string; nodes: string[] }; refused?: string };
const check = (model: ModelState, input: unknown) => ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.check")!.run(model, input) as CheckOut;

/** H1 has a circuit with no load; L1 (below T1) has one too; a load on no circuit; a device naming a missing connection type on L1. */
function model(): ModelState {
  const b = referenceDistribution();
  b.place("h-x", "receptacle", { voltage: 277 }, "HX-1");
  b.ok({ type: "create_service_link", linkId: "c-hx", sourceId: "h1", positions: [1], members: [{ elementId: "h-x" }] });
  b.place("l-x", "receptacle", { voltage: 120 }, "LX-1");
  b.ok({ type: "create_service_link", linkId: "c-lx", sourceId: "l1", positions: [1], members: [{ elementId: "l-x" }] });
  b.place("l-y", "receptacle", { voltage: 120, load_va: 180, connection_type: "E.99" }, "LY-1");
  b.ok({ type: "create_service_link", linkId: "c-ly", sourceId: "l1", positions: [3], members: [{ elementId: "l-y" }] });
  b.place("lonely", "receptacle", { voltage: 120, load_va: 180 }, "R-LONELY");
  return b.head;
}

describe("electrical.check scoped by panel", () => {
  it("with no panel, checks the whole model", () => {
    const all = check(model(), { nec_edition: "2023" });
    expect(all.scope).toBeUndefined();
    expect(all.items.some((i) => i.says.startsWith("HX-1"))).toBe(true);
    expect(all.items.some((i) => i.says.startsWith("LX-1"))).toBe(true);
    expect(all.items.some((i) => /on no circuit/.test(i.says))).toBe(true);
  });

  it("panel T1 checks T1 and L1 only: not H1's findings, not loads on no circuit", () => {
    const m = model();
    const scoped = check(m, { panel: "T1", nec_edition: "2023" });
    expect(scoped.scope).toEqual({ panel: "T1", nodes: ["T1", "L1"] });
    expect(scoped.items.some((i) => i.says.startsWith("LX-1"))).toBe(true);
    expect(scoped.items.some((i) => i.says.startsWith("HX-1"))).toBe(false);
    expect(scoped.items.some((i) => /on no circuit/.test(i.says))).toBe(false);
    expect(scoped.items.some((i) => /connection type E\.99/.test(i.says))).toBe(true);
    expect(scoped.items.length).toBeLessThan(check(m, { nec_edition: "2023" }).items.length);
  });

  it("panel H1 leaves out L1's missing connection type", () => {
    const scoped = check(model(), { panel: "H1", nec_edition: "2023" });
    expect(scoped.scope?.nodes).toEqual(["H1"]);
    expect(scoped.items.some((i) => i.says.startsWith("HX-1"))).toBe(true);
    expect(scoped.items.some((i) => /E\.99/.test(i.says))).toBe(false);
  });

  it("an unknown panel is refused in words", () => {
    expect(check(model(), { panel: "NOPE", nec_edition: "2023" }).refused).toMatch(/^No panel "NOPE"/);
  });
});
