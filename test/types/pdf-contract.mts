import {
  parsePdfBytes,
  normalizePdfSnapshot,
  type PdfSnapshot,
  openPdfInput
} from '../../src/pdf-input.mjs';
import { validPdfCell, validPdfTables } from '../../src/pdf-table-evidence.mjs';
declare const raw: unknown;
declare const store: Parameters<typeof openPdfInput>[0]['store'];
const doc: PdfSnapshot = normalizePdfSnapshot(raw);
if (doc.schemaVersion === 'pdf-input-snapshot@2') {
  const point: readonly [number, number] = doc.tables[0][0].rows[0].cells[0].at;
  void point;
}
const pdf = openPdfInput({ input: { snapshot: doc }, store });
const ref = await pdf.readCell({ page: 1, table: 1, row: 1, column: 1 });
if (validPdfCell(raw)) {
  const header: string = raw.header;
  void header;
}
if (validPdfTables(raw)) {
  const scale: string = raw[0].unit;
  void scale;
}
// @ts-expect-error The parser only receives owned bytes
await parsePdfBytes('example.pdf');
// @ts-expect-error A projected cell must identify a column
await pdf.readCell({ page: 1, row: 1, table: 1 });
// @ts-expect-error The snapshot page cannot be changed in place
doc.pages[0] = ref.text;
