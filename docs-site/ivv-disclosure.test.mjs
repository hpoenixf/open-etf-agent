import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkedIvvDisclosure,
  feePercentage,
  ivvDisclosure,
  ivvEvidenceId
} from './ivv-disclosure.mjs';

test('the citation binds the total line even when management has the same value', () => {
  const receipt = checkedIvvDisclosure();
  assert.equal(receipt.cited.key, ivvEvidenceId);
  assert.equal(feePercentage(receipt.cited.bps), '0.03%');
  assert.equal(receipt.rows[0].bps, receipt.cited.bps);
  assert.match(receipt.excerptSha256, /^[0-9a-f]{64}$/);
});

test('refuse a missing, mislabeled or synthetic amount before rendering', () => {
  for (const mutate of [
    (receipt) => {
      receipt.rows.pop();
    },
    (receipt) => {
      receipt.rows[2].english = 'Management Fee';
    },
    (receipt) => {
      receipt.rows[2].bps = 7;
    },
    (receipt) => {
      receipt.mode = 'synthetic';
    }
  ]) {
    const receipt = structuredClone(ivvDisclosure);
    mutate(receipt);
    assert.throws(() => checkedIvvDisclosure(receipt), { code: 'ERR_ASSERTION' });
  }
});
