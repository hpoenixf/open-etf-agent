export function sample(revised = false) {
  const source = '合成样例',
    actor = 'A',
    asOf = '2026-03-31',
    from = '2026-01-01';
  const row = (id, kind, cents) => ({ id, kind, cents, actor, source });
  const planned = (id, kind, cents) => ({
    ...row(id, kind, cents),
    start: from,
    end: asOf,
    basis: 'planned'
  });
  const paid = (id, kind, cents, planId) => ({
    ...row(id, kind, cents),
    date: '2026-03-05',
    basis: 'occurred',
    planId
  });
  return {
    asOf,
    from,
    reason: revised ? '修订三月收支' : '初始方案',
    currency: 'CNY',
    complete: true,
    planVersion: revised ? 'plan-2' : 'plan-1',
    balances: [
      { ...row('wallet', 'cash', 5000000), due: null },
      { ...row('mortgage', 'debt', 10000000), due: '2030-01-01' }
    ],
    plans: [
      planned('salary', 'income', 4000000),
      planned('shared', 'expense', 500000),
      { ...planned('possible', 'income', 100000), actor: 'B', basis: 'scenario' }
    ],
    payments: [
      paid('salary-paid', 'income', revised ? 2100000 : 4100000, 'salary'),
      paid('food', 'expense', 500000, 'shared'),
      paid('internal', 'transfer', 300000, null),
      paid('principal', 'principal', 200000, null),
      paid('interest', 'interest', 100000, null)
    ],
    desiredSavingCents: 2000000,
    objectives: [
      {
        id: 'reserve',
        targetCents: 2000000,
        actualCents: 1500000,
        source,
        exceptionUntil: '2026-01-31'
      }
    ],
    assumptions: {
      goalCents: revised ? 33000000 : 30000000,
      otherCents: 0,
      ruleCents: 0,
      ruleVersion: 'v1',
      retirementGapCents: revised ? 26000000 : 20000000,
      stopAge: 60,
      familyHours: 12,
      source
    },
    uncovered: []
  };
}
if (import.meta.main) console.log(JSON.stringify(sample(process.argv[2] === 'revised'), null, 2));
