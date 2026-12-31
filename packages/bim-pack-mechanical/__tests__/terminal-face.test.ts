/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0

import {
  asElementId, canonicalJson, extractModelAnalyticalBoundaries, extractSpaceAnalyticalBoundaries,
  type PartInstance, type Vec2,
} from "@permitzip/bim-kernel";
import { DIFFUSER, K15Model } from "../../bim-kernel/__tests__/k15-fixtures";
import {
  compileRoomShellFromBoundaries, extractRoomShell, matchCeilingDiffuserFace, resolveAirTerminalFlow,
  type RoomShellResult,
} from "../src";
import { roomMeshRead } from "../src/airflow/room-mesh";

const room = (left: number): Vec2[] => [
  { x: left, y: -3000 }, { x: left + 4000, y: -3000 },
  { x: left + 4000, y: 1000 }, { x: left, y: 1000 },
];

function office(outline = room(10000), elevationMm = 3600) {
  const m = new K15Model();
  m.ok({ type: "create_level", levelId: "L2", name: "Second", elevationMm });
  m.ok({ type: "create_level", levelId: "L3", name: "Third", elevationMm: 7200 });
  m.ok({ type: "create_space", spaces: [
    { spaceId: "west", levelId: "L2", number: "201", name: "West", outline, ceilingHeightMm: 2700 },
    { spaceId: "east", levelId: "L2", number: "202", name: "East", outline: room(14000), ceilingHeightMm: 2700 },
  ] });
  m.ok({
    type: "place_part", partId: "sd", typeId: DIFFUSER.id, partType: DIFFUSER.definition,
    levelId: "L2", position: { x: 12000, y: -1000 }, offsetMm: 2700, rotationDeg: 45, mark: "SD",
  });
  const west = extractRoomShell(m.head, "west");
  const east = extractRoomShell(m.head, "east");
  if (!west.usable || !west.shell || !east.usable || !east.shell) throw new Error(canonicalJson([west.issues, east.issues]));
  const part = m.part("sd");
  const match = (patch?: Partial<PartInstance>, candidates: readonly RoomShellResult[] = [west, east]) =>
    matchCeilingDiffuserFace(patch ? { ...m.head.elements, sd: { ...part, ...patch } } : m.head.elements, "sd", candidates);
  return { m, match, west, east, shell: west.shell };
}

const hole = [
  { x: 10500, y: -2600 }, { x: 11500, y: -2600 }, { x: 11500, y: -1500 }, { x: 10500, y: -1500 },
];

function roofCase(kind: "empty" | "unstated" | "skylight" | "ceiling" | "cloud" | "soffit", { automatic = false, skylight = false, stripMm = 0 } = {}) {
  const m = new K15Model();
  const levelId = "lvl-1";
  const outline = room(10000);
  const hasCeiling = kind === "ceiling" || kind === "cloud" || kind === "soffit";
  const height = hasCeiling ? 2700 : 3600;
  m.ok({ type: "create_space", spaces: [
    { spaceId: "west", levelId, number: "101", name: "West", outline, ...(automatic ? {} : { ceilingHeightMm: height }) },
  ] });
  m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId,
    size: { thicknessMm: 200 }, placement: { kind: "area", outline, holes: [hole] },
    values: { "architecture.base_offset_mm": 3600, "thermal.r_value": 7 },
  });
  if (hasCeiling) {
    const panel = stripMm ? outline.map(p => ({ ...p, x: Math.max(p.x, 11500 - stripMm) })) : outline;
    m.ok({ type: "create_ceiling", ceilings: [
      { ceilingId: "clg", levelId, outline: panel, form: kind === "ceiling" ? "flat" : kind, heightMm: height },
    ] });
  }
  if (kind === "skylight" || skylight) {
    m.ok({ type: "place_part", partId: "sky", typeId: "sky-type", levelId,
      position: { x: 11000, y: -2050 }, offsetMm: 3500, rotationDeg: 0, mark: "SK-1",
      partType: {
        familyName: "Box", typeName: "Skylight", category: "generic",
        typeParams: [{ name: "shgc", label: "SHGC", kind: "number" }], typeValues: { shgc: 0.4 },
        instanceParams: [], connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [1200, 1200] }], tagFields: [],
        geometry: [{ kind: "box", center: [0, 0, 400], size: [1200, 1200, 800] }],
        source: { kind: "builtin", libraryVersion: "test" },
      },
    });
  }
  // The kernel counts a part centered in the opening as an unstated fill.
  // With just its edge over the cut, the opening stays empty or keeps its skylight.
  m.place("sd", DIFFUSER, stripMm ? 11750 : kind === "unstated" || hasCeiling ? 11000 : 11600, -2000, height, "SD");
  m.place("clear", DIFFUSER, 13000, -2000, height, "SD-2");
  return { m, shell: extractRoomShell(m.head, "west") };
}

describe("ceiling diffuser room ownership", () => {
  it("places the rotated underside in second-floor room meters and keeps the flow resolver's IDs", () => {
    const { m, match, shell } = office();
    const before = canonicalJson(m.head);
    const result = match();
    const flow = resolveAirTerminalFlow(m.head.elements, "sd").connectors[0]!;
    expect(result).toMatchObject({ status: "matched", face: {
      elementId: flow.elementId, connectorId: flow.connectorId, spaceId: "west",
      surfaceId: shell.surfaces.find(s => s.normal[2] > 0.99)!.id, normal: [0, 0, -1],
    } });
    if (result.status !== "matched") throw new Error("Expected a face");
    // Half a 24-inch square diagonal. The neck is 150 mm above this plane.
    const r = 0.3048 * Math.SQRT2;
    const expected = [[2, 2 - r], [2 - r, 2], [2, 2 + r], [2 + r, 2]];
    expect(result.face.verticesM).toHaveLength(4);
    result.face.verticesM.forEach(([x, y, z], i) => {
      expect(x).toBeCloseTo(expected[i]![0]!, 10);
      expect(y).toBeCloseTo(expected[i]![1]!, 10);
      expect(z).toBeCloseTo(2.7, 10);
    });
    expect(canonicalJson(m.head)).toBe(before);
  });

  it("ignores matching room text, coincident XY one story above and neck-only contact", () => {
    const { match, west, m } = office();
    expect(match({ position: { x: 16000, y: -1000 }, values: { room: "201" } }, [west])).toEqual({ status: "excluded" });
    expect(match({ levelId: m.el("L3").id })).toEqual({ status: "excluded" });
    expect(match({ offsetMm: 2550 })).toEqual({ status: "excluded" });
    expect(match({ offsetMm: 2698.9 }).status).toBe("excluded");
    expect(match({ offsetMm: 2699.1 }).status).toBe("matched");
    expect(match({ offsetMm: 2700.9 }).status).toBe("matched");
    expect(match({ offsetMm: 2701.1 }).status).toBe("excluded");
  });

  it.each([
    { level: 4010, sign: 1 },
    { level: 4020, sign: -1 },
  ])("keeps the inclusive 1 mm limit on a real panel at level $level mm", ({ level, sign }) => {
    const { m, match } = office(room(10000), level);
    m.ok({ type: "create_ceiling", ceilings: [
      { ceilingId: "panel", levelId: "L2", outline: room(10000), heightMm: 2700, form: "flat" },
    ] });
    const west = extractRoomShell(m.head, "west");
    expect(west.shell?.verticalBounds.solidCeilingIds).toEqual(["panel"]);
    expect(match({ offsetMm: 2700 + sign }, [west])).toMatchObject({ status: "matched", face: { spaceId: "west" } });
    expect(match({ offsetMm: 2700 + 1.001 * sign }, [west])).toEqual({ status: "excluded" });
  });

  it("blocks a straddling face even when its center is inside one room", () => {
    const { match, west } = office();
    const patch = { position: { x: 13900, y: -1000 } };
    expect(match(patch)).toMatchObject({ status: "blocked", issue: {
      code: "ambiguous_terminal_face", elementIds: ["sd", "west", "east"],
    } });
    expect(match(patch, [west]).status).toBe("blocked");
    expect(match({ position: { x: 14450, y: -1000 } })).toMatchObject({ status: "matched", face: { spaceId: "east" } });
  });

  it("detects a notch through an edge even when all four corners and the center are inside", () => {
    const outline = room(10000);
    outline.splice(3, 0, { x: 12200, y: 1000 }, { x: 12200, y: -1000 }, { x: 12100, y: -1000 }, { x: 12100, y: 1000 });
    const { match } = office(outline);
    expect(match({ rotationDeg: 0 })).toMatchObject({ status: "blocked", issue: { code: "ambiguous_terminal_face" } });
  });

  it("reports both overlapping owners instead of picking the first one", () => {
    const { m, match, west } = office();
    const space = m.el("west");
    if (space.kind !== "space") throw new Error("Expected a space");
    const copy = { ...space, id: asElementId("copy"), number: "203" };
    const duplicate = extractRoomShell({ ...m.head, elements: { ...m.head.elements, copy } }, "copy");
    expect(match(undefined, [duplicate, west])).toMatchObject({
      status: "blocked", issue: { code: "ambiguous_terminal_face", elementIds: ["sd", "copy", "west"] },
    });
  });

  it("uses the actual floor under the inward probe and the outward top normal", () => {
    const { match, west, shell } = office();
    const noFloor = shell.surfaces.filter(s => !s.category.startsWith("floor_"));
    expect(match(undefined, [{ ...west, shell: { ...shell, surfaces: noFloor } }])).toMatchObject({
      status: "blocked", issue: { code: "invalid_room_probe" },
    });
    const reversed = shell.surfaces.map(s => s.normal[2] > 0.99 ? { ...s, normal: [0, 0, -1] as const } : s);
    expect(match(undefined, [{ ...west, shell: { ...shell, surfaces: reversed } }])).toMatchObject({
      status: "blocked", issue: { code: "invalid_face_orientation" },
    });
  });

  it("refuses planned diffusers even when their placeholder placement would match", () => {
    const { match } = office();
    expect(match({ planned: {} })).toMatchObject({ status: "blocked", issue: { code: "unsupported_terminal" } });
    expect(match().status).toBe("matched");
  });

  it("refuses linked, demolished and unsupported supply types", () => {
    const { match } = office();
    const linkedCopy = { linkId: "link", globalId: "other", version: "1", fingerprint: "test" };
    expect(match({ provenance: { linkedCopy } }).status).toBe("blocked");
    expect(match({ phaseDemolished: "removal" }).status).toBe("blocked");
    expect(match({ typeId: asElementId("builtin:supply-diffuser-12@1") }).status).toBe("blocked");
  });

  it("does not treat a sloping top or an air boundary as a horizontal ceiling", () => {
    const { match, west, shell } = office();
    const top = shell.surfaces.find(s => s.normal[2] > 0.99)!;
    for (const changed of [
      { ...top, adjacency: { kind: "air_boundary" as const } },
      { ...top, boundaryOverride: "air_boundary" as const },
      // Slope along the diagonal perpendicular to the line from the first corner to the center.
      { ...top, normal: [0.1, -0.1, Math.sqrt(0.98)] as const },
    ]) {
      const surfaces = shell.surfaces.map(s => s === top ? changed : s);
      expect(match(undefined, [{ ...west, shell: { ...shell, surfaces } }])).toMatchObject({
        status: "blocked", issue: { code: "invalid_face_orientation" },
      });
    }
  });

  it("ignores duplicate room candidates but keeps distinct owners and unusable shells", () => {
    const { match, west, east } = office();
    expect(match(undefined, [west, west]).status).toBe("matched");
    expect(match(undefined, [])).toEqual({ status: "excluded" });
    const result = match({ position: { x: 14000, y: -1000 } }, [west, west, east]);
    if (result.status !== "blocked") throw new Error("Expected ambiguous ownership");
    expect(result.issue.surfaceIds).toHaveLength(2);
    expect(match(undefined, [west, { ...west, usable: false }])).toMatchObject({
      status: "blocked", issue: { code: "unusable_room_shell" },
    });
  });

  it("checks actual ceiling cutouts even with an explicit room height and a room above", () => {
    const { m, match } = office();
    m.ok({ type: "create_space", spaces: [
      { spaceId: "above", number: "301", name: "Above", levelId: "L3", outline: room(10000), ceilingHeightMm: 2700 },
    ] });
    m.ok({ type: "create_ceiling", ceilings: [
      { ceilingId: "clg", levelId: "L2", outline: room(10000), heightMm: 2700, form: "flat", holes: [hole] },
    ] });
    const west = extractRoomShell(m.head, "west");
    expect(west.usable).toBe(true);
    expect(west.shell?.surfaces.find(s => s.category === "ceiling")?.subSurfaces).toEqual([]);
    for (const x of [11000, 11800]) {
      expect(match({ position: { x, y: -2000 } }, [west])).toMatchObject({ status: "blocked", issue: {
        code: "obstructed_terminal_face", elementIds: ["sd", "west", "clg"],
      } });
    }
    expect(match(undefined, [west]).status).toBe("matched");
  });

  it("combines coplanar ceiling panels and catches small gaps below the shell warning threshold", () => {
    const { m, match } = office();
    const panel = (start: number, end: number) => room(start).map(p => ({ ...p, x: Math.min(p.x, end) }));
    m.ok({ type: "create_ceiling", ceilings: [
      { ceilingId: "left", levelId: "L2", heightMm: 2700, form: "flat", outline: panel(10000, 12000) },
      { ceilingId: "right", levelId: "L2", heightMm: 2700, form: "flat", outline: panel(12000, 14000) },
    ] });
    expect(match(undefined, [extractRoomShell(m.head, "west")]).status).toBe("matched");
    const left = m.el("left");
    if (left.kind !== "ceiling") throw new Error("Expected a ceiling");
    const elements = { ...m.head.elements, left: { ...left, outline: panel(10000, 11995) } };
    const west = extractRoomShell({ ...m.head, elements }, "west");
    expect(west.usable).toBe(true);
    expect(matchCeilingDiffuserFace(elements, "sd", [west])).toMatchObject({
      status: "blocked", issue: { code: "obstructed_terminal_face" },
    });
  });

  it.each(["empty", "unstated", "skylight"] as const)("checks a real %s roof opening and a clear neighbor", kind => {
    const { m, shell } = roofCase(kind);
    const top = shell.shell?.surfaces.find(s => s.category === "roof");
    expect(shell.usable).toBe(true);
    if (kind === "skylight") expect(top?.subSurfaces[0]?.elementId).toBe("sky");
    else expect(top?.roofedOpenings?.[0]?.reason).toBe(kind);
    expect(matchCeilingDiffuserFace(m.head.elements, "sd", [shell])).toMatchObject({
      status: "blocked", issue: { code: "obstructed_terminal_face", surfaceIds: [top?.id] },
    });
    expect(matchCeilingDiffuserFace(m.head.elements, "clear", [shell]).status).toBe("matched");
  });

  it("refuses unresolved roof geometry when the host is unavailable", () => {
    const { m, shell } = roofCase("empty");
    const elements = { ...m.head.elements };
    delete elements.roof;
    expect(matchCeilingDiffuserFace(elements, "sd", [shell])).toMatchObject({
      status: "blocked", issue: { code: "obstructed_terminal_face", elementIds: ["sd", "west", "roof"] },
    });
  });

  it("accepts a solid ceiling below a roof opening", () => {
    const { m, shell } = roofCase("ceiling");
    expect(shell.shell?.surfaces.flatMap(s => s.roofedOpenings ?? [])).toContainEqual(expect.objectContaining({ reason: "ceiling" }));
    expect(matchCeilingDiffuserFace(m.head.elements, "sd", [shell]).status).toBe("matched");
  });

  it.each(["cloud", "soffit"] as const)("keeps the opening above a %s in the air boundary even after a thermal read", kind => {
    const { m } = roofCase(kind);
    const thermal = extractModelAnalyticalBoundaries(m.head).bySpaceId.get(asElementId("west"));
    expect(thermal?.surfaces.flatMap(s => s.roofedOpenings ?? [])).toContainEqual(
      expect.objectContaining({ reason: "ceiling", elementId: "clg" }),
    );
    const shell = extractRoomShell(m.head, "west");
    expect(compileRoomShellFromBoundaries(m.head.elements, thermal!)).toEqual(shell);
    expect(extractSpaceAnalyticalBoundaries(m.head, asElementId("west"))).toBe(thermal);
    const top = shell.shell?.surfaces.find(s => s.category === "roof");
    expect(shell.usable).toBe(true);
    expect(shell.shell?.verticalBounds.solidCeilingIds).toBeUndefined();
    expect(top?.roofedOpenings).toEqual([expect.objectContaining({ reason: "empty", hostElementId: "roof", areaM2: 1.1 })]);
    expect(matchCeilingDiffuserFace(m.head.elements, "sd", [shell])).toMatchObject({
      status: "blocked", issue: { code: "obstructed_terminal_face", surfaceIds: [top?.id] },
    });
    expect(matchCeilingDiffuserFace(m.head.elements, "clear", [shell]).status).toBe("matched");
  });

  it.each(["cloud", "soffit"] as const)("blocks a diffuser under the 10%% of a skylight shaded by a %s", kind => {
    // The plate starts at x=11445.2, inside the shaded strip [11400,11500] only.
    const { m, shell } = roofCase(kind, { stripMm: 100, skylight: true });
    const thermal = extractModelAnalyticalBoundaries(m.head).bySpaceId.get(asElementId("west"))!;
    const roof = thermal.surfaces.find(s => s.category === "roof")!;
    expect(roof.roofedOpenings).toBeUndefined();
    expect(roof.subSurfaces[0]?.grossAreaM2).toBeCloseTo(0.99);
    expect(shell.usable).toBe(true);
    expect(matchCeilingDiffuserFace(m.head.elements, "sd", [shell])).toMatchObject({
      status: "blocked", issue: { code: "obstructed_terminal_face", elementIds: ["sd", "west", "sky"] },
    });
    expect(shell.shell?.surfaces.flatMap(s => s.subSurfaces)[0]?.grossAreaM2).toBeCloseTo(1.1);
    expect(compileRoomShellFromBoundaries(m.head.elements, thermal)).toEqual(shell);
    expect(matchCeilingDiffuserFace(m.head.elements, "clear", [shell]).status).toBe("matched");
    const empty = roofCase(kind, { stripMm: 150 });
    expect(empty.shell.shell?.surfaces.flatMap(s => s.roofedOpenings ?? [])[0]?.areaM2).toBeCloseTo(1.1);
  });

  it("refuses non-finite geometry behind a cloud without changing the thermal surface", () => {
    const { m } = roofCase("cloud", { skylight: true });
    const thermal = extractModelAnalyticalBoundaries(m.head).bySpaceId.get(asElementId("west"))!;
    const surfaces = thermal.surfaces.map(s => s.behindPartialCeilings
      ? { ...s, behindPartialCeilings: { ...s.behindPartialCeilings, netAreaM2: NaN } } : s);
    const result = compileRoomShellFromBoundaries(m.head.elements, { ...thermal, surfaces });
    expect(result.usable).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "non_finite_geometry" }));
    expect(compileRoomShellFromBoundaries(m.head.elements, thermal).usable).toBe(true);
  });

  it("uses a soffit for automatic height without accepting it as a seal over a roof opening", () => {
    const { m, shell } = roofCase("soffit", { automatic: true });
    expect(shell.usable).toBe(true);
    expect(shell.shell?.verticalBounds).toMatchObject({ source: "ceiling_surface", ceilingElementId: "clg", heightM: 2.7 });
    expect(shell.shell?.verticalBounds.solidCeilingIds).toBeUndefined();
    expect(shell.shell?.surfaces.flatMap(s => s.roofedOpenings ?? [])).toMatchObject([
      { reason: "empty", hostElementId: "roof", areaM2: 1.1 },
    ]);
    expect(matchCeilingDiffuserFace(m.head.elements, "sd", [shell])).toMatchObject({
      status: "blocked", issue: { code: "obstructed_terminal_face" },
    });
    expect(matchCeilingDiffuserFace(m.head.elements, "clear", [shell]).status).toBe("matched");
  });

  it.each(["cloud", "soffit"] as const)("meshes a filled skylight behind a %s and refuses an empty hole", kind => {
    const automatic = kind === "soffit";
    const spec = { spaceId: "west", maxCellM: 0.5, maxCells: 1000 };
    const scope = { complete: true, holdsAll: () => true };
    const { m, shell } = roofCase(kind, { automatic, skylight: true });
    const thermal = extractModelAnalyticalBoundaries(m.head).bySpaceId.get(asElementId("west"))!;
    expect(thermal.surfaces.flatMap(s => s.subSurfaces)).toHaveLength(0);
    expect(compileRoomShellFromBoundaries(m.head.elements, thermal)).toEqual(shell);
    expect(shell.shell?.surfaces.flatMap(s => s.subSurfaces)).toMatchObject([{ elementId: "sky", role: "fill" }]);
    expect(roomMeshRead.run(m.head, spec, scope)).toMatchObject({ mesh: { counts: [8, 8, 6], cells: 384 } });
    expect(roomMeshRead.run(roofCase(kind, { automatic }).m.head, spec, scope)).toMatchObject({
      refused: expect.stringContaining("Unfilled opening roof in roof surface"),
    });
  });

  it("matches a solid ceiling panel covering one roof hole when another hole on the same host is empty", () => {
    const m = new K15Model();
    const levelId = "lvl-1";
    const outline = room(10000);
    const holeB = hole.map(p => ({ ...p, x: p.x + 2000 }));
    const panelA = outline.map(p => ({ ...p, x: Math.min(p.x, 12000) }));
    m.ok({ type: "create_space", spaces: [
      { spaceId: "west", levelId, number: "101", name: "West", outline, ceilingHeightMm: 2700 },
    ] });
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId,
      size: { thicknessMm: 200 }, placement: { kind: "area", outline, holes: [hole, holeB] },
      values: { "architecture.base_offset_mm": 3600, "thermal.r_value": 7 },
    });
    m.ok({ type: "create_ceiling", ceilings: [
      { ceilingId: "clgA", levelId, outline: panelA, form: "flat", heightMm: 2700 },
    ] });
    m.place("covered", DIFFUSER, 11000, -2000, 2700, "SD-1");
    m.place("exposed", DIFFUSER, 13000, -2000, 2700, "SD-2");
    const shell = extractRoomShell(m.head, "west");
    expect(shell.usable).toBe(true);
    expect(shell.shell?.verticalBounds.solidCeilingIds).toEqual(["clgA"]);
    const openings = shell.shell?.surfaces.flatMap(s => s.roofedOpenings ?? []) ?? [];
    expect(openings).toContainEqual(expect.objectContaining({ reason: "ceiling", elementId: "clgA" }));
    expect(openings).toContainEqual(expect.objectContaining({ reason: "empty", elementId: "roof" }));
    expect(matchCeilingDiffuserFace(m.head.elements, "covered", [shell]).status).toBe("matched");
    expect(matchCeilingDiffuserFace(m.head.elements, "exposed", [shell])).toMatchObject({
      status: "blocked", issue: { code: "obstructed_terminal_face", elementIds: ["exposed", "west", "clgA"] },
    });
  });

  it("reads the placed type's plate size and rejects damaged geometry", () => {
    const { m, west, match } = office();
    const type = m.el(DIFFUSER.id);
    if (type.kind !== "part_type") throw new Error("Expected a diffuser type");
    const resized = (size: number) => {
      const definition = { ...type.definition, typeValues: { ...type.definition.typeValues, face_size: size } };
      const elements = { ...m.head.elements, [type.id]: { ...type, definition } };
      return matchCeilingDiffuserFace(elements, "sd", [west]);
    };
    expect(resized(3200)).toMatchObject({ status: "blocked", issue: { code: "ambiguous_terminal_face" } });
    expect(resized(0)).toMatchObject({ status: "blocked", issue: { code: "invalid_terminal_geometry" } });
    expect(match({ rotationDeg: NaN })).toMatchObject({ status: "blocked", issue: { code: "invalid_terminal_geometry" } });
  });

  it.each(["sd", DIFFUSER.id, "L2"])("refuses a deleted %s", id => {
    const { m, west } = office();
    const deleted = { ...m.el(id), deleted: true };
    expect(matchCeilingDiffuserFace({ ...m.head.elements, [id]: deleted }, "sd", [west]).status).toBe("blocked");
  });

  it.each(["turned_over", "on_side"] as const)("refuses the %s mount", mount => {
    expect(office().match({ mount })).toMatchObject({ status: "blocked", issue: { code: "invalid_face_orientation" } });
  });

  it("never assigns from an unusable diagnostic shell", () => {
    const { match, west } = office();
    expect(match({}, [{ ...west, usable: false }])).toMatchObject({
      status: "blocked", issue: { code: "unusable_room_shell", elementIds: ["sd", "west"] },
    });
  });
});
