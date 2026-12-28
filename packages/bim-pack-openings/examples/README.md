# Miswire a door (five-minute demo)

One made-up door, wired right, then one mistake at a time. Each mistake should be caught by exactly one check,
and the finding should name the door.

## The door

Door D-101 is a 45 min exit door in a 1-hour wall. It serves 60 people and swings the way they leave. It's a
single right-hand leaf, 900 mm wide, with a right-hand hardware set: closer, positive latching, no hold-open, no pair
hardware.

The model holds two example tables. The numbers are made up for the demo and are not code values.
- The rating table: a 1-hour wall needs at least a 0.6-hour door, and a 2-hour wall at least 1.25-hour.
- The exit table: from 1 person a door needs 777 mm clear. From 35 people it needs 888 mm and must swing with egress.
  From 140 people it needs 1666 mm.

Wired right, the door raises no findings.

## The mistakes, one at a time

Each one starts again from the door wired right.

| # | What goes wrong on the door | What catches it |
| --- | --- | --- |
| 1 | Rating dropped to 20 min, too low for its 1-hour wall | door rating below what the wall needs (error) |
| 2 | Closer left off the hardware set | rated door needs a closer (error) |
| 3 | Latch left off the hardware set | rated door needs positive latching (error) |
| 4 | The door becomes a pair, and its set closes only the active leaf | rated pair needs a closer on each leaf (error) |
| 5 | Mechanical hold-open, with no fire or smoke release | rated door held open (error) |
| 6 | The door loses its hardware set | no hardware set (warning) |
| 7 | Left-hand set ordered for a right-hand door | handing doesn't match (warning) |
| 8 | Flush bolts on a single leaf | pair hardware on a single leaf (warning) |
| 9 | The door becomes a pair, and its set has no pair hardware | pair door without pair hardware (warning) |
| 10 | Rating typed "45-minute" | rating doesn't read as a time (warning) |
| 11 | Wall changed to 3-hour, and the table has no row for it | rating not checked, with the reason (info) |
| 12 | People leave the other way, so the door swings against egress | exit door swings against egress (error) |
| 13 | The room grows to 150 people, too many for one 900 mm leaf | exit door too narrow (error) |
| 14 | Nobody says which way people leave | exit door not checked, with the reason (info) |
| 15 | A fail-secure electrified lock goes on that holds the side people leave from | exit door's lock blocks egress (error) |
| 16 | The set says its lock takes more than one operation to open | exit door's lock needs more than one operation (error) |
| 17 | The set says its lock needs a key, a tool or special knowledge to open | exit door's lock needs a key, a tool or special knowledge (error) |
| 18 | A fail-safe electrified lock that holds the side people leave from | exit door's fail-safe lock holds egress, releases not modelled (warning) |
| 19 | The set lists a bolt beside the latch that opens separately, so getting out takes two operations | exit door's passive hardware takes more than one operation (error) |
| 20 | The door stops serving as an exit, and its operation becomes USERDEFINED | leaf checks not run, with the reason (info) |

## Run it

From the root of the repository (Node 22, after `npm ci`):

    node node_modules/tsx/dist/cli.mjs packages/bim-pack-openings/examples/run-demo.ts

Each step prints the finding in plain words. For example, step 2:

    2. The closer is left off the hardware set.
       [error] openings.rated_door_closer
       D-101: no closer (hardware set HW-101); a rated door needs a closer.
       OK: exactly one finding, naming the door

The last line counts how many mistakes were each caught by exactly one check. Widths print in the model's units
(feet and inches unless the model is set to metric).

## What this is and isn't

This is a drafting aid on a made-up door, not a code check. Your rating table and limits go into the model; the add-on ships none.
