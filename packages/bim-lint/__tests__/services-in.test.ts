// SPDX-License-Identifier: Apache-2.0
import {
  builtinPartType,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  elementShape,
  SERVICES_IN_DEFAULT_MARGIN_MM,
  SERVICES_IN_NOTE,
  ServicesInZoneError,
  servicesInZone,
} from "@permitzip/bim-lint";

installFirstPartyAddOns();

const FT = 304.8;
const IN = 25.4;
const PANEL = builtinPartType("builtin:panelboard-225@1")!;
const DIMMER = builtinPartType("builtin:switch-dimmer@1")!;

function apply(model: ModelState, ...commands: Command[]): ModelState {
  return withUpgradePolicy(
    () => true,
    () => {
      let current = model;
      for (const cmd of commands) {
        const res = executeCommand(current, cmd);
        if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
        current = { ...res.model, revision: (current.revision + 1) as Revision };
      }
      return current;
    },
  );
}

function emptyModel(): ModelState {
  return { modelId: "lint-services-in", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function buildWallScene(): ModelState {
  return apply(
    emptyModel(),
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 10 * FT },
    {
      type: "create_element",
      elementId: "wall-1",
      levelId: "L1",
      kind: "wall",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } },
      size: { thicknessMm: 8 * IN, heightMm: 10 * FT },
    },
    // 1 in. copper cold water pipe running along y through the wall at x = 5 ft, z = 4 ft
    {
      type: "route_run",
      idPrefix: "pipe",
      levelId: "L1",
      domain: "pipe",
      system: { id: "sys-dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
      size: { shape: "pipe", nominalMm: 25, material: "copper" },
      elevationMm: 4 * FT,
      points: [
        { x: 5 * FT, y: -3 * FT },
        { x: 5 * FT, y: 3 * FT },
      ],
    },
    // 6 in. round duct parallel to wall, 3 in. off its left (north, +y) face: centre at y = 4 in + 3 in + 3 in = 10 in
    {
      type: "route_run",
      idPrefix: "duct",
      levelId: "L1",
      domain: "duct",
      system: { id: "sys-sa", kind: "supply_air", name: "Supply air" },
      size: { shape: "round", diameter: 6 * IN },
      elevationMm: 4 * FT,
      points: [
        { x: 8 * FT, y: 10 * IN },
        { x: 14 * FT, y: 10 * IN },
      ],
    },
    // Panel LP-1 and a switch device inside the wall at x = 16 ft, y = 0, z = 4 ft
    {
      type: "place_part",
      partId: "lp-1",
      typeId: PANEL.id,
      partType: PANEL.definition,
      levelId: "L1",
      position: { x: 30 * FT, y: 10 * FT },
      mark: "LP-1",
    },
    {
      type: "place_part",
      partId: "sw-1",
      typeId: DIMMER.id,
      partType: DIMMER.definition,
      levelId: "L1",
      position: { x: 16 * FT, y: 0 },
      offsetMm: 4 * FT,
      mark: "SD-1",
    },
    {
      type: "create_service_link",
      linkId: "ckt-3",
      sourceId: "lp-1",
      positions: [3],
      electrical: { ratingA: 20 },
      description: "Lighting",
      members: [{ elementId: "sw-1" }],
    },
  );
}

describe("servicesInZone (@permitzip/bim-lint shared primitive)", () => {
  it("finds a pipe through a wall, excludes a duct outside margin, and reports circuit/panel without claiming de-energized", () => {
    const model = buildWallScene();
    const res = servicesInZone(model, { wall: "wall-1", face: "left" });

    expect(res.marginMm).toBe(SERVICES_IN_DEFAULT_MARGIN_MM);
    expect(res.note).toBe(SERVICES_IN_NOTE);
    expect(res.note).toMatch(/may be live/i);
    expect(res.note).toMatch(/never says one is off/i);

    const byId = new Map(res.items.map((item) => [item.id, item]));
    expect(byId.has("pipe-s1")).toBe(true);
    expect(byId.has("sw-1")).toBe(true);
    // Duct is 3 in. off the left face, outside default 1 in. margin
    expect(byId.has("duct-s1")).toBe(false);

    const pipe = byId.get("pipe-s1")!;
    expect(pipe.kind).toBe("pipe");
    expect(pipe.carries).toBe("Domestic cold water");
    expect(pipe.depthFromFaceMm).toBe(0);
    expect(pipe.gapMm).toBe(0);
    // Pipe crosses the 8 in. wall along y at x = 5 ft, y = 0, z = 4 ft
    expect(pipe.atMm.x).toBeCloseTo(5 * FT, 1);
    expect(pipe.atMm.y).toBeCloseTo(0, 1);
    expect(pipe.atMm.z).toBeCloseTo(4 * FT, 1);
    expect(pipe.endpointsMm).toBeDefined();
    expect(pipe.endpointsMm![0].y).toBeCloseTo(-4 * IN, 1);
    expect(pipe.endpointsMm![1].y).toBeCloseTo(4 * IN, 1);

    const sw = byId.get("sw-1")!;
    expect(sw.atMm.x).toBeCloseTo(16 * FT, 1);
    expect(Math.abs(sw.atMm.y)).toBeLessThan(20);
    expect(sw.endpointsMm).toBeUndefined();
    expect(sw.circuits).toEqual([
      expect.objectContaining({
        linkId: "ckt-3",
        panel: "LP-1",
        panelId: "lp-1",
        circuit: "LP-1-3",
        positions: [3],
      }),
    ]);
  });

  it("includes a duct just outside the wall face once marginMm or behindMm reaches it", () => {
    const model = buildWallScene();
    // 3 in. = 76.2 mm gap from left face
    const justShort = servicesInZone(model, { wall: "wall-1", face: "left", marginMm: 70 });
    expect(justShort.items.map((i) => i.id)).not.toContain("duct-s1");

    const withinMargin = servicesInZone(model, { wall: "wall-1", face: "left", marginMm: 80 });
    const ductViaMargin = withinMargin.items.find((i) => i.id === "duct-s1");
    expect(ductViaMargin).toBeDefined();
    expect(ductViaMargin!.gapMm).toBeCloseTo(76.2, 0);

    // Reading from right face with behindMm reaches past the left (far) face into the duct
    const viaBehind = servicesInZone(model, { wall: "wall-1", face: "right", behindMm: 4 * IN, marginMm: 0 });
    const ductViaBehind = viaBehind.items.find((i) => i.id === "duct-s1");
    expect(ductViaBehind).toBeDefined();
    expect(ductViaBehind!.gapMm).toBe(0);
    // Wall thickness is 8 in. + 3 in. clear gap = 11 in. (~279.4 mm) from right face
    expect(ductViaBehind!.depthFromFaceMm).toBeCloseTo(11 * IN, 0);
  });

  it("filters by wall face region and supports an empty 3D box returning items: []", () => {
    const model = buildWallScene();
    const pipeOnly = servicesInZone(model, {
      wall: "wall-1",
      face: "left",
      region: { fromMm: 3 * FT, toMm: 7 * FT, bottomMm: 2 * FT, topMm: 6 * FT },
    });
    expect(pipeOnly.items.map((i) => i.id)).toEqual(["pipe-s1"]);

    const emptyBox = servicesInZone(model, {
      box: { min: { x: 40 * FT, y: 40 * FT, z: 0 }, max: { x: 45 * FT, y: 45 * FT, z: 5 * FT } },
    });
    expect(emptyBox.items).toEqual([]);
    expect(emptyBox.zone.kind).toBe("box");
    expect(emptyBox.notChecked).toEqual([]);
  });

  it("reads floor slabs, floor openings, and ceiling plenums", () => {
    const model = apply(
      emptyModel(),
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 10 * FT },
      {
        type: "create_element",
        elementId: "slab-2",
        levelId: "L2",
        kind: "slab",
        placement: {
          kind: "area",
          outline: [
            { x: 0, y: 0 },
            { x: 20 * FT, y: 0 },
            { x: 20 * FT, y: 20 * FT },
            { x: 0, y: 20 * FT },
          ],
          holes: [
            [
              { x: 4 * FT, y: 4 * FT },
              { x: 6 * FT, y: 4 * FT },
              { x: 6 * FT, y: 6 * FT },
              { x: 4 * FT, y: 6 * FT },
            ],
          ],
        },
        size: { thicknessMm: 6 * IN },
      },
      {
        type: "create_ceiling",
        ceilings: [
          {
            ceilingId: "ceil-1",
            levelId: "L1",
            heightMm: 8 * FT,
            outline: [
              { x: 8 * FT, y: 8 * FT },
              { x: 16 * FT, y: 8 * FT },
              { x: 16 * FT, y: 16 * FT },
              { x: 8 * FT, y: 16 * FT },
            ],
          },
        ],
      },
      // Vertical riser through the slab opening at (5 ft, 5 ft)
      {
        type: "route_run",
        idPrefix: "riser",
        levelId: "L1",
        domain: "pipe",
        system: { id: "sys-dcw", kind: "domestic_cold_water", name: "Cold water" },
        size: { shape: "pipe", nominalMm: 50, material: "copper" },
        elevationMm: 0,
        points: [
          { x: 5 * FT, y: 5 * FT, elevationMm: 0 },
          { x: 5 * FT, y: 5 * FT, elevationMm: 12 * FT },
        ],
      },
      // Plenum duct running above the ceiling at z = 9 ft (below L2 slab underside at 9 ft 6 in)
      {
        type: "route_run",
        idPrefix: "plenum",
        levelId: "L1",
        domain: "duct",
        system: { id: "sys-sa", kind: "supply_air", name: "Supply air" },
        size: { shape: "round", diameter: 8 * IN },
        elevationMm: 9 * FT,
        points: [
          { x: 2 * FT, y: 12 * FT },
          { x: 18 * FT, y: 12 * FT },
        ],
      },
    );

    const floorOpening = servicesInZone(model, { floor: "slab-2", openingAt: { x: 5 * FT, y: 5 * FT }, marginMm: 0 });
    expect(floorOpening.zone.kind).toBe("floor_opening");
    expect(floorOpening.items.map((i) => i.id).sort()).toEqual(["riser-s1", "riser-s2"]);

    const ceilingPlenum = servicesInZone(model, { ceiling: "ceil-1", marginMm: 0 });
    expect(ceilingPlenum.zone.kind).toBe("ceiling");
    expect(ceilingPlenum.items.map((i) => i.id)).toEqual(["plenum-s1"]);
  });

  it("reports unreadable services in notChecked via injectable readShape", () => {
    const model = buildWallScene();
    const res = servicesInZone(
      model,
      { wall: "wall-1", region: { fromMm: 3 * FT, toMm: 7 * FT, bottomMm: 2 * FT, topMm: 6 * FT } },
      {
        readShape: (elements, el, levels, onUnread) => {
          if (el.id === "pipe-s1") throw new Error("corrupt profile");
          return elementShape(elements, el, levels, onUnread);
        },
      },
    );
    expect(res.items).toEqual([]);
    expect(res.notChecked).toEqual([
      { id: "pipe-s1", element: "run_segment", reason: expect.stringMatching(/corrupt profile/) },
    ]);
  });

  it("refuses missing hosts and negative margins cleanly with ServicesInZoneError", () => {
    const model = buildWallScene();
    expect(() => servicesInZone(model, { wall: "missing-wall" })).toThrow(ServicesInZoneError);
    expect(() => servicesInZone(model, { wall: "wall-1", marginMm: -5 })).toThrow(/margin can't be negative/);
    expect(() => servicesInZone(model, { wall: "wall-1", face: "top" as never })).toThrow(/face is "left" or "right"/);
    expect(() =>
      servicesInZone(model, {
        wall: "wall-1",
        region: { fromMm: 10 * FT, toMm: 5 * FT, bottomMm: 0, topMm: 8 * FT },
      }),
    ).toThrow(/region\.to must be past region\.from/);
  });
});
