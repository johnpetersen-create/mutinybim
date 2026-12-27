/**
 * `@permitzip/bim-cad`: Apache-2.0 CAD (DWG/DXF) and vector PDF reader/writer
 * for MutinyBIM.
 *
 * - Read binary DWG (AC1009–AC1032), ASCII/binary DXF, and vector PDFs into
 *   scaled `UnderlayVectorData` for 2D plan, vertical section/elevation,
 *   reference-plane, and 3D viewport overlays + model-vs-CAD alignment checks.
 * - Read a plan's walls and doors from those vectors (`readPlanFromVectors`):
 *   read only, nothing is placed in the model.
 * - Register deterministic `"dwg"` and `"dxf"` targets on `EXPORT_TARGET_POINT`
 *   supporting `"model"`, `"level"`, `"elements"`, `"view"`, and `"sheet"` scopes.
 */
export * from "./read-cad";
export * from "./read-pdf";
export * from "./export-cad";
export * from "./read-plan";
