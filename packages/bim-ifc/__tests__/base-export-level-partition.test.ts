/**
 * @jest-environment node
 *
 * `exportIfcOntoBase` and the partition of the levels and part types an import makes. One importer writes none on them and another the
 * global one (`GLOBAL_PARTITION`). Both mean the same, so a model from either comes back; any other difference counts.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { GLOBAL_PARTITION, landImport, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, exportIfcOntoBase, importIfc } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { scene } from "./base-fixtures";
import { hostModel } from "./i9-fixtures";

type Records = Parameters<typeof landImport>[1];
type Kernel = typeof import("@permitzip/bim-kernel");

/** The partition the import in use gives the levels and part types it makes. */
let given: BimElement["partition"];
const mockRecords = (records: Records): Records => records.map((r) => {
  if (r.kind !== "level" && r.kind !== "part_type") return r;
  const { partition: _p, ...record } = r;
  return (given ? { ...record, partition: given } : record) as BimElement;
});
jest.mock("@permitzip/bim-kernel", () => {
  const kernel = jest.requireActual<Kernel>("@permitzip/bim-kernel");
  return { ...kernel, landImport: (model: ModelState, records: Records) => kernel.landImport(model, mockRecords(records)) };
});

beforeAll(() => installFirstPartyAddOns());

const text = scene();
const imported = (partition: BimElement["partition"]): ModelState => withUpgradePolicy(() => true, () => {
  given = partition;
  const host = hostModel();
  return landImport(host, importIfc(text, { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Sample", disciplines: [] }).records).model;
});
const levelOf = (m: ModelState): BimElement => {
  const level = Object.values(m.elements).find((e) => e.kind === "level" && e.id.startsWith("imp."));
  if (!level) throw new Error("the import made no level");
  return level;
};
const withLevel = (m: ModelState, fields: object): ModelState => ({ ...m, elements: { ...m.elements, [levelOf(m).id]: { ...levelOf(m), ...fields } as BimElement } });

/** Written back while the import gives its levels `partition`. */
function back(m: ModelState, partition: BimElement["partition"], keepOriginal = false): string {
  given = partition;
  try {
    return textOfBytes(exportIfcOntoBase({ model: JSON.parse(JSON.stringify(m)) as ModelState, base: bytesOfText(text), keepOriginal }).bytes);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
    throw err;
  }
}

describe("imported level or part type without a partition, and one with the global partition", () => {
  it.each([
    ["imported without one, read again with the global one", undefined, GLOBAL_PARTITION],
    ["imported with the global one, read again without one", GLOBAL_PARTITION, undefined],
  ])("%s: the file comes back, and a real change to the level still stops", (_name, then, now) => {
    const m = imported(then);
    expect(levelOf(m).partition).toEqual(then);
    expect(back(m, now)).toBe(text);
    for (const [fields, said] of [
      [{ name: "Mine" }, "name"],
      [{ elevationMm: 3600 }, "elevationMm"],
      [{ partition: { ...GLOBAL_PARTITION, zone: "Z2" } }, "partition"],
      [{ partition: { ...GLOBAL_PARTITION, discipline: "structure" } }, "partition"],
    ] as const) for (const keep of [false, true]) expect(back(withLevel(m, fields), now, keep)).toMatch(new RegExp(`level "[^"]+".*(changed|differs in): .*${said}|don't read back`));
  });

  it.each([
    ["imported without one, read again with the global one", undefined, GLOBAL_PARTITION],
    ["imported with the global one, read again without one", GLOBAL_PARTITION, undefined],
  ])("a part type %s: the file comes back without the option, and a real change still needs it", (_name, then, now) => {
    const m = imported(then);
    const type = Object.values(m.elements).find((e) => e.kind === "part_type" && e.id.startsWith("imp."));
    if (type?.kind !== "part_type") throw new Error("the import made no part type");
    expect(type.partition).toEqual(then);
    expect(back(m, now)).toBe(text);
    for (const [fields, said] of [
      [{ definition: { ...type.definition, typeName: "Mine" } }, "definition"],
      [{ partition: { ...GLOBAL_PARTITION, zone: "Z2" } }, "partition"],
      [{ partition: { ...GLOBAL_PARTITION, discipline: "structure" } }, "partition"],
    ] as const) {
      const edited = { ...m, elements: { ...m.elements, [type.id]: { ...type, ...fields } as BimElement } };
      expect(back(edited, now)).toMatch(new RegExp(`add --keep-original[^]*part type .*differs in: .*${said}`));
      expect(back(edited, now, true)).toBe(text);
    }
  });

  it("only levels and part types: another object without a partition, or with the global one, still stops", () => {
    const m = imported(undefined);
    const table = Object.values(m.elements).find((e) => e.kind === "component");
    if (!table) throw new Error("no table");
    for (const partition of [undefined, GLOBAL_PARTITION]) expect(back({ ...m, elements: { ...m.elements, [table.id]: { ...table, partition } as BimElement } }, GLOBAL_PARTITION)).toMatch(/"Table".*partition/);
    // A record that has the global one in every import: without it, it was changed.
    const type = Object.values(m.elements).find((e) => e.id.startsWith("imp.") && e.kind !== "level" && e.kind !== "part_type" && e.partition?.level === GLOBAL_PARTITION.level);
    if (!type) throw new Error("no record with the global partition");
    expect(back({ ...m, elements: { ...m.elements, [type.id]: { ...type, partition: undefined } as BimElement } }, GLOBAL_PARTITION)).toMatch(/partition/);
  });
});
