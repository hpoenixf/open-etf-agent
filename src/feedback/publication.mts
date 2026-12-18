import type { Published } from '../session/contracts.mts';
export type Revision = 1 | 2 | 3;
export type Rating = 1 | 2 | 3 | 4 | 5;
export type PublicationIdentity = Published & { receipt: { revision: Revision } };

export const isRevision = (n: unknown): n is Revision => n === 1 || n === 2 || n === 3;
export const supportedPublication = (value: Published | null): value is PublicationIdentity =>
  value !== null && isRevision(value.receipt.revision);
export const hashPattern = /^[a-f0-9]{64}$/;
