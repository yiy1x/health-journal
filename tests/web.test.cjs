const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../health_journal/web/app.js'), 'utf8');
const element = { content: 'synthetic-token', addEventListener() {}, innerHTML: '' };
const context = vm.createContext({
  document: { querySelector() { return element; }, addEventListener() {} },
  window: { addEventListener() {} },
  location: { hash: '#home' },
  fetch: () => new Promise(() => {}),
  console,
});
vm.runInContext(source, context);
const run = expression => vm.runInContext(expression, context);
run(`state.data = {
  today: '2026-11-13', version: '1.1.0', records: [], documents: [], plans: [], analyses: [], departments: [],
  profile: {name: '合成测试', birth_date: '', sex: 'unspecified', allergies: [], diet: 'balanced', clinical_diet: false, diet_notes: '', diet_acknowledged: true, emergency_contact: '', notes: ''},
  allergens: [], nutrition_restrictions: [], recipes: [], audits: [], model: '', demo: false,
  nutrition_notice: '合成测试', safety: '测试安全提示', data_directory: '/synthetic',
};`);

test('escapes text and attribute delimiters', () => {
  assert.equal(run(`escape(${JSON.stringify('<script>"&\'')})`), '&lt;script&gt;&quot;&amp;&#39;');
});

test('retains small values rather than rounding to zero', () => {
  assert.equal(run('numeric(0.00000012)'), '1.2e-7');
  assert.equal(run('numeric(1.23456789)'), '1.23456789');
});

test('unknown values are not rendered as undefined', () => {
  assert.equal(run('escape(null)'), '');
  assert.equal(run('fmtDate("")'), '未记录');
});

test('medication status respects dates', () => {
  assert.equal(run(`currentMedication({data:{status:'active',start_date:'2026-01-01',end_date:''}})`), true);
  assert.equal(run(`currentMedication({data:{status:'active',start_date:'2026-01-01',end_date:'2026-11-12'}})`), false);
  assert.equal(run(`currentMedication({data:{status:'planned',start_date:'2026-01-01',end_date:''}})`), false);
});

test('unverified and comparator values do not gain reference classification', () => {
  assert.equal(run(`flag({verification:'pending',data:{value:999,comparator:'=',reference_high:4}})[0]`), '待核对');
  assert.equal(run(`flag({verification:'verified',data:{value:999,comparator:'>',reference_high:4}})[0]`), '非精确值');
});

test('trend grouping separates unit and laboratory', () => {
  run(`state.data.records = [
    {kind:'observation',title:'合成指标',data:{unit:'mmol/L',lab:'A'}},
    {kind:'observation',title:'合成指标',data:{unit:'mg/dL',lab:'A'}},
    {kind:'observation',title:'合成指标',data:{unit:'mmol/L',lab:'B'}}
  ]`);
  assert.equal(run('observationGroups().length'), 3);
  run('state.data.records = []');
});

test('trend excludes pending and nonexact points', () => {
  const rendered = run(`chart([
    {title:'合成指标',date:'2026-01-01',verification:'verified',data:{value:2,comparator:'=',unit:'x'}},
    {title:'合成指标',date:'2026-01-02',verification:'pending',data:{value:3,comparator:'=',unit:'x'}},
    {title:'合成指标',date:'2026-01-03',verification:'verified',data:{value:4,comparator:'>',unit:'x'}}
  ])`);
  assert.ok(rendered.includes('至少需要两条'));
  assert.ok(!rendered.includes('chart-line'));
});

test('constant-value and same-day charts produce finite coordinates', () => {
  const rendered = run(`chart([
    {title:'合成指标',date:'2026-01-01',verification:'verified',data:{value:2,comparator:'=',unit:'x'}},
    {title:'合成指标',date:'2026-01-01',verification:'verified',data:{value:2,comparator:'=',unit:'x'}}
  ])`);
  assert.ok(rendered.includes('chart-line'));
  assert.ok(!/NaN|Infinity/.test(rendered));
});

test('extreme chart range shows a safe fallback', () => {
  const rendered = run(`chart([
    {title:'合成指标',date:'2026-01-01',verification:'verified',data:{value:-1e308,comparator:'=',unit:'x'}},
    {title:'合成指标',date:'2026-01-02',verification:'verified',data:{value:1e308,comparator:'=',unit:'x'}}
  ])`);
  assert.ok(rendered.includes('数值量级过大'));
  assert.ok(!/NaN|Infinity/.test(rendered));
});

test('search matches free text and department together', () => {
  run(`state.data.records = [{kind:'visit',title:'合成检查',department:'全科',topic:'年度',notes:'合成备注',source_label:'',data:{hospital:'测试机构'}}];state.query='测试机构';state.department='全科'`);
  assert.equal(run('filterRecords().length'), 1);
  run(`state.department='口腔科'`);
  assert.equal(run('filterRecords().length'), 0);
  run(`state.data.records=[];state.department='';state.query=''`);
});

test('stale plan adopts backend safety restrictions including age', () => {
  assert.equal(run(`planStale({constraints:{allergies:[],diet:'balanced'}})`), false);
  run(`state.data.nutrition_restrictions=['未成年人']`);
  assert.equal(run(`planStale({constraints:{allergies:[],diet:'balanced'}})`), true);
  run(`state.data.nutrition_restrictions=[]`);
  assert.equal(run(`planStale({constraints:{allergies:['牛奶'],diet:'balanced'}})`), true);
});

test('all eleven routes render empty states without exceptions', () => {
  for (const view of ['homeView', 'timelineView', 'documentWorkspaceView', 'trendsView', 'careView', 'mealWorkspaceView', 'assistantView', 'summaryView', 'settingsView', 'departmentsView', 'modelsView']) {
    const rendered = run(`${view}()`);
    assert.ok(rendered.length > 100, view);
    assert.ok(!rendered.includes('undefined'), view);
  }
});

test('blank personal profile renders neutral titles and no demo banner on all routes', () => {
  const original = run('JSON.stringify(state.data.profile)');
  run(`state.data.profile.name='';state.data.profile.diet='unspecified';state.data.profile.diet_acknowledged=false`);
  for (const view of ['homeView', 'timelineView', 'documentWorkspaceView', 'trendsView', 'careView', 'mealWorkspaceView', 'assistantView', 'summaryView', 'settingsView', 'departmentsView', 'modelsView']) {
    const html = run(`${view}()`);
    assert.ok(!/合成演示|体验档案|示例医生|示例健康中心|--demo|undefined|NaN/.test(html), view);
  }
  assert.ok(run('homeView()').includes('我的健康档案'));
  assert.ok(!run('homeView()').includes('你好，'));
  assert.ok(run('summaryView()').includes('<h2>就医摘要</h2>'));
  assert.ok(run('settingsView()').includes('name="name" value="" maxlength="40"'));
  assert.ok(run('settingsView()').includes('value="unspecified" selected>暂未填写'));
  assert.ok(run('mealsView()').includes('饮食偏好未填写'));
  assert.ok(!run('mealsView()').includes('均衡搭配偏好'));
  run(`state.data.profile=${original}`);
});

test('empty trends do not imply a prior measurement', () => {
  const html = run('chart([])');
  assert.ok(html.includes('还没有检验指标'));
  assert.ok(!html.includes('再记录一次'));
  assert.ok(!html.includes('chart-line'));
});

test('assistant task tabs and medical warnings are present for all modes', () => {
  for (const task of ['breakfast', 'document', 'chat', 'local']) {
    run(`state.aiTask=${JSON.stringify(task)}`);
    const rendered = run('assistantView()');
    assert.ok(rendered.includes('测试安全提示'));
    assert.ok(rendered.includes('aria-selected="true"'));
  }
  run(`state.aiTask='breakfast'`);
});

test('draft output and provenance are text only, not active markup', () => {
  const rendered = run(`analysisResult({id:'synthetic',task:'breakfast',result:{summary:'<script>unsafe()</script>',foods:[{name:'<img src=x>',portion:'unknown',confidence:'low'}],uncertainties:['<iframe>'],suggestions:[],questions:[]},intake:{},provenance:{provider:'custom',model:'<svg>',endpoint:'https://example.com/v1',submitted_text:'<script>unsafe()</script>'}})`);
  assert.ok(rendered.includes('AI 草稿'));
  assert.ok(rendered.includes('记录实际饮食'));
  assert.ok(rendered.includes('&lt;script&gt;'));
  assert.ok(!rendered.includes('<script>'));
  assert.ok(!rendered.includes('<img src=x>'));
});

test('department folders preserve pending provenance and custom record names', () => {
  run(`state.data.departments=[{name:'内分泌科',group:'内科',description:'血糖',keywords:['血糖']}]; state.data.documents=[{id:'doc',filename:'合成.txt',routing:{status:'pending',links:[{name:'内分泌科'}]}}];state.data.records=[{kind:'visit',department:'自定义合成科室',document_id:'doc'}]`);
  assert.equal(run(`specialtyData('内分泌科').items.length`), 1);
  assert.ok(run(`specialtyFolders()`).includes('待确认'));
  assert.ok(run(`departmentCatalog().some(item=>item.name==='自定义合成科室')`));
  run(`state.specialtyQuery='血糖'`);
  assert.ok(run('specialtyFolders()').includes('内分泌科'));
  assert.ok(!run('specialtyFolders()').includes('自定义合成科室'));
  run(`state.specialtyQuery='';state.data.records=[];state.data.documents=[];state.data.departments=[]`);
});

test('privacy labels disclose optional cloud and memory-only key', () => {
  assert.ok(run('settingsView()').includes('逐次确认后才外发'));
  assert.ok(!run('settingsView()').includes('无云端 API'));
  assert.ok(run('modelsView()').includes('重启后需重新填写'));
  assert.ok(!source.includes('localStorage'));
});

test('two-section navigation groups daily and archive views with compact model settings', () => {
  assert.equal(run('navSections.map(section => section[0]).join(",")'), '日常记录,医疗档案');
  assert.equal(run(`routeGroup('wearables')`), '日常记录');
  assert.equal(run(`routeGroup('timeline')`), '医疗档案');
  assert.equal(run(`routeGroup('models')`), '设置');
  run(`state.data.cloud={provider:'deepseek',base_url:'https://api.deepseek.com',model:'deepseek-flash',vision:true,has_key:false,providers:[{id:'deepseek',name:'DeepSeek（深度求索）',base_url:'https://api.deepseek.com'}]}`);
  const html = run('modelsView()');
  assert.ok(html.includes('deepseek-flash'));
  assert.ok(html.includes('https://api.deepseek.com'));
  assert.ok(html.includes('方式二：使用 ChatGPT 账号 · Codex'));
});

test('user data in profile and summary is escaped', () => {
  run(`state.data.profile.name='<img src=x onerror=alert(1)>'`);
  const rendered = run('summaryView()');
  assert.ok(rendered.includes('&lt;img'));
  assert.ok(!rendered.includes('<img src=x'));
  run(`state.data.profile.name='合成测试'`);
});

test('all record kinds offer explicit source and kind-specific forms', () => {
  for (const kind of ['visit', 'observation', 'medication', 'symptom', 'condition', 'reminder']) {
    assert.ok(run(`recordFields('${kind}')`).includes('name='));
  }
});

test('summary retains visit conclusions, notes and original filenames', () => {
  run(`state.data.documents=[{id:'synthetic',filename:'合成原件.txt'}]`);
  const details = run(`summaryDetails({kind:'visit',document_id:'synthetic',department:'全科',topic:'合成主题',notes:'合成补充',data:{doctor:'合成医生',reason:'合成主诉',conclusion:'合成原文结论'}})`);
  for (const value of ['合成原文结论', '合成主诉', '合成医生', '合成补充', '合成原件.txt']) assert.ok(details.includes(value));
  run('state.data.documents=[]');
});

test('summary keeps medication dates, source, symptom triggers and diet notes', () => {
  assert.ok(run(`summaryDetails({kind:'medication',data:{start_date:'2026-01-01',end_date:'',prescriber:'合成处方来源'}})`).includes('合成处方来源'));
  assert.ok(run(`summaryDetails({kind:'symptom',data:{triggers:'合成诱因',red_flags:true}})`).includes('危险表现'));
  run(`state.data.profile.diet_notes='合成饮食医嘱'`);
  assert.ok(run('summaryView()').includes('合成饮食医嘱'));
  run(`state.data.profile.diet_notes=''`);
});

test('trend chart renders reference band only when bounds match and single value renders range bar', () => {
  const consistent = run(`chart([
    {title:'空腹血糖',date:'2026-01-01',verification:'verified',data:{value:5.1,comparator:'=',unit:'mmol/L',reference_low:3.9,reference_high:6.1}},
    {title:'空腹血糖',date:'2026-02-01',verification:'verified',data:{value:6.8,comparator:'=',unit:'mmol/L',reference_low:3.9,reference_high:6.1}}
  ], true)`);
  assert.ok(consistent.includes('ref-band'));
  assert.ok(consistent.includes('chart-point out'));
  assert.ok(!/NaN|Infinity|style=/.test(consistent));
  const mismatched = run(`chart([
    {title:'空腹血糖',date:'2026-01-01',verification:'verified',data:{value:5.1,comparator:'=',unit:'mmol/L',reference_low:3.9,reference_high:6.1}},
    {title:'空腹血糖',date:'2026-02-01',verification:'verified',data:{value:5.4,comparator:'=',unit:'mmol/L',reference_low:3.5,reference_high:6.0}}
  ], true)`);
  assert.ok(!mismatched.includes('ref-band'));
  const single = run(`chart([
    {title:'空腹血糖',date:'2026-01-01',verification:'verified',data:{value:5.2,comparator:'=',unit:'mmol/L',reference_low:3.9,reference_high:6.1}}
  ], true)`);
  assert.ok(single.includes('range-bar-chart'));
  assert.ok(single.includes('至少需要两条'));
  assert.ok(!single.includes('chart-line'));
  assert.ok(!/NaN|Infinity|style=/.test(single));
  const tight = run(`rangeBar({title:'极端值',date:'2026-01-01',verification:'verified',data:{value:120,comparator:'=',unit:'U/L',reference_low:3.9,reference_high:4.1}})`);
  assert.ok(tight.includes('3.9～4.1'));
  assert.ok(!/NaN|Infinity|style=/.test(tight));
  assert.equal(run(`rangeBar({title:'极端溢出',date:'2026-01-01',verification:'verified',data:{value:1e308,comparator:'=',unit:'x',reference_low:-1e308,reference_high:1}})`), '');
});

test('blank vault shows onboarding checklist and documents view enables image preview only for text/image', () => {
  assert.ok(run('homeView()').includes('onboarding-card'));
  run(`state.data.documents=[{id:'img1',filename:'化验单.jpg',mime:'image/jpeg',size:2048,links:0,sha256:'a'.repeat(64),created_at:'2026-11-01T00:00:00Z'},{id:'pdf1',filename:'报告.pdf',mime:'application/pdf',size:4096,links:0,sha256:'b'.repeat(64),created_at:'2026-11-01T00:00:00Z'}]`);
  assert.ok(!run('homeView()').includes('onboarding-card'));
  const docsHtml = run('documentsView()');
  assert.ok(docsHtml.includes('data-action="preview-document" data-id="img1"'));
  assert.ok(!docsHtml.includes('data-action="preview-document" data-id="pdf1"'));
  run('state.data.documents=[]');
});

test('archive actions use clear upload-vs-manual wording and record form supports inline attachment upload', () => {
  const home = run('homeView()'), timeline = run('timelineView()');
  assert.ok(home.includes('上传资料') && home.includes('手动记录'));
  assert.ok(timeline.includes('上传资料') && timeline.includes('手动记录'));
  assert.ok(!home.includes('导入资料') && !home.includes('新增记录'));
  assert.ok(!timeline.includes('导入报告') && !timeline.includes('新增记录'));
});

test('archive empty states show task choices instead of empty filters and duplicate document lists', () => {
  const original = run('JSON.stringify(state.data)');
  try {
    run('state.data.records=[];state.data.documents=[]');
    const timeline = run('timelineView()'), documents = run('documentWorkspaceView()');
    for (const label of ['上传体检 / 检查报告', '记一次看病', '录一条检验指标', '记正在吃的药']) assert.ok(timeline.includes(label), label);
    assert.ok(!timeline.includes('id="record-search"'));
    assert.ok(documents.includes('id="upload-zone"'));
    assert.ok(documents.includes('不会自动发给模型'));
    assert.ok(!documents.includes('报告分科与整理'));
    assert.ok(!documents.includes('doc-card-list'));
  } finally { run(`state.data=${original}`); }
});

test('merged document cards retain safe actions and do not render each original twice', () => {
  const original = run('JSON.stringify(state.data.documents)');
  try {
    run(`state.data.documents=[{id:'img-safe',filename:'<img src=x onerror=alert(1)>.png',mime:'image/png',size:100,links:1,sha256:'a'.repeat(64),created_at:'2026-01-01T00:00:00Z',routing:{status:'pending',links:[]}},{id:'pdf-safe',filename:'synthetic.pdf',mime:'application/pdf',size:200,links:0,sha256:'b'.repeat(64),created_at:'2026-01-01T00:00:00Z'}]`);
    const html = run('documentWorkspaceView()');
    assert.equal((html.match(/class="doc-card"/g) || []).length, 2);
    assert.equal((html.match(/class="doc-card-list"/g) || []).length, 1);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;.png'));
    assert.ok(!html.includes('<img src=x'));
    assert.ok(html.includes('下载查看'));
    assert.ok(!html.includes('data-action="preview-document" data-id="pdf-safe"'));
    const more = html.slice(html.indexOf('<details class="doc-more"'), html.indexOf('</details>'));
    for (const action of ['route-document', 'download-document', 'delete-document']) assert.ok(more.includes(`data-action="${action}"`));
    assert.ok(more.includes('校验标识'));
    assert.ok(html.includes('未分科，可稍后整理'));
  } finally { run(`state.data.documents=${original}`); }
});

test('home reminders show due tiers and expiring active medication notice without clutter when absent', () => {
  const originalRecords = run('JSON.stringify(state.data.records)');
  const originalToday = run('JSON.stringify(state.data.today)');
  try {
    run(`state.data.today='2026-11-13'; state.data.records=[
      { id: 'r1', kind: 'reminder', title: '今天复查', date: '2026-11-13', department: '', topic: '', verification: 'verified', data: { done: false, category: 'followup' } },
      { id: 'r2', kind: 'reminder', title: '五天后抽血', date: '2026-11-18', department: '', topic: '', verification: 'verified', data: { done: false, category: 'check' } },
      { id: 'm1', kind: 'medication', title: '合成降压药', date: '2026-10-01', department: '', topic: '', verification: 'verified', data: { status: 'active', dose: '5mg', frequency: '每日一次', start_date: '2026-10-01', end_date: '2026-11-15', prescriber: '合成医院' } }
    ]`);
    const html = run('homeView()');
    assert.ok(html.includes('今日到期'));
    assert.ok(html.includes('近 7 日'));
    assert.ok(html.includes('med-expiry-note'));
    assert.ok(html.includes('1 条在用药已到或临近结束日期'));
    run('state.data.records=[]');
    assert.ok(!run('homeView()').includes('med-expiry-note'));
  } finally {
    run(`state.data.records=${originalRecords}; state.data.today=${originalToday}`);
  }
});

test('analysisResult renders deterministic safety rubric warnings and unmatched excerpt badge', () => {
  const html = run(`analysisResult({
    id: 'a1', task: 'document', document_id: null, intake: {}, created_at: '2026-11-13T08:00:00Z',
    result: { summary: '合成摘要', suggestions: [], uncertainties: [], questions: [], departments: [], excerpts: [{ title: '血糖', quote: '编造内容', location: '第1行', department: '内分泌科' }] },
    provenance: { provider: 'openai', model: 'synthetic', endpoint: 'offline', source: null, submitted_text: '{}' },
    safety_checks: { warnings: [{ code: 'excerpt_unmatched', message: '有 1 条摘录未在本地文本原件中精确逐字匹配' }], unmatched_excerpts: [0] },
  })`);
  assert.ok(html.includes('本机规则核查提醒'));
  assert.ok(html.includes('有 1 条摘录未在本地文本原件中精确逐字匹配'));
  assert.ok(html.includes('原文未精确匹配'));
});
