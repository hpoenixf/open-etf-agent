// Test-only preload for real financial CLI subprocesses. This uses the existing
// stdlib network seam; it cannot fetch any URL from the live network.
import { mock } from 'node:test';
import { isMainThread } from 'node:worker_threads';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mockWebNetwork } from './web-network.mjs';

if (isMainThread) {
  const mode = process.env.FINANCIAL_TEST_NETWORK;
  if (!['success', 'robots-denied', 'redirect', 'interrupted'].includes(mode))
    throw new Error('FINANCIAL_TEST_NETWORK_MODE');
  const address = '93.184.216.34',
    host = 'example.com',
    routes = {};
  for (const type of ['A', 'AAAA']) {
    const rr = type === 'A' ? 1 : 28;
    routes['https://1.1.1.1/dns-query?' + new URLSearchParams({ name: host, type })] = {
      headers: { 'content-type': 'application/dns-json' },
      body: JSON.stringify({
        Status: 0,
        TC: false,
        Question: [{ name: host + '.', type: rr }],
        Answer: type === 'A' ? [{ name: host + '.', type: rr, TTL: 60, data: address }] : []
      })
    };
  }
  for (const origin of ['https://' + host, 'https://' + address]) {
    routes[origin + '/robots.txt'] = {
      body: mode === 'robots-denied' ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nAllow: /\n'
    };
    for (const id of ['orion-fy2024', 'orion-fy2025']) {
      const original = readFileSync(
        fileURLToPath(new URL('../../fixtures/financial-report/' + id + '.pdf', import.meta.url))
      );
      routes[origin + '/' + id + '.pdf'] =
        mode === 'redirect'
          ? { status: 302, headers: { location: 'https://other.example/changed.pdf' } }
          : {
              headers: { 'content-type': 'application/pdf' },
              body: mode === 'interrupted' ? original.subarray(0, 32) : original,
              ...(mode === 'interrupted' ? { abort: true } : {})
            };
    }
  }
  const network = mockWebNetwork({ mock }, { routes });
  process.once('exit', () => {
    const calls = network.calls.map(({ url, options }) => {
      let pinned;
      options.lookup?.(host, { all: true }, (_error, addresses) => {
        pinned = addresses;
      });
      return {
        url,
        method: options.method,
        servername: options.servername,
        rejectUnauthorized: options.rejectUnauthorized,
        accept: options.headers?.Accept,
        host: options.headers?.Host ?? null,
        pinnedAddresses: pinned ?? null
      };
    });
    writeFileSync(
      process.env.FINANCIAL_TEST_NETWORK_RECEIPT,
      JSON.stringify({
        schemaVersion: 'synthetic-financial-network@1',
        liveNetwork: false,
        mode,
        lookups: network.lookups,
        calls
      }) + '\n'
    );
  });
}
