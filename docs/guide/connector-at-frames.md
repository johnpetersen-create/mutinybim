# Characterizing `PartBuilder.connectorAt` on a rectangular part

`PartBuilder.connectorAt` places a connector at an exact point in a part's local frame (`x` forward, `y` left, `z` up) with an explicit `facing` direction (either a face name like `"front"` or any nonzero finite `[dx, dy, dz]` vector).

## Local frame on a 200 × 100 × 50 mm box

A centered rectangular box built with `b.box({ length: mm(200), width: mm(100), height: mm(50) })` spans:

- `x ∈ [-100, 100] mm` (length, back → front)
- `y ∈ [-50, 50] mm` (width, right → left)
- `z ∈ [0, 50] mm` (height, base → top)

The centre of its `+x` front face is `[100, 0, 25] mm`. Passing an outward, inward, or tangent `facing` vector at that exact point produces:

| Case | Supplied `facing` | Resolved `position` (mm) | Resolved `direction` | Default `widthAxis` (rect) | `b.check().warnings` |
| --- | --- | --- | --- | --- | --- |
| **Outward** | `[1, 0, 0]` (or `"front"`, `[5, 0, 0]`) | `[100, 0, 25]` | `[1, 0, 0]` | `[0, 1, 0]` | None |
| **Inward** | `[-1, 0, 0]` | `[100, 0, 25]` | `[-1, 0, 0]` | `[0, -1, 0]` | Non-blocking warning: `faces into the part (7.87 in of body ahead of it)` |
| **Tangent (along `+y`)** | `[0, 1, 0]` | `[100, 0, 25]` | `[0, 1, 0]` | `[-1, 0, 0]` | None at exact face centre (`reach === depth / 2`); warns if offset behind centre (`reach > depth / 2`) |
| **Tangent (along `+z`)** | `[0, 0, 1]` | `[100, 0, 25]` | `[0, 0, 1]` | `[0, 1, 0]` | None at exact face centre (`reach === depth / 2`); warns if offset below centre |

### Key behaviors to rely on

1. **Supplied vectors are normalized, never flipped.** `PartBuilder.connectorAt` keeps the exact unit direction you pass (both inward and tangent) and does not alter `position`.
2. **Default `widthAxis` for rectangular openings.** Unless you supply a perpendicular `widthAxis`, horizontal or oblique vectors use `normalize([-dy, dx, 0])` so the opening stays level, and vertical vectors (`dx = 0, dy = 0`) default to `[0, 1, 0]`.
3. **Placement warnings are non-blocking.** Calling `b.check()` runs the kernel's `partConnectorWarnings` check and warns when a connector's forward ray travels more than half the part's bounding-box depth along that direction (`reach > depth / 2`). Inward connectors warn; parts still build and save so intentional exceptions remain possible.
4. **What `connectorAt` refuses immediately (`PartBuildError`):**
   - Zero-length `facing` (`[0, 0, 0]`) or non-finite components (`NaN`, `Infinity`).
   - Unknown face string (must be `"front"`, `"back"`, `"left"`, `"right"`, `"top"`, or `"bottom"`).
   - `widthAxis` on a non-rectangular connector (`shape !== "rect"`), or a `widthAxis` not perpendicular to `facing`.

## Concise authoring example

```ts
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const mm = units.mm;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const box = parts.part("Connector frame box", { type: "200x100x50", category: "mechanical_equipment" });
    box.box({ length: mm(200), width: mm(100), height: mm(50) });

    // Place a rectangular duct port at the centre of the +x front face pointing outward.
    box.connectorAt({
      id: "supply",
      label: "Supply",
      domain: "duct",
      systemKind: "supply_air",
      shape: "rect",
      at: [mm(100), mm(0), mm(25)],
      facing: [1, 0, 0],
      width: mm(40),
      height: mm(20),
      flowDirection: "out",
      endType: "mechanical.flanged",
    });

    const { definition, warnings } = box.check();
    ctx.edit({ type: "save_part_types", types: [{ typeId: "custom:box-200x100x50", definition }] });
    const placed = equipment.place(ctx, { level, type: "custom:box-200x100x50", at: { x: mm(1000), y: mm(2000) }, mark: "BOX-1" });

    // Read the placed connector back in model coordinates (rotation and elevation applied).
    const port = parts.connectorAt(ctx, placed.id, "supply");
    ctx.note({ publicNote: "Placed a 200 x 100 x 50 mm rectangular part with an outward supply connector on its +x face." });
    ctx.report("Supply port", { warnings, direction: port.direction, widthAxis: port.widthAxis, headingDeg: port.headingDeg });
  },
});
```

For angled radial ports and explicit roll (`widthAxis`), see the [`angled-connectors`](../reference/examples.md#angled-connectors) example; for reading connectors on rotated placed equipment, see [`parts.connectorAt`](../reference/script-kit/parts.md#partsconnectorat).
