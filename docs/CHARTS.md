# Charts

A chart is a view (`viewType: "chart"`). It stores where its numbers come from,
which fields go on which axis and how each layer is drawn. It stores no points
and no lines, so it redraws when what it reads changes, the same on screen, in
the PDF and in renders.

Never draw a graph from lines, shapes or a typed table when the model holds the
numbers. If something can't be charted yet, add a source or a space for it.

Make one from a script with `charts.create`, then put it on a sheet with
`documents.place`. See the
[live-charts example](../packages/bim-script/examples/live-charts.ts).

A chart can go on several sheets, once on each. Every copy is the same chart, so
they all change together. Taking it off one sheet leaves the others. Other views
still go on one sheet, because callouts name the sheet a view is on.

## What prints about the data

| Under the chart | When |
| --- | --- |
| Nothing | Worked out from the model for this drawing |
| `TYPED VALUES` | Someone typed or pasted the numbers |
| `SAVED RESULT` | A stored result whose listed inputs haven't changed since |
| `OUT OF DATE` | A stored result whose listed inputs have changed |
| `INPUTS NOT LISTED` | A stored result that doesn't say what it read, so nothing can tell whether it is current |

These words are about the data only. A chart prints no names, signatures or
dates.

## What a bar chart prints without being asked

- Each bar's number at its end, while there are 24 bars or fewer. Set `values`
  on the layer to `true` or `false` to decide yourself.
- "0" for a real zero and "no value" for a missing one. The note under the chart
  says how many rows had none, and of what: "13 of 40 rooms have no value for
  People".
- How many rows a total covers when some had no value: "29 (7 of 9 spaces)".
- An axis that starts at zero. A bar or area chart refuses an axis that leaves
  zero out, a logarithmic one, and temperatures. Use a line or scatter there.
- Levels from the lowest up, not A to Z. A source gives a column its own order
  with `order`.
- Fills and line types that tell series apart without color, over the grid. No
  text is smaller than 3/32 in at full size.

## Naming a line

A layer's `named` says where its name prints:

| `named` | Prints | Use it for |
| --- | --- | --- |
| `legend` (or left out) | In the legend | Most charts |
| `end` | Beside the line's far end | A few lines a reader would otherwise look up |
| `none` | Nowhere | The dashed part that carries on a line already named |

No two legend entries look alike, unless you set both the dash and the symbol of
two lines the same. Two lines set to the same dash get different symbols. The names of lines and reference lines go where no line or point is,
as near the far end as there is room.

## Psychrometric charts

Set `space` to `mech.psychrometric` (the mechanical add-on). Place a state from
dry bulb and one of humidity ratio, wet bulb, relative humidity or dew point. A
reference follows a curve when its `axis` is `relative_humidity`, `wet_bulb` or
`dew_point`, so a humidity limit is one line of data. See the
[psychrometric-chart example](../packages/bim-script/examples/psychrometric-chart.ts).

The curves are worked out at the site's elevation, which prints under the chart.
A site with no elevation prints that sea level was used. A state that can't
exist (a wet bulb above its dry bulb) is left off and counted.

The source `mech.unit_air_states` gives the air states of a placed unit, solved
from the design load saved on it and its type's capacity tables, as its airside
schematic prints them.

## Cooling load by hour

The source `mech.cooling_hours` gives the rooms' cooling load for each hour
of a summer design day, worked out again for each drawing. Set `unit` for the
rooms a unit serves, or `rooms` for a list. `by: "room"` gives each room its own
rows. Without it the rooms are added at the same hour, so the top of the curve
is the load they reach together, not the sum of each room's own peak. It gives
the design day they peak on; set `day` to another day's id, or `all`.

It is the built-in quick estimate, without outdoor air or fan heat, and the
chart says so. Loads saved from EnergyPlus or typed on a room aren't used, and
the chart counts those too. See the
[cooling-load-chart example](../packages/bim-script/examples/cooling-load-chart.ts).

## Add a source of numbers

A source gives rows. Contribute one from an add-on at `CHART_SOURCE_POINT`
(`kernel.chart_source`):

```ts
const PUMP_POINTS = defineChartSource({
  id: "my_pack.pump_points",
  label: "Pump operating points",
  params: z.object({ systemId: z.string() }),
  choices: (model) => systemsOf(model).map((s) => ({ label: s.name, params: { systemId: s.id } })),
  read: (model, { systemId }) => ({
    rowCount: 2,
    columns: [
      { id: "flow", label: "Flow", unit: "gpm", values: { type: "quantity", kind: "flow_liquid", values: Float64Array.of(0.003, 0.006) } },
      { id: "head", label: "Head", unit: "ft_wc", values: { type: "quantity", kind: "pressure", values: Float64Array.of(90000, 60000) } },
    ],
    status: { kind: "live" },
    reads: { ids: [systemId], kinds: ["part"], connections: true },
  }),
});
```

- Numbers are in SI. `NaN` is an empty cell.
- `reads` lists everything the rows depend on. A sheet redraws the chart only
  when one of those changes, so a missing entry prints an old chart. Use
  `{ whole: true }` when you can't say.
- `rowsAre` names the rows in notes ("doors"). Without it they are "rows".
- `notes` prints under the chart: say what the numbers rest on ("Quick estimate,
  not EnergyPlus").
- `belongsTo` names the one thing every row was worked out for, such as a load
  case. A chart refuses sources that name the same `what` with different ids.
- When there is nothing to draw, return `{ refused, reads }` with a sentence
  that says what to do. It prints in place of the chart.
- Don't walk every element in `read`. It runs on each print. Use the model's
  indexes.

## Add an axis system

A space gives the axes, their grid and where a row lands. Contribute one at
`CHART_SPACE_POINT` (`kernel.chart_space`) with `defineChartSpace`. `positions`
lists the fields that can place a point, `frame` returns fixed axes, grid lines,
the region that means anything, and `place`, which turns a row's fields into axis
values or `null` when they are impossible. `guides` names other curves a
reference line can follow, and the frame's `guide` returns one at a value.

For a plan or an elevation, set the frame's `equalScale`. One metre then prints
as long up the paper as across it, whatever shape the chart is, so angles read
true. Both axes must be in the same unit.

A space never draws. The kernel lays out every chart, so a new one prints like
the others with no kernel change. The test
[chart-views.test.ts](../packages/bim-kernel/__tests__/chart-views.test.ts) adds
a fan curve this way.
