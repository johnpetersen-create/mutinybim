# `@permitzip/bim-pack-geotech`

Opt-in MutinyBIM add-on for soil borings. A boring keeps what was logged at the hole. Sections draw it as a vertical log at its real position, and the cover over each contact is read from the proposed ground, so an edit to the grade changes the cover and never the contact.

```bash
MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-geotech npm run mcp
```

## What a boring holds

Only measurements: its position, collar elevation and datum, total depth, layers, samples, every water reading with its date and method, why the hole stopped, and the source log. Each length keeps the unit it was logged in (`m`, `ft` or `ftUS`, the US survey foot).

Nothing is interpreted. There is no layer between holes, no chosen water level, and no fill for a stretch nobody logged.

## Rules it follows

- **Depths run down the hole.** Only vertical holes are handled. A sloped one is refused by name.
- **Datum.** A collar in the site's vertical datum is placed through project zero's elevation in that datum. A site stores an unset elevation as 0, so a site with a named datum and a zero shift isn't tied. In another datum the boring needs a `conversion` with its source. A collar in `project` elevations needs neither. Where the two can't be compared, the section prints why in place of the log, and the check `geotech.boring_not_placed` reports it.
- **Cover** is from finished ground marked `proposed`. With no such ground over the hole, or two surfaces that disagree there, cover is not known.
- **Gaps** stay gaps. A contact is drawn only where two logged layers meet.
- **Sections** print each hole's offset, measured square to the section line. Holes that would print over each other are one log, the nearest that can be placed, and it names the others. Holes a little further apart can still overprint each other's labels at a small scale.
- **Names** are unique. Undoing a rename can still bring a name back that was used since, and the check `geotech.boring_name_shared` reports it.

## Commands, reads and script kit

| Command | In a script | Does |
| --- | --- | --- |
| `geotech.place_boring` | `civil.soilBoring` | Adds a boring with its log |
| `geotech.revise_boring` | `civil.reviseSoilBoring` | Replaces the whole log of a boring, which keeps its position |

| Read | Input | Output |
| --- | --- | --- |
| `geotech.borings` | `{}` or `{ id }` | `{ borings, unreadable }`: intervals, contacts, water readings, elevations and cover |
| `geotech.diggs_borings` (`civil.readDiggs`) | `{ diggs, fileName?, holes? }` | `{ borings, notes, notRead }`: each borehole in a DIGGS file as a log, or what stops it |
| `geotech.showcase_commands` | `{ levelId, idPrefix?, origin? }` | `{ commands }`: two synthetic borings and a section through them |

## Reading a DIGGS file

A script passes the file's text to `civil.readDiggs`. Each borehole comes back as a log for `civil.soilBoring`, or with `log: null` and the problems that stop it. Nothing is placed by the read, and the file's coordinates aren't converted: you give each boring its place.

- Units stay as written, and the collar and the depths each keep their own. A total depth in another unit than the other depths is converted to theirs, and a note says so.
- Coordinates are read from their labels. The reader understands the DIGGS map/height pair, OGC two-part URNs and `crs-compound` URLs with two numbered EPSG identifiers, and EPSG 5498, 5499, 5500, 6349 and 7406. No network lookup or map conversion is made.
- EPSG 5702, 7968, 5703, 6360 and 8228 are read as NGVD29 or NAVD88. Any other vertical system keeps its code as the datum's name.
- A depth counts only when it names the depth scale of its own borehole.
- `notes` lists what was left out or couldn't be settled, and `notRead` every element with no use here. Both give line numbers. Show both to whoever places the borings: a log can be made while something is noted. Attributes with no use here, such as the `codeSpace` of a soil class, aren't listed.
- "Dry" and "no water" count only when the status says nothing else but when that was, such as "Dry at completion". "Groundwater not encountered", "Not encountered", "No free water encountered" and "None observed" count when they are the whole status. Any other wording is left to a person.
- A dry reading gives no log when anything that isn't read stands beside it in the strike or reading, other than a name or identifier. When it stands in the borehole instead, a note names it.
- A blank attribute counts as absent. When a position and the point or line that holds it give different units, neither is read. When they name different coordinate systems, no datum is taken from either, a note names both, and the collar has to be given. The same system written another way, or only its map or vertical part, isn't a difference.
- The whole file is refused for a document type declaration (so no outside entity is opened), more than 8 million characters or 200,000 elements, broken XML, or an id used twice where that leaves a reference unclear. An inline script holds 200,000 characters, so a file that goes in one must be smaller than that.
- A borehole gives no log when it slopes, has an unknown unit or two total depths, has a layer or water reading that is empty or can't be read, has a water reading with no date, is called dry beside a measured depth, has a collar that disagrees with its centre line, has a depth scale that starts elsewhere, or has layers that overlap.
- Text with other elements inside it isn't read in part. In a description, class, status, date or depth it stops the log. A hole's name falls back to its id, as it does when it is longer than the 120 characters a log's name can hold, and a sample's details are left out, each with a note.
- A borehole with no layers gives no log when the file has layers, or a linked observation, tied to no hole. When the log that is made has a gap, a note says they may fill it. Two sets of layers that don't overlap are read as one log, with a note.
- `holes` settles by borehole id what the file leaves open: `collar`, `vertical: true`, or `system` for one set of layers when the file describes the hole more than once. When the file's own collar and centre line disagree, or it has no collar, a collar given in the centre line's datum, or with a conversion to it, must be where the centre line starts. A centre line in no named datum doesn't settle a collar that the file gives in another. When they agree, the one given is taken. Whenever it takes the place of a different one in the file, a note gives both.

Elements are matched by name, whatever namespace or version the file states. Files aren't validated against a DIGGS schema, and the tests use made-up files only.

## Example

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-geotech/examples/run-grade-change.ts --out mutinybim-examples
```

It raises proposed grade by a metre over one synthetic boring, prints the contact and cover, and writes the section before and after as SVG.

## Not here

Borings from files other than DIGGS, writing DIGGS, cone soundings, wells, trial pits, lab tests, settlement, bearing and footing checks, sloped holes, water standing above the ground, 3D bodies and IFC. An IFC export lists borings among the records it left out.
