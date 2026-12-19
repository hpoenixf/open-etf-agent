import { z } from 'zod';
import { cents, id } from './budget.mts';
import { settleRetirementMonth } from './retirement-gap.mts';

const age = z.int().min(0).max(125);
const rate = z.int().min(-9000).max(10000);
const benefit = z.union([
  z.strictObject({ kind: z.literal('excluded') }),
  z.strictObject({ kind: z.literal('specified'), fromAge: age, monthlyCents: cents })
]);
const member = z.strictObject({
  id,
  pension: benefit,
  pay: z.strictObject({ untilAge: age, monthlyCents: cents }).optional()
});
const move = z.strictObject({
  when: z.union([age, z.literal('stop')]),
  monthlySpendingCents: cents,
  movingCostCents: cents
});
const extra = z.strictObject({
  fromAge: age,
  monthOfAge: z.int().min(1).max(12),
  months: z.int().min(1).max(1500),
  monthlyCents: cents
});
export const assumptions = z
  .strictObject({
    currentAge: age,
    planThroughAge: age,
    principalCents: cents,
    totalAssetsCents: cents.optional(),
    monthlySavingCents: cents,
    monthlySpendingCents: cents,
    floorCents: cents.default(0),
    monthlyBudgetCents: cents.optional(),
    annualNetReturnBps: rate,
    annualInflationBps: rate,
    returnsByAge: z
      .array(z.strictObject({ age, bps: rate }))
      .max(125)
      .default([]),
    pension: benefit,
    partner: member.optional(),
    move: move.optional(),
    nominalExpenses: z.array(extra).max(64).default([])
  })
  .superRefine((i, ctx) => {
    const years = i.planThroughAge - i.currentAge;
    if (
      years < 1 ||
      (i.totalAssetsCents !== undefined && i.totalAssetsCents < i.principalCents) ||
      i.principalCents < i.floorCents ||
      new Set(i.returnsByAge.map((r) => r.age)).size !== i.returnsByAge.length ||
      i.returnsByAge.some((r) => r.age < i.currentAge || r.age >= i.planThroughAge) ||
      i.nominalExpenses.some(
        (e) =>
          e.fromAge < i.currentAge ||
          (e.fromAge - i.currentAge) * 12 + e.monthOfAge - 1 + e.months > years * 12
      )
    )
      ctx.addIssue({ code: 'custom', message: 'Check horizon, principal and dated events' });
  });
type Plan = z.infer<typeof assumptions>;
const stop = z.strictObject({
  stopAge: age,
  firstYearSavingCents: cents.optional(),
  pauseMonths: z.int().min(0).max(1500).default(0),
  partTime: z.strictObject({ untilAge: age, monthlyCents: cents }).optional(),
  resume: z
    .strictObject({ fromAge: age.optional(), monthlyCents: cents.optional(), untilAge: age })
    .optional()
});
type Path = z.infer<typeof stop>;
const higher = (a: bigint, b: bigint) => (a > b ? a : b);
const apply = (balance: bigint, factor: bigint) => (balance * factor + 5000n) / 10000n;
const pensionAt = (p: z.infer<typeof benefit>, year: number) =>
  p.kind === 'specified' && year >= p.fromAge ? BigInt(p.monthlyCents) : 0n;

function schedule(i: Plan, path: Path) {
  const start = Math.max(i.currentAge, path.stopAge);
  const movingAt = i.move?.when === 'stop' ? path.stopAge : i.move?.when;
  const rates = new Map(i.returnsByAge.map((r) => [r.age, r.bps]));
  if (
    (path.firstYearSavingCents !== undefined && (path.pauseMonths || start <= i.currentAge)) ||
    start >= i.planThroughAge ||
    path.pauseMonths > (start - i.currentAge) * 12 ||
    (movingAt !== undefined && (movingAt < start || movingAt >= i.planThroughAge)) ||
    (path.resume && path.partTime) ||
    (path.resume &&
      (path.resume.fromAge === undefined ||
        path.resume.monthlyCents === undefined ||
        path.resume.fromAge <= start ||
        path.resume.fromAge >= path.resume.untilAge)) ||
    i.nominalExpenses.some((e) => e.fromAge < start)
  )
    throw Error('Check retirement event dates');
  let spending = BigInt(i.monthlySpendingCents);
  let relocated = BigInt(i.move?.monthlySpendingCents ?? 0);
  const rows = [];
  for (let year = i.currentAge; year < i.planThroughAge; year++) {
    const changed = movingAt !== undefined && year >= movingAt;
    const partnerPay =
      i.partner?.pay && year < i.partner.pay.untilAge ? BigInt(i.partner.pay.monthlyCents) : 0n;
    const partnerPension = i.partner ? pensionAt(i.partner.pension, year) : 0n;
    const pension = pensionAt(i.pension, year);
    const pay =
      path.partTime && year < path.partTime.untilAge
        ? BigInt(path.partTime.monthlyCents)
        : path.resume && year >= path.resume.fromAge! && year < path.resume.untilAge
          ? BigInt(path.resume.monthlyCents!)
          : 0n;
    for (let m = 1; m <= 12; m++) {
      const month = (year - start) * 12 + m;
      const factor = m === 12 ? 10000n + BigInt(rates.get(year) ?? i.annualNetReturnBps) : 10000n;
      if (month <= 0) {
        rows.push({
          year,
          m,
          month,
          factor,
          deposit: (year - i.currentAge) * 12 + m > path.pauseMonths,
          fixed: year === i.currentAge ? path.firstYearSavingCents : undefined
        } as const);
        continue;
      }
      let expense = changed ? relocated : spending;
      if (year === movingAt && m === 1) expense += BigInt(i.move!.movingCostCents);
      for (const e of i.nominalExpenses) {
        const elapsed = (year - e.fromAge) * 12 + m - e.monthOfAge;
        if (elapsed >= 0 && elapsed < e.months) expense += BigInt(e.monthlyCents);
      }
      rows.push({
        year,
        m,
        month,
        factor,
        expense,
        pension,
        pay,
        partnerPay,
        partnerPension,
        income: pension + pay + partnerPay + partnerPension
      } as const);
    }
    const inflation = 10000n + BigInt(i.annualInflationBps);
    spending = apply(spending, inflation);
    relocated = apply(relocated, inflation);
  }
  return rows;
}

function project(i: Plan, path: Path, details: boolean) {
  const rows = schedule(i, path);
  const saving = rows.filter((r) => r.deposit !== undefined);
  const retired = rows.filter((r) => r.expense !== undefined);
  const floor = BigInt(i.floorCents);
  // Invert each rounded year-end return, including the floor before and after it.
  let required = floor;
  for (let j = retired.length - 1; j >= 0; j--) {
    const r = retired[j];
    const beforeReturn = higher(floor, (required * 10000n - 5000n + r.factor - 1n) / r.factor);
    required = higher(floor, beforeReturn + r.expense - r.income);
  }
  function accumulate(contribution: bigint) {
    let balance = BigInt(i.principalCents);
    for (const r of saving) {
      balance =
        apply(balance, r.factor) +
        (r.fixed !== undefined ? BigInt(r.fixed) : r.deposit ? contribution : 0n);
    }
    return balance;
  }
  const saved = accumulate(BigInt(i.monthlySavingCents));
  let minimum: bigint | null = null;
  if (details && saving.some((r) => r.deposit && r.fixed === undefined)) {
    let lo = 0n,
      hi = required;
    while (lo < hi) {
      const mid = (lo + hi) / 2n;
      if (accumulate(mid) >= required) hi = mid;
      else lo = mid + 1n;
    }
    minimum = lo;
  }
  let balance = saved;
  let firstShortfallMonth: number | null = null;
  const periods = [];
  for (const r of retired) {
    const opening = balance;
    const row = settleRetirementMonth(opening, r.income, r.expense, floor);
    balance = apply(row.balance, r.factor);
    const shortfall = higher(row.unfunded, floor - balance);
    if ((shortfall > 0n || opening < floor) && firstShortfallMonth === null)
      firstShortfallMonth = r.month;
    if (details)
      periods.push({
        month: r.month,
        age: r.year,
        monthOfAge: r.m,
        openingCents: String(opening),
        pensionCents: String(r.pension),
        payCents: String(r.pay),
        partnerPayCents: String(r.partnerPay),
        partnerPensionCents: String(r.partnerPension),
        spendingCents: String(r.expense),
        requiredFromAssetsCents: String(row.neededFromAssets),
        shortfallCents: String(higher(shortfall, floor - opening)),
        returnCents: String(balance - row.balance),
        endingCents: String(balance)
      });
  }
  return {
    stopAge: path.stopAge,
    projectedPrincipalCents: String(saved),
    requiredPrincipalCents: String(required),
    gapCents: String(higher(0n, required - saved)),
    firstShortfallMonth,
    endingCents: String(balance),
    fundedMonths: (firstShortfallMonth ?? retired.length + 1) - 1,
    ...(details
      ? {
          minimumMonthlySavingCents: minimum?.toString() ?? null,
          additionalMonthlyCents:
            minimum === null ? null : String(higher(0n, minimum - BigInt(i.monthlySavingCents))),
          budgetMarginCents:
            minimum !== null && i.monthlyBudgetCents !== undefined
              ? String(BigInt(i.monthlyBudgetCents) - minimum)
              : null,
          periods
        }
      : {})
  };
}

export function retirementScenario(raw: unknown) {
  const { plan, path } = z.strictObject({ plan: assumptions, path: stop }).parse(raw);
  return project(plan, path, true);
}

const search = z.strictObject({
  plan: assumptions,
  firstAge: age,
  lastAge: age,
  partTime: stop.shape.partTime,
  resume: stop.shape.resume,
  basicMonthlyCents: cents.optional(),
  idealMonthlyCents: cents.optional()
});
export function compareStopAges(raw: unknown) {
  const i = search.parse(raw);
  if (
    i.firstAge < i.plan.currentAge ||
    i.lastAge < i.firstAge ||
    i.lastAge >= i.plan.planThroughAge
  )
    throw Error('Invalid search range');
  // A dated post-work event must not be silently dropped for later candidates.
  const lastEventAge = Math.min(
    i.lastAge,
    typeof i.plan.move?.when === 'number' ? i.plan.move.when : i.lastAge,
    ...i.plan.nominalExpenses.map((event) => event.fromAge)
  );
  if (lastEventAge < i.firstAge) throw Error('Expenses must be in the retirement window');
  function check(plan: Plan, work: Partial<Path> = {}) {
    const lastTestedAge = Math.min(
      lastEventAge,
      (work.resume?.fromAge ?? work.partTime?.untilAge ?? i.lastAge + 1) - 1
    );
    if (lastTestedAge < i.firstAge) throw Error('No eligible age in the requested window');
    const candidates = [];
    for (let stopAge = i.firstAge; stopAge <= lastTestedAge; stopAge++) {
      const row = project(plan, { stopAge, pauseMonths: 0, ...work }, false);
      candidates.push(row);
    }
    const index = candidates.findIndex((r) => r.firstShortfallMonth === null);
    return {
      lastTestedAge,
      earliestAge: candidates[index]?.stopAge ?? null,
      atLowerBound: index === 0,
      previousFailure: candidates[index - 1] ?? null,
      candidates
    };
  }
  const full = check(i.plan);
  const partTime = i.partTime ? check(i.plan, { partTime: i.partTime }) : null;
  const resume = i.resume;
  const breakPlan = !resume
    ? null
    : resume.fromAge === undefined || resume.monthlyCents === undefined
      ? {
          status: 'coverage-only',
          months: full.candidates.map((c) => ({ stopAge: c.stopAge, fundedMonths: c.fundedMonths }))
        }
      : { status: 'temporary-break', ...check(i.plan, { resume }) };
  return {
    full,
    partTime,
    breakPlan,
    yearsEarlier:
      partTime?.earliestAge != null && full.earliestAge !== null
        ? full.earliestAge - partTime.earliestAge
        : null,
    basic:
      i.basicMonthlyCents === undefined
        ? null
        : check({ ...i.plan, monthlySpendingCents: i.basicMonthlyCents }),
    ideal:
      i.idealMonthlyCents === undefined
        ? null
        : check({ ...i.plan, monthlySpendingCents: i.idealMonthlyCents })
  };
}
