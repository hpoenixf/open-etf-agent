import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { dailyHttpPostgres, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import { startLocalScheduledWorker } from '../src/gui-host/server.mts';
import {
  createScheduledReportEmailHook,
  DAILY_BRIEF_COPY_OUTBOX,
  inspectScheduledEmailDelivery
} from '../src/schedule/report-email.mts';

test(
  'Daily Brief copy is independent of a definitely not-dispatched primary, not an unknown primary',
  { ...dailyHttpPostgres, timeout: 120_000 },
  async (t) => {
    const date = '2027-02-04';
    const at = (time) => Date.parse(date + 'T' + time + ':00+08:00');
    const confirmedAtMs = at('08:50');
    let now = confirmedAtMs,
      worker,
      modelCalls = 0;
    t.after(async () => worker?.close());
    const env = { ETF_GUI_PROVIDER_KEY: 'fixture-placeholder', ETF_GUI_DAILY_AUTORUN: '1' };
    const liveConfig = {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        model: 'offline-test',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model: 1 }
    };
    const workspace = await dailyHttpWorkspace(t, {
      prefix: 'brief-copy-definite-failure',
      env,
      liveConfig,
      postgres: true
    });
    const { projectDir } = workspace;
    const primary = {
      address: 'first@example.invalid',
      enabled: true,
      verified: true,
      version: 'primary-v1'
    };
    const destination = { ...primary, address: 'second@example.invalid', version: 'copy-v1' };
    const fullReportOrigin = 'https://fixture.example';
    const primarySends = [],
      copySends = [];
    const timeOf = (payload) => / (\d\d:\d\d)（北京时间）$/.exec(payload.subject)?.[1];
    const options = {
      projectDir,
      env,
      liveConfig,
      dailyClock: () => now,
      async fetchImpl() {
        return Response.json({
          choices: [
            {
              message: { role: 'assistant', content: 'Saved brief ' + ++modelCalls },
              finish_reason: 'stop'
            }
          ]
        });
      },
      onDailyCompleted: createScheduledReportEmailHook({
        fullReportOrigin,
        resolveConfirmedDestination: () => primary,
        transport(payload) {
          primarySends.push(payload);
          switch (timeOf(payload)) {
            case '09:01':
              return { status: 'accepted', receiptId: 'primary-accepted' };
            case '09:02':
              throw new Error('Fake relay disconnected after an ambiguous attempt');
            default:
              return { status: 'not-dispatched' };
          }
        }
      })
    };
    const web = await workspace.launch({ ...options, processRole: 'web' });
    const watchEndpoint = '/api/daily-watch';
    const readWatches = async () => (await web.get(watchEndpoint)).json();
    const watches = new Map();
    for (const time of ['09:00', '09:01', '09:02', '09:03']) {
      const response = await web.post(watchEndpoint, {
        question: '【早报】Synthetic slot ' + time,
        localTime: time,
        enabled: true,
        emailEnabled: true,
        emailConsentToken: (await readWatches()).emailConsentToken
      });
      assert.equal(response.status, 201);
      watches.set(time, (await response.json()).id);
    }
    const receipt = (time, directory = DAILY_BRIEF_COPY_OUTBOX) =>
      inspectScheduledEmailDelivery({
        directory: join(projectDir, directory),
        occurrenceId: watches.get(time) + ':' + date
      });
    const noProof = watches.get('09:03');
    let readsBeforeTransport = 0;
    const open = () =>
      startLocalScheduledWorker({
        ...options,
        dailyBriefCopy: {
          watchIds: [...watches.values()],
          fullReportOrigin,
          async resolveConfirmedCopy({ watchId, date: day }) {
            assert.equal(day, date);
            if (watchId === noProof && ++readsBeforeTransport === 2) {
              // Simulate losing a fixture's exact primary settlement after the
              // copy claims its attempt. Its PostgreSQL row still says failed.
              const key = createHash('sha256')
                .update(JSON.stringify(['scheduled-research-email@1', noProof + ':' + date]))
                .digest('hex');
              const settlement = join(projectDir, 'scheduled-email', key, 'settlement-1.json');
              await rename(settlement, settlement + '.withheld-by-fixture');
            }
            return { primary, destination, confirmedAtMs };
          },
          transport(payload) {
            copySends.push(payload);
            return timeOf(payload) === '09:01'
              ? { status: 'not-dispatched' }
              : { status: 'accepted', receiptId: 'copy-accepted' };
          }
        }
      });
    worker = await open();
    for (const time of watches.keys()) {
      now = at(time);
      await worker.sweepDaily();
      await worker.sweepDailyBriefCopies();
    }
    assert.deepEqual(await receipt('09:00'), {
      status: 'accepted',
      attempts: 1,
      receiptId: 'copy-accepted'
    });
    assert.equal((await receipt('09:00', 'scheduled-email')).status, 'not-dispatched');
    assert.equal((await receipt('09:01')).status, 'not-dispatched');
    assert.deepEqual(await receipt('09:01', 'scheduled-email'), {
      status: 'accepted',
      attempts: 1,
      receiptId: 'primary-accepted'
    });
    assert.equal((await receipt('09:02')).status, 'not-started');
    assert.deepEqual(await receipt('09:02', 'scheduled-email'), {
      status: 'unknown',
      attempts: 1
    });
    assert.equal((await receipt('09:03')).status, 'not-dispatched');
    assert.deepEqual(await receipt('09:03', 'scheduled-email'), {
      status: 'unknown',
      attempts: 1
    });
    const visible = (await readWatches()).items;
    for (const [time, state] of [
      ['09:00', 'not-dispatched'],
      ['09:01', 'accepted'],
      ['09:02', 'unknown'],
      ['09:03', 'not-dispatched']
    ]) {
      const slot = visible.find(({ id }) => id === watches.get(time)).history[0];
      assert.equal(slot.emailStatus, state, 'The copy must not modify the primary outcome');
      assert.equal(slot.status, 'completed');
    }
    assert.deepEqual(primarySends.map(timeOf), [...watches.keys()]);
    assert.deepEqual(copySends.map(timeOf), ['09:00', '09:01']);
    for (const [index, copy] of copySends.entries()) {
      const original = primarySends[index];
      assert.equal(original.to, primary.address);
      assert.equal(copy.to, destination.address);
      assert.ok(copy.text.includes('Saved brief ' + (index + 1)));
      for (const key of ['text', 'html', 'subject']) assert.equal(copy[key], original[key]);
      assert.notEqual(original.idempotencyKey, copy.idempotencyKey);
    }
    await worker.close();
    worker = await open();
    await worker.sweepDaily();
    await worker.sweepDailyBriefCopies();
    now = at('09:03') + 86_400_000;
    // No research sweep on day 2: the copy sweep cannot regenerate or replay day 1.
    await worker.sweepDailyBriefCopies();
    assert.equal(modelCalls, 4);
    assert.equal(primarySends.length, 4);
    assert.equal(copySends.length, 2);
  }
);
