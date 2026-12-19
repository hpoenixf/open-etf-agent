import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBridge } from '../packages/data-bridge/index.mjs';
import { officialProvider } from '../src/data/official.mjs';

const fixture = JSON.parse(
  readFileSync(
    new URL('../node_modules/@fundlix/data/examples/fund-observations.v1.json', import.meta.url)
  )
);

test('official provider adapts an explicit local fixture through the Data SDK', async () => {
  const provider = await officialProvider({
    ...fixture,
    title: 'Unit NAV',
    revision: 'fixture-v1',
    subject: 'forged-subject',
    unit: 'forged-unit',
    currency: 'USD',
    basis: 'forged-basis'
  });
  const bridge = createBridge({ official: provider });
  const [capability] = bridge.search('unit-nav');
  assert.equal(capability.connection, 'official');
  assert.equal(capability.subject, 'SSE:510300');
  assert.equal(capability.unit, 'currency-per-share');
  assert.equal(capability.currency, 'CNY');
  assert.equal(capability.basis, 'per-share-unadjusted');
  const available = await bridge.query(capability.handle, { on: fixture.query.on });
  assert.equal(available.status, 'available');
  assert.equal(available.value, '1.2345');
  assert.equal(available.source.provider, 'fixture');
  const cutoff = await bridge.query(capability.handle, {
    on: fixture.query.on,
    knownBy: '2028-02-29'
  });
  assert.equal(cutoff.status, 'not-yet-disclosed');
  assert.equal(cutoff.value, null);
  await assert.rejects(
    provider.query('close', { on: fixture.query.on }),
    /OFFICIAL_METRIC_MISMATCH/
  );
});

test('official provider fails closed when an individual date changes metric metadata', async () => {
  const first = fixture.observations.find((row) => row.metric === fixture.query.metric);
  const nextDay = {
    ...first,
    currency: 'USD',
    observedOn: '2028-03-01',
    disclosedOn: '2028-03-02',
    value: '1.25'
  };
  const provider = await officialProvider({
    ...fixture,
    observations: [...fixture.observations, nextDay]
  });
  await assert.rejects(
    provider.query(fixture.query.metric, { on: nextDay.observedOn }),
    /FUND_DATA_INVALID_CONTRACT|OFFICIAL_IDENTITY_MISMATCH/
  );
});
