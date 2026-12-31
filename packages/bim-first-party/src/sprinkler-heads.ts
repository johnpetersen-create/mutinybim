// SPDX-License-Identifier: Apache-2.0
import type { Dim, LibraryEntry, ParamDef, PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * Generic sprinkler heads a wet fire protection branch connects to (#419).
 *
 * The part's origin is the end of the head's thread, where the pipe stops, so
 * a head's height is the height its pipe ends at. A pendent hangs below its
 * pipe, an upright stands on it, and a sidewall throws along +y with its
 * pipe coming out of the wall behind.
 *
 * Shapes are placeholders, not a product. Nothing here states a K-factor, a
 * pressure, a temperature, a response, a spacing or a listing: `fpDeviceType`
 * adds the ratings of the head a person chose.
 */
const IN = 25.4;
const p = (param: string): Dim => ({ param });
const f = (formula: string): Dim => ({ formula });
const length = (name: string, label: string, min: number): ParamDef => ({ name, label, kind: "length", unit: "mm", min });

type Style = "pendent" | "upright" | "sidewall";

/** The unit direction the head's body runs in from its inlet. */
const BODY: Readonly<Record<Style, { readonly axis: "y" | "z"; readonly sign: 1 | -1; readonly name: string }>> = {
  pendent: { axis: "z", sign: -1, name: "Sprinkler head, pendent" },
  upright: { axis: "z", sign: 1, name: "Sprinkler head, upright" },
  sidewall: { axis: "y", sign: 1, name: "Sprinkler head, horizontal sidewall" },
};

function head(style: Style, version: string): LibraryEntry {
  const { axis, sign, name } = BODY[style];
  const along = (formula: string): readonly [Dim, Dim, Dim] => {
    const at = f(sign < 0 ? `-(${formula})` : formula);
    return axis === "z" ? [0, 0, at] : [0, at, 0];
  };
  const rod = (from: string, to: string, radius: Dim): PartTypeDefinition["geometry"][number] => ({
    kind: "cylinder", axis, radius, center: along(`(${from} + ${to}) / 2`) as [Dim, Dim, Dim], height: f(`${to} - (${from})`),
  });
  const definition: PartTypeDefinition = {
    familyName: name,
    typeName: 'Generic, 1/2" inlet',
    category: "pipe_accessory",
    description: "Generic shape with a wet fire protection inlet. No K-factor, pressure, temperature, response, coverage or listing is stated: add the chosen head's own ratings.",
    source: { kind: "builtin", libraryVersion: version },
    typeParams: [
      length("inlet_size", "Inlet, nominal pipe size", 10),
      length("body_length", "Length from inlet to deflector", 30),
      length("deflector_diameter", "Deflector diameter", 10),
      { name: "fp_device_kind", label: "Device kind", kind: "text", required: true },
      { name: "accessory_role", label: "Accessory role", kind: "text" },
    ],
    typeValues: { inlet_size: 0.5 * IN, body_length: 56, deflector_diameter: 28, fp_device_kind: "sprinkler", accessory_role: "sprinkler_head" },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [{
      id: "inlet", label: "Sprinkler inlet", domain: "pipe", systemKind: "fire_protection_wet", flowDirection: "in", role: "load", shape: "round", diameter: p("inlet_size"), endType: "plumbing_gas.threaded",
      position: [0, 0, 0], direction: axis === "z" ? [0, 0, sign < 0 ? 1 : -1] : [0, -1, 0],
    }],
    geometry: [
      rod("0", "14", f("inlet_size * 0.8")),
      rod("14", "22", f("inlet_size * 1.05")),
      rod("22", "body_length - 2", f("inlet_size * 0.35")),
      rod("body_length - 2", "body_length", f("deflector_diameter / 2")),
    ],
    symbol: [
      { kind: "circle", center: [0, 0], radius: 1.4, fill: "mask", pen: "medium", units: "paper" },
      ...(style === "upright" ? [{ kind: "circle" as const, center: [0, 0] as [number, number], radius: 0.4, fill: "solid" as const, units: "paper" as const }] : []),
      ...(style === "sidewall" ? [{ kind: "line" as const, from: [0, 1.4] as [number, number], to: [0, 3] as [number, number], pen: "medium" as const, units: "paper" as const }] : []),
    ],
  };
  return { id: `builtin:fp-sprinkler-${style}@1`, definition };
}

export const sprinklerHeads = (version: string): readonly LibraryEntry[] => [head("pendent", version), head("upright", version), head("sidewall", version)];
