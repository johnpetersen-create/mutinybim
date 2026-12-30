# P&IDs (`bim-pack-pid`)

An unofficial, opt-in add-on for piping and instrument diagrams (P&IDs) that stay right on their own. A P&ID keeps only
where things sit on the paper. The words come from the model each time it draws:

| On the P&ID | Read from |
| --- | --- |
| A valve's or pump's tag | The device's mark |
| Its symbol | The device's family name, or the symbol you name |
| `NC`, and a black valve body | The device's **Normal position** value |
| A pipe's size | The modelled pipes that carry its **Line number** |
| `NOT IN MODEL` | No device or pipe answers to it |
| `NOT PLACED YET` | A device names this P&ID in **Drawn on P&ID**, and nobody has placed it |

It draws what the model says. It doesn't check that a process works or is safe.

## Try it

```bash
MUTINYBIM_OPT_IN_ADDONS=bim-pack-pid npm run demo
```

The Showcase then has sheet `PID-EX1`, a made-up pump skid, and the 3D skid it is read from. Rename a valve, or set its
normal position, and the sheet follows. Drag a symbol on the diagram and its pipe goes with it.

## Make a P&ID

1. On each device, set `pid.drawn_on` to the P&ID's name. On valves, set `pid.normal_position`. On pipes, set
   `pid.line_number`.
2. Place tags and lines with a script, on a model that has the add-on:

```ts
ctx.edit({
  type: "pid.place",
  diagram: "PID-1",
  records: [
    { id: "pid1", kind: "pid.sheet", values: {} },
    { id: "pid1-pump", kind: "pid.tag", values: { of: pump.id, tag: "PUMP-A", at: "80,150" } },
    { id: "pid1-valve", kind: "pid.tag", values: { of: valve.id, tag: "VALVE-A", at: "200,150" } },
    { id: "pid1-line", kind: "pid.line", values: { line: "LINE-A", path: "@PUMP-A @VALVE-A", label_at: "140,142/middle" } },
  ],
});
```

3. Add a view with `props: { diagram: { kind: "pid.diagram", hints: { systemScope: "PID-1" } } }` and put it on a sheet at
   scale 1.
4. Ask what is left: the read `pid.status`, the check `pid.out_of_step`, or the notes under the diagram.

Placing a record whose id exists replaces it.

## Places

Places are millimetres on the paper, x to the right and y down.

| Write | Means |
| --- | --- |
| `120,45` | A point |
| `@VALVE-A` | Where that symbol sits now |
| `@VALVE-A,45` or `120,@VALVE-A` | In line with that symbol, above, below or beside it |

A name is a symbol's tag or its record's id. When several symbols share a tag, a line that names it isn't drawn and the
P&ID says so: use the record's id instead.

A line that names its symbols follows them. A line of plain points stays put. A signal
that ends on a symbol's name stops at the symbol's edge.

## Records

| Record | Fields |
| --- | --- |
| `pid.sheet` | `listed_by`, `position_from`, `line_from`: the values to read in place of the add-on's own, for a model that already has them (several with commas). `left_out`: tags left off on purpose. `later`: `stage-id=(FUTURE);…`, dashed with that note. `unit`: millimetres for one symbol unit (0.615). `missing`: `quiet` turns the notes off. `paper`: `width,height,margin`, which keeps a full-size sheet from shifting. |
| `pid.tag` | `of`: the device's id. `tag`, `at` (one fixed point such as `80,150`), `symbol`, `turn` (degrees), `label` (`x,y,start` from the symbol, then `mask`), `bubble` (an instrument's own place), `style` (`shared`, `panel`, `closed`, `bold`), `suffix`. |
| `pid.line` | `line`, `path`, `arrows` (`120,45/r`: r, l, u or d), `dots`, `label` (`{size} {line}`), `label_at` (`120,45/start`), `later`, `pen`. |
| `pid.markup` | `form`: `text`, `signal`, `box`, `function`, `interlock` or `sheet_link`. `path`, `text` (rows split by `\|`), `text_at`, `style`, `of`. |

Symbols: `valve`, `gate`, `globe`, `ball`, `plug`, `butterfly`, `knife`, `check`, `solenoid`, `motor_valve`, `pump`,
`blower`, `fan`, `flow_meter`, `instrument`, `sample`, `device` and `label`.

## Limits

- You place symbols and lines by script. There is no button for it yet, and lines aren't routed for you.
- A program without the add-on shows an empty diagram. It keeps the records.
- Check the symbols against the standard your project names.
