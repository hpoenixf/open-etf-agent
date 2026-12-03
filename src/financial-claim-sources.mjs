import {createHash} from 'node:crypto';
import {loadProjectSources} from './project-sources.mjs';
import {validPdfCell} from './pdf-table-evidence.mjs';
import {verifyFinancialClaims} from './financial-claim-verification.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const fail = code => {throw Object.assign(new Error(code), {code});};
const positive = value => Number.isSafeInteger(value) && value > 0;
const selector = /^pdf:([a-f0-9]{64}):p([1-9]\d*):t([1-9]\d*):r([1-9]\d*):c([1-9]\d*)$/;

// Reuse the existing content-addressed importer/reader. Opening a verification
// never parses a PDF, follows a URL, creates a source, or invokes an Agent.
export async function openFinancialClaimSources({projectDir, manifestSha256, signal} = {}) {
  const loaded = await loadProjectSources({projectDir, manifestSha256, signal});
  const snapshot = loaded.pdfSnapshot;
  if (!snapshot) fail('FINANCIAL_PDF_SOURCE_REQUIRED');
  const snapshotSha256 = loaded.manifest.pdfBinding.snapshotSha256;
  const originalSha256 = snapshot.originalSha256;
  const reference = (page, table, row, column) => `pdf:${originalSha256}:p${page}:t${table}:r${row}:c${column}`;
  function resolveCell(ref, {signal: readSignal} = {}) {
    signal?.throwIfAborted(); readSignal?.throwIfAborted();
    const match = typeof ref === 'string' && selector.exec(ref);
    if (!match || match[1] !== originalSha256) return null;
    const [page, table, row, column] = match.slice(2).map(Number);
    if (![page, table, row, column].every(positive)) return null;
    const selected = snapshot.tables?.[page - 1]?.[table - 1], dataRow = selected?.rows[row - 1], value = dataRow?.cells[column - 1];
    if (!value) return null;
    const cell = {schemaVersion: 'pdf-table-cell@1', table, row, column, caption: selected.caption,
      rowLabel: dataRow.label, header: selected.headers[column - 1], unit: selected.unit, at: [...value.at]};
    if (!validPdfCell(cell)) fail('FINANCIAL_SOURCE_CELL_INVALID');
    return {schemaVersion: 'retained-financial-cell@1', ref, originalSha256, snapshotSha256,
      page, pageCount: snapshot.pages.length, pageSha256: hash(snapshot.pages[page - 1]),
      text: value.text, textSha256: hash(value.text), cell, synthetic: snapshot.synthetic, owner: 'project-source-manifest'};
  }
  function list({page, after, limit = 64} = {}) {
    if (page !== undefined && (!positive(page) || page > snapshot.pages.length) || !positive(limit) || limit > 128 ||
        after !== undefined && typeof after !== 'string') fail('FINANCIAL_SOURCE_LIST_INVALID');
    const refs = [];
    for (const [pi, tables] of (snapshot.tables ?? []).entries()) {
      if (page !== undefined && pi + 1 !== page) continue;
      for (const [ti, table] of tables.entries()) for (const [ri, row] of table.rows.entries()) for (const ci of row.cells.keys()) refs.push(reference(pi + 1, ti + 1, ri + 1, ci + 1));
    }
    const start = after === undefined ? 0 : refs.indexOf(after) + 1;
    if (after !== undefined && start === 0) fail('FINANCIAL_SOURCE_CURSOR_INVALID');
    const chosen = refs.slice(start, start + limit);
    return {schemaVersion: 'financial-cell-inventory@1', manifestSha256, originalSha256, snapshotSha256,
      pageCount: snapshot.pages.length, tablesAvailable: refs.length > 0, total: refs.length,
      items: chosen.map(ref => resolveCell(ref)), next: start + chosen.length < refs.length ? chosen.at(-1) : null};
  }
  return Object.freeze({manifestSha256, originalSha256, snapshotSha256, resolveCell, list});
}

export async function verifyProjectFinancialClaims({projectDir, manifestSha256, claims, displayPlaces, signal} = {}) {
  const sources = await openFinancialClaimSources({projectDir, manifestSha256, signal});
  const result = await verifyFinancialClaims({claims, resolveCell: sources.resolveCell, displayPlaces, signal});
  const {verificationSha256: _previousHash, ...body} = result;
  const scoped = {...body, sourceScope: {kind: 'project-source-manifest', manifestSha256,
    originalSha256: sources.originalSha256, snapshotSha256: sources.snapshotSha256}};
  return {...scoped, verificationSha256: hash(JSON.stringify(scoped))};
}

// The caller supplies the existing linked-PDF owner's resolveCell function,
// already scoped to a current admitted run/call. It reopens retained receipts.
// No independent file lookup, copied model value, or new source grant is added.
export function linkedPdfFinancialResolver({resolveCell, callId} = {}) {
  if (typeof resolveCell !== 'function' || typeof callId !== 'string' || !callId) fail('FINANCIAL_SOURCE_OWNER_REQUIRED');
  return async (ref, {signal} = {}) => {
    signal?.throwIfAborted();
    const canonical = typeof ref === 'string' && ref.startsWith('web-pdf-cell:') ? 'PDF:' + ref : ref;
    if (typeof canonical !== 'string' || !/^PDF:web-pdf-cell:sha256:[a-f0-9]{64}$/.test(canonical)) return null;
    const value = await resolveCell(canonical, callId);
    signal?.throwIfAborted();
    if (value?.kind !== 'web-pdf-original-cell@1' || 'PDF:' + value.sourceRef !== canonical || !validPdfCell(value.cell)) return null;
    return {schemaVersion: 'retained-financial-cell@1', ref, originalSha256: value.originalSha256,
      snapshotSha256: null, page: value.page, pageCount: value.pages, pageSha256: null,
      text: value.text, textSha256: value.sha256, cell: structuredClone(value.cell),
      synthetic: false, owner: 'linked-pdf-owner', url: value.url};
  };
}
