/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { PCF_MAX_CHARS, PCF_MAX_LISTED, PCF_MAX_PIPES, PcfReadError, pcfUnderlayFrame, readPcfLinework, renderPcfLineworkBlock } from "../src/coordination/pcf-reference";
import { blockTableInputSchema, blockTableProblem, blockTableSpec, PCF_BLOCK_MAX_CHARS } from "../src/blocks/table-spec";
import { renderTableBlock } from "../src/drawing/views";
import { underlayWorldGeometry } from "../src/spaces/underlay-plane";
import type { BimElement } from "../src/types";

const pcf = (body: string, units = "UNITS-CO-ORDS MM-HUNDREDTHS\nUNITS-BORE INCH-SIXTEENTH") =>
  `ISOGEN-FILES unused-local-list.fls\n${units}\nPIPELINE-REFERENCE STUDY-01\n${body}\n`;
const refusal = (fn: () => unknown) => {
  try { fn(); } catch (e) { expect(e).toBeInstanceOf(PcfReadError); return (e as Error).message; }
  throw new Error("expected a refusal");
};

describe("readPcfLinework", () => {
  test("keeps coordinates, nominal bore and unread records separate on exact source lines", () => {
    const body = [
      "PIPE", "    END-POINT 24000 -10000 20000 32", "    END-POINT 14000 -10000 30000 32 extra-fact", "    ITEM-CODE A",
      "VALVE", "    END-POINT 0 0 0 32",
      "PIPE", "    END-POINT 1 1 5 32", "    END-POINT 2 2 5 48",
      "MATERIALS", "ITEM-CODE A", "    ITEM-DESCRIPTION External description",
    ].join("\n");
    const read = readPcfLinework(pcf(body));
    expect(read).toMatchObject({
      frame: "source", pipelines: ["STUDY-01"], units: { coordinates: "MM-HUNDREDTHS", bore: "INCH-SIXTEENTH" },
      pipes: [{ pipeline: "STUDY-01", sourceLine: 5, start: { x: 240, y: -100, z: 200 }, end: { x: 140, y: -100, z: 300 }, bore: 32, boreMm: 50.8 }],
      skipped: { VALVE: 1, PIPE: 1 },
      notRead: [
        { kind: "VALVE", line: 9, reason: "not-supported", pipeline: "STUDY-01" },
        { kind: "PIPE", line: 11, reason: "bore-mismatch", pipeline: "STUDY-01" },
      ],
      notReadOmitted: 0,
    });
    expect(read.pipes[0]!.lengthMm).toBeCloseTo(Math.hypot(100, 100), 9);
    expect(read.digest).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(readPcfLinework(pcf(body)).digest).toBe(read.digest);
    expect(readPcfLinework(pcf(body + "\n")).digest).not.toBe(read.digest);
    // The MATERIALS section and attributes are kept out, not read.
    expect(read.opaqueLines).toBeGreaterThanOrEqual(4);
  });

  test("bore units are separate from coordinate units, and CRLF files read the same", () => {
    const body = "PIPE\n    END-POINT 0 0 0 50\n    END-POINT 2.5 0 1 50";
    const inch = readPcfLinework(pcf(body, "UNITS-CO-ORDS INCH\nUNITS-BORE MM"));
    expect(inch.units).toEqual({ coordinates: "INCH", bore: "MM" });
    expect(inch.pipes[0]).toMatchObject({ end: { x: 63.5, y: 0, z: 25.4 }, bore: 50, boreMm: 50 });
    const crlf = readPcfLinework(pcf(body, "UNITS-CO-ORDS INCH\nUNITS-BORE MM").replace(/\n/g, "\r\n"));
    expect(crlf.pipes).toEqual(inch.pipes);
  });

  test("a malformed coordinate is not read and is reported with its line, never guessed", () => {
    const units = "UNITS-CO-ORDS MM\nUNITS-BORE MM";
    const cases: [string, string][] = [
      ["PIPE\n    END-POINT 0 0 0 50\n    END-POINT 1e999 0 0 50", "malformed-end-point"],
      ["PIPE\n    END-POINT 0 0 0 50\n    END-POINT 0x10 0 0 50", "malformed-end-point"],
      ["PIPE\n    END-POINT 0 0 0 50\n    END-POINT 1 0 0", "malformed-end-point"],
      ["PIPE\n    END-POINT 0 0 0 50\n    END-POINT 1 0 0 -50", "malformed-end-point"],
      ["PIPE\n    END-POINT 0 0 0 50", "end-point-count"],
      ["PIPE\n    END-POINT 0 0 0 50\n    END-POINT 1 0 0 50\n    END-POINT 2 0 0 50", "end-point-count"],
      ["PIPE\n    END-POINT 5 5 5 50\n    END-POINT 5 5 5 50", "zero-length"],
    ];
    for (const [body, reason] of cases) {
      const read = readPcfLinework(pcf(body, units));
      expect(read.pipes).toEqual([]);
      expect(read.notRead).toEqual([{ kind: "PIPE", pipeline: "STUDY-01", line: 5, reason }]);
    }
    // Hundredths and sixteenths are whole counts: a decimal there is malformed, not rounded.
    expect(readPcfLinework(pcf("PIPE\n    END-POINT 0 0 0 32\n    END-POINT 2.5 0 1 32")).notRead[0]?.reason).toBe("malformed-end-point");
  });

  test("units are never assumed: missing, repeated, late or unknown units are refused", () => {
    const body = "PIPE\n    END-POINT 0 0 0 50\n    END-POINT 2 0 1 50";
    expect(refusal(() => readPcfLinework(pcf(body, "UNITS-CO-ORDS FEET\nUNITS-BORE MM")))).toMatch(/line 2: coordinate units FEET/);
    expect(refusal(() => readPcfLinework(pcf(body, "UNITS-CO-ORDS MM")))).toMatch(/UNITS-CO-ORDS and UNITS-BORE must both come before/);
    expect(refusal(() => readPcfLinework(pcf(body, "UNITS-CO-ORDS MM\nUNITS-BORE MM\nUNITS-BORE INCH")))).toMatch(/declared twice/);
    expect(refusal(() => readPcfLinework(`${pcf(body, "UNITS-CO-ORDS MM\nUNITS-BORE MM")}UNITS-BORE INCH\n`))).toMatch(/before the first PIPELINE-REFERENCE/);
    expect(refusal(() => readPcfLinework(pcf(body, "UNITS-CO-ORDS MM MM\nUNITS-BORE MM")))).toMatch(/takes one unit/);
    expect(refusal(() => readPcfLinework("ISOGEN-FILES x\nUNITS-CO-ORDS MM\nUNITS-BORE MM\n"))).toMatch(/no PIPELINE-REFERENCE/);
    expect(refusal(() => readPcfLinework("ISOGEN-FILES x\n"))).toMatch(/no UNITS-CO-ORDS/);
  });

  test("untrusted text is capped and refused, not partly read", () => {
    const units = "UNITS-CO-ORDS MM\nUNITS-BORE MM";
    expect(refusal(() => readPcfLinework(""))).toMatch(/empty/);
    expect(refusal(() => readPcfLinework("PIPE\n"))).toMatch(/ISOGEN-FILES/);
    expect(refusal(() => readPcfLinework(pcf("PIPE\u0000", units)))).toMatch(/line 5: .*control character/);
    expect(refusal(() => readPcfLinework(pcf("PIPE\rX", units)))).toMatch(/control character/);
    expect(refusal(() => readPcfLinework(pcf("x".repeat(5000), units)))).toMatch(/line 5: the line is longer/);
    expect(refusal(() => readPcfLinework("ISOGEN-FILES x\n" + "a".repeat(PCF_MAX_CHARS)))).toMatch(/larger than/);
    expect(refusal(() => readPcfLinework("ISOGEN-FILES x\n" + "\n".repeat(60_001)))).toMatch(/more than 60,000 lines/);
    expect(refusal(() => readPcfLinework(pcf("", units).replace("STUDY-01", "")))).toMatch(/pipeline reference is empty/);
    const many = Array.from({ length: 201 }, (_, i) => `PIPELINE-REFERENCE P-${i}`).join("\n");
    expect(refusal(() => readPcfLinework(`ISOGEN-FILES x\n${units}\n${many}\n`))).toMatch(/more than 200 pipelines/);
    const pipe = (i: number) => `PIPE\n    END-POINT ${i} 0 0 50\n    END-POINT ${i + 1} 0 0 50`;
    const at = Array.from({ length: PCF_MAX_PIPES }, (_, i) => pipe(i)).join("\n");
    expect(readPcfLinework(pcf(at, units)).pipes).toHaveLength(PCF_MAX_PIPES);
    expect(refusal(() => readPcfLinework(pcf(`${at}\n${pipe(PCF_MAX_PIPES)}`, units)))).toMatch(/more than 2000 straight pipes/);
  });

  test("records past the listed limit are counted, not dropped", () => {
    const tees = Array.from({ length: PCF_MAX_LISTED + 5 }, () => "TEE\n    END-POINT 0 0 0 50").join("\n");
    const read = readPcfLinework(pcf(tees, "UNITS-CO-ORDS MM\nUNITS-BORE MM"));
    expect(read.skipped).toEqual({ TEE: PCF_MAX_LISTED + 5 });
    expect(read.notRead).toHaveLength(PCF_MAX_LISTED);
    expect(read.notReadOmitted).toBe(5);
  });

  test("a frame places the file's millimetres in the model and keeps the source points", () => {
    const read = readPcfLinework(pcf("PIPE\n    END-POINT 0 0 0 50\n    END-POINT 1000 0 0 50", "UNITS-CO-ORDS MM\nUNITS-BORE MM"), (p) => ({ x: p.x + 10, y: p.y + 20, z: p.z + 30 }));
    expect(read.frame).toBe("underlay");
    expect(read.pipes[0]).toMatchObject({ start: { x: 10, y: 20, z: 30 }, end: { x: 1010, y: 20, z: 30 }, sourceMm: { start: { x: 0, y: 0, z: 0 } } });
  });
});

describe("pcf_linework sheet block", () => {
  const TEXT = pcf("PIPE\n    END-POINT 0 0 0 50\n    END-POINT 1000 0 0 50\nELBOW\n    END-POINT 1000 0 0 50", "UNITS-CO-ORDS MM\nUNITS-BORE MM");
  const level = { id: "L1", kind: "level", name: "Level 1", elevationMm: 3000 } as unknown as BimElement;
  const drawing = (dx: number) => ({
    id: "dwg-1", kind: "drawing_underlay", levelId: "L1",
    source: { format: "dxf", provider: "local.cad", ref: "x.dxf", name: "x.dxf" },
    placement: { kind: "level", levelId: "L1" },
    calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: dx, y: 0 }, mmPerUnit: 1, rotationDeg: 0, method: "cad_units" },
  }) as unknown as BimElement;

  test("a stretched drawing aligns the pipe origin and transforms text baselines before rotation", () => {
    const u = {
      ...drawing(0),
      calibration: {
        sourceOrigin: { x: 4, y: 5 }, modelOrigin: { x: 150, y: 240 },
        mmPerUnit: 10, mmPerUnitY: 15, rotationDeg: 30, method: "two_points",
      },
      vectors: {
        layers: [], segments: [], bounds: { minX: 0, minY: 0, maxX: 20, maxY: 20 },
        texts: [0, 90, 45].map(rotationDeg => ({ text: "P", x: 4, y: 5, height: 2, rotationDeg, layerIndex: 0 })),
      },
    } as BimElement;
    if (u.kind !== "drawing_underlay") throw new Error("Expected an underlay");
    const elements = { L1: level, "dwg-1": u };
    const frame = pcfUnderlayFrame(elements, "dwg-1");
    if ("refused" in frame) throw new Error(frame.refused);
    const origin = frame.toModel({ x: 40, y: 75, z: 0 });
    expect(origin).toEqual({ x: 150, y: 240, z: 3000 });
    const texts = underlayWorldGeometry(elements, u)?.texts;
    expect(texts?.[0]).toMatchObject({ at: origin, heightMm: 30, rotationDeg: 30 });
    expect(texts?.[1]?.heightMm).toBeCloseTo(20);
    expect(texts?.[2]?.rotationDeg).toBeCloseTo(30 + Math.atan2(15, 10) * 180 / Math.PI);
    expect(texts?.[2]?.heightMm).toBeCloseTo(300 / Math.sqrt(162.5));
  });

  test("a partial read cannot place an elevated pipe at zero by omitting the host level", () => {
    const read = (underlay: BimElement, extra: Record<string, BimElement> = {}) =>
      pcfUnderlayFrame({ ...extra, "dwg-1": underlay }, "dwg-1");
    const refused = { hostMissing: true };
    expect(read(drawing(0))).toMatchObject(refused);
    expect(read({ ...drawing(0), placement: undefined } as BimElement)).toMatchObject(refused);
    const plane = { kind: "reference_plane", id: "rp", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 100, y: 0 } } as unknown as BimElement;
    const onPlane = (baseElevationMm?: number) => ({
      ...drawing(0), placement: { kind: "reference_plane", referencePlaneId: "rp", baseElevationMm },
    }) as unknown as BimElement;
    expect(read(onPlane(), { rp: plane })).toMatchObject(refused);
    const inherited = read(onPlane(), { rp: plane, L1: level });
    expect(inherited).toMatchObject({ dependsOn: ["dwg-1", "rp", "L1"] });
    const explicit = read(onPlane(3500), { rp: plane });
    expect(explicit).toMatchObject({ dependsOn: ["dwg-1", "rp"] });
    for (const [result, z] of [[inherited, 3000], [explicit, 3500]] as const) {
      if ("refused" in result) throw new Error(result.refused);
      expect(result.toModel({ x: 0, y: 0, z: 0 }).z).toBe(z);
    }
  });

  test("the schema takes it strictly and caps the stored text", () => {
    const ok = blockTableInputSchema.parse({ kind: "pcf_linework", title: "P", text: TEXT, underlayId: "dwg-1" });
    expect(blockTableSpec(ok)).toEqual({ kind: "pcf_linework", title: "P", text: TEXT, underlayId: "dwg-1" });
    expect(blockTableInputSchema.safeParse({ kind: "pcf_linework", title: "P", text: TEXT, extra: 1 }).success).toBe(false);
    expect(blockTableInputSchema.safeParse({ kind: "pcf_linework", title: "P", text: "x".repeat(PCF_BLOCK_MAX_CHARS + 1) }).success).toBe(false);
    expect(blockTableInputSchema.safeParse({ kind: "pcf_linework", title: "P", text: "" }).success).toBe(false);
  });

  test("it reads through the drawing each time, so moving the drawing reprints, and a deleted drawing says why", () => {
    const at = (dx: number) => renderTableBlock({ elements: { L1: level, "dwg-1": drawing(dx) } }, { kind: "pcf_linework", title: "P", text: TEXT, underlayId: "dwg-1" as never });
    const a = at(0);
    expect(a.unresolved).toEqual([]);
    expect(a.dependsOn).toEqual(["dwg-1", "L1"]);
    expect(a.text).toContain("1 straight pipe read, placed through linked drawing dwg-1");
    expect(a.text).toContain("Not read: ELBOW 1.");
    expect(a.text.split("\n")[0]).toBe("LINE | PIPELINE | START X | START Y | START Z | END X | END Y | END Z | BORE | BORE (MM)");
    expect(a.text).toContain("5 | STUDY-01 | 0 | 0 | 3000 | 1000 | 0 | 3000 | 50 mm | 50");
    expect(a.text).toContain("Line 8 ELBOW: not read yet.");
    expect(at(500).text).not.toBe(a.text);
    expect(at(0).text).toBe(a.text);
    const gone = renderTableBlock({ elements: { L1: level } }, { kind: "pcf_linework", title: "P", text: TEXT, underlayId: "dwg-1" as never });
    expect(gone).toMatchObject({ text: "STATUS | REASON\nNot read | Linked drawing dwg-1 no longer exists.", unresolved: ["dwg-1"] });
    const bad = renderPcfLineworkBlock({ elements: {} }, { title: "P", text: "ISOGEN-FILES x\n" });
    expect(bad.text).toMatch(/^This PCF can't be read\./);
    expect(bad.unresolved).toEqual(["pcf"]);
  });

  test("placing it refuses a drawing that isn't there or isn't a drawing", () => {
    const reader = (els: Record<string, BimElement>) => ({ find: (id: string) => els[id] }) as never;
    const spec = { kind: "pcf_linework", title: "P", text: TEXT, underlayId: "dwg-1" } as never;
    expect(blockTableProblem(reader({ "dwg-1": drawing(0) }), spec)).toBeNull();
    expect(blockTableProblem(reader({}), spec)).toMatch(/no longer exists/);
    expect(blockTableProblem(reader({ "dwg-1": level }), spec)).toMatch(/not a linked drawing/);
    expect(blockTableProblem(reader({}), { kind: "pcf_linework", title: "P", text: TEXT } as never)).toBeNull();
  });
});
