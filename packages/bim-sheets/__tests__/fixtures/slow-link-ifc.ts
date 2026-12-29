import { servicesIfc } from "./services-link-ifc";

/** The services file with an outline of `points` corners: the reader's time grows with their square. */
export function slowIfc(points: number): Uint8Array {
  const text = new TextDecoder().decode(servicesIfc({ bodies: ["extruded"] }));
  const lines: string[] = [];
  const refs: string[] = [];
  for (let i = 0; i < points; i++) {
    const angle = (i / points) * 2 * Math.PI;
    const r = i % 2 ? 1 : 0.6 + (0.3 * ((i * 7919) % 97)) / 97;
    lines.push(`#${100_001 + i}=IFCCARTESIANPOINT((${(5 + r * Math.cos(angle)).toFixed(5)},${(2 + r * Math.sin(angle)).toFixed(5)}));`);
    refs.push(`#${100_001 + i}`);
  }
  const outline = `#99999=IFCPOLYLINE((${[...refs, refs[0]].join(",")}));`;
  return new TextEncoder().encode(text
    .replace(/#(\d+)=IFCRECTANGLEPROFILEDEF[^;]*;/, (_all, id: string) => `${outline}\n#${id}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#99999);`)
    .replace("ENDSEC;\nEND-ISO", `${lines.join("\n")}\nENDSEC;\nEND-ISO`));
}
