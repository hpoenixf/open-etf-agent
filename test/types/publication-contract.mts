import {
  committedPublicationEvent,
  preparePublication,
  validatePublicationReceipt,
  type PublicationReceipt
} from '../../src/artifacts/publication.mts';
declare const raw: unknown;
const output = preparePublication(raw);
const format: 'text' = output.content.type;
const receipt: PublicationReceipt = validatePublicationReceipt(raw);
const revision: 1 | 2 | 3 = receipt.revision;
const event = committedPublicationEvent({ receipt, content: output.content });
const status: 'publication-committed' = event.type;
// @ts-expect-error A public view is not a revision receipt
const receiptFromView: PublicationReceipt = output;
// @ts-expect-error Display bytes have already been bound by hash
output.content.text = 'replacement';
void [format, revision, status, receiptFromView];
