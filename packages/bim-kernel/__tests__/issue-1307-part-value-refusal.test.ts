/**
 * @jest-environment node
 *
 * #1307: `set_element_values` refused "sewer_invert is a parameter of Part SEWER-OUT-1's type; set it
 * with set_parameters". The type defines `sewer_invert` as an *instance* parameter, and `set_parameters` with scope
 * "instance" worked. The refusal now says which kind of parameter the key is and gives the exact call that sets it:
 * scope "instance" for an instance parameter, scope "type" (every part of that type changes) for a type parameter.
 */
import { partTypeDefinitionSchema, type ModelState } from "../src";
import { bindModelPacks, unbindModelPacks } from "../src/packs";
import { CIVTEST_SET, STRUCTURE, commit, site, tryCommit } from "./c5e-r3-fixtures";

const MODEL = "issue-1307";
beforeAll(() => bindModelPacks(MODEL, CIVTEST_SET));
afterAll(() => unbindModelPacks(MODEL));

const WITH_TYPE_PARAM = partTypeDefinitionSchema.parse({
  ...STRUCTURE,
  typeName: "60 in.",
  typeParams: [{ name: "barrel_diameter", label: "Barrel diameter", kind: "length", unit: "mm" }],
  typeValues: { barrel_diameter: 1524 },
});

describe("#1307 set_element_values on a part names where each key is set", () => {
  let m: ModelState;
  beforeAll(() => {
    m = commit(site(MODEL), { type: "place_part", partId: "mh3", typeId: "pt-mh60", partType: WITH_TYPE_PARAM, levelId: "lvl-site", position: { x: 60_000, y: 0 }, mark: "MH-3" });
  });

  it("an instance parameter: set_parameters with scope instance, which then works", () => {
    const r = tryCommit(m, { type: "set_element_values", elementIds: ["mh3"], values: { inlet_capacity: 4 } });
    expect(r.ok ? "" : r.message).toBe('inlet_capacity is an instance parameter of Part MH-3\'s type: each part keeps its own value. Set it with set_parameters { id: "mh3", scope: "instance", values: { inlet_capacity: … } }');
    const fixed = commit(m, { type: "set_parameters", id: "mh3", scope: "instance", values: { inlet_capacity: 4 } });
    expect(fixed.elements["mh3"]).toMatchObject({ values: { inlet_capacity: 4 } });
  });

  it("a type parameter: set_parameters with scope type, which changes every part of that type", () => {
    const r = tryCommit(m, { type: "set_element_values", elementIds: ["mh3"], values: { barrel_diameter: 1800 } });
    expect(r.ok ? "" : r.message).toBe('barrel_diameter is a type parameter of Part MH-3: it changes every part of type 60 in.. Set it with set_parameters { id: "mh3", scope: "type", values: { barrel_diameter: … } }');
  });

  it("a key the type doesn't define is neither", () => {
    const r = tryCommit(m, { type: "set_element_values", elementIds: ["mh3"], values: { sewer_invert: 1 } });
    expect(r.ok ? "" : r.message).toBe("sewer_invert isn't a parameter of Part MH-3's type (60 in.), and isn't a pack parameter (<pack>.<name>); add it to the type as an instance parameter, save the type again and set it with set_parameters, or name the pack parameter");
  });
});
