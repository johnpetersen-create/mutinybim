import { structural, type SteelFloorSpec } from "@permitzip/bim-script";
import { cfsDeckFasteners, readCfsDeckSettings } from "../src";
import { playCopy } from "@permitzip/bim-kernel";
import { DESIGN, edit, failure, floor, IN, read, roof } from "./fixtures/steel-deck";

const s = (perPlace: number) => ({ size: "No. 10-16", perPlace, source: "Synthetic detail" });
const pairs = { size: "No. 10-16", source: "Synthetic detail" };
const design = { ...DESIGN, pairTies: { spacingIn: 12, gaugeIn: 6, tensionLb: 450, source: "Synthetic" } } satisfies SteelFloorSpec["design"];
const STRAP = { widthIn: 1.5, mils: 54 };
const row = (m: Awaited<ReturnType<typeof floor>>, id: string, use: string) => cfsDeckFasteners(read(m, id)).find((r) => r.use === use);

describe("screws of a steel floor or roof", () => {
  it("counts each joint of the framing times what is stated, with waste", async () => {
    const m = await floor({ spec: { design, fasteners: { joints: { tail_header: s(8), header_trimmer: s(12) }, pairs, wastePercent: 10 } } });
    const r = read(m, "SF");
    const beams = new Map(r.members.map((x) => [x.beam, x]));
    const headers = [...beams.values()].filter((b) => b.role === "header");
    const tails = [...beams.values()].filter((b) => b.role === "tail_joist");
    expect([headers.length, tails.length > 0]).toEqual([2, true]);
    // Each header hangs at both ends, and each tail joist from one header.
    expect(row(m, "SF", "Header to trimmer")).toMatchObject({ places: 4, net: 48, order: 53 });
    expect(row(m, "SF", "Tail to header")).toMatchObject({ places: tails.length, net: tails.length * 8, order: Math.ceil(tails.length * 8 * 1.1 - 1e-9) });
    // Two rows along each pair, an end screw as well.
    const doubled = [...beams.values()].filter((b) => b.plies === 2);
    const places = doubled.reduce((n, b) => n + Math.ceil(b.lengthMm / IN / 12 - 1e-6) + 1, 0);
    expect(row(m, "SF", "Between pairs back to back")).toMatchObject({ places, net: places * 2 });
  });

  it("lists a joint nobody stated screws for, and invents nothing", async () => {
    const m = await floor({ spec: { fasteners: { joints: { tail_header: s(8) }, pairs } } });
    expect(row(m, "SF", "Header to trimmer")).toEqual({ use: "Header to trimmer", places: 4, screw: null, source: null, net: null, order: null });
    // No spacing between the halves was stated either.
    expect(row(m, "SF", "Between pairs back to back")).toMatchObject({ net: null, order: null });
    expect(cfsDeckFasteners(read(await floor(), "SF"))).toEqual([]);
    expect(await failure(m, (ctx) => { structural.steelFloor(ctx, { floor: "FL2", layout: read(m, "SF").settings.floor as SteelFloorSpec["layout"], fasteners: { wastePercent: 5 } }); })).toContain("states no screw");
  });

  it("counts a strap at each flange it crosses, once a pair", async () => {
    const m = await floor({ holes: [], layout: { bridging: { ...STRAP, rowsMm: [96 * IN] } }, spec: { fasteners: { bridging: s(2) } } });
    const joists = new Set(read(m, "SF").members.filter((x) => x.role === "joist").map((x) => x.beam)).size;
    const straps = read(m, "SF").members.filter((x) => x.role === "strap").length;
    expect(straps).toBeGreaterThan(0);
    expect(row(m, "SF", "Bridging strap to each member")).toMatchObject({ places: joists * 2, net: joists * 4 });
  });

  it("counts a roof's rafters at the wall and the ridge, and both ends of its posts", async () => {
    const m = await roof({ spec: { fasteners: { joints: { rafter_wall: s(6), rafter_ridge: s(8), post_ends: s(4) } } } });
    const beams = [...new Map(read(m, "SR").members.map((x) => [x.beam, x])).values()];
    const rafters = beams.filter((b) => b.role === "rafter").length;
    expect(row(m, "SR", "Rafter to ridge")).toMatchObject({ places: rafters, net: rafters * 8 });
    expect(cfsDeckFasteners(read(m, "SR")).map((r) => r.places * (r.net === null ? 0 : 1)).reduce((a, b) => a + b, 0)).toBe(rafters * 2 + 2 * beams.filter((b) => b.role === "post").length);
  });

  it("leaves an acceptance alone, and stays with the owner", async () => {
    const plain = await floor({ spec: { design } });
    const counted = await edit(plain, (ctx) => { structural.steelFloor(ctx, { floor: "FL2", layout: read(plain, "SF").settings.floor as SteelFloorSpec["layout"], design, fasteners: { pairs } }); });
    expect(read(counted, "SF").digest).toBe(read(plain, "SF").digest);
    const guest = playCopy(counted).model.elements;
    expect(guest.SF && readCfsDeckSettings(guest.SF).settings.fasteners).toBeNull();
    expect(JSON.stringify(guest)).not.toContain("No. 10-16");
  });
});
