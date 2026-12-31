import { asElementId, checkImportedObject, fittingInsulationShell, readonlyElementValues, hostedOpenings, hostVoidsOf, keptFlowWarning, keptProperty, keptQuantitiesHold, keptSetsOf, meshFileBodies, meshFileBodyOf, meshFileInfoOf, importLevelSource, previewImportedPlacementRepair, roomBody, verifyPlacementRepairPreview, type BimElement, type IfcKeptSet, type IfcKeptValue, type ImportDecision, type ImportPlacementRepairBasis, type ImportPlacementRepairField, type ImportPlacementRepairPreview, type MeshFileBounds, type ModelState } from "@permitzip/bim-kernel";
import { ExportTargetError, exportReportOf, exportTargets, projectModelForExport, type ExportClassCoverage, type ExportSkippedKind } from "@permitzip/bim-kernel/formats";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { prepareIdsCheck, readIfcForIds, type IdsFindingReason, type IdsIfcFile, type IdsRule } from "@permitzip/bim-ifc/ids-check";
import { ScriptRunError, type ScriptContext } from "./context";
import { globalIdOf, readFlex, readRunFittings, type IfcFlexRead, type IfcRunFittingsRead } from "./ifc-reads";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onCompleteWorking, onWorking, sliceOf } from "./working";
import { IFC_IMPORT_KIND, ifcImportSummaries, type IfcImportStorey, type IfcImportSummary } from "@permitzip/bim-kernel";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import {
  convertLinkedPartsImpl,
  linkedCopyDeltasImpl,
  syncLinkedPartsImpl,
  type ConvertLinkedPartsResult,
  type ConvertLinkedPartsSpec,
  type LinkedCopyDeltasOptions,
  type LinkedCopyDeltasRead,
  type SyncLinkedPartsResult,
  type SyncLinkedPartsSpec,
} from "./linked-parts";

export type {
  ConvertLinkedPartsResult,
  ConvertLinkedPartsSpec,
  ConvertedLinkedPart,
  LinkedCopyDeltaEntry,
  LinkedCopyDeltasOptions,
  LinkedCopyDeltasRead,
  LinkedPartRule,
  SyncLinkedPartsResult,
  SyncLinkedPartsSpec,
} from "./linked-parts";

export interface IfcProfileRunRead {
  readonly runId: string;
  readonly ifcGlobalId: string | null;
  readonly systemId: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly openWallMm: number | null;
  readonly start: { readonly x: number; readonly y: number; readonly z: number };
  readonly end: { readonly x: number; readonly y: number; readonly z: number };
}

export type { IfcFlexRead, IfcRunFitting, IfcRunFittingsRead } from "./ifc-reads";

/**
 * Reads of the data an imported element kept from its IFC file: every property set and quantity set the file gave it
 * (its type's merged under its own), with lists, ranges, choices, tables and quantities as the file wrote them. An
 * element that came in from a file keeps them when it converts to a native element; one drawn here has none.
 */

/** One IFC import of the model, as `ifc.imports` reads it. */
export interface IfcImportRead extends Omit<IfcImportSummary, "objects" | "storeys"> {
  /**
   * The level each storey of the file went on. `state` is "here" with the level's name now, "gone" when the level was
   * deleted since, "not read" when the script doesn't read the levels (`reads.levels`), and "not known" when the import
   * couldn't tell which level it was (then `levelId` is null). The whole list is null when it isn't known: the import had
   * too much to keep and left it out.
   */
  readonly storeys: readonly (Omit<IfcImportStorey, "state"> & { readonly state: IfcImportStorey["state"] | "not read" })[] | null;
  /** How many objects imported under its key are still in the model (two imports of a file under one key both count them all); null when the script doesn't read the whole model (`reads.all`). */
  readonly objects: number | null;
}

/** What an element kept from the file it was imported from, as `ifc.keptSets` reads it. */
export interface IfcKeptSetsRead {
  readonly elementId: string;
  /** The GlobalId it had in the file; null for an element that didn't come from one. */
  readonly ifcGlobalId: string | null;
  /**
   * True while the imported shape and openings still match. An IFC export then keeps the quantity sets
   * and sizes in the property sets. Changes to group, phase, construction stage or derived flow leave this
   * flag alone. See flowWarning before using any measurements that depend on flow.
   */
  readonly quantitiesCurrent: boolean;
  /** Source-only warning if a run's flow changed or its flow at import is unknown. Otherwise null. */
  readonly flowWarning: string | null;
  readonly sets: readonly IfcKeptSet[];
}

/** A part whose shape is a mesh kept from its IFC file, as `ifc.mesh` reads it. */
export interface IfcMeshRead {
  readonly elementId: string;
  /** The part type that names the mesh file (the part's type, or the type itself when read by its id). */
  readonly typeId: string;
  /** The `mesh_file` record's id, and the file's content digest (`sha384:<hex>`): the file is kept beside the model under it. */
  readonly fileId: string;
  readonly digest: string;
  readonly format: "mbmesh";
  readonly bytes: number;
  readonly vertices: number;
  readonly triangles: number;
  /** In the part's own frame, millimetres. */
  readonly unit: "mm";
  readonly bounds: MeshFileBounds;
  /** Measured from the mesh: what it encloses (mm³) and its surface (mm²). */
  readonly volumeMm3: number;
  readonly areaMm2: number;
  /** Whether this host has the file loaded, so the part draws; a part whose file isn't loaded draws nothing. */
  readonly loaded: boolean;
  /** Always false: the part can be moved, copied, deleted and scheduled, but its shape can't be edited. */
  readonly shapeEditable: false;
}

/** One hole an imported wall or slab came in with, as `ifc.holes` reads it. */
export interface IfcHole {
  /** In a wall: the door, window or opening that cuts it, its kind and its GlobalId in the file (null: drawn here). */
  readonly elementId?: string;
  readonly openingType?: string;
  readonly ifcGlobalId?: string | null;
  /** In a wall: the hole along it from its start and above its base, mm. */
  readonly from?: number;
  readonly to?: number;
  readonly bottom?: number;
  readonly top?: number;
  /** In a slab: the hole's corners in plan, mm, and its area, m². */
  readonly corners?: readonly { readonly x: number; readonly y: number }[];
  readonly areaM2?: number;
}

/** The holes in a wall or slab, as `ifc.holes` reads them. */
export interface IfcHolesRead {
  readonly hostId: string;
  readonly kind: "wall" | "slab";
  /** The host's GlobalId in the file it was imported from; null when it was drawn here. */
  readonly ifcGlobalId: string | null;
  readonly holes: readonly IfcHole[];
}

/** A room's body as `ifc.roomBody` reads it: what an IFC export sweeps its IfcSpace to. */
export interface IfcRoomBodyRead {
  readonly roomId: string;
  /** Its floor above (negative: below) its level, mm. 0 when it sits on its level. */
  readonly floorOffsetMm: number;
  /**
   * Floor to ceiling, mm, as the room states it (a room brought in from an IFC file keeps its body's). Null: not
   * stated; an IFC export then sweeps it to the next storey, or to a display height it names in its report.
   */
  readonly heightMm: number | null;
}

function elementOf(ctx: ScriptContext, helper: string, elementId: string) {
  if (typeof elementId !== "string" || !elementId) throw new ScriptRunError(`${helper} needs an element id.`);
  return onWorking(ctx, helper, (model) => {
    const el = model.elements[elementId];
    if (!el || ("deleted" in el && el.deleted)) throw new ScriptRunError(`${helper}: there is no element ${elementId} in what this script reads. Read it (reads: { ids: ["${elementId}"] }) or check the id.`);
    return el;
  });
}

/** A fitting's insulation as an IFC export writes it, as `ifc.fittingInsulation` reads it. */
export interface IfcFittingInsulationRead {
  readonly elementId: string;
  /** elbow, transition, tap, tee, wye, cap, offset or accessory. */
  readonly fittingType: string;
  /** Its library family (`duct.tap.conical`, `duct.elbow.radius`, …); null when it has none. */
  readonly family: string | null;
  /** A wrap outside the metal or a liner inside it, and how thick, mm. */
  readonly insulation: { readonly kind: "wrap" | "liner"; readonly thicknessMm: number };
  /** The closed shell the export writes around it; null when it keeps the thickness with no shape. */
  readonly shell: "radius_elbow" | "conical_tap" | null;
  /** Why it has no shell, as the export's warning for it ends; null when it has one. */
  readonly reason: string | null;
}

/** What a person chose for an imported element where its IFC file was unclear, as `ifc.importChoices` reads it. */
export interface IfcImportChoicesRead {
  readonly elementId: string;
  /** The GlobalId it had in the file; null for an element that didn't come from one. */
  readonly ifcGlobalId: string | null;
  /**
   * Each choice: `pipe_material` (the product chosen for a material word the model didn't know, `fileMaterial`
   * null when the file named none) or `pipe_size` (a listed size reviewed for a pipe the file draws at its nominal
   * size: `drawnMm` across in the file, `outsideMm` now). Empty when it came in as the file says.
   */
  readonly choices: readonly ImportDecision[];
}

/** Options for `ifc.exportReport(ctx, options?)`. */
export interface IfcExportReportOptions {
  /** IFC schema to check: `"IFC4X3_ADD2"` (default) or `"IFC4"` (bounded IFC4 architecture/MEP/terrain profile). */
  readonly schema?: "IFC4" | "IFC4X3_ADD2";
  /** Include construction stages as IFC work schedules (`IfcWorkSchedule`, `IfcTask`, `IfcTaskTime`, `IfcRelSequence`, `IfcRelAssignsToProcess`, `IfcRelNests`). */
  readonly include4d?: boolean;
}

const IFC_EXPORT_REPORT_OPTIONS = knownOptionKeys<IfcExportReportOptions>({
  schema: true,
  include4d: true,
});

/** What an IFC export of the whole model would write, skip and say, as `ifc.exportReport` reads it from the writer itself. */
export interface IfcExportReportRead {
  /** The model revision read (with this script's own edits so far). */
  readonly revision: number;
  /** The file's schema ("IFC4X3_ADD2"). */
  readonly schema: string;
  /** The export's own one-line summary, as the export answer gives it. */
  readonly summary: string;
  /** The same counts the export answer gives: elements, openings, storeys, spaces, property and quantity sets… */
  readonly counts: Readonly<Record<string, number>>;
  /** What the file would hold by IFC entity name ("IfcWall": 12). */
  readonly byEntity: Readonly<Record<string, number>>;
  /** What stays out of the file, by kind: how many and why. */
  readonly skipped: readonly ExportSkippedKind[];
  /**
   * By IFC class: building elements written as that class, and how many carry a property set or a quantity set of
   * their own (sets on their type aren't counted).
   */
  readonly coverage: Readonly<Record<string, ExportClassCoverage>>;
  /** The writer's own words, unchanged: proxies, adjusted predefined types, left-out records. */
  readonly warnings: readonly string[];
  /** What the writer leaves out by design, which isn't a warning. */
  readonly notes: readonly string[];
  /**
   * Each thing the writer would do to a building element instead of writing it as the model has it, sorted by element
   * id (an element can have two entries, such as a proxy written as a box), as the writer decided while writing it: `proxy` (written as IfcBuildingElementProxy), `predefined_type` (a predefined type it adjusted),
   * `placeholder_body` (a box, flat or a leg per port instead of its shape), `no_body`, `mesh` (a modelled solid
   * as triangles), or `without_recesses` (a wall written whole). `why` is the writer's words, the same as its warning where it gives one. Empty when none.
   */
  readonly approximated: readonly IfcExportApproximation[];
}

/** One element `ifc.exportReport` names in `approximated`. */
export interface IfcExportApproximation {
  readonly elementId: string;
  /** The IFC class it would be written as ("IfcBuildingElementProxy"). */
  readonly ifcClass: string;
  /** "proxy", "predefined_type", "placeholder_body", "no_body", "mesh" or "without_recesses" (a wall written whole). */
  readonly kind: string;
  readonly why: string;
}

/**
 * What an IFC file says of one object, as `ifc.importChecks` compares it. Leave out (or null) anything the file
 * doesn't say unambiguously: that check is then `unread`, never guessed.
 */
export interface IfcImportFileReads {
  /** Its IFC entity, as the file writes it ("IfcWall", "IfcSlab", "IfcDuctSegment"). */
  readonly entity?: string | null;
  /** The GlobalId of the storey that one explicit containment relationship puts it in; not one reached through a parent or a space. */
  readonly storeyId?: string | null;
  /** Unique name of that explicit building storey in the file, when checking a level tied to a storey by name (`linkedStoreys`). */
  readonly storeyName?: string | null;
  /** The GlobalId of the one distribution system the file assigns it to directly. */
  readonly systemId?: string | null;
  /** A plain flat slab's bottom, mm, in the model's coordinates (the same frame as its level elevations). */
  readonly slabBottomMm?: number | null;
  /** A plain flat slab's thickness, mm. */
  readonly slabThicknessMm?: number | null;
}

/** One comparison `ifc.importChecks` makes between the file and the landed record. */
export interface IfcImportCheck {
  /** `class` and `storey` for every object, `system` for a pipe or duct run or fitting, `slab_bottom` and `slab_thickness` for a slab. */
  readonly field: "class" | "storey" | "system" | "slab_bottom" | "slab_thickness";
  readonly label: string;
  /**
   * `preserved`: the record keeps the file's value. `changed`: it has another. `unread`: the file didn't say it
   * unambiguously, so nothing is concluded. `not_carried`: the file says it, the record doesn't (a level matched to
   * the storey by name or height only carries no storey).
   */
  readonly status: "preserved" | "changed" | "unread" | "not_carried";
  /** The file's value: an IFC entity, a GlobalId, or a length in mm. Null when unread. */
  readonly file: string | number | null;
  /** The landed record's value, in the same form. Null when it carries none. */
  readonly landed: string | number | null;
  /** Where the file's value comes from, in words. */
  readonly sourceField: string;
}

/** What `ifc.importChecks` reads of one imported element. */
export interface IfcImportChecksRead {
  readonly elementId: string;
  /** Its GlobalId in the file it came from. */
  readonly ifcGlobalId: string;
  readonly checks: readonly IfcImportCheck[];
}

/** Which imported placement face `ifc.previewPlacementRepair` inspects. */
export type IfcPlacementRepairField = ImportPlacementRepairField;

/** Inputs for `ifc.previewPlacementRepair`. */
export interface IfcPlacementRepairSpec {
  /** Imported wall or slab id on the active/proposal branch. */
  readonly elementId: string;
  /** `"wall_base"` for one plain imported wall, or `"slab_top"` for one plain flat imported slab. */
  readonly field: IfcPlacementRepairField;
  /** Desired offset from the element's level in mm (defaults to 0, the level elevation). Mutually exclusive with `targetElevationMm`. */
  readonly targetOffsetMm?: number;
  /** Desired absolute elevation in model coordinates in mm. Mutually exclusive with `targetOffsetMm`. */
  readonly targetElevationMm?: number;
  /** Maximum allowed shift in mm (defaults to 1000 mm / 1 m; cannot exceed 1000 mm). */
  readonly maxDeltaMm?: number;
  /** Pass `false` when the source IFC file's length units were unknown so repair refuses cleanly. */
  readonly unitsKnown?: boolean;
}

/** Exact branch revision and element fingerprint captured by `ifc.previewPlacementRepair`. */
export type IfcPlacementRepairBasis = ImportPlacementRepairBasis;

/** Preview returned by `ifc.previewPlacementRepair` (`proposed` with one native placement command, or `not_offered` with a plain-word reason). */
export type IfcPlacementRepairPreview = ImportPlacementRepairPreview;

/** Summary returned by `ifc.applyPlacementRepair` after staging the single native placement edit. */
export interface IfcPlacementRepairApplied {
  readonly elementId: string;
  readonly field: IfcPlacementRepairField;
  readonly ifcGlobalId: string;
  readonly levelId: string;
  readonly levelName: string;
  readonly fromOffsetMm: number;
  readonly toOffsetMm: number;
  readonly fromElevationMm: number;
  readonly toElevationMm: number;
  readonly deltaMm: number;
  readonly summary: string;
}

/** One applicable element that failed an IDS requirement, as `ifc.checkIds` reads it. */
export interface IfcIdsFailure {
  /** Its GlobalId in the exported file. */
  readonly globalId: string;
  /** The model element the export wrote under that GlobalId, or null when the export names none. */
  readonly elementId: string | null;
  /**
   * Why the element failed: `missing-name`, `different-name`, `prohibited-name`, `missing-property`,
   * `different-data-type`, `different-value`, `prohibited-property`, `missing-classification`,
   * `different-classification-system`, `different-classification-value`, `prohibited-classification`,
   * `missing-material`, `different-material`, `prohibited-material`, `not-part-of`, `prohibited-part-of`,
   * or `prohibited-object`.
   */
  readonly reason: IdsFindingReason;
}

/** One IDS specification's result, as `ifc.checkIds` reads it. */
export interface IfcIdsSpecRead {
  readonly name: string;
  readonly identifier: string | null;
  readonly status: "pass" | "fail";
  /** The specification's requirement(s): `Name`, text property, classification, material, `partOf`, combined requirements, or `none` (prohibited applicability). */
  readonly rule: IdsRule;
  /** Applicable elements in the file, how many passed, and the first 100 that failed (`failedCount` counts them all). */
  readonly applicable: number;
  readonly passed: number;
  readonly failedCount: number;
  readonly failed: readonly IfcIdsFailure[];
}

/** What `ifc.checkIds` found: a pass, a fail, or not checked and why. Never a pass on anything it could not read. */
export interface IfcIdsCheckRead {
  readonly status: "pass" | "fail" | "not_checked";
  /** What was checked: the bytes an IFC export of the whole model would write, as the script has the model now. */
  readonly against: "export";
  /** The file's schema, when it was read. */
  readonly ifcSchema: string | null;
  /** Why it is not checked, or why it fails with no applicable element. Null otherwise. */
  readonly reason: string | null;
  /** Empty when not checked. */
  readonly specs: readonly IfcIdsSpecRead[];
}

/** Options for `ifc.checkIds`. */
export interface IfcCheckIdsOptions {
  /** What to check. Only `"export"` (the default): the file an IFC export would write. */
  readonly against?: "export";
}

const CHECK_IDS_KEYS = knownOptionKeys<IfcCheckIdsOptions>({ against: true });
const IDS_FAILURES_LISTED = 100;
/** The file is the writer's own, made here, so it may be larger than a handed-over file; the Showcase writes about 43 MB. */
const IDS_EXPORT_MAX_BYTES = 256 * 1024 * 1024;

/**
 * Keep only the latest export for each script, even when its undo history retains earlier model revisions. A script that checks several IDS
 * documents without editing in between writes and reads the file once; an edit makes a new model, so a new file.
 */
const IDS_EXPORTS = new WeakMap<ScriptContext, { readonly model: ModelState; readonly projectId: string; readonly file: IdsIfcFile | { readonly status: "not-checked"; readonly code: string; readonly reason: string }; readonly elementOfGuid: ReadonlyMap<string, string> }>();

const IMPORT_READ_KEYS = knownOptionKeys<IfcImportFileReads>({ entity: true, storeyId: true, storeyName: true, systemId: true, slabBottomMm: true, slabThicknessMm: true });
const PLACEMENT_REPAIR_KEYS = knownOptionKeys<IfcPlacementRepairSpec>({ elementId: true, field: true, targetOffsetMm: true, targetElevationMm: true, maxDeltaMm: true, unitsKnown: true });

function assertRepairSliceReads(ctx: ScriptContext, helper: string, field: IfcPlacementRepairField): void {
  const slice = sliceOf(ctx);
  if (!slice) return;
  if (!sliceHoldsAll(slice, "level")) {
    throw new ScriptReadError(`To check levels with ${helper}, set reads.levels to true and run without a level or zone filter.`);
  }
  const missing: string[] = [];
  if (!sliceHoldsAll(slice, "opening")) missing.push('"opening"');
  if (!sliceHoldsAll(slice, "part")) missing.push('"part"');
  if (field === "slab_top" && !sliceHoldsAll(slice, "wall")) missing.push('"wall"');
  if (missing.length > 0) {
    throw new ScriptReadError(`To verify hosted objects before repair with ${helper}, include ${missing.join(", ")} in reads.kinds or set reads.all to true.`);
  }
}

export const ifc = {
  /**
   * Check the IFC file an export of the whole model would write against a buildingSMART IDS 1.0 document, given as
   * its XML text (a script can't open files). It runs the same writer as documents.exportModel(ctx, { format: "ifc" })
   * on the model as this script has it now, reads the file back and checks it. Writes no file and makes no edit.
   * Needs reads: { all: true }. Checks one IFC4X3_ADD2 specification with rooted-entity applicability (including
   * numeric `minOccurs`/`maxOccurs` cardinality and optional `predefinedType`, `attribute`, `property`, `classification`,
   * `material`, or `partOf` filters) and requirements (`Name` attribute, text property of `IFCLABEL`/`IFCIDENTIFIER`/`IFCTEXT`,
   * `classification`, `material`, and `partOf`) with `required`, `optional`, or `prohibited` cardinality. Supports both
   * `<simpleValue>` literals and XSD `<xs:restriction>` facets (`enumeration`, anchored `pattern`, `minInclusive`,
   * `maxInclusive`, `minExclusive`, `maxExclusive`, `length`, `minLength`, `maxLength`). Unsupported XSD facets,
   * unsafe/invalid patterns, and any value it can't pin down are `not_checked` with the reason, never a pass. The file
   * is written once and reused for further checks until the script edits the model.
   */
  checkIds(ctx: ScriptContext, ids: string, options: IfcCheckIdsOptions = {}): IfcIdsCheckRead {
    if (typeof ids !== "string" || !ids.trim()) throw new ScriptRunError("ifc.checkIds needs the IDS document's XML text: ifc.checkIds(ctx, idsXml).");
    assertKnownOptions(options, CHECK_IDS_KEYS, "ifc.checkIds");
    if (options.against !== undefined && options.against !== "export") throw new ScriptRunError('ifc.checkIds checks the IFC export only: leave out against, or set it to "export".');
    const notChecked = (reason: string, ifcSchema: string | null = null): IfcIdsCheckRead => ({ status: "not_checked", against: "export", ifcSchema, reason, specs: [] });
    return onCompleteWorking(ctx, "ifc.checkIds", (model) => {
      const slice = sliceOf(ctx);
      if (slice?.exportMeshLimit) return notChecked("The model's imported meshes exceed this script runner's memory allowance for an export. Export the file from the host and check it there.");
      const input = {
        model,
        project: { id: slice?.exportProjectId ?? (model.modelId || "model"), name: model.modelId || "Building Model" },
        // The writer never reads a clock, and no GlobalId depends on the stamp.
        timeStamp: "1970-01-01T00:00:00.000Z",
        scope: { kind: "model" as const },
      };
      // An IDS this step can't read is answered before anything is written.
      const rule = prepareIdsCheck(ids, { findingsLimit: IDS_FAILURES_LISTED });
      if ("status" in rule) return notChecked(`${rule.reason} (${rule.code})`);
      const cached = IDS_EXPORTS.get(ctx);
      let read = cached?.model === model && cached.projectId === input.project.id ? cached : undefined;
      if (!read) {
        let written: { readonly bytes: Uint8Array; readonly globalIds: Readonly<Record<string, unknown>> };
        try {
          // A withheld surface file would change the file; the report refuses that in words.
          if (slice?.exportUnavailableSurfaces?.length) exportReportOf("ifc", input, slice.exportUnavailableSurfaces);
          written = withModelStatePacks(model, () => {
            const writer = exportTargets().find((d) => d.id === "ifc");
            if (!writer) throw new ExportTargetError("This host has no IFC writer, so there is no file to check.");
            // The same outside-reader projection the host's export applies.
            const projected = projectModelForExport(model);
            const out: { readonly bytes: Uint8Array; readonly report?: unknown } = writer.write(projected === model ? input : { ...input, model: projected });
            const report = out.report;
            const guids = report && typeof report === "object" && "globalIds" in report && report.globalIds && typeof report.globalIds === "object" ? report.globalIds as Readonly<Record<string, unknown>> : {};
            return { bytes: out.bytes, globalIds: guids };
          });
        } catch (err) {
          if (err instanceof ExportTargetError) return notChecked(err.message);
          throw err;
        }
        const elementOfGuid = new Map<string, string>();
        for (const [elementId, guid] of Object.entries(written.globalIds)) if (typeof guid === "string") elementOfGuid.set(guid, elementId);
        read = { model, projectId: input.project.id, file: readIfcForIds(written.bytes, { maxIfcBytes: IDS_EXPORT_MAX_BYTES }), elementOfGuid };
        IDS_EXPORTS.set(ctx, read);
      }
      const { file, elementOfGuid } = read;
      if ("status" in file) return notChecked(`${file.reason} (${file.code})`);
      const result = rule.check(file);
      if (result.status === "not-checked") return notChecked(`${result.reason} (${result.code})`);
      const specReason = result.reason === "no-required-objects"
        ? "The IDS requires at least one applicable element and the file has none."
        : result.reason === "too-few-objects"
          ? `The IDS requires at least ${result.rule.minOccurs} applicable elements and the file has ${result.checked}.`
          : result.reason === "too-many-objects"
            ? `The IDS allows at most ${result.rule.maxOccurs} applicable elements and the file has ${result.checked}.`
            : result.reason === "prohibited-objects"
              ? `The IDS prohibits applicable elements (maxOccurs=0) and the file has ${result.checked}.`
              : null;
      return {
        status: result.status,
        against: "export",
        ifcSchema: result.ifcSchema,
        reason: specReason,
        specs: [{
          name: result.rule.name,
          identifier: result.rule.identifier ?? null,
          status: result.status,
          rule: result.rule,
          applicable: result.checked,
          passed: result.passed,
          failedCount: result.failed,
          failed: result.findings.map((f) => ({ globalId: f.globalId, elementId: elementOfGuid.get(f.globalId) ?? null, reason: f.reason })),
        }],
      };
    }, "ifc.checkIds checks the file an IFC export of the whole model writes: set reads: { all: true } and run the script again.");
  },

  /**
   * What an IFC export of the whole model would write: its schema, counts, entities by name, what it leaves out and
   * why, which IFC classes carry their own property and quantity sets, which elements it approximates and how, and
   * the writer's warnings and notes. Pass `{ include4d: true }` to include 4D construction work schedules, and
   * `{ schema: "IFC4" }` (optionally with `include4d: true`) to preflight the bounded IFC4 Reference-View profile.
   * It runs the same writer as documents.exportModel(ctx, { format: "ifc" }) on the model as this script has it now
   * (its own edits included), drops the file and keeps the report. Writes no file and makes no edit. Needs
   * reads: { all: true }. It walks the whole model like an export does, so call it once and keep the result.
   */
  exportReport(ctx: ScriptContext, options?: IfcExportReportOptions): IfcExportReportRead {
    if (options !== undefined) assertKnownOptions(options, IFC_EXPORT_REPORT_OPTIONS, "ifc.exportReport");
    return onCompleteWorking(ctx, "ifc.exportReport", (model) => {
      const schema = options?.schema;
      if (schema !== undefined && schema !== "IFC4" && schema !== "IFC4X3_ADD2") {
        throw new ScriptRunError('ifc.exportReport: schema must be "IFC4" or "IFC4X3_ADD2".');
      }
      if (options?.include4d !== undefined && typeof options.include4d !== "boolean") {
        throw new ScriptRunError("ifc.exportReport: include4d must be true or false.");
      }
      const slice = sliceOf(ctx);
      if (slice?.exportMeshLimit) throw new ScriptRunError("The model's imported meshes exceed this script runner's memory allowance for an accurate report. Read the host's IFC export report instead.");
      const writer = exportTargets().find((d) => d.id === "ifc");
      if (!writer?.report) throw new ScriptRunError('ifc.exportReport: this host has no IFC writer that can report what it would write. documents.exportModel(ctx, { format: "ifc" }) still asks the host for the file.');
      const exportOptions: Record<string, unknown> = {};
      if (schema !== undefined) exportOptions.schema = schema;
      if (options?.include4d === true) exportOptions.include4d = true;
      let row;
      try {
        row = exportReportOf("ifc", {
          model,
          project: { id: slice?.exportProjectId ?? (model.modelId || "model"), name: model.modelId || "Building Model" },
          // A report has no file, so no time stamp is written; writers never read a clock.
          timeStamp: "1970-01-01T00:00:00.000Z",
          scope: { kind: "model" },
          ...(Object.keys(exportOptions).length > 0 ? { options: exportOptions } : {}),
        }, slice?.exportUnavailableSurfaces);
      } catch (err) {
        if (err instanceof ExportTargetError) throw new ScriptRunError(`ifc.exportReport: ${err.message}`);
        throw err;
      }
      return {
        revision: row.revision,
        schema: row.schema ?? "",
        summary: row.summary,
        counts: row.counts,
        byEntity: row.byEntity ?? {},
        skipped: row.skipped ?? [],
        coverage: row.coverage ?? {},
        warnings: row.warnings,
        notes: row.notes ?? [],
        approximated: (row.approximated ?? []).map((a) => ({ elementId: a.elementId, ifcClass: a.entity, kind: a.kind, why: a.why })),
      };
    }, "ifc.exportReport reads the whole model, as an IFC export writes it: set reads: { all: true } and run the script again.");
  },


  /**
   * What the person chose at import for an element where its IFC file was unclear; or, with no id, every element
   * this script reads that came in by such a choice. Choosing happens in the app's import (Propose changes), never
   * in a script. Reads the model only.
   */
  importChoices(ctx: ScriptContext, elementId?: string): readonly IfcImportChoicesRead[] {
    const read = (el: BimElement): IfcImportChoicesRead => {
      const provenance = "provenance" in el ? el.provenance : undefined;
      const globalId = provenance?.ifcGlobalId;
      return { elementId: el.id, ifcGlobalId: typeof globalId === "string" ? globalId : null, choices: provenance?.importChoices?.map((choice) => ({ ...choice })) ?? [] };
    };
    if (elementId !== undefined) return [read(elementOf(ctx, "ifc.importChoices", elementId))];
    return onWorking(ctx, "ifc.importChoices", (model) => readonlyElementValues(model.elements)
      .filter((el) => !("deleted" in el && el.deleted) && "provenance" in el && el.provenance?.importChoices?.length)
      .map(read)
      .sort((a, b) => a.elementId.localeCompare(b.elementId)));
  },

  /** Every property and quantity set the element kept from its IFC file; none for an element drawn here. Reads the model only. */
  keptSets(ctx: ScriptContext, elementId: string): IfcKeptSetsRead {
    const el = elementOf(ctx, "ifc.keptSets", elementId);
    const sets = onWorking(ctx, "ifc.keptSets", (model) => keptSetsOf(el, model.elements));
    const globalId = "provenance" in el ? el.provenance?.ifcGlobalId : undefined;
    const current = sets.length > 0 && onWorking(ctx, "ifc.keptSets", (model) => keptQuantitiesHold(el, model.elements));
    return { elementId, ifcGlobalId: typeof globalId === "string" ? globalId : null, quantitiesCurrent: current, flowWarning: keptFlowWarning(el), sets };
  },

  /** One kept property or quantity by set and name, as the file wrote it, or null when the element kept none of that name. Reads the model only. */
  keptValue(ctx: ScriptContext, elementId: string, set: string, name: string): IfcKeptValue | null {
    if (typeof set !== "string" || typeof name !== "string") throw new ScriptRunError("ifc.keptValue needs a set name and a property name: ifc.keptValue(ctx, id, \"Pset_WallCommon\", \"FireRating\").");
    const el = elementOf(ctx, "ifc.keptValue", elementId);
    return keptProperty(onWorking(ctx, "ifc.keptValue", (model) => keptSetsOf(el, model.elements)), set, name)?.value ?? null;
  },

  /**
   * The mesh file a part (or part type) takes its shape from, when it came in from an IFC file as a free-form mesh:
   * its digest, counts, box, volume and area, and whether it is loaded here. Null for any other element. Reads the
   * model only.
   */
  mesh(ctx: ScriptContext, elementId: string): IfcMeshRead | null {
    const el = elementOf(ctx, "ifc.mesh", elementId);
    return onWorking(ctx, "ifc.mesh", (model) => {
      const type = el.kind === "part_type" ? el : el.kind === "part" ? model.elements[el.typeId] : undefined;
      if (!type || type.kind !== "part_type") return null;
      const body = meshFileBodyOf(type.definition);
      if (!body) return null;
      const info = meshFileInfoOf(model.elements[body.fileId]);
      if (!info || info.digest !== body.contentHash) return null;
      return {
        elementId, typeId: type.id, fileId: body.fileId, digest: info.digest, format: info.format, bytes: info.bytes,
        vertices: info.vertices, triangles: info.triangles, unit: info.unit, bounds: info.bounds,
        volumeMm3: info.volumeMm3, areaMm2: info.areaMm2, loaded: meshFileBodies.has(model.modelId, info.digest), shapeEditable: false,
      };
    });
  },

  /**
   * The holes in a wall or a slab, each with where it came from: a wall's doors, windows and openings (an imported
   * opening nothing fills is a plain `opening` with the GlobalId of the file's opening element), each hole along the
   * wall and above its base; a slab's holes as corners in plan. Reads the model only.
   */
  holes(ctx: ScriptContext, hostId: string): IfcHolesRead {
    const el = elementOf(ctx, "ifc.holes", hostId);
    const r = (n: number) => Math.round(n * 10) / 10;
    if (el.kind === "slab") {
      const rings = el.placement?.kind === "area" ? el.placement.holes ?? [] : [];
      return { hostId, kind: "slab", ifcGlobalId: globalIdOf(el), holes: rings.map((ring) => ({ corners: ring.map((q) => ({ x: q.x, y: q.y })), areaM2: Math.round(Math.abs(ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length] ?? p; return sum + p.x * q.y - q.x * p.y; }, 0) / 2) / 1e4) / 100 })) };
    }
    if (el.kind !== "wall") throw new ScriptRunError(`ifc.holes reads a wall or a slab; ${hostId} is a ${el.kind}.`);
    const slice = sliceOf(ctx);
    if (slice && !sliceHoldsAll(slice, "opening")) {
      throw new ScriptReadError('To list all openings in a wall with ifc.holes, include "opening" in reads.kinds or set reads.all to true.');
    }
    return onWorking(ctx, "ifc.holes", (model) => {
      const voids = hostVoidsOf(model.elements, hostId);
      const holes = hostedOpenings(model.elements, asElementId(hostId)).flatMap((o): IfcHole[] => {
        const profile = voids.find((v) => v.elementId === o.id)?.profile;
        if (!profile || o.kind !== "opening") return [];
        const xs = profile.map((q) => q.x), ys = profile.map((q) => q.y);
        return [{ elementId: o.id, openingType: o.openingType, ifcGlobalId: globalIdOf(o), from: r(Math.min(...xs)), to: r(Math.max(...xs)), bottom: r(Math.min(...ys)), top: r(Math.max(...ys)) }];
      });
      return { hostId, kind: "wall", ifcGlobalId: globalIdOf(el), holes: holes.sort((a, b) => (a.from ?? 0) - (b.from ?? 0)) };
    });
  },

  /**
   * The fittings on a pipe or duct run: the ones at its start and end (an elbow, transition or cap) and the branches
   * on it (a tap, tee or wye), each with its kind, its GlobalId when it came from an IFC file, where it is, and a
   * branch's place along the run and across the face it leaves through. Include `run_fitting` in `reads.kinds`.
   * Reads the model only.
   */
  fittings(ctx: ScriptContext, runId: string): IfcRunFittingsRead {
    const run = elementOf(ctx, "ifc.fittings", runId);
    if (run.kind !== "run_segment") throw new ScriptRunError(`ifc.fittings reads a pipe or duct run; ${runId} is a ${run.kind}.`);
    const slice = sliceOf(ctx);
    if (slice && !sliceHoldsAll(slice, "run_fitting")) {
      throw new ScriptReadError('To list the fittings on a run with ifc.fittings, include "run_fitting" in reads.kinds or set reads.all to true.');
    }
    return onWorking(ctx, "ifc.fittings", (model) => readRunFittings(model, run));
  },

  /**
   * How an IFC export writes a fitting's insulation: a closed shell around a smooth radius duct elbow, or around a
   * conical tap that seats on a flat face of a bare rectangular trunk; otherwise its thickness and material with no
   * shape, and `reason` says why in the words the export's warning for that fitting ends with. With no id, every
   * insulated fitting this script reads, by id; a bare fitting (no wrap or liner) reads as an empty list. Include
   * `run_fitting` and `run_segment` in `reads.kinds`: a fitting's shell depends on the runs it joins. Reads the model only.
   */
  fittingInsulation(ctx: ScriptContext, fittingId?: string): readonly IfcFittingInsulationRead[] {
    const slice = sliceOf(ctx);
    if (slice && !(sliceHoldsAll(slice, "run_fitting") && sliceHoldsAll(slice, "run_segment"))) {
      throw new ScriptReadError('To read fitting insulation with ifc.fittingInsulation, include "run_fitting" and "run_segment" in reads.kinds or set reads.all to true: a fitting\'s shell depends on the runs it joins.');
    }
    if (fittingId !== undefined) {
      const el = elementOf(ctx, "ifc.fittingInsulation", fittingId);
      if (el.kind !== "run_fitting") throw new ScriptRunError(`ifc.fittingInsulation reads a pipe or duct fitting; ${fittingId} is a ${el.kind}.`);
    }
    return onWorking(ctx, "ifc.fittingInsulation", (model) => (fittingId === undefined ? readonlyElementValues(model.elements) : [model.elements[fittingId]])
      .flatMap((el): IfcFittingInsulationRead[] => {
        if (el?.kind !== "run_fitting" || ("deleted" in el && el.deleted) || !el.insulation) return [];
        const shell = fittingInsulationShell(model.elements, el);
        if (!shell) return [];
        return [{
          elementId: el.id, fittingType: el.fittingType, family: el.family ?? null,
          insulation: { kind: el.insulation.kind, thicknessMm: el.insulation.thicknessMm },
          shell: shell.shape, reason: shell.reason,
        }];
      })
      .sort((a, b) => a.elementId.localeCompare(b.elementId)));
  },

  /**
   * A flex duct's centreline: its start, every sample along its curve and its end (mm, z from its level), its size,
   * its length along the curve, its GlobalId when it came from an IFC file, and what each end joins. An IFC export
   * writes these points as the flex's Axis beside its tube, and an import rebuilds the flex from them. Null for a rigid
   * run. Reads the model only.
   */
  flex(ctx: ScriptContext, runId: string): IfcFlexRead | null {
    const run = elementOf(ctx, "ifc.flex", runId);
    if (run.kind !== "run_segment") throw new ScriptRunError(`ifc.flex reads a duct run; ${runId} is a ${run.kind}.`);
    return readFlex(run);
  },

  /** Read a native rectangular profile's section and full axis in mm, including the part trimmed at a bend. */
  profileRun(ctx: ScriptContext, runId: string): IfcProfileRunRead | null {
    const run = elementOf(ctx, "ifc.profileRun", runId);
    if (run.kind !== "run_segment" || run.domain !== "profile" || run.size.shape !== "rect") return null;
    return {
      runId, ifcGlobalId: globalIdOf(run), systemId: run.systemId,
      widthMm: run.size.width, heightMm: run.size.height, openWallMm: run.size.openWallMm ?? null,
      start: { ...run.start }, end: { ...run.end },
    };
  },

  /**
   * Whether an element brought in from an IFC file kept what the file says of it: its IFC class (against the IFC
   * entity its landed class is registered to), its storey (only a level made from or synced to that storey carries
   * one), its distribution system (a run or fitting, against a system that came from the same file version) and a
   * plain flat slab's bottom and thickness. Each check is `preserved`, `changed`, `unread` or `not_carried`. `file`
   * holds what the file says, as the import report reads it; leave out what it doesn't say unambiguously. This
   * compares one record with values you state; it is not a whole-file fidelity check. Reads the model only.
   */
  importChecks(ctx: ScriptContext, elementId: string, file: IfcImportFileReads): IfcImportChecksRead {
    const el = elementOf(ctx, "ifc.importChecks", elementId);
    if (!file || typeof file !== "object" || Array.isArray(file)) throw new ScriptRunError("ifc.importChecks needs what the file says of the element, such as { entity: \"IfcWall\" }.");
    assertKnownOptions(file, IMPORT_READ_KEYS, "ifc.importChecks file");
    const text = (key: "entity" | "storeyId" | "storeyName" | "systemId") => {
      const v = file[key];
      if (v !== undefined && v !== null && typeof v !== "string") throw new ScriptRunError(`ifc.importChecks: file.${key} must be a string or null.`);
      return v ?? null;
    };
    const mm = (key: "slabBottomMm" | "slabThicknessMm") => {
      const v = file[key];
      if (v !== undefined && v !== null && (typeof v !== "number" || !Number.isFinite(v))) throw new ScriptRunError(`ifc.importChecks: file.${key} must be a number of mm or null.`);
      return v ?? null;
    };
    const reads = { entity: text("entity"), storeyId: text("storeyId"), storeyName: text("storeyName"), systemId: text("systemId"), slabBottomMm: mm("slabBottomMm"), slabThicknessMm: mm("slabThicknessMm") };
    const ifcGlobalId = globalIdOf(el);
    if (!ifcGlobalId) throw new ScriptRunError(`ifc.importChecks compares an element brought in from an IFC file; ${elementId} was drawn here.`);
    return onWorking(ctx, "ifc.importChecks", (model) => {
      // A record the slice left out would read as "not carried". Refuse instead of concluding.
      const slice = sliceOf(ctx);
      if (slice) {
        const source = importLevelSource(model.elements, el);
        if (source.kind === "missing-host" && !sliceHoldsAll(slice, "wall")) {
          throw new ScriptReadError(`To check the storey with ifc.importChecks, read the host wall ${source.hostId} too.`);
        }
        // A name is unique only if we can see every level. An explicit ID needs just that level.
        if (!sliceHoldsAll(slice, "level") && (source.kind !== "id" || model.elements[source.id]?.kind !== "level")) {
          throw new ScriptReadError('To check the storey with ifc.importChecks, set reads.levels to true and run without a level or zone filter.');
        }
      }
      const systemId = (el.kind === "run_segment" || el.kind === "run_fitting") ? el.systemId : undefined;
      if (systemId && !model.elements[systemId]) {
        throw new ScriptReadError(`To check the system with ifc.importChecks, read ${systemId} too (reads: { ids: ["${elementId}", "${systemId}"] }).`);
      }
      const value = (v: { readonly value: string | number | boolean } | null) => (v === null || typeof v.value === "boolean" ? null : v.value);
      const checks = (checkImportedObject(reads, el, model) ?? []).map((c): IfcImportCheck => ({
        field: c.field, label: c.label, status: c.outcome === "not-carried" ? "not_carried" : c.outcome,
        file: value(c.sourceValue), landed: value(c.branchValue), sourceField: c.sourceField,
      }));
      return { elementId, ifcGlobalId, checks };
    });
  },

  /**
   * Preview restoring a raised or lowered base on one plain imported wall (`field: "wall_base"`) or the top face of
   * one plain horizontal imported slab (`field: "slab_top"`), within the 1 m (1000 mm) review cap. Fails closed with
   * `status: "not_offered"` and a plain-word `reason` if the element is not imported, has hosted openings or parts,
   * wall cuts/recesses, slab holes/slopes/edge thickenings, surface bindings, unknown units, or needs a shift over
   * 1000 mm. Read-only: makes no edits. Pass a `"proposed"` preview to `ifc.applyPlacementRepair` to stage the single
   * native `set_element_placement` edit on the proposal branch.
   */
  previewPlacementRepair(ctx: ScriptContext, spec: IfcPlacementRepairSpec): IfcPlacementRepairPreview {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      throw new ScriptRunError('ifc.previewPlacementRepair needs { elementId, field: "wall_base" | "slab_top" }.');
    }
    assertKnownOptions(spec, PLACEMENT_REPAIR_KEYS, "ifc.previewPlacementRepair");
    if (typeof spec.elementId !== "string" || !spec.elementId) {
      throw new ScriptRunError("ifc.previewPlacementRepair: elementId must be a non-empty string.");
    }
    if (spec.field !== "wall_base" && spec.field !== "slab_top") {
      throw new ScriptRunError('ifc.previewPlacementRepair: field must be "wall_base" or "slab_top".');
    }
    if (spec.targetOffsetMm !== undefined && (typeof spec.targetOffsetMm !== "number" || !Number.isFinite(spec.targetOffsetMm))) {
      throw new ScriptRunError("ifc.previewPlacementRepair: targetOffsetMm must be a finite number in mm.");
    }
    if (spec.targetElevationMm !== undefined && (typeof spec.targetElevationMm !== "number" || !Number.isFinite(spec.targetElevationMm))) {
      throw new ScriptRunError("ifc.previewPlacementRepair: targetElevationMm must be a finite number in mm.");
    }
    if (spec.maxDeltaMm !== undefined && (typeof spec.maxDeltaMm !== "number" || !Number.isFinite(spec.maxDeltaMm))) {
      throw new ScriptRunError("ifc.previewPlacementRepair: maxDeltaMm must be a finite number in mm.");
    }
    if (spec.unitsKnown !== undefined && typeof spec.unitsKnown !== "boolean") {
      throw new ScriptRunError("ifc.previewPlacementRepair: unitsKnown must be a boolean.");
    }
    assertRepairSliceReads(ctx, "ifc.previewPlacementRepair", spec.field);
    return onWorking(ctx, "ifc.previewPlacementRepair", (model) =>
      previewImportedPlacementRepair(model, spec.elementId, spec.field, {
        ...(spec.targetOffsetMm !== undefined ? { targetOffsetMm: spec.targetOffsetMm } : {}),
        ...(spec.targetElevationMm !== undefined ? { targetElevationMm: spec.targetElevationMm } : {}),
        ...(spec.maxDeltaMm !== undefined ? { maxDeltaMm: spec.maxDeltaMm } : {}),
        ...(spec.unitsKnown !== undefined ? { unitsKnown: spec.unitsKnown } : {}),
      }),
    );
  },

  /**
   * Stage the single native `set_element_placement` edit from a `"proposed"` `ifc.previewPlacementRepair` result on
   * the active/proposal branch. Verifies the preview's branch id, revision, element fingerprint, and safety guards
   * before editing; refuses if the preview was `not_offered`, if the branch moved, or if the element changed since
   * preview. Leaves Main and any linked IFC file untouched.
   */
  applyPlacementRepair(ctx: ScriptContext, preview: IfcPlacementRepairPreview): IfcPlacementRepairApplied {
    if (!preview || typeof preview !== "object" || Array.isArray(preview)) {
      throw new ScriptRunError("ifc.applyPlacementRepair needs a preview returned by ifc.previewPlacementRepair.");
    }
    if (preview.status !== "proposed") {
      const reason = typeof preview.reason === "string" && preview.reason ? preview.reason : "Repair was not offered.";
      throw new ScriptRunError(`Cannot apply placement repair: ${reason}`);
    }
    if (preview.field !== "wall_base" && preview.field !== "slab_top") {
      throw new ScriptRunError('ifc.applyPlacementRepair: preview.field must be "wall_base" or "slab_top".');
    }
    assertRepairSliceReads(ctx, "ifc.applyPlacementRepair", preview.field);
    const verified = onWorking(ctx, "ifc.applyPlacementRepair", (model) => verifyPlacementRepairPreview(model, preview));
    if (!verified.ok) {
      throw new ScriptRunError(`Cannot apply placement repair: ${verified.reason}`);
    }
    ctx.edit(preview.command);
    return {
      elementId: preview.elementId,
      field: preview.field,
      ifcGlobalId: preview.ifcGlobalId,
      levelId: preview.levelId,
      levelName: preview.levelName,
      fromOffsetMm: preview.currentOffsetMm,
      toOffsetMm: preview.targetOffsetMm,
      fromElevationMm: preview.currentElevationMm,
      toElevationMm: preview.targetElevationMm,
      deltaMm: preview.deltaMm,
      summary: preview.summary,
    };
  },

  /** A room's floor offset from its level and its stated height: the body an IFC export writes for it. Reads the model only. */
  roomBody(ctx: ScriptContext, roomId: string): IfcRoomBodyRead {
    const el = elementOf(ctx, "ifc.roomBody", roomId);
    if (el.kind !== "room") throw new ScriptRunError(`ifc.roomBody reads a room; ${roomId} is a ${el.kind}.`);
    const body = roomBody(el);
    return { roomId, floorOffsetMm: body.floorOffsetMm, heightMm: body.heightMm };
  },

  /**
   * 1-for-1 linked IFC -> native part converter: reads elements from linked IFC models, places matching native parts
   * at the exact linked coordinates and rotation (or snapped perpendicular to the nearest linked IFC wall face when
   * `hostOnLinkedWall` is enabled), and records linked provenance (`linkId`, `globalId`, revision, snapshot) so
   * revision deltas are tracked automatically. Idempotent by default (`onExisting: "skip"`).
   */
  convertLinkedParts(ctx: ScriptContext, spec: ConvertLinkedPartsSpec): ConvertLinkedPartsResult {
    return convertLinkedPartsImpl(ctx, spec);
  },

  /**
   * Compares converted/copied native elements carrying linked IFC provenance against the currently loaded linked IFC
   * revision, flagging every element whose source moved, rotated, changed IFC class/type, changed geometry, or was
   * deleted. Reads the model and linked sources only.
   */
  linkedCopyDeltas(ctx: ScriptContext, options: LinkedCopyDeltasOptions = {}): LinkedCopyDeltasRead {
    return linkedCopyDeltasImpl(ctx, options);
  },

  /**
   * Updates converted native parts to match a newer linked IFC revision (moving, rotating, re-hosting on moved linked
   * walls, and refreshing provenance stamps) or acknowledges changes while keeping native placements (`action: "keep"`).
   * Deleted linked sources are reported without deleting native parts unless `deleteRemoved: true`.
   */
  syncLinkedParts(ctx: ScriptContext, spec: SyncLinkedPartsSpec = {}): SyncLinkedPartsResult {
    return syncLinkedPartsImpl(ctx, spec);
  },

  /**
   * The IFC files this model was imported from: each file's name, digest and schema, where the link sat, the level each
   * storey went on, and how many of its objects are still here. Imports from before MutinyBIM kept this aren't listed.
   * Reads the model only.
   */
  imports(ctx: ScriptContext): readonly IfcImportRead[] {
    const slice = sliceOf(ctx);
    if (slice && !sliceHoldsAll(slice, IFC_IMPORT_KIND)) {
      throw new ScriptReadError(`To list the model's IFC imports with ifc.imports, include "${IFC_IMPORT_KIND}" in reads.kinds or set reads.all to true. Set reads.levels to true as well for the names of the levels; without it their state is "not read".`);
    }
    const levelsRead = !slice || sliceHoldsAll(slice, "level");
    const whole = !slice || slice.complete || slice.reads.all === true;
    return onWorking(ctx, "ifc.imports", (model) => ifcImportSummaries(model.elements).map((i) => ({
      ...i,
      storeys: i.storeys?.map((s) => (s.state === "gone" && !levelsRead ? { ...s, state: "not read" as const } : s)) ?? null,
      objects: whole ? i.objects : null,
    })));
  },
};
