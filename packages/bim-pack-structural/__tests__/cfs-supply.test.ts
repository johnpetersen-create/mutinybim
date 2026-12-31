// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Thin sections in strong steel (CFS-P5-06). Sections thinner than 54 mil are usually stocked at 33 ksi, so a generic
 * one checked in stronger steel stays incomplete until somebody confirms that section in that grade, with a source.
 * That is about what can be bought: no strength changes with it. Confirmations and products here are synthetic.
 */
import { structural, type SteelFramingSearch } from "@permitzip/bim-script";
import { cfsKeptSearch } from "../src";
import { steelSupply } from "../src/cfs/cfs-supply";
import { ask, compare, HOLDS, inGrade50, S, steelWall } from "./fixtures/steel-choices";
import { edit, failure, IN } from "./fixtures/steel-deck";

type Steel = NonNullable<NonNullable<SteelFramingSearch["carries"]>["steel"]>;
const WIND = { studAxialLb: 100, transversePsf: 35, servicePsf: 35 };
const QUOTE = "Synthetic supplier's quote 12";
const search = (steel?: Steel, more: SteelFramingSearch = {}): SteelFramingSearch => ({ studs: ["600S162-43"], ...more, carries: { studLoad: S, evidence: HOLDS, ...(steel ? { steel } : {}) } } as SteelFramingSearch);
/** The sections a choice still needs confirmed, as "section fy/fu". */
const wanted = (reasons: readonly string[]) => reasons.flatMap((x) => (x.startsWith("Not known to be available") ? [...x.matchAll(/(\S+) with Fy ([\d.]+) and Fu ([\d.]+) ksi/g)].map((m) => `${m[1]} ${m[2]}/${m[3]}`) : []));
const first = async (q: SteelFramingSearch, m = steelWall({}, WIND)) => (await compare(await m, "SW", q)).candidates[0]!;
const PAIR = ["600S162-43", "600T125-43"];

describe("a generic section thinner than 54 mil in steel over 33 ksi", () => {
  it("stays incomplete, and says that it is about supply", async () => {
    const m = await steelWall({}, WIND);
    const r = await compare(m, "SW", search());
    const c = r.candidates[0]!;
    expect([c.standing, wanted(c.reasons), r.recommended]).toEqual(["incomplete", ["600S162-43 50/65", "600T125-43 50/65"], null]);
    expect(c.reasons.join(" ")).toMatch(/about supply, not a limit on its strength/);
    expect(await failure(m, (ctx) => void structural.applySteelFraming(ctx, "SW", { id: c.id, basis: r.basis, search: search() }))).toMatch(/doesn't pass \(incomplete\)/);
  });

  it("is checked the same whether it can be had or not", async () => {
    const [open, sure] = [await first(search()), await first(search(inGrade50(...PAIR)))];
    expect(sure.standing).toBe("feasible");
    expect([open.governs, open.amounts]).toEqual([sure.governs, sure.amounts]);
  });

  it("passes when each section is confirmed, and prints by whom", async () => {
    const c = await first(search(inGrade50(...PAIR)));
    expect(c.carried).toEqual(expect.arrayContaining([`600S162-43 can be had with Fy 50 and Fu 65 ksi: ${QUOTE}`, `600T125-43 can be had with Fy 50 and Fu 65 ksi: ${QUOTE}`]));
  });

  it("needs nothing at 33 ksi or at 54 mil", async () => {
    const grade33 = { steels: [{ name: "Grade 33", fyKsi: 33, fuKsi: 45, trackFuKsi: 45, source: S }] };
    expect(wanted((await first(search(undefined, grade33))).reasons)).toEqual([]);
    expect(wanted((await first(search(undefined, { studs: ["600S162-54"] }))).reasons)).toEqual([]);
  });
});

describe("a confirmation", () => {
  it("is for one section: not its track, another flange, depth or thickness", async () => {
    expect(wanted((await first(search(inGrade50("600S162-43")))).reasons)).toEqual(["600T125-43 50/65"]);
    for (const other of ["600S200-43", "800S162-43", "600S162-33", "600S162-54"]) expect(wanted((await first(search(inGrade50(other, "600T125-43")))).reasons)).toEqual(["600S162-43 50/65"]);
    // The other way round: thicker steel that was confirmed says nothing of thinner.
    expect(wanted((await first(search(inGrade50(...PAIR), { studs: ["600S162-33"] }), steelWall())).reasons)).toEqual(["600S162-33 50/65", "600T125-33 50/65"]);
  });

  it("is for one grade, by both of its strengths", async () => {
    const at = (fyKsi: number, fuKsi: number) => PAIR.map((section) => ({ section, fyKsi, fuKsi, source: QUOTE }));
    for (const [fy, fu] of [[40, 55], [57, 65], [50, 60]] as const) expect(wanted((await first(search(at(fy, fu)))).reasons)).toEqual(["600S162-43 50/65", "600T125-43 50/65"]);
    // A search that lists another grade asks about that one, though the first is confirmed.
    const steels = [{ name: "Grade 40", fyKsi: 40, fuKsi: 55, trackFuKsi: 55, source: S }];
    expect(wanted((await first(search(inGrade50(...PAIR), { steels }))).reasons)).toEqual(["600S162-43 40/55", "600T125-43 40/55"]);
    expect((await first(search(at(40, 55), { steels }))).standing).toBe("feasible");
  });

  it("has to say where it comes from, for a section that can be read", async () => {
    const m = await steelWall({}, WIND);
    const no = (steel: unknown) => failure(m, (ctx) => void structural.optimizeSteelFraming(ctx, "SW", { studs: ["600S162-43"], carries: { steel } } as never));
    expect(await no([{ section: "600S162-43", fyKsi: 50, fuKsi: 65 }])).toMatch(/source/);
    expect(await no([{ section: "600S162-43", fyKsi: 50, fuKsi: 65, source: " " }])).toMatch(/source/);
    expect(await no([{ section: "600S162-43", fuKsi: 65, source: QUOTE }])).toMatch(/fyKsi/);
    expect(await no([{ section: "all of them", fyKsi: 50, fuKsi: 65, source: QUOTE }])).toMatch(/not a section's designation/);
    // One sentence for every section, as it was at first, isn't taken.
    expect(await no("All of it is ordered at 50 ksi")).toMatch(/steel/);
  });

  it("stays with the framing it was used for", async () => {
    const m = await steelWall({}, WIND);
    const q = search(inGrade50(...PAIR));
    const r = await compare(m, "SW", q);
    const next = await edit(m, (ctx) => { structural.applySteelFraming(ctx, "SW", { id: r.recommended!, basis: r.basis, search: q }); });
    expect(JSON.stringify(cfsKeptSearch(next.elements.SW!).kept)).toContain("quote 12");
    expect((await compare(next, "SW")).current.standing).toBe("feasible");
    // Compared again by a search that says nothing of it, it is open again.
    expect(wanted((await compare(next, "SW", search())).current.reasons)).toEqual(["600S162-43 50/65", "600T125-43 50/65"]);
  });
});

describe("where the thin section comes from", () => {
  it("asks for one that was there already, when the grade or only the spacing changes", async () => {
    const thin = () => steelWall({ stud: "600S162-43", track: "600T125-43" }, { ...WIND, fyKsi: 33, fuKsi: 45, trackFuKsi: 45 });
    const steels = [{ name: "Grade 50", fyKsi: 50, fuKsi: 65, trackFuKsi: 65, source: S }];
    const c = await first({ steels, carries: { evidence: HOLDS } }, thin());
    expect([c.standing, wanted(c.reasons)]).toEqual(["incomplete", ["600S162-43 50/65", "600T125-43 50/65"]]);
    const spaced = await first({ spacingsMm: [12 * IN], carries: { studLoad: S, evidence: HOLDS } }, steelWall({ stud: "600S162-43", track: "600T125-43" }, WIND));
    expect(wanted(spaced.reasons)).toEqual(["600S162-43 50/65", "600T125-43 50/65"]);
  });

  it("goes by a verified product's document, and not by one that nobody checked", async () => {
    const product = (designation: string, status: "verified" | "unverified", fyKsi = 50, fuKsi = 65) => ({ designation, maker: "TEST", fyKsi, fuKsi, source: "TEST sheet 3", status, selected: true, dimensions: {}, ...(status === "verified" ? { checked: { on: "2026-12-30", record: "Synthetic record", how: "document" as const } } : {}) });
    const of = (products: object[]) => first(search(), steelWall({}, WIND, { products } as never));
    expect((await of(PAIR.map((x) => product(x, "verified")))).standing).toBe("feasible");
    // Of the two, the track has no product.
    expect(wanted((await of([product("600S162-43", "verified")])).reasons)).toEqual(["600T125-43 50/65"]);
    expect(wanted((await of(PAIR.map((x) => product(x, "unverified")))).reasons)).toEqual(["600S162-43 50/65", "600T125-43 50/65"]);
    // Its own strength is what it is checked in, whatever steel the wall states.
    const weak = await of(PAIR.map((x) => product(x, "verified", 33, 45)));
    expect(weak.sections.find((x) => x.designation === "600S162-43")).toMatchObject({ fyKsi: 33, evidence: "verified product" });
  });

  it("asks the same of the older list of wall options", async () => {
    const rows = await ask(await steelWall({}, WIND), (ctx) => structural.steelWallOptions(ctx, "SW", [{ name: "as is" }, { name: "43 mil", stud: "600S162-43", track: "600T125-43" }]));
    expect(rows.map((x) => [x.name, x.verdict])).toEqual([["as is", "fits"], ["43 mil", "open"]]);
    expect(wanted(rows[1]!.reasons)).toEqual(["600S162-43 50/65", "600T125-43 50/65"]);
  });

  it("leaves out what is thick, weak or can't be read", () => {
    const used = [["600S162-54", 50], ["600S162-43", 33], ["STRAP", 50], ["600S162-33", 33.5]] as const;
    const { open, carried } = steelSupply(used.map(([designation, fyKsi]) => ({ designation, fyKsi, fuKsi: 65 })), [], []);
    expect([wanted(open), carried]).toEqual([["600S162-33 33.5/65"], []]);
  });
});
