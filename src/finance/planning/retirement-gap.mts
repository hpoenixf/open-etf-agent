const fail = (code: string): never => {
  throw new Error(code);
};

function object(input: unknown, keys: readonly string[], code: string): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return fail(code);
  const row = input as Record<string, unknown>;
  if (Object.keys(row).some((key) => !keys.includes(key))) return fail(code);
  return row;
}
function age(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 125)
    return fail('RETIREMENT_AGE');
  return value;
}
function cents(value: unknown) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/.test(value))
    return fail('RETIREMENT_AMOUNT');
  const [major, minor = ''] = value.split('.');
  return BigInt(major) * 100n + BigInt(minor.padEnd(2, '0'));
}
const positive = (value: bigint) => (value > 0n ? value : 0n);

type Pension =
  { kind: 'excluded' } | { kind: 'specified'; startsAtAge: number; monthlyCents: bigint };
function pension(input: unknown): Pension {
  const p = object(input, ['kind', 'startsAtAge', 'monthlyAmount'], 'RETIREMENT_PENSION');
  if (p.kind === 'excluded' && Object.keys(p).length === 1) return { kind: 'excluded' };
  if (p.kind !== 'specified') return fail('RETIREMENT_PENSION');
  return {
    kind: 'specified',
    startsAtAge: age(p.startsAtAge),
    monthlyCents: cents(p.monthlyAmount)
  };
}

function pause(input: unknown, savingMonths: number) {
  if (input === undefined) return null;
  const p = object(
    input,
    ['firstMonth', 'lastMonth', 'livingCostsFundedSeparately'],
    'RETIREMENT_PAUSE'
  );
  const { firstMonth, lastMonth } = p;
  if (
    p.livingCostsFundedSeparately !== true ||
    typeof firstMonth !== 'number' ||
    !Number.isInteger(firstMonth) ||
    firstMonth < 1 ||
    typeof lastMonth !== 'number' ||
    !Number.isInteger(lastMonth) ||
    lastMonth < firstMonth ||
    lastMonth > savingMonths
  )
    return fail('RETIREMENT_PAUSE');
  return { firstMonth, lastMonth, livingCostsFundedSeparately: true };
}

// Income and spending settle together. A later surplus cannot pay an earlier deficit.
export function settleRetirementMonth(
  opening: bigint,
  income: bigint,
  spending: bigint,
  floor = 0n
) {
  const net = opening + income - spending;
  return {
    neededFromAssets: positive(spending - income),
    unfunded: positive(floor - net),
    balance: positive(net)
  };
}

// Zero-return and zero-inflation model only. Required starting principal is
// the largest cumulative withdrawal need, not the final sum after later income.
export function projectRetirementGap(input: unknown) {
  const i = object(
    input,
    [
      'schemaVersion',
      'currency',
      'annualNetReturnBps',
      'annualInflationBps',
      'currentAge',
      'stopWorkAge',
      'planThroughAge',
      'availableRetirementPrincipal',
      'monthlySaving',
      'monthlySpending',
      'pension',
      'savingPause'
    ],
    'RETIREMENT_INPUT'
  );
  if (i.schemaVersion !== 'retirement-gap@1' || i.currency !== 'CNY')
    return fail('RETIREMENT_CONTRACT');
  if (i.annualNetReturnBps !== 0 || i.annualInflationBps !== 0)
    return fail('RETIREMENT_ONLY_ZERO_RETURN_AND_INFLATION');
  const currentAge = age(i.currentAge);
  const stopWorkAge = age(i.stopWorkAge);
  const planThroughAge = age(i.planThroughAge);
  const projectionStartAge = Math.max(currentAge, stopWorkAge);
  if (planThroughAge <= projectionStartAge) return fail('RETIREMENT_TIME_WINDOW');
  const available = cents(i.availableRetirementPrincipal);
  const monthlySaving = cents(i.monthlySaving);
  const spending = cents(i.monthlySpending);
  const choice = pension(i.pension);
  const workingMonths = (projectionStartAge - currentAge) * 12;
  const savingPause = pause(i.savingPause, workingMonths);
  const pausedMonths = savingPause
    ? Array.from(
        { length: savingPause.lastMonth - savingPause.firstMonth + 1 },
        (_, j) => savingPause.firstMonth + j
      )
    : [];
  const paidSavingMonths = workingMonths - pausedMonths.length;
  const projectedPrincipal = available + BigInt(paidSavingMonths) * monthlySaving;
  const retirementMonths = (planThroughAge - projectionStartAge) * 12;
  let runningNeed = 0n;
  let required = 0n;
  let balance = projectedPrincipal;
  let unpaid = 0n;
  let pensionBridgeMonths = 0;
  let pensionBridgeSpending = 0n;
  let firstUnfundedMonth: number | null = null;
  const periods = [];
  for (let j = 0; j < retirementMonths; j++) {
    const ageYears = projectionStartAge + Math.floor(j / 12);
    const income =
      choice.kind === 'specified' && ageYears >= choice.startsAtAge ? choice.monthlyCents : 0n;
    if (choice.kind === 'specified' && ageYears < choice.startsAtAge) {
      pensionBridgeMonths++;
      pensionBridgeSpending += spending;
    }
    runningNeed += spending - income;
    if (runningNeed > required) required = runningNeed;
    const {
      neededFromAssets,
      unfunded,
      balance: closing
    } = settleRetirementMonth(balance, income, spending);
    const month = j + 1;
    if (unfunded > 0n && firstUnfundedMonth === null) firstUnfundedMonth = month;
    unpaid += unfunded;
    const opening = balance;
    balance = closing;
    periods.push({
      month,
      ageYears,
      monthIntoAge: (j % 12) + 1,
      openingCents: opening.toString(),
      pensionCents: income.toString(),
      spendingCents: spending.toString(),
      requiredFromAssetsCents: neededFromAssets.toString(),
      unfundedCents: unfunded.toString(),
      endingCents: balance.toString()
    });
  }
  const active = BigInt(paidSavingMonths);
  const minimumMonthly =
    active > 0n ? (positive(required - available) + active - 1n) / active : null;
  const additionalMonthly =
    minimumMonthly === null ? null : positive(minimumMonthly - monthlySaving);

  return {
    schemaVersion: 'retirement-gap-result@1',
    currency: 'CNY',
    unit: 'cents',
    assumptions: {
      annualNetReturnBps: 0,
      annualInflationBps: 0,
      timing: 'save-at-month-end; pension-and-expense-netted-within-month',
      fromAgeInclusive: projectionStartAge,
      throughAgeExclusive: planThroughAge,
      pension:
        choice.kind === 'excluded'
          ? choice
          : {
              kind: choice.kind,
              startsAtAge: choice.startsAtAge,
              monthlyCents: choice.monthlyCents.toString()
            },
      savingPause
    },
    availableRetirementPrincipalCents: available.toString(),
    workingMonths,
    paidSavingMonths,
    pausedMonths,
    contributionCents: monthlySaving.toString(),
    projectedPrincipalCents: projectedPrincipal.toString(),
    requiredPrincipalCents: required.toString(),
    gapCents: positive(required - projectedPrincipal).toString(),
    minimumMonthlySavingCents: minimumMonthly?.toString() ?? null,
    additionalMonthlySavingCents: additionalMonthly?.toString() ?? null,
    pensionBridge:
      choice.kind === 'excluded'
        ? null
        : {
            months: pensionBridgeMonths,
            spendingCents: pensionBridgeSpending.toString()
          },
    retirementMonths,
    firstUnfundedMonth,
    consecutiveFundedMonths:
      firstUnfundedMonth === null ? retirementMonths : firstUnfundedMonth - 1,
    totalUnfundedCents: unpaid.toString(),
    endingBalanceCents: balance.toString(),
    periods
  };
}
