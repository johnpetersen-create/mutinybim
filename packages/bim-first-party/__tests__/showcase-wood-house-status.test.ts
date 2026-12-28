/**
 * @jest-environment node
 *
 * Showcase S-639: the status and takeoff of S-613's house. The sheet prints
 * clean, and each row says what the set that owns it says.
 */
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { LUMBER_ORDER_IDS } from "../src/seed/showcase-lumber-order";
import { HOUSE_IDS as OTHER } from "../src/seed/showcase-residential-house";
import { RESIDENTIAL_DESIGN_IDS as HOUSE } from "../src/seed/showcase-residential-design";
import { WOOD_HOUSE_STATUS_SHEET_S639 } from "../src/seed/showcase-wood-house-status";
import { sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { connectorSetOf, gravityTransferOf, houseSetsOf, lateralSystemOf, lumberOrderOf, woodHouseStatus, woodTakeoffOf } from "@permitzip/bim-pack-structural";

const model = createShowcaseDemoModel("showcase-s639");
const inPack = <T>(f: () => T): T => withModelStatePacks(model, f);
const e = model.elements;
const sets = inPack(() => houseSetsOf(e, e[LUMBER_ORDER_IDS.order]!));

describe("Showcase S-639", () => {
  it("prints clean", () => {
    expect(inPack(() => sheetProof(model, WOOD_HOUSE_STATUS_SHEET_S639).findings)).toEqual([]);
  });
  it("takes its house from the lumber order", () => {
    expect([...sets].sort()).toEqual([...HOUSE.wallFraming, HOUSE.floorFraming].sort());
  });
  it("agrees with the sets it reads", () => {
    const s = inPack(() => woodHouseStatus(e, sets));
    const row = (stage: string, id: string) => s.rows.find((r) => r.stage === stage && r.id === id)!;
    const g = inPack(() => gravityTransferOf(e, e[HOUSE.transfer]!)!), l = inPack(() => lateralSystemOf(e, e[HOUSE.lateral]!)!), c = inPack(() => connectorSetOf(e, e[HOUSE.connectors]!)!);
    expect(row("gravity", HOUSE.transfer).state === "pass").toBe(g.complete && g.review.state === "current" && g.findings.every((f) => f.severity === "info"));
    expect(row("lateral", HOUSE.lateral).state === "fail").toBe(l.capacity.some((x) => x.status === "over"));
    expect(row("connections", HOUSE.connectors).state === "fail").toBe(c.connections.some((x) => x.overall === "over"));
    expect(row("lumber", LUMBER_ORDER_IDS.order).state).toBe("pass");
    expect(s.rows.every((r) => r.reasons.length > 0)).toBe(true);
  });
  it("fails the house whose framing is cut past the limit", () => {
    const s = inPack(() => woodHouseStatus(e, houseSetsOf(e, e[OTHER.fireBlocking]!)));
    const services = s.rows.find((r) => r.stage === "services")!;
    expect([s.state, services.state]).toEqual(["fail", "fail"]);
    expect(services.reasons[0]).toMatch(/^Cuts past the limit: .*s615-floor-framing/);
    expect(s.rows.find((r) => r.stage === "lumber")!.state).toBe("not_started");
  });
  it("counts what the lumber order and the connector set count", () => {
    const t = inPack(() => woodTakeoffOf(e, sets));
    const order = inPack(() => lumberOrderOf(e, e[LUMBER_ORDER_IDS.order]!)!);
    const total = (g: string) => t.lines.filter((l) => l.group === g).reduce((n, l) => n + l.quantity, 0);
    expect(total("lumber")).toBeCloseTo(order.groups.reduce((n, g) => n + g.orderedBoardFeet!, 0), 6);
    const c = inPack(() => connectorSetOf(e, e[HOUSE.connectors]!)!);
    // S-626's own set checks these hold-downs another way: they are still ten hold-downs.
    expect(inPack(() => connectorSetOf(e, e["s626-connectors"]!)!).connections[0]!.points.map((p) => p.id)).toEqual(c.connections.find((x) => x.id === "HD1")!.points.map((p) => p.id));
    expect(total("connectors")).toBe(c.connections.filter((x) => x.product).reduce((n, x) => n + x.points.length, 0));
    expect(t.lines.every((l) => l.quantity > 0)).toBe(true);
  });
});
