import type { planningPreview, planningExamples } from '../finance/planning/workbench.mts';

type Result = ReturnType<typeof planningPreview>;
const money = (value: string | number) =>
  (Number(value) / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' 元';
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

export function planningPanel(call: <T>(body: unknown) => Promise<T>) {
  const panel = el('dialog');
  panel.id = 'planning-panel';
  panel.setAttribute('aria-label', '财富与人生试算');
  let sequence = 0;
  const action = (text: string, fn: () => void) => {
    const button = el('button', text);
    button.type = 'button';
    button.onclick = fn;
    return button;
  };
  const header = el('header');
  const life = el('section');
  const wealth = el('section');
  const select = (personal: boolean) => {
    life.hidden = !personal;
    wealth.hidden = personal;
    personalButton.setAttribute('aria-pressed', String(personal));
    financeButton.setAttribute('aria-pressed', String(!personal));
  };
  const financeButton = action('财富', () => select(false));
  const personalButton = action('人生', () => select(true));
  header.append(
    financeButton,
    personalButton,
    action('关闭并清空', () => panel.close())
  );
  const summary = el('section');
  summary.setAttribute('role', 'status');
  const form = el('form');
  form.autocomplete = 'off';
  form.noValidate = true;
  const fields = el('div');
  fields.className = 'plan-fields';
  const field = (parent: HTMLElement, title: string, optional = false) => {
    const label = el('label', title);
    const input = el('input');
    input.required = !optional;
    input.inputMode = 'decimal';
    input.pattern = '(0|[1-9][0-9]{0,8})([.][0-9]{1,2})?';
    label.append(input);
    parent.append(label);
    return input;
  };
  const principal = field(fields, '养老可用本金（元）');
  const saving = field(fields, '每月储蓄（元）');
  const spending = field(fields, '退休月支出（元）');
  const budget = field(fields, '每月可用结余（可选）', true);
  const now = field(fields, '当前年龄');
  const stop = field(fields, '停工年龄');
  const until = field(fields, '规划至几岁前');
  const pensionLabel = el('label', '养老金');
  const pension = el('select');
  pension.required = true;
  for (const [text, value] of [
    ['请选择', ''],
    ['暂不计入', 'excluded'],
    ['按起领年龄计入', 'specified']
  ])
    pension.add(new Option(text, value));
  pensionLabel.append(pension);
  fields.append(pensionLabel);
  const starts = field(fields, '起领年龄');
  const amount = field(fields, '每月养老金（元）');
  const showPension = () => {
    for (const input of [starts, amount]) {
      input.disabled = pension.value !== 'specified';
      input.parentElement!.hidden = input.disabled;
    }
  };
  pension.onchange = showPension;
  showPension();
  for (const input of [now, stop, until, starts]) {
    input.pattern = '(0|[1-9][0-9]{0,2})';
    input.inputMode = 'numeric';
  }
  const goal = el('label', '想给什么长期目标留出时间？有哪些条件不能牺牲？');
  const note = el('textarea');
  note.placeholder = '仅在本页保留，可只写想法。';
  goal.append(note);
  life.append(goal, el('p', '如需比较收入变化，请在财富页填入一份基线。两页共用下方选项。'));
  wealth.append(fields);
  const change = el('div');
  const loss = field(change, '前 12 个月每月少收入（元，可选）', true);
  const reset = () => {
    sequence++;
    summary.replaceChildren();
  };
  const submit = el('button', '试算');
  const compare = action('停存一年', () => {
    loss.value = saving.value;
    reset();
    calculate();
  });
  const cancel = action('恢复原方案', () => {
    loss.value = '';
    reset();
    calculate();
  });
  const calculate = async () => {
    if (!form.checkValidity()) {
      select(false);
      form.reportValidity();
      return;
    }
    const stamp = ++sequence;
    summary.textContent = '正在试算…';
    try {
      const result = await call<Result>({
        principal: principal.value,
        monthlySaving: saving.value,
        monthlySpending: spending.value,
        currentAge: Number(now.value),
        stopAge: Number(stop.value),
        planThroughAge: Number(until.value),
        ...(budget.value ? { budget: budget.value } : {}),
        pension:
          pension.value === 'specified'
            ? { kind: 'specified', fromAge: Number(starts.value), monthly: amount.value }
            : { kind: 'excluded' },
        ...(loss.value ? { firstYearIncomeLoss: loss.value } : {})
      });
      if (stamp !== sequence) return;
      const scenario = result.comparison;
      summary.replaceChildren(
        el('h3', '原方案缺口 ' + money(result.gap)),
        el(
          'p',
          '目标 ' +
            money(result.target) +
            '，预计积累 ' +
            money(result.projected) +
            '。每月需存 ' +
            money(result.minimum) +
            (result.budgetMargin === null
              ? '，可负担金额待核实。'
              : '，预算扣除后余 ' + money(result.budgetMargin) + '。')
        )
      );
      if (scenario) {
        const details = el('details');
        details.append(el('summary', '逐月核对第 1–12 月'));
        for (const item of scenario.months)
          details.append(
            el(
              'p',
              '第 ' + item.month + ' 月　' + money(item.baseline) + ' → ' + money(item.changed)
            )
          );
        summary.append(
          el('h3', '调整后缺口 ' + money(scenario.gap) + '，增加 ' + money(scenario.delta)),
          details
        );
      }
      summary.append(
        el(
          'p',
          result.earliestAge === null
            ? '原方案在区间内未达标。'
            : '原方案最早可覆盖至规划终点的停工年龄为 ' +
                result.earliestAge +
                ' 岁' +
                (result.atLowerBound ? '（搜索下界）。' : '。')
        )
      );
      panel.scrollTop = 0;
    } catch {
      if (stamp === sequence)
        summary.textContent =
          '本次未能试算。请核对年龄顺序，月收入减幅不能超过月储蓄。若仍未恢复，请重新打开工作台。';
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    void calculate();
  };
  form.oninput = (e) => {
    if (e.target !== note) reset();
  };
  const sample = action('载入 50 万元合成家庭', () => {
    reset();
    select(false);
    principal.value = '180000';
    saving.value = '3000';
    spending.value = '8000';
    now.value = '50';
    stop.value = '60';
    until.value = '70';
    pension.value = 'specified';
    showPension();
    starts.value = '65';
    amount.value = '3000';
    budget.value = loss.value = '';
    void calculate();
  });
  const examples = el('details');
  examples.append(el('summary', '为什么不能拿全部资产做养老本金？'));
  examples.ontoggle = async () => {
    if (!examples.open || examples.childElementCount > 1) return;
    const body = el('p', '正在核对…');
    examples.append(body);
    try {
      const v = await call<ReturnType<typeof planningExamples>>({ example: true });
      body.textContent =
        '合成例子一，10 万元扣除 3 万备用金和 2 万学费，剩 ' +
        v.availableYuan +
        ' 元。例子二，30 万元中 24 万受限，6 万现金保留 5 万底线。每月净入 4,000 元，第 ' +
        v.bindingMonth +
        ' 月另付 2 万，未来 12 个月最多每月多存 ' +
        v.additionalYuan +
        ' 元。例子三，50 万元扣除 12 万备用金和 20 万学费，剩 18 万元。';
    } catch {
      body.textContent = '暂时无法核对。';
    }
  };
  select(false);
  form.append(life, wealth, change, submit, compare, cancel);
  panel.append(
    header,
    el('p', '按零收益、零通胀试算。前一年少收入的部分等额少存，生活费另有来源。结果仅供核对。'),
    summary,
    form,
    sample,
    examples,
    el(
      'small',
      '金额和年龄仅交给当前工作台试算。想法留在本页，不调用模型，不写入账本、记忆或对话。关闭即清空。'
    )
  );
  const clear = () => panel.close();
  window.addEventListener('pagehide', clear, { once: true });
  panel.onclose = () => {
    window.removeEventListener('pagehide', clear);
    sequence++;
    panel.remove();
  };
  document.body.append(panel);
  panel.showModal();
}
