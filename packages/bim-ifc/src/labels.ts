import { $, str, type StepValue } from "./step";

/** Shared by the IFC4 architecture profile and the IFC4X3_ADD2 writer. */
export const IFC_LABEL_MAX = 255;

/** IfcLabel and IfcIdentifier (a Tag) hold up to 255 characters; the model's MARK_MAX_LENGTH is the same, so a mark is written whole. */
export function str255(s: string): StepValue {
  return s === "" ? $ : str(s.length > IFC_LABEL_MAX ? s.slice(0, IFC_LABEL_MAX) : s);
}
