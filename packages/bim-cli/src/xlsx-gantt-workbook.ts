// SPDX-License-Identifier: Apache-2.0
// Shared XLSX reader moved to @permitzip/bim-sheets/xlsx-workbook so both CLI Gantt verification
// and exact-source evidence opening (CLI + browser) share one implementation.
export { formatXlsxCellValue, readXlsxCellRange, readXlsxGanttEvidence, type XlsxCellValue, type XlsxCitedCell, type XlsxRangeExcerpt } from "@permitzip/bim-sheets/xlsx-workbook";
