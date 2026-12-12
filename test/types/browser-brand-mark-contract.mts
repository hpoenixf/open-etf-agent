// Compile-only DOM/Path2D input and disjoint drawing contracts.
import { brandPaths, drawBrandMark, type BrandPath } from '../../src/gui/brand-mark.mts';

declare const canvas: CanvasRenderingContext2D;
drawBrandMark(canvas, Path2D, 10, 20, 28);
// @ts-expect-error Browser drawing geometry is numeric.
drawBrandMark(canvas, Path2D, '10px', 20, 28);
// @ts-expect-error A filled shape does not also carry a stroke-only width.
const mixed: BrandPath = { d: 'M0 0', fill: '#111', width: 2 };
void mixed;
// @ts-expect-error A stroke needs an explicit width.
const missingWidth: BrandPath = { d: 'M0 0', stroke: '#111' };
void missingWidth;
// @ts-expect-error Brand artwork is not mutated by typed browser callers.
brandPaths.pop();
