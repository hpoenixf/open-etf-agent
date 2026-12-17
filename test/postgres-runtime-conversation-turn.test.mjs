import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import test from 'node:test';
import {
  createConversation,
  inspectConversation,
  readConversationDisplayPage
} from '../src/conversation/service.mts';
import { startLocalGui } from '../src/gui-host/server.mts';
import { inspectResearchProject } from '../src/research-project/project.mts';
import { sha256 } from '../src/artifacts/source.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const conversationModule = new URL('../src/conversation/service.mts', import.meta.url).href;
const conversationId = 'pg-index-owner';
const path = '/api/conversations/' + conversationId;
const endpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const count = 1059;
const equalTimeFirst = 'tied-second-first';
const equalTimeSecond = 'tied-second';
const approval = { providerApproved: true, dataApproved: true, costApproved: true };

async function usingColdProcess(projectDir, source) {
  return JSON.parse(
    (
      await promisify(execFile)(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { readConversationDisplayPage, submitConversationMessage } from ${JSON.stringify(conversationModule)};
         const [projectDir, conversationId] = process.argv.slice(1);
         ${source}`,
          projectDir,
          conversationId
        ],
        { env: { ...process.env, HOME: projectDir }, timeout: 20000 }
      )
    ).stdout
  );
}

test(
  'PostgreSQL owner pages and follow-ups remain bounded past 1024, without local SQLite',
  { skip: !connectionString && 'requires isolated PostgreSQL', timeout: 60000 },
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/pg-turn-index-'));
    const keys = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'];
    const values = keys.map((key) => process.env[key]);
    process.env[keys[0]] = 'postgres';
    process.env[keys[1]] = connectionString;
    const wire = [];
    const releaseModel = Promise.withResolvers();
    let gui;
    t.after(async () => {
      releaseModel.resolve();
      await gui?.close();
      for (const [index, key] of keys.entries()) {
        if (values[index] === undefined) delete process.env[key];
        else process.env[key] = values[index];
      }
      await rm(projectDir, { recursive: true, force: true });
    });
    const launch = () =>
      startLocalGui({
        projectDir,
        env: { ETF_GUI_PROVIDER_KEY: 'synthetic-index-pg-key' },
        liveConfig: {
          gateway: {
            provider: 'opencode-go-owner',
            endpoint,
            model: 'synthetic-index-pg',
            apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
          },
          limits: { model: 4 }
        },
        async fetchImpl(url, { method, body }) {
          assert.equal(String(url), endpoint);
          assert.notEqual(method, 'HEAD');
          wire.push(JSON.parse(body));
          if (wire.length === 3) await releaseModel.promise;
          return Response.json({
            choices: [
              {
                message: { role: 'assistant', content: 'Synthetic PG answer ' + wire.length },
                finish_reason: 'stop'
              }
            ]
          });
        }
      });
    gui = await launch();
    const get = async (suffix) => {
      const response = await fetch(gui.origin + path + suffix);
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const submit = async (messageId, question) => {
      const accepted = await fetch(gui.origin + path + '/messages', {
        method: 'POST',
        headers: { origin: gui.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ messageId, question })
      });
      assert.equal(accepted.status, 202, await accepted.clone().text());
      for (let i = 0; i < 100; i++) {
        const { messages } = await get('?turns=50&through=' + messageId);
        const turn = messages.at(-1);
        if (turn?.status === 'completed' && !turn.working) return turn;
        if (turn?.status === 'failed') assert.fail(turn.code);
        await delay(25);
      }
      assert.fail('The synthetic owner turn did not finish');
    };
    const { projectId, configSha256, persistence } = await inspectResearchProject({ projectDir });
    assert.equal(persistence, 'postgres@1');
    await createConversation({ projectDir, conversationId });
    await createConversation({ projectDir, conversationId: 'different-conversation' });
    const ids = Array.from(
      { length: count },
      (_, i) => 'intent-' + String(count - i).padStart(4, '0')
    );
    ids[1] = equalTimeFirst;
    ids[2] = equalTimeSecond;
    const started = Date.parse('2026-01-02T00:00:00Z');
    for (const [i, id] of ids.entries()) {
      const text = 'Synthetic past raw intent ' + i;
      const body = {
        schemaVersion: 'conversation-message@1',
        projectId,
        conversationId,
        messageId: id,
        configSha256,
        runId:
          'conversation-' + sha256(JSON.stringify([projectId, conversationId, id])).slice(0, 40),
        input: { text, sourceManifestSha256: null, parent: null },
        question: text
      };
      const file = join(projectDir, 'conversations', conversationId, 'messages', id + '.json');
      await writeFile(file, JSON.stringify({ ...body, digest: sha256(JSON.stringify(body)) }), {
        flag: 'wx',
        mode: 0o600
      });
      // The original comparator uses the whole filename. The hyphen sorts
      // before the period even though the longer opaque ID has the same prefix.
      const instant = new Date(started + (i === 2 ? 1 : i) * 1000);
      await utimes(file, instant, instant);
    }

    const view = (options = {}) =>
      readConversationDisplayPage({ projectDir, conversationId, ...options });
    const firstReads = await Promise.all([view(), view()]);
    assert.equal(
      firstReads.reduce((sum, page) => sum + page.examined.enumeratedEntries, 0),
      count
    );
    assert.ok(firstReads.every((page) => page.examined.windowKeys === 51));
    assert.deepEqual((await view()).examined, { enumeratedEntries: 0, windowKeys: 51 });
    const latest = await get('?turns=50');
    assert.deepEqual(
      latest.messages.map((turn) => turn.id),
      ids.slice(-50)
    );
    assert.equal(latest.messages[0].status, 'admission-pending');
    assert.deepEqual(
      (await get('?turns=50&before=' + latest.older)).messages.map((turn) => turn.id),
      ids.slice(-100, -50)
    );
    assert.deepEqual(
      (await get('?turns=50&through=' + equalTimeSecond)).messages.map((turn) => turn.id),
      ids.slice(0, 3)
    );
    assert.equal(
      (
        await fetch(
          gui.origin +
            '/api/conversations/different-conversation?turns=50&through=' +
            equalTimeSecond
        )
      ).status,
      404
    );
    await assert.rejects(inspectConversation({ projectDir, conversationId }), {
      code: 'CONVERSATION_LIST_TOO_LARGE'
    });
    assert.equal(
      (await submit('original', 'Latest Owner synthetic question.')).output.answer,
      'Synthetic PG answer 1'
    );
    assert.equal(
      (await submit('followup', 'Another Owner question.')).output.answer,
      'Synthetic PG answer 2'
    );
    assert.deepEqual((await view()).examined, { enumeratedEntries: 0, windowKeys: 51 });
    const sent = JSON.stringify(wire[1].messages);
    assert.match(sent, /Latest Owner synthetic question/);
    assert.match(sent, /Synthetic PG answer 1/);
    assert.doesNotMatch(sent, /Synthetic past raw intent/);
    assert.equal(wire.length, 2);

    const foreign = await usingColdProcess(
      projectDir,
      `
      const before = await readConversationDisplayPage({projectDir, conversationId});
      const submitted = await submitConversationMessage({
        projectDir, conversationId, messageId: 'other-process',
        text: 'Submitted by a separate tester with no subsequent work.',
        sourceManifestSha256: null, authorization: ${JSON.stringify(approval)}
      });
      console.log(JSON.stringify({ before: before.examined, submitted }));
    `
    );
    assert.deepEqual(foreign.before, { enumeratedEntries: count + 2, windowKeys: 51 });
    assert.equal(foreign.submitted.messageId, 'other-process');
    // A separate process does not share the in-memory index. The next reader
    // detects the stamped filesystem change; subsequent keyset reads are warm.
    assert.deepEqual((await view()).examined, { enumeratedEntries: count + 3, windowKeys: 51 });
    assert.equal((await get('?turns=50')).messages.at(-1).id, 'other-process');
    assert.deepEqual((await view({ through: 'other-process' })).examined, {
      enumeratedEntries: 0,
      windowKeys: 51
    });
    assert.equal(wire.length, 2);
    // Target routes must not load the full conversation. A saved intent
    // without admission has pending progress but cannot be worked or stopped.
    const request = (url, body, headers = {}) =>
      fetch(
        gui.origin + url,
        body === undefined
          ? undefined
          : {
              method: 'POST',
              headers: { origin: gui.origin, 'content-type': 'application/json', ...headers },
              body: JSON.stringify(body)
            }
      );
    const pathFor = (id) => path + '/messages/' + id;
    const expect = async (response, status, error) => {
      assert.equal(response.status, status, await response.clone().text());
      const info = await response.json();
      if (error) assert.equal(info.error, error);
      return info;
    };
    assert.equal(
      (await expect(await request(pathFor(ids[10]) + '/progress'), 200)).status,
      'pending'
    );
    await expect(await request(pathFor(ids[10]) + '/work', {}), 404, 'NOT_FOUND');
    await expect(await request(pathFor(ids[10]) + '/cancel', {}), 404, 'NOT_FOUND');
    await expect(await request(pathFor('missing-turn') + '/progress'), 404, 'NOT_FOUND');
    await expect(
      await request('/api/conversations/different-conversation/messages/other-process/progress'),
      404,
      'NOT_FOUND'
    );

    const target = pathFor('other-process');
    assert.equal((await expect(await request(target + '/progress'), 200)).status, 'pending');
    await expect(await request(target + '/work', { invalid: true }), 400, 'INVALID_ACTION');
    await expect(await request(target + '/work', {}), 202);
    for (let i = 0; wire.length < 3 && i < 100; i++) await delay(25);
    assert.equal(wire.length, 3, 'the deterministic model reached its in-flight barrier');
    const progress = await expect(await request(target + '/progress'), 200);
    assert.equal(progress.status, 'available');
    assert.ok(progress.steps.some(({ code }) => code === 'started'));
    await expect(await request(target + '/work', {}), 409, 'GUI_WORKER_BUSY');
    await expect(
      await request(target + '/cancel', {}, { origin: 'https://wrong.example' }),
      403,
      'GUI_ORIGIN_REQUIRED'
    );
    const stop = await expect(await request(target + '/cancel', {}), 200);
    assert.ok(['cancel-requested', 'cancelled'].includes(stop.status), JSON.stringify(stop));
    releaseModel.resolve();
    for (let i = 0; i < 100; i++) {
      const turn = (await get('?turns=50&through=other-process')).messages.at(-1);
      if (turn.status === 'cancelled' && !turn.working) break;
      if (i === 99) assert.fail(JSON.stringify(turn));
      await delay(25);
    }
    const stopped = await expect(await request(target + '/progress'), 200);
    assert.equal(stopped.steps.at(-1).code, 'cancelled');
    await expect(await request(target + '/work', {}), 409, 'RUN_NOT_ACTIVE');
    await expect(await request(target + '/body'), 409, 'BODY_NOT_PUBLISHED');

    const pdfFixture = JSON.parse(
      await readFile(new URL('../fixtures/local-pdf.json', import.meta.url))
    );
    const pdf = Buffer.from(pdfFixture.documents.text.base64, 'base64');
    const upload = (prefix, body, headers = {}) =>
      fetch(gui.origin + prefix + '/pdf', {
        method: 'POST',
        headers: {
          origin: gui.origin,
          'content-type': 'application/pdf',
          'x-pdf-name': 'synthetic.pdf',
          ...headers
        },
        body
      });
    await expect(
      await upload(path, pdf, { 'content-type': 'application/json' }),
      415,
      'GUI_PDF_CONTENT_TYPE'
    );
    await expect(await upload('/api/conversations/missing-conversation', pdf), 404);
    const attachment = await expect(await upload(path, pdf), 201);
    assert.match(attachment.id, /^[a-f0-9]{64}$/);
    assert.deepEqual(await expect(await upload(path, pdf), 201), attachment);
    await expect(
      await request('/api/conversations/different-conversation/messages', {
        messageId: 'foreign-pdf',
        question: 'Cannot attach another conversation’s fixture.',
        attachmentId: attachment.id
      }),
      400,
      'GUI_PDF_ATTACHMENT_UNKNOWN'
    );
    assert.equal(wire.length, 3);

    await gui.close();
    gui = await launch();
    assert.deepEqual(await expect(await request(target + '/progress'), 200), stopped);
    await expect(await request(target + '/work', {}), 409, 'RUN_NOT_ACTIVE');
    const original = await expect(await request(pathFor('original') + '/body'), 200);
    assert.equal(original.body.text, 'Synthetic PG answer 1');
    assert.equal(wire.length, 3, 'reading and refusing retry did not dispatch a model again');

    // Unlike the existing offline restart gate (which must have no local DB
    // anywhere), Owner GUI starts its separately scoped Daily Watch store.
    // Neither the PG Session/admission nor Owner conversation may create SQLite.
    assert.deepEqual(
      (await readdir(projectDir, { recursive: true })).filter(
        (name) =>
          !name.startsWith('gui-daily-watch/') &&
          /\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/i.test(name)
      ),
      []
    );
  }
);
