/** @jest-environment node */
import { modelFileText, parseModelFile } from "@permitzip/bim-cli";
import { asElementId } from "@permitzip/bim-kernel";
import { GEOTECH_COMMAND, type BoringLog } from "../src";
import { LOG, M, placeBoring, Site } from "./fixtures/site";

const contactOf = (site: Site) => site.read().contacts[0]!;

describe("where a contact sits", () => {
  it("puts a contact 3 m down a hole with its collar at 100 m at 97 m", () => {
    const site = new Site();
    site.boring();
    expect(site.read().contacts).toHaveLength(1);
    expect(contactOf(site)).toMatchObject({ depth: 3, above: "Made ground", below: "Dense sand", elevationMm: 97 * M, modelZMm: 97 * M });
  });

  it("reads the same 97 m through the site's datum, with the model height shifted by project zero", () => {
    const site = new Site().datum("NAVD88", 95);
    site.boring({ collar: { elevation: 100, unit: "m", datum: "navd 88" } });
    expect(site.read().overlay).toMatchObject({ status: "placed", elevationsIn: "NAVD88" });
    expect(contactOf(site)).toMatchObject({ elevationMm: 97 * M, modelZMm: 2 * M });
  });

  it("keeps US survey feet and international feet apart", () => {
    const site = new Site();
    site.boring({ collar: { elevation: 5000, unit: "ftUS", datum: "project" }, depthUnit: "ft", totalDepth: 10, layers: [{ top: 0, bottom: 10, description: "Clay" }], samples: [] });
    const read = site.read();
    expect(read.overlay).toMatchObject({ collarElevationMm: expect.closeTo(5000 * (1_200_000 / 3937), 6) });
    expect(read.intervals[0]).toMatchObject({ bottomElevationMm: expect.closeTo(5000 * (1_200_000 / 3937) - 3048, 6) });
    expect(read.totalDepth).toBe(10);
  });

  it("does not move when its level moves", () => {
    const site = new Site();
    site.boring();
    site.ok({ type: "update_level", levelId: "L1", elevationMm: 1500 });
    expect(contactOf(site).modelZMm).toBe(97 * M);
  });
});

describe("cover from proposed grade", () => {
  it("shows 4 m of cover after grade goes from 100 to 101 m, and leaves the contact at 97 m", () => {
    const site = new Site();
    site.boring();
    site.grade(100);
    expect(site.read().grade).toMatchObject({ status: "read", elevationMm: 100 * M, surfaceId: "gs-proposed" });
    expect(contactOf(site)).toMatchObject({ elevationMm: 97 * M, coverMm: 3 * M });
    const record = site.model.elements[asElementId("b1")];
    site.grade(101);
    expect(contactOf(site)).toMatchObject({ elevationMm: 97 * M, coverMm: 4 * M });
    expect(site.model.elements[asElementId("b1")]).toBe(record);
  });

  it("is negative where the cut goes below the contact, never zero", () => {
    const site = new Site();
    site.boring();
    site.grade(96);
    expect(contactOf(site).coverMm).toBe(-1 * M);
  });

  it("is unknown, with the reason, where no proposed ground covers the hole", () => {
    const site = new Site();
    site.boring({}, { x: 50 * M, y: 0 });
    site.grade(100);
    site.grade(100, "gs-existing", "existing", 80);
    expect(site.read().grade).toMatchObject({ status: "not_read", reason: expect.stringContaining("No proposed ground") });
    expect(contactOf(site)).toMatchObject({ elevationMm: 97 * M, coverMm: null });
  });

  it("is unknown where two proposed surfaces disagree at the hole", () => {
    const site = new Site();
    site.boring();
    site.grade(100);
    site.grade(101, "gs-other");
    expect(site.read().grade).toMatchObject({ status: "not_read", reason: expect.stringContaining("disagree") });
    expect(contactOf(site).coverMm).toBeNull();
  });
});

describe("a datum with no tie", () => {
  const blocked = (site: Site, says: RegExp) => {
    const read = site.read();
    expect(read.overlay).toMatchObject({ status: "blocked", reason: expect.stringMatching(says) });
    expect(read.contacts[0]).toMatchObject({ depth: 3, elevationMm: null, modelZMm: null, coverMm: null, loggedElevationMm: 97 * M });
  };

  it("blocks a boring in a different datum with no conversion, and says why", () => {
    const site = new Site().datum("NAVD88", 95);
    site.boring({ collar: { elevation: 100, unit: "m", datum: "NGVD29" } });
    site.grade(100);
    blocked(site, /NGVD29.*NAVD88.*no conversion/);
  });

  it("blocks a boring when the site names the datum but gives project zero no height in it", () => {
    const site = new Site().datum("NAVD88", 0);
    site.boring({ collar: { elevation: 100, unit: "m", datum: "NAVD88" } });
    blocked(site, /project zero/);
  });

  it("blocks a boring in a named datum when the site has none", () => {
    const site = new Site();
    site.boring({ collar: { elevation: 100, unit: "m", datum: "NAVD88" } });
    blocked(site, /site has no vertical datum/);
  });

  it("places it with a stated conversion, and keeps the logged elevation", () => {
    const site = new Site().datum("NAVD88", 95);
    site.boring({ collar: { elevation: 100, unit: "m", datum: "NGVD29", conversion: { to: "NAVD88", add: -0.5, unit: "m", source: "Synthetic benchmark sheet" } } });
    expect(contactOf(site)).toMatchObject({ elevationMm: 96.5 * M, loggedElevationMm: 97 * M, modelZMm: 1.5 * M });
  });

  it("ignores a conversion that ends in some other datum", () => {
    const site = new Site().datum("NAVD88", 95);
    site.boring({ collar: { elevation: 100, unit: "m", datum: "NGVD29", conversion: { to: "IGLD85", add: 0.2, unit: "m", source: "Synthetic" } } });
    blocked(site, /IGLD85/);
  });
});

describe("a log that can't be right is refused by name", () => {
  const layers = (...rows: [number, number, string][]): Partial<BoringLog> => ({ layers: rows.map(([top, bottom, description]) => ({ top, bottom, description })) });
  it.each<[string, Partial<BoringLog>, RegExp]>([
    ["a layer with its bottom above its top", layers([5, 3, "Soft clay"]), /B-1.*Soft clay.*bottom.*above its top/],
    ["a layer with no thickness", layers([3, 3, "Soft clay"]), /Soft clay.*no thickness/],
    ["overlapping layers", layers([0, 3, "Made ground"], [2.5, 10, "Dense sand"]), /Made ground.*Dense sand.*overlap/],
    ["overlapping layers given deepest first", layers([2.5, 10, "Dense sand"], [0, 3, "Made ground"]), /Made ground.*Dense sand.*overlap/],
    ["a layer past the hole's end", layers([0, 3, "Made ground"], [3, 12, "Dense sand"]), /Dense sand.*past the hole's end/],
    ["a layer above the collar", layers([-1, 3, "Made ground"]), /Made ground.*above the collar/],
    ["a sloped hole", { tiltDeg: 10 }, /B-1.*slopes 10.*vertical/],
    ["a sample past the hole's end", { samples: [{ id: "S9", top: 9, bottom: 11 }] }, /S9.*past the hole's end/],
    ["water below the hole's end", { water: [{ depth: 11, date: "2026-03-02", method: "Open hole" }] }, /2026-03-02.*past the hole's end/],
    ["water on a date that doesn't exist", { water: [{ depth: 2, date: "2026-02-30", method: "Open hole" }] }, /2026-02-30.*isn't a date/],
    ["no depth", { totalDepth: 0 }, /B-1.*depth/],
    ["a conversion from a datum to itself", { collar: { elevation: 1, unit: "m", datum: "NAVD88", conversion: { to: "NAVD 88", add: 1, unit: "m", source: "x" } } }, /itself/],
  ])("%s", (_, log, says) => {
    expect(new Site().refusal(placeBoring(log))).toMatch(says);
  });

  it("refuses a second boring with a name already in the model", () => {
    const site = new Site();
    site.boring();
    expect(site.refusal(placeBoring({}, { x: 5000, y: 0 }, "b2"))).toMatch(/B-1.*already/);
  });

  it("refuses the same things when a log is revised, and keeps the record when it isn't refused", () => {
    const site = new Site();
    site.boring();
    expect(site.refusal({ type: GEOTECH_COMMAND.reviseBoring, id: "b1", log: { ...LOG, ...layers([5, 3, "Soft clay"]) } })).toMatch(/Soft clay/);
    site.ok({ type: GEOTECH_COMMAND.reviseBoring, id: "b1", log: { ...LOG, ...layers([0, 4, "Made ground"], [4, 10, "Dense sand"]) } });
    expect(contactOf(site).elevationMm).toBe(96 * M);
  });
});

describe("what wasn't logged stays unknown", () => {
  it("shows a gap between two layers, above the first and below the last", () => {
    const site = new Site();
    site.boring({ layers: [{ top: 1, bottom: 3, description: "Made ground" }, { top: 5, bottom: 9, description: "Dense sand" }] });
    const read = site.read();
    expect(read.intervals.map((i) => [i.kind, i.top, i.bottom])).toEqual([["gap", 0, 1], ["layer", 1, 3], ["gap", 3, 5], ["layer", 5, 9], ["gap", 9, 10]]);
    expect(read.contacts).toEqual([]);
  });

  it("keeps every water reading in the order logged, and never gives one level", () => {
    const water = [
      { depth: 2.1, date: "2026-03-02", method: "Open hole, during drilling" },
      { depth: 4.6, date: "2026-03-03", method: "Open hole, 24 h" },
      { depth: null, date: "2026-03-10", method: "Standpipe" },
    ];
    const site = new Site();
    site.boring({ water });
    const read = site.read();
    expect(read.water.map(({ depth, date, method }) => ({ depth, date, method }))).toEqual(water);
    expect(read.water.map((w) => w.elevationMm)).toEqual([97_900, 95_400, null]);
    expect(Object.keys(read).filter((k) => /water/i.test(k))).toEqual(["water"]);
  });
});

it("undo, then save and reopen, gives exactly the first answer", () => {
  const site = new Site().datum("NAVD88", 95);
  site.boring({ collar: { elevation: 100, unit: "m", datum: "NAVD88" }, water: [{ depth: 2.1, date: "2026-03-02", method: "Open hole" }] });
  site.grade(5);
  const first = site.read();
  expect(first.contacts[0]).toMatchObject({ elevationMm: 97 * M, coverMm: 3 * M });
  const raised = site.grade(6);
  expect(site.read().contacts[0]!.coverMm).toBe(4 * M);
  const revised = site.ok({ type: GEOTECH_COMMAND.reviseBoring, id: "b1", log: { ...LOG, totalDepth: 20 } });
  site.ok({ type: "undo", revision: revised });
  site.ok({ type: "undo", revision: raised });
  expect(site.read()).toEqual(first);
  const reopened = parseModelFile(modelFileText(site.model), "site.mutiny.json");
  expect(site.read("b1", reopened)).toEqual(first);
});
