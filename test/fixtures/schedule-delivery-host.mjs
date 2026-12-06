// Synthetic-only host for fresh-process acceptance. This module has no network
// mail transport and must never be installed as a production delivery provider.
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from '../../src/schedule-delivery/model.mjs';
export async function openScheduledDeliveryHost({ env }) {
  const directory = env.V127_FIXTURE_ARTIFACTS;
  if (!directory || !env.V127_FIXTURE_CLOCK)
    throw new Error('Synthetic fixture directory required');
  await mkdir(directory, { recursive: true });
  const mode = env.V127_FIXTURE_INTERRUPT ?? 'none';
  const hang = async (label) => {
    await writeFile(join(directory, 'marker.json'), JSON.stringify({ label }));
    await new Promise(() => setInterval(() => {}, 1000));
  };
  return {
    clock: () => Number(readFileSync(env.V127_FIXTURE_CLOCK, 'utf8')),
    leaseMs: 1000,
    generator: {
      async generate(item) {
        await appendFile(
          join(directory, 'generations.jsonl'),
          JSON.stringify({ occurrenceId: item.occurrenceId, runId: item.runId }) + '\n'
        );
        if (mode === 'before-generation-receipt') await hang(mode);
        const text =
          '# Synthetic persisted report\n\n' + item.definition.question + '\n\n字节保持不变。\n';
        const proof = {
          status: 'generated',
          report: {
            runId: item.runId,
            revisionId: 'synthetic-' + item.occurrenceId,
            sha256: hash(text),
            text
          }
        };
        await writeFile(
          join(directory, 'report-' + item.occurrenceId + '.json'),
          JSON.stringify(proof),
          { flag: 'wx' }
        );
        if (mode === 'after-generation-receipt') await hang(mode);
        return proof;
      },
      async inspect(item) {
        try {
          return JSON.parse(
            await readFile(join(directory, 'report-' + item.occurrenceId + '.json'), 'utf8')
          );
        } catch (error) {
          if (error.code === 'ENOENT') return { status: 'unknown' };
          throw error;
        }
      }
    },
    resolveDestination: async () => ({
      enabled: true,
      verified: true,
      recipientRef: 'synthetic-primary',
      revision: 'verified-v1',
      address: 'synthetic-recipient@example.invalid'
    }),
    async mailTransport(payload) {
      await appendFile(join(directory, 'mail.jsonl'), JSON.stringify(payload) + '\n');
      const receipt = { status: 'accepted', receiptId: 'fake-' + payload.occurrenceId };
      await writeFile(
        join(directory, 'mail-' + payload.occurrenceId + '.json'),
        JSON.stringify({ ...receipt, ...payload })
      );
      if (mode === 'after-mail-accept') await hang(mode);
      return receipt;
    }
  };
}
