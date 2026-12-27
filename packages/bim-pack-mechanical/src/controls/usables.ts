import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import type { UsableSourceRow } from "@permitzip/bim-pack/runtime";

/**
 * Wall thermostats people turn up and down while walking. A part type that
 * lists its own interactions says what its parts do, and that stands. For one
 * that doesn't, its name is all there is to go by.
 */
export const isNamedThermostat = ({ familyName, typeName }: PartTypeDefinition, id = "") => /\bthermostat\b|\bt-?stat\b/i.test(`${id} ${familyName} ${typeName}`);

export const MECHANICAL_USABLES: UsableSourceRow = {
  id: "mechanical.thermostats",
  label: "Thermostats",
  kinds: ["part"],
  ofType({ id, definition }) {
    if (!isNamedThermostat(definition, id)) return [];
    return [{
      id: "thermostat",
      name: "Thermostat",
      trigger: "use",
      level: { param: "reading", min: 60, max: 85, step: 1, start: 72, unit: "°F" },
      // The room is taken to be at the setting it starts on, so any other one calls.
      turns: {},
      aim: { missMm: 280 },
      mover: "thermostat",
    }];
  },
};
