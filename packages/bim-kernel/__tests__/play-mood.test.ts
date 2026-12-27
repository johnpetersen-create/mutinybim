import { asElementId, DEFAULT_SETTINGS, playCopy, viewAtmosphereSchema, type ModelState, type ViewAtmosphere } from "../src";

const HALL = asElementId("hall");
const forGuests = (atmosphere: object) => {
  const view = { id: HALL, kind: "view", version: 1, authoredRev: {}, partition: { level: "*", zone: "Z1", discipline: "general" }, name: "The hall at night", viewType: "three_d", cropMin: { x: 0, y: 0 }, cropMax: { x: 9000, y: 9000 }, props: { atmosphere } };
  const own = playCopy({ modelId: "m", revision: 1, connections: [], settings: DEFAULT_SETTINGS, elements: { [HALL]: view } } as unknown as ModelState, HALL).model.elements[HALL];
  return own?.kind === "view" ? own.props?.atmosphere : undefined;
};
const MOOD: ViewAtmosphere = { lightingPreset: "night", darkness: 0.9, fog: { visibilityMm: 9000, color: "#8a93a0" }, flicker: 0.4, flashlight: { on: true, beamDeg: 30, reachMm: 12_000, brightness: 2, color: "#ffeedd" } };

test("a dark, foggy view is as dark and foggy for a guest, who gets the flashlight too", () => {
  expect(viewAtmosphereSchema.parse(MOOD)).toEqual(MOOD);
  expect(forGuests(MOOD)).toEqual(MOOD);
  // A plain flashlight says nothing of itself, and null says the view has none.
  for (const plain of [{ fog: null, flashlight: {} }, { fog: { visibilityMm: 270_000, sky: true } }, { fog: { visibilityMm: 9000 }, flashlight: null }]) expect(forGuests(plain)).toEqual(plain);
});

test("what nobody has decided about in the fog and the flashlight stays behind", () => {
  expect(forGuests({ ...MOOD, fog: { ...MOOD.fog, note: "secret" }, flashlight: { ...MOOD.flashlight, note: "secret" } })).toEqual(MOOD);
});
