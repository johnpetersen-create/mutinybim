// SPDX-License-Identifier: Apache-2.0
/** Match the editor's page evidence limit, even for files uploaded through the larger Files dropzone. */
export const pdfLimit = 32 * 1024 ** 2;
export function canOpenPdf(category: string, name: string, sizeBytes: number) {
  return category === "drawing" && /\.pdf$/i.test(name) && sizeBytes > 0 && sizeBytes <= pdfLimit;
}
