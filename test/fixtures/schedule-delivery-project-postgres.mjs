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
} from '../../src/research-project/project.mts';
import { importProjectSources } from '../../src/research-project/sources.mts';
import { createNativeScheduledGenerator } from '../../src/schedule-delivery/native.mjs';

// The native PostgreSQL schedule owner requires the live wire contract. Keep
// transport completely synthetic and fail closed on a different destination.
const endpoint = 'https://v127-schedule.invalid/v1/chat/completions';
function toolCall(id, name, args) {
  const call = { type: 'function', id, function: { name, arguments: JSON.stringify(args) } };
  return Response.json({
    choices: [{ message: { role: 'assistant', tool_calls: [call] }, finish_reason: 'tool_calls' }]
  });
}

async function binding(directory) {
  return JSON.parse(await readFile(join(directory, 'binding.json'), 'utf8'));
}
export async function openScheduledDeliveryHost({ workspaceId, env }) {
  const directory = env.V127_PROJECT_FIXTURE;
  if (!directory || !env.V127_PROJECT_CLOCK) throw new Error('Isolated project fixture required');
  const append = (name, value) => appendFile(join(directory, name), JSON.stringify(value) + '\n');
  const fixtureProject = await binding(directory);
  const native = createNativeScheduledGenerator({
    project: {
      workspaceId,
      projectDir: fixtureProject.projectDir,
      projectId: fixtureProject.projectId
    },
    async resolveProject({ workspaceId, taskId, question }) {
      if (
        workspaceId !== 'synthetic-composed-owner' ||
        taskId !== 'native-postgres' ||
        question !== 'Read the synthetic disclosure and preserve its report.'
      )
        throw new Error('Unexpected synthetic scheduled task');
      const { sourceManifestSha256, expectedConfigSha256 } = await binding(directory);
      return {
        sourceManifestSha256,
        expectedConfigSha256,
        authorization: { providerApproved: true, dataApproved: true, costApproved: true }
      };
    },
    resolveControls: async () => ({
      apiKey: 'synthetic-only',
      async fetchImpl(url, request) {
        if (String(url) !== endpoint || request.method !== 'POST')
          throw new Error('Unexpected synthetic transport');
        const { messages, model } = JSON.parse(request.body);
        if (model !== 'synthetic-pg') throw new Error('Unexpected synthetic model');
        await append('provider.jsonl', { pid: process.pid, kind: 'synthetic-next' });
        const config = await binding(directory);
        const results = messages
          .filter((m) => m.role === 'tool')
          .map((m) => JSON.parse(m.content).value);
        const source = results.find((r) => r.sourceId);
        if (!source)
          return toolCall('read-evidence', 'read_page', { documentId: config.documentId, page: 1 });
        if (!results.some((r) => r.path === 'report.md'))
          return toolCall('save-exact-report', 'save_report', {
            text: '# Synthetic PostgreSQL scheduled report\n\nOriginal evidence reports 12 synthetic units.\n\n字节与引用保留，邮件中继接收不代表收件。\n',
            sourceIds: [source.sourceId]
          });
        return Response.json({
          choices: [
            {
              message: { role: 'assistant', content: 'The complete synthetic report is saved.' },
              finish_reason: 'stop'
            }
          ]
        });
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
  if (command === 'seed' || command === 'seed-local') {
    await mkdir(directory, { recursive: true });
    const projectDir = join(directory, 'native-project');
    const project = await createResearchProject({
      directory: projectDir,
      config: {
        schemaVersion: 'research-project@1',
        gateway: {
          mode: 'live',
          provider: 'isolated-fixture',
          endpoint,
          apiKeyEnv: 'OPEN_ETF_V127_FIXTURE_KEY',
          protocol: 'chat-completions',
          model: 'synthetic-pg'
        },
        capabilities: ['report', 'schedule']
      }
    });
    if ((project.persistence === 'postgres@1') !== (command === 'seed'))
      throw new Error('Expected fixture Project persistence');
    const file = join(directory, 'synthetic-disclosure.md');
    await writeFile(
      file,
      'SYNTHETIC disclosure. The fictional fund has 12 synthetic units. No actual holdings or market data.'
    );
    const source = await importProjectSources({ projectDir, files: [file] });
    const saved = {
      projectDir,
      projectId: project.projectId,
      sourceManifestSha256: source.manifestSha256,
      expectedConfigSha256: project.configSha256,
      documentId: source.catalog.documents[0].id
    };
    await writeFile(join(directory, 'binding.json'), JSON.stringify(saved));
    process.stdout.write(
      JSON.stringify({
        pid: process.pid,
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
