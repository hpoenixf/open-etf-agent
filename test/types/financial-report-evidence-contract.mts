import {
  readObject,
  validateDisclosure,
  validateFinancialEvidence
} from '../../src/finance/report/financial-report-evidence.mts';

declare const representation: unknown;
const disclosure = validateDisclosure(representation);
const sourceId: string = disclosure.id;
const rawOriginal: Buffer = await readObject('workspace', '0'.repeat(64), 'pdf');
const result = validateFinancialEvidence(representation, rawOriginal);
const firstPage: string = result.pages[0].text;
void [sourceId, firstPage];
const rawObject = await readObject('workspace', '0'.repeat(64));
// @ts-expect-error Bare stored JSON is not a valid disclosure until validated.
void rawObject.id;
