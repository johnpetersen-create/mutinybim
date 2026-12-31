import { z } from "zod";
/**
 * Pictures a sheet carries inside the model: a logo on a cover sheet, a
 * picture in a title block graphic slot. They are `data:` URIs (base64 PNG or JPEG),
 * so a script, the isolated runner and every peer read the same bytes and a
 * print needs no workspace file and no network. A PDF embeds PNG and JPEG as
 * they are, so those are the only formats; an SVG would need a sanitiser and a
 * vector converter before it could print, and is refused in words.
 *
 * Every peer syncs these bytes with the record (and a title block's with each
 * sheet that uses it), so the caps are small: a picture larger than a logo
 * belongs in the project's workspace (the editor's Add picture), which a sheet
 * figure points at by its file id instead.
 */
import { jpegSize, pngSize } from "../picture-bytes";

/** Peers that store and draw pictures kept in the model (`data:` URIs on sheet figures and title block graphic slots). */
export const SHEET_INLINE_IMAGES_FEATURE = "documents:sheet_inline_images";

/** Max length of a picture's `data:` URI on a sheet figure (about 145 KB of PNG or JPEG bytes). */
export const SHEET_IMAGE_MAX_URI_CHARS = 200_000;

/** Max length of a picture's `data:` URI in a title block graphic slot (about 47 KB): the title block is copied onto every sheet that uses it. */
export const TITLE_BLOCK_IMAGE_MAX_URI_CHARS = 64_000;

/** Pictures one title block graphic slot holds. */
export const TITLE_BLOCK_SLOT_IMAGES_MAX = 4;

export type InlinePictureMime = "image/png" | "image/jpeg";

export interface InlinePicture {
  readonly mime: InlinePictureMime;
  /** Pixel size the file declares (PNG `IHDR`, JPEG start-of-frame). */
  readonly widthPx: number;
  readonly heightPx: number;
  /** Decoded bytes. */
  readonly bytes: number;
}

const DATA_URI_RE = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i;

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * A `data:` URI's picture: its format and pixel size, or why it can't go on a
 * sheet, in words. The declared type must match the bytes.
 */
export function readInlinePicture(uri: string, maxChars: number = SHEET_IMAGE_MAX_URI_CHARS): InlinePicture | { readonly problem: string } {
  if (typeof uri !== "string" || uri.length === 0) return { problem: "Give the picture as a data:image/png;base64,… or data:image/jpeg;base64,… URI." };
  if (uri.length > maxChars) {
    return { problem: `The picture is ${uri.length.toLocaleString("en-US")} characters as a data URI; the limit here is ${maxChars.toLocaleString("en-US")} (about ${Math.floor((maxChars * 3) / 4 / 1000)} KB). Make it smaller (a logo needs about 300 dpi at its printed size), or add a large picture to the project's workspace in the editor.` };
  }
  if (/^data:image\/svg\+xml/i.test(uri)) {
    return { problem: "SVG pictures can't go on a sheet yet: a printed PDF embeds PNG and JPEG only. Export the logo as a PNG (about 300 dpi at its printed size) and place that." };
  }
  const [, type, base64] = DATA_URI_RE.exec(uri) ?? [];
  if (type === undefined || base64 === undefined) {
    if (/^https?:\/\//i.test(uri) || uri.startsWith("/")) {
      return { problem: "A picture kept in the model is a data: URI (data:image/png;base64,…); a link would print only where that address can be reached. Read the file's bytes and pass them as a data URI." };
    }
    return { problem: "Give the picture as a data:image/png;base64,… or data:image/jpeg;base64,… URI." };
  }
  const declared = type.toLowerCase();
  if (declared !== "image/png" && declared !== "image/jpeg" && declared !== "image/jpg") {
    return { problem: `A sheet prints PNG and JPEG pictures; this one is ${declared}. Convert it to PNG.` };
  }
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(base64);
  } catch {
    return { problem: "The picture's base64 data is damaged; encode the file again." };
  }
  const png = pngSize(bytes);
  if (png) {
    if (declared !== "image/png") return { problem: `The picture says it is ${declared}, but its bytes are a PNG. Use data:image/png.` };
    return { mime: "image/png", widthPx: png.w, heightPx: png.h, bytes: bytes.length };
  }
  const jpeg = jpegSize(bytes);
  if (jpeg) {
    if (declared === "image/png") return { problem: "The picture says it is image/png, but its bytes are a JPEG. Use data:image/jpeg." };
    return { mime: "image/jpeg", widthPx: jpeg.w, heightPx: jpeg.h, bytes: bytes.length };
  }
  return { problem: `The picture's bytes are not a ${declared === "image/png" ? "PNG" : "JPEG"} file a sheet can print; encode the file again.` };
}

// Small, self-contained review evidence. Never fetch or embed a caller's URL.
// The byte budget is separate from the comment text and its 4000 character cap.
export const REVIEW_PICTURE_LIMIT = 160_000;
export const reviewPictureSchema = z.object({
  alt: z.string().trim().min(1).max(240),
  dataUrl: z.string().max(REVIEW_PICTURE_LIMIT).refine(uri => {
    if (!/^data:image\/(?:png|jpeg);base64,/.test(uri)) return false;
    const size = readInlinePicture(uri, REVIEW_PICTURE_LIMIT);
    return !("problem" in size) && size.widthPx > 0 && size.heightPx > 0 &&
      size.widthPx <= 4096 && size.heightPx <= 4096 && size.widthPx * size.heightPx <= 4_000_000;
  }, "Choose a smaller PNG or JPEG crop, up to 4 megapixels and 120 KB."),
}).strict();
export type ReviewPicture = z.infer<typeof reviewPictureSchema>;

/** Picture formats a sheet prints (embedded as they are in the PDF). */
export const SHEET_IMAGE_MIMES = ["image/png", "image/jpeg"] as const;

/** A project file or a small picture carried by the model. */
export const projectPictureSchema = z
  .object({
    /** Where the host keeps the picture: the host's workspace file id, a file path in standalone. Absent: the picture is `uri`. */
    fileId: z.string().trim().min(1).max(400).optional(),
    /**
     * The picture kept in the model (`inline-picture.ts`): a `data:image/png;base64,…` or
     * `data:image/jpeg;base64,…` URI of at most `SHEET_IMAGE_MAX_URI_CHARS`. A script places one
     * this way; it prints with no workspace file. Give `fileId` or `uri`, not both.
     */
    uri: z.string().min(1).max(SHEET_IMAGE_MAX_URI_CHARS).optional(),
    /** The name to display when a picture cannot be loaded. */
    name: z.string().trim().min(1).max(200),
    mime: z.enum(SHEET_IMAGE_MIMES),
  })
  .strict()
  .superRefine((image, ctx) => {
    if ((image.fileId === undefined) === (image.uri === undefined)) {
      ctx.addIssue({ code: "custom", message: "A picture needs its workspace file (fileId) or the picture itself (uri), not both." });
      return;
    }
    if (image.uri === undefined) return;
    const read = readInlinePicture(image.uri);
    if ("problem" in read) ctx.addIssue({ code: "custom", path: ["uri"], message: read.problem });
    else if (read.mime !== image.mime) ctx.addIssue({ code: "custom", path: ["mime"], message: `The picture is a ${read.mime === "image/png" ? "PNG" : "JPEG"}; set mime to ${read.mime}.` });
  });
