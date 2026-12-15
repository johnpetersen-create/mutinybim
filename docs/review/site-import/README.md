# Verify a site import in Showcase

These screenshots use the disposable Showcase at `b22fe9d8`. Open the 3D view and choose Fetch Context. With the local synthetic provider, the preview shows eight buildings and a terrain grid. Apply must remain disabled. Changing the radius must clear that preview.

[Before import](01-showcase-3d.png) · [Simulated preview](03-preview-only.png) · [After manual import](06-after-click.png)

Use Import GeoJSON with one new building ID and a height of 12 metres. In a new local MCP session, run this read-only script before and after import. Expect one additional building, a new revision and all original IDs and heights. A success message alone cannot establish persistence.

```ts
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["site"] },
  run(ctx) {
    const site = ctx.model.find("site");
    const items = site?.kind === "site" ? site.visualContext?.surroundingMassing : undefined;
    ctx.report("Read-back", {
      revision: ctx.model.revision,
      count: items?.length ?? 0,
      items: items?.map(m => ({ id: m.id, label: m.label, heightMm: m.heightMm })) ?? [],
    });
  },
});
```

## Check repeat imports

Import two different footprints in separate GeoJSON files. Give one the feature ID `building/a` and the other `building:a`. Confirm both buildings survive a reload. Repeating the first file unchanged should show “No site changes to apply.” The revision and the order of the buildings should stay the same.

Use a stable, unique feature ID if a later file will change a footprint. For features without IDs, the importer uses the exterior coordinates to identify the building. A changed outline can create another building. Some older imports converted punctuation to hyphens or assigned sequential IDs. Inspect those records after reimport because an ambiguous old ID cannot reliably be matched to its source.

On a disposable model, give a level the ID `dem-existing-ground` and try to build a terrain surface with the same ID. The command should refuse the collision and preserve the level. Rebuilding an existing grading surface with its own ID is allowed.
