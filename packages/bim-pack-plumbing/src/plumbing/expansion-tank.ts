import { elementsOfKind, pipeDims, type BimElement } from "@permitzip/bim-kernel";
import { waterDensity } from "../routing/pipe/hydraulics";

type Elements = Readonly<Record<string, BimElement>>;

const MM3_PER_GAL = 3_785_411.784;
const ATM_PSI = 14.696;

/**
 * Expansion tank check (round 13 P13): a closed hot water system's water
 * grows as it heats; the tank must take that growth between its fill
 * (cold static) pressure and the most the system may reach (below the relief
 * valve). Physics only: water's density at the two temperatures (the same
 * `waterDensity` the hydraulics use) and Boyle's law on the tank's air. A
 * check, not a load. Nothing is guessed: every missing input is named.
 */

export interface ExpansionTankInputs {
  /** Water in the heated system (heater storage plus piping), US gal. */
  readonly systemGal: number | null;
  readonly coldF: number | null;
  readonly hotF: number | null;
  /** Cold static water pressure at the tank, psig. */
  readonly fillPsi: number | null;
  /** The most the system may reach at the tank (below the relief setting), psig. */
  readonly maxPsi: number | null;
  /** The tank's total volume, US gal. */
  readonly tankGal: number | null;
  /** The tank's air charge with no water in it, psig. Left out: it is set to the fill pressure, as makers ask. */
  readonly prechargePsi?: number;
}

export type ExpansionTankCheck =
  | { readonly kind: "needs_input"; readonly missing: readonly string[]; readonly message: string }
  | { readonly kind: "checked"; readonly expansionGal: number; readonly requiredGal: number; readonly tankGal: number; readonly ok: boolean; readonly message: string };

const LABEL: Readonly<Record<Exclude<keyof ExpansionTankInputs, "prechargePsi">, string>> = {
  systemGal: "the system volume",
  coldF: "the cold water temperature",
  hotF: "the stored hot water temperature",
  fillPsi: "the fill pressure",
  maxPsi: "the maximum system pressure",
  tankGal: "the tank's volume",
};

/**
 * The share of a tank's volume that takes water as the pressure climbs from
 * fill to maximum. Its air holds pressure x volume constant from the charge.
 * Charged below the fill pressure, water already sits in the tank when the
 * system is cold. Charged above it, no water enters until the charge is passed.
 */
export function tankAcceptance(prechargePsi: number, fillPsi: number, maxPsi: number): number {
  const charge = prechargePsi + ATM_PSI;
  const start = Math.max(prechargePsi, fillPsi);
  // The absolute pressure factor for matched charge is (max + atm) / (max - fill).
  // Use the pressure difference directly so nearly equal limits don't cancel.
  return (charge / (start + ATM_PSI)) * (Math.max(0, maxPsi - start) / (maxPsi + ATM_PSI));
}

const r1 = (v: number) => Math.round(v * 10) / 10;

export function expansionTankCheck(input: ExpansionTankInputs): ExpansionTankCheck {
  const missing = (Object.keys(LABEL) as (keyof typeof LABEL)[]).filter((k) => input[k] === null).map((k) => LABEL[k]);
  const { systemGal, coldF, hotF, fillPsi, maxPsi, tankGal } = input;
  if (missing.length > 0 || systemGal === null || coldF === null || hotF === null || fillPsi === null || maxPsi === null || tankGal === null) return { kind: "needs_input", missing, message: `Can't size the expansion tank yet: add ${missing.join(", ")}` };
  if (![systemGal, coldF, hotF, fillPsi, maxPsi, tankGal, input.prechargePsi ?? fillPsi].every(Number.isFinite))
    return { kind: "needs_input", missing: [], message: "Temperatures, pressures and volumes must be finite" };
  if (systemGal < 0 || tankGal <= 0) return { kind: "needs_input", missing: [], message: "Check the system volume and enter a positive tank volume" };
  if (fillPsi < 0 || (input.prechargePsi ?? fillPsi) < 0) return { kind: "needs_input", missing: [], message: "Fill pressure and precharge cannot be negative" };
  if (coldF < 32 || hotF > 212) return { kind: "needs_input", missing: [], message: "Enter liquid water temperatures from 32 to 212°F" };
  if (hotF <= coldF) return { kind: "needs_input", missing: [], message: "The stored temperature must be above the cold water temperature: check both" };
  if (maxPsi <= fillPsi) return { kind: "needs_input", missing: [], message: "The maximum system pressure must be above the fill pressure: check both" };
  // Water initially contracts when heated from below 4 °C. Only growth above the cold volume needs acceptance.
  const expansionGal = systemGal * Math.max(0, waterDensity(coldF) / waterDensity(hotF) - 1);
  const acceptance = tankAcceptance(input.prechargePsi ?? fillPsi, fillPsi, maxPsi);
  if (acceptance <= 0) return { kind: "needs_input", missing: [], message: `The tank's air charge must be below the maximum system pressure, or it takes no water: check both` };
  const requiredGal = expansionGal / acceptance;
  if (!Number.isFinite(requiredGal)) return { kind: "needs_input", missing: [], message: "Check the pressure range and system volume" };
  const ok = tankGal >= requiredGal;
  const message = `${r1(systemGal)} gal heated from ${coldF}°F to ${hotF}°F grows ${r1(expansionGal)} gal; between ${fillPsi} and ${maxPsi} psi that needs a ${r1(requiredGal)} gal tank: ${tankGal} gal ${ok ? "is enough" : "is too small"}`;
  return { kind: "checked", expansionGal, requiredGal, tankGal, ok, message };
}

/** Water in a system's drawn pipe, US gal (inside diameter × length, every segment once). Pass a reach set for a connected part of the system. */
export function drawnPipeVolumeGal(elements: Elements, systemId: string, reached?: ReadonlySet<string>): number {
  let mm3 = 0;
  for (const seg of elementsOfKind(elements, "run_segment")) {
    if (seg.systemId !== systemId || seg.size.shape !== "pipe" || (reached && !reached.has(seg.id))) continue;
    const r = pipeDims(seg.size).idMm / 2;
    mm3 += Math.PI * r * r * Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y, seg.end.z - seg.start.z);
  }
  return mm3 / MM3_PER_GAL;
}
