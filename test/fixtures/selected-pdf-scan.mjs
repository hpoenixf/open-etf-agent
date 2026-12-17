import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
// Two independent raster scans. No fonts, invisible text, student or account data.
export function scanFixture(labels = ['17', '42']) {
  const glyphs = {
    1: ['010', '110', '010', '010', '111'],
    7: ['111', '001', '010', '010', '010'],
    4: ['101', '101', '111', '001', '001'],
    2: ['111', '001', '111', '100', '111']
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' +
      labels.map((_, i) => 3 + i * 3 + ' 0 R').join(' ') +
      '] /Count ' +
      labels.length +
      ' >>'
  ];
  for (const label of labels) {
    const pixels = Buffer.alloc(120 * 80, 255);
    for (let y = 0; y < 50; y++)
      for (let x = 0; x < 70; x++) {
        if (
          glyphs[label[Math.floor(x / 40)]]?.[Math.floor(y / 10)][Math.floor((x % 40) / 10)] === '1'
        )
          pixels[(y + 15) * 120 + x + 25] = 0;
      }
    const noisy = label === 'noise';
    const raster = noisy
      ? createHash('shake256', { outputLength: 768 * 512 })
          .update('synthetic-scan')
          .digest()
      : pixels;
    const data = deflateSync(raster).toString('latin1');
    const id = objects.length + 1,
      paint = 'q 300 0 0 200 0 0 cm /Scan Do Q';
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /XObject << /Scan ' +
        (id + 2) +
        ' 0 R >> >> /Contents ' +
        (id + 1) +
        ' 0 R >>',
      '<< /Length ' + paint.length + ' >>\nstream\n' + paint + '\nendstream',
      '<< /Type /XObject /Subtype /Image /Width ' +
        (noisy ? '768 /Height 512' : '120 /Height 80') +
        ' /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ' +
        data.length +
        ' >>\nstream\n' +
        data +
        '\nendstream'
    );
  }
  let body = '%PDF-1.4\n',
    xref = '0000000000 65535 f \n';
  for (const [i, obj] of objects.entries()) {
    xref += String(body.length).padStart(10, '0') + ' 00000 n \n';
    body += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const size = objects.length + 1;
  return Buffer.from(
    body +
      'xref\n0 ' +
      size +
      '\n' +
      xref +
      'trailer\n<< /Size ' +
      size +
      ' /Root 1 0 R >>\nstartxref\n' +
      body.length +
      '\n%%EOF\n',
    'latin1'
  );
}
