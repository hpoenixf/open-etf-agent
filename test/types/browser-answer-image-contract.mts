import {
  answerImageBlocks,
  downloadAnswerImage,
  wrapAnswerImageText
} from '../../src/gui/answer-image.mts';
import type { AnswerImageBlock } from '../../src/gui/answer-image.mts';

declare const doc: Document;
declare const figure: HTMLElement;

const blocks: AnswerImageBlock[] = answerImageBlocks([doc.body], [figure]);
for (const block of blocks) {
  if (block.kind === 'table') {
    const runs: string[] = block.cells.flatMap((row) =>
      row.flatMap((cell) => cell.runs.map((run) => run.text))
    );
    void runs;
    // @ts-expect-error a table cannot replace its cell data with a chart figure
    void block.figure;
  } else if (block.kind === 'chart') {
    const node: Element = block.figure;
    void node;
    // @ts-expect-error chart fragments must not be treated as text blocks
    void block.runs;
  }
}
const saved: Promise<void> = downloadAnswerImage(doc, [doc.body], 'turn-1', [figure]);
const wrapped: string[] = wrapAnswerImageText('g', 100, (s) => s.length);
void [saved, wrapped];
// @ts-expect-error textual lookalikes are not approved chart DOM elements
answerImageBlocks([doc.body], ['fake-chart']);
// @ts-expect-error text metrics must return widths, not CSS strings
wrapAnswerImageText('g', 100, (s) => s + 'px');
// @ts-expect-error a stored turn ID is a string, not arbitrary application state
downloadAnswerImage(doc, [doc.body], { turn: 1 });
