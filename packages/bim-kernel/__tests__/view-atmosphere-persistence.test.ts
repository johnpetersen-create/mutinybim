/**
 * @jest-environment node
 */
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  commandSchema,
  mergeViewAtmosphere,
  planCommit,
  resolveViewProps,
  viewAtmosphereSchema,
  viewMoodOf,
  withUpgradePolicy,
  type CommandRequest,
  type ModelState,
  type ViewElement,
} from "../src";

const NOW = () => "2026-12-12T00:00:00.000Z";
const ACTOR = { id: "tester", name: "Tester", kind: "human" as const };
let seq = 0;

function emptyModel(): ModelState {
  return {
    modelId: "m-atm",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function commit(head: ModelState, rawCommand: Record<string, unknown>): ModelState {
  seq += 1;
  const req: CommandRequest = {
    idempotencyKey: `atm-${seq}`,
    baseRevision: head.revision,
    actor: ACTOR,
    command: commandSchema.parse(rawCommand),
  };
  const d = planCommit(head, [], req, NOW);
  if (!d.ok) throw new Error(`Command refused: ${d.error.message}`);
  return d.model;
}

describe("ViewProps.atmosphere persistence (#902)", () => {
  test("persists atmosphere through create_view and updates/clears via set_view_properties", () => {
    let model = emptyModel();
    model = commit(model, {
      type: "create_view",
      viewId: "v-dusk",
      name: "3D — Dusk Hero",
      viewType: "three_d",
      props: {
        visualStyle: "realistic",
        projection: "perspective",
        atmosphere: {
          lightingPreset: "dusk",
          useSolarTime: true,
          localTimeHours: 19.5,
          dayOfYear: 172,
          hdriMode: "golden_hour",
          hdriAsBackground: true,
          exposureOffset: 0.25,
          emitterDimmer: 1.4,
          emitterColorTempK: 3000,
          interiorSpotShadows: true,
          siteContext: { terrain: true, imagery: true, massing: true, scatter: false },
        },
      },
    });

    const view = model.elements[asElementId("v-dusk")] as ViewElement;
    expect(view.props?.atmosphere).toEqual({
      lightingPreset: "dusk",
      useSolarTime: true,
      localTimeHours: 19.5,
      dayOfYear: 172,
      hdriMode: "golden_hour",
      hdriAsBackground: true,
      exposureOffset: 0.25,
      emitterDimmer: 1.4,
      emitterColorTempK: 3000,
      interiorSpotShadows: true,
      siteContext: { terrain: true, imagery: true, massing: true, scatter: false },
    });

    model = commit(model, {
      type: "set_view_properties",
      viewId: "v-dusk",
      props: {
        atmosphere: {
          lightingPreset: "night",
          exposureOffset: -0.2,
          emitterColorTempK: 2700,
        },
      },
    });
    const updated = model.elements[asElementId("v-dusk")] as ViewElement;
    expect(updated.props?.atmosphere).toEqual({
      lightingPreset: "night",
      exposureOffset: -0.2,
      emitterColorTempK: 2700,
    });

    model = commit(model, {
      type: "set_view_properties",
      viewId: "v-dusk",
      props: { atmosphere: null },
    });
    const cleared = model.elements[asElementId("v-dusk")] as ViewElement;
    expect(cleared.props?.atmosphere).toBeUndefined();
  });

  test("enforces template atmosphere when view_template locks visual_style", () => {
    withUpgradePolicy(() => true, () => {
      let model = emptyModel();
      model = commit(model, {
        type: "create_view_template",
        viewTemplateId: "tpl-render",
        name: "Presentation Dusk",
        locks: ["visual_style"],
        props: {
          visualStyle: "realistic",
          atmosphere: {
            lightingPreset: "dusk",
            exposureOffset: 0.3,
            hdriMode: "golden_hour",
          },
        },
      });
      model = commit(model, {
        type: "create_view",
        viewId: "v-1",
        name: "3D View",
        viewType: "three_d",
        props: {
          viewTemplateId: "tpl-render",
          atmosphere: { lightingPreset: "noon" },
        },
      });

      const view = model.elements[asElementId("v-1")] as ViewElement;
      const resolved = resolveViewProps(model.elements, view);
      expect(resolved.props.atmosphere).toEqual({
        lightingPreset: "dusk",
        exposureOffset: 0.3,
        hdriMode: "golden_hour",
      });
    });
  });

  test("rejects unsafe hdriUri schemes and merges nested siteContext cleanly", () => {
    expect(viewAtmosphereSchema.safeParse({ hdriMode: "custom", hdriUri: "javascript:alert(1)" }).success).toBe(false);
    expect(viewAtmosphereSchema.safeParse({ hdriMode: "custom", hdriUri: "https://cdn.example.com/sky.hdr" }).success).toBe(true);
    expect(viewAtmosphereSchema.safeParse({ hdriMode: "custom", hdriUri: "preset:studio" }).success).toBe(true);

    expect(
      mergeViewAtmosphere(
        { lightingPreset: "noon", siteContext: { terrain: true, scatter: true } },
        { exposureOffset: 0.4, siteContext: { scatter: false } },
      ),
    ).toEqual({
      lightingPreset: "noon",
      exposureOffset: 0.4,
      siteContext: { terrain: true, scatter: false },
    });
  });

  test("saves a mood, refuses one nobody could see in, and changes part of it", () => {
    const mood = { darkness: 0.9, fog: { visibilityMm: 9000, color: "#8a93a0" }, flicker: 0.6, flashlight: { beamDeg: 32 } };
    const model = commit(emptyModel(), { type: "create_view", viewId: "v-mood", name: "3D — After hours", viewType: "three_d", props: { atmosphere: { lightingPreset: "night", ...mood } } });
    expect((model.elements[asElementId("v-mood")] as ViewElement).props?.atmosphere).toMatchObject(mood);
    for (const wrong of [{ darkness: 2 }, { fog: {} }, { fog: { visibilityMm: 0 } }, { fog: { visibilityMm: 9000, color: "gray" } }, { flicker: -1 }, { flashlight: { beamDeg: 200 } }, { flashlight: { colour: "#ffffff" } }]) {
      expect([wrong, viewAtmosphereSchema.safeParse(wrong).success]).toEqual([wrong, false]);
    }
    expect(mergeViewAtmosphere(mood, { fog: { visibilityMm: 3000 }, flashlight: null })).toEqual({ ...mood, fog: { visibilityMm: 3000, color: "#8a93a0" }, flashlight: null });
    expect(viewMoodOf({ lightingPreset: "night", ...mood })).toEqual(mood);
  });
});
