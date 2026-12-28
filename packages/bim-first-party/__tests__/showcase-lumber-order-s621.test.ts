/**
 * @jest-environment node
 *
 * Showcase S-621: a lumber order for S-613's house. The sheet prints clean and
 * every piece of the framing is in it.
 */
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { RESIDENTIAL_DESIGN_GROUP } from "../src/seed/showcase-residential-design";
import { LUMBER_ORDER_GROUP, LUMBER_ORDER_IDS as IDS, LUMBER_ORDER_SHEET_S621 } from "../src/seed/showcase-lumber-order";
import { playCopy, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { lumberOrderOf } from "@permitzip/bim-pack-structural";

const model = guestStudy("showcase-s621", RESIDENTIAL_DESIGN_GROUP, LUMBER_ORDER_GROUP);
const inPack = <T>(f: () => T): T => withModelStatePacks(model, f);

describe("Showcase S-621", () => {
  it("prints clean", () => {
    expect(inPack(() => sheetProof(model, LUMBER_ORDER_SHEET_S621).findings)).toEqual([]);
  });
  it("orders every piece, walls, floor and fire blocks", () => {
    const r = inPack(() => lumberOrderOf(model.elements, model.elements[IDS.order]!)!);
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r.count.leftOut).toBe(0);
    expect(r.count.whole + r.count.joined).toBe(r.count.framing);
    const roles = r.groups.flatMap((g) => g.pieces.map((p) => p.role));
    for (const role of ["fire_block", "joist"]) expect(roles).toContain(role);
    for (const g of r.groups) expect(g.boundMm).toBeLessThanOrEqual(g.boughtMm + 1e-3);
  });
  it("gives a guest none of it", () => {
    const guest = inPack(() => playCopy(model, GUEST_STUDY)).model.elements;
    expect(JSON.stringify(guest[IDS.order] ?? null)).not.toMatch(/Synthetic|stockIn|grade/);
  });
});
