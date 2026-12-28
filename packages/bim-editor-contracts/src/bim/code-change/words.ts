/** The disciplines Model settings › Codes lists, in the order a reviewer reads a code summary. A pack's own slot shows by its id. */
export const CODE_OF_RECORD_DISCIPLINES = ["building", "structural", "fire", "energy", "mechanical", "plumbing", "fuel_gas", "electrical"] as const

export const CODE_OF_RECORD_DISCIPLINE_LABELS: Readonly<Record<string, string>> = {
  building: "Building",
  structural: "Structural",
  "structural.asce7": "Structural · ASCE 7",
  "structural.aisc360": "Structural · AISC 360",
  "structural.aci318": "Structural · ACI 318",
  "structural.nds": "Structural · NDS",
  "structural.sdpws": "Structural · SDPWS",
  "structural.irc": "Structural · IRC",
  "structural.aisi_s100": "Structural · AISI S100",
  "structural.aisi_s240": "Structural · AISI S240",
  "structural.aisi_s400": "Structural · AISI S400",
  "structural.tms402": "Structural · TMS 402",
  fire: "Fire",
  energy: "Energy",
  mechanical: "Mechanical",
  plumbing: "Plumbing",
  fuel_gas: "Fuel gas",
  electrical: "Electrical",
}

export function disciplineWords(discipline: string): string {
  return CODE_OF_RECORD_DISCIPLINE_LABELS[discipline] ?? discipline.replace(/_/g, " ")
}
