import assert from 'node:assert/strict';
import test from 'node:test';
import { validateExecutionProfile } from '../src/runtime/execution-profile.mts';
import { validateSessionCheckpoint } from '../src/session/checkpoint-profile.mts';
import {
  RESPONSE_BINDING,
  RESPONSE_COMPOSITION_BINDING,
  OWNER_CLARIFICATION_BINDING
} from '../src/human/response.mts';
import { INTERACTION_BINDING, INTERACTION_PROFILE } from '../src/human/interaction.mts';
import { PUBLICATION_BINDING } from '../src/artifacts/publication.mts';
import {
  DAILY_BRIEF_BUDGET,
  DAILY_TOOL_MAX,
  RESEARCH_CONTROL
} from '../src/research-project/control-policy.mts';

const durable = (schemaVersion, adapters = []) => ({
  store: { schemaVersion },
  bindings: { adapters },
  rootLimits: { tool: DAILY_TOOL_MAX }
});
const profiles = (options) =>
  validateExecutionProfile({
    ordinaryResponse: false,
    publication: false,
    documentProtection: false,
    gateway: { mode: 'fixture' },
    extensions: [],
    submitting: false,
    requireReport: false,
    budget: { maxTools: DAILY_TOOL_MAX },
    ...options
  });
const flags = (options) => ({
  ownerClarification: false,
  multiResponse: false,
  dailyBudget: false,
  meteredControl: false,
  ...options
});

test('the profile validator does not infer optional flags from Session versions 2–7', () => {
  for (const version of [2, 3, 4, 5, 6, 7])
    assert.deepEqual(profiles({ durable: durable(version) }), flags());
});

test('ordinary binding is versioned, and owner clarification is distinct from repeated questions', () => {
  assert.deepEqual(
    profiles({ ordinaryResponse: true, durable: durable(3, [RESPONSE_BINDING]) }),
    flags()
  );
  assert.deepEqual(
    profiles({
      ordinaryResponse: true,
      durable: durable(3, [RESPONSE_COMPOSITION_BINDING, OWNER_CLARIFICATION_BINDING])
    }),
    flags({ ownerClarification: true })
  );
  const multiple = {
    ordinaryResponse: true,
    interaction: { schemaVersion: INTERACTION_PROFILE, maxQuestions: 2 }
  };
  assert.deepEqual(
    profiles({ ...multiple, durable: durable(6, [INTERACTION_BINDING]) }),
    flags({ multiResponse: true })
  );
  assert.throws(() => profiles({ ...multiple, durable: durable(3, [INTERACTION_BINDING]) }), {
    code: 'ORDINARY_PROFILE_REQUIRED'
  });
});

test('publication binding, research metering and daily metering are checked in original order', () => {
  const base = {
    publication: true,
    gateway: { mode: 'live' },
    durable: durable(2, [PUBLICATION_BINDING])
  };
  assert.deepEqual(
    profiles({ ...base, dailyBriefBudget: DAILY_BRIEF_BUDGET }),
    flags({
      dailyBudget: true,
      meteredControl: true
    })
  );
  assert.throws(
    () =>
      profiles({
        ...base,
        dailyBriefBudget: DAILY_BRIEF_BUDGET,
        budget: { maxTools: DAILY_TOOL_MAX - 1 }
      }),
    { code: 'INVALID_DAILY_BRIEF_BUDGET' }
  );
  const chart = {
    allowedTools: ['render_financial_chart'],
    extensions: [{ name: 'render_financial_chart' }]
  };
  assert.deepEqual(
    profiles({ ...base, ...chart, researchControl: RESEARCH_CONTROL }),
    flags({ meteredControl: true })
  );
  assert.throws(
    () =>
      profiles({
        ...base,
        ...chart,
        researchControl: RESEARCH_CONTROL,
        dailyBriefBudget: DAILY_BRIEF_BUDGET
      }),
    {
      code: 'INVALID_DAILY_BRIEF_BUDGET'
    }
  );
  assert.throws(
    () =>
      profiles({
        ...base,
        durable: durable(2),
        researchControl: 'invalid',
        dailyBriefBudget: 'invalid'
      }),
    {
      code: 'PUBLICATION_BINDING_MISMATCH'
    }
  );
});

test('session shape keeps milestone and checkpoint failure ordering and does not change the value', () => {
  const active = { terminal: false, ordinary: false, interaction: false };
  const terminal = { ...active, terminal: true };
  const state = Object.freeze({
    schemaVersion: 'runtime-checkpoint@1',
    phase: 'terminal',
    status: 'cancelled',
    evidenceAdvisoryDelivered: 80
  });
  assert.doesNotThrow(() => validateSessionCheckpoint(state, terminal));
  assert.throws(() => validateSessionCheckpoint(state, active), { code: 'INVALID_CHECKPOINT' });
  assert.throws(
    () =>
      validateSessionCheckpoint(
        { ...state, schemaVersion: 'invalid', evidenceAdvisoryDelivered: 45 },
        terminal
      ),
    {
      code: 'INVALID_RESEARCH_ADVISORY'
    }
  );
});
