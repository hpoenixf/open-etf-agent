# Fundlix Data Bridge

Offline preview for Node 24. From the Fundlix repository, run these commands to list the catalog, read a synthetic observation, then apply an earlier disclosure cutoff.

```sh
npm run --silent data:bridge -- packages/data-bridge/example.json
npm run --silent data:bridge -- packages/data-bridge/example.json fund.unit-nav 2028-02-29
npm run --silent data:bridge -- packages/data-bridge/example.json fund.unit-nav 2028-02-29 2028-02-29
```

Expect `1.2345`, then `not-yet-disclosed` with a null value. Copy example.json for your own data. Use one fixed subject, basis, unit and currency per metric within a connection. Use separate connections for multiple subjects with the same metric. Files are UTF-8 JSON arrays up to 128 KiB. Each available row needs a unique calendar day, disclosure day or null, exact decimal string, public provider and reference, and identity evidence (`synthetic`, `request-only`, or `verified-response`). These are source claims only. Omit missing days. Never put credentials in a file.

Run `npm pack ./packages/data-bridge` and install the resulting tarball in an empty ESM project. The package exposes the `fundlix-bridge` command and the following API.

```js
import { createBridge, localProvider } from '@fundlix/data-bridge';
import schema from '@fundlix/data-bridge/contract' with {type: 'json'};
import { readFileSync } from 'node:fs';

const local = localProvider(JSON.parse(readFileSync('example.json', 'utf8')));
const bridge = createBridge({ local });
const [entry] = bridge.search('NAV');
console.log(bridge.describe(entry.handle), schema);
console.log(await bridge.query(entry.handle, { on: '2028-02-29' }));
```

Trusted application code can supply `{capabilities, query(metric, {on, knownBy})}`. Capabilities use the example fields except rows. Return an array or promise containing exactly one available observation or no rows for a missing day. Throw on access failure. The host controls authorization and deadlines. No fallback runs. Calling `bridge.refresh(connections)` replaces the catalog. Search again after refresh. Handles are process-local and cannot serve as evidence receipts. The CLI takes a metric ID directly.

## Check the official SDK separately

In a scratch project install both tarballs, copy the official Data 1.1.0 fixture to sample.json and run the following module. No network or credentials are used by the module.

```js
import assert from 'node:assert/strict';
import {readFund} from '@fundlix/data';
import {createBridge} from '@fundlix/data-bridge';
import sample from './sample.json' with {type:'json'}; const {query, observations} = sample;
const {observation: row} = await readFund(query, observations);
const {metric, unit, currency, basis} = row;
const cap = {metric, unit, currency, basis, title: 'NAV', revision: '1', subject: 'SSE:510300'};
const bridge = createBridge({sdk: {
  capabilities: [cap],
  async query(metric, {on}) {
    const result = await readFund({...query, metric, on}, observations);
    if (result.status === 'missing') return [];
    if (result.status !== 'available') throw Error('unavailable');
    return [result.observation];
  }
}});
for (const knownBy of [null, '2028-02-29', '2028-03-01']) {
  const sdk = await readFund({...query,knownBy}, observations);
  const got = await bridge.query(bridge.search()[0].handle, {on:query.on,knownBy});
  assert.equal(got.status, sdk.status);
  assert.equal(got.value, sdk.status === 'available' ? sdk.observation.value : null);
  if (got.status === 'available') assert.deepEqual(got.source, sdk.observation.source);
  console.log(got.status, got.value);
}
```
