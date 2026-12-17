// The receipt describes the selected pixels, never OCR or verified financial facts.
import type { PdfSnapshot } from './input.mts';
export const PAGE_PNG_LIMIT = 300 * 1024;
export const PAGE_EDGE = 1024;
export type VisualPage = Readonly<{
  profile: 'selected-pdf-png@1';
  page: number;
  originalSha256: string;
  imageSha256: string;
  imageBytes: number;
  width: number;
  height: number;
}>;
export const caution = '视觉推断，非 PDF 原生文字或表格。请核对原件；数值未经验证。';
export function visualError(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export function validVisualPage(page: unknown): page is VisualPage {
  if (
    !page ||
    typeof page !== 'object' ||
    Array.isArray(page) ||
    Object.keys(page).sort().join(',') !==
      'height,imageBytes,imageSha256,originalSha256,page,profile,width'
  )
    return false;
  const v = page as VisualPage;
  return (
    v.profile === 'selected-pdf-png@1' &&
    Number.isSafeInteger(v.page) &&
    v.page > 0 &&
    v.page <= 16 &&
    [v.originalSha256, v.imageSha256].every(
      (x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
    ) &&
    Number.isSafeInteger(v.imageBytes) &&
    v.imageBytes > 24 &&
    v.imageBytes <= PAGE_PNG_LIMIT &&
    [v.width, v.height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= PAGE_EDGE)
  );
}
export function validateSelection(snapshot: PdfSnapshot, page: number) {
  if (!Number.isSafeInteger(page) || page < 1 || page > snapshot.pages.length)
    visualError('PDF_INVALID_PAGE');
  if (snapshot.pages[page - 1].trim() || snapshot.tables?.[page - 1]?.length)
    visualError('PDF_VISUAL_REQUIRES_SCAN');
}
export function visualBinding(snapshot: PdfSnapshot, value: unknown) {
  if (!validVisualPage(value) || value.originalSha256 !== snapshot.originalSha256)
    visualError('PDF_VISUAL_BINDING');
  validateSelection(snapshot, value.page);
  const { profile, page, originalSha256, imageSha256, imageBytes, width, height } = value;
  return Object.freeze({ profile, page, originalSha256, imageSha256, imageBytes, width, height });
}
export const visualMarker = (v: VisualPage) =>
  'Selected scan, physical page ' +
  v.page +
  ' of PDF SHA-256 ' +
  v.originalSha256 +
  '. Render SHA-256 ' +
  v.imageSha256 +
  '. ' +
  caution;
export const visualSourceId = (v: VisualPage) =>
  'pdf:' + v.originalSha256 + ':p' + v.page + ':visual:' + v.imageSha256;
