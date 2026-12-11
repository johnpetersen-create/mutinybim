/**
 * @jest-environment node
 *
 * Regression coverage for:
 * - #842: Service-to-service physical overlaps within `tolerance_in` classify as `clash-hard` / `clash-self`
 *   (not `clash-soft` "touches"), while flush contacts and service-vs-structure overlaps within `tolerance_in`
 *   stay `clash-soft` with honest overlap depth and `overlap + clearance` hints.
 * - #844: `open-part-connector` fires in `ruleset: "issue"` (not `default` / `coordination`) and honors
 *   `connectorDispositions`.
 */
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { FT, IN, Model, RETURN, ROOF_ELEVATION, SUPPLY, config, engineFor, linkedBuilding } from "./fixtures";

describe("#842 service-to-service clash classification & honest overlap wording", () => {
  it("flags a 0.3 in service-to-service overlap (within 0.5 in tolerance) as clash-hard, not clash-soft", () => {
    const m = new Model();
    // Supply 20x12 at z=9 ft -> bottom at 9 ft - 6 in.
    m.duct("sa", SUPPLY, [[10, 10], [50, 10]], 9);
    // Return 20x12 whose top is 0.3 in above supply bottom -> 0.3 in physical overlap.
    m.duct("ra", RETURN, [[30, 0], [30, 30]], 9 - (12 * IN - 0.3 * IN) / FT);

    const findings = engineFor(m.head, []).check({ config: config() });
    const hard = findings.filter((f) => f.rule === "clash-hard");
    const soft = findings.filter((f) => f.rule === "clash-soft");

    expect(hard).toHaveLength(1);
    expect(hard[0]?.severity).toBe("error");
    expect(hard[0]?.message).toMatch(/passes 0\.3" into/);
    expect(soft).toHaveLength(0);
  });

  it("flags a 0.3 in same-system overlap as clash-self", () => {
    const m = new Model();
    m.duct("sa-a", SUPPLY, [[10, 10], [50, 10]], 9);
    m.duct("sa-b", SUPPLY, [[30, 0], [30, 30]], 9 - (12 * IN - 0.3 * IN) / FT);

    const findings = engineFor(m.head, []).check({ config: config() });
    const self = findings.filter((f) => f.rule === "clash-self");
    const soft = findings.filter((f) => f.rule === "clash-soft");

    expect(self).toHaveLength(1);
    expect(self[0]?.severity).toBe("error");
    expect(self[0]?.message).toMatch(/crosses its own system.*0\.3" deep/);
    expect(soft).toHaveLength(0);
  });

  it("keeps flush tangent service-to-service contact (0 mm overlap) as clash-soft touches", () => {
    const m = new Model();
    m.duct("sa", SUPPLY, [[10, 10], [50, 10]], 9);
    // Exact 0 mm contact: supply bottom = 9 ft - 6 in, return top = 9 ft - 6 in.
    m.duct("ra", RETURN, [[30, 0], [30, 30]], 9 - (12 * IN) / FT);

    const findings = engineFor(m.head, []).check({ config: config() });
    expect(findings.filter((f) => f.rule === "clash-hard")).toHaveLength(0);
    const soft = findings.filter((f) => f.rule === "clash-soft");
    expect(soft).toHaveLength(1);
    expect(soft[0]?.message).toMatch(/touches/);
  });

  it("keeps a 0.3 in duct-vs-structure overlap as clash-soft with honest overlap depth and depth+clearance hint", () => {
    const m = new Model();
    // Linked ROOF slab spans [ROOF_ELEVATION - 1 ft, ROOF_ELEVATION].
    // Duct height 12 in centered so its top is 0.3 in into the slab underside.
    const ductCenterFt = (ROOF_ELEVATION - FT - 6 * IN + 0.3 * IN) / FT;
    m.duct("sa", SUPPLY, [[10, 10], [20, 10]], ductCenterFt);

    const findings = engineFor(m.head, [linkedBuilding({ beam: false })]).check({ config: config() });
    expect(findings.filter((f) => f.rule === "clash-hard")).toHaveLength(0);
    const soft = findings.filter((f) => f.rule === "clash-soft");
    expect(soft).toHaveLength(1);
    expect(soft[0]?.message).toMatch(/overlaps ROOF \(linked\) by 0\.3" \(clearance 0'-2"\)/);
    expect(soft[0]?.fix?.hint).toMatch(/0\.3" overlap \+ 0'-2" clearance/);
  });
});

describe("#844 open-part-connector lint rule", () => {
  it("runs only in ruleset: 'issue' and respects connectorDispositions", () => {
    const m = new Model();
    m.placeRtu("rtu-1", { x: 20 * FT, y: 20 * FT });

    const coord = engineFor(m.head, []).check({ config: config({ ruleset: "coordination" }) });
    const def = engineFor(m.head, []).check({ config: config({ ruleset: "default" }) });
    const issue = engineFor(m.head, []).check({ config: config({ ruleset: "issue" }) });

    expect(coord.filter((f) => f.rule === "open-part-connector")).toHaveLength(0);
    expect(def.filter((f) => f.rule === "open-part-connector")).toHaveLength(0);

    const openPart = issue.filter((f) => f.rule === "open-part-connector");
    expect(openPart).toHaveLength(1);
    expect(openPart[0]).toMatchObject({
      rule: "open-part-connector",
      severity: "warning",
      elementIds: ["rtu-1"],
      message: expect.stringMatching(/free connectors? .*supply.*return.*power/i),
    });

    // Mark all three ports intentionally open -> warning disappears.
    withUpgradePolicy(() => true, () => {
      m.ok({
        type: "set_parameters",
        id: "rtu-1",
        scope: "instance",
        connectorDispositions: {
          supply: { status: "future", reason: "phase 2 tenant fit-out" },
          return: { status: "open_as_designed", reason: "plenum return" },
          power: { status: "future", reason: "by electrical contractor" },
        },
      });
    });
    const afterDisposition = engineFor(m.head, []).check({ config: config({ ruleset: "issue" }) });
    expect(afterDisposition.filter((f) => f.rule === "open-part-connector")).toHaveLength(0);

    // Clear one disposition -> warning reappears for only that port.
    withUpgradePolicy(() => true, () => {
      m.ok({
        type: "set_parameters",
        id: "rtu-1",
        scope: "instance",
        connectorDispositions: { supply: null },
      });
    });
    const afterClear = engineFor(m.head, []).check({ config: config({ ruleset: "issue" }) });
    const reopened = afterClear.filter((f) => f.rule === "open-part-connector");
    expect(reopened).toHaveLength(1);
    expect(reopened[0]?.message).toMatch(/free connector supply \(duct\)/);
  });
});
