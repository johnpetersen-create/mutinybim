/**
 * @jest-environment node
 *
 * Showcase S-633: masonry on a stepped footing and on another masonry wall.
 * Every check made passes, each one fails when what it reads changes, a guest
 * gets no design, and nothing on the sheet overlaps, S-632's schedule included.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, commandSchema, executeCommand, playCopy, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { masonrySolids, masonryWallOf, masonryWallValues, readMasonryWallSettings, storedMasonryLayout, type MasonryWallSettingsInput } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { MASONRY_GROUP, MASONRY_SHEET } from "../src/seed/showcase-masonry";
import { MASONRY_SUPPORTS_IDS as ids, MASONRY_SUPPORTS_SHEET } from "../src/seed/showcase-masonry-supports";

const model = guestStudy("showcase-s633", MASONRY_GROUP);
const [stepped, lower, upper] = ids.masonry;
const read = (m: ModelState, id: string) => { const el = m.elements[id]; if (!el) throw new Error(`${id} missing`); return withModelStatePacks(m, () => masonryWallOf(m.elements, el, "imperial")!); };
const run = (m: ModelState, c: Command): ModelState => withUpgradePolicy(() => true, () => { const r = executeCommand(m, commandSchema.parse(c)); if (!r.ok) throw new Error(r.error.message); return r.model; });
const change = (id: string, edit: (s: MasonryWallSettingsInput) => MasonryWallSettingsInput): ModelState => {
  const { settings: s } = readMasonryWallSettings(model.elements[id]!);
  const out = masonryWallValues(edit({ wallId: s.wallId!, layout: storedMasonryLayout(s.layout!), design: s.design! }));
  if ("refused" in out) throw new Error(out.refused);
  return run(model, { type: "set_element_values", elementIds: [id], values: out.values } as Command);
};
const status = (m: ModelState, id: string, target: RegExp) => read(m, id).design.filter((d) => target.test(d.target)).map((d) => d.status);
const item = (m: ModelState, id: string, name: string) => read(m, id).items.find((i) => i.item === name)?.status;

describe("Showcase S-633", () => {
  it("lays every wall on what is under it and meets every check made", () => {
    for (const id of ids.masonry) {
      const r = read(model, id);
      expect(r).toMatchObject({ complete: true, support: { state: "supported" } });
      expect(r.design.filter((d) => d.status !== "ok").map((d) => `${d.target}: ${d.why}`)).toEqual([]);
      expect(r.unresolved).toEqual([expect.stringContaining("not verified against its maker")]);
    }
    expect(status(model, stepped, /^(Dowels in the|Strip) footing, /)).toEqual(["ok", "ok", "ok", "ok"]);
    expect([item(model, stepped, "base"), item(model, stepped, "top"), item(model, stepped, "anchors"), item(model, upper, "base"), item(model, upper, "top")]).toEqual(Array(5).fill("worked"));
  });

  it("opens each one again when what it reads changes", () => {
    // Nobody can say what the upper length's hooks meet once its footing's bars are gone. The other length is as it was.
    const bare = run(model, { type: "delete_elements", ids: [1, 2, 3, 4, 5, 6].map((i) => `s633-f2-bar-${i}`), policy: "disconnect" } as Command);
    expect(status(bare, stepped, /^Dowels in the footing, /)).toEqual(["ok", "not_checked"]);
    expect(item(bare, stepped, "base")).toBe("open");
    // More load on the upper wall is more on the lower one.
    const heavier = change(upper, (s) => ({ ...s, design: { ...s.design!, wall: { ...s.design!.wall!, axialPlf: 1100, ductilityAxialPlf: 1300 } } }));
    expect(status(heavier, lower, /^Load from wall/)).toEqual(["over"]);
    expect(read(heavier, lower).digest).not.toBe(read(model, lower).digest);
    const uplift = change(stepped, (s) => ({ ...s, design: { ...s.design!, top: { ...s.design!.top!, upliftPlf: 800 } } }));
    expect(status(uplift, stepped, /^Connection at the top/)).toEqual(["over"]);
    const category = change(stepped, (s) => ({ ...s, design: { ...s.design!, seismic: { category: "D", resists: true, source: "Synthetic" } } }));
    expect(status(category, stepped, /^Seismic/)).toEqual(["over"]);
  });

  it("ties the brick at its edges, flashes it at three places, and draws what a guest sees with none of the reasons", () => {
    const v = read(model, lower).veneer!;
    expect(v.quantities).toMatchObject({ edgeTies: 4, endDams: 6 });
    expect(new Set(v.flashing.map((f) => f.place))).toEqual(new Set(["base", "heads", "sills"]));
    const guest = withModelStatePacks(model, () => playCopy(model, GUEST_STUDY)).model;
    for (const id of ids.masonry) {
      expect(JSON.stringify(guest.elements[id])).not.toMatch(/Synthetic|fmPsi|Plf|Psf|seismic|masonry_design/);
      expect(masonrySolids(read(guest, id))).toEqual(masonrySolids(read(model, id)));
    }
  });

  it.each(["imperial", "metric"] as const)("prints both masonry sheets clear of the border in %s", (units) => {
    const drawing = units === "metric" ? run(model, { type: "set_model_unit_system", unitSystem: units, expected: "imperial" }) : model;
    for (const sheet of [MASONRY_SHEET, MASONRY_SUPPORTS_SHEET]) {
      expect(sheetProof(drawing, sheet, { projectName: "Showcase" }).findings.map((f) => `${f.kind} (${f.ids.join(", ")}): ${f.message}`)).toEqual([]);
      // Check the actual printed text as well as the proof of each table.
      const scene = withModelStatePacks(drawing, () => buildSheetSceneFor(drawing, sheet, { projectName: "Showcase", includeMarkups: true }));
      const low = scene.primitives.filter((p) => p.kind === "text" && p.at.y > 585);
      expect(low).toEqual([]);
      if (sheet === MASONRY_SUPPORTS_SHEET && units === "metric") {
        const plates = scene.primitives.flatMap((p) => p.kind === "text" && p.text.startsWith("Plate (") ? [p.text] : []);
        expect(plates).toHaveLength(4);
        for (const label of plates) expect(label).toContain("1 139 mm per bolt");
      }
    }
  });
});
