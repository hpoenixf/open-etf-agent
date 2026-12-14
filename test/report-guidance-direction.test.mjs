import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { reportGuidanceFor, REPORT_GUIDANCE_PROFILE } from '../src/artifacts/guidance.mts';
const sha = (s) => createHash('sha256').update(s).digest('hex');
test('v3 makes permission direction and explicit exclusivity clear without claiming semantic enforcement', () => {
  const s = reportGuidanceFor({ reportGuidance: 'source-faithful-report@3' });
  assert.match(
    s,
    /If condition A permits applying for B, A is sufficient for that stated permission/
  );
  assert.match(s, /does not establish A as a necessary or exclusive route/);
  assert.match(s, /Explicit exclusivity/);
  assert.match(s, /directly excludes alternatives within that scope/);
  assert.match(
    s,
    /not weaken an explicit statement merely because its equivalent wording is not a separate sentence/
  );
  assert.match(s, /not a claim of Host semantic verification/);
  assert.doesNotMatch(s, /refund|seven days|deposit|N02/i);
});
test('historical v2 remains byte-for-byte stable', () => {
  assert.equal(
    sha(reportGuidanceFor({ reportGuidance: 'source-faithful-report@2' })),
    'ac1cde844682fadd26a9a4812bb988b419efb828c5ed5a31148aeddd9c13f5f0'
  );
});

test('new guidance stays within historic v2 input byte budget', () => {
  assert.ok(
    Buffer.byteLength(reportGuidanceFor({ reportGuidance: REPORT_GUIDANCE_PROFILE })) <=
      Buffer.byteLength(reportGuidanceFor({ reportGuidance: 'source-faithful-report@2' }))
  );
});
