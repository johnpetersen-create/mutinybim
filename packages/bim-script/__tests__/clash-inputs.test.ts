/**
 * @jest-environment node
 *
 * After a save, a record that differs only in the fields of
 * `NOT_READ_BY_CLASH_CHECKS` is not checked for clashes again. That is right
 * only while no clash rule reads one of them. So the rules run over the
 * Showcase here with every such field watched, and a rule that starts reading
 * one fails this test instead of quietly missing a clash.
 */
import { loadManifoldEngine, MeshCache } from "@permitzip/bim-geometry";
import { setPartMeshProvider, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { finish, NOT_READ_BY_CLASH_CHECKS, sameForClashChecks } from "@permitzip/bim-lint";
import { clashSteps } from "../src/kit-checks";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";

const TYPES = ["hard", "self", "clearance", "dedicated_space", "ceiling"] as const;
/** Drawn records: no clash rule starts from them. */
const DRAWN = new Set<string>(["sheet", "view", "viewport", "drawing_item", "sheet_set"]);

/** The same object, telling `read` when one of `fields` is read by name. Copying the whole object isn't reading it. */
function watched<T extends object>(target: T, fields: readonly string[], read: (field: string) => void): T {
  let copying: string | symbol | null = null;
  return new Proxy(target, {
    getOwnPropertyDescriptor(from, key) {
      copying = key;
      return Reflect.getOwnPropertyDescriptor(from, key);
    },
    get(from, key) {
      const copied = copying === key;
      copying = null;
      if (!copied && typeof key === "string" && fields.includes(key)) read(key);
      return Reflect.get(from, key) as unknown;
    },
  });
}

let model: ModelState;
beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await loadManifoldEngine()));
  model = createShowcaseDemoModel("clash-inputs");
}, 120_000);

it("no clash rule reads a field a save may change without a new clash check", () => {
  const reads = new Map<string, string>();
  const note = (field: string) => {
    if (!reads.has(field)) reads.set(field, new Error(`${field} was read`).stack ?? "");
  };
  let keynotes = 0;
  const elements = Object.fromEntries(Object.entries(model.elements).map(([id, el]) => {
    const record: BimElement = { ...el };
    if (el.kind !== "part_type" && "values" in el && typeof el.values === "object") {
      keynotes += 1;
      Object.assign(record, { values: watched({ ...el.values, keynote: "M1" }, NOT_READ_BY_CLASH_CHECKS.values, note) });
    }
    return [id, watched(record, NOT_READ_BY_CLASH_CHECKS.record, note)];
  }));
  expect(keynotes).toBeGreaterThan(100);
  const every = { ...model, elements } as ModelState;
  const ids = Object.values(model.elements).filter((el) => !DRAWN.has(el.kind)).map((el) => el.id);
  const found = withModelStatePacks(every, () => finish(clashSteps(every, { scope: "touched", ruleset: "coordination", types: [...TYPES] }, ids)));
  expect(found.length).toBeGreaterThan(0);
  expect(Object.fromEntries(reads)).toEqual({});
}, 240_000);

it("only a change to those fields counts as no change", () => {
  const part = Object.values(model.elements).find((el) => el.kind === "part" && !("keynote" in (el.values ?? {})));
  if (part?.kind !== "part") throw new Error("the Showcase has no part without a keynote");
  const change = (more: object) => ({ ...part, ...more }) as BimElement;
  const { values: _values, ...bare } = part;
  expect(sameForClashChecks(part, change({ version: 99, values: { ...part.values, keynote: "M1" } }), model.elements, model.elements)).toBe(true);
  expect(sameForClashChecks(bare as BimElement, change({ values: { keynote: "M1" } }), model.elements, model.elements)).toBe(true);
  // Even text can be a part parameter. Without a definition we cannot tell.
  const noted = change({ values: { ...part.values, keynote: "M1" } });
  expect(sameForClashChecks(part, noted)).toBe(false);
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") throw new Error("missing part type");
  const definition = { ...type.definition, instanceParams: [...type.definition.instanceParams, { name: "keynote", label: "Finish", kind: "text" as const }] };
  const declared = { [part.typeId]: { ...type, definition } };
  expect(sameForClashChecks(part, noted, declared, declared)).toBe(false);
  expect(sameForClashChecks(part, change({ values: { ...part.values, width: 12_345 } }))).toBe(false);
  // A field this list doesn't know is checked.
  expect(sameForClashChecks(part, change({ somethingNew: true }))).toBe(false);
  expect(sameForClashChecks(undefined, part)).toBe(false);
  expect(sameForClashChecks(part, undefined)).toBe(false);
});
