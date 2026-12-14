import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openSession } from '../src/session/owner.mts';
import { DOCUMENT_REVOCATION_PROFILE as profile } from '../src/artifacts/source.mts';
import { run } from '../src/composition/runtime.mts';
import { initialize, options } from './protected-runtime-fixture.mjs';
import { queryGateway } from './protected-query-fixture.mjs';
const [directory, outputRoot] = process.argv.slice(2);
const store = await openSession({ directory, profile, leaseMs: 1000 });
await initialize(store);
const original = store.claim.bind(store);
const facade = {
  ...store,
  claim(...args) {
    const claim = original(...args);
    return {
      ...claim,
      queryProtectedPages(...values) {
        const result = claim.queryProtectedPages(...values);
        const state = claim.read();
        writeFileSync(
          join(directory, 'query-kill.safe.json'),
          JSON.stringify({ runId: state.runId, directory: state.directory }) + '\n'
        );
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6000);
        throw Error('Unreached pause timeout');
      }
    };
  }
};
await run(options(facade, outputRoot, queryGateway()));
store.close();
