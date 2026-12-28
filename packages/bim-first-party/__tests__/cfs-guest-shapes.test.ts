/**
 * @jest-environment node
 *
 * A guest sees the steel that is there. A selected product rolled to its own
 * sizes was drawn at the generic ones in a guest's copy, which had no
 * products. The copy now holds the drawn sizes and nothing else of a product.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildViewScene, commandSchema, executeCommand, playCopy, updatePlayCopy, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { cfsSolids, cfsStrapSolids, cfsWallFramingIndex, cfsWallOf, cfsWallValues, readCfsWallSettings, type CfsWallSettingsInput } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { STEEL_FRAMING_GROUP, STEEL_FRAMING_IDS } from "../src/seed/showcase-steel-framing";

const showcase = guestStudy("cfs-guest", STEEL_FRAMING_GROUP);
const south = STEEL_FRAMING_IDS.steel[0];
type Product = NonNullable<CfsWallSettingsInput["products"]>[number];

const run = (m: ModelState, cmd: Command): ModelState => withUpgradePolicy(() => true, () => {
  const r = executeCommand(m, commandSchema.parse(cmd));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
});
const set = (m: ModelState, edit: Partial<CfsWallSettingsInput>): ModelState => withModelStatePacks(m, () => {
  const s = readCfsWallSettings(m.elements[south]!).settings;
  const out = cfsWallValues({ wallId: s.wallId!, layout: s.layout!, design: s.design!, products: s.products, ...(s.fasteners ? { fasteners: s.fasteners } : {}), ...edit });
  if ("refused" in out) throw new Error(out.refused);
  return run(m, { type: "set_element_values", elementIds: [south], values: out.values } as Command);
});
const layout = readCfsWallSettings(showcase.elements[south]!).settings.layout!;
const product = (designation: string, dimensions: Product["dimensions"], more: Partial<Product> = {}): Product => ({
  designation, maker: "SECRETMAKER", productId: "SECRETID-9", fyKsi: 57, fuKsi: 71, coating: "SECRETCOAT", source: "SECRETSOURCE", revision: "SECRETREV", status: "verified", selected: true, ...(dimensions ? { dimensions } : {}), ...more,
});
/** Each size apart from the generic one, webs still paired. Synthetic: no maker rolls these. */
const PRODUCTS: Product[] = [
  product(layout.stud, { webIn: 5.9, flangeIn: 1.8, lipIn: 0.62, radiusIn: 0.12, thicknessIn: 0.06 }),
  product(layout.track, { webIn: 5.9, flangeIn: 1.4, radiusIn: 0.2, thicknessIn: 0.065 }),
  product(layout.header!, { webIn: 7.8, flangeIn: 1.7, lipIn: 0.55, thicknessIn: 0.061 }),
  ...(layout.bridging?.designation ? [product(layout.bridging.designation, { webIn: 1.4, flangeIn: 0.55, thicknessIn: 0.058 })] : []),
];
const at = (m: ModelState) => withModelStatePacks(m, () => {
  const r = cfsWallOf(m.elements, m.elements[south]!, "imperial")!;
  return {
    boxes: r.members.map((x) => [x.key, x.boxes]), solids: cfsSolids(r), complete: r.complete, depth: cfsWallFramingIndex(m.elements).get(r.wallId!)?.depthMm,
    others: STEEL_FRAMING_IDS.steel.slice(1).map((id) => cfsSolids(cfsWallOf(m.elements, m.elements[id]!, "imperial")!)),
  };
});
const guestOf = (m: ModelState): ModelState => withModelStatePacks(m, () => playCopy(m, GUEST_STUDY).model);
const sent = (m: ModelState): BimElement & { values?: Record<string, unknown> } => guestOf(m).elements[south] as never;
const shapes = (m: ModelState): unknown => {
  const v = Object.entries(sent(m).values ?? {}).filter(([k]) => k.startsWith("struct.cfs_shapes")).map(([, x]) => String(x)).join("");
  return v ? JSON.parse(v) : null;
};
const made = set(showcase, { products: PRODUCTS });

it("draws a guest a selected product's own steel, not the generic section", () => {
  const host = at(made);
  expect(host.complete).toBe(true);
  expect(host.solids).not.toEqual(at(showcase).solids);
  expect(at(guestOf(made))).toEqual(host);
});

it.each(PRODUCTS.flatMap((p) => Object.keys(p.dimensions!).map((k) => [p.designation, k] as const)))("matches the host when only %s's %s differs", (designation, key) => {
  const p = PRODUCTS.find((x) => x.designation === designation)!;
  const one = { [key]: p.dimensions![key as keyof typeof p.dimensions] };
  // A web of its own leaves the pair unmatched, so its partner's goes with it.
  const pair = key === "webIn" && [layout.stud, layout.track].includes(designation) ? [layout.stud, layout.track] : [designation];
  const m = set(showcase, { products: pair.map((d) => product(d, one)) });
  expect(at(m).complete).toBe(true);
  expect(at(guestOf(m))).toEqual(at(m));
});

it("draws the same plan", () => {
  // Plan views stay with the host, so the guest's steel is put in the host's plan.
  const plan = (m: ModelState) => withModelStatePacks(m, () => buildViewScene(m, STEEL_FRAMING_IDS.plan).scene.primitives);
  const swapped = { ...made, elements: { ...made.elements, [south]: { ...made.elements[south]!, values: sent(made).values } } } as ModelState;
  expect(plan(swapped)).toEqual(plan(made));
  expect(plan(made)).not.toEqual(plan(showcase));
});

it("sends the drawn dimensions and nothing else of the products, loads or checks", () => {
  const el = sent(made);
  expect(Object.keys(el.values ?? {}).filter((k) => !/^struct\.(cfs_wall_id|cfs_layout(_\d+)?|cfs_shapes(_\d+)?|cfs_drawing_only)$/.test(k))).toEqual([]);
  const s = shapes(made) as Record<string, Record<string, number>>;
  expect(Object.keys(s).sort()).toEqual(PRODUCTS.map((p) => p.designation).sort());
  for (const d of Object.values(s)) expect(Object.keys(d).filter((k) => !["webIn", "flangeIn", "lipIn", "radiusIn", "thicknessIn"].includes(k))).toEqual([]);
  // Not only in this record: nowhere in what the guest is given.
  expect(JSON.stringify(guestOf(made))).not.toMatch(/SECRET|fyKsi|fuKsi|studAxialLb|transversePsf|headerPlf|loadSource|cfs_design|cfs_products|cfs_fasteners|cfs_roll_former/);
  const guest = readCfsWallSettings(el).settings;
  expect([guest.design, guest.products, guest.rollFormer, guest.fasteners]).toEqual([null, [], null, null]);
});

it("sends no size that isn't drawn", () => {
  expect(shapes(showcase)).toBeNull();
  // Not selected, the same as the designation, or for a section this wall has none of.
  expect(shapes(set(showcase, { products: [product(layout.stud, { flangeIn: 1.9 }, { selected: false })] }))).toBeNull();
  expect(shapes(set(showcase, { products: [product(layout.stud, undefined)] }))).toBeNull();
  expect(shapes(set(showcase, { products: [product(layout.stud, { webIn: 6, flangeIn: 1.625, lipIn: 0.5 })] }))).toBeNull();
  expect(shapes(set(showcase, { products: [product("362S200-68", { flangeIn: 1.9 })] }))).toBeNull();
  // A header's or a track's bend radius draws nothing, and a track is laid as deep as its stud.
  expect(shapes(set(showcase, { products: [product(layout.track, { webIn: 6.05, radiusIn: 0.2 })] }))).toBeNull();
  expect(shapes(set(showcase, { products: [product(layout.header!, { radiusIn: 0.3 })] }))).toBeNull();
  // A stud's limits its punchouts, and only then goes.
  const radius = [product(layout.stud, { radiusIn: 0.12 })];
  expect(shapes(set(showcase, { products: radius }))).toEqual({ [layout.stud]: { radiusIn: 0.12 } });
  const { punchouts: _, bridging: __, ...solid } = layout;
  expect(shapes(set(showcase, { layout: solid, products: radius }))).toBeNull();
});

it("sends a track's web only where the pair wouldn't be framed without it, and nothing where it doesn't fit", () => {
  // 0.4 in under the designation's 6 in: matched to each other, and to nothing generic.
  const pair = set(showcase, { products: [product(layout.stud, { webIn: 5.6 }), product(layout.track, { webIn: 5.6 })] });
  expect(shapes(pair)).toEqual({ [layout.stud]: { webIn: 5.6 }, [layout.track]: { webIn: 5.6 } });
  expect(at(guestOf(pair))).toEqual(at(pair));
  const misfit = set(showcase, { products: [product(layout.track, { webIn: 5.9 })] });
  expect([at(misfit).boxes, at(guestOf(misfit)).boxes, shapes(misfit)]).toEqual([[], [], null]);
});

it("lays nothing where a product's bends leave no flat web for the punchouts, as for the host", () => {
  const narrow = { ...layout, stud: "250S162-54", track: "250T125-54", punchouts: { ...layout.punchouts!, widthIn: 1.6 } };
  const members = (m: ModelState) => at(m).boxes.length;
  expect(members(set(showcase, { layout: narrow }))).toBeGreaterThan(0);
  const m = set(showcase, { layout: narrow, products: [product(narrow.stud, { radiusIn: 0.44 })] });
  expect([members(m), members(guestOf(m))]).toEqual([0, 0]);
});

it("keeps a header's size back until an opening uses it, and follows the opening", () => {
  const own = [product(layout.header!, { webIn: 7.8 })];
  let m = set(showcase, { products: own });
  expect(shapes(m)).toEqual({ [layout.header!]: { webIn: 7.8 } });
  let copy = withModelStatePacks(m, () => playCopy(m, GUEST_STUDY));
  for (const id of STEEL_FRAMING_IDS.openings) {
    m = run(m, { type: "delete_elements", ids: [id], policy: "disconnect" } as Command);
    copy = withModelStatePacks(m, () => updatePlayCopy(copy, m, [id])?.copy ?? playCopy(m, GUEST_STUDY));
    expect(copy.model.elements[south]).toEqual(sent(m));
  }
  expect(shapes(m)).toBeNull();
});

it("follows the product: another size, another selection, or none", () => {
  let now = made;
  let copy = withModelStatePacks(now, () => playCopy(now, GUEST_STUDY));
  const seen: unknown[] = [at(now).solids];
  const steps: Product[][] = [
    PRODUCTS.map((p) => (p.designation === layout.stud ? { ...p, dimensions: { ...p.dimensions, flangeIn: 1.95 } } : p)),
    [product(layout.stud, { flangeIn: 1.95 }, { selected: false }), product(layout.stud, { flangeIn: 1.5 }, { maker: "SECRETOTHER" })],
    [],
  ];
  for (const products of steps) {
    now = set(now, { products });
    const next = withModelStatePacks(now, () => updatePlayCopy(copy, now, [south]));
    if (!next) throw new Error("a change of product needs no new copy");
    copy = next.copy;
    expect(next.change.put.map((e) => e.id)).toContain(south);
    // The copy is changed in place; a guest applies the change to a model of their own.
    expect(at({ ...copy.model, elements: { ...copy.model.elements } })).toEqual(at(now));
    expect(JSON.stringify(copy.model)).not.toMatch(/SECRET/);
    seen.push(at(now).solids);
  }
  expect(new Set(seen.map((s) => JSON.stringify(s))).size).toBe(4);
  expect(at(now)).toEqual(at(showcase));
});

it("ignores sent sizes beside products or loads, so a set never draws one size and checks another", () => {
  const el = made.elements[south] as BimElement & { values: Record<string, unknown> };
  const forged = { ...el, values: { ...el.values, "struct.cfs_shapes": JSON.stringify({ [layout.stud]: { flangeIn: 3 } }) } } as BimElement;
  expect(readCfsWallSettings(forged).settings.shapes).toEqual({});
});

describe("bracing panels", () => {
  const systems: NonNullable<CfsWallSettingsInput["systems"]> = { panels: [{
    kind: "strap", name: "SECRETPANEL", fromMm: 0, toMm: 1240, shearLb: 4321, combination: "SECRETCOMBO", loadSource: "SECRETSOURCE", basis: "other", strap: { widthIn: 3, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 2, source: "SECRETSOURCE" },
    chord: { count: 1, gravityLb: 987, leastGravityLb: 654, lyIn: 48, ltIn: 48, bracingSource: "SECRETSOURCE" }, holdDown: { availableLb: 8765, stretchIn: 0.1, source: "SECRETSOURCE" },
  }] };
  const m = set(showcase, { systems });
  const straps = (x: ModelState) => withModelStatePacks(x, () => cfsStrapSolids(cfsWallOf(x.elements, x.elements[south]!, "imperial")!));
  it("draws a guest the same straps, and sends where they are and nothing of what they carry", () => {
    expect(straps(m)).toHaveLength(4);
    expect(straps(guestOf(m))).toEqual(straps(m));
    expect(JSON.stringify(guestOf(m))).not.toMatch(/SECRET|shearLb|holdDown|cfs_systems/);
    expect(JSON.stringify(sent(m))).not.toMatch(/4321|987|654|8765/);
    // S-631's own bay is on one face. A wall with no bay has none.
    expect([straps(guestOf(showcase)).length, straps(guestOf(set(showcase, { systems: undefined }))).length]).toEqual([2, 0]);
  });
  it("runs each strap from one end of the bay to the other, whole between the tracks", () => {
    const read = withModelStatePacks(m, () => cfsWallOf(m.elements, m.elements[south]!, "imperial")!);
    const [low, high] = [read.baseMm + Math.min(...read.members.map((x) => x.z0)), read.baseMm + Math.max(...read.members.map((x) => x.z1))];
    for (const s of straps(m)) {
      const z = (base: number, p: { x: number; y: number }) => base + s.tilt0.rise.x * (p.x - s.tilt0.at.x) + s.tilt0.rise.y * (p.y - s.tilt0.at.y);
      expect(Math.min(...s.outline.map((p) => z(s.z0, p)))).toBeCloseTo(low, 3);
      expect(Math.max(...s.outline.map((p) => z(s.z1, p)))).toBeCloseTo(high, 3);
    }
  });
});

it("tells a guest the loads and checks are not shared, never that there are none", () => {
  const said = (x: ModelState) => withModelStatePacks(x, () => { const r = cfsWallOf(x.elements, x.elements[south]!, "imperial")!; return [...r.unresolved, ...r.findings.map((f) => f.message)].join(" "); });
  expect(said(guestOf(showcase))).toMatch(/shares the drawing only/);
  expect(said(guestOf(showcase))).not.toMatch(/No loads are stated|no loads are stated/);
  expect(said(showcase)).not.toMatch(/shares the drawing only/);
  expect(said(set(showcase, { design: undefined }))).toMatch(/No loads are stated/);
});
