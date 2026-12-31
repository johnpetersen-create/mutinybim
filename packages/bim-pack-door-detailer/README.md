# bim-pack-door-detailer

An unofficial, opt-in add-on for MutinyBIM. It wires an Openings hardware set into a modelled electrified opening,
then checks every reachable state of that opening: power loss, fire alarm, card, inside exit, timers. If a wiring
choice breaks a property, lint names the property and gives the shortest sequence of events that breaks it.

Every example and test uses made-up openings. The output is design intent only, never an approval.

- It needs the Openings add-on (`requires: openings ^0.8.0`). It reads the Openings door field
  `openings.hardware_set` and the hardware-set record, and never edits either.
- It is built only through the add-on contract: one catalog record type, four lint rules and one read
  (`door_detailer.showcase_commands`). The opt-in Showcase uses nine synthetic doors.

| Opening | Detailer rules | Showcase findings and clean controls |
| --- | --- | --- |
| STR-1 | `egress_model`, `forced_door_alarm`, `model_not_checked` | DD-1 fails `AuthorizedRelease`, DD-3 warns `NoFalseForcedDoorAlarm`, DD-2 is clean. |
| MOR-1 | `egress_model`, `forced_door_alarm`, `model_not_checked` | Covered by package fixtures. |
| STA-1 | `egress_model`, `fire_reentry`, `model_not_checked` | Covered by package fixtures. |
| CLS-1 | `egress_model`, `model_not_checked` | DD-4 fails `LockdownBlocksElectricalEntry`, DD-5 is clean. |
| MAG-1 | `egress_model`, `model_not_checked` | DD-6 fails `FireRelease`, DD-7 is clean. |
| ELR-2 | `egress_model`, `model_not_checked` | DD-8 fails `FireRelatches`, DD-9 is clean. |

## Licence and provenance

Apache-2.0 (see LICENSE).

- The TLA+ modules in `formal/parts/`, the original configs of STR-1, MOR-1, STA-1, CLS-1, MAG-1 and ELR-2 (every cfg
  except `unequal-timers.cfg`) and the expected verdicts in their `cases.json` files are ported from the author's private door
  detailer, an earlier project. Its owner owns that code and its TLA+ parts, and on 3 Dec 2026 stated that they license
  them under Apache-2.0. Every commit that adds them carries a Developer Certificate of Origin (DCO) `Signed-off-by`
  line.
- Porting replaced maker names, model numbers, document ids and bench references with generic role words. The behaviour,
  every non-comment TLA+ line and every config value are unchanged, except that ELR-2 names its exit device's instance
  `Elr`. Nothing else came from that project: no
  bibliography, receipt, bill of materials, generated sequence or graph. `formal/README.md` has the detail.
- Everything else was written or produced in this package: the `unequal-timers.cfg` files, the witness lengths, graph
  sizes and unequal-timer rows added to the `cases.json` files, the TypeScript explorer and ports, the rules, the check
  script, the tests, and TLC's receipts, graphs and logs from this package's own runs.

## Step 1: STR-1

STR-1 has a fail-secure strike in the frame, mechanical egress from inside, and a single-door controller with an
exit-request (REX) input.

A door is checked when its hardware set has a detailing record (`door_detailer.detailing`, keyed by the set's id,
exactly as saved). The fields come from two places:

| STR-1 constant | Comes from |
| --- | --- |
| `StrikeFailSecure` | Openings set `electrifiedLock`: always `fail_secure` (a fail-safe set isn't checked, see below) |
| `ElectrifiedInside` | Openings set `egressSide` (`held_when_locked`) |
| `WrongRexInput` | detailing `exitSwitchInput` (`other_input`) |
| `OutsideToRex` | detailing `outsidePlate` (`exit_request_input`) |
| `StrikeTime`, `EntryWindow`, `ExitUnlock` | detailing `strikeTimeTicks`, `entryWindowTicks`, `exitUnlockTicks` (1 to 20 ticks of 0.5 s; absent: 4, 2, 4) |

Rules:

- `door_detailer.egress_model` (error): the opening breaks one of design.cfg's properties. The finding names the
  property with the shortest counterexample, and counts any others. For example, `D-1: STR-1 model fails
  AuthorizedRelease (strike released without a card or inside exit) in 2 steps: outside plate, controller releases
  strike; set HW-1.` It never reports `NoFalseForcedDoorAlarm`: that is `forced_door_alarm`'s.
- `door_detailer.forced_door_alarm` (warning): a normal exit raises the controller's forced-door alarm
  (`NoFalseForcedDoorAlarm`), for example `D-1: STR-1 model fails NoFalseForcedDoorAlarm (forced-door alarm on a
  normal exit) in 1 step: inside exit; set HW-1.` The person still gets out, so it is a warning, not an egress error;
  but a false alarm on every exit teaches staff to ignore real ones. Move the inside exit switch to the exit-request
  input. A door that also breaks an egress property gets both findings, and the egress error is the same as without
  the alarm (#338).
- `door_detailer.model_not_checked` (warning): the set has a detailing, but STR-1 can't be applied, so nothing was
  checked. The reasons are: no electrified lock, a fail-safe lock (STR-1 drives its strike energize-to-release and
  the detailing has no field for the output's mode), no latch, a powered operator, a lock that needs more than the
  lever, a pair, an operation STR-1 doesn't model, an unreadable stored operation, an unreadable detailing, or a detailing
  saved under another spelling of the set's id (`hw-1` for `HW-1`: reported with both ids, never attached). It also
  flags a detailing record whose id names no saved set: renaming a set moves its doors but not its detailing, so the
  finding sits on the orphaned record until it is saved under the set's new id.

Every opening models one swinging leaf that closes against a stop. The operations checked are `SINGLE_SWING_LEFT`,
`SINGLE_SWING_RIGHT`, `SWING_FIXED_LEFT` and `SWING_FIXED_RIGHT`. A door with no operation is read as a single swing,
as Openings and the drawing read it. A sliding, folding or double-acting leaf (`SLIDING_TO_*`, `FOLDING_TO_*`,
`DOUBLE_SWING_*`) gets `model_not_checked`, for every opening.

`checkDoor` returns the full verdict, including every broken property and its states step by step, for a later viewer
that replays the counterexample on the leaf.

## Step 2: MOR-1, STA-1 and CLS-1

Three openings with an electrified mortise in the leaf, powered through a power transfer (EPT):

- MOR-1: a fail-secure (EU) mortise. The outside lever unlocks on a card or an honoured exit; the inside lever is free.
- STA-1: a fail-safe (EL) mortise on a stair door. A fire alarm or a power loss unlocks the stair side, so people in
  the stair can get back onto the floor (re-entry).
- CLS-1: a fail-secure mortise with an inside lockdown button. A lockdown holds the outside lever locked against cards
  and exit switches, survives a power cycle, and ends only on an authorised reset.

The detailing's `opening` field picks the model. Each opening reads only its own fields; a field it doesn't read makes
the door `model_not_checked`, never a silent pass.

| Constant | Comes from |
| --- | --- |
| `BothLevers` (all three) | Openings set `egressSide` (`held_when_locked`: a function that controls the inside lever too) |
| `WrongRexInput` (MOR-1) | detailing `exitSwitchInput` (`other_input`) |
| `WrongFailSecure` (STA-1) | Openings set `electrifiedLock` (`fail_secure` on a stair door) |
| `FireWrongSide` (STA-1) | detailing `fireRelayCuts` (`controller_input`; absent: `lock_power`) |
| `RexUnlocks` (CLS-1) | detailing `exitSwitchInput` (`exit_request_input`: on CLS-1 the right input is a monitor-only one) |
| `IgnoreLockdown` (CLS-1) | detailing `cardDuringLockdown` (`granted`; absent: `refused`) |
| `RestartClearsLockdown` (CLS-1) | detailing `lockdownAfterRestart` (`cleared`; absent: `kept`) |
| `AllowEPTBreak` (MOR-1, STA-1) | always FALSE in the rules (see below) |
| the three timers | as for STR-1 |

A mortise opening is not checked when the set has no electrified lock or no latch, has a powered operator or a lock
that needs more than the lever, or when the detailing has an outside plate or `powerTransfer: none`. MOR-1 and CLS-1
also need a fail-secure lock, and STA-1 models the inside switch on the exit-request input only.

An open EPT conductor is a hardware fault, not a wiring choice, so the rules never explore it. Its cases are checked in
`formal/openings/`: on MOR-1 it leaves the outside lever locked after a card (`ept-open`), and the supporting
`egress-with-ept-fault` case shows that free egress, fire egress and fail-secure power loss all survive it. On STA-1 an
open conductor unlocks the stair side at rest.

Rules for these openings:

- `door_detailer.egress_model` (error) reports every broken property except STA-1's re-entry and MOR-1's
  forced-door alarm, for example `D-1: CLS-1 model fails LockdownBlocksElectricalEntry (outside lever unlocked in
  lockdown) in 2 steps: lockdown, card; set HW-1.`
- `door_detailer.fire_reentry` (error), STA-1 only: the stair side stays locked in a fire alarm (`FireReentry`) or with
  power off (`PowerLossReentry`). It is its own claim because re-entry is a different duty from free egress, and one
  stair door can carry both findings.
- `door_detailer.forced_door_alarm` (warning), MOR-1 as for STR-1: the exit switch on the wrong input
  (`WrongRexInput`) raises a forced-door alarm on a normal exit (`NoFalseForcedDoorAlarm`).

## Step 3: MAG-1

MAG-1 checks a synthetic single-leaf magnetic-lock opening. Its detailing record provides the model inputs.
The Openings hardware set must describe a fail-safe lock holding the egress side. A separate mechanical lock,
including a one-operation lock, lies outside this model. The door then receives a `model_not_checked` warning.

| MAG-1 input | Detailing field | Bounds or default |
| --- | --- | --- |
| Sensor input | `exitSwitchInput` | Required |
| Fire, button and sensor relay assumptions | `fireRelayCuts`, `pushButtonCuts`, `sensorRelayMode` | Defaults from `DETAILING_DEFAULTS` |
| Card grant | `strikeTimeTicks` | 1–4 ticks, default 2 |
| Sensor hold | `sensorHoldTicks` | 1–4 ticks, default 2 |
| Button hold | `pushButtonHoldTicks` | 1–60 ticks, default 60 |

Each tick represents 0.5 s. Unsupported hardware and inapplicable detailing fields produce a warning with the
reason. In the Showcase, DD-6 receives one `door_detailer.egress_model` error for `FireRelease`. DD-7 differs
only in its fire relay setting and passes all model properties.

The design has 35,184 reachable states. Its verdict covers electrical release under the model's ideal contact,
supply, sensor-event and leaf-motion assumptions. Detection reliability, one-operation physical egress, release
latency and persistence of the timed hold across total power loss are outside that claim. Openings retains its own
`openings.egress_held_fail_safe` warning where applicable. The Detailer reads the saved Openings data through the
existing contract. It caches each verdict by model and constants. The largest supported timers reach 79,104 states.

## Step 4: ELR-2

ELR-2 is a manual door with an exit device whose latch can be retracted electrically (ELR), fed through a power
transfer. A card retracts the latch for the grant time. A dogging schedule can hold it retracted. A fire alarm cuts the
retraction feed and cancels the schedule, so the door latches again. The push bar opens the door in every state.

| ELR-2 constant | Comes from |
| --- | --- |
| `FireBypass` | detailing `fireRelayCuts` (`controller_input`; absent: `lock_power`) |
| `MechanicalDogAllowed` | detailing `mechanicalDogging` (`key_dogging`; absent: `none`) |
| `WrongRexInput` | detailing `outsidePlate` (`exit_request_input`) |
| `ExtraDeadbolt` | Openings set `mechanicalLock` (`several_operations`) |
| `RetractionTicks` | detailing `retractionTicks` (1 to 4 ticks; absent: 2) |
| `StrikeTime`, `EntryWindow`, `ExitUnlock` | the three timers, as for STR-1 (absent: 8, 4, 8) |
| `ServiceBound` | always 4 ticks: a card must retract the latch within 2 s |
| `InitialEPTBroken` | always FALSE in the rules: an open conductor is a hardware fault (the `ept-open` case) |

The set must have panic or fire exit hardware, a fail-secure electrified lock, a free egress side and no powered
operator. The device's own switch only monitors (`exitSwitchInput: other_input`). A separate one-operation lock, a
separately released restraint, `powerTransfer: none` or `fireRelayCuts: main_supply_only` makes the door
`model_not_checked`.

`door_detailer.egress_model` (error) reports ELR-2's broken properties, for example `D-1: ELR-2 model fails
FireRelatches (latch stays retracted in a fire alarm) in 4 steps: card, fire alarm, 0.5 s, 0.5 s; set HW-1.` The other
faults a field can reach:

- Key dogging: `SecureAtRest`, `FireRelatches` and `PowerLossRelatches`.
- An outside plate on the exit-request input: `NoUnauthorizedRetraction`.
- A card grant no longer than the retraction stroke: `RequestServedByBound`.
- An added lock that takes several operations: `FreeEgress`.

What it doesn't cover:

- It doesn't read the door's fire rating. Every ELR-2 door is held to relatching in a fire alarm, so key dogging is an
  error on an unrated door too.
- No committed TLC case turns `ExtraDeadbolt` on. In the TLA+ it only disables the push bar, so `FreeEgress` fails in
  the starting state.
- The dogging schedule is always in the model, never a setting. The spring return is instant, and the stroke is a model
  bound, not a product rating.

The design has 158 reachable states, and the largest supported timers reach 22,696.

## Why the lint result can be trusted, and how far

1. The TLA+ model in `formal/` is the authority. TLC checks it (see `formal/README.md`).
2. TLC dumps the complete state graph for every configuration of an opening, and the graphs are committed in
   canonical form with TLC's receipt and logs. STR-1's six (the design, the four faults, and an unequal-timer case)
   come from the P8 round. MOR-1's, STA-1's and CLS-1's 17 come from the step 2 run: TLC 2.19 (the pinned v1.7.4 jar)
   on a Colab CPU runtime, 4 Dec 2026. A graph over 512 KiB is pinned in the receipt by the SHA-256 of TLC's canonical
   JSON and its repeated-edge list instead of being committed (MAG-1's are 1.3 to 6.4 MB). MAG-1's 6 come from the
   step 3 run: the same jar on a Colab CPU runtime, 6 Dec 2026, every graph pinned by hash. ELR-2's 7 come from the
   step 4 run: the same jar on a Colab CPU runtime, 6 Dec 2026, every graph a file.
3. `src/models/` holds a literal port of each model, and `src/explore.ts` explores it breadth-first.
4. A mandatory test requires the port's complete graph to be byte-identical to TLC's for every configuration of
   every opening. It also requires each fault to reproduce TLC's exact property and counterexample, state for state.
   Without TLC's graphs and receipt the tests fail; there is no counts-only fallback.
5. The rule runs the port. It never runs Java, and a stale port fails the test.

The limits:

- The evidence covers the committed settings of the constants, six for STR-1. The rule accepts any timers from 1 to
  20 ticks, and for other combinations the port is a literal transcription that TLC hasn't checked. The unequal-timer
  case (strike 8, entry window 3, exit unlock 6), added here for STR-1, MOR-1 and STA-1, exists because the 4/2/4
  settings never reach the step where an exit request arrives while a longer strike timer is running. CLS-1 has none:
  in its design the inside switch only monitors, so no exit request ever reaches the controller. ELR-2 has none
  either: its only timer case is a 1-tick card grant.
- Counts alone are not evidence. A test keeps two wrong ports whose counts all match and which only the graph
  comparison rejects: FireOn and FireOff named the other way round, and an exit that drops a longer strike timer.
  The first is now also caught in one step by a test of each fire event's transition (the P9 review's F1).
- The explorer checks deadlock only when asked. The case tests ask, as TLC does by default, and no configuration of
  any opening has a state without a successor.

## Scope guard

The detailer's parts include electronic door control: the controller, its exit-request input and a forced-door
observer. Its fault stories describe ways a door fails to lock or fails open. On a synthetic opening they teach design
review. Bound to a real building's door schedule, they would become a list of that building's weak points. So every
fixture and example here uses made-up openings, and nothing in the package names a real door, building or product.
