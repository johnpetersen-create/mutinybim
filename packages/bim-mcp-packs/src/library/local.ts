import path from "node:path";
import { isObjectKey } from "@permitzip/bim-object-store/object-key";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import { diskObjectStore } from "@permitzip/bim-object-store/disk";
import { noAdoptedElectricalCode } from "../calc/local";
import type { CutSheetToolsHost, FirmLibraryAccess, FirmPartLibrary, FirmScheduleTemplatesSource, ReadCutSheetFile, ScheduleToolsHost, SignedInPerson } from "./capabilities";
import { CutSheetNotFound } from "./cut-sheet";
import { memoryFirmPartLibrary } from "./firm-parts";
import { memoryFirmScheduleTemplatesStore } from "./firm-schedule-templates";
import { builtinScheduleLibrary } from "./schedules";

/**
 * A local server's library: the built-in AEC + MEP libraries, firm schedule
 * templates and parts held in memory, cut sheets read from a folder. The
 * person running it is the firm, so they may read and write its library.
 */

/** Firm schedule templates in memory, one store for the server's life. */
export function localScheduleTemplates(): FirmScheduleTemplatesSource {
  const store = memoryFirmScheduleTemplatesStore();
  return async () => store;
}

/** The person running a local server may read and write their own firm library. */
export const localFirmLibraryAccess: FirmLibraryAccess = async () => ({ read: true, write: true });

/** The schedule tools' host for a local server. */
export function localScheduleToolsHost(overrides: Partial<ScheduleToolsHost> = {}): ScheduleToolsHost {
  return {
    projectAdoption: noAdoptedElectricalCode,
    scheduleTemplates: localScheduleTemplates(),
    firmLibraryAccess: localFirmLibraryAccess,
    library: () => builtinScheduleLibrary(),
    ...overrides,
  };
}

/** Prefer the project's PDF. Only a missing file falls back to the shared copy. */
export function localCutSheets(dir: string): ReadCutSheetFile {
  const store = diskObjectStore(dir, { rejectNonFileReads: true });
  return async (_extra, projectId, { fileId }) => {
    if (!fileId) throw new CutSheetNotFound("Put the PDF in the cut sheets folder and pass its file name as file_id.");
    if (!isObjectKey(fileId)) throw new CutSheetNotFound(`"${fileId}" isn't a file in the cut sheets folder.`);
    const fileName = path.basename(fileId);
    if (!/\.pdf$/i.test(fileId)) throw new CutSheetNotFound(`${fileName} isn't a PDF. Cut sheets are read from PDFs.`);
    const bytes = valueOrThrow(await store.getBytes(`${projectId}/${fileId}`)) ?? valueOrThrow(await store.getBytes(fileId));
    if (!bytes) throw new CutSheetNotFound(`No cut sheet "${fileId}" in the cut sheets folder.`);
    return { fileName, fileId, bytes };
  };
}

/** The person a local server records firm library saves against. */
export function localSignedInPerson(person = "local"): SignedInPerson {
  return async () => person;
}

/** The cut-sheet tools' host for a local server: PDFs from `dir`, firm parts in memory. */
export function localCutSheetToolsHost(dir: string, overrides: Partial<CutSheetToolsHost> & { readonly firmLibrary?: FirmPartLibrary } = {}): CutSheetToolsHost {
  const { firmLibrary, ...rest } = overrides;
  const library = firmLibrary ?? memoryFirmPartLibrary();
  return {
    readCutSheet: localCutSheets(dir),
    firmParts: async () => library,
    signedInPerson: localSignedInPerson(),
    ...rest,
  };
}
