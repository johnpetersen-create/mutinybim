/**
 * Detailing records: how one Openings hardware set is wired into a modelled opening. One record per set, keyed by the
 * set's id exactly as saved. The hardware set itself stays the Openings add-on's: this record only adds the wiring a
 * hardware set doesn't describe (which input or circuit each switch lands on, how lock power reaches the leaf, how
 * the controller behaves in lockdown) and the timers.
 *
 * What comes from where:
 * - from the Openings set: the lock's fail state (`electrifiedLock`) and whether the egress side is held when locked
 *   (`egressSide`: for a mortise, a function that controls both levers; the mag lock of MAG-1 always holds both sides);
 * - from this record: the modelled opening, where the inside exit switch lands, the outside plate (STR-1, ELR-2), the
 *   power transfer (mortise openings, ELR-2), the fire relay's wiring (STA-1, MAG-1, ELR-2), the lockdown settings
 *   (CLS-1), the exit button's wiring and the exit sensor's relay mode (MAG-1), the exit device's dogging and retraction
 *   stroke (ELR-2), and the timers.
 *
 * A field the chosen opening doesn't read is refused by the rules (model_not_checked names it), never ignored.
 */
import type { CatalogEntryTypeRow } from "@permitzip/bim-kernel";
import { z } from "zod";
import { DETAILING_PREFIX, DETAILING_TYPE, OPENING_IDS } from "./ids";

/**
 * Where the inside exit switch (the one the inside lever or a sensor closes) lands.
 * - exit_request_input: the controller's exit-request (REX) input, which asks it to release the lock and shunts the
 *   forced-door alarm. Right for STR-1, MOR-1 and STA-1. On CLS-1 it is the fault: the switch unlocks during lockdown.
 *   MAG-1 doesn't model it.
 * - other_input: another input, such as a monitor-only or indication point. Right for CLS-1; on STR-1 and MOR-1 it is
 *   the fault (a normal exit raises the forced-door alarm), and on MAG-1 too (a detection never breaks lock power).
 *   STA-1 models the exit-request input only. Right for ELR-2, whose switch is the exit device's own signal switch: the
 *   push bar opens the door mechanically.
 * - lock_power: in the lock's own power circuit, so the switch releases the lock directly. Right for MAG-1's PIR exit
 *   sensor; the other openings don't model it.
 */
export const EXIT_SWITCH_INPUTS = ["exit_request_input", "other_input", "lock_power"] as const;
/** What an outside push plate is wired to, if there is one (STR-1 and ELR-2; the other openings have no plate). */
export const OUTSIDE_PLATES = ["none", "exit_request_input"] as const;
/** How lock power reaches a mortise or an exit device in the leaf: through a power transfer (EPT), or not at all. */
export const POWER_TRANSFERS = ["ept", "none"] as const;
/**
 * STA-1, MAG-1 and ELR-2: what the fire alarm relay interrupts. `lock_power` cuts the lock's final DC feed (main and
 * standby; on ELR-2, the exit device's retraction feed). `controller_input` leaves that feed live (STA-1's and ELR-2's
 * fault; MAG-1 doesn't model it). `main_supply_only` cuts the main supply before the standby join, so the battery keeps
 * feeding the lock (MAG-1's fault; STA-1 and ELR-2 don't model it).
 */
export const FIRE_RELAY_CUTS = ["lock_power", "controller_input", "main_supply_only"] as const;
/**
 * MAG-1: what the timed exit button's own normally closed contact does. `lock_power` breaks the lock's final DC
 * directly; `controller_input` only signals the controller, so the lock stays powered (the fault).
 */
export const PUSH_BUTTON_CUTS = ["lock_power", "controller_input"] as const;
/** MAG-1: whether the PIR exit sensor's relay releases (`fail_safe`) or holds (`fail_secure`) when the sensor loses power. */
export const SENSOR_RELAY_MODES = ["fail_safe", "fail_secure"] as const;
/** CLS-1: whether an ordinary card is granted while a lockdown is active. */
export const CARD_DURING_LOCKDOWN = ["refused", "granted"] as const;
/** CLS-1: whether a lockdown survives the controller's power coming back. */
export const LOCKDOWN_AFTER_RESTART = ["kept", "cleared"] as const;
/** ELR-2: whether the exit device can be dogged by key, which holds its latch back whatever the alarm or the power does. */
export const MECHANICAL_DOGGING = ["none", "key_dogging"] as const;

/** Timer bounds, in ticks of 0.5 s: 1 tick to 10 seconds. */
export const MIN_TICKS = 1;
export const MAX_TICKS = 20;
export const DEFAULT_TIMERS = { strikeTimeTicks: 4, entryWindowTicks: 2, exitUnlockTicks: 4 } as const;
/** MAG-1's timers when absent (its design.cfg): a 1 s card grant, a 1 s sensor hold and a 30 s button hold. */
export const MAG1_DEFAULT_TIMERS = { strikeTimeTicks: 2, sensorHoldTicks: 2, pushButtonHoldTicks: 60 } as const;
/** MAG-1's own timer bounds: up to 2 s of sensor hold and up to 30 s of button hold (the state count grows with each). */
export const MAX_SENSOR_HOLD_TICKS = 4;
export const MAX_PUSH_BUTTON_HOLD_TICKS = 60;
/** ELR-2's timers when absent (its design.cfg): a 4 s card grant, a 2 s entry window and a 1 s retraction stroke. */
export const ELR2_DEFAULT_TIMERS = { strikeTimeTicks: 8, entryWindowTicks: 4, exitUnlockTicks: 8, retractionTicks: 2 } as const;
/** ELR-2's longest retraction stroke, 2 s. A model bound, not a product rating. */
export const MAX_RETRACTION_TICKS = 4;
/** What an absent optional field means: the opening's design.cfg. */
export const DETAILING_DEFAULTS = {
  powerTransfer: "ept",
  fireRelayCuts: "lock_power",
  cardDuringLockdown: "refused",
  lockdownAfterRestart: "kept",
  pushButtonCuts: "lock_power",
  sensorRelayMode: "fail_safe",
  mechanicalDogging: "none",
} as const;
/** The optional timer fields. Like the fields above, one an opening doesn't read is refused, never ignored. */
export const TIMER_FIELDS = ["strikeTimeTicks", "entryWindowTicks", "exitUnlockTicks", "sensorHoldTicks", "pushButtonHoldTicks", "retractionTicks"] as const;

const ticks = z.number().int().min(MIN_TICKS).max(MAX_TICKS);

export const DETAILING_SCHEMA = z
  .object({
    type: z.literal(DETAILING_TYPE),
    /** The Openings hardware set this details, by its id exactly as saved. */
    id: z.string().trim().min(1).max(40),
    /** The modelled opening the set is wired as. */
    opening: z.enum(OPENING_IDS),
    exitSwitchInput: z.enum(EXIT_SWITCH_INPUTS),
    outsidePlate: z.enum(OUTSIDE_PLATES),
    /** Mortise openings (MOR-1, STA-1, CLS-1) and ELR-2. Absent: an EPT. */
    powerTransfer: z.enum(POWER_TRANSFERS).optional(),
    /** STA-1, MAG-1 and ELR-2. Absent: the relay cuts the lock's final feed. */
    fireRelayCuts: z.enum(FIRE_RELAY_CUTS).optional(),
    /** CLS-1 only. Absent: cards are refused during lockdown. */
    cardDuringLockdown: z.enum(CARD_DURING_LOCKDOWN).optional(),
    /** CLS-1 only. Absent: a lockdown is kept over a restart. */
    lockdownAfterRestart: z.enum(LOCKDOWN_AFTER_RESTART).optional(),
    /** MAG-1 only. Absent: the exit button breaks the lock's final DC. */
    pushButtonCuts: z.enum(PUSH_BUTTON_CUTS).optional(),
    /** MAG-1 only. Absent: the exit sensor's relay releases on loss of its power. */
    sensorRelayMode: z.enum(SENSOR_RELAY_MODES).optional(),
    /** ELR-2 only. Absent: no key dogging. */
    mechanicalDogging: z.enum(MECHANICAL_DOGGING).optional(),
    /** Lock relay time on a card grant. Absent: 4 ticks (2 s); MAG-1: 2 ticks (1 s), and at most 4; ELR-2: 8 ticks (4 s). */
    strikeTimeTicks: ticks.optional(),
    /** Entry permit window on a card grant (not MAG-1). Absent: 2 ticks (1 s); ELR-2: 4 ticks (2 s). */
    entryWindowTicks: ticks.optional(),
    /** Lock relay time when the controller honours an exit request (not MAG-1). Absent: 4 ticks (2 s); ELR-2: 8 ticks (4 s). */
    exitUnlockTicks: ticks.optional(),
    /** MAG-1 only: the exit sensor's relay hold after a detection. Absent: 2 ticks (1 s). */
    sensorHoldTicks: z.number().int().min(MIN_TICKS).max(MAX_SENSOR_HOLD_TICKS).optional(),
    /** MAG-1 only: how long the exit button keeps lock power off after a press. Absent: 60 ticks (30 s). */
    pushButtonHoldTicks: z.number().int().min(MIN_TICKS).max(MAX_PUSH_BUTTON_HOLD_TICKS).optional(),
    /** ELR-2 only: the exit device's retraction stroke. Absent: 2 ticks (1 s). */
    retractionTicks: z.number().int().min(MIN_TICKS).max(MAX_RETRACTION_TICKS).optional(),
  })
  .strict();

export type DetailingEntry = z.infer<typeof DETAILING_SCHEMA>;

declare module "@permitzip/bim-kernel" {
  interface CatalogEntryTypes {
    "door_detailer.detailing": DetailingEntry;
  }
}

const field = (entry: object, name: string): string => {
  const v: unknown = Reflect.get(entry, name);
  return typeof v === "string" ? v : "";
};

export const DETAILING_ROW: CatalogEntryTypeRow = {
  type: DETAILING_TYPE,
  idPrefix: DETAILING_PREFIX,
  label: "Opening detailing",
  schema: DETAILING_SCHEMA,
  nameOf: (entry) => field(entry, "id"),
  summary: (entry) => `${field(entry, "id")} ${field(entry, "opening")}`.trim(),
};
