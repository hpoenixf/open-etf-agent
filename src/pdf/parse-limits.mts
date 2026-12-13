// Fixed host-side profiles; no request can supply arbitrary parser limits.
export type PdfLimits = Readonly<{
  bytes: number;
  pages: number;
  pageTextBytes: number;
  totalTextBytes: number;
}>;
export const UPLOADED_PDF_LIMITS = Object.freeze({
  bytes: 1048576,
  pages: 16,
  pageTextBytes: 64000,
  totalTextBytes: 131072
}) satisfies PdfLimits;
export const LINKED_PDF_LIMITS = Object.freeze({
  bytes: 8388608,
  pages: 64,
  pageTextBytes: 64000,
  totalTextBytes: 393216
}) satisfies PdfLimits;
