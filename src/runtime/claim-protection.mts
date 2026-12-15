import type { Claim, NativePort } from './contracts.mts';

type Mode = 'postgres' | 'local';
type ProtectedStore = {
  documentAuthority(): Readonly<{ authorityId: string; libraryId: string }>;
  consumeProtectedSource(runId: string, source: unknown, ref: unknown): unknown;
  protectedDependencies(runId: string): unknown;
  protectedOutput(runId: string): unknown;
  verifyProtectedQueryResult(runId: string, call: unknown, value: unknown): unknown;
};
export type ProtectionPort = ProtectedStore & NativePort<ProtectedStore>;

const unavailable = () =>
  Object.assign(new Error('ASYNC_CHECKPOINT_UNAVAILABLE'), {
    code: 'ASYNC_CHECKPOINT_UNAVAILABLE'
  });

// Bind methods, not their results. Every consume, verification and cold read
// still checks the original Session's current document authority.
export function bindProtectedReader(store: ProtectionPort, mode: Mode) {
  const native = mode === 'postgres';
  const authority = native ? store.documentAuthorityAsync : store.documentAuthority;
  const consume = native ? store.consumeProtectedSourceAsync : store.consumeProtectedSource;
  const dependencies = native ? store.protectedDependenciesAsync : store.protectedDependencies;
  const output = native ? store.protectedOutputAsync : store.protectedOutput;
  const verifyQuery = native
    ? store.verifyProtectedQueryResultAsync
    : store.verifyProtectedQueryResult;
  if (
    native &&
    [authority, consume, dependencies, output, verifyQuery].some((fn) => typeof fn !== 'function')
  )
    throw unavailable();
  return {
    authority: authority.bind(store),
    consume: consume.bind(store),
    dependencies: dependencies.bind(store),
    output: output.bind(store),
    verifyQuery: verifyQuery.bind(store)
  };
}

// Only a live fenced claim may bind sources, register outputs and run queries.
export function bindProtectedWriter(claim: Claim, mode: Mode) {
  const native = mode === 'postgres';
  const bind = native ? claim.bindProtectedSourceAsync : claim.bindProtectedSource;
  const register = native ? claim.registerProtectedOutputAsync : claim.registerProtectedOutput;
  const query = native ? claim.queryProtectedPagesAsync : claim.queryProtectedPages;
  if (native && [bind, register, query].some((fn) => typeof fn !== 'function')) throw unavailable();
  return { bind: bind.bind(claim), register: register.bind(claim), query: query.bind(claim) };
}
