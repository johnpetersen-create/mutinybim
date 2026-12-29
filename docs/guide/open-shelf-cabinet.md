# Editable open-shelf cabinet and panel receipt

You can place the built-in two-bay open-shelf cabinet (`builtin:open-shelf-cabinet@1`), resize it in the ordinary Part Inspector without editing TypeScript, and read its exact board sizes from the resolved solids.

## Place and resize in the editor

1. Place **Open-shelf cabinet — Two-bay open shelf** (`builtin:open-shelf-cabinet@1`) on any level from the parts catalog.
2. Select one placed cabinet (for example `CAB-1`) and open the **Inspector**.
3. Change any of its six instance parameters and click **Save changes**:
   - **Width** (`width`, default `1200 mm`)
   - **Height** (`height`, default `900 mm`)
   - **Overall depth** (`depth`, default `350 mm`)
   - **Stock thickness** (`stock_thickness`, default `18 mm`)
   - **Back thickness** (`back_thickness`, default `6 mm`)
   - **Shelf front setback** (`shelf_setback`, default `10 mm`)
4. Only the selected cabinet updates — other instances of the same type stay at their own dimensions. Standard **Undo** and **Redo** revert and restore the resize cleanly.

### Impossible dimensions are refused before saving

Because each board's outline is solved from the cabinet's parameters, combinations that collapse a board to zero or negative width (for example `width = 54 mm` or `width = 53 mm` at `18 mm` stock thickness, where `(width - 3 * stock_thickness) / 2` is `0 mm` or `-0.5 mm`) are refused by the kernel before saving. The Inspector shows the refusal message and leaves the last valid cabinet state intact without clamping a negative board.

## Resize and read the panel receipt through an approved script

In an assistant connected to the MutinyBIM MCP server, run the public **`open-shelf-cabinet`** example (preview first, then approve to land):

- `bim_script_reference({ example: "open-shelf-cabinet" })` loads the runnable script.
- To resize an existing cabinet by ID in a script without editing the part type, use `set_parameters` with `scope: "instance"`:

```ts
ctx.edit({ type: "set_parameters", id: cabinetId, scope: "instance", values: { width: 1500 } });
```

- To read every board's exact local-frame length, width, thickness, stock area by thickness and within-assembly overlap check directly from the resolved rectangular join solids, call **`parts.solids(ctx, cabinetId)`**:

| Panel IDs | Count | At 1200 mm W (L × W × T, mm) | At 1500 mm W (L × W × T, mm) |
| --- | ---: | --- | --- |
| `S1`, `S2` | 2 | 900 × 344 × 18 | unchanged |
| `T1`, `B1` | 2 | 1164 × 344 × 18 | 1464 × 344 × 18 |
| `D1` | 1 | 864 × 344 × 18 | unchanged |
| `F1`–`F4` | 4 | 573 × 334 × 18 | 723 × 334 × 18 |
| `K1` | 1 | 1200 × 900 × 6 | 1500 × 900 × 6 |

- `18 mm` stock area: `2.482776 m²` → `2.889576 m²`; `6 mm` stock area: `1.080000 m²` → `1.350000 m²` (before kerf or nesting).
- Rotating a placed cabinet in plan does not change its local-frame board sizes reported by `parts.solids`.
- Parts containing cut/intersect operations, holes or curved/non-rectangular features stay listed under `unassessed` rather than substituting bounding boxes.

## Keep the board list up to date

Choose **Cabinet panel receipt** under form schedules, select the open-shelf cabinet, and place the view on a sheet. On Showcase A-1172 both lists update when the cabinet changes. The example's A-915 keeps the original 1200 mm list as a comparison and reads CAB-1's current geometry in the other table.

All three clear shelf openings must remain positive. For example, four 18 mm horizontal boards need more than 72 mm of overall height. The inspector calculates the clear opening height from the six editable dimensions.
