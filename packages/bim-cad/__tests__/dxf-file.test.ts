/** @jest-environment node */
/**
 * One malformed entity can make a DXF unreadable. Each case shows what acad-ts writes and what we write
 * instead. If a case fails on its first expectation, a new acad-ts release got it right: delete that repair.
 */
import { ACadVersion, CadDocument, DimensionLinear, DwgReader, DxfWriter, Line, TextEntity, Viewport, Wipeout, XY, XYZ, type Entity } from "@node-projects/acad-ts";
import { repairDxf, writeDwgBytes, writeDxfBytes } from "../src/dxf-file";

function rawDxf(doc: CadDocument): string {
  const parts: string[] = [];
  DxfWriter.writeToStream({ write: (d: string | Uint8Array) => void parts.push(typeof d === "string" ? d : new TextDecoder().decode(d)) }, doc, false);
  return parts.join("");
}

/** The groups of the first entity of a kind, as `code value`. */
function groupsOf(dxf: string, name: string): string[] {
  const lines = dxf.split(/\r?\n/);
  const pairs: [string, string][] = [];
  for (const [i, code] of lines.entries()) {
    const value = lines[i + 1];
    if (i % 2 === 0 && value !== undefined) pairs.push([code.trim(), value]);
  }
  const from = pairs.findIndex(([code, value]) => code === "0" && value === name);
  const to = pairs.findIndex(([code], i) => i > from && code === "0");
  return pairs.slice(from, to).map(([code, value]) => `${code} ${value}`);
}

function withEntity(entity: Entity): { raw: string; ours: string } {
  const doc = new CadDocument(ACadVersion.AC1018);
  doc.entities?.add(entity);
  const raw = rawDxf(doc);
  return { raw, ours: repairDxf(raw, doc) };
}

it("marks a mask as a mask", () => {
  const mask = new Wipeout();
  mask.clipBoundaryVertices = [new XY(-0.5, -0.5), new XY(0.5, 0.5)];
  const { raw, ours } = withEntity(mask);
  expect(groupsOf(raw, "WIPEOUT")).toContain("100 AcDbRasterImage");
  expect(groupsOf(ours, "WIPEOUT")).toContain("100 AcDbWipeout");
  expect(groupsOf(ours, "WIPEOUT")).not.toContain("100 AcDbRasterImage");
});

it("writes a linear dimension's aligned half once, with its angle, and its rotated half as a name", () => {
  const dimension = new DimensionLinear();
  dimension.secondPoint = new XYZ(0, 10, 0);
  dimension.rotation = Math.PI / 2;
  dimension.horizontalDirection = -Math.PI / 2;
  const { raw, ours } = withEntity(dimension);
  expect(groupsOf(raw, "DIMENSION").filter((g) => g === "100 AcDbAlignedDimension")).toHaveLength(2);
  expect(groupsOf(raw, "DIMENSION")).toContain(`51 ${-Math.PI / 2}`);
  const groups = groupsOf(ours, "DIMENSION");
  expect(groups).toContain("51 -90");
  expect(groups.filter((g) => g === "100 AcDbAlignedDimension")).toHaveLength(1);
  expect(groups.filter((g) => g === "24 10")).toHaveLength(1);
  expect(groups.slice(-2)).toEqual(["50 90", "100 AcDbRotatedDimension"]);
});

it("gives a viewport its ID, whole axes and its turn", () => {
  const doc = new CadDocument(ACadVersion.AC1018);
  doc.updateCollections(true, true);
  const vp = new Viewport();
  vp.width = 4;
  vp.height = 3;
  vp.twistAngle = Math.PI / 2;
  doc.paperSpace?.layout?.addViewport(vp);
  const raw = rawDxf(doc);
  expect(groupsOf(raw, "VIEWPORT").some((g) => g.startsWith("69 ") || g.startsWith("120 "))).toBe(false);
  expect(groupsOf(raw, "VIEWPORT")).toEqual(expect.arrayContaining(["50 90", "51 0"]));
  const groups = groupsOf(repairDxf(raw), "VIEWPORT");
  expect(groups).toEqual(expect.arrayContaining(["69 1", "50 0", "51 90", "110 0.0", "120 0.0", "130 0.0", "111 1.0", "121 0.0", "131 0.0", "112 0.0", "122 1.0", "132 0.0"]));
  expect(repairDxf(repairDxf(raw))).toBe(repairDxf(raw));
});

it("plots by color, and leaves everything else as it was", () => {
  const line = new Line();
  line.endPoint = new XYZ(10, 0, 0);
  const { raw, ours } = withEntity(line);
  expect(raw).not.toContain("$PSTYLEMODE");
  expect(ours.replace(/ {2}9(\r?\n)\$PSTYLEMODE\r?\n290\r?\n1\r?\n/, "")).toBe(raw);
  expect(repairDxf(ours)).toBe(ours);
});

it("doesn't take a setting's name in a note for the setting", () => {
  const { raw, ours } = withEntity(new TextEntity("$PSTYLEMODE"));
  expect(ours.split("$PSTYLEMODE")).toHaveLength(3);
  expect(groupsOf(ours, "TEXT")).toEqual(groupsOf(raw, "TEXT"));
  const other = withEntity(new TextEntity("$PSLTSCALE"));
  expect(groupsOf(other.ours, "TEXT")).toEqual(groupsOf(other.raw, "TEXT"));
});

it("keeps characters outside ASCII, by number in formats older than UTF-8", () => {
  const written = (version: ACadVersion) => {
    const doc = new CadDocument(version);
    const layout = doc.modelSpace?.layout;
    if (!layout) throw new Error("Missing model layout");
    layout.pageName = "Ø 25 ft² — é";
    doc.updateCollections(true, true);
    doc.layouts?.add(layout);
    return new TextDecoder("utf-8", { fatal: true }).decode(writeDxfBytes(doc));
  };
  expect(written(ACadVersion.AC1032)).toContain("Ø 25 ft² — é");
  expect(written(ACadVersion.AC1018)).toContain("\\U+00D8 25 ft\\U+00B2 \\U+2014 \\U+00E9");
});

it("keeps characters an older DWG has no code for, by number", () => {
  const written = (version: ACadVersion) => {
    const doc = new CadDocument(version);
    doc.entities?.add(new TextEntity("Ø25 ≥ 2½"));
    return [...(DwgReader.readFromStream(new Uint8Array(writeDwgBytes(doc)).buffer).entities ?? [])].filter(e => e instanceof TextEntity).map(e => e.value);
  };
  expect(written(ACadVersion.AC1018)).toEqual(["Ø25 \\U+2265 2½"]);
  expect(written(ACadVersion.AC1032)).toEqual(["Ø25 ≥ 2½"]);
});
