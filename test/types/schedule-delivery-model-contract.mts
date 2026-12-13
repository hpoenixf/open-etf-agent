import type { Definition, Timing } from '../../src/schedule-delivery/model.mts';
import type { ConversationSource } from '../../src/schedule-delivery/conversation-source.mts';

type Assert<T extends true> = T;
type Daily = Extract<Timing, { kind: 'daily' }>;
type Once = Extract<Timing, { kind: 'once' }>;
type Disabled = Extract<Definition['email'], { enabled: false }>;
type VerifiedPublication = Extract<ConversationSource, { kind: 'published-answer' }>;

export type DeliveryContract = [
  Assert<Daily['localTime'] extends string ? true : false>,
  Assert<'everyMs' extends keyof Once ? false : true>,
  Assert<Disabled['recipientRef'] extends undefined ? true : false>,
  Assert<VerifiedPublication['revisionId'] extends null ? true : false>
];
