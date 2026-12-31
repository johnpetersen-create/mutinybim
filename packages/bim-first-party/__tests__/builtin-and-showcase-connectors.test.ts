/**
 * @jest-environment node
 *
 * CI gate: every built-in starter part (offered and superseded, across all
 * first-party add-ons) and every showcase part must pass `partTypeImportReport`
 * with zero connector problems (valid `endType`, known system, and connectors
 * sitting cleanly on an outer face of the part's body pointing out).
 */
import { supersededElectricalStarterTypes } from "@permitzip/bim-pack-electrical";
import { builtinPartType, builtinPartTypes, partTypeImportReport, supersededBuiltinPartTypes } from "@permitzip/bim-kernel";
import { SHOWCASE_PART_TYPES } from "../src/seed/showcase-parts";

function reportSummary(entries: ReadonlyArray<{ readonly id: string; readonly definition: Parameters<typeof partTypeImportReport>[0] }>) {
  const bad: Array<{ id: string; problems: string[] }> = [];
  for (const entry of entries) {
    const report = partTypeImportReport(entry.definition);
    if (report.problems.length > 0) {
      bad.push({
        id: entry.id,
        problems: report.problems.map((p) => `${p.connectorLabel} (${p.check}): ${p.message}`),
      });
    }
  }
  return bad;
}

describe("built-in and showcase part connector hygiene", () => {
  it("every offered built-in part type has zero partTypeImportReport problems", () => {
    const offered = builtinPartTypes();
    expect(offered.length).toBeGreaterThanOrEqual(90);
    expect(reportSummary(offered)).toEqual([]);
  });

  it("keeps every earlier part version readable but offers only the current versions across all add-ons", () => {
    const offered = builtinPartTypes().map((t) => t.id);
    const superseded = supersededBuiltinPartTypes().map((t) => t.id);
    expect(superseded).toEqual([
      ...supersededElectricalStarterTypes("v").map((t) => t.id),
      "builtin:equipment-connection-1p-orbit-industries-4sdb-mko-1p@1",
      "builtin:equipment-connection-2p-orbit-industries-4sdb-mko-2p@1",
      "builtin:equipment-connection-3p-orbit-industries-4sdb-mko-3p@1",
      "builtin:transformer-45kva-square-d-exn45t3h@1",
      "builtin:transformer-75kva-square-d-exn75t3h@1",
      "builtin:transformer-112_5kva-square-d-exn112t3h@1",
      "builtin:meter-stack-4gang-208-square-d-ezm314125@1",
      "builtin:meter-stack-6gang-208-square-d-ezm316125@1",
      "builtin:ats-400-480-asco-j03atsb30400ng0c@1",
      "builtin:generator-150kw-480-cummins-c150d6d-b943-2-480-v-diesel@1",
      "builtin:generator-150kw-480-cummins-rs150-c150n6-480-v-natural-gas@1",
      "builtin:generator-150kw-480-cummins-c150d6d-a061t474-240-v-diesel@1",
      "builtin:duplex-receptacle-leviton-5362-sw@1",
      "builtin:switch-single-pole-leviton-1221-2w@1",
      "builtin:switch-three-way-leviton-1223-2w@1",
      "builtin:switch-four-way-leviton-1224-2w@1",
      "builtin:switch-dimmer-leviton-ip710-dl@1",
      "builtin:quad-receptacle-leviton-21254-w@1",
      "builtin:gfci-receptacle-leviton-gftr2-w@1",
      "builtin:controlled-receptacle-leviton-5362-1pw@1",
      "builtin:countertop-receptacle-leviton-gftr2-w@1",
      "builtin:receptacle-nema-6-20r-leviton-5462-w@1",
      "builtin:receptacle-twist-lock-leviton-2320@1",
      "builtin:hardwired-connection-orbit-industries-4sdb-mko-2p@1",
      "builtin:plumbing-wc-flush-tank-kohler-k-3999@1",
      "builtin:plumbing-floor-drain-zurn-z415b-nh@1",
      "builtin:overflow-downspout-nozzle@1",
      "builtin:rtu-5-ton@1",
      "builtin:rtu-5-ton@2",
      "builtin:vav-8@1",
      "builtin:rtu-5-ton-carrier-48fcda06-5-ton-gas-heat@1",
      "builtin:rtu-5-ton-carrier-50fc-a06-5-ton-cooling-only@1",
    ]);
    expect(offered).toContain("builtin:plumbing-wc-flush-tank-kohler-k-3999@2");
    expect(offered).toContain("builtin:overflow-downspout-nozzle@2");
    for (const id of superseded) expect(offered).not.toContain(id);
    for (const id of superseded) expect(builtinPartType(id)?.id).toBe(id);
  });

  it("every superseded built-in part type has zero partTypeImportReport problems", () => {
    const superseded = supersededBuiltinPartTypes();
    expect(superseded.length).toBeGreaterThanOrEqual(3);
    expect(reportSummary(superseded)).toEqual([]);
  });

  it("every showcase part type has zero partTypeImportReport problems", () => {
    expect(SHOWCASE_PART_TYPES.length).toBeGreaterThanOrEqual(17);
    expect(reportSummary(SHOWCASE_PART_TYPES)).toEqual([]);
  });
});
