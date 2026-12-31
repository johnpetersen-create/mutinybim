/**
 * Offline engineering ontology graph query and wall change-impact export
 * (`mutinybim.ontology-graph/1`).
 *
 * - On an empty model (`npm run example -- ontology-change-impact`), builds a
 *   compact synthetic fixture linking a wall, hosted opening, duct run passing
 *   through the opening, air system, thermal zone, room space, coordination
 *   question, engineering decision, and drawing sheet, then exports bounded
 *   change-impact JSON.
 * - On an existing model (`npm run example -- ontology-change-impact --showcase`
 *   or via live MCP `bim_run_script`), runs strictly read-only with zero edits
 *   against `target_id` (defaulting to a wall that hosts an opening).
 */
import { building, checks, defineScript, documents, equipment, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    target_id: {
      type: "text",
      label: "Optional element ID or portable alias (ifc:..., linked:...) to inspect read-only",
      default: "",
    },
  },
  run(ctx, values) {
    const requested = typeof values.target_id === "string" ? values.target_id.trim() : "";
    const existingWalls = ctx.model.ofKind("wall");

    let targetId = requested;
    if (!targetId && existingWalls.length > 0) {
      const opening = ctx.model.ofKind("opening")[0];
      targetId = opening ? String(opening.hostId) : String(existingWalls[0]!.id);
    }

    if (!targetId && existingWalls.length === 0) {
      // Offline synthetic fixture demonstrating change-impact ontology traversal.
      const lvl = ctx.model.levels().find((l) => l.name === "Level 1")?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const wall = building.wall(ctx, {
        level: lvl,
        from: { x: units.mm(0), y: units.mm(5000) },
        to: { x: units.mm(10000), y: units.mm(5000) },
        thickness: units.mm(200),
        height: units.mm(3600),
      });
      const opening = building.wallOpening(ctx, {
        wall,
        along: units.mm(5000),
        width: units.mm(800),
        height: units.mm(600),
        sill: units.mm(2000),
        mark: "OP-101",
      });
      const space = building.space(ctx, {
        level: lvl,
        number: "101",
        name: "Room 101",
        outline: [
          { x: units.mm(0), y: units.mm(5000) },
          { x: units.mm(10000), y: units.mm(5000) },
          { x: units.mm(10000), y: units.mm(10000) },
          { x: units.mm(0), y: units.mm(10000) },
        ],
      });
      const sysId = "sys-air-1";
      const vav = equipment.place(ctx, {
        level: lvl,
        type: "builtin:vav-8@2",
        at: { x: units.mm(5000), y: units.mm(2000) },
        height: units.mm(2300),
        mark: "VAV-1",
      });
      const run = routes.along(ctx, {
        level: lvl,
        domain: "duct",
        system: { id: sysId, kind: "supply_air", name: "Air System 1" },
        size: routes.rect(units.mm(400), units.mm(300)),
        height: units.mm(2300),
        points: [
          { x: units.mm(5000), y: units.mm(2400) },
          { x: units.mm(5000), y: units.mm(8000) },
        ],
      });
      ctx.edit({
        type: "create_zone",
        zoneId: "zone-east",
        name: "Zone East",
        purpose: "ventilation",
        spaceIds: [space],
        servedBy: vav.id,
      });
      void run;
      documents.addQuestion(ctx, {
        id: "q-opening-101",
        number: "Q-101",
        type: "question",
        text: "Confirm wall opening OP-101 clearance for supply trunk passage.",
        askOf: "architect",
        elementIds: [opening],
      });
      ctx.decisions.record({
        determinationId: "det-opening-101",
        subject: { kind: "element", id: opening },
        key: "opening.clearance_verified",
        value: true,
        title: "Opening OP-101 clearance basis",
        reasoning: "Synthetic coordination decision for ontology change-impact example.",
        publicNote: "Opening sized with clearance for supply trunk passage.",
        decidedBy: "Synthetic Engineer",
      });
      const plan = documents.planView(ctx, { name: "Level 1 Mechanical Plan", level: lvl, discipline: "mechanical", scale: 100 });
      const sheet = documents.sheet(ctx, { number: "M-101", name: "Level 1 Air Distribution", discipline: "mechanical" });
      documents.place(ctx, sheet, plan, { x: units.mm(250), y: units.mm(200) });
      ctx.label("Build synthetic ontology change-impact fixture");
      targetId = wall;
    }

    const schema = checks.ontologySchema();
    const result = checks.changeImpact(ctx, {
      targetIds: [targetId],
      maxDepth: 6,
      maxNodes: 30,
      maxEdges: 45,
      maxPaths: 16,
    });

    ctx.report("Ontology change impact", {
      format: result.format,
      ontologyVersion: result.ontologyVersion,
      predicateCount: schema.predicates.length,
      model: result.model,
      query: result.query,
      coverage: result.coverage,
      truncation: result.truncation,
      impact: result.impact,
      sampleEdges: result.edges.slice(0, 12).map((e) => ({
        from: e.from,
        predicate: e.predicate,
        to: e.to,
        provenance: e.provenance,
        ...(e.rule ? { rule: e.rule } : {}),
        sourceField: e.sourceField,
      })),
      evidenceCount: result.evidence.length,
    });
  },
});
