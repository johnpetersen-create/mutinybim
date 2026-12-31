/**
 * The add-on's Showcase doors, for a host that loads the add-on by choice. A list of raw commands, run by the host
 * with its own command schema in a pack set holding Openings, this add-on and Architecture. Nothing here runs unless a
 * host asks for it.
 *
 * Nine made-up doors, each with its own Openings hardware set and detailing record. Three STR-1 doors in one wall:
 * - DD-1: the outside plate wired to the controller's exit-request input, so the strike releases without a card or an
 *   inside exit (egress_model: AuthorizedRelease).
 * - DD-2: the same hardware wired as designed: no finding (the near miss).
 * - DD-3: the inside exit switch on the wrong input, so a normal exit raises a forced-door alarm
 *   (forced_door_alarm, a warning: NoFalseForcedDoorAlarm).
 * And two CLS-1 classroom doors (#333) in a second wall, 3 m further south:
 * - DD-4: an ordinary card still unlocks the door during lockdown (egress_model: LockdownBlocksElectricalEntry).
 * - DD-5: the same door with the card refused in lockdown: no finding (the near miss).
 * DD-6 and DD-7 share the MAG-1 design on a third wall. Only DD-6 fails FireRelease.
 * DD-8 and DD-9 share the ELR-2 design on a fourth wall. Only DD-8 fails FireRelatches: its fire relay reaches a
 * controller input, so the alarm leaves the latch retraction powered.
 * Every value is made up. Design intent only, never an approval.
 */
import { DETAILING_TYPE } from "./ids";

export interface DetailerShowcaseOptions {
  /** The level the walls and doors go on. The host's own level; the commands don't create one. */
  readonly levelId: string;
  /** The first wall's start point, in millimetres; each following wall is 3 m further south. Defaults to a separate strip south of the Showcase planting and the Openings wall. */
  readonly origin?: { readonly x: number; readonly y: number };
  /** Prefix for every id the commands create. Default "dd". */
  readonly idPrefix?: string;
}

/** The doors, by mark: what each shows. */
export const DETAILER_SHOWCASE_DOORS = {
  "DD-1": "an outside plate on the exit-request input: the strike releases without a card (egress_model)",
  "DD-2": "the same opening wired as designed: no finding",
  "DD-3": "the inside exit switch on the wrong input: a forced-door alarm on a normal exit (forced_door_alarm, a warning)",
  "DD-4": "a classroom door whose card still unlocks it in lockdown (egress_model)",
  "DD-5": "the same classroom door with the card refused in lockdown: no finding",
  "DD-6": "the MAG-1 door that fails FireRelease (egress_model)",
  "DD-7": "the same MAG-1 door with the design fire relay setting: no finding",
  "DD-8": "the ELR-2 door whose latch stays retracted in a fire alarm (egress_model)",
  "DD-9": "the same ELR-2 door with the design fire relay setting: no finding",
} as const;

/** The commands that add the doors. Every call returns new objects. */
export function doorDetailerShowcaseCommands(options: DetailerShowcaseOptions): readonly Record<string, unknown>[] {
  const { levelId } = options;
  // The landscaped frontage includes shrubs inside the old second door landing.
  const { x, y } = options.origin ?? { x: 0, y: -22_000 };
  const p = options.idPrefix ?? "dd";
  const mark = (n: number) => (p === "dd" ? `DD-${n}` : `DD-${n} [${p}]`);
  const wall = `${p}-wall`;
  const setId = (n: number) => `${p}-hw-${n}`;
  const wiring: Record<number, Record<string, string>> = {
    1: { exitSwitchInput: "exit_request_input", outsidePlate: "exit_request_input" },
    2: { exitSwitchInput: "exit_request_input", outsidePlate: "none" },
    3: { exitSwitchInput: "other_input", outsidePlate: "none" },
  };
  const classroom = { opening: "CLS-1", exitSwitchInput: "other_input", outsidePlate: "none", powerTransfer: "ept", lockdownAfterRestart: "kept" };
  const mag = { opening: "MAG-1", exitSwitchInput: "lock_power", outsidePlate: "none" };
  const exitDevice = { opening: "ELR-2", exitSwitchInput: "other_input", outsidePlate: "none" };
  const detailing: Record<number, Record<string, string>> = {
    ...Object.fromEntries([1, 2, 3].map((n) => [n, { opening: "STR-1", ...wiring[n] }])),
    4: { ...classroom, cardDuringLockdown: "granted" },
    5: { ...classroom, cardDuringLockdown: "refused" },
    6: { ...mag, fireRelayCuts: "main_supply_only" },
    7: { ...mag, fireRelayCuts: "lock_power" },
    8: { ...exitDevice, fireRelayCuts: "controller_input" },
    9: { ...exitDevice, fireRelayCuts: "lock_power" },
  };
  const rows = [
    { id: wall, doors: [1, 2, 3] },
    { id: `${p}-wall-2`, doors: [4, 5] },
    { id: `${p}-wall-3`, doors: [6, 7] },
    { id: `${p}-wall-4`, doors: [8, 9] },
  ];
  const commands: Record<string, unknown>[] = rows.map(({ id, doors }, i) => ({
    type: "create_element", elementId: id, kind: "wall", levelId, size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x, y: y - i * 3000 }, end: { x: x + doors.length * 2500, y: y - i * 3000 } },
  }));
  for (const row of rows) {
    for (const [slot, n] of row.doors.entries()) {
      commands.push({
        type: "save_catalog_entry",
        entry: {
          type: "openings.hardware_set", id: setId(n), name: `Door detailer example ${n}`, closingDevice: "closer",
          holdOpen: "none", pairHardware: "none", handed: "RH", ...(n === 6 || n === 7
            ? { latching: "none", electrifiedLock: "fail_safe", egressSide: "held_when_locked", mechanicalLock: "none" }
            : { latching: n >= 8 ? "fire_exit_hardware" : "positive_latch", electrifiedLock: "fail_secure", egressSide: "free" }),
        },
      });
      commands.push({ type: "save_catalog_entry", entry: { type: DETAILING_TYPE, id: setId(n), ...detailing[n] } });
      commands.push({
        type: "create_hosted", elementId: `${p}-door-${n}`, kind: "opening", openingType: "door", mark: mark(n), hostId: row.id,
        s: 1500 + slot * 2500, side: 1, size: { widthMm: 900, heightMm: 2100 },
        values: { "architecture.door_operation": "SINGLE_SWING_RIGHT", "architecture.door_handing": "RH", "openings.hardware_set": setId(n) },
      });
    }
  }
  return commands;
}
