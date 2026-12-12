import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { mountHomeRecommendations } from '../src/gui/home-recommendations.mjs';
import { mountOwnerMemory } from '../src/gui/owner-memory.mjs';
import {
  mountScheduleManagementPage,
  readScheduleManagement
} from '../src/gui/schedule-management-page.mjs';

const src = await readFile(new URL('../src/gui/gui.mjs', import.meta.url), 'utf8');
const html = await readFile(new URL('../src/gui/index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/gui/gui.css', import.meta.url), 'utf8');
const nodes = () => new Map();
function boot({ realSelect = false } = {}) {
  const list = nodes(),
    values = new Map(),
    calls = [],
    media = new Map();
  const make = (tag) => ({
    tag,
    value: '',
    hidden: false,
    children: [],
    dataset: {},
    listeners: {},
    attrs: {},
    classList: { add() {} },
    reset() {},
    get ownerDocument() {
      return { createElement: make };
    },
    scrollTop: 0,
    style: {
      setProperty(name, value) {
        this[name] = value;
      },
      removeProperty(name) {
        delete this[name];
      }
    },
    get childElementCount() {
      return this.children.length;
    },
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    before(node) {
      this.previousSibling = node;
    },
    addEventListener(name, fn) {
      this.listeners[name] = fn;
    },
    querySelectorAll() {
      return [];
    },
    getBoundingClientRect() {
      return { top: 0, bottom: 600 };
    },
    getAttribute(name) {
      return this.attrs[name] ?? null;
    },
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
      this.listeners.close?.();
    },
    removeAttribute(name) {
      delete this[name];
    },
    querySelector() {
      return get('summary-focus');
    },
    focus() {
      this.focused = true;
    },
    dispatchEvent(event) {
      this.listeners[event.type]?.(event);
    }
  });
  const get = (id) => {
    if (!list.has(id)) list.set(id, make());
    return list.get(id);
  };
  const storage = {
    getItem(k) {
      return values.get(k) ?? null;
    },
    setItem(k, v) {
      values.set(k, v);
    },
    removeItem(k) {
      values.delete(k);
    }
  };
  const context = createContext({
    mountHomeRecommendations,
    mountOwnerMemory,
    mountScheduleManagementPage,
    readScheduleManagement,
    document: {
      getElementById: get,
      querySelectorAll() {
        return [];
      },
      createComment(text) {
        return { textContent: text };
      },
      createElement: make
    },
    window: {
      localStorage: storage,
      matchMedia(query) {
        if (!media.has(query)) media.set(query, { matches: false, addEventListener() {} });
        return media.get(query);
      }
    },
    sessionStorage: storage,
    calls,
    crypto: {
      randomUUID() {
        return '01234567-89ab-cdef-0123-456789abcdef';
      }
    },
    setTimeout: () => null,
    clearTimeout() {},
    Event: globalThis.Event,
    location: { hash: '' }
  });
  const start = src.lastIndexOf('\ntry {\n  initWorkbench();');
  assert.ok(start > 0);
  runInContext(src.slice(0, start).replace(/^import[^\n]*\n/gm, ''), context);
  const run = (code) => runInContext(code, context);
  run(`state.conversation='test-conv'; state.workspace={mode:'live-research',projectId:'test-project',conversations:[],sources:[],
 liveNotice:{freeform:true},capabilities:['deep-research'],reasoningEffort:{status:'available',options:['low','high','max','medium']}};
 api=async(path,body)=>{if(path==='/api/workspace')return {projectId:state.workspace.projectId,conversations:state.workspace.conversations}; calls.push(JSON.parse(JSON.stringify({path,body}))); if(calls.length===1)throw new Error('RETRY');};`);
  if (!realSelect) run('select=async()=>{}');
  get('source').value = '';
  get('research-depth').value = 'auto';
  get('pdf-file').files = [];
  return { get, run, calls, media };
}
test('only verified owner capabilities display known provider choices; default is omitted', () => {
  const { get, run } = boot();
  run('configureEffortPicker()');
  assert.equal(get('reasoning-effort-picker').hidden, false);
  assert.deepEqual(
    get('reasoning-effort').children.map((x) => x.value),
    ['', 'low', 'high', 'max']
  );
  get('reasoning-effort').value = 'medium';
  assert.equal(run('Object.hasOwn(formDraft(),"reasoningEffort")'), false);
  get('reasoning-effort').value = 'high';
  assert.equal(run('formDraft().reasoningEffort'), 'high');
  run("state.workspace.reasoningEffort.status='unverified'; configureEffortPicker()");
  assert.equal(get('reasoning-effort-picker').hidden, true);
  assert.equal(get('reasoning-effort').value, '');
  assert.equal(run('Object.hasOwn(formDraft(),"reasoningEffort")'), false);
  run(
    "state.workspace.reasoningEffort.status='available'; state.workspace.liveNotice.freeform=false; configureEffortPicker()"
  );
  assert.equal(get('reasoning-effort-picker').hidden, true);
});
test('effort and research depth persist in drafts, and immutable retry does not change either field', async () => {
  const { get, run, calls } = boot();
  run('configureEffortPicker()');
  get('reasoning-effort').value = 'max';
  get('research-depth').value = 'standard';
  get('question').value = 'Synthetic question';
  run('saveDraft()');
  get('reasoning-effort').value = '';
  get('research-depth').value = 'auto';
  run('restoreDraft()');
  assert.equal(get('reasoning-effort').value, 'max');
  assert.equal(get('research-depth').value, 'standard');
  const submit = get('composer').listeners.submit;
  await submit({ preventDefault() {} });
  assert.equal(get('reasoning-effort').disabled, true);
  get('reasoning-effort').value = 'low';
  get('research-depth').value = 'deep';
  await submit({ preventDefault() {} });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body, calls[1].body);
  assert.equal(calls[0].body.reasoningEffort, 'max');
  assert.equal(calls[0].body.researchDepth, 'standard');
  assert.equal(get('reasoning-effort').value, '');
  assert.equal(get('research-depth').value, 'auto');
  get('question').value = 'Another turn, no explicit effort';
  await submit({ preventDefault() {} });
  assert.equal(Object.hasOwn(calls[2].body, 'reasoningEffort'), false);
});
test('one explicit Skill menu, a visible clear affordance and native Escape handling', () => {
  const { get, run } = boot();
  assert.equal((html.match(/id="chart-skill"/g) ?? []).length, 1);
  assert.match(html, /<details id="research-settings"[^>]*>/);
  assert.match(html, /<details id="pdf-picker"[^>]*>/);
  assert.doesNotMatch(html, /<details id="(?:pdf-picker|research-settings)"[^>]*\bopen\b/);
  assert.match(
    html,
    /<option value="auto">自动<\/option><option value="standard">标准研究<\/option><option value="deep">深度研究<\/option>/
  );
  get('chart-skill-picker').open = true;
  get('chart-skill').value = 'financial-chart@1';
  get('chart-skill').listeners.change();
  assert.equal(get('chart-skill-toggle').textContent, '金融图表');
  assert.equal(get('chart-skill-clear').hidden, false);
  assert.equal(run('formDraft().chartSkill'), 'financial-chart@1');
  assert.equal(get('chart-skill-picker').open, false);
  get('chart-skill-clear').listeners.click();
  assert.equal(get('chart-skill-toggle').textContent, '选工具');
  assert.equal(get('chart-skill-clear').hidden, true);
  get('research-settings').open = true;
  let handled = false;
  get('research-settings').listeners.keydown({
    key: 'Escape',
    preventDefault() {
      handled = true;
    }
  });
  assert.equal(handled, true);
  assert.equal(get('research-settings').open, false);
  assert.equal(get('summary-focus').focused, true);
});
test('History only reports authoritative request and wire status, not provider adoption', () => {
  const { run } = boot();
  assert.match(
    run("effortHistory({requested:'max',serialized:'high'})"),
    /请求 最高 · 已写入请求 高；提供方实际采用情况未确认/
  );
  assert.match(run("effortHistory({requested:'high'})"), /未记录发送值/);
  assert.equal(run("effortHistory({requested:'medium',serialized:'high'})"), null);
  assert.equal(run('effortHistory(undefined)'), null);
});

test('daily forms live in one initially hidden template; the sidebar points to the full page', () => {
  assert.doesNotMatch(html, /<summary class="daily-capsule"/);
  assert.match(
    html,
    /id="schedule-management-link"[^>]*aria-controls="schedule-management-page"[^>]*hidden/
  );
  assert.match(html, /<section id="schedule-management-page"[^>]*hidden/);
  for (const id of ['daily-form', 'daily-digest-form']) {
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) ?? []).length, 1);
  }
});

test('schedule management serializes current reads and ignores a stale optional response after reopening', async () => {
  const { get, run, calls } = boot();
  run(`state.workspace.capabilities=['daily-watch'];
    const main = Promise.withResolvers(), staleDetail = Promise.withResolvers(),
      currentMain = Promise.withResolvers();
    const gates = [main.promise, staleDetail.promise, currentMain.promise];
    let active=0, peak=0;
    api=async path=>{
      const index=calls.push(path)-1;
      active++;
      peak=Math.max(peak,active);
      try {
        if(index<gates.length)return await gates[index];
        throw Error('OPTIONAL_DAILY_WATCH_UNAVAILABLE');
      }finally{active--;}
    };`);
  const flush = () => new Promise((done) => setImmediate(done));
  const list = '/api/schedule-management',
    details = '/api/daily-watch';
  get('schedule-management-link').listeners.click();
  await flush();
  assert.equal(get('main').dataset.scheduleView, 'manage');
  assert.deepEqual(calls, [list]);
  assert.equal(run('active'), 1);

  run("main.resolve({schemaVersion:'schedule-management-view@1',items:[]})");
  await flush();
  assert.deepEqual(calls, [list, details]);
  assert.equal(run('active'), 1);

  run('leaveSchedule()');
  assert.equal(get('schedule-management-page').hidden, true);
  get('schedule-management-link').listeners.click();
  await flush();
  assert.deepEqual(calls, [list, details]);
  assert.equal(get('schedule-digest-link').hidden, true);

  run('staleDetail.resolve({items:[],digest:{available:true}})');
  await flush();
  assert.deepEqual(calls, [list, details, list]);
  assert.equal(get('schedule-digest-link').hidden, true);
  assert.equal(run('active'), 1);

  run(`currentMain.resolve({schemaVersion:'schedule-management-view@1',items:
    Array.from({length:9},(_,i)=>({kind:'daily-watch',id:'fixture-'+i,title:'任务 '+i,state:'enabled'}))
  })`);
  await flush();
  assert.deepEqual(calls, [list, details, list, details]);
  assert.equal(run('peak'), 1);
  assert.equal(run('active'), 0);
  const [, , status, , rows] = get('schedule-management-pane').children;
  assert.equal(rows.children.length, 9);
  assert.match(status.textContent, /共 9 项任务.*暂时无法读取追踪详情/);
  assert.equal(get('schedule-digest-link').hidden, true);
  run('leaveSchedule()');
  assert.equal(get('schedule-management-page').hidden, true);
  assert.deepEqual(calls, [list, details, list, details]);
});

test('a stale list timeout releases the next management read without fetching stale details', async () => {
  const { get, run, calls } = boot();
  run(`state.workspace.capabilities=['daily-watch'];
    const timedOut = Promise.withResolvers();
    api=async(path,_body,timeout)=>{
      calls.push(path+':'+timeout);
      if(calls.length===1)return await timedOut.promise;
      if(path==='/api/schedule-management')return {schemaVersion:'schedule-management-view@1',items:[]};
      return {items:[]};
    };`);
  const open = get('schedule-management-link').listeners.click;
  const flush = () => new Promise((done) => setImmediate(done));
  open();
  run('leaveSchedule()');
  open();
  await flush();
  assert.deepEqual(calls, ['/api/schedule-management:8000']);
  run("timedOut.reject(Object.assign(Error('fixture deadline'),{name:'TimeoutError'}))");
  await flush();
  assert.deepEqual(calls, [
    '/api/schedule-management:8000',
    '/api/schedule-management:8000',
    '/api/daily-watch:8000'
  ]);
  const [, , status] = get('schedule-management-pane').children;
  assert.equal(status.textContent, '还没有定时任务。');
});

test('transcript separates user question, rendered answer, and neutral optional settings', () => {
  const { get, run } = boot();
  run(`globalThis.renderMarkdown=(doc,value)=>{const element=doc.createElement('div');element.className='markdown-body';element.textContent=value;return element;};
  state.detail={messages:[{id:'q1',status:'completed',question:'比较黄金 ETF',researchDepth:'deep',effectiveResearchIntent:'deep',
    reasoningEffort:{requested:'max',serialized:'high'}, evidenceAssessment:'unreviewed',
    output:{answer:'原样 Markdown',report:{text:'原样 Markdown'},sources:[{text:'原文'}]}}]};render();`);
  const [turn] = get('transcript').children;
  const [prompt, answer] = turn.children;
  assert.equal(get('intro').hidden, true);
  assert.equal(turn.dataset.turnId, 'q1');
  assert.equal(prompt.attrs['aria-label'], '你的问题');
  assert.equal(prompt.children[1].textContent, '比较黄金 ETF');
  assert.equal(answer.attrs['aria-label'], '研究助手');
  assert.equal(answer.children[0].children[1].textContent, '已完成');
  assert.equal(answer.children[0].children[1].className, 'visually-hidden');
  const disclosure = answer.children.find((x) => x.className === 'research-progress');
  assert.equal(disclosure.open, false);
  const [summary, context] = disclosure.children;
  assert.equal(summary.textContent, '研究进度');
  assert.match(context.children[0].textContent, /实际路线：深度研究/);
  assert.match(context.children[1].textContent, /已写入请求 高/);
  assert.equal(
    answer.children.find((x) => x.className === 'markdown-body').textContent,
    '原样 Markdown'
  );
  assert.equal(
    answer.children.find((x) => x.className === 'citation-actions').children[0].textContent,
    '核对来源 [1]'
  );
  assert.deepEqual(
    Array.from(
      answer.children.find((x) => x.className === 'turn-actions').children,
      (element) => element.textContent
    ),
    ['复制 Markdown', '下载 Markdown', '导出图片', '复用这个问题']
  );
});

test('transcript keeps active progress and provider rejection visible without burying them in settings', () => {
  const { get, run } = boot();
  run(`state.detail={messages:[{id:'q2',status:'active',working:true,phase:'proposal-sealed',question:'当前任务'},
   {id:'q3',status:'failed',code:'PROVIDER_HTTP_429',question:'需要重试'}]};render();`);
  const [active, failed] = get('transcript').children.map((turn) => turn.children[1]);
  assert.equal(active.children[0].children[1].className, 'state');
  assert.equal(active.children[0].children[1].textContent, '正在处理');
  assert.equal(
    active.children.find((x) => x.className === 'research-progress').children[0].textContent,
    '研究进度'
  );
  assert.match(
    failed.children.find((x) => x.className === 'warning').textContent,
    /PROVIDER_HTTP_429/
  );
});

test('dock lives outside the scrollable reading pane and panel triggers are independently labelled', () => {
  assert.match(html, /<meta name="viewport"[^>]+interactive-widget=resizes-content/);
  assert.match(
    html,
    /<section id="transcript"[^>]*><\/section>\s*<\/div>\s*<div class="composer-dock">\s*<form id="composer">/
  );
  assert.match(
    html,
    /<button id="history-toggle"[^>]+aria-label="会话历史"[^>]+aria-controls="history"/
  );
  assert.match(
    html,
    /<button id="evidence-toggle"[^>]+aria-label="来源与核对"[^>]+aria-controls="desktop-evidence"/
  );
});

test('desktop workbench panels collapse independently and anchor the reading position', () => {
  const { get, run } = boot();
  run('initWorkbench()');
  const pane = get('reading-pane');
  let anchorTop = 110;
  pane.scrollTop = 245;
  pane.querySelectorAll = () => [
    { getBoundingClientRect: () => ({ top: anchorTop, bottom: anchorTop + 20 }) }
  ];
  const evidence = get('desktop-evidence');
  const updateEvidence = evidence.hidden;
  Object.defineProperty(evidence, 'hidden', {
    get() {
      return updateEvidence;
    },
    set(value) {
      anchorTop = value ? 110 : 140;
    }
  });
  assert.equal(get('history').hidden, false);
  get('evidence-toggle').listeners.click();
  assert.equal(get('evidence-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(pane.scrollTop, 275);
  get('history-toggle').listeners.click();
  assert.equal(get('history').hidden, true);
  assert.equal(get('evidence-toggle').getAttribute('aria-expanded'), 'true');
  let handled = false;
  get('desktop-evidence').listeners.keydown({
    key: 'Escape',
    preventDefault() {
      handled = true;
    }
  });
  assert.equal(handled, true);
  assert.equal(get('evidence-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(get('evidence-toggle').focused, true);
  assert.equal(pane.scrollTop, 245);
});

test('compact history is closed by default and sources open and dismiss in a dialog', () => {
  const { get, run, media } = boot();
  run(`window.matchMedia('(max-width:700px)').matches=true;
   window.matchMedia('(max-width:930px)').matches=true;
   initWorkbench();`);
  assert.equal(media.size, 2);
  assert.equal(get('history').hidden, true);
  get('history-toggle').listeners.click();
  assert.equal(get('history').hidden, false);
  get('evidence-toggle').listeners.click();
  assert.equal(get('history').hidden, false);
  assert.equal(get('workspace').dataset.evidence, 'false');
  assert.equal(get('evidence-toggle').getAttribute('aria-controls'), 'mobile-evidence');
  assert.equal(get('mobile-evidence').open, true);
  get('close-evidence').listeners.click();
  assert.equal(get('mobile-evidence').open, false);
  assert.equal(get('evidence-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(get('evidence-toggle').focused, true);
});

test('clicking a citation automatically opens the matching evidence panel and keeps the original source', () => {
  const { get, run } = boot();
  const makeSource = () => {
    const fields = { h3: {}, pre: {}, small: {} };
    return {
      fields,
      cloneNode() {
        const clone = makeSource();
        for (const name of Object.keys(fields))
          clone.fields[name].textContent = fields[name].textContent;
        return clone;
      },
      querySelector(name) {
        return fields[name];
      }
    };
  };
  get('evidence-template').content = { cloneNode: makeSource };
  run("initWorkbench(); showEvidence({pdfPage:2,text:'不可变原文',sha256:'receipt'},2)");
  assert.equal(get('evidence-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(get('desktop-evidence').dataset.selected, 'true');
  assert.equal(get('desktop-evidence-content').children[0].fields.pre.textContent, '不可变原文');
  assert.equal(
    get('desktop-evidence-content').children[0].fields.h3.textContent,
    '来源 [2] · PDF 第 2 页'
  );
  get('evidence-toggle').listeners.click();
  assert.equal(get('desktop-evidence').hidden, true);
  get('evidence-toggle').listeners.click();
  assert.equal(get('desktop-evidence-content').children[0].fields.pre.textContent, '不可变原文');
});

test('the host status notice does not claim the app shell’s remaining height', () => {
  const hosted = html.replace('<body>', '<body><p>Fixture host status notice</p>');
  assert.match(hosted, /<body><p>Fixture host status notice<\/p>\s*<header class="masthead"/);
  assert.match(css, /body\{[^}]+display:flex;flex-direction:column\}/);
  assert.match(css, /body > :not\(#workspace\)\{flex:none\}/);
  assert.match(css, /\.workspace\{[^}]+flex:1 1 0;min-height:0/);
  assert.match(css, /\.reading-pane\{min-height:0/);
});

test('the short-viewport toolbar bounds its own scrollable popup without scrolling the workbench', () => {
  const { get, run } = boot();
  assert.match(css, /body\{position:fixed;[^}]+overflow:clip/);
  assert.match(
    css,
    /\.composer-panel \{[^}]+var\(--composer-panel-room,42dvh\)[^}]+overflow: auto; overscroll-behavior: contain/
  );
  const toolbar = get('composer-actions');
  toolbar.getBoundingClientRect = () => ({ top: 119 });
  run('window.visualViewport={offsetTop:5}; fitComposerPanels()');
  assert.equal(toolbar.style['--composer-panel-room'], '100px');
  toolbar.getBoundingClientRect = () => ({ top: 40 });
  run('fitComposerPanels()');
  assert.equal(toolbar.style['--composer-panel-room'], '44px');
});

test('one icon action slot contains the Send, Stop, and toolbar info popover with readable control names', () => {
  const { get } = boot();
  assert.match(
    html,
    /<div id="composer-actions"[\s\S]+<details id="mode-disclosure"[^>]*>\s*<summary aria-label="本次权限与数据说明"/
  );
  assert.match(
    html,
    /<div class="composer-submit-slot">\s*<button id="send" type="submit" aria-label="提交演练"/
  );
  assert.match(html, /<button id="stop" type="button" aria-label="停止研究"[^>]*hidden/);
  get('mode-disclosure').open = true;
  get('pdf-picker').open = true;
  get('mode-disclosure').listeners.toggle();
  assert.equal(get('pdf-picker').open, false);
  let handled = false;
  get('mode-disclosure').listeners.keydown({
    key: 'Escape',
    preventDefault() {
      handled = true;
    }
  });
  assert.equal(handled, true);
  assert.equal(get('mode-disclosure').open, false);
  assert.equal(get('summary-focus').focused, true);
});

const stopFixture = `
 const active={id:'msg-1',runId:'run-1',sourceId:null,status:'active',working:true,question:'原始问题'};
 state.detail={id:'test-conv',messages:[active]};
 let finishCancel;
 let terminal=false;
 api=async(path,body)=>{
   calls.push({path,body});
   if(path.endsWith('/cancel'))return new Promise(resolve=>{finishCancel=resolve;});
   return {id:'test-conv',messages:[terminal?{...active,status:'cancelled',working:false}:active]};
 };
 controls();
`;
test('Stop stays in the composer while the exact request settles; accepted is not a terminal success', async () => {
  const { get, run, calls } = boot();
  run(stopFixture);
  assert.equal(get('stop').hidden, false);
  assert.equal(get('send').hidden, true);
  assert.equal(get('stop').getAttribute('aria-label'), '停止研究');
  const first = get('stop').listeners.click();
  assert.equal(get('stop').getAttribute('aria-disabled'), 'true');
  assert.equal(get('stop').getAttribute('aria-label'), '正在停止…');
  await get('stop').listeners.click();
  assert.deepEqual(
    calls.map((x) => x.path),
    ['/api/conversations/test-conv/messages/msg-1/cancel']
  );
  run("finishCancel({status:'cancel-requested'})");
  await first;
  assert.equal(get('stop').hidden, false);
  assert.equal(get('stop').getAttribute('aria-disabled'), 'true');
  assert.equal(get('notice').hidden, true);
  run('terminal=true');
  await run('refresh()');
  assert.equal(get('stop').hidden, true);
  assert.equal(get('send').hidden, false);
  assert.equal(get('notice').hidden, true);
  assert.equal(run('state.stopping.size'), 0);
});

test('rejected Stop reports an unconfirmed result and remains retryable only while active', async () => {
  const { get, run, calls } = boot();
  run(stopFixture);
  run(`api=async(path,body)=>{
   calls.push({path,body});
   if(path.endsWith('/cancel'))throw Error('STOP_REJECTED');
   return {id:'test-conv',messages:[terminal?{...active,status:'completed',working:false}:active]};
 };`);
  await get('stop').listeners.click();
  assert.match(get('notice').textContent, /未能确认停止/);
  assert.equal(get('stop').getAttribute('aria-disabled'), 'false');
  assert.equal(get('stop').hidden, false);
  run('terminal=true');
  await get('stop').listeners.click();
  assert.equal(get('send').hidden, false);
  assert.equal(get('stop').hidden, true);
  assert.equal(calls.filter((c) => c.path.endsWith('/cancel')).length, 2);
});

test('Stop never uses a foreign, unknown or ambiguous Run; switching does not redirect an in-flight cancel', async () => {
  const { get, run, calls } = boot();
  run(stopFixture);
  run("state.detail={id:'foreign',messages:[active]}; controls()");
  assert.equal(get('stop').hidden, true);
  await get('stop').listeners.click();
  run("state.detail={id:'test-conv',messages:[{...active,code:'RUN_UNKNOWN'}]}; controls()");
  assert.equal(get('stop').hidden, true);
  await get('stop').listeners.click();
  run(
    "state.detail={id:'test-conv',messages:[active,{...active,id:'msg-2',runId:'run-2'}]}; controls()"
  );
  await get('stop').listeners.click();
  assert.equal(calls.length, 0);
  run("state.detail={id:'test-conv',messages:[active]}; controls()");
  const cancel = get('stop').listeners.click();
  run(
    "state.conversation='other'; state.selection++; state.detail={id:'other',messages:[]}; controls(); finishCancel({status:'cancel-requested'})"
  );
  await cancel;
  assert.deepEqual(
    calls.map((x) => x.path),
    ['/api/conversations/test-conv/messages/msg-1/cancel']
  );
  assert.equal(get('stop').hidden, true);
  assert.equal(get('notice').hidden, true);
});

test('the masthead contains only panel navigation, with model mode inside the permission popover', () => {
  const masthead = html.match(/<header class="masthead"[^>]*>([\s\S]*?)<\/header>/);
  assert.ok(masthead);
  assert.equal((masthead[1].match(/<button\b/g) ?? []).length, 2);
  assert.doesNotMatch(masthead[1], /mode-badge|brand-symbol|subbrand/);
  assert.match(html, /<details id="mode-disclosure"[\s\S]*?<p id="mode-badge"/);
});

test('tool picker renders only server catalog entries and carries a selected method through retry', async () => {
  const { get, run, calls } = boot();
  run(`state.workspace.toolCatalog={skills:[{id:'auto',label:'自动'},{id:'market-hotspot-analysis',label:'热点解读'},{id:'long-horizon-analysis',label:'长期视角分析'},{id:'financial-chart@1',label:'金融图表（用户数据）'}],
   tools:[{label:'PDF 附件阅读',note:'上传后可用'},{label:'Exa',note:'公开搜索'}]};configureToolCatalog();`);
  assert.deepEqual(
    get('chart-skill').children.map((o) => o.value),
    ['', 'market-hotspot-analysis', 'long-horizon-analysis', 'financial-chart@1']
  );
  assert.deepEqual(
    get('owner-tool-list').children.map((li) => li.children[0].textContent),
    ['PDF 附件阅读', 'Exa']
  );
  get('chart-skill').value = 'market-hotspot-analysis';
  get('question').value = 'Interpret a public event.';
  const submit = get('composer').listeners.submit;
  await submit({ preventDefault() {} });
  await submit({ preventDefault() {} });
  assert.equal(calls[0].body.skillId, 'market-hotspot-analysis');
  assert.deepEqual(calls[0].body, calls[1].body);
  assert.equal(get('chart-skill').value, '');
});

test('opening a slow conversation hides the welcome and blocks sending; rapid selection ignores stale errors', async () => {
  const { get, run } = boot({ realSelect: true });
  run(
    `const waiting=new Map();api=path=>new Promise((resolve,reject)=>waiting.set(path.split('/').at(-1),{resolve,reject}));`
  );
  const older = run("select('slow')");
  assert.equal(get('conversation-state-text').textContent, '正在加载对话…');
  assert.equal(get('intro').hidden, true);
  assert.equal(get('transcript').attrs['aria-busy'], 'true');
  assert.equal(get('send').disabled, true);
  const newer = run("select('next')");
  run("waiting.get('next').resolve({id:'next',title:'Next',messages:[]})");
  assert.equal(await newer, true);
  run("waiting.get('slow').reject(Error('stale request'))");
  assert.equal(await older, false);
  assert.equal(run('state.detail.id'), 'next');
  assert.equal(get('conversation-state').hidden, true);
  assert.equal(get('send').disabled, false);
  const failed = run("select('missing')");
  run("waiting.get('missing').reject(Error('read timeout'))");
  assert.equal(await failed, false);
  assert.equal(get('conversation-state-text').textContent, '暂时无法加载对话。');
  assert.equal(get('conversation-retry').hidden, false);
  get('conversation-retry').listeners.click();
  run("waiting.get('missing').resolve({id:'missing',title:null,messages:[]})");
  await new Promise(setImmediate);
  assert.equal(get('conversation-state').hidden, true);
  assert.equal(get('send').disabled, false);
});

test('send shows in-flight state, prevents double submit, reuses original ID after failure and hands off after acknowledgment', async () => {
  const { get, run } = boot({ realSelect: true });
  run('const requests=[];');
  run(`api=(path,body)=>new Promise((resolve,reject)=>requests.push({path,body,resolve,reject}));`);
  get('question').value = 'Synthetic pending send';
  const submit = () => get('composer').listeners.submit({ preventDefault() {} });
  const pending = submit();
  assert.equal(get('send-feedback').hidden, false);
  assert.equal(get('send').attrs['aria-label'], '正在发送…');
  await submit();
  assert.equal(run('requests.length'), 1);
  run("requests[0].reject(Error('timeout'))");
  await pending;
  assert.equal(get('send-feedback').hidden, true);
  assert.equal(get('send').attrs['aria-label'], '重试原提交');
  const retry = submit();
  assert.equal(run('requests[0].body.messageId===requests[1].body.messageId'), true);
  run("requests[1].resolve({status:'active'})");
  await new Promise(setImmediate);
  assert.equal(get('send-feedback').hidden, true);
  assert.equal(get('conversation-state-text').textContent, '已发送，正在载入消息…');
  assert.equal(run('requests[3].path'), '/api/workspace');
  run("requests[2].resolve({id:'test-conv',title:null,messages:[]})");
  await retry;
  run("requests[3].reject(Error('stalled history refresh'))");
  assert.equal(get('conversation-state').hidden, true);
  assert.equal(get('send').disabled, false);
  assert.equal(run('state.pending'), null);
});

test('a newer detail refresh for the same active conversation clears a superseded opening spinner', async () => {
  const { get, run } = boot({ realSelect: true });
  run(`const reads=[];api=()=>new Promise((resolve,reject)=>reads.push({resolve,reject}));`);
  const opening = run("select('test-conv')");
  const newer = run('refresh()');
  assert.equal(get('conversation-state').hidden, false);
  run("reads[1].resolve({id:'test-conv',title:'Latest',messages:[]})");
  await newer;
  assert.equal(get('conversation-state').hidden, true);
  assert.equal(get('send').disabled, false);
  run("reads[0].resolve({id:'test-conv',title:'Stale',messages:[]})");
  await opening;
  assert.equal(run('state.detail.title'), 'Latest');
});

test('deferred charts let Markdown paint first, build one per frame and remain complete on early export', () => {
  const { get, run } = boot();
  run(`const frameQueue=[], built=[];
 window.requestAnimationFrame=fn=>frameQueue.push(fn);
 createFinancialChartView=(doc,chart)=>{built.push(chart.id);if(chart.broken)throw Error('bad view');return make('figure',chart.id);};
 const tick=()=>{for(const cb of frameQueue.splice(0))cb();};
 const response=byId('answer');response.append(make('p','正文'));
 const finish=showAnswerCharts(response,[{id:'a'},{id:'b',broken:true},{id:'c'}]);`);
  const response = get('answer'),
    group = response.children[1];
  response.isConnected = true;
  assert.equal(response.children[0].textContent, '正文');
  assert.equal(group.children[0].textContent, '图表加载中…');
  run('tick()');
  assert.equal(run('built.length'), 0);
  run('tick()');
  assert.equal(run('built.join(",")'), 'a');
  assert.equal(run('finish().map(f=>f.textContent).join(",")'), 'a,c');
  assert.equal(group.children[0].textContent, '实际交付图表 · 2 张');
  run('tick()');
  assert.equal(run('built.join(",")'), 'a,b,c');
  run(`const extra=byId('switched');showAnswerCharts(extra,[{id:'detached'}]);tick();tick();`);
  assert.equal(run('built.join(",")'), 'a,b,c');
});

test('two chart-heavy replies share the same one-chart frame budget', () => {
  const { get, run } = boot();
  run(`const queue=[], built=[];
 window.requestAnimationFrame=fn=>queue.push(fn);
 createFinancialChartView=(d,c)=>{built.push(c.id);return make('figure');};
 const tick=()=>{for(const cb of queue.splice(0))cb();};
 showAnswerCharts(byId('older'),[{id:'older-1'},{id:'older-2'}]);
 showAnswerCharts(byId('newer'),[{id:'newer-1'},{id:'newer-2'}]);`);
  get('older').isConnected = true;
  get('newer').isConnected = true;
  run('tick();tick()');
  assert.equal(run('built.join(",")'), 'older-1');
  run('tick()');
  assert.equal(run('built.join(",")'), 'older-1,newer-1');
  run('tick();tick()');
  assert.equal(run('built.join(",")'), 'older-1,newer-1,older-2,newer-2');
});

test('original chart receipts place an inline figure in its own section and keep unmatched charts at the end', () => {
  const { get, run } = boot();
  run(`const receipt=x=>'chart-evidence:sha256:'+x.repeat(64);
 const view=(id,...ids)=>({id,series:ids.map(x=>({receiptId:receipt(x)}))});
 createFinancialChartView=(doc,v)=>make('figure',v.id);
 const response=byId('inline-answer'), block=make('div');
 const anchor=(tag,text)=>{
   const n=make(tag,text);n.tagName=tag;
   n.querySelector=()=>null;
   n.replaceWith=z=>{block.children[block.children.indexOf(n)]=z;};return n;
 };
 block.append(anchor('H2','资金流向'),anchor('P',receipt('b')),anchor('P',receipt('f')),
  anchor('P',receipt('b')),anchor('PRE',receipt('a')),anchor('P',receipt('d')));
 response.append(block);
 const finish=showAnswerCharts(response,[view('tail','a'),view('inline','b'),view('ambiguous-1','d'),view('ambiguous-2','d')],[block]);`);
  const response = get('inline-answer'),
    [block, tail] = response.children;
  assert.equal(block.children[1].children[0].textContent, 'inline');
  assert.equal(block.children[2].textContent, '此处未匹配到唯一的已保存图表。');
  assert.equal(block.children[3].textContent, '此图已在上文展示。');
  assert.equal(block.children[4].tagName, 'PRE');
  assert.equal(block.children[5].textContent, '此处未匹配到唯一的已保存图表。');
  assert.equal(tail.children[0].textContent, '其他图表 · 3 张');
  assert.equal(
    run('finish().map(n=>n.textContent).join(",")'),
    'inline,tail,ambiguous-1,ambiguous-2'
  );
});

test('legacy answer missing chart anchors puts a labeled overview before the first subsection, never guessing a chart-to-claim match', () => {
  const { get, run } = boot();
  run(`const response=byId('legacy'),block=make('div');
 block.insertBefore=(x,b)=>block.children.splice(block.children.indexOf(b),0,x);
 const h=make('h2','市场结构');h.tagName='H2';
 block.append(make('h1','收盘全景'),make('p','市场导语'),h,make('p','正文'));
 response.append(block);
 createFinancialChartView=(doc,v)=>make('figure',v.id);
 const finish=showAnswerCharts(response,[{id:'a'},{id:'b'}],[block]);`);
  const [block] = get('legacy').children;
  assert.deepEqual(
    block.children.map((n) => n.textContent ?? null),
    ['收盘全景', '市场导语', null, '市场结构', '正文']
  );
  assert.equal(block.children[2].className, 'answer-chart-overview');
  assert.equal(block.children[2].children[0].textContent, '图表概览 · 2 张');
  assert.equal(run('finish().map(n=>n.textContent).join(",")'), 'a,b');
});
