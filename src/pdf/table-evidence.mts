// Bounded page-local observations for native financial tables. Work in the
// parser's top-left coordinates, not byte offsets or visual/OCR claims.
const rowTolerance = 0.1,
  columnTolerance = 0.36,
  maxTables = 4,
  maxRows = 16,
  maxColumns = 8;
type Fields = Record<string, unknown>;
export type PdfTextSpan = { x: number; y: number; w: number; text: string };
type PdfSpanRow = { y: number; items: PdfTextSpan[] };
type PdfPoint = readonly [number, number];
export type PdfTableRow = Readonly<{
  label: string;
  cells: readonly { text: string; at: PdfPoint }[];
}>;
export type PdfTable = Readonly<{
  caption: string;
  unit: string;
  headers: readonly string[];
  rows: readonly PdfTableRow[];
}>;
export type PdfCellLocation = { table: number; row: number; column: number };
export type PdfCell = PdfCellLocation & {
  schemaVersion: 'pdf-table-cell@1';
  caption: string;
  header: string;
  rowLabel: string;
  unit: string;
  at: PdfPoint;
};
const integer = (v: unknown): v is number => Number.isSafeInteger(v);
const list = (v: unknown): v is readonly unknown[] => Array.isArray(v);
const short = (v: unknown, n: number): v is string =>
  typeof v === 'string' &&
  v.trim() === v &&
  v.length > 0 &&
  v.length <= n &&
  !/[\x00-\x1f]/.test(v);
const keys = (v: unknown, s: string): v is Fields =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === s;
const position = (v: unknown): v is PdfPoint =>
  Array.isArray(v) && v.length === 2 && v.every((p) => Number.isFinite(p) && p >= 0 && p <= 1000);
const n = (v: number) => Math.round(v * 1000) / 1000;
const amount =
  /^(?:\((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?\)|[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?)$/;
const unitSuffix = /\((%|USD|EUR|GBP|CNY|bps|RMB million)\)$/i;
const heading = /[\p{L}][^\n]{1,100}\s*\((%|USD|EUR|GBP|CNY|bps)\)$/iu;
const unitMarker =
  /\b(?:USD|EUR|GBP|CNY|RMB|JPY|HKD|AUD|CAD|CHF|INR|SGD|KRW|MXN|NZD|NOK|SEK|ZAR|PCT|bps|thousands?|millions?|billions?|trillions?|dollars?|euros?|pounds?|cents?|basis points?)\b|%|[$€£¥]|(?:^|\s)[KMBT]$/i;
function canonicalUnit(value: string): string;
function canonicalUnit(value: string | undefined): string | undefined;
function canonicalUnit(value: string | undefined) {
  return value?.toLowerCase() === 'bps'
    ? 'bps'
    : value?.toLowerCase() === 'rmb million'
      ? 'RMB million'
      : value?.toUpperCase();
}
function headerUnit(text: string) {
  // Unrecognized labels that look like units/scales are not silently inherited.
  const suffix = text.match(/\(([^()]*)\)$/) ?? text.match(/(?:^|\s)(USD|EUR|GBP|CNY|bps|%)$/i);
  if (suffix) {
    if (unitMarker.test(text.slice(0, suffix.index).trim())) return null;
    return canonicalUnit(suffix[1]);
  }
  return unitMarker.test(text) ? null : undefined;
}
const label = (v: unknown): v is string => short(v, 100) && /\p{L}/u.test(v) && !amount.test(v);
function grouped(spans: readonly PdfTextSpan[]): PdfSpanRow[] {
  const rows: PdfSpanRow[] = [];
  for (const item of [...spans].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.at(-1);
    if (row && item.y - row.y <= rowTolerance) row.items.push(item);
    else rows.push({ y: item.y, items: [item] });
  }
  return rows.map((r) => ({ ...r, items: r.items.sort((a, b) => a.x - b.x) }));
}
// Common factsheet layout: a named vertical section shares one header
// row with its explicitly unit-labelled value column. Do not carry a header
// across a different section or infer units from adjacent panels.
function twoColumnSection(rows: PdfSpanRow[], i: number, header: PdfTextSpan): PdfTable | null {
  const siblings = rows[i].items;
  const title = siblings.filter((s) => s.x < header.x - 5 && label(s.text)).at(-1);
  if (
    !title ||
    siblings.some((s) => s.x > title.x && s.x < header.x) ||
    siblings.some((s) => s.x > header.x)
  )
    return null;
  const rowData: PdfTableRow[] = [];
  let priorY = rows[i].y,
    referenceX: number | undefined;
  for (const row of rows.slice(i + 1)) {
    const spans = row.items.filter((s) => s.x >= title.x - 0.35 && s.x <= header.x + 2.7);
    if (!spans.length) continue;
    if (row.y - priorY > 1.35 || spans.some((s) => heading.test(s.text))) break;
    const headings = spans.filter((s) => s.x <= title.x + 0.35 && label(s.text));
    const data = spans.filter((s) => s.x >= header.x - 0.36 && validPdfCellText(s.text));
    if (!data.length) {
      if (headings.length && spans.length > 1) return null;
      break;
    }
    if (
      headings.length !== 1 ||
      data.length !== 1 ||
      spans.length !== 2 ||
      rowData.length === maxRows ||
      rowData.some((r) => r.label === headings[0].text) ||
      (referenceX !== undefined && Math.abs(data[0].x - referenceX) > 0.39)
    )
      return null;
    referenceX ??= data[0].x;
    priorY = row.y;
    rowData.push({
      label: headings[0].text,
      cells: [{ text: data[0].text, at: [n(data[0].x), n(data[0].y)] }]
    });
  }
  return rowData.length >= 2
    ? {
        caption: title.text,
        unit: canonicalUnit(header.text.match(heading)![1]),
        headers: [header.text],
        rows: rowData
      }
    : null;
}
const provesUnit = (caption: string, headers: readonly string[], unit: unknown): unit is string => {
  if (typeof unit !== 'string') return false;
  const captionUnit = headerUnit(caption);
  const headerUnits = headers.map(headerUnit);
  if (
    (captionUnit !== undefined && captionUnit !== unit) ||
    headerUnits.some((value) => value !== undefined && value !== unit)
  )
    return false;
  return (
    canonicalUnit(caption.match(unitSuffix)?.[1]) === unit ||
    (headers.length === 1 && canonicalUnit(headers[0].match(unitSuffix)?.[1]) === unit)
  );
};
// A bounded, explicitly scaled income/financial table with stacked
// period/day/year header rows. Column identity comes from printed geometry,
// never from date sorting: quarterly and YTD columns can share a date.
const rowSpecificScale =
  /\b(?:EPS|per[\s-]+(?:share|unit)|yuan|renminbi|cents?)\b|每股|每单位|[（(]\s*(?:(?:人民币|港|美)?元|分|倍)\s*[）)]/iu;
function scaledPeriodTable(rows: PdfSpanRow[], i: number): PdfTable | null {
  const note = rows[i],
    groups = rows[i - 3],
    dates = rows[i - 2],
    years = rows[i - 1];
  if (
    note.items.length !== 1 ||
    !/^\(RMB in millions(?:, unless specified)?\)$/i.test(note.items[0].text) ||
    !groups ||
    [dates.y - groups.y, years.y - dates.y, note.y - years.y].some((gap) => gap > 1.35)
  )
    return null;
  const gs = groups.items,
    ds = dates.items,
    ys = years.items;
  const period = /^(Three|Six|Nine|Twelve) months ended$/i;
  const date =
    /^(?:[1-9]|[12]\d|3[01]) (?:January|February|March|April|May|June|July|August|September|October|November|December)$/;
  const width = (s: PdfTextSpan) => Number.isFinite(s.w) && s.w > 0 && s.w <= 100;
  if (
    gs.length < 1 ||
    gs.length > 3 ||
    !gs.every((s) => period.test(s.text) && width(s)) ||
    new Set(gs.map((s) => s.text.toLowerCase())).size !== gs.length ||
    ys.length < 2 ||
    ys.length > maxColumns ||
    ds.length !== ys.length ||
    !ys.every((s) => /^(?:19|20)\d\d$/.test(s.text) && width(s)) ||
    !ds.every((s) => date.test(s.text) && width(s))
  )
    return null;
  const anchors = ys.map((s) => s.x + s.w);
  if (anchors.some((x, k) => k > 0 && x - anchors[k - 1] < 2.6)) return null;
  const groupCounts = gs.map(() => 0),
    headers: string[] = [];
  for (const [k, y] of ys.entries()) {
    const d = ds[k],
      center = y.x + y.w / 2;
    if (Math.abs(d.x + d.w / 2 - center) > 1.1) return null;
    const seats = gs
      .map((g, j) => (center >= g.x - 0.25 && center <= g.x + g.w + 0.25 ? j : -1))
      .filter((j) => j >= 0);
    if (seats.length !== 1) return null;
    const j = seats[0];
    groupCounts[j]++;
    headers.push(gs[j].text + ' ' + d.text + ' ' + y.text);
  }
  if (groupCounts.some((count) => count === 0) || new Set(headers).size !== headers.length)
    return null;
  const first = rows[i + 1],
    title = rows
      .slice(Math.max(0, i - 6), i - 3)
      .flatMap((r) => r.items)
      .filter((s) => s.x < ys[0].x - 4 && label(s.text) && !unitMarker.test(s.text))
      .at(-1);
  if (!first || !title || first.y - note.y > 2 || title.x >= ys[0].x - 4) return null;
  let priorY = first.y,
    processed = 0;
  const data: PdfTableRow[] = [];
  for (const row of rows.slice(i + 1, i + maxRows + 2)) {
    const [name, ...values] = row.items;
    if (row.y - priorY > 1.35 || !values.length) break;
    if (
      ++processed > maxRows ||
      values.length !== ys.length ||
      !label(name.text) ||
      Math.abs(name.x - title.x) > 0.4 ||
      values.some((v, k) => !width(v) || Math.abs(v.x + v.w - anchors[k]) > 0.9)
    )
      return null;
    priorY = row.y;
    // Explicit percent rows are not currency. An ambiguous or mixed row
    // invalidates this candidate instead of shifting cells or inferring units.
    if (values.every((v) => /^[-+]?\d+(?:\.\d+)?%$/.test(v.text))) {
      if (!/unless specified/i.test(note.items[0].text)) return null;
      continue;
    }
    if (!values.every((v) => validPdfCellText(v.text))) return null;
    // A known row-specific unit is not equivalent to the table's currency scale.
    // Drop only clearly identified exceptions where the issuer permits them.
    if (rowSpecificScale.test(name.text)) {
      if (!/unless specified/i.test(note.items[0].text)) return null;
      continue;
    }
    if (unitMarker.test(name.text) || data.some((r) => r.label === name.text)) return null;
    data.push({
      label: name.text,
      cells: values.map((v) => ({ text: v.text, at: [n(v.x), n(v.y)] }))
    });
  }
  const table = {
    caption: title.text + ' (RMB million)',
    unit: 'RMB million',
    headers,
    rows: data
  };
  return validPdfTables([table]) ? table : null;
}
export function extractPdfTables(
  input: readonly PdfTextSpan[],
  { scaledPeriods = false } = {}
): PdfTable[] {
  if (!Array.isArray(input) || input.length > 2400) return [];
  const rows = grouped(input.filter((s) => short(s.text, 150) && position([s.x, s.y])));
  const tables: PdfTable[] = [];
  for (let i = 0; i < rows.length && tables.length < maxTables; i++) {
    const scaled = scaledPeriods ? scaledPeriodTable(rows, i) : null;
    if (scaled) tables.push(scaled);
    for (const caption of rows[i].items.filter((s) => heading.test(s.text))) {
      if (tables.length >= maxTables) break;
      const separate = twoColumnSection(rows, i, caption);
      if (separate && validPdfTables([separate])) {
        tables.push(separate);
        continue;
      }
      const unit = canonicalUnit(caption.text.match(heading)![1]);
      const right = Math.min(
        ...rows
          .slice(Math.max(0, i - 1), i + 2)
          .flatMap((r) => r.items)
          .filter((s) => s.x > caption.x + 5 && heading.test(s.text))
          .map((s) => s.x - 0.2),
        Infinity
      );
      const region = (r: PdfSpanRow) =>
        r.items.filter((s) => s.x >= caption.x - 0.35 && s.x < right);
      const head = rows[i + 1],
        first = rows[i + 2];
      if (!head || !first || head.y - caption.y > 1.6 || first.y - head.y > 1.35) continue;
      const start = region(first).filter((s) => label(s.text) && s.x < caption.x + 2.5);
      if (start.length !== 1) continue;
      const rawHeaders = region(head).filter((s) => s.x > start[0].x + 1.4);
      if (
        !rawHeaders.length ||
        rawHeaders.length > maxColumns ||
        new Set(rawHeaders.map((s) => s.text)).size !== rawHeaders.length ||
        rawHeaders.some((s, k) => !short(s.text, 50) || (k > 0 && s.x - rawHeaders[k - 1].x < 1.2))
      )
        continue;
      const rowData: PdfTableRow[] = [];
      let priorY = head.y,
        invalid = false;
      for (const row of rows.slice(i + 2, i + 3 + maxRows)) {
        const candidates = region(row);
        if (row.y - priorY > 1.35 || candidates.some((s) => heading.test(s.text))) break;
        const labels = candidates.filter((s) => s.x < rawHeaders[0].x - 0.6);
        const data = candidates.filter((s) => s.x >= rawHeaders[0].x - 0.6);
        // Prose can terminate a table. Partial numeric rows cannot silently
        // disappear: reject their region rather than shifting columns.
        if (!data.some((s) => amount.test(s.text))) break;
        if (
          labels.length !== 1 ||
          !label(labels[0].text) ||
          data.length !== rawHeaders.length ||
          rowData.some((r) => r.label === labels[0].text) ||
          rowData.length === maxRows ||
          data.some(
            (s, k) => !validPdfCellText(s.text) || Math.abs(s.x - rawHeaders[k].x) > columnTolerance
          )
        ) {
          invalid = true;
          break;
        }
        rowData.push({
          label: labels[0].text,
          cells: data.map((s) => ({ text: s.text, at: [n(s.x), n(s.y)] }))
        });
        priorY = row.y;
      }
      const candidate = {
        caption: caption.text,
        unit,
        headers: rawHeaders.map((s) => s.text),
        rows: rowData
      };
      if (!invalid && validPdfTables([candidate])) tables.push(candidate);
    }
  }
  // If two candidate descriptions reuse a physical cell, neither is
  // reliable enough to cite as a table. Original page text survives.
  const colliding = new Set<number>(),
    seen = new Map<string, number>();
  for (const [index, table] of tables.entries()) {
    for (const point of table.rows.flatMap((r) => r.cells.map((c) => c.at.join(',')))) {
      const prior = seen.get(point);
      if (prior !== undefined) {
        colliding.add(prior);
        colliding.add(index);
      } else seen.set(point, index);
    }
  }
  return tables.filter((_, i) => !colliding.has(i));
}
function validRow(value: unknown, columns: number): value is PdfTableRow {
  return (
    keys(value, 'cells,label') &&
    label(value.label) &&
    list(value.cells) &&
    value.cells.length === columns &&
    value.cells.every((c) => keys(c, 'at,text') && validPdfCellText(c.text) && position(c.at))
  );
}
export function validPdfTables(tables: unknown): tables is readonly PdfTable[] {
  if (!list(tables) || tables.length > maxTables) return false;
  const collisions = new Set<string>();
  return tables.every(
    (t) =>
      keys(t, 'caption,headers,rows,unit') &&
      short(t.caption, 115) &&
      list(t.headers) &&
      t.headers.length >= 1 &&
      t.headers.length <= maxColumns &&
      t.headers.every((h): h is string => short(h, 50)) &&
      provesUnit(t.caption, t.headers, t.unit) &&
      new Set(t.headers).size === t.headers.length &&
      list(t.rows) &&
      t.rows.length >= 2 &&
      t.rows.length <= maxRows &&
      validRows(t.rows, t.headers.length) &&
      new Set(t.rows.map((r) => r.label)).size === t.rows.length &&
      distinctGrid(t.rows) &&
      t.rows.every((r) =>
        r.cells.every((c) => {
          const id = c.at.join(',');
          if (collisions.has(id)) return false;
          collisions.add(id);
          return true;
        })
      )
  );
}
function validRows(values: readonly unknown[], columns: number): values is readonly PdfTableRow[] {
  return values.every((v) => validRow(v, columns));
}
function distinctGrid(rows: readonly PdfTableRow[]) {
  let lastY = -1;
  for (const row of rows) {
    const points = row.cells.map((c) => c.at),
      ys = points.map((p) => p[1]);
    if (
      points.some((p, i) => i > 0 && p[0] <= points[i - 1][0]) ||
      Math.min(...ys) <= lastY ||
      Math.max(...ys) - Math.min(...ys) > 0.101
    )
      return false;
    lastY = Math.max(...ys);
  }
  return true;
}
export function validPdfCell(c: unknown): c is PdfCell {
  return (
    keys(c, 'at,caption,column,header,row,rowLabel,schemaVersion,table,unit') &&
    c.schemaVersion === 'pdf-table-cell@1' &&
    integer(c.table) &&
    c.table >= 1 &&
    c.table <= maxTables &&
    integer(c.row) &&
    c.row >= 1 &&
    c.row <= maxRows &&
    integer(c.column) &&
    c.column >= 1 &&
    c.column <= maxColumns &&
    short(c.caption, 115) &&
    short(c.header, 50) &&
    provesUnit(c.caption, [c.header], c.unit) &&
    label(c.rowLabel) &&
    position(c.at)
  );
}
export const pdfCellLimits = Object.freeze({ table: maxTables, row: maxRows, column: maxColumns });

export const validPdfCellText = (v: unknown): v is string => short(v, 24) && amount.test(v);
