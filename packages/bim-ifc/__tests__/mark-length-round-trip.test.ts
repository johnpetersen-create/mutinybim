/**
 * @jest-environment node
 *
 * A mark goes through IFC whole up to 255 characters, the length of a Tag and the
 * model's one mark limit (idea #114). Before, the importer cut every tag to 40
 * characters without a word, so "...-EAST" and "...-WEST" came in as the same mark.
 * A tag longer than 255 still comes in, cut to 255, and the report says so with the
 * whole tag. The fixture is synthetic: one storey, one product per mark length.
 */
import { MARK_MAX_LENGTH, type BimElement, type PartInstance } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

const markOf = (n: number): string => `${"P".repeat(n - 5)}-EAST`;
const SOURCE = { referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Synthetic marks", disciplines: ["mechanical"] };

/** A file with one air terminal per length, its Tag that long (its Name a short label to find it by). */
function fileWithTags(lengths: readonly number[]): string {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const storey = t.storeys.get("Level 1") ?? 0;
  lengths.forEach((n, i) => {
    const shape = t.body([t.extrude(t.rect(600, 400), 300)]);
    const placement = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([i * 2000, 0, 2700], [0, 0, 1], [1, 0, 0]));
    const id = t.add("IFCAIRTERMINAL", `${t.guid()},$,'T${n}',$,$,#${placement},#${shape},'${markOf(n)}',.DIFFUSER.`);
    t.contained.set(storey, [...(t.contained.get(storey) ?? []), id]);
  });
  return t.text();
}

const parts = (records: readonly BimElement[]): PartInstance[] => records.filter((r): r is PartInstance => r.kind === "part");

describe("a mark through IFC at 40, 41, 255 and 256 characters", () => {
  const lengths = [40, 41, 255, 256] as const;
  const plan = importIfc(fileWithTags(lengths), { model: hostModel(), ...SOURCE });
  const marks = parts(plan.records).map((p) => p.mark);

  it.each([40, 41, 255])("a %i-character tag comes in whole", (n) => {
    expect(marks).toContain(markOf(n));
  });

  it("a 256-character tag comes in as its first 255, and the report gives the whole tag", () => {
    expect(marks).toHaveLength(4);
    expect(marks).toContain(markOf(256).slice(0, MARK_MAX_LENGTH));
    const note = plan.report.notes.find((n) => n.includes("256 characters"));
    expect(note).toContain(`"${markOf(256)}"`);
    expect(note).toContain("255");
    // Only the one over-length tag is talked about.
    expect(plan.report.notes.filter((n) => n.startsWith("A mark of"))).toHaveLength(1);
  });

  it("a 255-character mark is written to the Tag whole and read back the same", () => {
    const model = { ...hostModel(), elements: { ...hostModel().elements, ...Object.fromEntries(parts(plan.records).filter((p) => p.mark.length <= 255).map((p) => [p.id, p])), ...Object.fromEntries(plan.records.filter((r) => r.kind === "part_type").map((r) => [r.id, r])) } };
    const { text } = exportIfc({ model, project: { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "Synthetic marks" }, timeStamp: "2026-12-08T00:00:00" });
    const tags = readIfcSource(text, SOURCE).products.map((p) => p.tag).filter((t): t is string => typeof t === "string" && t.endsWith("-EAST"));
    expect(tags).toEqual(expect.arrayContaining([markOf(40), markOf(41), markOf(255)]));
    expect(Math.max(...tags.map((t) => t.length))).toBe(255);
  });
});
