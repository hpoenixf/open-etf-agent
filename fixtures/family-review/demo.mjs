import { readFile } from 'node:fs/promises';
import { accountProjectBasename } from '../../src/account/site.mts';
import { digest, inspectPortfolioInput } from '../../src/portfolio-ledger/model.mts';

export const day = '2030-01-31',
  clock = Date.parse(day + 'T08:00:00Z');
export const adviser = accountProjectBasename('example-adviser');
export function ledger() {
  return {
    kind: 'ledger',
    id: 'family-book',
    asOf: day,
    currency: 'CNY',
    entities: [
      { id: 'family', kind: 'household' },
      { id: 'company', kind: 'company' },
      { id: 'holding', kind: 'holding' }
    ],
    accounts: [
      {
        id: 'treasury',
        owner: 'company',
        openingCents: 100000000,
        restricted: false,
        document: 'statement-1'
      },
      {
        id: 'private',
        owner: 'family',
        openingCents: 0,
        restricted: false,
        document: 'statement-2'
      }
    ],
    interests: [
      {
        owner: 'family',
        entity: 'company',
        bps: 6000,
        carryingCents: 70000000,
        document: 'registry-1'
      }
    ],
    guarantees: [{ id: 'surety', owner: 'company', cents: 8000000, document: 'guarantee-1' }],
    distributions: [
      {
        id: 'distribution',
        from: 'treasury',
        to: 'private',
        date: day,
        cents: 1000000,
        receipt: null,
        confirmed: false
      }
    ]
  };
}
export function grant(target) {
  return {
    kind: 'grant',
    id: 'summary',
    recipient: adviser,
    member: null,
    role: 'adviser',
    purpose: 'asset-review',
    target,
    objects: ['treasury'],
    fields: ['cents'],
    startsAt: clock,
    expiresAt: clock + 3600000
  };
}
export function meeting() {
  const task = { assignee: adviser, due: '2030-02-28' };
  return {
    kind: 'meeting',
    id: 'jan',
    date: day,
    items: [
      {
        id: 'liquidity',
        roles: ['adviser', 'family', 'professional'],
        topic: '核对公司分配限制',
        objection: '分配日期待定',
        resolution: '补充回执',
        task,
        attachments: [
          { id: 'public-note', summary: '章程节选', roles: ['adviser', 'family'] },
          { id: 'legal-note', summary: '咨询要点', roles: ['professional'] }
        ]
      },
      {
        id: 'private',
        roles: ['family'],
        topic: '家庭内部安排',
        objection: null,
        resolution: null,
        task: null,
        attachments: []
      }
    ]
  };
}
export function milestone() {
  return {
    kind: 'milestone',
    id: 'writing',
    goal: '整理一套公开课',
    from: day,
    through: '2033-01-31',
    nextReview: '2030-04-30',
    availableHours: 5,
    commitments: [{ id: 'lesson', weeklyHours: 4 }],
    evidence: [
      { kind: 'work', note: '一份课件', source: 'sample-1', status: 'verified' },
      { kind: 'opportunity', note: '尚未核实的邀请', source: null, status: 'pending' },
      { kind: 'learning', note: '调整研究方向', source: 'record-2', status: 'changed' },
      { kind: 'contribution', note: '是否公开', source: null, status: 'disputed' }
    ]
  };
}
export function rule() {
  return {
    kind: 'rule',
    id: 'cap',
    account: 'synthetic-a',
    strength: 'hard',
    origin: 'manual',
    active: true,
    source: 'owner-review',
    from: '2029-01-01',
    through: '2031-01-01',
    industry: 'TECH',
    bound: 'maximum',
    limit: 2000,
    unit: 'bp',
    maxAgeDays: 30
  };
}
export async function snapshot() {
  const raw = JSON.parse(
    await readFile(new URL('../portfolio-ledger/january.json', import.meta.url), 'utf8')
  );
  const { input } = inspectPortfolioInput(raw);
  return { versionId: 'portfolio:' + digest(input), revision: 1, input };
}
export async function plan(bps = 2100) {
  const { versionId } = await snapshot();
  return {
    account: 'synthetic-a',
    snapshot: versionId,
    disclosures: ['000001', '000002'].map((fundCode) => ({
      fundCode,
      asOf: day,
      disclosedOn: day,
      sourceId: 'sample-' + fundCode,
      exposures: [
        { assetId: 'T', industryId: 'TECH', weightBps: bps },
        { assetId: 'F', industryId: 'OTHER', weightBps: 10000 - bps }
      ]
    }))
  };
}
if (import.meta.main) {
  const commands = { ledger, grant: () => grant(process.argv[3]), meeting, rule, milestone, plan };
  const name = process.argv[2];
  if (!Object.hasOwn(commands, name)) throw Error('Unknown example');
  const value = await commands[name]();
  console.log(
    JSON.stringify(
      name === 'plan'
        ? { action: 'evaluate', plan: value }
        : { action: 'preview', parent: null, value },
      null,
      2
    )
  );
}
