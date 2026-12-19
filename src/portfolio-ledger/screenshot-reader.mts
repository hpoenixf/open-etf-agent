import { spawnSync } from 'node:child_process';
import { constants, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { digest, isDay } from './model.mts';

const limit = 12 * 1024 * 1024;
const fraction = z.number().min(0).max(1);
const observations = z
  .array(
    z.object({
      text: z
        .string()
        .min(1)
        .max(512)
        .regex(/^[^\p{Cc}\p{Cf}]+$/u),
      box: z.tuple([fraction, fraction, fraction.positive(), fraction.positive()]),
      confidence: fraction
    })
  )
  .min(1)
  .max(500);
type Cell = z.infer<typeof observations>[number];
export type ScreenshotPage = ReturnType<typeof parseScreenshot>;

export function money(text: string) {
  if (!/^(?:0|[1-9]\d{0,9}|[1-9]\d{0,2}(?:,\d{3})+)\.\d{2}$/.test(text)) return null;
  const cents = Number(text.replace(/[,.]/g, ''));
  return Number.isSafeInteger(cents) && cents <= 100_000_000_000 ? cents : null;
}

function lines(cells: Cell[]) {
  const middle = (c: Cell) => c.box[1] + c.box[3] / 2;
  const rows: Cell[][] = [];
  for (const cell of cells.sort((a, b) => middle(a) - middle(b))) {
    const row = rows.at(-1);
    if (
      row &&
      Math.abs(middle(cell) - middle(row[0])) <= 0.55 * Math.min(row[0].box[3], cell.box[3])
    )
      row.push(cell);
    else rows.push([cell]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.box[0] - b.box[0]);
    const left = row[0].box[0],
      top = Math.min(...row.map((c) => c.box[1]));
    return {
      text: row
        .map((c) => c.text.trim())
        .join(' ')
        .normalize('NFKC'),
      box: [
        left,
        top,
        Math.max(...row.map((c) => c.box[0] + c.box[2])) - left,
        Math.max(...row.map((c) => c.box[1] + c.box[3])) - top
      ],
      confidence: Math.min(...row.map((c) => c.confidence))
    };
  });
}

// Only a labeled, fixed-order table is eligible. An unknown line in the table
// prevents completeness. Never shift numbers left to fill a missing column.
export function parseScreenshot(raw: unknown, image: number, sha256: string) {
  const parsed = observations.safeParse(raw);
  if (!parsed.success) throw Error('SCREENSHOT_UNREADABLE');
  const table = lines(parsed.data);
  const header = table.findIndex((row) =>
    /^(?:Code Fund Class Amount Units Gain|代码 基金 类别 金额 份额 收益)$/i.test(row.text)
  );
  if (header < 0) throw Error('SCREENSHOT_LAYOUT_UNSUPPORTED');
  const dates = table
    .map((r) => /^(?:As of|日期)\s*(\d{4}-\d{2}-\d{2})$/i.exec(r.text)?.[1])
    .filter(isDay);
  const totals = table
    .map((r) => /^(?:Total CNY|合计人民币)\s*(\S+)$/i.exec(r.text)?.[1])
    .filter((x) => x !== undefined);
  let unmatched = 0;
  const rows = table.slice(header + 1).flatMap(({ text, box, confidence }, index) => {
    const match = /^(\d{6})\s+(.+?)\s+([A-Z])\s+(\S+)\s+(\S+)\s+(\S+)$/u.exec(text);
    if (!match) {
      unmatched++;
      return [];
    }
    const [, code, name, shareClass, amount, units, gain] = match;
    return [
      {
        id: image + '-' + (index + 1),
        image,
        box,
        confidence,
        original: { code, name, shareClass, amount, units, gain },
        amountState:
          money(amount) !== null ? 'visible' : /^[*•●]+$/u.test(amount) ? 'hidden' : 'unreadable'
      }
    ];
  });
  if (!rows.length) throw Error('SCREENSHOT_LAYOUT_UNSUPPORTED');
  return {
    image,
    sha256,
    asOf: dates.length === 1 ? dates[0] : null,
    total: totals.length === 1 ? totals[0] : null,
    unmatched,
    rows
  };
}

async function privateImage(path: string) {
  if (!isAbsolute(path) || !process.getuid || !constants.O_NOFOLLOW)
    throw Error('SCREENSHOT_PRIVATE_FILE_REQUIRED');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid() ||
      info.mode & 0o077 ||
      info.size < 8 ||
      info.size > limit
    )
      throw Error('SCREENSHOT_PRIVATE_FILE_REQUIRED');
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (
      offset !== info.size ||
      (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
        !bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')))
    )
      throw Error('SCREENSHOT_UNREADABLE');
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

// The only OCR transport is a local pipe. No image paths in subprocess arguments,
// no provider fallback, no copies in temporary files or inherited service secrets.
export async function readScreenshots(paths: readonly string[]) {
  if (process.platform !== 'darwin') throw Error('SCREENSHOT_LOCAL_OCR_UNAVAILABLE');
  if (paths.length < 1 || paths.length > 8) throw Error('SCREENSHOT_IMAGE_COUNT');
  const pages = [];
  for (const path of paths) {
    const bytes = await privateImage(path).catch(() => {
      throw Error('SCREENSHOT_PRIVATE_FILE_REQUIRED');
    });
    try {
      const result = spawnSync(
        '/usr/bin/swift',
        [fileURLToPath(new URL('./screenshot-vision.swift', import.meta.url))],
        {
          env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, LANG: 'en_US.UTF-8' },
          input: bytes,
          timeout: 45000,
          maxBuffer: 1024 * 1024,
          killSignal: 'SIGKILL'
        }
      );
      if (result.status === 2) throw Error('SCREENSHOT_UNREADABLE');
      if (result.error || result.status !== 0) throw Error('SCREENSHOT_LOCAL_OCR_UNAVAILABLE');
      let raw: unknown;
      try {
        raw = JSON.parse(result.stdout.toString('utf8'));
      } catch {
        throw Error('SCREENSHOT_UNREADABLE');
      }
      pages.push(parseScreenshot(raw, pages.length + 1, digest(bytes)));
    } finally {
      bytes.fill(0);
    }
  }
  return pages;
}
