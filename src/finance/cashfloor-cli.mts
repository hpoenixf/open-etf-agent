import { readFileSync } from 'node:fs';
import { cashfloor } from './cashfloor.mts';

const help =
  'Usage: npm run wealth:cashfloor -- [--input FILE|-] [--json]\nDefault: the synthetic 12-month CNY example, no database or model.';
function main(argv: string[]) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(help);
    return;
  }
  let input: string | undefined,
    json = false;
  for (let i = 0; i < argv.length; i++) {
    if (
      argv[i] === '--input' &&
      input === undefined &&
      argv[i + 1] &&
      !argv[i + 1].startsWith('--')
    )
      input = argv[++i];
    else if (argv[i] === '--json' && !json) json = true;
    else throw new Error(help);
  }
  const result = cashfloor(
    JSON.parse(
      readFileSync(
        input === '-' ? 0 : (input ?? new URL('../../fixtures/cashfloor.json', import.meta.url)),
        'utf8'
      )
    )
  );
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(input ? '自定义月末试算（人民币）' : '合成示例：未来 12 个月的月末现金（人民币）');
  if (result.openingFunding) {
    const f = result.openingFunding;
    console.log(
      `截至 ${f.asOf}：列示资金共 ${f.listedAssetsTotal} 元，计入期初现金 ${f.countedLiquidCash} 元，受限未计 ${f.excludedRestricted} 元。`
    );
    console.log(`测算月份：${f.firstCashflowMonth} 至 ${f.lastCashflowMonth}。`);
    for (const asset of f.assets) {
      const treatment = asset.countedAtOpening
        ? '计入期初现金'
        : `不计入，最早可用：${asset.availableFrom ?? '未知'}`;
      console.log(
        `资金 ${asset.id}：${asset.amount} 元，${treatment}。来源：${asset.source.reference}（${asset.source.kind}）`
      );
    }
    console.log('受限资产到期不会自动计入；如已确认到账，请只在到账月列一次。');
  }
  console.log('每月最多可再存 ' + result.monthlyAdditional + ' 元；不包含已有划拨。');
  if (result.bindingMonth === 0) console.log('期初低于底线 ' + result.openingShortfall + ' 元。');
  else console.log('限制追加额的是第 ' + result.bindingMonth + ' 个月。');
  for (const m of result.months)
    console.log(
      '第 ' +
        m.month +
        ' 月：原余额 ' +
        m.beforeAdditional +
        '，追加后 ' +
        m.afterAdditional +
        '，原计划缺口 ' +
        m.baselineShortfall +
        '。事件：' +
        (m.events.map((e) => e.id).join('、') || '无')
    );
  if (result.ignoredUnconfirmedIncome.length)
    console.log('未计入的未确认收入：' + result.ignoredUnconfirmedIncome.join('、'));
  console.log('只计算月末；不保证月中余额，也不推定第 13 个月以后的储蓄能力。');
}
try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Invalid input');
  process.exitCode = 1;
}
