/**
 * @jest-environment node
 *
 * Showcase S-631: a room framed in cold-formed steel with one wood wall. The
 * members follow the walls and openings, corners between steel and wood don't
 * lap, strength is checked only under the recorded AISI editions, an
 * acceptance goes stale, and a guest gets boxes only.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildViewScene, commandSchema, executeCommand, playCopy, sheetProof, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { CFS_WALL_CATEGORY, CFS_WALL_CLASS, cfsSolids, cfsWallOf, cfsWallValues, readCfsWallSettings, wallFramingOf, type CfsWallSettingsInput } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { STEEL_FRAMING_GROUP, STEEL_FRAMING_IDS, STEEL_FRAMING_SHEET } from "../src/seed/showcase-steel-framing";

const model = guestStudy("showcase-s631", STEEL_FRAMING_GROUP);
const ids = STEEL_FRAMING_IDS;
const [south, , east] = ids.steel;
const el = (m: ModelState, id: string): BimElement => { const e = m.elements[id]; if (!e) throw new Error(`${id} missing`); return e; };
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const steel = (m: ModelState, id: string = south) => withModelStatePacks(m, () => cfsWallOf(m.elements, el(m, id), "imperial")!);
const lint = (m: ModelState) => withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.some((id) => (ids.steel as readonly string[]).includes(id))); });
const change = (m: ModelState, edit: (s: CfsWallSettingsInput) => CfsWallSettingsInput, id: string = south): ModelState => {
  const { settings: s } = readCfsWallSettings(el(m, id));
  const out = cfsWallValues(edit({ wallId: s.wallId!, layout: s.layout!, design: s.design!, products: s.products, ...(s.rollFormer ? { rollFormer: s.rollFormer } : {}), ...(s.fasteners ? { fasteners: s.fasteners } : {}), ...(s.systems ? { systems: s.systems } : {}) }));
  if ("refused" in out) throw new Error(out.refused);
  return run(model, { type: "set_element_values", elementIds: [id], values: out.values } as Command);
};
const without = (id: string) => run(model, { type: "delete_elements", ids: [id], policy: "disconnect" } as Command);

describe("Showcase S-631", () => {
  it("frames every steel wall completely and checks every member", () => {
    for (const id of ids.steel) expect(steel(model, id)).toMatchObject({ complete: true, code: { ok: true } });
    const r = steel(model);
    expect([...new Set(r.design.map((d) => `${d.target}: ${d.status}, ${d.why}`))].filter((x) => !x.includes(": ok,"))).toEqual([]);
    expect(new Set(r.coverage.map((c) => c.key)).size).toBe(r.members.length);
    // The south wall works out its uplift and its bracing. Passing members leave the others open while neither is settled.
    expect([r.engineering, r.unresolved]).toEqual(["complete", []]);
    expect([steel(model, east).engineering, steel(model, east).unresolved.length]).toEqual(["open", 2]);
    expect(r.items.filter((i) => i.status === "worked_out")).toHaveLength(6);
    for (const t of ["Common studs", "End studs", "Bridging as bracing", "Header at S631-D1, as assembled", "Jacks at S631-D1", "Kings at S631-D1", "Header at S631-N1, as assembled", "Jacks at S631-N1", "Kings at S631-N1"]) expect(r.design.map((d) => d.target)).toContain(t);
    expect(lint(model).filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
  });

  it("keeps steel and wood apart at the corners", () => {
    type Solid = { outline: readonly { x: number; y: number }[]; z0: number; z1: number };
    const span = (s: Solid) => { const xs = s.outline.map((p) => p.x); const ys = s.outline.map((p) => p.y); return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys), s.z0, s.z1] as const; };
    const all = ids.steel.map((id) => cfsSolids(steel(model, id)).map(span));
    const west = withModelStatePacks(model, () => wallFramingOf(model.elements, el(model, ids.wood))!);
    expect(west.complete).toBe(true);
    all.push(west.members.map((m) => span({ outline: m.outline, z0: m.z0, z1: m.z1 })));
    const clash: string[] = [];
    all.forEach((a, i) => all.slice(i + 1).forEach((b, j) => { for (const p of a) for (const q of b) if ([0, 2, 4].every((k) => Math.min(p[k + 1]!, q[k + 1]!) - Math.max(p[k]!, q[k]!) > 0.2)) clash.push(`${i} x ${i + 1 + j}: ${p.map(Math.round).join()} | ${q.map(Math.round).join()}`); }));
    expect(clash).toEqual([]);
  });

  it("follows the wall: a wider door moves its own members and leaves the window's ids alone", () => {
    const wider = run(model, { type: "set_opening_size", elementIds: [ids.openings[0]], widthMm: 1219 } as Command);
    const [a, b] = [steel(model), steel(wider)];
    const header = (r: typeof a) => r.members.find((m) => m.openingId === ids.openings[0] && m.role === "header")!;
    expect(header(b).lengthMm).toBeGreaterThan(header(a).lengthMm + 300);
    const windowIds = (r: typeof a) => r.members.filter((m) => m.openingId === ids.openings[1]).map((m) => m.id);
    expect(windowIds(b)).toEqual(windowIds(a));
  });

  it("checks nothing without the recorded edition, and says so", () => {
    for (const id of ids.records) {
      const r = steel(without(id));
      expect(r.members.length).toBeGreaterThan(20);
      expect(new Set(r.design.map((d) => d.status))).toEqual(new Set(["not_checked"]));
      expect(lint(without(id)).some((f) => f.rule === "struct.cfs_wall_review")).toBe(true);
    }
  });

  it("reports a member over its strength as an error, and an acceptance for other loads as stale", () => {
    const heavy = change(model, (s) => ({ ...s, design: { ...s.design!, studAxialLb: 12_000 } }));
    expect(steel(heavy).design.find((d) => d.target === "Common studs")?.status).toBe("over");
    expect(lint(heavy).filter((f) => f.rule === "struct.cfs_wall_inputs").length).toBeGreaterThan(0);
    const accepted = steel(model).digest;
    expect(steel(change(model, (s) => ({ ...s, design: { ...s.design!, acceptedFor: accepted } }))).choice).toBe("current");
    const later = change(model, (s) => ({ ...s, design: { ...s.design!, transversePsf: 25, acceptedFor: accepted } }));
    expect(steel(later).choice).toBe("stale");
    expect(steel(later).findings.map((f) => f.code)).toContain("choice-stale");
  });

  it("says a load that isn't stated is not checked, never zero", () => {
    const r = steel(change(model, (s) => ({ ...s, design: { ...s.design!, headerPlf: {} } })));
    expect(r.design.filter((d) => d.target.startsWith("Header")).map((d) => d.status)).toEqual(["not_checked", "not_checked"]);
  });

  it("frames nothing in a second set, a wall framed in wood, or a wall that is gone", () => {
    const again = (wallId: string) => {
      const { settings } = readCfsWallSettings(el(model, south));
      const out = cfsWallValues({ wallId, layout: settings.layout! });
      if ("refused" in out) throw new Error(out.refused);
      return run(model, { type: "create_element", elementId: "zz-second", levelId: "L1", kind: "component", category: CFS_WALL_CATEGORY, classId: CFS_WALL_CLASS, placement: { kind: "point", position: { x: 0, y: 0 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(out.values).filter(([, v]) => v !== null)) } as Command);
    };
    const code = (m: ModelState) => { const r = steel(m, "zz-second"); return [r.members.length, r.findings.find((f) => f.severity === "error")?.code]; };
    expect(code(again(ids.walls[0]))).toEqual([0, "duplicate-set"]);
    expect(code(again(ids.walls[3]))).toEqual([0, "framed-in-wood"]);
    expect(code(again("no-such-wall"))).toEqual([0, "wall-missing"]);
  });

  it("names a section its verified roll former can't make, and one nobody verified", () => {
    const machine = { machine: "TEST", kinds: ["stud" as const, "track" as const, "channel" as const], depthsIn: [1.5, 6] as [number, number], flangesIn: [0.5, 1.25, 1.625], lipIn: 0.5, mils: [54], maxFyKsi: 50, source: "TEST sheet", status: "verified" as const };
    expect(steel(change(model, (s) => ({ ...s, rollFormer: machine }))).findings.filter((f) => f.code === "cannot-roll").map((f) => f.subject)).toEqual(["800S162-54"]);
    expect(steel(change(model, (s) => ({ ...s, rollFormer: { ...machine, status: "unverified" } }))).findings.some((f) => f.code === "cannot-roll")).toBe(false);
  });

  it("draws the studs in plan", () => {
    expect(withModelStatePacks(model, () => buildViewScene(model, ids.plan).scene.primitives).length).toBeGreaterThan(40);
    expect(steel(model, east).members.length).toBeGreaterThan(8);
  });

  it("draws a guest the same steel, and gives no load, source or product", () => {
    withModelStatePacks(model, () => {
      const guest = playCopy(model, GUEST_STUDY).model;
      expect(steel(guest, south).members.length).toBeGreaterThan(8);
      expect(steel(guest, south).members.map((m) => m.boxes)).toEqual(steel(model, south).members.map((m) => m.boxes));
      expect(JSON.stringify(guest.elements[south])).not.toMatch(/Synthetic|studAxialLb|cfs_design|cfs_products|cfs_systems|coating/);
    });
  });

  it("prints with nothing overlapping or cut off", () => {
    const proof = sheetProof(model, STEEL_FRAMING_SHEET, { projectName: "Showcase" });
    expect(proof.findings.map((f) => `${f.kind}: ${f.message}`)).toEqual([]);
  });
});
