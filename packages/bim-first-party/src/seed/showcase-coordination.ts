// SPDX-License-Identifier: Apache-2.0
import type { Dim, ParamDef, PartConnector, PartTypeDefinition } from "@permitzip/bim-kernel";

export const mm = (param: string, scale = 1, add = 0): Dim => ({ param, scale, add });
export const length = (name: string, label: string, min: number, max: number): ParamDef => ({ name, label, kind: "length", unit: "mm", min, max });
export const textField = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });

/** Working room belongs to the installation, not to the product envelope. */
export function allowance(face: "top" | "left" | "right" | "front" | "bottom", depth: number) {
  const clearances: PartTypeDefinition["clearances"] = [
    { id: "service", name: "Project access", purpose: "service_access", face, depth: mm("service_depth") },
  ];
  return { clearances, param: length("service_depth", "Project access", 25, 6000), depth };
}

export function signal(id: string, label: string, position: PartConnector["position"], direction: PartConnector["direction"], service: "electrical.controls" | "data" = "electrical.controls"): PartConnector {
  return { id, label, domain: "electrical", systemKind: service, shape: "none", flowDirection: "bidirectional", position, direction };
}
