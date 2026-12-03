import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectResearchTask, readProjectJson } from './research-project.mjs';
import { researchError } from './research-cli.mjs';
import { readAnnouncementInput, pollAnnouncementInput, listAnnouncementReviews, submitAnnouncementReview, readAnnouncementReview, resumeAnnouncementReview } from './announcement-revisions.mjs';
import { createAnnouncementDemo, workAnnouncementDemo } from './announcement-revisions-demo.mjs';

const HELP = `Announcement correction discovery; existing Research Project owns execution and delivery.
node src/announcement-revisions-cli.mjs poll --project DIR --input JSON
node src/announcement-revisions-cli.mjs list --project DIR
node src/announcement-revisions-cli.mjs submit --project DIR --revision SHA [--authorization JSON]
node src/announcement-revisions-cli.mjs read|resume --project DIR --revision SHA
node src/announcement-revisions-cli.mjs demo init|work|resume --project DIR [--stop-after-part]
poll is one bounded replayable input, never a scheduler or model dispatch.
submit needs verified original/corrected minimum facts; notices alone stay pending.
Live execution retains the original Project approvals, configured key environment,
Run identity, admission budget and unknown-outcome rules. Demo is offline only.
`;
const fail = code => { throw Object.assign(new Error(code), { code }); };
export async function runAnnouncementCli(args, { stdout = process.stdout, stderr = process.stderr, env = process.env, signals = process } = {}) {
  if (!args.length || ['help', '--help', '-h'].includes(args[0])) { stdout.write(HELP); return 0; }
  const stop = new AbortController(), abort = () => stop.abort(); signals.on('SIGINT', abort); signals.on('SIGTERM', abort);
  try {
    const input = [...args], command = input[0] === 'demo' ? input.splice(0, 2).join(' ') : input.shift();
    const specs = { poll: ['project', 'input'], list: ['project'], submit: ['project', 'revision', 'authorization?'], read: ['project', 'revision'], resume: ['project', 'revision'], 'demo init': ['project'], 'demo work': ['project', 'stop-after-part?'], 'demo resume': ['project', 'stop-after-part?'] };
    const spec = specs[command]; if (!spec) fail('ANNOUNCEMENT_CLI_COMMAND');
    const options = {};
    while (input.length) {
      const key = input.shift();
      if (!key.startsWith('--') || !spec.some(name => name.replace('?', '') === key.slice(2)) || Object.hasOwn(options, key.slice(2))) fail('ANNOUNCEMENT_CLI_OPTIONS');
      const value = key === '--stop-after-part' ? true : input.shift(); if (!value || typeof value === 'string' && value.startsWith('--')) fail('ANNOUNCEMENT_CLI_OPTIONS'); options[key.slice(2)] = value;
    }
    if (spec.some(key => !key.endsWith('?') && !options[key])) fail('ANNOUNCEMENT_CLI_OPTIONS');
    const projectDir = resolve(options.project), revisionId = options.revision; let result;
    if (command === 'poll') result = await pollAnnouncementInput({ projectDir, events: (await readAnnouncementInput(resolve(options.input))).events });
    if (command === 'list') result = await listAnnouncementReviews({ projectDir });
    if (command === 'submit') result = await submitAnnouncementReview({ projectDir, revisionId, authorization: options.authorization ? await readProjectJson(resolve(options.authorization), 2048) : undefined });
    if (command === 'read') result = await readAnnouncementReview({ projectDir, revisionId });
    if (command === 'demo init') result = await createAnnouncementDemo({ projectDir });
    if (['demo work', 'demo resume'].includes(command)) result = await workAnnouncementDemo({ projectDir, stopAfterPart: options['stop-after-part'] === true, hostSignal: stop.signal });
    if (command === 'resume') {
      const before = await readAnnouncementReview({ projectDir, revisionId });
      if (!before.recovery?.canResume) result = { ...before, resumed: false };
      else {
        const { definition } = await inspectResearchTask({ projectDir, runId: before.runId });
        if (definition.config.gateway.mode !== 'live') fail('ANNOUNCEMENT_FIXTURE_USE_DEMO');
        const apiKey = env[definition.config.gateway.apiKeyEnv]; if (!apiKey) fail('CLI_API_KEY_ENV_REQUIRED');
        result = await resumeAnnouncementReview({ projectDir, revisionId, apiKey, hostSignal: stop.signal });
      }
    }
    stdout.write(JSON.stringify(result) + '\n'); return 0;
  } catch (error) { stderr.write(JSON.stringify(researchError(error)) + '\n'); return 1; }
  finally { signals.off('SIGINT', abort); signals.off('SIGTERM', abort); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await runAnnouncementCli(process.argv.slice(2));
