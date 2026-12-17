import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const reports = ['report.json', 'report.csv', 'report.html'];

async function readReceipt(directory) {
  const path = join(directory, 'manifest.json');
  if (!(await stat(path)).isFile()) return null;
  const document = JSON.parse(await readFile(path, 'utf8'));
  if (
    document?.schemaVersion !== 'portfolio-scenario-export@1' ||
    document.reportSchema !== 'portfolio-scenario-report@1' ||
    !Array.isArray(document.files) ||
    document.files.length !== reports.length
  )
    return null;

  const entries = new Map();
  for (const item of document.files) {
    if (
      !reports.includes(item?.name) ||
      entries.has(item.name) ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes < 0 ||
      typeof item.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.sha256)
    )
      return null;
    entries.set(item.name, item);
  }
  return entries;
}

async function checkReport(path, expected) {
  try {
    if (!(await stat(path)).isFile()) return 'not a regular file';
    const digest = createHash('sha256');
    let bytes = 0;
    for await (const chunk of createReadStream(path)) {
      bytes += chunk.length;
      digest.update(chunk);
    }
    if (bytes !== expected.bytes) return 'byte count mismatch';
    if (digest.digest('hex') !== expected.sha256) return 'SHA-256 mismatch';
    return 'OK';
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length) {
  console.error('Usage: node src/portfolio-ledger/verify-export-cli.mjs BUNDLE_DIR');
  process.exitCode = 1;
} else {
  const entries = await readReceipt(directory).catch(() => null);
  if (!entries) {
    console.error('manifest.json: missing, unreadable, or invalid export manifest');
    process.exitCode = 1;
  } else {
    for (const name of reports) {
      const status = await checkReport(join(directory, name), entries.get(name));
      console.log(`${name}: ${status}`);
      if (status !== 'OK') process.exitCode = 1;
    }
  }
}
