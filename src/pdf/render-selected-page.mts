// Render from verified bytes on stdin. No pathname, URL, sidecar, inherited
// credentials or fallback. Hard process and wire caps apply independently.
import { execFile } from 'node:child_process';
import { sha256 } from '../artifacts/source.mts';
import { normalizePdfSnapshot, type PdfSnapshot } from './input.mts';
import {
  PAGE_EDGE,
  PAGE_PNG_LIMIT,
  validateSelection,
  visualBinding,
  visualError
} from './visual-proof.mts';
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
export async function renderSelectedPage(input: PdfSnapshot, page: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const snapshot = normalizePdfSnapshot(input);
  validateSelection(snapshot, page);
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      '/usr/bin/prlimit',
      [
        '--as=402653184',
        '--cpu=5',
        '--',
        '/usr/bin/pdftoppm',
        '-f',
        String(page),
        '-l',
        String(page),
        '-singlefile',
        '-scale-to',
        String(PAGE_EDGE),
        '-png',
        '-'
      ],
      {
        encoding: 'buffer',
        env: { LANG: 'C', LC_ALL: 'C' },
        timeout: 7000,
        maxBuffer: PAGE_PNG_LIMIT,
        killSignal: 'SIGKILL',
        signal
      },
      (error, output, warnings) => {
        if (error || warnings.length) {
          const code = signal?.aborted
            ? 'PDF_CANCELLED'
            : error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
              ? 'PDF_VISUAL_LIMIT'
              : 'PDF_VISUAL_RENDER_UNAVAILABLE';
          reject(Object.assign(new Error(code), { code }));
        } else resolve(output);
      }
    );
    // The child may exit before reading stdin. Report the bounded process
    // result above, not an unhandled EPIPE or raw parser diagnostic.
    child.stdin?.on('error', () => {});
    child.stdin?.end(Buffer.from(snapshot.originalBase64, 'base64'));
  });
  signal?.throwIfAborted();
  if (bytes.length <= 24 || !bytes.subarray(0, 16).equals(png))
    visualError('PDF_VISUAL_RENDER_UNAVAILABLE');
  const receipt = visualBinding(snapshot, {
    profile: 'selected-pdf-png@1',
    page,
    originalSha256: snapshot.originalSha256,
    imageBytes: bytes.length,
    imageSha256: sha256(bytes),
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20)
  });
  return { receipt, imageURL: 'data:image/png;base64,' + bytes.toString('base64') };
}
