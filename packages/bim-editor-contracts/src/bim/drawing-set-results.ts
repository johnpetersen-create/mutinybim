import { z } from "zod";
import type { RecordSetManifest, RecordSetSigningMode, RecordSetSource, SheetRevision, SignatureEnvelopeJson } from "@permitzip/bim-kernel";
import type { PrintComparison, SetPrintRecord } from "@permitzip/bim-sheets";
import type { AgentEditResult } from "@permitzip/bim-sync";
import type { FiledInProject } from "./filed-in-project";

/**
 * What printing and issuing a drawing set answers, as the Views & Sheets
 * dialogs and the agent read it. The work itself (the model server, storage,
 * the Workspace) is in `./drawing-set`, server side.
 */

export interface SetSheetPage {
  readonly number: string;
  readonly title: string;
  readonly page: number;
}

export type PrintSetResult =
  | {
      readonly status: "printed";
      readonly revision: number;
      readonly sheets: readonly SetSheetPage[];
      readonly sha256: string;
      readonly bytes: number;
      readonly downloadUrl: string;
      readonly expiresInSeconds: number;
      readonly titleBlockNote?: string;
      /** Linked backgrounds that couldn't be cut (the pages still print without them). */
      readonly backgroundsMissing: readonly string[];
      /** Viewports off a sheet's drawing area and labels the PDF font printed differently (`1⅜"` as `1-3/8"`). */
      readonly printNotes: readonly string[];
    }
  | { readonly status: "refused"; readonly message: string };

export interface IssueRecordSetOptions {
  readonly source: RecordSetSource;
  /** Default: `ml-dsa-87` (CNSA 2.0). `es384+ml-dsa-87` uses the documented CNSA 1.0 interim fallback paired with a server-side ML-DSA-87 counter-signature. */
  readonly signingMode?: RecordSetSigningMode;
}

export type IssueSetPurpose = "standard" | "decision" | "record";

export interface IssueSetInput {
  readonly name: string;
  readonly expectedRevision: number;
  readonly sheets?: readonly string[];
  readonly addRevision?: SheetRevision;
  /** Issue although sheets draw differently than in the last set print (the caller has checked them). */
  readonly acceptChangesSincePrint?: boolean;
  /** `"standard"` (default), `"decision"` ("Issued for decision", e.g. site summary go/no-go), or `"record"` (as-built record set signed on the host with ML-DSA-87). */
  readonly purpose?: IssueSetPurpose;
  /** Required when `purpose === "record"`: source provenance (`as_built` copy or named saved version) and signing mode. */
  readonly recordSet?: IssueRecordSetOptions;
}

export interface IssueSourceInfo {
  readonly lineageRole: string | null;
  readonly lineageName: string | null;
  readonly isAsBuilt: boolean;
  readonly savedVersions: ReadonlyArray<{ readonly name: string; readonly revision: number }>;
}

export type IssueCheckResult =
  | { readonly status: "refused"; readonly message: string }
  | {
      readonly status: "ready";
      /** The print check in words (matching, or which sheets differ). */
      readonly message: string;
      readonly revision: number;
      readonly comparison: PrintComparison;
      readonly sheets: readonly IssueSheetSummary[];
      readonly nextRevision: string;
      /** Host-resolved copy provenance (as-built role and saved versions), used for record-set checks. */
      readonly sourceInfo?: IssueSourceInfo;
      /** Whether this host can sign an issued record set for the signed-in person (never true for agents). */
      readonly recordSetSigningAvailable?: boolean;
    };

export interface IssueSheetSummary {
  readonly number: string;
  readonly title: string;
  readonly lastRevision: string | null;
}

export interface IssuedSheetFileLink {
  readonly sheetId: string;
  readonly number: string;
  readonly title: string;
  readonly file: string;
  readonly sha256: string;
  readonly sha512: string;
  readonly downloadUrl: string;
}

export interface IssuedRecordSetDeliverableRow {
  readonly phase: string;
  readonly discipline: string;
  readonly deliverable: string;
  readonly label: string;
  readonly sheetNumber: string | null;
  readonly status: "missing" | "waived" | "received" | "reviewed" | "signed";
  readonly signerName?: string;
  readonly alg?: string;
  readonly manifestDigest?: string;
}

export interface IssuedRecordSetReceipt {
  readonly manifest: RecordSetManifest;
  readonly signature: SignatureEnvelopeJson;
  readonly manifestDigest: string;
  readonly alg: string;
  readonly signingMode: RecordSetSigningMode;
  readonly signer: { readonly subject: string; readonly displayName?: string };
  readonly keyId: string;
  readonly signedAt: string;
  readonly manifestUrl: string;
  readonly signatureUrl: string;
  readonly verified: boolean;
  readonly deliverableRows: readonly IssuedRecordSetDeliverableRow[];
}

export type IssueSetResult =
  | { readonly status: "refused"; readonly message: string }
  | { readonly status: "not_saved"; readonly message: string; readonly edit: AgentEditResult }
  | { readonly status: "needs_print"; readonly message: string; readonly revision: number; readonly comparison: PrintComparison }
  | {
      readonly status: "issued" | "already_issued";
      readonly message: string;
      readonly issueId: string;
      readonly revision: number;
      readonly snapshotSha256: string;
      readonly pdfSha256: string;
      readonly sheets: ReadonlyArray<SetSheetPage & { readonly revision: string | null }>;
      readonly references: ReadonlyArray<{ readonly id: string; readonly views: readonly string[] }>;
      readonly downloadUrl: string;
      readonly manifestUrl: string;
      readonly filed: FiledInProject;
      readonly comparison: PrintComparison;
      readonly acceptedChangesSincePrint: boolean;
      /** Live blocks on the issued sheets whose text this issue froze. */
      readonly blocksFrozen: number;
      /** V10: each sheet's public Verify page (the link its QR code carries); empty when this path records none. */
      readonly verifyLinks: ReadonlyArray<{ readonly number: string; readonly url: string }>;
      /** Per-sheet PDFs stored with this issue (when retained by the host). */
      readonly sheetFiles?: readonly IssuedSheetFileLink[];
      /** `"decision"` when issued for decision (e.g. site summary), or `"record"` when issued and signed as an as-built record set. */
      readonly purpose?: IssueSetPurpose;
      /** Signed record-set manifest, envelope, digest, and verified deliverable-matrix rows. */
      readonly recordSet?: IssuedRecordSetReceipt;
    };

const recordSetSourceSummarySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("as_built") }),
  z.object({ kind: z.literal("version"), name: z.string() }),
]);

export const issueRecordSetSummarySchema = z.object({
  manifestDigest: z.string(),
  alg: z.string(),
  signingMode: z.enum(["ml-dsa-87", "es384+ml-dsa-87"]),
  signerName: z.string(),
  signedAt: z.string(),
  source: recordSetSourceSummarySchema,
  manifestFile: z.string(),
  signatureFile: z.string(),
  verified: z.boolean(),
});

export const issueSummarySchema = z.object({
  issueId: z.string(),
  name: z.string(),
  modelRevision: z.number(),
  issuedAt: z.string(),
  issuedBy: z.string(),
  issuedByName: z.string().optional(),
  pdfFile: z.string(),
  sheets: z.array(z.object({ number: z.string(), title: z.string(), revision: z.string().nullable() })),
  purpose: z.enum(["standard", "decision", "record"]).optional(),
  recordSet: issueRecordSetSummarySchema.optional(),
});
export type IssueSummary = z.infer<typeof issueSummarySchema>;

export interface SetHistory {
  readonly lastPrint: (Pick<SetPrintRecord, "modelRevision" | "printedAt" | "printedByName"> & { readonly sheets: readonly string[]; readonly downloadUrl: string }) | null;
  readonly issues: ReadonlyArray<
    IssueSummary & {
      readonly downloadUrl: string;
      readonly recordSetManifestUrl?: string;
      readonly recordSetSignatureUrl?: string;
    }
  >;
}
