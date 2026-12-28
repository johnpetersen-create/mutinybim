/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checks, kitDeclarations, searchReference, type DockLevellerFixture, type ScriptContext } from "../src";
import example from "../examples/check-dock-leveller";

const fixture: DockLevellerFixture = {
  liftDeg: 12, springNmRad: [1100,1130], pivotMu: [.1,.2], lipWeightN: [400,404],
  camThroughDeg: 16, anchorChartEnd: 2, footLimitN: 700, deckSeatLimitN: 910,
  lipSeatLimitN: 230, camLimitN: 550, depth: 6,
};
it("finds and replays a bound support-transfer receipt", async () => {
  expect(searchReference("checks.dockLeveller", 3).map(x => x.name)).toContain("checks.dockLeveller");
  expect(kitDeclarations()).toContain("export interface DockLevellerFixture");
  const good = await checks.dockLeveller(fixture);
  expect(good.verdict).toBe("met");
  expect(await checks.dockLeveller(fixture, { receipt: JSON.parse(JSON.stringify(good.receipt)) })).toEqual(good);
  expect(await checks.dockLeveller({ ...fixture, lipSeatLimitN: 155 }, { receipt: good.receipt })).toMatchObject({ receipt: null, verdict: "rejected" });
  expect(await checks.dockLeveller({ ...fixture, lipSeatLimitN: 155 })).toMatchObject({ verdict: "short" });
});
it("binds the declaration and receipt before asynchronous replay", async () => {
  const requested = { ...fixture };
  const good = await checks.dockLeveller(requested);
  const wire = JSON.parse(JSON.stringify(good.receipt));
  const pending = checks.dockLeveller(requested, { receipt: wire });
  requested.lipSeatLimitN = 155;
  wire.fixture.lipSeatLimitN = 155;
  const result = await pending;
  expect(result.verdict).toBe("met");
  expect(result.receipt).toEqual(good.receipt);
  expect(result.receipt).not.toBe(wire);
  const stale = checks.dockLeveller(requested, { receipt: good.receipt });
  requested.lipSeatLimitN = fixture.lipSeatLimitN;
  expect(await stale).toMatchObject({ receipt: null, verdict: "rejected" });
});
it("does not solve with malformed replay or getter", async () => {
  const good = await checks.dockLeveller(fixture);
  const read = jest.fn(() => good.receipt);
  for (const replay of [{ get receipt() { return read(); } }, Object.create({ receipt: good.receipt }) as { receipt: unknown },
    { receipt: undefined }, { receipt: null }, { receipt: {} }, {} as never, null as never]) {
    expect(await checks.dockLeveller(fixture, replay)).toMatchObject({ receipt: null, verdict: "rejected" });
  }
  expect(read).not.toHaveBeenCalled();
  expect(await checks.dockLeveller({ ...fixture, depth: 6.5 })).toMatchObject({ receipt: null, verdict: "rejected" });
});
it("runs the authored example and records the same support-transfer findings for G-478", async () => {
  const report = jest.fn();
  await example.runWith({ report } as unknown as ScriptContext, {});
  expect(report.mock.calls).toEqual([
    ["Both seats", { verdict: "met", reason: null }],
    ["Lip limit", { verdict: "short", reason: "lip seat load N" }],
    ["Cam ends", { verdict: "not proven", reason: "guard: cam profile ends °" }],
  ]);
  const target = join(__dirname, "../../bim-first-party/src/seed/showcase-dock-leveller.recorded.ts");
  const recorded = `// SPDX-License-Identifier: Apache-2.0\n// Recorded from check-dock-leveller by dock-leveller.test.ts. Do not edit by hand.\nexport const SHOWCASE_DOCK_LEVELLER = ${JSON.stringify(report.mock.calls, null, 2)} as const;\n`;
  if (process.env.UPDATE_GOLDEN === "1") writeFileSync(target, recorded);
  expect(readFileSync(target, "utf8").replace(/\r\n/g, "\n")).toBe(recorded);
});
