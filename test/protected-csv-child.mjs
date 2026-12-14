import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openSession } from '../src/session/owner.mts';
import { DOCUMENT_REVOCATION_PROFILE as profile } from '../src/artifacts/source.mts';
import { run } from '../src/composition/runtime.mts';
import { initialize, options } from './protected-runtime-fixture.mjs';
import { csvGateway } from './protected-csv-fixture.mjs';
const [directory, outputRoot, point] = process.argv.slice(2);
const store = await openSession({ directory, profile, leaseMs: 1000 });
await initialize(store);
function pause(claim) {
  const state = claim.read();
  writeFileSync(
    join(directory, 'csv-kill.safe.json'),
    JSON.stringify({ runId: state.runId, directory: state.directory }) + '\n'
  );
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6000);
  throw Error('Unreached pause timeout');
}
let claim;
const original = store.claim.bind(store),
  facade = {
    ...store,
    claim(...args) {
      const base = original(...args);
      claim = base;
      return {
        ...base,
        registerProtectedOutput(proof) {
          const value = base.registerProtectedOutput(proof);
          if (point === 'registered') pause(base);
          return value;
        }
      };
    }
  };
const opts = options(facade, outputRoot, csvGateway());
opts.durable = {
  ...opts.durable,
  onCheckpoint: ({ phase }) => {
    if (
      point === 'paired-csv' &&
      phase === 'result-consumed' &&
      claim
        .read()
        .snapshot.messages.some((m) => m.role === 'tool' && m.result.callId === 'csv-create')
    )
      pause(claim);
  }
};
await run(opts);
store.close();
