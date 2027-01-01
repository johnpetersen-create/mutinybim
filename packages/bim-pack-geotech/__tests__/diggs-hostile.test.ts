/** @jest-environment node */
/** Odd, broken and hostile DIGGS files. All data is made up. A file that says two things, or nothing where something is expected, must not become a log in silence. */
import { diggsBoringLog, GEOTECH_COMMAND, GEOTECH_PACK_READS, readDiggs, type DiggsHole, type DiggsLogOptions, type DiggsRead } from "../src";
import { diggsFile, LAYER, LAYERS, READING, type DiggsParts } from "./fixtures/diggs";
import { Site } from "./fixtures/site";

function open(text: string): DiggsRead {
  const done = readDiggs(text, "made-up.xml");
  if (!done.ok) throw new Error(done.refused);
  return done;
}
/** The made-up file with one passage changed. Fails when the passage isn't there, so no test is empty. */
function swap(text: string, from: string | RegExp, to: string): string {
  const out = text.replace(from, () => to);
  if (out === text) throw new Error(`nothing replaced: ${String(from)}`);
  return out;
}
const read = (parts: DiggsParts = {}) => open(diggsFile(parts));
const first = (d: DiggsRead): DiggsHole => d.holes[0]!;
const lineOf = (text: string, words: string) => text.slice(0, text.indexOf(words)).split("\n").length;
const said = (d: DiggsRead, o?: DiggsLogOptions): string => {
  const made = diggsBoringLog(first(d), o);
  return [...d.notes.map((n) => n.message), ...(made.ok ? [] : made.problems)].join("\n");
};
const isOk = (d: DiggsRead, o?: DiggsLogOptions) => diggsBoringLog(first(d), o).ok;
const SRS = 'srsDimension="3" srsName="urn:diggs:def:crs:DIGGS:0.1:4326_5702" uomLabels="dega dega ftUS" axisLabels="latitude longitude height"';
const REF = /<referencePoint>.*?<\/referencePoint>/;
const CENTRE = /<centerLine>.*?<\/centerLine>/;
const point = (h: number, srs = SRS) => `<referencePoint><PointLocation><gml:pos ${srs}>10.5 20.25 ${h}</gml:pos></PointLocation></referencePoint>`;

const make = (d: DiggsRead, o?: DiggsLogOptions) => diggsBoringLog(first(d), o);
const why = (d: DiggsRead, o?: DiggsLogOptions): readonly string[] => { const m = make(d, o); return m.ok ? [] : m.problems; };
/** Everything the reader tells a person: notes, what it passed over, and why there is no log. */
const told = (d: DiggsRead, o?: DiggsLogOptions) => [...d.notes.map((n) => n.message), ...d.notRead.map((n) => n.element), ...why(d, o)].join("\n");
const reading = (inside: string) => `<postStrikeReading><WaterStrikeReading>${inside}<dateTime>2026-03-02</dateTime></WaterStrikeReading></postStrikeReading>`;
const status = (words: string) => diggsFile({ water: reading(`<status>${words}</status>`) });
/** Why the file's one hole gives no log. Empty when it gives one. */
const stopped = (text: string): string => {
  const done = readDiggs(text, "made-up.xml");
  if (!done.ok) return done.refused;
  const hole = done.holes[0];
  if (!hole) return "no hole";
  const log = diggsBoringLog(hole);
  return log.ok ? "" : log.problems.join("\n");
};
const CENTRE_END = "</gml:posList></LinearExtent></centerLine>";

describe("a file that could be read wrongly", () => {
  it("doesn't read a depth labelled in metres as feet", () => {
    const d = open(swap(diggsFile(), 'srsName="#lsr-1" srsDimension="1">9\n  20<', 'srsName="#lsr-1" srsDimension="1" uomLabels="m">9\n  20<'));
    expect(why(d)).toEqual([expect.stringMatching(/a layer is missing.*is labelled "m", but its hole's depths are in ft/)]);
  });

  it("doesn't pass a collar in silence when one unit label stands for every axis and disagrees with the EPSG code", () => {
    const text = diggsFile().replaceAll('uomLabels="dega dega ftUS"', 'uomLabels="m"').replaceAll("4326_5702", "26917_6360");
    const d = open(text);
    expect(first(d).collar?.unit).toBeNull();
    expect(why(d)).toEqual([expect.stringMatching(/collar's elevation has no unit/)]);
    expect(said(d)).toMatch(/labelled m, but EPSG 6360 is in ftUS/);
  });

  it("refuses a total depth that overflows", () => {
    const d = read({ depth: '<totalMeasuredDepth uom="ft">1e400</totalMeasuredDepth>' });
    expect(isOk(d)).toBe(false);
    expect(first(d).totalDepth?.value).not.toBe(Infinity);
  });

  it("refuses an elevation that overflows, in words", () => {
    const d = read({ position: "10.5 20.25 1e999", centreLine: "10.5 20.25 1e999 10.5 20.25 670" });
    expect(isOk(d)).toBe(false);
  });

  it("says so when a hole has two collars", () => {
    const d = open(swap(diggsFile(), REF, point(700.5) + point(712)));
    expect(first(d).collar).toBeNull();
    expect(why(d)[0]).toMatch(/2 collar positions are given/);
  });

  it("says so when the centre line is in another datum than the collar", () => {
    const line = `<centerLine><LinearExtent gml:id="cl-1"><gml:posList ${SRS.replace("5702", "6360")}>10.5 20.25 700.5 10.5 20.25 670</gml:posList></LinearExtent></centerLine>`;
    expect(said(open(swap(diggsFile(), CENTRE, line)))).toMatch(/NAVD88|datum/);
  });

  it("takes a collar in feet and a centre line in metres as one height when they are", () => {
    const line = `<centerLine><LinearExtent gml:id="cl-1"><gml:posList ${SRS.replace("5702", "7968").replace("ftUS", "m")}>10.5 20.25 300 10.5 20.25 290</gml:posList></LinearExtent></centerLine>`;
    const text = swap(swap(diggsFile({ depth: '<totalMeasuredDepth uom="ft">32.81</totalMeasuredDepth>' }), CENTRE, line), REF, point(984.25));
    // 984.25 ftUS is exactly 300 m.
    expect(said(open(text))).not.toMatch(/starts at 300, but its collar is at 984\.25/);
  });

  it("says so when the centre line is in a different place from the collar", () => {
    const d = read({ position: "10.5 20.25 700.5", centreLine: "44.1 -93.2 700.5 44.1 -93.2 670" });
    expect(said(d)).toMatch(/centre line/);
  });

  it("refuses a centre line that runs up, whatever a person says of it", () => {
    const d = read({ centreLine: "10.5 20.25 700.5 10.5 20.25 731" });
    expect(isOk(d, { vertical: true })).toBe(false);
  });

  it("doesn't pass a sloped centre line written as one pos for each point", () => {
    const line = `<centerLine><LinearExtent gml:id="cl-1"><gml:pos ${SRS}>10.5 20.25 700.5</gml:pos><gml:pos ${SRS}>10.6 20.35 680</gml:pos></LinearExtent></centerLine>`;
    const d = open(swap(diggsFile(), CENTRE, line));
    expect(first(d).shape).toBe("sloped");
    expect(why(d, { vertical: true })).toEqual([expect.stringMatching(/centre line slopes/)]);
  });

  it("doesn't call a rounding of three ten-thousandths of a foot a slope", () => {
    const srs = 'srsDimension="3" srsName="urn:def:crs:DIGGS:0.1:3734_6360"';
    const line = `<centerLine><LinearExtent gml:id="cl-1"><gml:posList ${srs}>1500.25 2500.1234 700.5 1500.25 2500.123 550.5</gml:posList></LinearExtent></centerLine>`;
    const text = swap(swap(diggsFile({ depth: '<totalMeasuredDepth uom="ft">150</totalMeasuredDepth>' }), CENTRE, line), REF, `<referencePoint><PointLocation><gml:pos ${srs}>1500.25 2500.1234 700.5</gml:pos></PointLocation></referencePoint>`);
    expect(isOk(open(text), { vertical: true })).toBe(true);
  });

  it("takes a collar a person gives in place of a wrong one in the file", () => {
    const d = read({ position: "10.5 20.25 70.05" });
    expect(isOk(d)).toBe(false);
    expect(isOk(d, { collar: { elevation: 700.5, unit: "ftUS", datum: "NGVD29" } })).toBe(true);
  });

  it("won't make a log without a layer whose depth it couldn't read", () => {
    const layers = LAYERS.replace(/>9\n  20</, ">9,0\n  20,0<");
    const d = read({ layers });
    expect(first(d).layers).toHaveLength(2);
    expect(isOk(d)).toBe(false);
  });

  it("reads layers when a scale's name lacks its #", () => {
    const d = read({ layers: LAYERS.replaceAll('srsName="#lsr-1"', 'srsName="lsr-1"') });
    expect(first(d).layers).toHaveLength(3);
    expect(why(d)).toEqual([]);
  });

  it("reads a layer's second stretch", () => {
    const twice = LAYER(0, 9, "Loose silty sand", "SM").replace("</location>", '</location><location><LinearExtent><gml:posList srsName="#lsr-1" srsDimension="1">20 30.5</gml:posList></LinearExtent></location>');
    const d = read({ layers: `${twice}${LAYER(9, 20, "Stiff clay")}` });
    expect(first(d).layers.map((l) => [l.top, l.bottom])).toEqual([[0, 9], [20, 30.5], [9, 20]]);
  });

  it("keeps a soil class given in classificationCode", () => {
    const layers = LAYERS.replace('<classificationSymbol codeSpace="USCS">SM</classificationSymbol>', "<classificationCode>SM</classificationCode>");
    const d = read({ layers });
    expect(first(d).layers[0]?.code).toBe("SM");
  });

  it("doesn't say a layer has no description when the file gives details that aren't read", () => {
    const words = "<classificationCode/><lithDescription/><color><Color><colorName>brown</colorName></Color></color><constituent><Constituent><codeValue>silt and clay</codeValue></Constituent></constituent><fieldProperties><FieldProperties><consistency>hard</consistency></FieldProperties></fieldProperties>";
    const d = read({ layers: LAYERS.replace("<lithDescription>Weathered shale</lithDescription>", words) });
    expect(first(d).layers.at(-1)?.description).toBe("No description in the file, only details that aren't read: color, constituent, fieldProperties");
  });

  it("notes a sample that names no known sampling activity", () => {
    const after = '<sample><Sample gml:id="sample-2"><gml:name>SS-2</gml:name><samplingActivityRef xlink:href="#act-gone"/></Sample></sample>';
    const text = diggsFile({ after });
    const d = open(text);
    expect(d.notes).toContainEqual({ line: lineOf(text, '<Sample gml:id="sample-2"'), message: expect.any(String) });
  });

  it("reads a sample taken at one depth", () => {
    const text = swap(diggsFile(), /<samplingLocation>.*?<\/samplingLocation>/, '<samplingLocation><PointLocation srsName="#lsr-1" srsDimension="1"><gml:pos>4.5</gml:pos></PointLocation></samplingLocation>');
    const d = open(text);
    expect(said(d)).not.toMatch(/has no depth that can be read/);
    expect(first(d).samples).toMatchObject([{ id: "SS-1", top: 4.5 }]);
  });

  it("keeps the words of a dry reading", () => {
    const water = "<initialWaterStrikeReading><WaterStrikeReading><status>Dry at completion</status><dateTime>2026-03-02</dateTime></WaterStrikeReading></initialWaterStrikeReading>";
    const d = read({ water });
    expect(first(d).water).toMatchObject([{ depth: null, method: "Dry at completion" }]);
  });

  it("doesn't merge two sets of layers that share an id", () => {
    const after = `<observation><LithologySystem gml:id="lith-1"><samplingFeatureRef xlink:href="#hole-1"/>${LAYER(20, 30.5, "Another logger's shale")}</LithologySystem></observation>`;
    const text = diggsFile({ after, layers: `${LAYER(0, 9, "Sand")}${LAYER(9, 20, "Clay")}` });
    expect(stopped(text)).toMatch(/the id lith-1 is used on lines/);
  });

  it("says so when a hole has two centre lines", () => {
    const other = `<centerLine><LinearExtent gml:id="cl-2"><gml:posList ${SRS}>10.5 20.25 700.5 10.9 20.25 680</gml:posList></LinearExtent></centerLine><linearReferencing>`;
    expect(why(open(swap(diggsFile(), "<linearReferencing>", other)), { vertical: true })[0]).toMatch(/2 centre lines are given/);
  });

  it("says so when one reading gives two water depths", () => {
    const more = '</waterLocation><waterLocation><PointLocation><gml:pos srsName="#lsr-1" srsDimension="1">11.25</gml:pos></PointLocation></waterLocation>';
    const d = read({ water: READING(6, "2026-03-02", "At time of drilling").replace("</waterLocation>", more) });
    expect(why(d)[0]).toMatch(/2 water depths are given/);
  });

  it("says so when the depth scale starts somewhere other than the collar", () => {
    const text = swap(diggsFile(), '<glr:linearElement xlink:href="#cl-1"/>', '<glr:linearElement xlink:href="#cl-1"><glr:LinearElement><glr:startValue uom="ft">5</glr:startValue></glr:LinearElement></glr:linearElement>');
    expect(why(open(text))).toEqual([expect.stringMatching(/where it starts \(startValue on line 7\)/)]);
  });

  it("takes a plunge of 90 degrees down as vertical", () => {
    const text = swap(diggsFile({ inHole: '<plunge uom="dega">-90</plunge>' }), /<gml:posList srsDimension="3".*?<\/gml:posList>/, "");
    expect(said(open(text))).not.toMatch(/doesn't show that it is vertical/);
  });

  it("refuses an entity named like a built-in property", () => {
    const done = readDiggs(swap(diggsFile(), "Loose silty sand", "Loose &constructor; sand"));
    const got = done.ok ? first(done).layers[0]?.description : "refused";
    expect(got).toBe("refused");
  });

  it("gives the line of a bad entity inside a long description", () => {
    const text = swap(diggsFile(), "Loose silty sand", "Loose\nsilty\nsand &nbsp; with\ngravel");
    const done = readDiggs(text);
    expect(done).toMatchObject({ ok: false, refused: expect.stringContaining(`(line ${lineOf(text, "&nbsp;")})`) });
  });

  it("lists 75,000 skipped elements without slowing to a crawl", () => {
    const text = diggsFile({ after: "<measurement/>\n".repeat(75_000) });
    const began = Date.now();
    const d = open(text);
    expect(d.notRead.find((n) => n.element === "Diggs/measurement")?.lines).toHaveLength(75_000);
    expect(Date.now() - began).toBeLessThan(10_000);
  }, 300_000);

  it("isn't held up by one long run of digits", () => {
    const text = diggsFile({ depth: `<totalMeasuredDepth uom="ft">${"1".repeat(120_000)}x</totalMeasuredDepth>` });
    const began = Date.now();
    readDiggs(text);
    expect(Date.now() - began).toBeLessThan(10_000);
  }, 300_000);
});

describe("files that are odd but sound, or plainly wrong", () => {
  const good = () => diggsBoringLog(first(read()));

  it("reads the same through CRLF, a byte order mark, comments and CDATA, with the same lines", () => {
    const text = diggsFile();
    expect(open(`\uFEFF${text.replaceAll("\n", "\r\n")}`)).toEqual(open(text));
    const odd = swap(swap(text, "30.50<", "<!-- 99 -->30<!-- x -->.50<"), "Weathered shale", "<![CDATA[Weathered shale]]>");
    expect(diggsBoringLog(first(open(odd)))).toEqual(good());
  });
  it("reads the same whatever prefixes the file uses", () => {
    expect(diggsBoringLog(first(open(diggsFile().replaceAll("gml:", "g:").replaceAll("glr:", "")))) ).toEqual(good());
  });
  it("refuses numbers that aren't: 6,5 and NaN and a negative total", () => {
    for (const bad of ["6,5", "NaN", "-30.5", "0x1E", "30.5 ft"]) expect(isOk(read({ depth: `<totalMeasuredDepth uom="ft">${bad}</totalMeasuredDepth>` }))).toBe(false);
  });
  it("won't make a log with a water reading that is lost, on another scale, or above the ground", () => {
    expect(isOk(read({ water: READING(6, "2026-03-02", "x").replace("#lsr-1", "#lsr-2") }))).toBe(false);
    expect(isOk(read({ water: READING(-1, "2026-03-02", "x") }))).toBe(false);
    expect(isOk(read({ water: READING(6, "03/02/2026", "x") }))).toBe(false);
  });
  it("says so when the label and the EPSG code disagree on the collar's unit", () => {
    const d = open(diggsFile().replaceAll("ftUS", "m"));
    expect(first(d).collar?.unit).toBeNull();
    expect(isOk(d)).toBe(false);
  });
  it("converts a total depth in metres to the depths' feet", () => {
    const made = diggsBoringLog(first(read({ depth: '<totalMeasuredDepth uom="m">12.192</totalMeasuredDepth>' })));
    if (!made.ok) throw new Error(made.problems.join());
    expect(made.log.totalDepth).toBeCloseTo(40, 9);
  });
  it("refuses a relative scale, an unknown depth unit, and a scale on another line", () => {
    expect(isOk(open(swap(diggsFile(), "<glr:type>absolute", "<glr:type>relative")))).toBe(false);
    expect(isOk(read({ units: "in" }))).toBe(false);
    expect(isOk(open(swap(diggsFile(), 'xlink:href="#cl-1"', 'xlink:href="#cl-2"')))).toBe(false);
  });
  it("reads a straight centre line with three points, and refuses one that bends", () => {
    expect(isOk(read({ centreLine: "10.5 20.25 700.5 10.5 20.25 690 10.5 20.25 670" }))).toBe(true);
    expect(isOk(read({ centreLine: "10.5 20.25 700.5 10.5 20.25 690 10.7 20.25 670" }), { vertical: true })).toBe(false);
  });
  it("isn't upset by a hole called __proto__", () => {
    const d = open(diggsFile().replaceAll("hole-1", "__proto__"));
    expect(first(d)).toMatchObject({ id: "__proto__", layers: { length: 3 }, samples: { length: 1 } });
  });
  it("leaves out a layer of this hole measured down another hole's scale", () => {
    const d = read({ layers: `${LAYER(0, 9, "Sand")}${LAYER(9, 20, "Clay", "", "lsr-9")}` });
    expect(first(d).layers).toHaveLength(1);
    expect(said(d)).toMatch(/#lsr-9/);
  });
  it("refuses elements nested too deep, and a file of too many", () => {
    expect(readDiggs(diggsFile({ after: "<a>".repeat(5_000) + "</a>".repeat(5_000) })).ok).toBe(false);
    expect(readDiggs(diggsFile({ after: "<a/>".repeat(200_001) })).ok).toBe(false);
  });
});

describe("a file with something missing or unread", () => {
  it("a layer given by a link, not in place, stops the log", () => {
    const d = read({ layers: `${LAYER(0, 9, "Sand")}<lithologyObservation xlink:href="#lo-2"/>${LAYER(20, 30.5, "Shale")}` });
    expect(why(d)).toEqual([expect.stringMatching(/a layer is missing.*only a link to #lo-2/)]);
  });
  it("a water reading given by a link stops the log", () => {
    const d = read({ water: '<postStrikeReading xlink:href="#wsr-2"/>' });
    expect(why(d)).toEqual([expect.stringMatching(/a water reading is missing.*only a link to #wsr-2/)]);
  });
  it("a second stretch inside one location is read", () => {
    const two = LAYER(0, 9, "Sand").replace("</LinearExtent></location>", '</LinearExtent><LinearExtent><gml:posList srsName="#lsr-1" srsDimension="1">20 30.5</gml:posList></LinearExtent></location>');
    const d = read({ layers: `${two}${LAYER(9, 20, "Clay")}` });
    expect(first(d).layers.map((l) => [l.top, l.bottom])).toEqual([[0, 9], [20, 30.5], [9, 20]]);
  });
  it("a collar labelled in a length that isn't read must not take the EPSG code's unit in silence", () => {
    const text = diggsFile().replaceAll('uomLabels="dega dega ftUS"', 'uomLabels="feet"').replaceAll("4326_5702", "26917_5703");
    const d = open(text);
    expect(first(d).collar?.unit).toBeNull();
    expect(why(d)).toEqual([expect.stringMatching(/collar's elevation has no unit/)]);
  });
  it("a reading with no depth, 'not dry' or in 'dry weather', must not become a hole with no water", () => {
    const water = (status: string) => first(read({ water: `<postStrikeReading><WaterStrikeReading><status>${status}</status><dateTime>2026-03-02</dateTime></WaterStrikeReading></postStrikeReading>` })).water;
    expect([water("Not dry, level not measured"), water("After 24 hours, dry weather")]).toEqual([[], []]);
  });
  it("the stated uncertainty of the collar must be listed as not read", () => {
    const d = open(swap(diggsFile(), "</gml:pos></PointLocation></referencePoint>", '</gml:pos><uncertainty uom="ft">5</uncertainty></PointLocation></referencePoint>'));
    expect(told(d)).toMatch(/uncertainty/);
  });
  it("a remark at 30.5 ft in a 30.5 m hole is not at the hole's end, so it may be a layer with an end missing", () => {
    const d = read({ depth: '<totalMeasuredDepth uom="m">30.5</totalMeasuredDepth>', layers: `${LAYER(0, 9, "Sand")}${LAYER(30.5, 30.5, "Till").replace("30.5\n  30.5", "30.5")}` });
    expect(first(d).lostLayers).toHaveLength(1);
  });
  it("must not print 'No description in the file' on a layer whose description stands beside its lithology", () => {
    const d = read({ layers: LAYERS.replace("<primaryLithology><Lithology><lithDescription>Weathered shale</lithDescription></Lithology></primaryLithology>", "<gml:description>Weathered shale</gml:description>") });
    expect(first(d).layers.at(-1)?.description).toBe("Weathered shale");
  });
  it("layers whose reference to the hole lacks its # are still read", () => {
    const d = open(swap(diggsFile(), /(<LithologySystem gml:id="lith-1"><samplingFeatureRef xlink:href=")#/, '<LithologySystem gml:id="lith-1"><samplingFeatureRef xlink:href="'));
    expect(first(d).layers).toHaveLength(3);
    expect(why(d)).toEqual([]);
  });
});

describe("good files that must not be refused", () => {
  it("a scale that states it starts at 0 is a scale from the collar", () => {
    const d = open(swap(diggsFile(), '<glr:linearElement xlink:href="#cl-1"/>', '<glr:linearElement xlink:href="#cl-1"><glr:LinearElement><glr:startValue uom="ft">0</glr:startValue></glr:LinearElement></glr:linearElement>'));
    expect(why(d)).toEqual([]);
  });
  it("a rounding in the third decimal on a small site grid in feet is not a slope", () => {
    const srs = 'srsDimension="3" srsName="urn:diggs:def:crs:DIGGS:0.1:0_6360" uomLabels="ftUS ftUS ftUS" axisLabels="easting northing height"';
    let text = diggsFile({ position: "120.25 80.1234 700.5", centreLine: "120.25 80.1234 700.5 120.25 80.123 670" });
    text = text.replaceAll(/srsDimension="3" srsName="[^"]*" uomLabels="[^"]*" axisLabels="[^"]*"/g, srs);
    expect(why(open(text), { vertical: true })).toEqual([]);
  });
  it("a remark at the end of the hole is one whatever unit the total depth is in", () => {
    const end = LAYER(30.5, 30.5, "End of boring").replace("30.5\n  30.5", "30.5");
    expect(why(read({ depth: '<totalMeasuredDepth uom="m">9.2964</totalMeasuredDepth>', layers: `${LAYERS}${end}` }))).toEqual([]);
  });
  it("a log it calls good can be placed: a long class name", () => {
    const long = "Poorly graded sand with silt, gravel, cobbles and boulders (fill)";
    const m = make(read({ layers: LAYERS.replace(">SM<", `>${long}<`) }));
    const placed = m.ok ? new Site().try({ type: GEOTECH_COMMAND.placeBoring, id: "b1", levelId: "L1", position: { x: 0, y: 0 }, log: m.log }) : null;
    // Either the reader says what stops it, or it can be placed.
    expect(m.ok && placed && !placed.ok ? placed.message : "").toBe("");
  });
  it("a remark written as a stretch from 5 to 5 is a remark", () => {
    expect(why(read({ layers: `${LAYERS}${LAYER(5, 5, "Rig chatter")}` }))).toEqual([]);
  });
});

describe("a message", () => {
  it("quotes only the start of something very long", () => {
    const long = "damp ".repeat(100_000);
    const water = `<postStrikeReading><WaterStrikeReading><status>${long}</status></WaterStrikeReading></postStrikeReading>`;
    const d = read({ water, layers: `${LAYERS}${LAYER(5, 5, long)}${LAYER(20, 40, long)}` });
    expect(why(d)).toEqual(expect.arrayContaining([expect.stringMatching(/water reading on line \d+/)]));
    expect(Math.max(...told(d).split("\n").map((line) => line.length))).toBeLessThan(1_000);
    expect(stopped(`<${"D".repeat(5_000)}/>`).length).toBeLessThan(1_000);
  });
});

describe("a very long string in the file", () => {
  const LONG = "n".repeat(20_000);
  /** The longest element name that XML is read with. */
  const TAG = "n".repeat(300);
  const undated = "<postStrikeReading><WaterStrikeReading><dateTime>2026-03-02</dateTime></WaterStrikeReading></postStrikeReading>";
  const DRY = reading("<status>Dry</status>");
  const SCALE = 'srsName="#lsr-1" srsDimension="1"';
  const twoSets = `<observation><LithologySystem gml:id="${LONG}"><samplingFeatureRef xlink:href="#hole-1"/>${LAYERS}</LithologySystem></observation>`;
  // A message cut only once it was built ends in "…", not in its own full stop.
  it.each([
    ["the borehole's name", swap(diggsFile({ water: undated.repeat(3), layers: "" }), "X-1", LONG)],
    ["the borehole's id", swap(diggsFile({ water: undated }), "<gml:name>X-1</gml:name>", "").replaceAll("hole-1", LONG)],
    ["a set of layers' id", diggsFile({ after: twoSets })],
    ["an empty set's id", diggsFile({ after: twoSets.replace(LAYERS, "") })],
    ["a coordinate system", diggsFile().replaceAll(/(?<=<gml:pos[^>]*)srsName="urn[^"]*"/g, `srsName="${LONG}"`)],
    ["a vertical system's code", diggsFile().replaceAll("4326_5702", `4326_${"9".repeat(20_000)}`)],
    ["a depth scale's name", diggsFile().replaceAll(SCALE, `srsName="#${LONG}" srsDimension="1"`)],
    ["a unit on the depths", diggsFile().replaceAll(SCALE, `${SCALE} uom="${LONG}"`)],
    ["a unit on the total depth", diggsFile({ depth: `<totalMeasuredDepth uom="${LONG}">30.5</totalMeasuredDepth>` })],
    ["a unit on the plunge", diggsFile({ inHole: `<plunge uom="${LONG}">-90</plunge>` })],
    ["a unit on the height", diggsFile().replaceAll('uomLabels="dega dega ftUS"', `uomLabels="dega dega ${LONG}"`)],
    ["the unit of the depth scale", diggsFile({ units: LONG })],
    ["the kind of depth scale", swap(diggsFile(), "<glr:type>absolute", `<glr:type>${LONG}`)],
    ["a status", diggsFile({ water: reading(`<status>${LONG}</status>`) })],
    ["an element beside a dry strike", diggsFile({ water: `<${TAG}/>${DRY}${DRY}` })],
    ["an element in the borehole of a dry reading", diggsFile({ water: DRY, inHole: `<${TAG}/>` })],
    ["an element inside a text", swap(diggsFile(), "Loose silty sand", `Loose <${TAG}/> sand`)],
    ["a feature that isn't a borehole", swap(diggsFile(), "C-1", LONG)],
    ["the hole a set belongs to", swap(diggsFile(), '<LithologySystem gml:id="lith-1"><samplingFeatureRef xlink:href="#hole-1"/>', `<LithologySystem gml:id="lith-1"><samplingFeatureRef xlink:href="#${LONG}"/>`)],
    ["a sample", swap(diggsFile(), 'xlink:href="#act-1"', 'xlink:href="#act-9"').replace("SS-1", LONG)],
    ["a layer's description, in layers that overlap", diggsFile({ layers: `${LAYER(0, 20, LONG)}${LAYER(5, 30.5, LONG)}` })],
  ])("is cut where it enters a message: %s", (_what, text) => {
    const d = open(text);
    const all = [...d.notes.map((n) => n.message), ...d.holes.flatMap((h) => [h.name, ...h.problems, ...h.lostLayers.map((l) => l.why), h.startProblem ?? ""]), ...why(d)];
    expect(Math.max(...all.map((m) => m.length))).toBeLessThanOrEqual(500);
    expect([...d.notes.map((n) => n.message), ...why(d)].filter((m) => !m.endsWith("."))).toEqual([]);
    expect(all.some((m) => m.includes("…"))).toBe(true);
  });
  it("is cut in a refusal too", () => {
    expect(stopped(`<${TAG}/>`)).toMatch(/n…, so it isn't a DIGGS file\.$/);
    expect(stopped(`<${LONG}/>`)).toMatch(/the tag <n+… isn't well formed \(line 1\)\.$/);
    expect(stopped(diggsFile({ after: `<samplingFeature><Borehole gml:id="${LONG}"/></samplingFeature>`.repeat(2) }))).toMatch(/n… is used on lines .*can't be told apart\.$/);
  });

  it("as a borehole's name gives way to its id, with a note", () => {
    const named = (name: string) => open(swap(diggsFile(), "X-1", name));
    expect(first(named("n".repeat(120))).name).toHaveLength(120);
    const d = named("n".repeat(121));
    expect(first(d).name).toBe("hole-1");
    expect(d.notes).toContainEqual({ line: 3, message: expect.stringMatching(/^Borehole hole-1 is called by its id, because its name, "n+…", is longer than the 120 characters a log's name can hold\.$/) });
    expect(make(d)).toMatchObject({ ok: true, log: { name: "hole-1" } });
  });
  it("doesn't confuse two holes, or two sets of layers, that differ only at the end", () => {
    const [a, b] = [`${LONG}a`, `${LONG}b`];
    const other = `<samplingFeature><Borehole gml:id="${b}"><totalMeasuredDepth uom="ft">9</totalMeasuredDepth></Borehole></samplingFeature>`;
    const text = swap(diggsFile({ after: other }), "<gml:name>X-1</gml:name>", "").replaceAll("hole-1", a);
    const ask = (id: string) => GEOTECH_PACK_READS.find((r) => r.id === "geotech.diggs_borings")?.run(new Site().model, { diggs: text, holes: { [id]: { collar: { elevation: 710, unit: "ftUS", datum: "NGVD29" } } } });
    expect(ask(a)).toMatchObject({ borings: [{ id: a, log: { collar: { elevation: 710 } } }, { id: b, log: null }] });
    expect(ask(b)).toMatchObject({ borings: [{ id: a, log: { collar: { elevation: 700.5 } } }, { id: b, log: null }] });
    const names = open(text).holes.map((h) => h.name);
    expect(new Set(names).size).toBe(2);
    expect(JSON.stringify(ask(`${LONG}c`)).length).toBeLessThan(300);

    const sets = open(swap(diggsFile({ after: twoSets.replace(LONG, b) }), 'gml:id="lith-1"', `gml:id="${a}"`).replace("Loose silty sand", "Peat"));
    const top = (system: string) => { const m = make(sets, { system }); return m.ok ? m.log.layers[0]?.description : m.problems; };
    expect([top(a), top(b)]).toEqual(["Peat", "Loose silty sand"]);
  });
  it("of spaces on what holds many points is read once", () => {
    const points = Array.from({ length: 1_000 }, (_, i) => `<gml:pos ${SRS.replace('srsDimension="3" ', "")}>10.5 20.25 ${700.5 - i * 0.03}</gml:pos>`).join("");
    const text = swap(diggsFile(), CENTRE, `<centerLine><LinearExtent gml:id="cl-1" srsDimension="${" ".repeat(1_000_000)}3">${points}</LinearExtent></centerLine>`);
    const began = performance.now();
    expect(first(open(text)).shape).toBe("vertical");
    expect(performance.now() - began).toBeLessThan(400);
  });
});

describe("empty holders, dry holes and declared counts", () => {
  it("still reads the unchanged file", () => {
    expect(stopped(diggsFile())).toBe("");
    const d = open(diggsFile());
    expect(d.holes[0]).toMatchObject({ shape: "vertical", collar: { elevation: 700.5, unit: "ftUS", datum: "NGVD29" } });
    expect(d.holes[0]?.layers).toHaveLength(3);
    expect(d.holes[0]?.water.map((w) => w.depth)).toEqual([6, 7.5]);
  });

  it.each([
    ["an empty layer holder", diggsFile({ layers: `${LAYER(0, 9, "Sand")}<lithologyObservation/>${LAYER(20, 30.5, "Shale")}` }), /lithologyObservation on line \d+ is empty/],
    ["an empty reading holder", diggsFile({ water: "<postStrikeReading/>" }), /postStrikeReading on line \d+ is empty/],
    ["an empty strike holder", swap(diggsFile(), "<waterStrike>", "<waterStrike/><waterStrike>"), /waterStrike on line \d+ is empty/],
    ["a strike with no reading", diggsFile({ water: "" }), /WaterStrike on line \d+ holds no reading/],
    ["a second, empty place for one layer", diggsFile({ layers: `${LAYER(0, 9, "Sand").replace("</location>", "</location><location/>")}${LAYER(20, 30.5, "Shale")}` }), /has no depth/],
  ])("stops at %s", (_what, text, why) => {
    expect(stopped(text)).toMatch(why);
  });

  it("notes a set of layers that holds none", () => {
    expect(open(diggsFile({ layers: "" })).notes.map((n) => n.message)).toContain("The set of layers lith-1 for X-1 holds no layers.");
  });

  it("lists what sits beside the part it reads in one holder", () => {
    const d = open(diggsFile({ layers: `${LAYER(0, 9, "Sand").replace("<lithologyObservation>", "<lithologyObservation><Other/>")}${LAYER(9, 30.5, "Clay")}` }));
    expect(d.notRead.map((n) => n.element)).toContain("lithologyObservation/Other");
  });

  it.each([
    "Dry at first but groundwater observed later, level unknown", "Dry at 6 ft", "Dry until casing removal", "Dry on completion, wet after 24 hours", "No water at 6, seen at 9",
    "Dry after drilling; damp", "Dry?", "Not encountered?", "Not encountered until 6 ft", "None observed yet", "Groundwater not encountered above 6 ft", "No free water encountered, soil wet", "None", "Probably dry", "No water level measured", "No water reading taken", "Dry at time of drilling and flooded", "Not dry",
  ])("doesn't take %p as no water", (words) => {
    expect(stopped(status(words))).toMatch(/water reading on line \d+/);
    expect(open(status(words)).holes[0]?.water).toEqual([]);
  });

  it.each([
    "Dry", "dry.", "Dry hole", "Hole dry", "Borehole was dry at completion", "Dry at completion", "Dry at time of drilling", "Dry after 24 hours", "Dry during drilling and after 24 hrs",
    "Dry 24 h after completion", "No water", "No water seen", "No groundwater encountered during drilling", "No ground water observed upon completion", "Dry on 2026-03-02", "Dry (after casing removal)",
    "Groundwater not encountered", "NOT ENCOUNTERED.", "No free water encountered", "None observed.",
  ])("takes %p as no water", (words) => {
    expect(stopped(status(words))).toBe("");
    expect(open(status(words)).holes[0]?.water).toMatchObject([{ depth: null, method: words }]);
  });

  it.each(["Dry", "Dry at completion", "Hole dry", "No water seen", "No groundwater encountered", "Groundwater not encountered", "Not encountered", "No free water encountered", "None observed"])("refuses %p beside a measured depth", (words) => {
    expect(stopped(diggsFile({ water: READING(6, "2026-03-02", words) }))).toMatch(/speaks of a dry hole but also gives a place for the water/);
  });
  it.each(["Not dry on completion", "After 24 hours, dry weather"])("keeps a depth measured with %p", (words) => {
    expect(stopped(diggsFile({ water: READING(6, "2026-03-02", words) }))).toBe("");
  });

  it("chooses neither a posList nor a pos when a place has both", () => {
    const both = swap(diggsFile(), CENTRE_END, "</gml:posList><gml:pos>10.5 20.25 700.5</gml:pos><gml:pos>11 21 670</gml:pos></LinearExtent></centerLine>");
    expect(stopped(both)).toMatch(/doesn't show that it is vertical/);
    expect(open(both).notes.map((n) => n.message).join()).toMatch(/written both as a posList and as a pos/);
    const water = READING(6, "2026-03-02", "At time of drilling").replace("</gml:pos>", '</gml:pos><gml:posList srsName="#lsr-1">9</gml:posList>');
    expect(stopped(diggsFile({ water }))).toMatch(/both as a posList and as a pos/);
  });

  it("refuses an id used twice when anything refers to it, whatever carries it", () => {
    const line = '<centerLine><LinearExtent gml:id="cl-1"><gml:posList srsDimension="3">10.5 20.25 700.5 11 21 688.25</gml:posList></LinearExtent></centerLine>';
    expect(stopped(swap(diggsFile(), "<gml:name>C-1</gml:name>", `<gml:name>C-1</gml:name>${line}`))).toMatch(/the id cl-1 is used on lines/);
    expect(stopped(swap(diggsFile(), 'gml:id="cone-1"', 'gml:id="hole-1"'))).toMatch(/the id hole-1 is used on lines/);
    expect(stopped(swap(diggsFile(), 'gml:id="cone-1"', 'gml:id="lsr-1"'))).toMatch(/the id lsr-1 is used on lines/);
  });
  it("reads on when an id used twice is one that nothing refers to", () => {
    expect(stopped(swap(diggsFile(), 'gml:id="cone-1"', 'gml:id="sample-1"'))).toBe("");
  });

  it("holds a place to the dimension it declares, on itself or on what holds it", () => {
    expect(stopped(diggsFile().replaceAll('srsDimension="1"', 'srsDimension="2"'))).toMatch(/declared as 2-dimensional, not 1/);
    const onHolder = swap(diggsFile(), '<LinearExtent gml:id="cl-1"><gml:posList srsDimension="3"', '<LinearExtent gml:id="cl-1" srsDimension="2"><gml:posList');
    expect(stopped(onHolder)).toMatch(/doesn't show that it is vertical/);
    expect(stopped(swap(diggsFile(), '<gml:pos srsDimension="3"', '<gml:pos srsDimension="2"'))).toMatch(/no collar elevation that can be read/);
    expect(stopped(diggsFile().replaceAll(/ srsDimension="\d"/g, ""))).toBe("");
  });
  it("doesn't treat a 2D location as two depths when its list says 1D", () => {
    const outer = (n: number) => swap(diggsFile(), '<LinearExtent><gml:posList srsName="#lsr-1"', `<LinearExtent srsDimension="${n}"><gml:posList srsName="#lsr-1"`);
    expect(stopped(outer(1))).toBe("");
    expect(stopped(outer(2))).toMatch(/a layer is missing.*declared as 2-dimensional, not 1/);
  });
  it("never borrows one point's coordinate to complete another", () => {
    const line = (a: string, b: string) => swap(diggsFile(), CENTRE, `<centerLine><LinearExtent gml:id="cl-1"><gml:pos ${SRS}>${a}</gml:pos><gml:pos ${SRS}>${b}</gml:pos></LinearExtent></centerLine>`);
    expect(stopped(line("10.5 20.25 700.5", "10.5 20.25 670"))).toBe("");
    const broken = line("10.5 20.25", "700.5 10.5 20.25 670");
    expect(stopped(broken)).toMatch(/doesn't show that it is vertical/);
    expect(said(open(broken))).toMatch(/incomplete point/);
  });
  it("holds a list to the count of points it declares", () => {
    const counted = (n: string) => swap(diggsFile(), '<LinearExtent gml:id="cl-1"><gml:posList', `<LinearExtent gml:id="cl-1"><gml:posList count="${n}"`);
    expect(stopped(counted("2"))).toBe("");
    expect(stopped(counted("3"))).toMatch(/doesn't show that it is vertical/);
  });
});

const messages = (d: DiggsRead) => d.notes.map((n) => n.message).join("\n");
const listed = (d: DiggsRead) => d.notRead.map((n) => n.element);

describe("text with other elements inside it", () => {
  it.each([
    ["a description", "<lithDescription>Loose silty sand", "<lithDescription>Soft clay, <i>not</i> suitable for bearing", /a layer is missing.*lithDescription on line \d+ has other elements inside it \(i\)/],
    ["a class", ">SM<", ">S<b/>M<", /a layer is missing.*classificationSymbol on line/],
    ["a layer's depths", ">0\n  9<", "><x>5</x>0 9<", /a layer is missing.*other elements inside it/],
    ["a total depth", ">30.50<", ">30.50<uncertainty>9</uncertainty><", /totalMeasuredDepth on line/],
    ["a water reading's status", "At time of drilling", "At time of drilling, <b>not</b> stable", /status on line/],
    ["a date", "2026-03-02T00:00:00", "2026-03-02<TimeInstant/>", /dateTime on line/],
    ["a water depth", ">6</gml:pos>", ">6<x>1</x></gml:pos>", /water reading on line \d+.*other elements inside it/],
    ["the unit of the depths", "<glr:units>ft", "<glr:units>ft<x>US</x>", /units on line/],
    ["the kind of depth scale", "<glr:type>absolute", "<glr:type>absolute<x/>", /type on line/],
    ["a collar", "10.5 20.25 700.5</gml:pos>", "10.5 20.25 700.5<x/></gml:pos>", /no collar elevation that can be read/],
    ["a centre line", "10.5 20.25 670<", "10.5 20.25 670<x/><", /doesn't show that it is vertical/],
  ])("stops at %s", (_what, from, to, problem) => {
    expect(stopped(swap(diggsFile(), from, to))).toMatch(problem);
  });

  it("doesn't take a dry reading from a status cut short", () => {
    const text = status("Dry<b>, but wet after 24 hours</b>");
    expect(stopped(text)).toMatch(/status on line \d+ has other elements inside it \(b\)/);
    expect(first(open(text)).water).toEqual([]);
  });

  it("names a hole by its id, and says so, when its name can't be read", () => {
    const d = open(swap(diggsFile(), "<gml:name>X-1", "<gml:name>X-1<b>A</b>"));
    expect(first(d).name).toBe("hole-1");
    expect(messages(d)).toMatch(/name on line 3 has other elements.*\n.*hole-1 is called by its id/);
  });

  it("leaves out how a sample was taken, and says so, rather than give half of it", () => {
    const d = open(swap(diggsFile(), ">driven<", ">driven <b>casing</b><"));
    expect(first(d).samples).toEqual([{ id: "SS-1", top: 1.5, bottom: 3, result: "recovery 1.1 ft" }]);
    expect(messages(d)).toMatch(/samplerInsertionMethod on line/);
  });

  it("notes words that stand loose among the elements of a part that is read, and blocks a dry reading with them", () => {
    expect(messages(open(swap(diggsFile(), "<Lithology>", "<Lithology>Peat below 4 ft")))).toMatch(/"Peat below 4 ft".*Lithology/);
    expect(stopped(diggsFile({ water: reading("Wet later<status>Dry</status>") }))).toMatch(/water reading on line/);
  });
});

describe("a collar a person gives", () => {
  const deep = { centreLine: "10.5 20.25 705.5 10.5 20.25 675" };
  const unnamed = (text: string) => text.replaceAll("urn:diggs:def:crs:DIGGS:0.1:4326_5702", "site grid");
  const given = (elevation: number, datum = "NGVD29", more = {}) => ({ collar: { elevation, unit: "ftUS" as const, datum, ...more } });

  it("doesn't hide depths that start somewhere else", () => {
    expect(why(read(deep), given(700.5))).toEqual([expect.stringMatching(/centre line starts at 705\.5 ftUS, but the collar given is 700\.5 ftUS/)]);
    expect(why(open(unnamed(diggsFile(deep))), given(700.5, "NAVD88"))).toEqual([expect.stringMatching(/starts at 705\.5.*700\.5/)]);
    expect(why(read(deep), given(10, "project"))).toEqual([expect.stringMatching(/starts at 705\.5.*700\.5/)]);
    expect(why(open(swap(diggsFile(), REF, "")), given(710))).toEqual([expect.stringMatching(/starts at 700\.5.*710/)]);
  });
  it("corrects a collar that is wrong throughout the file, with a note of both", () => {
    const typo = read({ position: "10.5 20.25 70.05", centreLine: "10.5 20.25 70.05 10.5 20.25 39.55" });
    const made = make(typo, given(700.5));
    expect(made).toMatchObject({ ok: true, log: { collar: { elevation: 700.5 } } });
    expect(made.notes).toEqual([{ line: 5, message: expect.stringMatching(/X-1.*700\.5 ftUS in NGVD29.*70\.05 ftUS in NGVD29/) }]);
    expect(make(typo).notes).toEqual([]);
    expect(make(typo, given(70.05)).notes).toEqual([]);
  });
  it("settles it when it is where the centre line starts, straight or through its conversion", () => {
    expect(why(read(deep), given(705.5))).toEqual([]);
    expect(why(open(unnamed(diggsFile(deep))), given(705.5, "NAVD88"))).toEqual([]);
    expect(why(read(deep), given(704.5, "NAVD88", { conversion: { to: "NGVD 29", add: 1, unit: "ftUS", source: "Made up" } }))).toEqual([]);
  });
  it("is noted when it changes the unit of the file's collar, though the number is the centre line's", () => {
    const d = open(swap(diggsFile().replaceAll("4326_5702", "4326_5773"), /(?<=<centerLine>.*)uomLabels="dega dega ftUS"/, ""));
    const metres = { collar: { elevation: 700.5, unit: "m" as const, datum: "EPSG:5773" } };
    expect(make(d, metres)).toMatchObject({ ok: true, notes: [{ line: 5, message: expect.stringMatching(/700\.5 m in EPSG:5773.*700\.5 ftUS in EPSG:5773/) }] });
  });
  it("isn't settled by a centre line with no datum when the file's collar is in another", () => {
    const d = open(swap(diggsFile(), /(?<=<centerLine>.*)srsName="[^"]*"/, ""));
    expect(why(d, given(700.5, "NAVD88"))).toEqual([expect.stringMatching(/no named datum, but its collar is in NGVD29/)]);
    expect(make(d, given(700.5))).toMatchObject({ ok: true, notes: [] });
    expect(why(d, given(700, "NAVD88", { conversion: { to: "NGVD29", add: 0.5, unit: "ftUS", source: "Made up" } }))).toEqual([]);
  });
  it("is noted when it is where the centre line starts and the file's collar isn't", () => {
    expect(make(read({ position: "10.5 20.25 705.5" }), given(700.5))).toMatchObject({ ok: true, notes: [{ line: 5, message: expect.stringMatching(/700\.5 ftUS.*takes the place of.*705\.5 ftUS/) }] });
  });
  it("may be in another datum when the file's own collar and centre line agree", () => {
    expect(why(read(), given(3, "project"))).toEqual([]);
  });
  it("comes with a note when the file has no collar to compare the centre line with", () => {
    expect(messages(open(swap(diggsFile(), REF, "")))).toMatch(/centre line starts at 700\.5.*no collar/);
  });
});

describe("two units on one position", () => {
  it("that disagree give no depth", () => {
    const text = diggsFile().replaceAll('srsName="#lsr-1" srsDimension="1"', 'srsName="#lsr-1" srsDimension="1" uomLabels="ft" uom="m"');
    expect(stopped(text)).toMatch(/is labelled "ft" and "m" at once/);
    expect(stopped(text.replaceAll('uom="m"', 'uom="ft"'))).not.toMatch(/at once/);
    expect(stopped(diggsFile().replaceAll('srsName="#lsr-1" srsDimension="1"', 'srsName="#lsr-1" srsDimension="1" uomLabels="ft" uom="ft"'))).toBe("");
  });
  it("that disagree give no height", () => {
    const labels = 'uomLabels="dega dega ftUS"';
    const d = open(diggsFile().replaceAll(labels, `${labels} uom="m"`));
    expect(first(d).collar?.unit).toBeNull();
    expect(messages(d)).toMatch(/labelled "dega dega ftUS" and "m" at once/);
    expect(first(open(diggsFile().replaceAll(labels, `${labels} uom="ft[US]"`))).collar?.unit).toBe("ftUS");
  });
});

describe("a blank attribute", () => {
  const DEPTH = 'srsName="#lsr-1" srsDimension="1"';
  const LABELS = 'uomLabels="dega dega ftUS"';
  it.each([
    ["on the depths", diggsFile().replaceAll(DEPTH, `${DEPTH} uomLabels="" uom="m"`)],
    ["of spaces on the depths", diggsFile().replaceAll(DEPTH, `${DEPTH} uomLabels=" " uom="m"`)],
    ["on the depths, with the unit on what holds them", diggsFile().replaceAll(/<(LinearExtent|PointLocation)><gml:(pos|posList) srsName="#lsr-1"/g, '<$1 uom="m"><gml:$2 srsName="#lsr-1" uomLabels=""')],
  ])("doesn't hide a unit %s", (_what, text) => {
    expect(stopped(text)).toMatch(/is labelled "m", but its hole's depths are in ft/);
  });
  it("doesn't hide the unit of a height", () => {
    const d = open(diggsFile().replaceAll(LABELS, 'uomLabels="" uom="m"'));
    expect(first(d).collar?.unit).toBeNull();
    expect(messages(d)).toMatch(/labelled m, but EPSG 5702 is in ftUS/);
    expect(first(open(diggsFile().replaceAll(LABELS, 'uomLabels="" uom="m"').replaceAll("4326_5702", "4326_5773"))).collar?.unit).toBe("m");
  });
  it("doesn't hide a coordinate system, axes or a dimension", () => {
    const name = 'srsName="urn:diggs:def:crs:DIGGS:0.1:4326_5702"';
    const onHolder = diggsFile().replaceAll(/<(LinearExtent gml:id="cl-1"|PointLocation)><gml:(pos|posList) srsDimension="3" srsName="[^"]*"/g, `<$1 ${name}><gml:$2 srsDimension="3" srsName=""`);
    expect(first(open(onHolder)).collar?.datum).toBe("NGVD29");
    expect(stopped(onHolder)).toBe("");
    expect(stopped(diggsFile().replaceAll('axisLabels="latitude longitude height"', 'axisLabels=""').replaceAll(/srsDimension="\d"/g, 'srsDimension=" "'))).toBe("");
  });
});

describe("units on a position and on what holds it", () => {
  const two = (outer: string, inner: string) => diggsFile().replaceAll(/<(LinearExtent|PointLocation)><gml:(pos|posList) srsName="#lsr-1"/g, `<$1 ${outer}><gml:$2 srsName="#lsr-1" ${inner}`);
  it.each([['uom="m"', 'uom="ft"'], ['uomLabels="m"', 'uomLabels="ft"'], ['uomLabels="m"', 'uom="ft"'], ['uom="m"', 'uomLabels="ft" uom="ft"']])("that disagree give no depth: %s and %s", (outer, inner) => {
    expect(stopped(two(outer, inner))).toMatch(/water reading on line \d+.*is labelled "(m|ft)" and "(m|ft)" at once[^]*a layer is missing.*at once/);
  });
  it("that agree are read", () => {
    expect(stopped(two('uom="ft"', 'uomLabels="ft"'))).toBe("");
  });
  it("that disagree give no height", () => {
    const outer = (labels: string) => first(open(swap(diggsFile().replaceAll("4326_5702", "4326_5773"), "<PointLocation><gml:pos srsDimension", `<PointLocation uomLabels="${labels}"><gml:pos srsDimension`))).collar?.unit;
    expect(outer("dega dega m")).toBeNull();
    expect(outer("dega dega ft[US]")).toBe("ftUS");
  });
});

describe("coordinate systems on a position and on what holds it", () => {
  const PLAIN = "urn:diggs:def:crs:DIGGS:0.1:4326_5702";
  const collarIn = (outer: string, inner = PLAIN) => swap(diggsFile(), `<PointLocation><gml:pos srsDimension="3" srsName="${PLAIN}"`, `<PointLocation srsName="${outer}"><gml:pos srsDimension="3" srsName="${inner}"`);
  const centreIn = (outer: string) => swap(diggsFile(), '<LinearExtent gml:id="cl-1">', `<LinearExtent gml:id="cl-1" srsName="${outer}">`);
  const given = (datum: string) => ({ collar: { elevation: 700.5, unit: "ftUS" as const, datum } });

  it.each([
    ["another vertical system", PLAIN.replace("5702", "6360")], ["the same datum in another unit", PLAIN.replace("5702", "7968")], ["a vertical system alone", "urn:ogc:def:crs:EPSG::5703"],
    ["another map system", "EPSG:3734"], ["a 3D system with heights of its own", "EPSG:4979"], ["another compound system", "EPSG:5498"], ["a name that isn't a code", "#site-grid"],
    ["the same map system joined to a vertical one that can't be read", "urn:ogc:def:crs,crs:EPSG::4326,crs:LOCAL::9"],
  ])("give the collar no datum when the holder names %s", (_what, outer) => {
    const d = open(collarIn(outer));
    expect(first(d)).toMatchObject({ collar: { elevation: 700.5, datum: null }, position: { crs: null } });
    expect(d.notes).toContainEqual({ line: 5, message: `The position is in "${PLAIN}", but what holds it is in "${outer}", so no datum is taken from either.` });
    expect(why(d)[0]).toMatch(/its centre line is in NGVD29, but its collar is in no named datum/);
    expect(why(d, given("NGVD29"))).toEqual([]);
    expect(why(d, given("NAVD88"))).not.toEqual([]);
  });
  it("block the log when they differ on the centre line, until the collar is given in the file's datum", () => {
    const d = open(centreIn(PLAIN.replace("5702", "6360")));
    expect(messages(d)).toMatch(/4326_5702", but what holds it is in ".*4326_6360"/);
    expect(why(d)).toEqual([expect.stringMatching(/centre line is in no named datum, but its collar is in NGVD29/)]);
    expect(why(d, given("NAVD88"))).toEqual([expect.stringMatching(/no named datum/)]);
    expect(why(d, given("NGVD29"))).toEqual([]);
  });
  it("need a collar when both places differ the same way", () => {
    const other = PLAIN.replace("5702", "6360");
    const both = swap(collarIn(other), '<LinearExtent gml:id="cl-1">', `<LinearExtent gml:id="cl-1" srsName="${other}">`);
    expect(why(open(both))).toEqual([expect.stringMatching(/collar's elevation has no unit or datum/)]);
  });
  it.each([
    PLAIN, PLAIN.toUpperCase(), "EPSG:4326_5702", "EPSG:4326+5702", "urn:ogc:def:crs,crs:EPSG::4326,crs:EPSG::5702", "http://www.opengis.net/def/crs/EPSG/0/4326_5702",
    "EPSG:4326", "urn:ogc:def:crs:EPSG::4326", "urn:ogc:def:crs:EPSG:9.8:4326", "http://www.opengis.net/def/crs/EPSG/0/4326", "http://www.opengis.net/gml/srs/epsg.xml#4326", "urn:diggs:def:crs:DIGGS:0.1:4326", "EPSG:5702", " ",
  ])("agree when the holder names the same system, or its map or vertical part: %s", (outer) => {
    for (const text of [collarIn(outer), centreIn(outer)]) {
      expect(stopped(text)).toBe("");
      expect(messages(open(text))).toBe(messages(open(diggsFile())));
    }
  });
  it("agree when one names a compound system by its one code", () => {
    for (const [code, pair] of [["5498", "4269_5703"], ["5499", "4152_5703"], ["5500", "4759_5703"], ["6349", "6318_5703"], ["7406", "4267_5702"]] as const) {
      const unit = pair.endsWith("5703") ? "m" : "ftUS";
      const text = collarIn(`EPSG:${code}`).replaceAll("4326_5702", pair).replaceAll("dega dega ftUS", `dega dega ${unit}`);
      expect(stopped(text)).toBe("");
    }
  });
  it.each([
    ["EPSG:5498", "NAVD88", "m"], ["EPSG:5499", "NAVD88", "m"], ["EPSG:5500", "NAVD88", "m"],
    ["EPSG:6349", "NAVD88", "m"], ["EPSG:7406", "NGVD29", "ftUS"],
    ["EPSG:4269+5703", "NAVD88", "m"], ["urn:ogc:def:crs,crs:EPSG::4269,crs:EPSG::5703", "NAVD88", "m"],
    ["http://www.opengis.net/def/crs/EPSG/0/4269_5703", "NAVD88", "m"],
    ["http://www.opengis.net/def/crs-compound?1=http://www.opengis.net/def/crs/EPSG/0/4269&amp;2=http://www.opengis.net/def/crs/EPSG/0/5703", "NAVD88", "m"],
  ])("reads the vertical component when %s is the only name supplied", (system, datum, unit) => {
    const d = open(diggsFile().replaceAll(PLAIN, system).replaceAll(' uomLabels="dega dega ftUS"', ""));
    expect(first(d).collar).toMatchObject({ datum, unit });
    expect(make(d)).toMatchObject({ ok: true, log: { collar: { datum, unit } } });
  });
  it.each(["LOCAL:4326_5702", "#grid:4326_5702", "urn:ogc:def:crs,crs:LOCAL::4326,crs:EPSG::5702", "EPSG:5702_4326"])("does not infer an EPSG height from %s", (system) => {
    const d = open(diggsFile().replaceAll(PLAIN, system));
    expect(first(d).collar?.datum).toBeNull();
    expect(isOk(d)).toBe(false);
  });
  it("refuses an explicit height unit that contradicts the compound code", () => {
    const d = open(diggsFile().replaceAll(PLAIN, "EPSG:5498"));
    expect(first(d).collar).toMatchObject({ datum: "NAVD88", unit: null });
    expect(isOk(d)).toBe(false);
  });
  const ogc = "https://www.opengis.net/def/crs/EPSG/0/";
  const compound = "https://www.opengis.net/def/crs-compound?";
  it.each([
    "EPSG:7406", "EPSG:4267+5702", "urn:ogc:def:crs,crs:EPSG::4267,crs:EPSG::5702",
    `${compound}1=${ogc}4267&amp;2=${ogc}5702`, `${compound}2=${ogc}5702&amp;1=${ogc}4267`,
  ])("reads the vertical component even when the position alone declares %s", (name) => {
    const read = open(diggsFile().replaceAll(PLAIN, name));
    expect(first(read).collar).toMatchObject({ datum: "NGVD29", unit: "ftUS" });
    expect(why(read)).toEqual([]);
  });
  it.each([
    "EPSG:4267", "LOCAL:4267_5702", `${compound}1=${ogc}4267&amp;1=${ogc}5702`,
    `${compound}1=${ogc}5702&amp;2=${ogc}4267`, `${compound}1=${ogc}4267&amp;2=LOCAL:5702`,
  ])("does not guess a datum from %s", (name) => {
    const read = open(diggsFile().replaceAll(PLAIN, name));
    expect(first(read).collar?.datum).toBeNull();
    expect(why(read).length).toBeGreaterThan(0);
  });
  it("read the fuller name when the position gives only a part of the holder's", () => {
    const d = open(collarIn(PLAIN, "EPSG:4326"));
    expect(first(d)).toMatchObject({ collar: { datum: "NGVD29" }, position: { crs: PLAIN } });
    expect(why(d)).toEqual([]);
  });
  it("give no depth when they name two depth scales", () => {
    const on = (outer: string) => swap(diggsFile(), /<LinearExtent>(?=<gml:posList srsName="#lsr-1" srsDimension="1">9\n)/, `<LinearExtent srsName="${outer}">`);
    expect(stopped(on("#lsr-2"))).toMatch(/a layer is missing.*is measured along "#lsr-1" and "#lsr-2" at once/);
    expect(stopped(on("lsr-1"))).toBe("");
    expect(stopped(on("EPSG:4326"))).toMatch(/"#lsr-1" and "EPSG:4326" at once, and only one of them is a map system/);
    expect(stopped(on("#lsr-2"))).not.toMatch(/map system/);
  });
  it("are named in the notes of the read a script asks", () => {
    const read = GEOTECH_PACK_READS.find((r) => r.id === "geotech.diggs_borings")?.run(new Site().model, { diggs: collarIn(PLAIN.replace("5702", "6360")) });
    expect(read).toMatchObject({ borings: [{ log: null }], notes: expect.arrayContaining([{ line: 5, message: expect.stringMatching(/4326_5702.*4326_6360/) }]) });
  });
});

describe("the unit of a height", () => {
  const labelled = (labels: string, vertical = "5773") => first(open(diggsFile().replaceAll('uomLabels="dega dega ftUS"', `uomLabels="${labels}"`).replaceAll("4326_5702", `2263_${vertical}`)));
  it("isn't taken from the map's labels when the vertical system isn't known", () => {
    expect(labelled("ftUS ftUS").collar).toMatchObject({ unit: null, datum: "EPSG:5773" });
    expect(labelled("dega ftUS").collar?.unit).toBeNull();
    expect(labelled("ftUS ftUS m").collar?.unit).toBe("m");
    expect(labelled("m").collar?.unit).toBe("m");
    expect(labelled("ftUS ftUS m m").collar?.unit).toBeNull();
  });
});

describe("layers that belong to no hole", () => {
  const SET = '<LithologySystem gml:id="lith-1"><samplingFeatureRef xlink:href="#hole-1"/>';
  it.each([
    ["names a hole that isn't there", swap(diggsFile(), SET, SET.replace("#hole-1", "#hole-01"))],
    ["names a hole through a file", swap(diggsFile(), SET, SET.replace("#hole-1", "file.xml#hole-1"))],
    ["is only a link", swap(diggsFile(), /<observation>[^]*?<\/observation>/, '<observation xlink:href="#lith-1"/>')],
  ])("stop a hole with none when the set %s", (_what, text) => {
    expect(why(open(text))).toEqual([expect.stringMatching(/it has no layers, and the file has layers or observations tied to no hole \(line \d+\)/)]);
  });
  it("don't stop it when they are a sounding's", () => {
    const d = open(swap(diggsFile(), SET, SET.replace("#hole-1", "#cone-1")));
    expect(why(d)).toEqual([]);
    expect(messages(d)).toMatch(/X-1 has no layers in this file/);
  });
  it("are noted on a hole with a gap they may fill, and only there", () => {
    const after = `<observation>${SET.replace("lith-1", "lith-2").replace("#hole-1", "#hole-01")}${LAYER(9, 20, "Clay")}</LithologySystem></observation>`;
    const gap = read({ layers: `${LAYER(0, 9, "Sand")}${LAYER(20, 30.5, "Shale")}`, after });
    expect(why(gap)).toEqual([]);
    expect(make(gap).notes).toEqual([{ line: 3, message: expect.stringMatching(/Borehole X-1 has a stretch with no layer, and the file has layers or observations tied to no hole \(line \d+\)/) }]);
    expect(make(read({ after })).notes).toEqual([]);
  });
  it("are noted for a gap in the set that is chosen, not in all of them together", () => {
    const adrift = `<observation>${SET.replace("lith-1", "lith-3").replace("#hole-1", "#hole-01")}${LAYER(9, 20, "Clay")}</LithologySystem></observation>`;
    const second = (from: number, to: number) => `<observation>${SET.replace("lith-1", "lith-2")}${LAYER(from, to, "Till")}</LithologySystem></observation>${adrift}`;
    const whole = read({ layers: LAYER(0, 30.5, "Sand"), after: second(0, 20) });
    expect(make(whole, { system: "lith-1" })).toMatchObject({ ok: true, notes: [] });
    expect(messages(whole)).not.toMatch(/has a stretch with no layer/);
    const part = read({ layers: LAYER(0, 9, "Sand"), after: second(9, 30.5) });
    expect(make(part, { system: "lith-1" })).toMatchObject({ ok: true, notes: [{ message: expect.stringMatching(/has a stretch with no layer/) }] });
    expect(make(part)).toMatchObject({ ok: true, notes: [] });
  });
  it("are noted by hole when the file has none at all", () => {
    expect(messages(open(swap(diggsFile(), /<observation>[^]*?<\/observation>/, "")))).toMatch(/X-1 has no layers in this file/);
  });
  it("two sets that don't overlap are read as one, with a note", () => {
    const after = `<observation><LithologySystem gml:id="lith-2"><samplingFeatureRef xlink:href="#hole-1"/>${LAYER(9, 30.5, "Shale")}</LithologySystem></observation>`;
    const d = read({ layers: LAYER(0, 9, "Sand"), after });
    expect(make(d)).toMatchObject({ ok: true, log: { layers: { length: 2 } } });
    expect(messages(d)).toMatch(/2 sets of layers for X-1 \(lith-1, lith-2\) are read as one log/);
  });
});

describe("what stands beside a part that is read", () => {
  it.each([
    ["centerLine", "</centerLine>"], ["linearReferencing", "</linearReferencing>"], ["lrm", "</glr:lrm>"], ["samplingLocation", "</samplingLocation>"],
    ["referencePoint", "</referencePoint>"], ["primaryLithology", "</primaryLithology>"], ["samplingFeatureRef", '<samplingFeatureRef xlink:href="#hole-1"/>'],
  ])("is listed in %s", (holder, end) => {
    const to = end.startsWith("</") ? `<Other/>${end}` : end.replace("/>", "><Other/></samplingFeatureRef>");
    expect(listed(open(swap(diggsFile(), end, to)))).toContain(`${holder}/Other`);
  });
  it("loses a layer or a water reading when it may be another depth", () => {
    const layer = open(swap(diggsFile(), "</location>", "<MultiCurve/></location>"));
    expect(why(layer)).toEqual([expect.stringMatching(/a layer is missing.*MultiCurve/)]);
    expect(listed(layer)).toContain("location/MultiCurve");
    const water = open(swap(diggsFile(), "</waterLocation>", "<Other/></waterLocation>"));
    expect(why(water)).toEqual([expect.stringMatching(/water reading on line \d+.*Other/)]);
    expect(listed(water)).toContain("waterLocation/Other");
  });
  it("blocks a dry reading, in the reading or its strike", () => {
    expect(stopped(diggsFile({ water: reading('<status>Dry</status><waterDepth uom="ft">6</waterDepth>') }))).toMatch(/water reading on line \d+.*waterDepth/);
    expect(stopped(diggsFile({ water: `<strikeDepth uom="ft">6</strikeDepth>${reading("<status>Dry</status>")}` }))).toMatch(/water reading on line \d+.*strikeDepth/);
  });
  const DRY = reading("<status>Dry</status>");
  it.each([
    ["a depth beside the reading", diggsFile({ water: DRY.replace("<postStrikeReading>", '<postStrikeReading><waterDepth uom="ft">6</waterDepth>') }), /comes with waterDepth/],
    ["words beside the reading", diggsFile({ water: DRY.replace("<postStrikeReading>", "<postStrikeReading>wet after 24 h ") }), /comes with loose words/],
    ["a depth beside a first reading", diggsFile({ water: DRY.replaceAll("postStrikeReading", "initialWaterStrikeReading").replace("<initialWaterStrikeReading>", "<initialWaterStrikeReading><waterDepth/>") }), /comes with waterDepth/],
    ["a depth beside the strike", swap(diggsFile({ water: DRY }), "<waterStrike>", "<waterStrike><strikeDepth>6</strikeDepth>"), /comes with strikeDepth/],
    ["words beside the strike", swap(diggsFile({ water: DRY }), "<waterStrike>", "<waterStrike>wet at 6 ft"), /comes with loose words/],
    ["a description of the strike", diggsFile({ water: `<gml:description>Wet at 6</gml:description>${DRY}` }), /comes with description/],
    ["a remark on the strike", diggsFile({ water: `<remark>Wet at 6</remark>${DRY}` }), /comes with remark/],
  ])("blocks a dry reading with %s", (_what, text, problem) => {
    expect(stopped(text)).toMatch(problem);
  });
  it("takes a dry reading whose strike or reading has a name and an identifier", () => {
    expect(stopped(diggsFile({ water: `<gml:name>WS-1</gml:name><gml:identifier>1</gml:identifier>${DRY}` }))).toBe("");
    expect(stopped(diggsFile({ water: reading("<gml:name>R-1</gml:name><status>Dry</status>") }))).toBe("");
  });
  it("names the first few of many things beside a dry reading, and says there are more", () => {
    const many = Array.from({ length: 9 }, (_, i) => `<a${i}/>`).join("");
    expect(stopped(diggsFile({ water: many + DRY }))).toMatch(/comes with a0, a1, a2, a3, a4, and more, which/);
    expect(stopped(diggsFile({ water: DRY.replace("<postStrikeReading>", `<postStrikeReading>${many}`) }))).toMatch(/comes with a0, a1, a2, a3, a4, and more, which/);
  });
  it.each([["an element", '<waterDepth uom="ft">6</waterDepth>', /waterDepth/], ["loose words", "water at 6 ft", /loose words/], ["a late one of many", "<a/><b/><c/><d/><e/><f/><waterDepth/>", /waterDepth/]])("notes %s beside a dry reading's strike, in the borehole", (_what, inHole, name) => {
    const d = read({ water: DRY, inHole });
    expect(why(d)).toEqual([]);
    const note = d.notes.find((n) => /has a water reading that says it was dry/.test(n.message));
    expect(note?.message).toMatch(name);
    expect(messages(read({ inHole }))).not.toMatch(/says it was dry/);
  });
  it("adds no such note when nothing is beside it but an identifier", () => {
    expect(messages(read({ water: DRY, inHole: "<gml:identifier>1</gml:identifier>" }))).not.toMatch(/says it was dry/);
  });
  it("looks through what a strike holds once, not once for each reading", () => {
    const water = DRY.repeat(20_000);
    const time = (text: string) => { const began = performance.now(); open(text); return performance.now() - began; };
    // The same elements, outside the strike and then in it. Once for each reading was some fifty times slower.
    for (const many of ["<a/>".repeat(40_000), Array.from({ length: 60_000 }, (_, i) => `<a${i}/>`).join("")]) {
      const outside = time(diggsFile({ water, after: many }));
      expect(time(diggsFile({ water: many + water }))).toBeLessThan(4 * outside + 300);
    }
  }, 120_000);
  it("blocks a depth scale that starts or is offset anywhere", () => {
    expect(stopped(swap(diggsFile(), "<glr:lrm>", "<glr:startValue>5</glr:startValue><glr:lrm>"))).toMatch(/where it starts/);
    expect(stopped(swap(diggsFile(), "</glr:units>", "</glr:units><glr:offset>5</glr:offset>"))).toMatch(/where it starts/);
    expect(stopped(swap(diggsFile(), "<glr:lrm>", "<glr:startValue>0</glr:startValue><glr:lrm>"))).toBe("");
  });
  it("reads a unit written as uom on the depths themselves", () => {
    expect(stopped(diggsFile().replaceAll('srsName="#lsr-1" srsDimension="1"', 'srsName="#lsr-1" srsDimension="1" uom="m"'))).toMatch(/is labelled "m", but its hole's depths are in ft/);
  });
});
