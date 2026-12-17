/** @jest-environment node */
import { resolve } from "node:path";
import { asElementId, reviewNativeSubsystem, type ModelState, type NativeSubsystemRecipe } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runExample } from "../src/examples";

const source = KIT_EXAMPLE_SOURCES["native-equipment-interface"] ?? "";
const tol = { toleranceMm: 0.05, toleranceDeg: 1 };
const port = (id: string) => ({ elementId: asElementId("b04-" + id), port: "mate" });
const recipe: NativeSubsystemRecipe = {
  id: "mounted-equipment-test",
  members: [
    ["a", "adapter", 1000, 2000, false],
    ["b", "adapter", 900.718, 2011.962, true],
    ["c", "adapter", 3000, 2000, false],
    ["d", "round", 2900.718, 2011.962, true],
  ].map(([label, type, x, y, upper]) => ({
    id: "b04-" + label, role: "Test adapter", typeId: "b04." + type,
    levelId: upper ? "b04-high" : "b04-low",
    zone: upper ? "fixture upper service zone" : "fixture lower service zone",
    pose: { atMm: { x: Number(x), y: Number(y), z: upper ? 300 : 1600 }, mount: "on_side", rotationDeg: upper ? 210 : 30, ...tol },
  })),
  interfaces: [
    { id: "joined", kind: "attachment", connectorDomain: "duct", service: "supply_air", from: port("a"), to: port("b"), ...tol },
    { id: "incompatible", kind: "attachment", connectorDomain: "duct", service: "supply_air", from: port("c"), to: port("d"), ...tol },
    { id: "missing", kind: "route", domain: "duct", systemId: "b04-not-routed", service: "supply_air", from: port("a"), to: port("b"), ...tol },
  ],
};

let model: ModelState;

beforeAll(async () => {
  const saved = await runExample(source, { repoRoot: resolve(__dirname, "../../.."), modelId: "native-mounted-equipment" });
  // Use only records that survive the same JSON boundary as a saved model.
  model = JSON.parse(JSON.stringify(saved.model)) as ModelState;
}, 120_000);

it("reads native mounted ports at independent world coordinates, profile and facing, with no writes", () => {
  const snapshot = JSON.stringify(model);
  const review = reviewNativeSubsystem(model, recipe);
  const [a, b] = review.members;
  expect(a?.observed).toMatchObject({ mount: "on_side", rotationDeg: 30, levelId: "b04-low", absoluteAtMm: { x: 1000, y: 2000, z: 4800 } });
  expect(b?.observed).toMatchObject({ mount: "on_side", rotationDeg: 210, levelId: "b04-high", absoluteAtMm: { x: 900.718, y: 2011.962, z: 4800 } });
  const result = review.interfaces[0];
  expect(result).toMatchObject({ status: "native_attachment_verified", geometry: "verified", continuity: "reciprocal", issues: [] });
  // Vector construction independent of the native transform. Turning the
  // authored offset (20, 30, 40) on its side gives (-40, 30, 20).
  const theta = Math.PI / 6;
  const x = 1000 - 40 * Math.cos(theta) - 30 * Math.sin(theta);
  const y = 2000 - 40 * Math.sin(theta) + 30 * Math.cos(theta);
  expect(result?.joints).toHaveLength(2);
  for (const [i, joint] of (result?.joints ?? []).entries()) {
    const sign = i === 0 ? 1 : -1;
    expect(joint.atMm.x).toBeCloseTo(x, 2);
    expect(joint.atMm.y).toBeCloseTo(y, 2);
    expect(joint.atMm.z).toBe(4820);
    expect(joint.direction.x).toBeCloseTo(sign * Math.cos(theta), 6);
    expect(joint.direction.y).toBeCloseTo(sign * Math.sin(theta), 6);
    expect(joint.direction.z).toBe(0);
    expect(joint).toMatchObject({
      widthDirection: { x: 0, y: 0, z: 1 }, profile: { shape: "rect", width: 100, height: 50 },
      domain: "duct", service: "supply_air", link: port(i === 0 ? "b" : "a"),
    });
  }
  expect(model.elements["b04-a"]).toMatchObject({ links: { mate: port("b") } });
  expect(model.elements["b04-b"]).toMatchObject({ links: { mate: port("a") } });
  expect(JSON.stringify(model)).toBe(snapshot);
});

it("separates unjoined and one-sided native attachment records from bad profiles and absent paths", () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => model.elements[port(id).elementId]);
  if (a?.kind !== "part" || b?.kind !== "part" || c?.kind !== "part" || d?.kind !== "part") throw new Error("Missing mounted test witness.");
  const baseline = reviewNativeSubsystem(model, recipe);
  expect(baseline.interfaces[1]).toMatchObject({ status: "unresolved", geometry: "incompatible", continuity: "unjoined",
    issues: [expect.objectContaining({ code: "connector_shape" })] });
  expect(baseline.interfaces[2]).toMatchObject({ status: "unresolved", geometry: "unresolved", continuity: "missing_route",
    issues: expect.arrayContaining([expect.objectContaining({ code: "route_not_supplied" })]) });
  const look = (...overrides: (typeof a)[]) => reviewNativeSubsystem({
    ...model, elements: { ...model.elements, ...Object.fromEntries(overrides.map((part) => [part.id, part])) },
  }, recipe);
  expect(look({ ...a, links: {} }, { ...b, links: {} }).interfaces[0]).toMatchObject({
    status: "references_aligned", geometry: "verified", continuity: "unjoined", issues: [],
  });
  expect(look({ ...b, links: {} }).interfaces[0]).toMatchObject({
    status: "unresolved", geometry: "verified", continuity: "nonreciprocal", issues: [expect.objectContaining({ code: "joint_link" })],
  });
  // Reciprocity in the saved records alone does not establish a physical fit.
  expect(look({ ...c, links: { mate: port("d") } }, { ...d, links: { mate: port("c") } }).interfaces[1]).toMatchObject({
    status: "unresolved", geometry: "incompatible", continuity: "reciprocal", issues: [expect.objectContaining({ code: "connector_shape" })],
  });
});

it("does not mistake the wrong mount or a wrong declared service for verified geometry", () => {
  const member = recipe.members[0];
  const attachment = recipe.interfaces[0];
  if (!member || attachment?.kind !== "attachment") throw new Error("Missing expected port and mount.");
  const wrongMount = reviewNativeSubsystem(model, {
    ...recipe, members: [{ ...member, pose: { ...member.pose, mount: "turned_over" } }, ...recipe.members.slice(1)],
  });
  expect(wrongMount.members[0]?.issues).toEqual([{ code: "member_pose", subject: "b04-a" }]);
  expect(wrongMount.interfaces[0]).toMatchObject({ status: "unresolved", geometry: "unresolved", continuity: "unresolved" });
  expect(reviewNativeSubsystem(model, {
    ...recipe, interfaces: [{ ...attachment, connectorDomain: "pipe", service: "domestic_cold_water" }],
  }).interfaces[0]).toMatchObject({ status: "unresolved", geometry: "incompatible", continuity: "reciprocal",
    issues: expect.arrayContaining([expect.objectContaining({ code: "connector_service" })]) });
});

it("reports a same-shape size mismatch instead of accepting a reciprocal record", () => {
  const part = model.elements["b04-b"];
  const type = model.elements["b04.adapter"];
  const planned = recipe.members[1];
  if (part?.kind !== "part" || type?.kind !== "part_type" || !planned) throw new Error("Missing mounted type witness.");
  const larger = {
    ...type, id: asElementId("b04.adapter-larger"),
    definition: { ...type.definition, connectors: type.definition.connectors.map((connector) => ({ ...connector, width: 125 })) },
  };
  const altered = {
    ...model, elements: { ...model.elements, [larger.id]: larger, [part.id]: { ...part, typeId: larger.id } },
  };
  const members = recipe.members.map((member) => member.id === part.id ? { ...member, typeId: larger.id } : member);
  expect(reviewNativeSubsystem(altered, { ...recipe, members }).interfaces[0]).toMatchObject({
    status: "unresolved", geometry: "incompatible", continuity: "reciprocal", issues: [expect.objectContaining({ code: "connector_size" })],
  });
});
