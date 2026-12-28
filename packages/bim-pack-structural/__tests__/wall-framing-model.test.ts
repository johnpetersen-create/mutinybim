/**
 * @jest-environment node
 *
 * Wood wall framing read against a model: the framing set stores only the
 * engineer's settings, and its members are worked out from the wall, its
 * openings and its joins on every read. These tests build real models with
 * the script kit and check what the framing does when the model changes:
 * live regeneration, stable member ids, corners and tees, duplicate sets,
 * saving as parts (and refusing to save incomplete framing), stale saved
 * framing, manual elements left alone, and clashes with services.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, routes, runScript, sliceModel, structural, units, type ClashReport, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import { cutList, readFramingSettings, STRUCTURAL_MATERIALS, WALL_FRAMING_BODY, FRAMING_KEYS, FRAMING_PART_KEYS, FRAMING_SAVED_MAX_LENGTH, savedFramingPartIds, wallFramingOf } from "../src";

installFirstPartyAddOns();

// What a current model server takes that these scripts use: drawn elements, values on them, parts saved by a script, and
// pack values on parts.
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];

const { ft, in: inch, mm } = units;
const READS = { all: true } as const;

const empty = (): ModelState => ({ modelId: "wall-framing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: READS, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wall-framing" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}

const report = <T,>(output: ScriptOutput, label: string): T => {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}': ${JSON.stringify(output.report?.map((r) => r.label))}`);
  return row.value as T;
};

const SETTINGS = { studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 } as const;

/** A 20 ft 2x6 wall, 9 ft tall, with a 3 ft door at 4 ft and a 4 ft window at 13 ft. */
async function oneWall(): Promise<{ model: ModelState; wall: string; door: string; window: string; framing: string }> {
  const { output, model } = await run(empty(), (ctx) => {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
    const door = building.wallOpening(ctx, { id: "D1", wall, along: ft(4), sill: mm(0), width: ft(3), height: inch(82), mark: "D1" });
    const window = building.wallOpening(ctx, { id: "N1", wall, along: ft(13), sill: inch(36), width: ft(4), height: ft(4), mark: "N1" });
    const framing = structural.frameWall(ctx, { wall, ...SETTINGS, id: "F1" });
    ctx.report("ids", { wall, door, window, framing });
  });
  return { model, ...report<{ wall: string; door: string; window: string; framing: string }>(output, "ids") };
}

/** Move the window as a person does through the script API: openings move by being recreated at the new position, same id. */
async function moveWindow(model: ModelState, wall: string, alongFt: number): Promise<ModelState> {
  return (await run(model, (ctx) => {
    ctx.edit({ type: "delete_elements", ids: ["N1"], policy: "disconnect" } as Command);
    building.wallOpening(ctx, { id: "N1", wall, along: ft(alongFt), sill: inch(36), width: ft(4), height: ft(4), mark: "N1" });
  })).model;
}

const read = (model: ModelState, id: string) => wallFramingOf(model.elements, model.elements[id]!)!;
const keys = (model: ModelState, id: string) => read(model, id).members.map((m) => m.key).sort();

describe("wall framing from the model", () => {
  it("frames a wall with a door and a window: kings, jacks, two-ply headers, sill, cripples, cut plates", async () => {
    const { model, framing } = await oneWall();
    const r = read(model, framing);
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r.complete).toBe(true);
    const roles = (role: string, opening?: string) => r.members.filter((m) => m.role === role && (opening === undefined || m.openingId === opening)).length;
    expect(roles("king_stud", "D1")).toBe(2);
    expect(roles("jack_stud", "D1")).toBe(2);
    expect(roles("header", "D1")).toBe(2); // two plies, two pieces
    expect(roles("sill", "D1")).toBe(0);
    expect(roles("sill", "N1")).toBe(1);
    expect(roles("cripple", "N1")).toBeGreaterThan(0);
    // The door cuts the bottom plate; two top plates run the length.
    expect(roles("bottom_plate")).toBe(2);
    expect(r.members.filter((m) => m.role === "top_plate").map((m) => m.key).sort()).toEqual(["top-1", "top-2-start"]);
    // No common stud stands in either rough opening.
    for (const [lo, hi] of [[2.5 * 304.8, 5.5 * 304.8], [11 * 304.8, 15 * 304.8]] as const) {
      expect(r.members.filter((m) => m.role === "stud" && m.u1 > lo + 1 && m.u0 < hi - 1)).toEqual([]);
    }
    // Every member id is unique.
    expect(new Set(r.members.map((m) => m.id)).size).toBe(r.members.length);
    // The cut list counts each header ply.
    const rows = cutList(r.members).filter((c) => c.role === "header");
    expect(rows.reduce((n, c) => n + c.count, 0)).toBe(4);
    expect(rows.every((c) => c.size === "2x10")).toBe(true);
  });

  it("regenerates live when the opening moves, and members that stay keep their ids", async () => {
    const { model, framing, wall } = await oneWall();
    const before = keys(model, framing);
    const studIds = new Map(read(model, framing).members.map((m) => [m.key, m.id]));
    const moved = await moveWindow(model, wall, 15);
    const after = read(moved, framing);
    expect(keys(moved, framing)).not.toEqual(before);
    // The window's own pieces keep their keys; studs far from either position keep theirs.
    for (const k of ["N1-king-l1", "N1-jack-r1", "N1-header-p1", "N1-header-p2", "N1-sill-1", "stud-1", "end-start", "end-end", "top-1"]) {
      expect(after.members.find((m) => m.key === k)?.id).toBe(studIds.get(k));
    }
    const header = after.members.find((m) => m.key === "N1-header-p1")!;
    expect(header.u0).toBeCloseTo(15 * 304.8 - 2 * 304.8 - 1.5 * 25.4, 0);
  });

  it("a wall with nothing stated frames nothing and names every missing input", async () => {
    const { model } = await run(empty(), (ctx) => {
      const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const wall = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(10), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
      building.wallOpening(ctx, { id: "D1", wall, along: ft(5), sill: mm(0), width: ft(3), height: inch(82) });
      structural.frameWall(ctx, { wall, id: "F1" });
    });
    const r = read(model, "F1");
    expect(r.members).toEqual([]);
    expect(r.complete).toBe(false);
    expect(r.findings.map((f) => f.code)).toEqual(["missing-settings"]);
    for (const what of ["stud size", "stud spacing", "top plates", "bearing classification", "jack studs"]) expect(r.findings[0]!.message).toContain(what);
  });

  it("refused and skipped openings keep their rough openings clear of studs and plates, and the framing is incomplete", async () => {
    const { model } = await run(empty(), (ctx) => {
      const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const wall = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(24), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
      // A door too close to the start for its kings and jacks, a window whose 2-2x12 header does not fit under the plates, and a skipped door.
      building.wallOpening(ctx, { id: "D1", wall, along: inch(20), sill: mm(0), width: ft(3), height: inch(82) });
      building.wallOpening(ctx, { id: "N1", wall, along: ft(10), sill: inch(36), width: ft(3), height: inch(68) });
      building.wallOpening(ctx, { id: "D2", wall, along: ft(18), sill: mm(0), width: ft(3), height: inch(82) });
      structural.frameWall(ctx, { wall, ...SETTINGS, id: "F1", openings: { N1: { headerSize: "2-2x12" }, D2: { skip: true } } });
    });
    const r = read(model, "F1");
    expect(r.complete).toBe(false);
    const codes = r.findings.map((f) => `${f.code}:${f.openingId ?? ""}`);
    expect(codes).toEqual(expect.arrayContaining(["opening-at-end:D1", "header-too-deep:N1", "opening-skipped:D2"]));
    const at = (u: number) => r.members.filter((m) => (m.role === "stud" || m.role === "cripple") && m.u1 > u - 1 && m.u0 < u + 1);
    const clear = (centreMm: number, widthMm: number) => {
      for (const m of r.members) {
        if (m.role !== "stud" && m.role !== "bottom_plate") continue;
        const inside = m.u1 > centreMm - widthMm / 2 + 1 && m.u0 < centreMm + widthMm / 2 - 1;
        if (m.role === "stud") expect(inside ? m.key : null).toBeNull();
      }
    };
    clear(20 * 25.4, 3 * 304.8);
    clear(10 * 304.8, 3 * 304.8);
    clear(18 * 304.8, 3 * 304.8);
    // Both doors cut the bottom plate, refused or skipped; the window's sill is framed; the skipped door has no kings.
    const plates = r.members.filter((m) => m.role === "bottom_plate");
    for (const c of [20 * 25.4, 18 * 304.8]) expect(plates.some((m) => m.u0 < c && m.u1 > c)).toBe(false);
    expect(r.members.filter((m) => m.openingId === "D2")).toEqual([]);
    expect(at(-1)).toEqual([]);
  });

  it("openings near a corner and a tee: the corner studs and the tee's backing take their room", async () => {
    const { model, output } = await run(empty(), (ctx) => {
      const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const a = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
      const b = building.wall(ctx, { level: l1, from: { x: ft(20), y: ft(0) }, to: { x: ft(20), y: ft(12) }, thickness: inch(5.5), height: ft(9) });
      const c = building.wall(ctx, { level: l1, from: { x: ft(10), y: ft(0) }, to: { x: ft(10), y: ft(-10) }, thickness: inch(3.5), height: ft(9) });
      // On b, a window starting 4 in. from the corner point: inside the corner's room on whichever wall runs through.
      building.wallOpening(ctx, { id: "NB", wall: b, along: inch(20), sill: inch(36), width: ft(3), height: ft(4) });
      // On a, a door whose kings would land on the tee's backing.
      building.wallOpening(ctx, { id: "DA", wall: a, along: ft(10), sill: mm(0), width: ft(3), height: inch(82) });
      for (const w of [a, b, c]) structural.frameWall(ctx, { wall: w, ...SETTINGS, studSize: w === c ? "2x4" : "2x6" });
      ctx.report("ids", { a, b, c });
    });
    const ids = report<{ a: string; b: string; c: string }>(output, "ids");
    const of = (wall: string) => wallFramingOf(model.elements, Object.values(model.elements).find((e) => (e as { values?: Record<string, unknown> }).values?.[FRAMING_KEYS.wall] === wall)!)!;
    const a = of(ids.a);
    const b = of(ids.b);
    expect(b.findings.map((f) => `${f.code}:${f.openingId ?? ""}`)).toContain("opening-at-end:NB");
    expect(b.complete).toBe(false);
    expect(a.findings.map((f) => f.code)).toContain("tee-at-opening");
    expect(a.complete).toBe(false);
    expect(a.members.some((m) => m.role === "tee_backing")).toBe(false);
  });

  it("an angled corner and an angled tee are reported, not framed as square ones", async () => {
    const { model, output } = await run(empty(), (ctx) => {
      const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const a = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
      // 45 degrees off a's end, and a partition meeting a's face at 60 degrees.
      const b = building.wall(ctx, { level: l1, from: { x: ft(20), y: ft(0) }, to: { x: ft(28), y: ft(8) }, thickness: inch(5.5), height: ft(9) });
      const c = building.wall(ctx, { level: l1, from: { x: ft(8), y: ft(0) }, to: { x: ft(8 - 5), y: ft(-8.66) }, thickness: inch(3.5), height: ft(9) });
      for (const w of [a, b, c]) structural.frameWall(ctx, { wall: w, ...SETTINGS, studSize: w === c ? "2x4" : "2x6" });
      ctx.report("ids", { a, b, c });
    });
    const ids = report<{ a: string; b: string; c: string }>(output, "ids");
    const of = (wall: string) => wallFramingOf(model.elements, Object.values(model.elements).find((e) => (e as { values?: Record<string, unknown> }).values?.[FRAMING_KEYS.wall] === wall)!)!;
    const a = of(ids.a);
    const codes = a.findings.map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(["unsupported-end", "tee-unsupported"]));
    expect(a.complete).toBe(false);
    expect(a.members.some((m) => m.role === "corner_stud" || m.role === "tee_backing")).toBe(false);
    expect(of(ids.b).findings.map((f) => f.code)).toContain("unsupported-end");
    expect(of(ids.c).findings.map((f) => f.code)).toContain("unsupported-end");
  });

  it("a second framing set on a wall frames nothing, so no member is counted, drawn or saved twice", async () => {
    const base = await oneWall();
    const { model } = await run(base.model, (ctx) => {
      ctx.edit({
        type: "create_element", elementId: "F0-dup", levelId: (base.model.elements[base.framing] as { placement: { levelId: string } }).placement.levelId,
        kind: "component", category: "wall_framing", classId: "struct.wall_framing",
        placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: 100, depthMm: 100 },
        values: { [FRAMING_KEYS.wall]: base.wall, [FRAMING_KEYS.studSize]: "2x4", [FRAMING_KEYS.studSpacing]: 406.4, [FRAMING_KEYS.topPlates]: 1, [FRAMING_KEYS.bearing]: "non_bearing", [FRAMING_KEYS.jacksPerSide]: 1, [FRAMING_KEYS.headerSize]: "2x8" },
      } as unknown as Command);
    });
    // "F0-dup" sorts before "F1", so it is the one that frames the wall; F1 becomes the duplicate.
    const first = read(model, "F0-dup");
    const dup = read(model, "F1");
    expect(first.members.length).toBeGreaterThan(0);
    expect(first.findings.map((f) => f.code)).toContain("framed-twice");
    expect(dup.members).toEqual([]);
    expect(dup.duplicateOf).toBe("F0-dup");
    const all = [...first.members, ...dup.members].map((m) => m.id);
    expect(new Set(all).size).toBe(all.length);
    // structural.frameWall on the wall changes the first set, never makes a third.
    const again = await run(model, (ctx) => { ctx.report("id", structural.frameWall(ctx, { wall: base.wall, studSize: "2x6" })); });
    expect(report<string>(again.output, "id")).toBe("F0-dup");
    expect(Object.values(again.model.elements).filter((e) => (e as { classId?: string }).classId === "struct.wall_framing")).toHaveLength(2);
    // And the duplicate refuses to save.
    await expect(run(again.model, (ctx) => { structural.saveWallFraming(ctx, "F1"); })).rejects.toThrow(/duplicate/);
  });

  it("saves complete framing as parts, keeps the saved record short, flags it stale after an edit, and saves again without duplicating", async () => {
    const base = await oneWall();
    // A manually drawn column and an unrelated part next to the wall: saving never touches them.
    const manual = await run(base.model, (ctx) => {
      const l1 = (base.model.elements[base.framing] as { placement: { levelId: string } }).placement.levelId;
      const l2 = building.level(ctx, { name: "Level 2", elevation: ft(9) });
      building.column(ctx, { level: l1, topLevel: l2, at: { x: ft(30), y: ft(0) }, width: inch(6), depth: inch(6), mark: "P-1" });
    });
    const manualIds = Object.keys(manual.model.elements).sort();
    expect(Object.values(manual.model.elements).some((e) => e.kind === "column")).toBe(true);
    const saved = await run(manual.model, (ctx) => { ctx.report("saved", structural.saveWallFraming(ctx, base.framing)); });
    const s1 = report<{ parts: string[]; replaced: number }>(saved.output, "saved");
    const r1 = read(saved.model, base.framing);
    expect(s1.parts.length).toBe(r1.members.length);
    expect(s1.parts.sort()).toEqual(r1.members.map((m) => m.id).sort());
    expect(savedFramingPartIds(saved.model.elements, base.framing).sort()).toEqual(s1.parts.sort());
    for (const id of manualIds) if (id !== base.framing) expect(saved.model.elements[id]).toBe(manual.model.elements[id]);
    const part = saved.model.elements[s1.parts[0]!] as { kind: string; classId?: string; values: Record<string, unknown> };
    expect(part.kind).toBe("part");
    expect(part.classId).toBe("struct.framing_part");
    expect(part.values[FRAMING_PART_KEYS.set]).toBe(base.framing);
    // The saved record stays well under the short-text limit, for any member count: a sha384 signature (103
    // characters) and a count, so its size doesn't grow with the wall.
    const record = (saved.model.elements[base.framing] as { values: Record<string, unknown> }).values[FRAMING_KEYS.saved] as string;
    expect(record.length).toBeLessThanOrEqual(140);
    expect(record.length).toBeLessThanOrEqual(FRAMING_SAVED_MAX_LENGTH);
    expect(r1.saved).toBe(true);
    expect(r1.stale).toBe(false);
    // Saved framing draws nothing of its own.
    // An architectural edit makes it stale; saving again replaces exactly its own parts.
    const edited = await moveWindow(saved.model, base.wall, 15);
    expect(read(edited, base.framing).stale).toBe(true);
    expect(read(edited, base.framing).findings.map((f) => f.code)).toContain("saved-stale");
    const again = await run(edited, (ctx) => { ctx.report("saved", structural.saveWallFraming(ctx, base.framing)); });
    const s2 = report<{ parts: string[]; replaced: number }>(again.output, "saved");
    expect(s2.replaced).toBe(s1.parts.length);
    expect(read(again.model, base.framing).stale).toBe(false);
    const parts = Object.values(again.model.elements).filter((e) => e.kind === "part");
    expect(parts).toHaveLength(s2.parts.length);
    expect(new Set(parts.map((p) => p.id)).size).toBe(parts.length);
    for (const id of manualIds) if (id !== base.framing && id !== "N1") expect(again.model.elements[id]).toBe(manual.model.elements[id]);
    // Unsaving deletes only this set's parts.
    const unsaved = await run(again.model, (ctx) => { ctx.report("u", structural.unsaveWallFraming(ctx, base.framing)); });
    expect(Object.values(unsaved.model.elements).filter((e) => e.kind === "part")).toHaveLength(0);
    expect(read(unsaved.model, base.framing).saved).toBe(false);
  });

  it("refuses to save incomplete framing", async () => {
    const base = await oneWall();
    const { model } = await run(base.model, (ctx) => { structural.frameWall(ctx, { wall: base.wall, openings: { [base.window]: { skip: true } } }); });
    expect(read(model, base.framing).complete).toBe(false);
    await expect(run(model, (ctx) => { structural.saveWallFraming(ctx, base.framing); })).rejects.toThrow(/incomplete/);
  });

  it("a duct through the derived framing is a hard clash; the framing does not clash with its own wall", async () => {
    const base = await oneWall();
    const level = (base.model.elements[base.framing] as { placement: { levelId: string } }).placement.levelId;
    const { output } = await run(base.model, (ctx) => {
      ctx.report("before", checks.clashReport(ctx, { scope: "all", types: ["hard", "structure"], detail: "full", maxFindings: 100 }));
      // A 6 in. duct along the wall's centre line at 5 ft: through every stud.
      routes.along(ctx, { id: "duct", level, domain: "duct", size: routes.round(inch(6)), height: ft(5), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: ft(6), y: ft(0) }, { x: ft(10), y: ft(0) }] });
      ctx.report("after", checks.clashReport(ctx, { scope: "all", types: ["hard"], detail: "full", maxFindings: 100 }));
    });
    const before = report<ClashReport>(output, "before");
    expect((before.findings ?? []).filter((f) => f.elementIds.includes(base.framing))).toEqual([]);
    const after = report<ClashReport>(output, "after");
    expect((after.findings ?? []).some((f) => f.elementIds.includes(base.framing))).toBe(true);
  });

  it("per-opening overrides change only their opening, and an override for a deleted opening is reported", async () => {
    const base = await oneWall();
    const { model } = await run(base.model, (ctx) => {
      structural.frameWall(ctx, { wall: base.wall, openings: { N1: { headerSize: "3-2x8", jacksPerSide: 2, sillPlies: 2 }, GONE: { headerSize: "2-2x12" } } });
    });
    const r = read(model, base.framing);
    const of = (role: string, opening: string) => r.members.filter((m) => m.role === role && m.openingId === opening);
    expect(of("header", "N1").map((m) => m.size)).toEqual(["2x8", "2x8", "2x8"]);
    expect(of("header", "N1").every((m) => m.assembly === "3-2x8")).toBe(true);
    expect(of("jack_stud", "N1")).toHaveLength(4);
    expect(of("sill", "N1")).toHaveLength(2);
    // The door keeps the wall's settings.
    expect(of("header", "D1").map((m) => m.size)).toEqual(["2x10", "2x10"]);
    expect(of("jack_stud", "D1")).toHaveLength(2);
    expect(r.findings.map((f) => `${f.code}:${f.openingId}`)).toContain("orphan-override:GONE");
    // The header geometry is handed to struct.wood_beam as stated, never sized here.
    const info = (await run(model, (ctx) => { ctx.report("i", structural.wallFraming(ctx, base.wall)); })).output;
    const headers = report<{ headers: { openingId: string; woodBeamInputs: Record<string, number | string> }[] }>(info, "i").headers;
    expect(headers.find((h) => h.openingId === "N1")!.woodBeamInputs).toMatchObject({ material: "sawn_lumber", plies: 3, thickness_in: 1.5, depth_in: 7.25, span_ft: 4.25, bearing_length_in: 3 });
  });

  it("the saved record stays short on a long wall with many openings, and many overrides round-trip", async () => {
    const { model } = await run(empty(), (ctx) => {
      const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const wall = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(96), y: ft(0) }, thickness: inch(5.5), height: ft(10) });
      const openings: Record<string, { headerSize: string; jacksPerSide: number }> = {};
      for (let i = 0; i < 12; i++) {
        const id = `window-on-the-long-north-wall-${i + 1}`;
        building.wallOpening(ctx, { id, wall, along: ft(5 + i * 7.5), sill: inch(30), width: ft(3), height: ft(5), mark: `N${i + 1}` });
        openings[id] = { headerSize: "2-2x8", jacksPerSide: 1 };
      }
      structural.frameWall(ctx, { wall, ...SETTINGS, id: "LONG", openings });
    });
    const settings = readFramingSettings(model.elements.LONG!);
    expect(settings.problems).toEqual([]);
    expect(Object.keys(settings.settings.openings)).toHaveLength(12);
    const r = read(model, "LONG");
    expect(r.complete).toBe(true);
    expect(r.members.length).toBeGreaterThan(150);
    const saved = await run(model, (ctx) => { structural.saveWallFraming(ctx, "LONG"); });
    const record = (saved.model.elements.LONG as { values: Record<string, unknown> }).values[FRAMING_KEYS.saved] as string;
    expect(record.length).toBeLessThanOrEqual(140);
    expect(read(saved.model, "LONG").stale).toBe(false);
    expect(readFramingSettings(saved.model.elements.LONG!).saved).toEqual({ signature: r.signature, count: r.members.length });
  });

  it("saved framing draws nothing of its own; its parts clash with a duct and not with their wall", async () => {
    const base = await oneWall();
    const saved = (await run(base.model, (ctx) => { structural.saveWallFraming(ctx, base.framing); })).model;
    const el = saved.elements[base.framing]!;
    expect(WALL_FRAMING_BODY.solids(el, { elements: saved.elements, floorMm: 0 } as Parameters<typeof WALL_FRAMING_BODY.solids>[1])).toEqual([]);
    expect(WALL_FRAMING_BODY.solids(base.model.elements[base.framing]!, { elements: base.model.elements, floorMm: 0 } as Parameters<typeof WALL_FRAMING_BODY.solids>[1])!.length).toBe(read(base.model, base.framing).members.length);
    // Seen in 3D before they are saved too: without a material they were drawn in the viewer's near-black one.
    const saveAs = STRUCTURAL_MATERIALS.find((one) => one.name === "Softwood Framing Lumber")?.id;
    const drawn = WALL_FRAMING_BODY.solids(base.model.elements[base.framing]!, { elements: base.model.elements, floorMm: 0 } as Parameters<typeof WALL_FRAMING_BODY.solids>[1])!;
    expect(new Set(drawn.map((part) => part.materialId))).toEqual(new Set([saveAs]));
    const level = (el as { placement: { levelId: string } }).placement.levelId;
    const { output } = await run(saved, (ctx) => {
      ctx.report("before", checks.clashReport(ctx, { scope: "all", types: ["hard", "structure"], detail: "full", maxFindings: 200 }));
      routes.along(ctx, { id: "duct", level, domain: "duct", size: routes.round(inch(6)), height: ft(5), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: ft(6), y: ft(0) }, { x: ft(10), y: ft(0) }] });
      ctx.report("after", checks.clashReport(ctx, { scope: "all", types: ["hard"], detail: "full", maxFindings: 200 }));
    });
    const parts = new Set<string>(Object.values(saved.elements).filter((e) => e.kind === "part").map((e) => e.id));
    const before = report<ClashReport>(output, "before");
    expect((before.findings ?? []).filter((f) => f.elementIds.some((id) => parts.has(id) || id === base.framing)).map((f) => f.message)).toEqual([]);
    const after = report<ClashReport>(output, "after");
    expect((after.findings ?? []).some((f) => f.elementIds.some((id) => parts.has(id)))).toBe(true);
    expect((after.findings ?? []).some((f) => f.elementIds.includes(base.framing))).toBe(false);
  });
});
