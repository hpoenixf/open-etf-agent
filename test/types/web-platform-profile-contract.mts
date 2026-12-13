import {
  prepareWebNetworkProfile,
  readPreparedWebNetworkProfile,
  validateDnsAnswer,
  createPlatformResolver,
  type DnsObservation
} from '../../src/web-platform-profile.mjs';
import type { PublicAddress } from '../../src/web-policy.mjs';
declare const raw: unknown;
const saved = prepareWebNetworkProfile('system-direct@1');
readPreparedWebNetworkProfile(saved, 'system-direct@1');
const facts = validateDnsAnswer(raw, 'example.org', 'AAAA');
const addresses: PublicAddress[] = facts.records;
const receipts: DnsObservation[] = [];
declare const resolver: Parameters<typeof createPlatformResolver>[0];
const address: PublicAddress = await createPlatformResolver(resolver, receipts)('example.org');
// @ts-expect-error an arbitrary DNS query kind is not an admitted IP family
validateDnsAnswer(raw, 'example.org', 'CNAME');
// @ts-expect-error prepared profiles cannot be mutated in place
saved.networkProfile = 'platform-doh-pinned@1';
void [addresses, address];
