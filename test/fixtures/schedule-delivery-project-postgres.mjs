// Synthetic provider/mail host used only by the PostgreSQL composition acceptance.
// Real Project, Session, Admission, confirmation and scheduling implementations run.
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createResearchProject,
  inspectResearchProject,
  inspectResearchTask,
  inspectResearchCapacity,
  readResearchReport
} from '../../src/research-project.mjs';
import { importProjectSources } from '../../src/project-sources.mjs';
import { createNativeScheduledGenerator } from '../../src/schedule-delivery/native.mjs';

async function binding(directory) {
  return JSON.parse(await readFile(join(directory, 'binding.json'), 'utf8'));
}
export async function openScheduledDeliveryHost({ env }) {
  const directory = env.V127_PROJECT_FIXTURE;
  if (!directory || !env.V127_PROJECT_CLOCK) throw new Error('Isolated project fixture required');
  const append = (name, value) => appendFile(join(directory, name), JSON.stringify(value) + '\n');
  const native = createNativeScheduledGenerator({
    resolveProject: () => binding(directory),
    resolveControls: async () => ({
      gateway: {
        mode: 'fixture',
        async next({ messages }) {
          await append('provider.jsonl', { pid: process.pid, kind: 'synthetic-next' });
          const config = await binding(directory),
            results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
          const source = results.find((r) => r.sourceId);
          if (!source)
            return {
              kind: 'calls',
              calls: [
                {
                  id: 'read-evidence',
                  name: 'read_page',
                  arguments: { documentId: config.documentId, page: 1 }
                }
              ],
              usage: null
            };
          if (!results.some((r) => r.path === 'report.md'))
            return {
              kind: 'calls',
              calls: [
                {
                  id: 'save-exact-report',
                  name: 'save_report',
                  arguments: {
                    text: '# Synthetic PostgreSQL scheduled report\n\nOriginal evidence reports 12 synthetic units.\n\n字节与引用保留，邮件中继接收不代表收件。\n',
                    sourceIds: [source.sourceId]
                  }
                }
              ],
              usage: null
            };
          return { kind: 'final', text: 'The complete synthetic report is saved.', usage: null };
        }
      }
    })
  });
  return {
    clock: () => Number(readFileSync(env.V127_PROJECT_CLOCK, 'utf8')),
    leaseMs: 1000,
    generator: {
      ...native,
      async generate(item) {
        const result = await native.generate(item);
        if (env.V127_PROJECT_INTERRUPT === 'after-native-report' && result.status === 'generated') {
          await writeFile(
            join(directory, 'native-committed.json'),
            JSON.stringify({ pid: process.pid, runId: item.runId, result }),
            { flag: 'wx' }
          );
          await new Promise(() => setInterval(() => {}, 1000));
        }
        return result;
      }
    },
    resolveDestination: async () => ({
      enabled: true,
      verified: true,
      recipientRef: 'synthetic-primary',
      revision: 'synthetic-v1',
      address: 'synthetic-recipient@example.invalid'
    }),
    async mailTransport(payload) {
      await append('mail.jsonl', { ...payload, signal: undefined, pid: process.pid });
      return { status: 'accepted', receiptId: 'fake-' + payload.occurrenceId };
    }
  };
}

async function main() {
  const [command, directory, runId] = process.argv.slice(2);
  if (!directory) throw new Error('Fixture directory required');
  if (command === 'seed') {
    await mkdir(directory, { recursive: true });
    const projectDir = join(directory, 'native-project');
    const project = await createResearchProject({
      directory: projectDir,
      config: {
        schemaVersion: 'research-project@1',
        gateway: {
          mode: 'fixture',
          provider: 'synthetic',
          protocol: 'fixture@1',
          model: 'synthetic-pg'
        },
        capabilities: ['report', 'schedule']
      }
    });
    if (project.persistence !== 'postgres@1') throw new Error('PostgreSQL Project required');
    const file = join(directory, 'synthetic-disclosure.md');
    await writeFile(
      file,
      'SYNTHETIC disclosure. The fictional fund has 12 synthetic units. No actual holdings or market data.'
    );
    const source = await importProjectSources({ projectDir, files: [file] });
    const saved = {
      projectDir,
      sourceManifestSha256: source.manifestSha256,
      expectedConfigSha256: project.configSha256,
      documentId: source.catalog.documents[0].id
    };
    await writeFile(join(directory, 'binding.json'), JSON.stringify(saved));
    process.stdout.write(
      JSON.stringify({
        pid: process.pid,
        projectId: project.projectId,
        persistence: project.persistence,
        ...saved
      }) + '\n'
    );
  } else if (command === 'read') {
    const { projectDir } = await binding(directory);
    const project = await inspectResearchProject({ projectDir }),
      task = await inspectResearchTask({ projectDir, runId });
    const report = await readResearchReport({ projectDir, runId }),
      capacity = await inspectResearchCapacity({ projectDir, runId });
    const files = await readdir(projectDir, { recursive: true });
    process.stdout.write(
      JSON.stringify({
        pid: process.pid,
        projectId: project.projectId,
        persistence: project.persistence,
        run: { runId: task.run.runId, status: task.run.status, usage: task.run.rootUsage },
        capacity,
        report,
        sqliteFiles: files.filter((name) => /\.(sqlite|sqlite3|db)(?:-(?:wal|shm))?$/.test(name))
      }) + '\n'
    );
  } else throw new Error('Unknown fixture command');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main();
