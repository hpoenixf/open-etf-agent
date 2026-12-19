import { z } from 'zod';
import { createActionConfirmations } from '../actions/confirmation.mts';
import { readFixturePage } from '../artifacts/source.mts';
import { responseCanonical } from '../human/response.mts';
import { validateProposal } from './proposal.mts';
import type { Input } from './prepare.mts';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/);
const entry = z.enum(['workspace', 'guest', 'trial', 'schedule', 'eval']);
type Entry = z.infer<typeof entry>;
type Policy = {
  effect: 'read' | 'write' | 'external';
  parallel: 'independent' | 'serial';
  resource: 'public' | 'portfolio' | 'memory' | 'reminder' | 'recipient';
  approval: 'none' | 'owner';
  entries: readonly Entry[];
  timeoutMs: number;
};
const owned = {
  parallel: 'serial',
  approval: 'owner',
  entries: ['workspace'],
  effect: 'write',
  timeoutMs: 10000
} as const;
const rules = {
  read_page: {
    effect: 'read',
    parallel: 'independent',
    resource: 'public',
    approval: 'none',
    entries: entry.options,
    timeoutMs: 5000
  },
  read_portfolio: { ...owned, effect: 'read', resource: 'portfolio', approval: 'none' },
  confirm_portfolio: { ...owned, resource: 'portfolio' },
  confirm_memory_import: { ...owned, resource: 'memory' },
  confirm_reminder: { ...owned, resource: 'reminder' },
  // No outbound adapter in this pilot. A future rollout needs its own grant.
  deliver_report: { ...owned, effect: 'external', resource: 'recipient', entries: [] }
} satisfies Record<string, Policy>;
type Name = keyof typeof rules;
const names = Object.keys(rules) as Name[];
const call = z.strictObject({
  id,
  name: z.enum(names as [Name, ...Name[]]),
  arguments: z.unknown()
});
const page = z.strictObject({ documentId: id, page: z.number().int().positive() });
const privateRead = z.strictObject({ resourceId: id });
const revision = privateRead.extend({ draftId: id, targetVersion: id });
type Intent = {
  subject: string;
  workspaceId: string;
  tool: Name;
  parameters: z.infer<typeof revision>;
  grantVersion: string;
};
type Invocation = { signal: AbortSignal; operationId: string };
type Host = Pick<Input, 'allowedTools' | 'allowedDocuments'> & {
  directory: string;
  subject: string;
  workspaceId: string;
  conversationId: string;
  entry: Entry;
  publicDocuments: readonly string[];
  limit: number;
  deadlineMs?: number;
  clock?: () => number;
  // The owner rechecks both version and permission at dispatch. No authority
  // or approval token is accepted from the model's tool call.
  grant?: (
    name: Name,
    resourceId: string
  ) => { grantVersion: string; targetVersion: string } | null;
  decision?: (card: Intent) => unknown;
  commit?: (card: Intent, invocation: Invocation) => Promise<{ receiptId: string }>;
  readPortfolio?: (resourceId: string, signal: AbortSignal) => Promise<unknown>;
  readPublic?: (args: z.infer<typeof page>, signal: AbortSignal) => Promise<unknown>;
};
const approval = z.strictObject({
  id,
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  choice: z.literal('confirm')
});
type Outcome = { callId: string; status: string; value?: unknown };
function deny(): never {
  throw Error('TOOL_POLICY_DENIED');
}

// One host per authorized run. A timeout returns to the caller without
// releasing capacity or the resource until the underlying operation settles.
export function createToolPolicyPilot(host: Host) {
  const surface = entry.parse(host.entry),
    subject = id.parse(host.subject),
    workspaceId = id.parse(host.workspaceId);
  const allowed = new Set(host.allowedTools ?? []),
    documents = new Set(
      (host.allowedDocuments ?? []).filter((d) => host.publicDocuments.includes(d))
    );
  const limit = z.number().int().min(1).max(8).parse(host.limit);
  const cap = z
    .number()
    .int()
    .min(1)
    .max(60000)
    .parse(host.deadlineMs ?? 60000);
  const lanes = new Map<string, Promise<void>>();
  const queue: (() => void)[] = [];
  let active = 0;
  async function acquire() {
    if (active < limit) {
      active++;
      return;
    }
    await new Promise<void>((resolve) => queue.push(resolve));
  }
  function release() {
    const next = queue.shift();
    if (next) next();
    else active--;
  }
  function exposed(name: Name) {
    const policy: Policy = rules[name];
    if (!allowed.has(name) || !policy.entries.includes(surface)) return false;
    if (policy.resource === 'public') return documents.size > 0;
    if (!host.grant) return false;
    if (policy.approval === 'owner') return !!host.commit && !!host.decision;
    return !!host.readPortfolio;
  }
  function resolve(raw: unknown) {
    const c = call.parse(raw),
      name = c.name;
    if (!exposed(name)) deny();
    const rule: Policy = rules[name];
    if (rule.resource === 'public') {
      const args = page.parse(c.arguments);
      if (!documents.has(args.documentId)) deny();
      return {
        c,
        rule,
        key: null,
        read: (signal: AbortSignal) =>
          host.readPublic ? host.readPublic(args, signal) : readFixturePage(args)
      };
    }
    const { resourceId } = (rule.effect === 'read' ? privateRead : revision).parse(c.arguments);
    const key = rule.parallel === 'serial' ? rule.resource + ':' + resourceId : null;
    if (rule.effect === 'read')
      return {
        c,
        rule,
        key,
        read: (signal: AbortSignal) => {
          if (!host.grant?.(name, resourceId)) deny();
          return host.readPortfolio!(resourceId, signal);
        }
      };
    const parameters = revision.parse(c.arguments);
    const live = host.grant?.(name, resourceId);
    if (!live || live.targetVersion !== parameters.targetVersion) deny();
    const intent: Intent = {
      subject,
      workspaceId,
      tool: name,
      parameters,
      grantVersion: id.parse(live.grantVersion)
    };
    return { c, rule, key, intent };
  }
  function actions(signal: AbortSignal) {
    return createActionConfirmations<Intent, Intent, { receiptId: string }>({
      directory: host.directory,
      workspaceId,
      conversationId: host.conversationId,
      clock: host.clock,
      adapter: {
        id: 'tool-policy-pilot@1',
        preview: (intent) => intent,
        async execute({ card, revision: operationId }) {
          const grant = host.grant?.(card.tool, card.parameters.resourceId);
          if (
            signal.aborted ||
            !exposed(card.tool) ||
            card.subject !== subject ||
            card.workspaceId !== workspaceId ||
            !grant ||
            grant.grantVersion !== card.grantVersion ||
            grant.targetVersion !== card.parameters.targetVersion
          )
            deny();
          const receipt = await host.commit!(card, { signal, operationId });
          return { receiptId: id.parse(receipt.receiptId) };
        },
        rejectionCode: (e) =>
          e instanceof Error && e.message === 'TOOL_POLICY_DENIED' ? 'TOOL_POLICY_DENIED' : null
      }
    });
  }
  async function dispatch(item: ReturnType<typeof resolve>, signal: AbortSignal): Promise<Outcome> {
    const callId = item.c.id;
    if (item.read) return { callId, status: 'ok', value: await item.read(signal) };
    const intent = item.intent!;
    const decision = approval.parse(host.decision!(structuredClone(intent)));
    const service = actions(signal);
    const draft = await service.inspect(decision.id);
    if (
      draft.revision !== decision.revision ||
      responseCanonical(draft.card) !== responseCanonical(intent)
    )
      deny();
    if (signal.aborted) deny();
    const result = await service.decide(decision);
    return {
      callId,
      status: result.state,
      ...('result' in result ? { value: result.result } : {})
    };
  }
  function schedule(raw: { id: string }): Promise<Outcome> {
    let item;
    try {
      item = resolve(raw);
    } catch {
      return Promise.resolve({ callId: raw.id, status: 'denied' });
    }
    const {
      key,
      rule,
      c: { id: callId }
    } = item;
    const previous = key ? lanes.get(key) : undefined;
    const deferred = Promise.withResolvers<Outcome>();
    const controller = new AbortController();
    let started = false;
    const timer = setTimeout(
      () => {
        controller.abort();
        deferred.resolve({
          callId,
          status: !started || rule.effect === 'read' ? 'timeout' : 'execution-unconfirmed'
        });
      },
      Math.min(cap, rule.timeoutMs)
    );
    const task = (async () => {
      await previous;
      await acquire();
      try {
        if (controller.signal.aborted) return;
        started = true;
        deferred.resolve(await dispatch(item, controller.signal));
      } catch {
        deferred.resolve({ callId, status: 'denied' });
      } finally {
        clearTimeout(timer);
        release();
      }
    })();
    if (key) {
      lanes.set(key, task);
      void task.then(() => {
        if (lanes.get(key) === task) lanes.delete(key);
      });
    }
    return deferred.promise;
  }
  return {
    menu: () => names.filter(exposed).map((name) => ({ name, ...structuredClone(rules[name]) })),
    // Only an authenticated host can preview. Approving a draft remains a
    // separate host action, never a model operation or a default for batch jobs.
    async preview(draftId: string, raw: unknown, ttlMs = 900000) {
      const { intent } = resolve(raw);
      if (!intent) deny();
      return actions(new AbortController().signal).propose({
        id: id.parse(draftId),
        intent,
        ttlMs
      });
    },
    async execute(raw: unknown) {
      validateProposal(raw);
      if (raw.kind !== 'calls' || new Set(raw.calls.map((c) => c.id)).size !== raw.calls.length)
        deny();
      return Promise.all(raw.calls.map(schedule));
    }
  };
}
