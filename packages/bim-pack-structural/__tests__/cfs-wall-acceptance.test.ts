/**
 * @jest-environment node
 *
 * What an acceptance of a steel wall rests on. Each test here failed on the
 * first version: a wall of end studs alone was accepted with nothing checked,
 * bridging counted as bracing because it was drawn, a jack's axial load left
 * the wall unchecked at its ends, and wood could be framed over steel.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { canRoll, CFS_ROLL_FORMERS, rollFormerRecord } from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput, type SteelWallInfo, type SteelWallSpec } from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, "graph:determinations"];
const { ft, in: inch, mm } = units;
const empty = (): ModelState => ({ modelId: "cfs-accept", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ output: ScriptOutput; model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:cfs-accept" }));
  let cur = model;
  if (output.kind === "edits") withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches) {
      const r = executeCommand(cur, cmd);
      if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return { output, model: cur };
}
const records = (ctx: ScriptContext) => {
  for (const [key, instrument, edition] of [["aisi_s100", "AISI S100", "2016"], ["aisi_s240", "AISI S240", "2015"]] as const) ctx.edit({
    type: "record_determination", determinationId: `det-${key}`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: instrument, value: `${instrument}-${edition}`,
    inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
  });
};
const spec = (wallId: string, more: { layout?: Partial<SteelWallSpec["layout"]>; design?: Partial<NonNullable<SteelWallSpec["design"]>> } = {}): SteelWallSpec => ({
  wallId,
  layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1, punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 1219.2 }, ...more.layout },
  design: { method: "ASD", combination: "synthetic", loadSource: "Synthetic test loads", fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: "Synthetic test steel", studAxialLb: 500, transversePsf: 15, servicePsf: 10, spanOver: 360, headerPlf: { "*": 300 }, headerServicePlf: { "*": 200 }, ...more.design },
});
async function wallOf(lengthMm: number, more: Parameters<typeof spec>[1] = {}, door = false, heightFt = 9) {
  let wall = ""; let set = ""; let level = "";
  const { model } = await run(empty(), (ctx) => {
    records(ctx);
    level = building.level(ctx, { name: "L1", elevation: ft(0) });
    wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: mm(lengthMm), y: ft(0) }, thickness: inch(6.125), height: ft(heightFt) });
    if (door) building.wallOpening(ctx, { wall, along: ft(8), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
    set = structural.steelWall(ctx, spec(wall, more));
  });
  return { model, wall, set, level };
}
const read = async (model: ModelState, set: string): Promise<SteelWallInfo> => {
  let out: SteelWallInfo | null = null;
  await run(model, (ctx) => { out = structural.steelWallOf(ctx, set); ctx.report("read", true); });
  if (!out) throw new Error("not read");
  return out;
};
const accept = (model: ModelState, set: string, despite?: string) => run(model, (ctx) => { structural.acceptSteelWall(ctx, set, despite ? { despite } : undefined); });

describe("accepting a steel wall", () => {
  it("won't accept a 250 mm wall of two end studs as if nothing needed checking", async () => {
    const w = await wallOf(250);
    const r = await read(w.model, w.set);
    expect(r.members.filter((m) => m.role === "end_stud")).toHaveLength(2);
    expect(r.members.filter((m) => m.role === "stud")).toHaveLength(0);
    expect(r.design.some((d) => d.target.startsWith("End studs"))).toBe(true);
    await expect(accept(w.model, w.set)).rejects.toThrow(/acceptSteelWall/);
  });

  it("doesn't take drawn bridging for bracing", async () => {
    const w = await wallOf(4877);
    const r = await read(w.model, w.set);
    const stud = r.design.find((d) => d.target.startsWith("Common studs"));
    expect(r.members.some((m) => m.role === "bridging")).toBe(true);
    // 9 ft less two tracks: the whole stud, not the 48 in. between rows.
    expect(stud?.unbracedMm).toBeGreaterThan(2700);
  });

  it("checks the ends of a jack that carries axial load only", async () => {
    const w = await wallOf(4877, {}, true);
    const jacks = (await read(w.model, w.set)).design.find((d) => d.target.startsWith("Jacks"));
    expect(jacks?.checks.map((c) => c.key)).toContain("end_axial");
  });

  it("keeps the reason given for accepting an open wall, with what was open", async () => {
    const w = await wallOf(4877);
    const { model } = await accept(w.model, w.set, "Synthetic: connections designed on S-900");
    const r = await read(model, w.set);
    expect(r.choice).toBe("current");
    expect(r.acceptance?.despite).toBe("Synthetic: connections designed on S-900");
    expect(r.unresolved.length).toBeGreaterThan(0);
  });

  it("refuses wood over steel as it refuses steel over wood", async () => {
    const w = await wallOf(4877);
    await expect(run(w.model, (ctx) => { structural.frameWall(ctx, { wall: w.wall, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "non_bearing" }); })).rejects.toThrow(/steel/);
  });

  it("doesn't call a section rollable when nobody stated its yield strength", () => {
    const machine = { machine: "TEST", kinds: ["stud" as const], depthsIn: [3, 6] as [number, number], flangesIn: [1.625], lipIn: 0.5, mils: [54], maxFyKsi: 50, source: "TEST sheet", status: "verified" as const };
    expect(canRoll("600S162-54", undefined, machine).answer).toBe("unknown");
    expect(canRoll("600S162-54", 50, machine).answer).toBe("can");
  });

  it("counts a brace only when its strength, stiffness and anchorage are stated and enough", async () => {
    const bracing = { perStudLb: 200, anchorLb: 1500, stiffnessLbPerIn: 2000, anchored: ["*"], source: "Synthetic detail 4/S-900" };
    const of = async (b: Partial<typeof bracing>, door = false) => read(...(await wallOf(4877, { design: { bracing: { ...bracing, ...b } } }, door).then((w) => [w.model, w.set] as const)));
    const row = (r: SteelWallInfo, t: string) => r.design.find((d) => d.target.startsWith(t));
    const good = await of({});
    expect(row(good, "Bridging as bracing")?.status).toBe("ok");
    expect(row(good, "Common studs")?.unbracedMm).toBeLessThan(1220);
    // 2% of 500 lb and 1.5 m/d of 20 plf over 48 in, on each stud: m is 0.67 in for this section.
    const force = row(good, "Bridging as bracing")!.checks.find((c) => c.key === "brace_stud")!.demand!;
    expect(force).toBeGreaterThan(10);
    expect(force).toBeLessThan(35);
    for (const short of [{ perStudLb: 5 }, { anchorLb: 20 }, { stiffnessLbPerIn: 10 }]) {
      const r = await of(short);
      expect(row(r, "Bridging as bracing")?.status).toBe("over");
      expect(row(r, "Common studs")?.unbracedMm).toBeGreaterThan(2700);
    }
    // Only the piece named is anchored. The piece past the door is another piece.
    const one = await of({ anchored: ["bridge-1-start", "bridge-2-start"] }, true);
    expect(row(one, "Kings at D1")?.unbracedMm).toBeLessThan(row(one, "Kings at D1, ")?.unbracedMm ?? Infinity);
    expect((await of({ anchored: ["no-such-piece"] })).findings.map((f) => f.code)).toContain("orphan-member");
  });

  it("computes each stud's force, stiffness and unsupported length only from the anchored pieces reaching it", async () => {
    const of = async (anchored: string[], perStudLb = 200, door = false) => {
      const bracing = { perStudLb, anchorLb: 1500, stiffnessLbPerIn: 2000, anchored, source: "Synthetic detail 4/S-900" };
      const w = await wallOf(4877, { design: { bracing } }, door);
      const { design } = await read(w.model, w.set);
      const braces = design.find((d) => d.target === "Bridging as bracing")!;
      const check = (key: string) => braces.checks.find((c) => c.key === key)!;
      const gaps = design.filter((d) => d.target.startsWith("Common studs")).map((d) => d.unbracedMm!);
      return { force: check("brace_stud"), stiffness: check("brace_stiffness"), gaps };
    };
    const both = await of(["bridge-1-start", "bridge-2-start"], 22);
    const upper = await of(["bridge-2-start"], 22);
    // The upper piece alone takes half the 9 ft height. Its 72 in gap
    // controls stiffness. With two braces the longest gap is 48 in.
    expect(both.force.status).toBe("ok");
    expect(upper.force.status).toBe("over");
    expect(upper.gaps[0]).toBeGreaterThan(2700);
    expect(both.gaps[0]).toBeCloseTo(48 * 25.4, 0);
    expect(upper.stiffness.unit).toBe("lbf/in");
    expect(upper.stiffness.demand).toBeCloseTo(4 * 2 * 500 / 72, 1);
    expect(both.stiffness.demand).toBeCloseTo(6 * 2 * 500 / 48, 1);
    const upperStrong = await of(["bridge-2-start"]);
    expect(upperStrong.gaps[0]).toBeCloseTo(72 * 25.4, 0);
    const interrupted = await of(["bridge-1-start", "bridge-2-start"], 200, true);
    // The 80 in door interrupts both channels. The pieces on its far
    // side lack anchors, leaving their studs unbraced for the full height.
    expect(interrupted.gaps).toEqual(expect.arrayContaining([both.gaps[0], upper.gaps[0]]));
  });

  describe("bracing, checked by hand against the anchored rows at each stud", () => {
    // Single-row case: a 9 ft wall, two drawn rows, only bridge-2-start anchored. With one effective row a stud's
    // reach is half its height, about 54 in, not the ~30 in measured to the unanchored row. Hand check, this
    // fixture: 500 lb axial, 15 psf over 16 in = 20 plf, m/d for 600S162-54 = 0.67/6.
    //   F = 0.02 * 500 + 1.5 * (0.67 / 6) * 20 * reach_ft
    //   reach 54 in (4.5 ft): 10 + 15.1 = 25.1 lb  -> over a 22 lb rating
    //   reach 30 in (2.5 ft): 10 +  8.4 = 18.4 lb  -> would have passed, wrongly
    const base = { perStudLb: 200, anchorLb: 1500, stiffnessLbPerIn: 2000, source: "Synthetic detail 4/S-900" };
    const of = async (b: Partial<typeof base> & { anchored: string[] }, door = false) =>
      read(...(await wallOf(4877, { design: { bracing: { ...base, ...b } } }, door).then((w) => [w.model, w.set] as const)));
    const brace = (r: SteelWallInfo) => r.design.find((d) => d.target === "Bridging as bracing")!;
    const check = (r: SteelWallInfo, key: string) => brace(r).checks.find((c) => c.key === key)!;
    const studs = (r: SteelWallInfo) => r.design.find((d) => d.target === "Common studs")!;
    const rows = (r: SteelWallInfo) => [...new Set(r.members.filter((m) => m.role === "bridging").map((m) => /^bridge-(\d+)-/.exec(m.key)?.[1]))];

    it("uses half the stud for reach when one row is anchored, and fails a 22 lb rating", async () => {
      const one = await of({ anchored: ["bridge-2-start"] });
      expect(rows(one)).toEqual(["1", "2"]);
      const height = studs(one).unbracedMm!;
      const f = check(one, "brace_stud").demand!;
      // Independent: the same formula with a reach of half the clear height between tracks.
      const stud = one.members.find((m) => m.role === "stud")!;
      const reachFt = stud.lengthMm / 2 / 304.8;
      expect(f).toBeGreaterThan(10 + 1.5 * (0.6 / 6) * 20 * reachFt);
      expect(f).toBeGreaterThan(24);
      expect(f).toBeLessThan(27);
      // Unbraced: the longer of the two parts row 2 leaves. Rows sit at thirds, so two thirds of the stud.
      expect(height).toBeGreaterThan(stud.lengthMm / 2);
      expect(height).toBeLessThan(2700);
      const rated = await of({ anchored: ["bridge-2-start"], perStudLb: 22 });
      expect(brace(rated).status).toBe("over");
      // Bracing that can't hold braces nothing: the studs fall back to their whole length.
      expect(studs(rated).unbracedMm).toBeGreaterThan(2700);
    });

    it("uses the shorter reach, and passes 22 lb, only when both rows are anchored", async () => {
      const both = await of({ anchored: ["bridge-1-start", "bridge-2-start"], perStudLb: 22 });
      expect(brace(both).status).toBe("ok");
      expect(check(both, "brace_stud").demand!).toBeLessThan(22);
      expect(studs(both).unbracedMm).toBeLessThan(1220);
      const one = await of({ anchored: ["bridge-2-start"] });
      expect(check(one, "brace_stud").demand!).toBeGreaterThan(check(both, "brace_stud").demand!);
    });

    it("reports stiffness in lbf per in, from the anchored rows' own spacing", async () => {
      const one = await of({ anchored: ["bridge-2-start"] });
      const both = await of({ anchored: ["bridge-1-start", "bridge-2-start"] });
      const k1 = check(one, "brace_stiffness"); const k2 = check(both, "brace_stiffness");
      expect(k1.unit).toBe("lbf/in");
      expect(check(one, "brace_stud").unit).toBe("lbf");
      // S100 C2.3, ASD: 2(4 - 2/n) * 2 * Pr / Lb. One row: n = 1, Lb = the longest part it leaves. Two rows: n = 2, shorter Lb.
      const lb1 = one.design.find((d) => d.target === "Common studs")!.unbracedMm! / 25.4;
      expect(k1.demand!).toBeCloseTo((2 * (4 - 2 / 1) * 2 * 500) / lb1, 1);
      const lb2 = both.design.find((d) => d.target === "Common studs")!.unbracedMm! / 25.4;
      expect(k2.demand!).toBeCloseTo((2 * (4 - 2 / 2) * 2 * 500) / lb2, 1);
      expect(k2.demand!).toBeGreaterThan(k1.demand!);
    });

    it("counts nothing when no drawn piece is anchored", async () => {
      const none = await of({ anchored: ["bridge-9-start"] });
      expect(brace(none).status).toBe("not_checked");
      expect(studs(none).unbracedMm).toBeGreaterThan(2700);
    });

    it("doesn't let a row cut by an opening shorten the reach on the far side", async () => {
      // The door cuts both rows. Only the pieces before it are anchored, so studs past the door have no brace.
      const cut = await of({ anchored: ["bridge-1-start", "bridge-2-start"] }, true);
      const far = cut.design.filter((d) => d.target.startsWith("Common studs"));
      expect(far.some((d) => (d.unbracedMm ?? 0) > 2700)).toBe(true);
      expect(far.some((d) => (d.unbracedMm ?? 0) < 1220)).toBe(true);
      // One anchored row before the door: those studs reach half their height, the rest are unbraced.
      const half = await of({ anchored: ["bridge-2-start"], perStudLb: 22 }, true);
      expect(brace(half).status).toBe("over");
      expect(half.design.filter((d) => d.target.startsWith("Common studs")).every((d) => (d.unbracedMm ?? 0) > 2700)).toBe(true);
    });
  });

  it("takes the bracing away when an opening cuts the row", async () => {
    const more = { design: { bracing: { perStudLb: 200, anchorLb: 1500, stiffnessLbPerIn: 2000, anchored: ["bridge-1-start", "bridge-2-start"], source: "Synthetic detail 4/S-900" } } };
    const w = await wallOf(4877, more);
    expect((await read(w.model, w.set)).design.find((d) => d.target === "Common studs")?.unbracedMm).toBeLessThan(1220);
    const { model } = await run(w.model, (ctx) => { building.wallOpening(ctx, { wall: w.wall, along: ft(8), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" }); });
    const rows = (await read(model, w.set)).design.filter((d) => d.target.startsWith("Common studs"));
    expect(rows.some((d) => (d.unbracedMm ?? 0) > 2700)).toBe(true);
  });

  it("accepts a wall with every member and item settled, and a change to any of them makes it stale", async () => {
    const settled = { design: {
      seat: { gapIn: 0.125, source: "Synthetic note 6/S-001" },
      separately: Object.fromEntries((["connections", "anchorage", "top_track", "opening_track", "header_ends", "uplift", "lateral"] as const).map((k) => [k, `Synthetic calc, ${k}`])),
    } };
    const w = await wallOf(4877, settled, true);
    const r = await read(w.model, w.set);
    expect(r.unresolved).toEqual([]);
    expect(r).toMatchObject({ complete: true, engineering: "complete" });
    expect(r.members.every((m) => m.by)).toBe(true);
    const { model } = await accept(w.model, w.set);
    expect(await read(model, w.set)).toMatchObject({ choice: "current", acceptance: { state: "current", despite: null } });
    const later = async (body: (ctx: ScriptContext) => void) => (await read((await run(model, body)).model, w.set)).choice;
    expect(await later((ctx) => { building.wallOpening(ctx, { wall: w.wall, along: ft(12), sill: inch(36), width: inch(24), height: inch(36), mark: "N9" }); })).toBe("stale");
    const again = spec(w.wall, settled);
    const product = { designation: "600S162-54", maker: "TEST", fyKsi: 50, fuKsi: 65, source: "TEST sheet 1", status: "verified" as const, selected: true, dimensions: { lipIn: 0.4 } };
    expect(await later((ctx) => { structural.steelWall(ctx, { ...again, products: [product] }); })).toBe("stale");
    // A product nobody compared with its maker's document needs a reason too.
    const guess = await run(model, (ctx) => { structural.steelWall(ctx, { ...again, products: [{ ...product, status: "unverified" }] }); });
    expect(await read(guess.model, w.set)).toMatchObject({ engineering: "open", unresolved: [expect.stringContaining("not verified against its maker")] });
    await expect(accept(guess.model, w.set)).rejects.toThrow(/not verified/);
    expect(await later((ctx) => { structural.steelWall(ctx, { ...again, design: { ...again.design!, transversePsf: 16 } }); })).toBe("stale");
    expect(await later((ctx) => { structural.steelWall(ctx, again); })).toBe("current");
  });

  it("says a layout alone is not a design, and refuses an acceptance of one", async () => {
    const { model, wall } = await wallOf(4877);
    let set = "";
    const bare = await run(model, (ctx) => { const { design: _d, ...rest } = spec(wall); set = structural.steelWall(ctx, rest); });
    expect(await read(bare.model, set)).toMatchObject({ complete: true, engineering: "none" });
    await expect(accept(bare.model, set)).rejects.toThrow(/no loads/);
  });

  it("checks one member for its own loads, and no longer for the wall's", async () => {
    const w = await wallOf(4877, { design: { members: { "stud-4": { axialLb: 6000, uniformPlf: 20, source: "Synthetic girder reaction" } } } });
    const rows = (await read(w.model, w.set)).design;
    expect(rows.find((d) => d.target.startsWith("stud-4"))?.status).toBe("over");
    expect(rows.find((d) => d.target === "Common studs")?.status).not.toBe("over");
  });

  it("frames neither when a wall ends up with both materials, and says so on both", async () => {
    const w = await wallOf(4877);
    let wood = ""; let other = "";
    const two = await run(w.model, (ctx) => {
      other = building.wall(ctx, { level: w.level, from: { x: ft(0), y: ft(30) }, to: { x: ft(16), y: ft(30) }, thickness: inch(6.125), height: ft(9) });
      wood = structural.frameWall(ctx, { wall: other, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "non_bearing" });
    });
    // Point the wood set at the steel wall, as an edit or an import could.
    const { model } = await run(two.model, (ctx) => { ctx.edit({ type: "set_element_values", elementIds: [wood], values: { "struct.framing_wall_id": w.wall } } as Parameters<ScriptContext["edit"]>[0]); });
    const steel = await read(model, w.set);
    expect([steel.members.length, steel.findings.some((f) => f.code === "framed-in-wood")]).toEqual([0, true]);
    let codes: string[] = [];
    await run(model, (ctx) => { const r = structural.wallFraming(ctx, wood); codes = r.findings.map((f) => f.code); ctx.report("r", true); });
    expect(codes).toContain("framed-in-steel");
    const gone = await run(model, (ctx) => { ctx.edit({ type: "delete_elements", ids: [wood], policy: "disconnect" } as Parameters<ScriptContext["edit"]>[0]); });
    expect((await read(gone.model, w.set)).members.length).toBeGreaterThan(10);
  });

  it("draws, checks and weighs the selected product", async () => {
    const product = { designation: "600S162-54", maker: "TEST", fyKsi: 40, fuKsi: 55, source: "TEST sheet 1", status: "verified" as const, dimensions: { thicknessIn: 0.07 } };
    const w = await wallOf(4877);
    const of = async (selected: boolean) => read((await run(w.model, (ctx) => { structural.steelWall(ctx, { ...spec(w.wall), products: [{ ...product, selected }] }); })).model, w.set);
    const [listed, chosen, plain] = [await of(false), await of(true), await read(w.model, w.set)];
    const weight = (r: SteelWallInfo) => r.takeoff.find((t) => t.designation === "600S162-54")!.weightLb!;
    const stud = (r: SteelWallInfo) => r.design.find((d) => d.target === "Common studs")!.checks.find((c) => c.key === "bending")!.capacity!;
    expect([weight(listed), stud(listed)]).toEqual([weight(plain), stud(plain)]);
    expect(weight(chosen) / weight(plain)).toBeCloseTo(0.07 / 0.0566, 1);
    expect(stud(chosen)).not.toBeCloseTo(stud(plain), 0);
  });

  it("compares whole walls, lightest that works first, and changes nothing", async () => {
    const w = await wallOf(4877, { design: { studAxialLb: 900, seat: { gapIn: 0.125, source: "Synthetic note" } } }, true);
    let rows: ReturnType<typeof structural.steelWallOptions> = [];
    let verified: typeof rows = [];
    await run(w.model, (ctx) => {
      const options = [{ name: "54 mil" }, { name: "33 mil", stud: "600S162-33", track: "600T125-33" }, { name: "68 mil", stud: "600S162-68", track: "600T125-68" }, { name: "mixed depths", stud: "362S162-54" }];
      rows = structural.steelWallOptions(ctx, w.set, options);
      verified = structural.steelWallOptions(ctx, w.set, options, { verifiedOnly: true });
      ctx.report("r", true);
    });
    // 33 mil is lighter, and still ranks below one that passes. That one is open: this wall doesn't say who works out its screws, its anchors or its uplift.
    expect(rows.map((r) => [r.name, r.verdict])).toEqual([["68 mil", "open"], ["33 mil", "rejected"], ["54 mil", "rejected"], ["mixed depths", "rejected"]]);
    expect(rows.find((r) => r.name === "mixed depths")).toMatchObject({ verdict: "rejected", reasons: [expect.stringMatching(/not made for 362S162-54 studs/)] });
    expect(rows[0]!.reasons.join(" ")).toMatch(/screws.*anchorage.*state where uplift is worked out/);
    expect(rows[0]!.governs!.ratio).toBeLessThan(1);
    expect(verified.map((r) => r.verdict)).toEqual(Array(4).fill("rejected"));
  });

  it("checks a slip track as one, and never lets it carry axial load", async () => {
    const slip = { layout: { bearing: "non_bearing" as const, slipGapMm: 12.7, track: "600T200-54" }, design: { studAxialLb: 0, transversePsf: 5, trackFyKsi: 50 } };
    const top = async (more: typeof slip) => { const w = await wallOf(4877, more); return (await read(w.model, w.set)).design.find((d) => d.target === "Common studs")!; };
    const r = await top(slip);
    const c = r.checks.find((x) => x.key === "top")!;
    // wdt = 0.11 x 0.5^0.5 / 0.0566^1.5 + 5.5 = 11.28 in; 11.28 x 0.0566^2 x 50 / (4 x 0.5) / 2.80 = 0.322 kip, over the web's 0.29 or so.
    expect(c.clause).toMatch(/B3.2.5.2/);
    expect(c.capacity!).toBeLessThan(325);
    expect((await top({ ...slip, design: { ...slip.design, studAxialLb: 100 } })).status).toBe("not_checked");
    const { trackFyKsi: _f, ...noFy } = slip.design;
    expect((await top({ ...slip, design: noFy as typeof slip.design })).why).toMatch(/trackFyKsi/);
  });

  it("takes the lower of a slip track's leg and the stud's web by the wall's own method", async () => {
    // A 1/4 in gap at 12 in: the leg is 1013 lb over 2.80 or times 0.55, and the web 692 over 1.85 or times 0.80.
    for (const [method, lb, clause] of [["ASD", 362, /B3\.2\.5\.2$/], ["LRFD", 553, /S100 G5$/]] as const) {
      const w = await wallOf(4877, { layout: { bearing: "non_bearing", slipGapMm: 6.35, track: "600T200-54", spacingMm: 304.8 }, design: { method, studAxialLb: 0, transversePsf: 5, fyKsi: 33, trackFyKsi: 33 } });
      const c = (await read(w.model, w.set)).design.find((d) => d.target === "Common studs")!.checks.find((x) => x.key === "top");
      expect(c).toMatchObject({ capacity: expect.closeTo(lb, 0), clause: expect.stringMatching(clause) });
    }
  });

  it("spaces bridging by height, and stops where the rule does", async () => {
    const rows = async (heightFt: number) => {
      const w = await wallOf(3000, { layout: { bridging: { kind: "strap", widthIn: 1.5, mils: 33, rule: "height" } } }, false, heightFt);
      const r = await read(w.model, w.set);
      return [new Set(r.members.filter((m) => m.role === "strap").map((m) => m.key.split("-")[1])).size, r.findings.some((f) => f.code === "bridging-over-height")];
    };
    expect([await rows(8), await rows(9), await rows(10), await rows(12)]).toEqual([[1, false], [2, false], [2, false], [0, true]]);
  });

  it("counts screws from the framing and the stated sheets", async () => {
    const w = await wallOf(2438.4, {}, false, 8);
    const s = { size: "No. 8", source: "Synthetic schedule" };
    const { model } = await run(w.model, (ctx) => {
      structural.steelWall(ctx, { ...spec(w.wall), fasteners: { studToTrack: { ...s, perEnd: 2 }, layers: [{ face: "left", board: "Synthetic board", screw: s, sheetWidthIn: 48, sheetHeightIn: 96, edgeIn: 6, fieldIn: 12 }], wastePercent: 10 } });
    });
    const r = await read(model, w.set);
    const uprights = r.members.filter((m) => /stud/.test(m.role)).length;
    expect(uprights).toBe(7);
    expect(r.screws.map((x) => [x.use, x.net, x.order])).toEqual([["Studs to track", 28, 31], ["Synthetic board, left face", r.screws[1]!.net, Math.ceil(r.screws[1]!.net * 1.1 - 1e-9)]]);
    // Two 4 x 8 sheets at 16 in: 4 edge runs of 17 and 4 field runs of 9 (104), and 7 more along each track in each sheet (28).
    expect(r.screws[1]!.net).toBe(132);
  });

  it("holds makers' machines as unverified, each read from its maker's own page", () => {
    expect(new Set(CFS_ROLL_FORMERS.map((r) => r.maker)).size).toBe(4);
    for (const row of CFS_ROLL_FORMERS) {
      const rec = rollFormerRecord(row.id)!;
      expect(rec).toMatchObject({ status: "unverified" });
      expect([rec.revision, row.url.startsWith("https://")]).toEqual([`as read ${row.read}`, true]);
      expect(canRoll("350S162-43", 33, rec).answer).toBe("unverified");
    }
    // A yield limit is recorded only where a maker gives one for the whole thickness range.
    expect(CFS_ROLL_FORMERS.filter((r) => r.maxFyKsi).map((r) => r.id)).toEqual(["howick-4200", "scottsdale-kfs-1218", "scottsdale-kfs-1420", "scottsdale-kfs-1622", "scottsdale-kfd-2025", "pinnacle-x80i"]);
    const site = { FRAMECAD: "framecad.com", Howick: "howickltd.com", Scottsdale: "scottsdalesteelframes.com", Pinnacle: "pinnaclelgs.com" };
    for (const r of CFS_ROLL_FORMERS) expect([r.id, r.read, new URL(r.url).host.split(".").slice(-2).join(".")]).toEqual([r.id, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), site[r.maker]]);
    // Webs the pages list in inches stay in reach when somebody verifies the row.
    const verified = (id: string) => ({ ...rollFormerRecord(id)!, status: "verified" as const });
    for (const [id, stud] of [["howick-5600", "600S162-54"], ["howick-3200", "550S162-43"], ["pinnacle-x1-18ga", "362S162-43"], ["pinnacle-x1-14ga", "800S200-68"]] as const) expect(canRoll(stud, 50, verified(id)).answer).not.toBe("cannot");
    expect(canRoll("362S162-68", 50, verified("howick-3200")).answer).toBe("cannot");
    // 1.1 mm may count the zinc, so 43 mil steel (1.09 mm) sits too near its end to say.
    expect(canRoll("350S147-43", 33, { ...verified("scottsdale-70"), websIn: [3.5], flangeRangeIn: undefined }, [{ designation: "350S147-43", maker: "TEST", fyKsi: 33, source: "TEST", status: "verified", selected: true, dimensions: { lipIn: 0.375 } }])).toMatchObject({ answer: "unknown", reasons: expect.arrayContaining([expect.stringMatching(/43 mil is at the end of a thickness range that may include the coating/)]) });
    const checked = { ...rollFormerRecord("framecad-f325it")!, status: "verified" as const };
    expect(canRoll("550S162-43", 33, checked).answer).toBe("unknown");
    expect(canRoll("800S162-43", 33, checked).answer).toBe("cannot");
    expect(canRoll("350T125-43", 33, checked)).toMatchObject({ answer: "cannot", reasons: [expect.stringMatching(/flange/)] });
  });
});
