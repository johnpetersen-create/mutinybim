/**
 * @jest-environment node
 *
 * Round 6 lane E: the Electrical add-on carries the trade. Its manifest is
 * the kernel's first-party Electrical manifest, it contributes every row the
 * kernel used to hold (commands, adapter, zones, fields, diagrams, symbols,
 * blocks, forms, presets, positions, demand rules, calcs, part types, agent
 * tools) and it passes the conformance suite. Before: the package held only
 * agent-tool declarations and contributed nothing.
 */
import { CALC_POINT, PREVIEW_CALC_POINT, SOURCE_SUPPLY_POINT, builtinCalcRegistry } from "@permitzip/bim-calc";
import { ELECTRICAL_ADDON, FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import {
  BLOCK_DEPENDENCY_POINT,
  BLOCK_HOP_POINT,
  COMMAND_POINT,
  DERIVED_ZONE_RULE_POINT,
  DIAGRAM_GRAPH_POINT,
  FIELD_PROVIDER_POINT,
  FIELD_RESOLVER_POINT,
  FORM_SCHEDULE_POINT,
  NETWORK_ADAPTER_POINT,
  PART_TYPE_POINT,
  POSITION_POLICY_POINT,
  SYMBOL_POINT,
  TAG_STYLE_PRESET_POINT,
  builtinPartType,
  builtinPartTypes,
  supersededBuiltinPartTypes,
} from "@permitzip/bim-kernel";
import { AGENT_TOOL_POINT, ELECTRICAL_MANIFEST, PACK_READ_POINT, installedFirstPartyPacks, type ExtensionPoint } from "@permitzip/bim-kernel/packs";
import { runPackConformance } from "@permitzip/bim-pack";
import { declaredPoint } from "@permitzip/bim-pack/runtime";
import { LOAD_SECTION_POINT, loadSectionRowProblems } from "@permitzip/bim-kernel";
import {
  DEMAND_RULE_SET_POINT,
  ELECTRICAL_AGENT_TOOLS,
  ELECTRICAL_CALCS,
  ELECTRICAL_CONTRIBUTIONS,
  ELECTRICAL_PACK,
  ELECTRICAL_POINTS,
  LINK_TYPE_CATALOG_POINT,
  PREVIEW_ELECTRICAL_CALCS,
  electricalStarterTypes,
  supersededElectricalStarterTypes,
} from "@permitzip/bim-pack-electrical";

function itemsAt(point: Pick<ExtensionPoint<unknown>, "id">): readonly unknown[] {
  return ELECTRICAL_PACK.contributions.filter((c) => c.pointId === point.id).flatMap((c) => c.items);
}

describe("c6e: the Electrical add-on's contents", () => {
  it("is the first-party Electrical pack every host installs, first in first-party order", () => {
    expect(ELECTRICAL_PACK.manifest).toEqual(ELECTRICAL_MANIFEST);
    expect(ELECTRICAL_ADDON).toBe(ELECTRICAL_PACK);
    expect(FIRST_PARTY_ADDONS[0]).toBe(ELECTRICAL_PACK);
    expect(installedFirstPartyPacks()[0]).toBe(ELECTRICAL_PACK);
    expect(ELECTRICAL_PACK.contributions).toEqual(ELECTRICAL_CONTRIBUTIONS);
  });

  it("contributes at every point the kernel's electrical rows used to fill", () => {
    const counts = Object.fromEntries(
      [COMMAND_POINT, NETWORK_ADAPTER_POINT, DERIVED_ZONE_RULE_POINT, LINK_TYPE_CATALOG_POINT, FIELD_PROVIDER_POINT, DIAGRAM_GRAPH_POINT, SYMBOL_POINT, BLOCK_HOP_POINT, BLOCK_DEPENDENCY_POINT, FORM_SCHEDULE_POINT, FIELD_RESOLVER_POINT, TAG_STYLE_PRESET_POINT, POSITION_POLICY_POINT, DEMAND_RULE_SET_POINT, CALC_POINT, PREVIEW_CALC_POINT, SOURCE_SUPPLY_POINT, PART_TYPE_POINT, AGENT_TOOL_POINT, PACK_READ_POINT].map((p) => [p.id, itemsAt(p).length]),
    );
    for (const [id, n] of Object.entries(counts)) expect({ id, contributes: n > 0 }).toEqual({ id, contributes: true });
    expect(itemsAt(COMMAND_POINT).map((c) => (c as { type: string }).type)).toEqual(["place_service_layout", "copy_wall_face_device_with_branch"]);
    expect(itemsAt(DIAGRAM_GRAPH_POINT).map((d) => (d as { kind: string }).kind)).toEqual(["one_line", "electrical_riser", "controls_diagram"]);
    expect(itemsAt(CALC_POINT)).toEqual([...ELECTRICAL_CALCS]);
    expect(itemsAt(PREVIEW_CALC_POINT)).toEqual([...PREVIEW_ELECTRICAL_CALCS]);
    expect(itemsAt(AGENT_TOOL_POINT)).toEqual([...ELECTRICAL_AGENT_TOOLS]);
    expect(itemsAt(DEMAND_RULE_SET_POINT).map((r) => (r as { id: string }).id)).toEqual(expect.arrayContaining(["nec-2020", "nec-2023"]));
  });

  it("passes the conformance suite", () => {
    // Round 12: the kernel's load-section point is declared here until the coordinator lists it in KNOWN_POINTS (e12 notes).
    const loadSections = declaredPoint(LOAD_SECTION_POINT, (items) => loadSectionRowProblems(items));
    expect(runPackConformance(ELECTRICAL_PACK, { points: [...ELECTRICAL_POINTS, loadSections] })).toEqual({ ok: true, problems: [] });
  });

  it("serves its calcs from the calc registry, the preview only when asked for", () => {
    const listed = new Set(builtinCalcRegistry().list().map((c) => c.id));
    for (const calc of ELECTRICAL_CALCS) expect(listed.has(calc.info.id)).toBe(true);
    for (const calc of PREVIEW_ELECTRICAL_CALCS) {
      expect(builtinCalcRegistry().get(calc.info.id)).toBeNull();
      expect(builtinCalcRegistry({ preview: true }).get(calc.info.id)).toBe(calc);
    }
  });

  it("offers its starter part types right after the kernel's own, with the same ids, and keeps earlier versions readable", () => {
    const offered = builtinPartTypes().map((t) => t.id);
    const starters = electricalStarterTypes("v").map((t) => t.id);
    const at = offered.indexOf(starters[0] as string);
    expect(at).toBeGreaterThan(0);
    expect(offered.slice(at, at + starters.length)).toEqual(starters);
    // The kernel's own rows come first (the four starter electrical fixtures/panels); mechanical and plumbing starter types now ship from their own add-ons.
    expect(offered.slice(0, at)).toEqual([
      "builtin:duplex-receptacle@1",
      "builtin:junction-box-4sq@1",
      "builtin:panelboard-225@1",
      "builtin:troffer-2x4-led@1",
    ]);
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
      "builtin:rtu-5-ton@1",
      "builtin:rtu-5-ton@2",
      "builtin:vav-8@1",
      "builtin:rtu-5-ton-carrier-48fcda06-5-ton-gas-heat@1",
      "builtin:rtu-5-ton-carrier-50fc-a06-5-ton-cooling-only@1",
    ]);
    expect(offered).toContain("builtin:plumbing-wc-flush-tank-kohler-k-3999@2");
    for (const id of superseded) expect(offered).not.toContain(id);
    for (const id of [...starters, ...superseded]) expect(builtinPartType(id)?.id).toBe(id);
  });
});
