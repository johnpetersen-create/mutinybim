import type { UsableSourceRow } from "@permitzip/bim-pack/runtime";

/**
 * Wall thermostats people turn up and down while walking. A part type that
 * lists its own interactions says what its parts do, and that stands. For one
 * that doesn't, its name is all there is to go by.
 */
const named = (...names: readonly string[]) => /\bthermostat\b/i.test(names.join(" "));

export const MECHANICAL_USABLES: UsableSourceRow = {
  id: "mechanical.thermostats",
  label: "Thermostats",
  kinds: ["part"],
  ofType({ id, definition }) {
    if (!named(id, definition.familyName, definition.typeName)) return [];
    return [{
      id: "thermostat",
      name: "Thermostat",
      trigger: "use",
      level: { param: "reading", min: 60, max: 85, step: 1, start: 72, unit: "°F" },
      aim: { missMm: 280 },
      mover: "thermostat",
    }];
  },
};
