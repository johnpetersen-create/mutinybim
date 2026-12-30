/** The symbols a tag can draw. A record names one itself, or the device's family name in the model picks it. */
export const PID_SYMBOLS = ["valve", "gate", "globe", "ball", "plug", "butterfly", "knife", "check", "solenoid", "motor_valve", "pump", "blower", "fan", "flow_meter", "instrument", "sample", "device", "label"] as const;
export type PidSymbol = (typeof PID_SYMBOLS)[number];

/** First match wins, so "motorized ball valve" is a motor valve and "ball check valve" a check valve. */
const BY_FAMILY: readonly (readonly [RegExp, PidSymbol])[] = [
  [/\bcheck\b/, "check"],
  [/solenoid/, "solenoid"],
  [/\bmotor(ized| operated)\b/, "motor_valve"],
  [/\bknife\b/, "knife"],
  [/\bplug valve/, "plug"],
  [/\bball valve/, "ball"],
  [/\bbutterfly/, "butterfly"],
  [/\bgate valve/, "gate"],
  [/\bglobe valve/, "globe"],
  [/\bflow ?meter/, "flow_meter"],
  [/instrument|gauge|transmitter|switch|sensor|thermometer/, "instrument"],
  [/\btap\b|\bsampl/, "sample"],
  [/valve/, "valve"],
  [/pump/, "pump"],
  [/blower/, "blower"],
  [/\bfan\b/, "fan"],
];

/** The symbol a family name asks for, or null for one nothing here recognizes (it draws as a plain box). */
export function symbolFor(family: string): PidSymbol | null {
  const name = family.toLowerCase();
  return BY_FAMILY.find(([words]) => words.test(name))?.[1] ?? null;
}
export const isPidSymbol = (s: string): s is PidSymbol => PID_SYMBOLS.some((known) => known === s);
