const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../health_journal/web/wearables.js'), 'utf8');

function harness() {
  const listeners = {}, windowListeners = {}, requests = [], timers = [], modals = [];
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const data = { today: '2026-01-04', wearables: { samples: 0, latest: '', catalog: [{ id: 'steps', name: '步数', unit: '步' }], metrics: [] } };
  const recordForms = [], recordDetails = [];
  const context = vm.createContext({ URLSearchParams, Date, console, crypto:require('node:crypto').webcrypto, location:{hash:'#wearables'},
    setTimeout(callback) { timers.push(callback); return timers.length; }, clearTimeout() {},
    document: { addEventListener(name, callback) { listeners[name] = callback; }, querySelector() { return {}; } },
    window: { addEventListener(name, callback) { windowListeners[name] = callback; } },
    FormData: class extends URLSearchParams { constructor(form) { super(form.fields); } },
  });
  vm.runInContext(source, context);
  let route = 'wearables', renders = 0;
  const adapter = { data: () => data, route: () => route, escape,
    header: (title, subtitle, buttons) => `<h1>${title}</h1><p>${subtitle}</p>${buttons}`,
    badge: value => escape(value), inputField: (label, name, value) => `<input name="${name}" value="${escape(value)}">`,
    selectField: (label, name, selected, choices) => `<select name="${name}">${choices.map(([value, title]) => `<option value="${escape(value)}">${escape(title)}</option>`).join('')}</select>`,
    request(url, options) { return new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })); },
    render() { renders++; }, refresh: async () => {}, toast() {},
    openRecordForm(kind, day) { recordForms.push({ kind, day }); }, openRecordDetail(id) { recordDetails.push(id); },
    openModal(title, body) { modals.push({title,body}); }, confirmation(title, body, callback) { modals.push({title,body,callback}); },
  };
  context.WearableUI.configure(adapter);
  return { ui: context.WearableUI, adapter, listeners, windowListeners, requests, timers, data, modals, context, recordForms, recordDetails, route(value) { route = value; }, renders: () => renders };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('metric details never describe valid zero or positive totals as missing', async () => {
  const app = harness();
  for (const value of [0, 4500]) {
    app.ui.state.dayData = { metrics: { steps: { name: '步数', value, count: 1, sources: [], warning: '' } } };
    const target = { dataset: { wearable: 'metric-details', metric: 'steps' }, closest: () => target };
    await app.listeners.click({ target });
    assert.ok(!app.modals.at(-1).body.includes('尚未记录'));
    assert.ok(app.modals.at(-1).body.includes('1 条样本'));
  }
});

test('saving a meal to another day does not move other unsaved meal drafts', async () => {
  const app = harness();
  app.ui.state.day = '2026-01-04';
  app.ui.state.quickDrafts.lunch = '今天的午餐草稿';
  const entry = form('daily-food-form', [['date', '2026-01-03'], ['meal', 'breakfast'], ['note', '补记昨天早餐'], ['time', ''], ['document_id', '']]);
  entry.dataset.id = 'synthetic-meal';
  const pending = app.listeners.submit({ target: entry, preventDefault() {} });
  app.requests[0].resolve({ id: 'synthetic-meal', date: '2026-01-03' });
  await tick();
  assert.equal(app.ui.state.day, '2026-01-04');
  assert.ok(app.requests[2].url.includes('date=2026-01-04'));
  app.requests[1].resolve(snapshot());
  app.requests[2].resolve({ day: '2026-01-04', metrics: {} });
  await pending;
  assert.equal(app.ui.state.quickDrafts.lunch, '今天的午餐草稿');
});

test('choosing the current date reloads instead of leaving a cleared query with stale data', async () => {
  const app = harness();
  app.ui.state.day = '2026-01-04';
  app.ui.state.entered = true;
  app.ui.state.query = { metric: 'steps', from: '2026-01-01', to: '2026-01-02', source: '' };
  app.context.location.hash = '#wearables?date=2026-01-04';
  app.adapter.navigate = hash => { app.context.location.hash = '#' + hash; app.ui.enter(); };
  app.ui.chooseDay('2026-01-04');
  assert.equal(app.requests.length, 2);
  app.requests[0].resolve(snapshot());
  app.requests[1].resolve({ day: '2026-01-04', metrics: {} });
  await tick();
  assert.equal(app.ui.state.query.to, '2026-01-04');
});

test('daily and review views are separate and invalid tab falls back to today', () => {
  const app = harness();
  const today = app.ui.view();
  assert.equal((today.match(/class="daily-metric-tile /g) || []).length, 4);
  assert.equal((today.match(/class="daily-meal-card /g) || []).length, 4);
  assert.ok(today.includes('daily-panel-tabs'));
  assert.ok(!today.includes('wearable-filter-form'));
  app.context.location.hash = '#wearables?tab=review&date=2026-01-02';
  const review = app.ui.view();
  assert.equal(app.ui.requestedTab(), 'review');
  assert.ok(review.includes('wearable-filter-form'));
  assert.ok(review.includes('daily-management'));
  assert.ok(!review.includes('daily-quick-form'));
  assert.ok(!review.includes('daily-calendar'));
  app.context.location.hash = '#wearables?tab=unknown';
  assert.equal(app.ui.requestedTab(), 'today');
  assert.ok(app.ui.view().includes('daily-quick-form'));
});

test('narrow panel switching preserves drafts IDs errors and DOM without refresh or requests', async () => {
  const app = harness();
  const layout = { dataset: { panel: 'meals' } };
  const switches = ['meals', 'activity', 'care'].map(panel => ({ dataset: { panel }, setAttribute(name, value) { this[name] = value; } }));
  app.context.document.querySelector = selector => selector === '.daily-layout' ? layout : null;
  app.context.document.querySelectorAll = () => switches;
  app.ui.state.quickDrafts.breakfast = '未保存的合成早餐';
  app.ui.state.quickIds.breakfast = 'stable-id';
  app.ui.state.quickErrors.breakfast = '重试错误';
  const previousRenders = app.renders();
  for (const panel of ['activity', 'care', 'meals']) {
    const target = { disabled: false, dataset: { wearable: 'panel', panel }, closest: () => target };
    await app.listeners.click({ target });
    assert.equal(layout.dataset.panel, panel);
    assert.equal(app.ui.state.panel, panel);
    assert.equal(switches.filter(button => button['aria-pressed'] === 'true').length, 1);
  }
  assert.equal(app.ui.state.quickDrafts.breakfast, '未保存的合成早餐');
  assert.equal(app.ui.state.quickIds.breakfast, 'stable-id');
  assert.equal(app.ui.state.quickErrors.breakfast, '重试错误');
  assert.equal(app.ui.hasQuickDraft(), true);
  assert.equal(app.renders(), previousRenders);
  assert.equal(app.requests.length, 0);
  app.ui.selectPanel('__proto__');
  assert.equal(app.ui.state.panel, 'meals');
  app.ui.state.busy = true; app.ui.selectPanel('care');
  assert.equal(app.ui.state.panel, 'meals');
});

test('switching to review retains selected day and data without duplicate loading', async () => {
  const app = harness();
  app.context.location.hash = '#wearables?date=2026-01-02';
  app.ui.enter();
  app.requests[0].resolve(snapshot()); app.requests[1].resolve({ day: '2026-01-02', metrics: {} }); await tick();
  const pendingDetails = app.ui.state.detailSequence;
  app.context.location.hash = '#wearables?tab=review&date=2026-01-02';
  app.ui.enter();
  assert.equal(app.ui.state.day, '2026-01-02');
  assert.equal(app.ui.state.tab, 'review');
  assert.ok(app.ui.state.detailSequence > pendingDetails);
  assert.equal(app.requests.length, 2);
  assert.equal(app.ui.state.dashboard.daily[0].value, 100);
  app.context.location.hash = '#wearables?date=2026-01-02';
  app.ui.enter();
  assert.equal(app.ui.state.tab, 'today');
  assert.equal(app.requests.length, 2);
});

test('urgent symptom notice remains present in both views, outside narrow switches', () => {
  const app = harness();
  app.data.safety = 'synthetic urgent notice';
  app.data.records = [{ kind: 'symptom', date: '2026-01-04', id: 'urgent-id', title: 'synthetic', data: { red_flags: true, status: 'ongoing', severity: 8 } }];
  for (const tab of ['today', 'review']) {
    app.context.location.hash = '#wearables?tab=' + tab;
    const html = app.ui.view();
    assert.ok(html.includes('role="alert"'));
    assert.equal((html.match(/synthetic urgent notice/g) || []).length, 1);
    if (tab === 'today') assert.ok(html.indexOf('synthetic urgent notice') < html.indexOf('daily-panel-tabs'));
  }
});

function reviewHTML(app) {
  const original = app.context.location.hash;
  try {
    app.context.location.hash = '#wearables?tab=review';
    const html = app.ui.view();
    return html.slice(html.indexOf('<section class="panel daily-trends"'), html.indexOf('<div class="daily-bottom-utilities"'));
  } finally { app.context.location.hash = original; }
}

test('daily storage explanation lives after review with no privacy card inside daily activity', () => {
  const app = harness(), html = app.ui.view();
  const activity = html.slice(html.indexOf('<aside class="daily-body-column"'), html.indexOf('</aside>'));
  assert.ok(activity.includes('今日活动'));
  assert.ok(!activity.includes('SQLite'));
  assert.ok(!html.includes('daily-local-card'));
  assert.ok(!html.includes('daily-trends'));
  assert.ok(!html.includes('wearable-filter-form'));
  assert.ok(!html.includes('daily-management'));
  assert.ok(html.indexOf('</aside>') < html.indexOf('SQLite'));
  app.context.location.hash = '#wearables?tab=review';
  const review = app.ui.view();
  assert.ok(review.indexOf('daily-trends') < review.indexOf('daily-bottom-utilities'));
  assert.ok(review.indexOf('daily-bottom-utilities') < review.indexOf('SQLite'));
  for (const text of ['不是浏览器缓存', '不会自动发给模型', '本地不等于加密', '查看位置与备份']) assert.ok(html.includes(text), text);
});

test('review counts only finite recorded values and meals within selected dates, preserving zero', () => {
  const app = harness();
  app.ui.state.query = { from: '2026-01-01', to: '2026-01-05', metric: 'steps', source: '' };
  app.ui.state.dashboard = { ...snapshot(), daily: [
    { day: '2026-01-01', value: 0, count: 1 },
    { day: '2026-01-02', value: null, count: 0 },
    { day: '2026-01-03', value: 100, count: 1 },
    { day: '2026-01-04', value: undefined, count: 0 },
    { day: '2026-01-05', value: NaN, count: 0 },
  ], meals: [
    { day: '2026-01-03', meal: 'lunch', note: '合成范围内午餐' },
    { day: '2026-01-08', meal: 'lunch', note: '合成范围外午餐' },
  ] };
  const html = reviewHTML(app);
  assert.ok(html.includes('<strong>2 <small>/ 5 天</small>'));
  assert.ok(html.includes('0 ～ 100 步'));
  assert.ok(html.includes('区间饮食记录</span><strong>1 <small>条'));
  assert.ok(html.includes('合成范围内午餐'));
  assert.ok(!html.includes('合成范围外午餐'));
  assert.ok(!/NaN|Infinity|undefined/.test(html));
  assert.ok(html.indexOf('wearable-filter-form') < html.indexOf('daily-review-stats'));
});

test('loading review and failed review do not imply zero data or invent seven days', () => {
  const app = harness();
  app.ui.state.query = { from: '2026-01-01', to: '2026-01-30', metric: 'steps', source: '' };
  app.ui.state.loading = true;
  let html = reviewHTML(app);
  assert.ok(html.includes('aria-busy="true"'));
  assert.ok(html.includes('正在读取记录'));
  assert.ok(html.includes('<strong>— <small>/ 30 天</small>'));
  assert.ok(html.includes('区间饮食记录</span><strong>—'));
  assert.match(html, /data-wearable="export" disabled/);
  assert.ok(!html.includes('daily-chart-empty'));
  app.ui.state.loading = false; app.ui.state.error = 'synthetic offline';
  html = reviewHTML(app);
  assert.ok(html.includes('读取未完成，请重新读取'));
  assert.ok(!html.includes('/ 7 天'));
});

test('review handles leap dates, earliest supported date and invalid ranges without misleading counts', () => {
  const app = harness();
  app.ui.state.loading = true;
  app.ui.state.query = { from: '2024-02-28', to: '2024-03-01', metric: 'steps', source: '' };
  assert.ok(reviewHTML(app).includes('/ 3 天'));
  app.ui.state.query = null; app.ui.state.day = '1900-01-01';
  assert.ok(reviewHTML(app).includes('/ 1 天'));
  app.ui.state.query = { from: 'bad-date', to: '2024-03-01', metric: 'steps', source: '' };
  assert.ok(reviewHTML(app).includes('/ — 天'));
  assert.ok(!/NaN|Infinity|undefined/.test(reviewHTML(app)));
});

test('empty device review still shows food entries and avoids decorative fake data bars', () => {
  const app = harness();
  app.ui.state.query = { from: '2026-01-02', to: '2026-01-02', metric: 'steps', source: '' };
  app.ui.state.dashboard = { ...snapshot(null), meals: [{ day: '2026-01-02', meal: 'breakfast', note: '【合成】早餐已记录' }] };
  const html = reviewHTML(app);
  assert.ok(html.includes('暂无数值'));
  assert.ok(html.includes('【合成】早餐已记录'));
  assert.ok(html.includes('缺失不会补成 0'));
  assert.ok(!html.includes('daily-empty-bars'));
  assert.ok(html.includes('展开逐日明细（1 天 · 1 条饮食）'));
});

test('daily care card shows day symptoms and active medications and avoids repeated empty banners', () => {
  const app = harness();
  app.data.safety = '合成急症提醒';
  app.data.records = [
    { id: 'sym-1', kind: 'symptom', title: '合成头痛', date: '2026-01-04', data: { severity: 4, status: 'ongoing', red_flags: true } },
    { id: 'sym-old', kind: 'symptom', title: '旧日症状', date: '2026-01-01', data: { severity: 2, status: 'resolved', red_flags: false } },
    { id: 'med-active', kind: 'medication', title: '合成维生素D', date: '2026-01-01', data: { status: 'active', start_date: '2026-01-01', end_date: '', dose: '400 IU', frequency: '每日一次' } },
    { id: 'med-stopped', kind: 'medication', title: '已停药物', date: '2026-01-01', data: { status: 'stopped', start_date: '2026-01-01', end_date: '', dose: '10 mg', frequency: '每日一次' } },
  ];
  const html = app.ui.view();
  assert.ok(html.includes('daily-care-card'));
  assert.ok(html.includes('合成头痛'));
  assert.ok(html.includes('合成急症提醒'));
  assert.ok(!html.includes('旧日症状'));
  assert.ok(html.includes('合成维生素D'));
  assert.ok(html.includes('不代表已确认实际服用'));
  assert.ok(!html.includes('已停药物'));
  assert.ok(!html.includes('Apple 健康尚未导入'));
  assert.equal((html.match(/不会自动发给模型/g) || []).length, 1);
  assert.ok(!html.includes('本机保存 · 不发送给 AI'));
  assert.ok(html.includes('不是服药打卡'));
});

test('daily symptom and medication buttons pass selected date and existing record IDs without saving copies', async () => {
  const app = harness();
  app.ui.state.day = '2026-01-02';
  for (const [wearable, id] of [['log-symptom', ''], ['log-medication', ''], ['record-detail', 'existing-record']]) {
    const target = { disabled: false, dataset: { wearable, id }, closest: () => target };
    await app.listeners.click({ target });
  }
  assert.deepEqual(app.recordForms, [{ kind: 'symptom', day: '2026-01-02' }, { kind: 'medication', day: '2026-01-02' }]);
  assert.deepEqual(app.recordDetails, ['existing-record']);
  assert.equal(app.requests.length, 0);
});

test('daily medication selection respects inclusive dates and active status without inventing intake', () => {
  const app = harness();
  app.ui.state.day = '2026-01-02';
  const medication = (id, start_date, end_date, status = 'active') => ({ id, kind: 'medication', title: id, date: '2026-01-01', verification: 'pending', data: { start_date, end_date, status, dose: '合成剂量', frequency: '合成频次' } });
  app.data.records = [medication('starts-here', '2026-01-02', ''), medication('ends-here', '2026-01-01', '2026-01-02'), medication('expired', '2026-01-01', '2026-01-01'), medication('future', '2026-01-03', ''), medication('stopped', '2026-01-01', '', 'stopped'), medication('planned', '2026-01-01', '', 'planned')];
  const html = app.ui.view();
  for (const value of ['starts-here', 'ends-here', '待核对', '不能还原完整服药历史']) assert.ok(html.includes(value), value);
  for (const id of ['expired', 'future', 'stopped', 'planned']) assert.ok(!html.includes('data-id="' + id + '"'), id);
  assert.ok(!/已服药|漏服率|依从率/.test(html));
});

test('daily care escapes symptom and medication text and shows current shared-record changes', () => {
  const app = harness(), injected = '<img src=x onerror=alert(1)>';
  app.data.records = [{ id: 'symptom-one', kind: 'symptom', title: injected, date: '2026-01-04', data: { severity: 0, status: 'resolved', red_flags: false } }, { id: 'med-one', kind: 'medication', title: 'synthetic medication', data: { status: 'active', start_date: '2026-01-04', end_date: '', dose: injected, frequency: injected } }];
  let html = app.ui.view();
  assert.ok(!html.includes(injected));
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('自述 0/10'));
  app.data.records[0].title = 'updated symptom';
  assert.ok(app.ui.view().includes('updated symptom'));
  app.data.records = [];
  html = app.ui.view();
  assert.ok(!html.includes('updated symptom'));
  assert.ok(html.includes('当天未记录'));
});

test('ongoing red flags remain visible at top when viewing another day and resolve when updated', () => {
  const app = harness();
  app.data.safety = 'synthetic urgent notice';
  app.data.records = [{ id: 'older', kind: 'symptom', title: 'older symptom', date: '2026-01-01', data: { severity: 8, status: 'ongoing', red_flags: true } }];
  const html = app.ui.view();
  assert.ok(html.includes('synthetic urgent notice'));
  assert.ok(html.indexOf('synthetic urgent notice') < html.indexOf('class="daily-layout"'));
  assert.equal((html.match(/synthetic urgent notice/g) || []).length, 1);
  app.data.records[0].data.status = 'resolved';
  assert.ok(!app.ui.view().includes('synthetic urgent notice'));
});

test('review includes day symptoms with no device samples and export explicitly excludes clinical records', async () => {
  const app = harness();
  app.ui.state.query = { from: '2026-01-02', to: '2026-01-02', metric: 'steps', source: '' };
  app.ui.state.dashboard = snapshot(null);
  app.data.records = [{ id: 'sym', kind: 'symptom', date: '2026-01-02', title: '合成不适', data: { severity: 2, status: 'resolved' } }];
  assert.ok(reviewHTML(app).includes('合成不适'));
  const target = { disabled: false, dataset: { wearable: 'export' }, closest: () => target };
  await app.listeners.click({ target });
  assert.ok(app.modals[0].body.includes('不包含症状、用药或照片'));
});

test('failed trend query preserves dirty filter inputs and presents the error', async () => {
  const app = harness();
  const target = form('wearable-filter-form', [['metric', 'steps'], ['from', '2026-01-01'], ['to', '2026-01-04']]);
  const pending = app.listeners.submit({ target, preventDefault() {} });
  app.requests[0].reject(new Error('synthetic query failure'));
  app.requests[1].resolve({ day: '2026-01-04', metrics: {} });
  await pending;
  assert.equal(target.dataset.dirty, 'true');
  assert.equal(target.error.textContent, 'synthetic query failure');
  assert.equal(target.controls[0].disabled, false);
  assert.equal(app.ui.state.busy, false);
});
function snapshot(value = 100) { return { samples: 1, catalog: [{ id: 'steps', name: '步数', unit: '步' }], sources: [], metric: 'steps', from: '2026-01-02', to: '2026-01-02', daily: [{ day: '2026-01-02', value, count: 1, warning: '' }], meals: [], batches: [] }; }
function form(id, fields) { const error = { textContent: '' }, controls = [{disabled:false}]; return { id, fields, dataset: { dirty: 'true' }, querySelectorAll: () => controls, querySelector: () => error, error, controls }; }

test('wearable empty page has explicit no realtime and no diagnosis boundaries', () => {
  const app = harness();
  const daily = app.ui.view();
  app.context.location.hash = '#wearables?tab=review';
  const html = daily + app.ui.view();
  for (const text of ['不是实时连接', '不索取 Apple ID', '缺失', '不会自动发给模型', '不会与', '人工记录']) {
    if (text !== '不会与') assert.ok(html.includes(text), text);
  }
  assert.ok(!html.includes('undefined'));
  assert.ok(!html.includes('NaN'));
});
test('wearable dates cross month and leap year correctly', () => {
  const app = harness();
  assert.equal(app.ui.dayBefore('2024-03-01', 1), '2024-02-29');
  assert.equal(app.ui.dayBefore('2026-01-01', 1), '2025-12-31');
});
test('missing numbers remain missing while zero stays zero', () => {
  const app = harness();
  assert.equal(app.ui.number(null), '—');
  assert.equal(app.ui.number(undefined), '—');
  assert.equal(app.ui.number(0), '0');
});
test('charts use CSP compatible SVG and never connect missing values', () => {
  const app = harness();
  const html = app.ui.chart([{day:'2026-01-01',value:0},{day:'2026-01-02',value:null},{day:'2026-01-03',value:100}], '步');
  assert.ok(html.includes('<rect'));
  assert.ok(html.includes('missing'));
  assert.ok(!/style=|<path|NaN|Infinity/.test(html));
  assert.ok(app.ui.chart([], '步').includes('缺失不会补成 0'));
});
test('wearable page escapes imported filenames devices warnings and meal text', () => {
  const app = harness(), payload = '<img src=x onerror=alert(1)>';
  app.ui.state.dashboard = {...snapshot(), sources:[{source:'source',source_name:payload,device:payload,count:1}], meals:[{day:'2026-01-02',meal:'breakfast',note:payload,source:payload}], batches:[{id:'safe',filename:payload,created_at:payload,samples:1}]};
  app.ui.state.query = {metric:'steps',from:'2026-01-02',to:'2026-01-02',source:''};
  const html = app.ui.view();
  assert.ok(html.includes('&lt;img'));
  assert.ok(!html.includes(payload));
});
test('initial entry loads once without polling forever', async () => {
  const app = harness();
  app.ui.enter(); app.ui.enter();
  assert.equal(app.requests.length, 2);
  app.requests[0].resolve(snapshot()); app.requests[1].resolve({day:'2026-01-04',metrics:{}}); await tick();
  app.ui.enter();
  assert.equal(app.requests.length, 2);
  assert.equal(app.timers.length, 1);
  const pending = app.timers[0]();
  app.requests[2].resolve({state:'idle'}); await pending;
  assert.equal(app.timers.length, 1);
});
test('leaving during status polling does not schedule more timers', async () => {
  const app = harness(); app.ui.enter(); app.requests[0].resolve(snapshot()); app.requests[1].resolve({day:'2026-01-04',metrics:{}}); await tick();
  const pending = app.timers[0](); app.route('settings');
  app.requests[2].resolve({state:'parsing'}); await pending;
  assert.equal(app.timers.length, 1);
});
test('filter captures input before disabling and resets source on metric switch', async () => {
  const app = harness(), target = form('wearable-filter-form', [['metric','heart_rate'],['from','2026-01-02'],['to','2026-01-03'],['source','old-device']]);
  app.ui.state.query = {metric:'steps',source:'old-device'};
  const pending = app.listeners.submit({target,preventDefault(){}});
  assert.ok(app.requests[0].url.includes('metric=heart_rate'));
  assert.ok(app.requests[0].url.endsWith('source='));
  assert.equal(target.controls[0].disabled, true);
  app.requests[0].resolve(snapshot()); app.requests[1].resolve({day:'2026-01-04',metrics:{}}); await tick();
  app.requests[2].resolve({meals:[]}); await pending;
  assert.equal(target.controls[0].disabled, false);
  assert.equal(target.dataset.dirty, undefined);
});
test('commit binds preview ID and selected metrics once', async () => {
  const app = harness(); app.ui.state.job={id:'opaque-preview',state:'ready'};
  const target = form('wearable-commit-form', [['metrics','steps'],['metrics','sleep'],['from','2026-01-02'],['to','2026-01-03'],['confirm','on']]);
  const pending = app.listeners.submit({target,preventDefault(){}});
  await app.listeners.submit({target,preventDefault(){}});
  assert.equal(app.requests.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(app.requests[0].options.json)), {id:'opaque-preview',metrics:['steps','sleep'],from:'2026-01-02',to:'2026-01-03',confirm:true});
  app.requests[0].reject(new Error('synthetic failed')); await pending;
  assert.equal(target.dataset.dirty, 'true');
  assert.equal(target.error.textContent, 'synthetic failed');
  assert.equal(app.ui.state.busy,false);
});
test('invalid large files never upload and unload warns during writes', async () => {
  const app = harness();
  const target = {id:'apple-health-upload',files:[{name:'large.zip',size:257*1024*1024}],value:'file'};
  await app.listeners.change({target});
  assert.equal(app.requests.length,0);
  assert.ok(app.ui.state.error.includes('256'));
  app.ui.state.busy=true; let warned=false;
  app.windowListeners.beforeunload({preventDefault(){warned=true;}});
  assert.ok(warned);
});
test('status preview discloses skipped data and profile exclusion', () => {
  const app = harness();
  app.ui.state.job = {id:'opaque',state:'ready',filename:'<bad>.xml',report:{samples:1,file_duplicates:0,metrics:[{metric:'steps',count:1,first:'2026-01-02',last:'2026-01-02'}],catalog:[{id:'steps',name:'步数'}],sources:[],unsupported:{Unknown:10},invalid:{'invalid unit':2}}};
  const html = app.ui.view();
  assert.ok(html.includes('Unknown：10'));
  assert.ok(html.includes('invalid unit：2'));
  assert.ok(html.includes('不会覆盖基本档案'));
  assert.ok(html.includes('&lt;bad&gt;.xml'));
});

test('daily view defaults to today not the last imported date', () => {
  const app = harness();
  app.data.wearables.latest='2025-01-01';
  const html=app.ui.view();
  assert.ok(html.includes('value="2026-01-04"'));
  assert.ok(html.includes('查看最近记录日'));
  assert.ok(html.includes('记一餐'));
  assert.ok(html.includes('还未记录，不代表没吃'));
});

test('date validation and URL selection reject impossible calendar days', () => {
  const app=harness();
  for(const day of ['2026-02-30','bad','1899-01-01','2026-1-1']) assert.equal(app.ui.validDay(day),false);
  app.context.location.hash='#wearables?date=2024-02-29';
  assert.ok(app.ui.view().includes('value="2024-02-29"'));
  app.context.location.hash='#wearables?date=2026-02-30';
  assert.ok(app.ui.view().includes('value="2026-01-04"'));
});

test('out of order date responses cannot replace current day snapshot', async () => {
  const app=harness(); app.ui.state.day='2026-01-02'; const old=app.ui.load();
  app.ui.state.day='2026-01-03'; app.ui.state.query=null; const fresh=app.ui.load();
  app.requests[2].resolve({...snapshot(200),marker:'fresh'});app.requests[3].resolve({day:'2026-01-03',metrics:{}});await fresh;
  app.requests[0].resolve({...snapshot(100),marker:'old'});app.requests[1].resolve({day:'2026-01-02',metrics:{}});await old;
  assert.equal(app.ui.state.dashboard.marker,'fresh');assert.equal(app.ui.state.dayData.day,'2026-01-03');
});

test('new food form starts without invented values and with stable client UUID', () => {
  const app=harness();app.ui.foodForm('lunch');
  const html=app.modals[0].body;
  assert.ok(html.includes('daily-food-form'));
  assert.ok(html.includes('name="time" value=""'));
  assert.ok(!html.includes('value="08:00"'));
  assert.match(html,/data-id="[a-f0-9-]{36}"/);
  assert.ok(html.includes('取消日记也会保留'));
});

test('food save failure preserves dirty inputs id and version for retry', async () => {
  const app=harness(), target=form('daily-food-form',[['date','2026-01-02'],['time','08:30'],['meal','breakfast'],['note','合成输入'],['document_id','']]);
  target.dataset.id='synthetic-id';target.dataset.version='2';
  const pending=app.listeners.submit({target,preventDefault(){}});
  assert.equal(app.requests[0].url,'/api/food');assert.equal(app.requests[0].options.method,'PUT');
  assert.equal(app.requests[0].options.json.note,'合成输入');assert.equal(app.requests[0].options.json.version,2);
  await app.listeners.submit({target,preventDefault(){}}); assert.equal(app.requests.length,1);
  app.requests[0].reject(new Error('conflict'));await pending;
  assert.equal(target.dataset.dirty,'true');assert.equal(target.dataset.version,'2');assert.equal(target.error.textContent,'conflict');
});

test('day metrics and actual food render in one view with no calorie budget', () => {
  const app=harness(); app.ui.state.day='2026-01-02';
  app.ui.state.dashboard={...snapshot(),meals:[{day:'2026-01-02',meal:'breakfast',note:'合成实际早餐',time:'08:30',origin:'journal',id:'opaque'}]};
  app.ui.state.dayData={day:'2026-01-02',metrics:{steps:{value:6200,count:1,sources:[],warning:''},sleep:{value:7.2,count:1},heart_rate:{value:65,count:2}}};
  const html=app.ui.view(); assert.ok(html.includes('6,200'));assert.ok(html.includes('合成实际早餐'));assert.ok(html.includes('7.2'));
  assert.ok(html.includes('不是浏览器缓存'));assert.ok(html.includes('本地不等于加密'));assert.ok(!html.includes('剩余热量'));
});

test('late responses after page leave cannot repaint or retain partial snapshot', async () => {
  const app=harness();const pending=app.ui.load();app.route('settings');app.windowListeners.hashchange();
  app.requests[0].resolve(snapshot());app.requests[1].resolve({day:'2026-01-04',metrics:{}});await pending;
  assert.equal(app.ui.state.dashboard,null);assert.equal(app.ui.state.loading,false);
});

test('opening help or modals does not repaint away expanded disclosures', async () => {
  const app=harness();
  const before=app.renders();
  await app.listeners.click({target:{closest:()=>({dataset:{wearable:'help'},disabled:false})}});
  assert.equal(app.modals.length,1);
  assert.equal(app.renders(),before);
});

test('new food submission omits zero version and deleting edited food refreshes document links', async () => {
  const app=harness();
  const createForm=form('daily-food-form',[['date','2026-01-02'],['time',''],['meal','breakfast'],['note','合成新餐'],['document_id','']]);
  createForm.dataset.id='synthetic-new';createForm.dataset.version='';
  const creating=app.listeners.submit({target:createForm,preventDefault(){}});
  assert.equal(app.requests[0].options.method,'POST');
  assert.equal('version' in app.requests[0].options.json,false);
  app.requests[0].resolve({date:'2026-01-02'}); await tick();
  app.requests[1].resolve(snapshot()); app.requests[2].resolve({day:'2026-01-02',metrics:{}}); await creating;
  const dirtyForm={dataset:{dirty:'true'}};
  let refreshed=0;
  app.ui.configure({
    data:()=>app.data, route:()=>'wearables', escape:value=>String(value??''), header:()=>'', badge:()=>'',
    inputField:()=>'', selectField:()=>'', request:(url,options)=>new Promise(resolve=>app.requests.push({url,options,resolve})),
    render(){}, refresh:async()=>{refreshed++;}, toast(){}, openModal(){},
    confirmation(title,body,callback){app.modals.push({title,body,callback});},
  });
  await app.listeners.click({target:{closest:selector=>selector==='[data-wearable]'?{dataset:{wearable:'food-delete',id:'synthetic-new',version:'1'},disabled:false,closest:()=>dirtyForm}:null}});
  assert.equal(dirtyForm.dataset.dirty,undefined);
  const deleting=app.modals.at(-1).callback();
  app.requests.at(-1).resolve({ok:true}); await tick();
  app.requests.at(-2).resolve(snapshot()); app.requests.at(-1).resolve({day:'2026-01-02',metrics:{}}); await deleting;
  assert.equal(refreshed,1);
});

test('stale source choice resets after source disappears and missing detail/job guards do not throw', async () => {
  const app = harness();
  app.ui.state.day = '2026-01-02';
  app.ui.state.choices.steps = 'a'.repeat(64);
  const loading = app.ui.load({ metric: 'steps', from: '2026-01-02', to: '2026-01-02', source: 'a'.repeat(64) });
  assert.equal(app.requests.length, 2);
  app.requests[0].resolve(snapshot(null));
  app.requests[1].resolve({ day: '2026-01-02', metrics: { steps: { value: null, count: 0, sources: [], warning: '未记录' } } });
  await tick();
  assert.equal(app.requests.length, 4);
  assert.equal(app.ui.state.choices.steps, '');
  assert.equal(app.ui.state.query.source, '');
  app.requests[2].resolve(snapshot(4200));
  app.requests[3].resolve({ day: '2026-01-02', metrics: { steps: { value: 4200, count: 1, sources: [{ source: 'b'.repeat(64), source_name: 'Watch', device: '' }], warning: '' } } });
  await loading;
  assert.equal(app.ui.state.dashboard.daily[0].value, 4200);
  for (const wearable of ['previous', 'next', 'cancel']) {
    const target = { disabled: false, dataset: { wearable }, closest: () => target };
    await app.listeners.click({ target });
  }
  assert.equal(app.requests.length, 4);
});

test('daily meal cards support inline quick-add, recent chips, and image thumbnails', async () => {
  const app = harness();
  app.ui.state.day = '2026-01-04';
  app.data.documents = [{ id: 'img-meal', filename: '早餐.jpg', mime: 'image/jpeg' }];
  app.ui.state.dashboard = {
    ...snapshot(),
    meals: [
      { day: '2026-01-03', meal: 'breakfast', note: '燕麦牛奶和鸡蛋', time: '08:00', origin: 'journal', id: 'old-1', document_id: null },
      { day: '2026-01-04', meal: 'breakfast', note: '豆浆和全麦面包', time: '08:15', origin: 'journal', id: 'cur-1', document_id: 'img-meal' },
    ],
  };
  const html = app.ui.view();
  assert.ok(html.includes('daily-quick-form'));
  assert.ok(html.includes('daily-recent-chip'));
  assert.ok(html.includes('燕麦牛奶和鸡蛋'));
  assert.ok(html.includes('daily-meal-thumb'));
  assert.ok(html.includes('data-id="img-meal"'));
  const quickForm = form('', [['note', '小米粥和一个鸡蛋']]);
  quickForm.classList = { contains: name => name === 'daily-quick-form' };
  quickForm.dataset = { meal: 'lunch', id: '11111111-1111-4111-8111-111111111111', dirty: 'true' };
  const pending = app.listeners.submit({ target: quickForm, preventDefault() {} });
  assert.equal(app.requests[0].url, '/api/food');
  assert.equal(app.requests[0].options.method, 'POST');
  assert.equal(app.requests[0].options.json.meal, 'lunch');
  assert.equal(app.requests[0].options.json.note, '小米粥和一个鸡蛋');
  app.requests[0].resolve({ id: quickForm.dataset.id, date: '2026-01-04' });
  await tick();
  app.requests[1].resolve(snapshot());
  app.requests[2].resolve({ day: '2026-01-04', metrics: {} });
  await pending;
  assert.equal(quickForm.dataset.dirty, undefined);
  app.ui.state.quickDrafts.breakfast = '保留的早餐草稿';
  assert.equal(app.ui.hasQuickDraft(), true);
  assert.ok(app.ui.view().includes('value="保留的早餐草稿"'));
});

test('failed quick-add keeps stable client UUID, draft text, and inline error across repaint', async () => {
  const app = harness();
  app.ui.state.day = '2026-01-04';
  app.ui.view();
  const stableId = app.ui.state.quickIds.dinner;
  assert.match(stableId, /^[a-f0-9-]{36}$/);
  app.ui.state.quickDrafts.dinner = '失败重试晚餐';
  const quickForm = form('', [['note', '失败重试晚餐']]);
  quickForm.classList = { contains: name => name === 'daily-quick-form' };
  quickForm.dataset = { meal: 'dinner', id: stableId };
  const pending = app.listeners.submit({ target: quickForm, preventDefault() {} });
  app.requests[0].reject(new Error('synthetic server busy'));
  await pending;
  const rerendered = app.ui.view();
  assert.equal(app.ui.state.quickIds.dinner, stableId);
  assert.ok(rerendered.includes(`data-id="${stableId}"`));
  assert.ok(rerendered.includes('value="失败重试晚餐"'));
  assert.ok(rerendered.includes('synthetic server busy'));
});
