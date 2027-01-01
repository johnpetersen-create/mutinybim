/** @jest-environment node */
import { diggsBoringLog, MAX_DIGGS_CHARS, readDiggs, type DiggsBorings, type DiggsRead, GEOTECH_PACK_READS } from "../src";
import { diggsFile, LAYER, LAYERS, READING, type DiggsParts } from "./fixtures/diggs";
import { M, placeBoring, Site } from "./fixtures/site";

function read(parts: DiggsParts = {}): DiggsRead {
  const done = readDiggs(diggsFile(parts), "made-up.xml");
  if (!done.ok) throw new Error(done.refused);
  return done;
}
const hole = (parts: DiggsParts = {}) => read(parts).holes[0]!;
const lineOf = (text: string, words: string) => text.slice(0, text.indexOf(words)).split("\n").length;

describe("one borehole", () => {
  it("reads its own depth, not the last one in the file", () => {
    const { holes, notes } = read();
    expect(holes.map((h) => [h.id, h.name, h.totalDepth?.value, h.totalDepth?.unit])).toEqual([["hole-1", "X-1", 30.5, "ft"]]);
    expect(notes).toContainEqual({ line: lineOf(diggsFile(), "<Sounding"), message: expect.stringMatching(/Sounding.*C-1.*isn't a borehole/) });
  });

  it("keeps the collar in US survey feet and the depths in feet", () => {
    expect(hole().collar).toMatchObject({ elevation: 700.5, unit: "ftUS", datum: "NGVD29" });
    const made = diggsBoringLog(hole());
    expect(made).toMatchObject({ ok: true, log: { collar: { elevation: 700.5, unit: "ftUS", datum: "NGVD29" }, depthUnit: "ft", totalDepth: 30.5 } });
  });

  it("reads a coordinate system named on the point that holds the position", () => {
    const srs = /( srsDimension="3" srsName="[^"]+" uomLabels="[^"]+" axisLabels="[^"]+")/;
    const moved = diggsFile().replace(/<PointLocation><gml:pos( srsDimension="3"[^>]+)>/, "<PointLocation$1><gml:pos>");
    expect(moved).toMatch(srs);
    const done = readDiggs(moved);
    expect(done).toMatchObject({ ok: true, holes: [{ collar: { unit: "ftUS", datum: "NGVD29" } }] });
  });

  it("reads layers, samples, both water readings and the logger", () => {
    const made = diggsBoringLog(hole());
    if (!made.ok) throw new Error(made.problems.join());
    expect(made.log.layers).toEqual([
      { top: 0, bottom: 9, description: "Loose silty sand", code: "SM" },
      { top: 9, bottom: 20, description: "Stiff clay & silt", code: "CL" },
      { top: 20, bottom: 30.5, description: "Weathered shale" },
    ]);
    expect(made.log.samples).toEqual([{ id: "SS-1", type: "driven", top: 1.5, bottom: 3, result: "recovery 1.1 ft" }]);
    expect(made.log.water).toEqual([
      { depth: 6, date: "2026-03-02T00:00:00", method: "At time of drilling" },
      { depth: 7.5, date: "2026-03-03", method: "One day after" },
    ]);
    expect(made.log.stopped).toEqual({ reason: "not_recorded" });
    expect(made.log.source).toEqual({ document: "made-up.xml, borehole hole-1, line 3", loggedBy: "A. Nobody" });
  });

  it("goes into a model as a boring once a person gives its position, blocked until the datums are tied", () => {
    const made = diggsBoringLog(hole());
    if (!made.ok) throw new Error(made.problems.join());
    const site = new Site().datum("NAVD88", 200);
    site.ok(placeBoring(made.log));
    expect(site.read().overlay).toMatchObject({ status: "blocked", reason: expect.stringMatching(/NGVD29.*NAVD88/) });
    const tied = new Site().datum("NGVD29", 200);
    tied.ok(placeBoring(made.log));
    expect(tied.read().contacts[0]?.elevationMm).toBeCloseTo(700.5 * (1_200 / 3937) * M - 9 * 304.8, 6);
  });
});

describe("what it doesn't understand is said with its line", () => {
  const notesOf = (parts: DiggsParts) => read(parts).notes;

  it("says when a total depth is turned into the unit of the depths", () => {
    const parts = { depth: '<totalMeasuredDepth uom="m">12.192</totalMeasuredDepth>' };
    expect(notesOf(parts)).toContainEqual({ line: lineOf(diggsFile(parts), "<totalMeasuredDepth"), message: expect.stringMatching(/12\.192 m.*40 ft/) });
  });

  it("names the parts of a file, and of a logger's record, that it has no use for", () => {
    const text = diggsFile().replace("<samplingFeature>", "<documentInformation/><project/><samplingFeature>").replace("<gml:name>A. Nobody</gml:name>", "<gml:name>A. Nobody</gml:name><address/>");
    const done = readDiggs(text);
    expect(done.ok && done.notRead.map((n) => n.element)).toEqual(["Diggs/documentInformation", "Diggs/project", "BusinessAssociate/address"]);
  });

  it("names every element it passed over, with each line it is on", () => {
    const parts = { inHole: "<boreholePurpose>Landslide</boreholePurpose>", after: "\n<measurement><Test/></measurement>\n<measurement/>" };
    const text = diggsFile(parts);
    const measured = lineOf(text, "<measurement");
    expect(read(parts).notRead).toEqual([
      { element: "Borehole/boreholePurpose", lines: [lineOf(text, "<boreholePurpose")] },
      { element: "Diggs/measurement", lines: [measured, measured + 1] },
    ]);
  });

  it("asks which set of layers to use when a file describes the hole twice", () => {
    const twice = { after: `<observation><LithologySystem gml:id="lith-2"><samplingFeatureRef xlink:href="#hole-1"/>${LAYERS}</LithologySystem></observation>` };
    expect(diggsBoringLog(hole(twice))).toMatchObject({ ok: false, problems: expect.arrayContaining([expect.stringMatching(/2 sets of layers.*lith-1.*lith-2/)]) });
    expect(diggsBoringLog(hole(twice), { system: "lith-2" })).toMatchObject({ ok: true, log: { layers: { length: 3 } } });
  });

  it("leaves out a layer measured along another line, and says so", () => {
    const parts = { layers: `${LAYERS}\n${LAYER(0, 5, "From a standpipe", "", "lsr-pipe")}` };
    expect(hole(parts).layers).toHaveLength(3);
    expect(notesOf(parts)).toContainEqual({ line: lineOf(diggsFile(parts), "lsr-pipe"), message: expect.stringMatching(/#lsr-pipe/) });
  });

  it("notes a driller's remark at one depth, and blocks the log when it may be a layer with no end", () => {
    const remark = (depth: number) => LAYER(depth, 0, "Hard drilling").replace(/\s+0<\/gml:posList>/, "</gml:posList>");
    const inside = { layers: `${LAYERS}${remark(12)}` };
    expect(notesOf(inside)).toContainEqual({ line: expect.any(Number), message: expect.stringMatching(/Hard drilling.*one depth, 12, .*inside a layer/) });
    expect(diggsBoringLog(hole(inside))).toMatchObject({ ok: true, log: { layers: { length: 3 } } });
    const endless = { layers: `${LAYER(0, 9, "Loose silty sand")}${remark(9)}` };
    expect(diggsBoringLog(hole(endless))).toMatchObject({ ok: false, problems: [expect.stringMatching(/layer is missing.*end may be missing/)] });
  });

  it("doesn't guess a unit it doesn't know", () => {
    const parts = { depth: '<totalMeasuredDepth uom="fathom">5</totalMeasuredDepth>' };
    expect(hole(parts).totalDepth).toMatchObject({ value: 5, uom: "fathom", unit: null });
    expect(diggsBoringLog(hole(parts))).toMatchObject({ ok: false, problems: [expect.stringMatching(/X-1.*fathom/)] });
  });

  it("doesn't pick between two total depths", () => {
    const parts = { depth: '<totalMeasuredDepth uom="ft">30.5</totalMeasuredDepth><totalMeasuredDepth uom="ft">12</totalMeasuredDepth>' };
    expect(hole(parts).totalDepth).toBeNull();
    expect(notesOf(parts)).toContainEqual({ line: expect.any(Number), message: expect.stringMatching(/2 total depths/) });
  });

  it("won't make a log with a water reading that has no date, rather than drop the reading", () => {
    const water = READING(6, "", "At time of drilling");
    expect(hole({ water }).water).toMatchObject([{ depth: 6, date: null }]);
    expect(diggsBoringLog(hole({ water }))).toMatchObject({ ok: false, problems: [expect.stringMatching(/water.*no date/)] });
  });
});

describe("a hole that isn't vertical, or can't be shown to be", () => {
  it("refuses a centre line that wanders", () => {
    const made = diggsBoringLog(hole({ centreLine: "10.5 20.25 700.5 10.5001 20.25 670" }));
    expect(made).toMatchObject({ ok: false, problems: [expect.stringMatching(/X-1.*slopes/)] });
  });

  it("refuses a stated plunge that isn't straight down, whatever the centre line shows", () => {
    expect(hole({ inHole: '<plunge uom="dega">-90</plunge>' }).shape).toBe("vertical");
    expect(diggsBoringLog(hole({ inHole: '<plunge uom="dega">-80</plunge>' }))).toMatchObject({ ok: false, problems: [expect.stringMatching(/plunge is -80 dega/)] });
  });

  it("says so when the centre line and the depth disagree", () => {
    expect(read({ centreLine: "10.5 20.25 700.5 10.5 20.25 650" }).notes).toContainEqual({ line: expect.any(Number), message: expect.stringMatching(/centre line is 50\.5.*30\.5/) });
  });

  it("refuses depths that don't start at the collar", () => {
    const made = diggsBoringLog(hole({ centreLine: "10.5 20.25 701.5 10.5 20.25 671" }));
    expect(made).toMatchObject({ ok: false, problems: [expect.stringMatching(/starts at 701\.5.*700\.5/)] });
  });
});

describe("files it won't read", () => {
  const refusal = (text: string) => { const done = readDiggs(text); if (done.ok) throw new Error("it was read"); return done.refused; };

  it("refuses external entities and never expands one", () => {
    expect(refusal(diggsFile().replace("<Diggs", '<!DOCTYPE Diggs [<!ENTITY x SYSTEM "file:///etc/passwd">]>\n<Diggs').replace("Loose silty sand", "&x;"))).toMatch(/document type declaration/);
  });
  it("refuses an oversized file before reading it", () => {
    expect(refusal(diggsFile() + " ".repeat(MAX_DIGGS_CHARS))).toMatch(/larger than/);
  });
  it("refuses XML that is broken, with the line, and XML that isn't DIGGS", () => {
    expect(refusal(diggsFile().replace("</Diggs>", ""))).toMatch(/isn't closed \(line \d+\)/);
    expect(refusal("<LandXML/>")).toMatch(/LandXML.*isn't a DIGGS file/);
  });
  it("refuses a file that uses one id for two holes", () => {
    expect(refusal(diggsFile({ after: '<samplingFeature><Borehole gml:id="hole-1"/></samplingFeature>' }))).toMatch(/hole-1.*lines 3 and \d+/);
  });
  it("names the first few of many ids used twice, not every one", () => {
    const many = Array.from({ length: 500 }, (_, i) => `<samplingFeature><Borehole gml:id="h-${i}"/></samplingFeature>`.repeat(2)).join("");
    const words = refusal(diggsFile({ after: many }));
    expect(words).toMatch(/h-0 .*and 495 more/);
    expect(words.length).toBeLessThan(1_000);
  });
});

describe("the read a script asks", () => {
  const site = new Site();
  const ask = (input: unknown): unknown => GEOTECH_PACK_READS.find((r) => r.id === "geotech.diggs_borings")?.run(site.model, input);

  it("gives each borehole its log, position as written and what stops it", () => {
    const read = ask({ diggs: diggsFile(), fileName: "made-up.xml" }) as DiggsBorings;
    expect(read.borings).toMatchObject([{ id: "hole-1", name: "X-1", line: 3, position: { coordinates: "10.5 20.25 700.5", crs: expect.stringContaining("4326_5702") }, log: { name: "X-1", totalDepth: 30.5 }, problems: [] }]);
    expect(read.notes).toContainEqual({ line: expect.any(Number), message: expect.stringMatching(/Sounding/) });
  });

  it("gives no log, and says why, until a person settles it", () => {
    const diggs = diggsFile({ centreLine: "10.5 20.25 700.5" });
    expect(ask({ diggs })).toMatchObject({ borings: [{ log: null, problems: [expect.stringMatching(/doesn't show that it is vertical/)] }] });
    const collar = { elevation: 1.25, unit: "m", datum: "project" };
    expect(ask({ diggs, holes: { "hole-1": { vertical: true, collar } } })).toMatchObject({ borings: [{ log: { collar }, problems: [] }] });
  });

  it("adds a note when a collar given takes the place of the file's", () => {
    const holes = { "hole-1": { collar: { elevation: 710, unit: "ftUS", datum: "NGVD29" } } };
    expect(ask({ diggs: diggsFile(), holes })).toMatchObject({ borings: [{ problems: [], log: { collar: { elevation: 710 } } }], notes: expect.arrayContaining([{ line: 5, message: expect.stringMatching(/710 ftUS.*700\.5 ftUS/) }]) });
  });

  it("never changes the file's collar unit or datum in silence", () => {
    const centre = (attribute: RegExp) => diggsFile().replaceAll("4326_5702", "4326_5773").replace(attribute, "");
    const collar = (unit: string, datum: string) => ({ "hole-1": { collar: { elevation: 700.5, unit, datum } } });
    expect(ask({ diggs: centre(/(?<=<centerLine>.*)uomLabels="[^"]*"/), holes: collar("m", "EPSG:5773") })).toMatchObject({ borings: [{ log: { collar: { unit: "m" } } }], notes: expect.arrayContaining([{ line: 5, message: expect.stringMatching(/takes the place of the file's, 700\.5 ftUS/) }]) });
    expect(ask({ diggs: centre(/(?<=<centerLine>.*)srsName="[^"]*"/), holes: collar("ftUS", "NAVD88") })).toMatchObject({ borings: [{ log: null, problems: [expect.stringMatching(/no named datum/)] }] });
    expect(ask({ diggs: diggsFile({ position: "10.5 20.25 705.5" }), holes: collar("ftUS", "NGVD29") })).toMatchObject({ borings: [{ problems: [] }], notes: expect.arrayContaining([{ line: 5, message: expect.stringMatching(/705\.5 ftUS/) }]) });
  });

  it("refuses a broken file, an input it doesn't know and a hole that isn't in the file", () => {
    expect(ask({ diggs: "<Diggs>", fileName: "cut.xml" })).toEqual({ refused: expect.stringMatching(/^cut\.xml: .*isn't closed/) });
    expect(ask({ diggs: diggsFile(), hole: {} })).toEqual({ refused: expect.stringMatching(/hole/) });
    expect(ask({ diggs: diggsFile(), holes: { "hole-1": { collar: { elevation: "1", unit: "m", datum: "project" } } } })).toEqual({ refused: expect.stringMatching(/holes\.hole-1\.collar\.elevation/) });
    expect(ask({ diggs: diggsFile(), holes: { "cone-1": { vertical: true } } })).toEqual({ refused: expect.stringMatching(/cone-1/) });
  });
});
