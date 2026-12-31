/**
 * @jest-environment node
 *
 * Showcase S-634 to S-638, S-640 and S-656: floors and roofs framed in cold-formed steel. The
 * members follow the floor, roof and walls, every check is worked out, wood
 * can't frame the same floor, and a guest gets the drawn steel and no more.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, commandSchema, executeCommand, lineJoinsOf, playCopy, sheetProof, signedPolygonArea, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { cfsDeckOf, cfsDeckValues, cfsKeptSearch, compareCfsFraming, readCfsDeckSettings, type CfsFloorSettingsInput } from "@permitzip/bim-pack-structural";
import { blocksOver, GUEST_STUDY, guestStudy } from "../testing/showcase";
import { STEEL_DECK_CHOICES, STEEL_DECKS, STEEL_DECKS_GROUP, STEEL_DECK_SETTINGS, STEEL_DECK_SHEETS, STEEL_TRUSSES } from "../src/seed/showcase-steel-decks";

const model = guestStudy("showcase-s635", STEEL_DECKS_GROUP);
type Key = keyof typeof STEEL_DECKS;
const KEYS = Object.keys(STEEL_DECKS) as Key[];
const el = (m: ModelState, id: string): BimElement => { const e = m.elements[id]; if (!e) throw new Error(`${id} missing`); return e; };
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const deck = (m: ModelState, key: Key) => withModelStatePacks(m, () => cfsDeckOf(m.elements, el(m, STEEL_DECKS[key].set), "imperial")!);
const lint = (m: ModelState) => {
  const mine = new Set<string>(Object.values(STEEL_DECKS).flatMap((d) => [d.host, d.set, ...d.supports]));
  for (const id of STEEL_TRUSSES) mine.add(id);
  return withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.some((id) => mine.has(id))); });
};
const without = (id: string) => run(model, { type: "delete_elements", ids: [id], policy: "disconnect" } as Command);

describe("Showcase S-634 to S-638, S-640 and S-656", () => {
  it.each(KEYS)("frames the %s completely, with every member and connection checked", (key) => {
    const r = deck(model, key);
    // S-636 names a product nobody has checked against its maker's document, and says so.
    const unresolved = key === "ell" ? ["The selected product for 1000S162-54 is not verified against its maker's document"] : [];
    expect(r).toMatchObject({ complete: true, engineering: unresolved.length ? "open" : "complete", unresolved });
    expect(r.rows.filter((x) => x.status !== "ok").map((x) => `${x.target} ${x.status}`)).toEqual([]);
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  it("S-638: the walls under the hip roof fill their corners, drawn to the outside of the room", () => {
    const outlines = STEEL_DECKS.hip.supports.map((id) => lineJoinsOf(model.elements, id)?.outline ?? []);
    const drawn = outlines.reduce((sum, o) => sum + Math.abs(signedPolygonArea([...o])), 0);
    // 30 by 24 ft outside, 5 1/2 in. thick.
    const [w, d, t] = [360 * 25.4, 288 * 25.4, 5.5 * 25.4];
    expect(drawn / (w * d - (w - 2 * t) * (d - 2 * t))).toBeCloseTo(1, 4);
  });

  it("shows the roles each study is there for", () => {
    const roles = (k: Key) => new Set<string>(deck(model, k).members.map((m) => m.role));
    for (const r of ["joist", "tail_joist", "header", "trimmer", "rim_track", "band_track", "girder", "post", "blocking"]) expect([...roles("rect")]).toContain(r);
    for (const r of ["rafter", "ridge_beam", "post"]) expect([...roles("gable")]).toContain(r);
    for (const r of ["hip_rafter", "jack_rafter", "ridge_beam"]) expect([...roles("hip")]).toContain(r);
    for (const r of ["tail_rafter", "header", "trimmer"]) expect([...roles("shed")]).toContain(r);
    for (const r of ["valley_rafter", "jack_rafter", "ridge_beam"]) expect([...roles("cross")]).toContain(r);
    expect(deck(model, "lean").members.some((m) => m.skew)).toBe(true);
    for (const r of ["rafter_tie", "ridge_board"]) expect([...roles("tied")]).toContain(r);
    // Supplier's trusses, and nothing framed in their place.
    expect([deck(model, "truss").trusses?.length, deck(model, "truss").members.length]).toEqual([11, 0]);
  });

  it("S-635: braces and stiffened webs are checked from what is stated, printed, and lost with the statement", () => {
    const [r, input] = [deck(model, "rect"), STEEL_DECK_SETTINGS.rect as CfsFloorSettingsInput];
    const rows = (d: typeof r, key: string) => d.rows.flatMap((x) => x.checks.filter((c) => c.key === key).map((c) => ({ ...c, target: x.target })));
    const girder = (d: typeof r) => rows(d, "support_1").find((c) => c.target.startsWith("Girder"))!;
    for (const key of ["brace", "brace_connection", "brace_anchor"]) { expect(rows(r, key).length).toBeGreaterThan(0); expect(rows(r, key).every((c) => c.status === "ok" && c.ratio! > 0)).toBe(true); }
    expect(girder(r).clause).toMatch(/F5\.1/);
    const set = (design: object) => {
      const out = cfsDeckValues({ ...input, design: { ...input.design!, ...design } } as CfsFloorSettingsInput);
      if ("refused" in out) throw new Error(out.refused);
      return deck(run(model, { type: "set_element_values", elementIds: [STEEL_DECKS.rect.set], values: out.values } as Command), "rect");
    };
    // An edit is seen at once: nothing of the first design is kept.
    const bare = set({ stiffeners: {} });
    expect(girder(bare).clause).toMatch(/G5/);
    expect(girder(bare).ratio!).toBeGreaterThan(girder(r).ratio!);
    const drawn = set({ bracing: { topIn: "held", bottomIn: 84, source: "Synthetic" } });
    expect(rows(drawn, "brace_anchor")).toEqual([]);
    expect(drawn.findings.some((f) => f.code === "brace-force")).toBe(true);
    expect(set({ bracing: { ...input.design!.bracing!, holds: { ...input.design!.bracing!.holds!, anchorLb: 1 } } }).engineering).toBe("over");
  });

  it.each(["rect", "gable"] as const)("the choices kept on the %s are compared again from the model, and what it has is the lightest that passes", (key) => {
    const was = readCfsDeckSettings(el(model, STEEL_DECKS[key].set)).settings;
    const r = withModelStatePacks(model, () => compareCfsFraming(model.elements, el(model, STEEL_DECKS[key].set), cfsKeptSearch(el(model, STEEL_DECKS[key].set)).kept!.search, "imperial"));
    if ("refused" in r) throw new Error(r.refused);
    expect(r).toMatchObject({ outcome: "keep", stops: [], current: { standing: "feasible" } });
    // Everything lighter was checked, and each says why it doesn't pass.
    const lighter = r.candidates.filter((c) => c.amounts.weightLb! < r.current.amounts.weightLb! - 0.01);
    expect(lighter.length).toBeGreaterThan(0);
    for (const c of lighter) { expect(c.standing).not.toBe("feasible"); expect(c.reasons.length).toBeGreaterThan(0); }
    // Comparing changed nothing.
    expect(readCfsDeckSettings(el(model, STEEL_DECKS[key].set)).settings).toEqual(was);
    const sheet = STEEL_DECK_SHEETS[key];
    const drawn = JSON.stringify(withModelStatePacks(model, () => buildSheetSceneFor(model, sheet, { projectName: "Showcase" }))).toUpperCase();
    const words = [...drawn.matchAll(/"TEXT":"([^"]*)"/g)].map((m) => m[1]).join(" ");
    for (const said of ["AS FIRST DRAWN", "IN THE MODEL", "FAILS", STEEL_DECK_CHOICES[key]!.first![key === "rect" ? "joist" : "rafter"] as string]) expect(words).toContain(said);
  });

  it("raises no error in the model check", () => {
    expect(lint(model).filter((f) => f.severity === "error").map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
  });

  it("reports a lost wall and a lost beam, and never calls the framing complete", () => {
    for (const [key, id] of [["rect", STEEL_DECKS.rect.supports[0]], ["ell", STEEL_DECKS.ell.supports[2]], ["shed", STEEL_DECKS.shed.supports[1]]] as const) {
      const m = without(id);
      expect(deck(m, key).complete).toBe(false);
      expect(deck(m, key).engineering).not.toBe("complete");
      // These elements alone: checking the whole Showcase again takes a minute each time.
      const ids = new Set<string>([STEEL_DECKS[key].host, STEEL_DECKS[key].set, ...STEEL_DECKS[key].supports]);
      const few = { ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([k]) => ids.has(k))) } as ModelState;
      expect(lint(few).filter((f) => f.severity === "error").map((f) => f.rule)).toContain("struct.cfs_deck_inputs");
    }
  });

  it("checks no member without the recorded edition", () => {
    const r = deck(without("det-code-structural-aisi-s100"), "rect");
    expect(r.members.length).toBe(deck(model, "rect").members.length);
    expect(r.rows.filter((x) => !x.target.startsWith("Connection") && x.status === "ok")).toEqual([]);
    const ids = new Set<string>([STEEL_DECKS.rect.host, STEEL_DECKS.rect.set, ...STEEL_DECKS.rect.supports]);
    const few = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([k]) => ids.has(k))) } as ModelState;
    expect(lint(few).map((f) => `${f.severity} ${f.rule}`)).toContain("warning struct.cfs_deck_review");
  });

  it("gives a guest the drawn steel, and none of the loads, strengths, products or sources", () => {
    const input = STEEL_DECK_SETTINGS.rect as CfsFloorSettingsInput;
    const design = input.design!;
    const out = cfsDeckValues({ ...input, design: { ...design, bracing: { ...design.bracing!, holds: { ...design.bracing!.holds!, source: "SECRETHOLD" } }, stiffeners: { "G1-1": { ...design.stiffeners!["G1-1"]!, source: "SECRETSTIFF" } } }, products: [{ designation: "1000S162-54", maker: "SECRETMAKER", productId: "SECRETID-9", fyKsi: 57, fuKsi: 71, coating: "SECRETCOAT", source: "SECRETSOURCE", revision: "SECRETREV", status: "verified", selected: true, dimensions: { webIn: 10, flangeIn: 1.7, lipIn: 0.55, radiusIn: 0.12, thicknessIn: 0.06 } }] } as CfsFloorSettingsInput);
    if ("refused" in out) throw new Error(out.refused);
    const m = run(model, { type: "set_element_values", elementIds: [STEEL_DECKS.rect.set], values: out.values } as Command);
    // A general link must not reveal an isolated study. Sharing its view gives only the drawn steel.
    const hidden = withModelStatePacks(m, () => playCopy(m).model);
    for (const { set, host, supports } of Object.values(STEEL_DECKS)) {
      for (const id of [set, host, ...supports]) expect(hidden.elements[id]).toBeUndefined();
    }
    const guest = withModelStatePacks(m, () => playCopy(m, GUEST_STUDY).model);
    const steel = (s: ModelState, k: Key) => deck(s, k).members.map((x) => [x.key, x.pieces]);
    expect(steel(m, "rect")).not.toEqual(steel(model, "rect"));
    for (const k of KEYS) expect(steel(guest, k)).toEqual(steel(m, k));
    const sets = JSON.stringify(KEYS.map((k) => el(guest, STEEL_DECKS[k].set)));
    expect(sets).not.toMatch(/SECRET|Synthetic|fyKsi|fuKsi|Psf|availableLb|upliftLb|loadSource|G60|strengthLb|membersPerAnchor|stiffener|350S162-97|cfs_search|carries/);
    expect(JSON.stringify(guest)).not.toMatch(/SECRET/);
  });

  it("reports and prints both the angled floor and valley roof bracing gaps in the model units", () => {
    const metric = run(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
    for (const key of ["lean", "cross"] as const) {
      const read = withModelStatePacks(metric, () => cfsDeckOf(metric.elements, el(metric, STEEL_DECKS[key].set), "metric")!);
      const gap = read.findings.find((f) => f.code === "bracing-not-drawn")?.message;
      expect(gap).toMatch(/every [\d .]+ mm along the (joists|rafters)\..*up to [\d ]+ mm\./);
    }
    expect(sheetProof(metric, STEEL_DECK_SHEETS.cross, { projectName: "Showcase" }).findings).toEqual([]);
  });

  it("prints each sheet with nothing overlapping or cut off", () => {
    for (const id of Object.values(STEEL_DECK_SHEETS)) expect(sheetProof(model, id, { projectName: "Showcase" }).findings.map((f) => `${id} ${f.kind}: ${f.message}`)).toEqual([]);
    for (const id of Object.values(STEEL_DECK_SHEETS)) expect(blocksOver(model, id)).toEqual([]);
  });
});
