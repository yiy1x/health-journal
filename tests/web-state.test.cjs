const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../health_journal/web/app.js'), 'utf8');
const fixture = {
  today: '2026-11-13', version: '1.1.1', records: [], documents: [], plans: [], analyses: [], departments: [],
  profile_version: 'initial-version', profile: { name: '合成', birth_date: '', sex: 'unspecified', allergies: [], diet: 'balanced', clinical_diet: false, diet_notes: '', diet_acknowledged: true, emergency_contact: '', notes: '' },
  allergens: [], nutrition_restrictions: [], recipes: [], audits: [], model: '', demo: false,
  nutrition_notice: '合成', safety: '合成测试', data_directory: '/synthetic',
};

function harness(wearableUI = null) {
  const listeners = {}, windowListeners = {}, modalListeners = {}, requests = [];
  const elements = new Map();
  const root = { innerHTML: '' }, toast = {}, dirty = [];
  let saving = null;
  const modal = { open: false, innerHTML: '', querySelector: () => null, close() { this.open = false; }, showModal() { this.open = true; }, addEventListener(name, callback) { modalListeners[name] = callback; } };
  const leaveListeners = {};
  const leaveModal = { ...modal, addEventListener(name, callback) { leaveListeners[name] = callback; } };
  const location = { hash: '#home' };
  const context = vm.createContext({
    ...(wearableUI ? { WearableUI: wearableUI } : {}),
    URL, URLSearchParams, console, location,
    history: { replaceState(data, title, hash) { location.hash = hash; } },
    setTimeout: () => 1, clearTimeout() {},
    document: {
      querySelector(selector) {
        if (elements.has(selector)) return elements.get(selector);
        if (selector === '#app') return root;
        if (selector === '#modal') return modal;
        if (selector === '#leave-modal') return leaveModal;
        if (selector === '#leave-message') return {};
        if (selector === '#leave-cancel' || selector === '#leave-confirm') return { addEventListener(name, callback) { leaveListeners[selector] = callback; } };
        if (selector.includes('meta[')) return { content: 'synthetic' };
        if (selector === '#toast') return toast;
        if (selector.includes('data-saving')) return saving;
        if (selector === '.sidebar nav') return { querySelector: () => ({}), scrollWidth: 0, clientWidth: 1 };
        return null;
      },
      querySelectorAll: () => dirty.filter(form => form.dataset.dirty === 'true'),
      addEventListener(name, callback) { (listeners[name] ||= []).push(callback); },
    },
    window: { addEventListener(name, callback) { windowListeners[name] = callback; }, scrollTo() {} },
    FormData: class extends URLSearchParams { constructor(form) { super(form.controls.some(control => control.disabled) ? [] : form.fields); } },
    fetch: (url, options) => new Promise((resolve, reject) => { requests.push({ url, options, reject, resolve: body => resolve({ ok: true, json: async () => body }) }); }),
  });
  const run = expression => vm.runInContext(expression, context);
  vm.runInContext(source, context);
  run(`state.data=${JSON.stringify(fixture)}`);
  requests.shift();
  return { run, context, root, modal, leaveModal, leaveListeners, listeners, windowListeners, modalListeners, requests, dirty, location, elements, saving(value) { saving = value; } };
}

function form(id, fields, dataset = {}) {
  const message = { isConnected: true, textContent: '' };
  const controls = [{ disabled: false }, { disabled: false }];
  return { id, fields, controls, dataset, isConnected: true, querySelector: () => message, querySelectorAll: () => controls };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('record saved before a failed refresh cannot be resubmitted as a duplicate', async () => {
  const app = harness();
  app.modal.open = true;
  const entry = form('record-form', [['kind', 'symptom'], ['date', '2026-11-13'], ['title', '合成症状']], { dirty: 'true' });
  app.dirty.push(entry);
  const pending = app.listeners.submit[0]({ target: entry, preventDefault() {} });
  app.requests[0].resolve({ id: 'saved-record', version: 1 }); await tick();
  app.requests[1].reject(new Error('synthetic refresh failure')); await pending;
  assert.equal(entry.dataset.dirty, undefined);
  assert.ok(app.run("document.querySelector('#toast').textContent").includes('已保存'));
  assert.ok(app.run("document.querySelector('#toast').textContent").includes('刷新失败'));
  await app.listeners.submit[0]({ target: entry, preventDefault() {} });
  assert.equal(app.requests.length, 2);
});

test('inline original upload keeps its association even if the state refresh fails', async () => {
  const app = harness();
  const select = { options: [], value: '', append(option) { this.options.push(option); } };
  const status = {}, message = { isConnected: true };
  const entry = form('record-form', [], { dirty: 'true' });
  entry.querySelector = selector => selector === '[name="document_id"]' ? select : selector === '#record-doc-status' ? status : message;
  app.context.document.createElement = () => ({});
  const input = { id: 'record-doc-upload', files: [{ name: '合成报告.txt', size: 12 }], closest: () => entry };
  const pending = app.listeners.change[0]({ target: input });
  app.requests[0].resolve({ id: 'saved-doc', filename: '合成报告.txt', mime: 'text/plain' }); await tick();
  app.requests[1].reject(new Error('synthetic refresh failure')); await pending;
  assert.equal(select.value, 'saved-doc');
  assert.equal(select.options.length, 1);
  assert.equal(entry.dataset.dirty, 'true');
  assert.ok(message.textContent.includes('原件已保存'));
  assert.ok(message.textContent.includes('刷新失败'));
  assert.equal(app.run('state.importBusy'), false);
  assert.ok(entry.controls.every(control => !control.disabled));
});

test('all persistent forms distinguish a committed write from a failed refresh', async () => {
  const cases = [
    ['profile-form', [['name', 'synthetic']], { version: 'initial-version' }],
    ['model-form', [['model', 'synthetic']], {}],
    ['cloud-config-form', [['provider', 'custom'], ['model', 'synthetic'], ['api_key', 'synthetic']], { revision: 'synthetic' }],
    ['codex-config-form', [['model', 'synthetic']], { revision: 'synthetic' }],
    ['routing-form', [], { id: 'synthetic', version: 1 }],
    ['actual-intake-form', [['date', '2026-11-13'], ['meal', 'breakfast'], ['note', 'synthetic']], { id: 'synthetic', version: 1 }],
    ['text-import-form', [['filename', 'synthetic'], ['content', 'synthetic original']], {}],
    ['meal-log-form', [['note', 'synthetic']], { date: '2026-11-13', meal: 'breakfast', revision: 1 }],
  ];
  for (const [id, fields, dataset] of cases) {
    const app = harness();
    app.context.Blob = Blob;
    app.run(`state.data.plans=[{date:'2026-11-13',revision:1,meals:{breakfast:{}}}]`);
    const entry = form(id, fields, { ...dataset, dirty: 'true' });
    const pending = app.listeners.submit[0]({ target: entry, preventDefault() {} });
    assert.equal(app.requests.length, 1, id);
    app.requests[0].resolve({ version: 2 }); await tick();
    assert.equal(app.requests[1].url, '/api/state', id);
    app.requests[1].reject(new Error('synthetic refresh failure')); await pending;
    assert.equal(entry.dataset.dirty, undefined, id);
    assert.equal(entry.dataset.committed, 'true', id);
    assert.equal(entry.dataset.saving, undefined, id);
    assert.ok(entry.controls.every(control => control.disabled), id);
    assert.ok(app.run("document.querySelector('#toast').textContent").includes('已保存'), id);
    await app.listeners.submit[0]({ target: entry, preventDefault() {} });
    assert.equal(app.requests.length, 2, id);
  }
});

test('a rejected write keeps inputs editable and dirty, without claiming it was saved', async () => {
  const app = harness();
  const entry = form('record-form', [['kind', 'symptom'], ['title', 'synthetic']], { dirty: 'true' });
  const pending = app.listeners.submit[0]({ target: entry, preventDefault() {} });
  app.requests[0].reject(new Error('synthetic version conflict')); await pending;
  assert.equal(entry.dataset.dirty, 'true');
  assert.equal(entry.dataset.committed, undefined);
  assert.equal(entry.dataset.saving, undefined);
  assert.ok(entry.controls.every(control => !control.disabled));
  assert.equal(entry.querySelector('.form-message').textContent, 'synthetic version conflict');
});

test('consent modal lets user deselect records, re-prepares frozen preview, and clears consent checkbox', async () => {
  const app = harness();
  app.run(`state.route='assistant'; state.aiEngine='api'; state.aiTask='chat';`);
  const analysisForm = form('cloud-analysis-form', [['text', '整理最近记录'], ['document_id', ''], ['include_records', 'on'], ['style', 'concise']]);
  const pendingPreview = app.run('previewCloud')(analysisForm, new app.context.FormData(analysisForm));
  assert.equal(app.requests[0].url, '/api/ai/prepare');
  app.requests[0].resolve({
    approval_id: 'approval-1', endpoint: 'https://api.example.com/v1/chat/completions', model: 'synthetic',
    notice: 'synthetic notice', text: '{"record_excerpts":"A\\nB"}', system_prompt: 'sys',
    candidate_records: [
      { id: 'rec-1', title: '空腹血糖', date: '2026-11-10', kind: 'observation', verification: 'verified' },
      { id: 'rec-2', title: '私密记录', date: '2026-11-11', kind: 'visit', verification: 'pending' },
    ],
    selected_record_ids: ['rec-1', 'rec-2'],
  });
  await pendingPreview;
  assert.ok(app.modal.innerHTML.includes('name="consent_record"'));
  assert.ok(app.modal.innerHTML.includes('私密记录'));

  const check1 = { name: 'consent_record', value: 'rec-1', checked: true, disabled: false };
  const check2 = { name: 'consent_record', value: 'rec-2', checked: false, disabled: false };
  const confirmBox = { checked: true };
  const submitButton = { disabled: false };
  const previewEl = { textContent: '{"record_excerpts":"A\\nB"}' };
  const countEl = { textContent: '2' };
  const messageEl = { textContent: '' };
  const consentForm = {
    id: 'cloud-consent-form', isConnected: true, dataset: { approval: 'approval-1' },
    querySelectorAll: () => [check1, check2],
    querySelector: selector => ({
      'button[type="submit"]': submitButton,
      'input[name="consent"]': confirmBox,
      '.consent-preview': previewEl,
      '#consent-record-count': countEl,
      '.form-message': messageEl,
    })[selector] || null,
  };
  check2.closest = selector => selector === '#cloud-consent-form' ? consentForm : null;
  const pendingRefine = app.listeners.change[0]({ target: check2 });
  assert.equal(confirmBox.checked, false);
  assert.equal(submitButton.disabled, true);
  const refineBody = JSON.parse(app.requests[1].options.body);
  assert.deepEqual(refineBody.record_ids, ['rec-1']);
  assert.equal(refineBody.replace_approval_id, 'approval-1');
  app.requests[1].resolve({ approval_id: 'approval-2', text: '{"record_excerpts":"A"}', selected_record_ids: ['rec-1'] });
  await pendingRefine;
  assert.equal(consentForm.dataset.approval, 'approval-2');
  assert.equal(previewEl.textContent, '{"record_excerpts":"A"}');
  assert.equal(countEl.textContent, '1');
  assert.equal(submitButton.disabled, false);
});

test('changing assistant style persists explicit preference via /api/assistant/prefs', async () => {
  const app = harness();
  const select = { id: 'ai-style', value: 'doctor_prep', closest: selector => selector === '#cloud-analysis-form' ? {} : null };
  const pending = app.listeners.change[0]({ target: select });
  assert.equal(app.requests[0].url, '/api/assistant/prefs');
  assert.equal(JSON.parse(app.requests[0].options.body).style, 'doctor_prep');
  app.requests[0].resolve({ style: 'doctor_prep' });
  await pending;
  assert.equal(app.run('state.aiStyle'), 'doctor_prep');
  assert.equal(app.run('state.data.assistant_style'), 'doctor_prep');
});

test('daily top navigation includes review subroute and preserves the selected date', () => {
  const app = harness({ configure() {}, state: { day: '2026-10-05' }, requestedTab: () => 'review', view: () => '<h1>近期回顾</h1>' });
  const html = app.run('views.wearables()');
  assert.ok(html.includes('href="#wearables?date=2026-10-05"'));
  assert.ok(html.includes('href="#wearables?tab=review&date=2026-10-05" class="active"'));
  assert.ok(html.includes('href="#meals"'));
  assert.ok(html.includes('近期回顾'));
  assert.equal(app.run(`routeState('#wearables?tab=review&date=2026-10-05',state.data).route`), 'wearables');
});

test('leaving daily draft for review still requires confirmation rather than silently discarding', () => {
  let hasDraft = true;
  const app = harness({ configure() {}, hasQuickDraft: () => hasDraft, clearQuickDrafts() { hasDraft = false; } });
  app.location.hash = '#wearables?date=2026-10-05'; app.run("state.route='wearables'");
  app.run("navigate('wearables?tab=review&date=2026-10-05')");
  assert.equal(app.leaveModal.open, true);
  app.leaveListeners['#leave-cancel']();
  assert.equal(hasDraft, true);
  assert.equal(app.location.hash, '#wearables?date=2026-10-05');
  app.run("navigate('wearables?tab=review&date=2026-10-05')");
  app.leaveListeners['#leave-confirm']();
  assert.equal(hasDraft, false);
  assert.equal(app.location.hash, '#wearables?tab=review&date=2026-10-05');
});

test('daily record form prefills past dates without changing the selected journal or issuing requests', () => {
  const app = harness();
  app.location.hash = '#wearables?date=2026-10-05';
  app.run(`state.route='wearables'`);
  assert.equal(app.run(`openDailyRecordForm('symptom','2026-10-05')`), true);
  assert.ok(app.modal.innerHTML.includes('name="date" value="2026-10-05"'));
  assert.ok(app.modal.innerHTML.includes('value="symptom" selected'));
  app.run('closeModal()');
  assert.equal(app.run(`openDailyRecordForm('medication','2026-10-05')`), true);
  assert.ok(app.modal.innerHTML.includes('name="start_date" value="2026-10-05"'));
  assert.equal(app.location.hash, '#wearables?date=2026-10-05');
  assert.equal(app.requests.length, 0);
});

test('daily entry rejects invalid or future dates and unsupported kinds', () => {
  const app = harness();
  for (const [kind, day] of [['symptom', '2026-02-30'], ['medication', '2027-01-01'], ['symptom', '1899-01-01'], ['condition', '2026-10-05']]) {
    assert.equal(app.run(`openDailyRecordForm('${kind}','${day}')`), false);
    assert.equal(app.modal.open, false);
  }
});

test('daily page has only the page storage notice, not extra sidebar or footer privacy banners', () => {
  const app = harness({ configure() {}, enter() {}, view: () => '<section class="daily-local-strip">本机保存与备份</section>', hydrateThumbs() {}, state: { day: '2026-11-13' } });
  app.location.hash = '#wearables'; app.run('render()');
  assert.ok(!app.root.innerHTML.includes('sidebar-bottom'));
  assert.ok(!app.root.innerHTML.includes('本地模式'));
  assert.ok(!app.root.innerHTML.includes('云端分析逐次确认'));
  assert.equal((app.root.innerHTML.match(/本机保存与备份/g) || []).length, 1);
});

test('symptom save from journal posts once to shared records and refreshes the journal without navigation', async () => {
  let adapter;
  const app = harness({ configure(value) { adapter = value; }, enter() {}, view: () => '<div>daily synthetic view</div>', hydrateThumbs() {}, state: { day: '2026-10-05' } });
  app.location.hash = '#wearables?date=2026-10-05';
  app.run(`state.route='wearables'`);
  assert.equal(adapter.openRecordForm('symptom', '2026-10-05'), true);
  const entry = form('record-form', [['kind', 'symptom'], ['date', '2026-10-05'], ['title', '合成症状'], ['department', '全科'], ['topic', ''], ['notes', ''], ['source_label', '个人自述'], ['document_id', ''], ['severity', '2'], ['status', 'ongoing'], ['duration', ''], ['triggers', '']], { dirty: 'true' });
  const pending = app.listeners.submit[0]({ target: entry, preventDefault() {} });
  assert.equal(app.requests[0].url, '/api/records');
  const payload = JSON.parse(app.requests[0].options.body);
  assert.equal(payload.date, '2026-10-05');
  assert.equal(payload.kind, 'symptom');
  assert.equal(payload.verification, 'pending');
  await app.listeners.submit[0]({ target: entry, preventDefault() {} });
  assert.equal(app.requests.length, 1);
  const saved = { ...payload, id: 'shared-symptom', version: 1 };
  app.requests[0].resolve(saved); await tick();
  app.requests[1].resolve({ ...fixture, records: [saved] }); await pending;
  assert.equal(adapter.data().records[0].id, 'shared-symptom');
  assert.equal(app.location.hash, '#wearables?date=2026-10-05');
  assert.equal(entry.dataset.dirty, undefined);
});

test('all archive pages provide links to overview and medical summary outside hidden sidebar', () => {
  const app = harness();
  for (const route of ['home', 'timeline', 'departments', 'documents', 'trends', 'care', 'summary']) {
    const html = app.run(`views['${route}']()`);
    const navigation = html.slice(0, html.indexOf('</nav>'));
    assert.ok(navigation.includes('href="#home"'), route);
    assert.ok(navigation.includes('href="#summary"'), route);
    assert.ok(navigation.includes(`href="#${route}" class="active"`), route);
  }
});

test('desktop duplicate archive destinations are mobile-only while all routes remain linked', () => {
  const app = harness();
  const html = app.run(`sectionTabs(archiveTabs,'documents','诊疗与资料视图')`);
  assert.match(html, /href="#home"[^>]*data-mobile-only="true"/);
  assert.match(html, /href="#summary"[^>]*data-mobile-only="true"/);
  assert.match(html, /href="#documents" class="active" aria-current="page"/);
  assert.equal(app.run('archiveTabs.filter(item=>!item[2]).length'), 5);
  assert.ok(app.run('views.home()').startsWith('<nav class="section-subtabs" aria-label="诊疗与资料视图" data-mobile-only="true">'));
  assert.equal(app.run(`routes.find(item=>item[0]==='documents')[1]`), '报告原件');
  assert.equal(app.run(`routes.find(item=>item[0]==='timeline')[1]`), '诊疗记录');
});

test('switching providers resets the previous model and image capability', async () => {
  const app = harness();
  app.run(`state.data.cloud={providers:[{id:'deepseek',base_url:'https://api.deepseek.com'},{id:'custom',base_url:''}]}`);
  const base = { value: '' }, model = { value: 'old-provider-model' }, key = { value: 'synthetic-key' }, vision = { checked: true };
  app.elements.set('#cloud-base', base); app.elements.set('#cloud-model', model);
  app.elements.set('#cloud-config-form [name="api_key"]', key); app.elements.set('#cloud-config-form [name="vision"]', vision);
  await app.listeners.change[0]({ target: { id: 'cloud-provider', value: 'deepseek' } });
  assert.equal(model.value, 'deepseek-flash');
  assert.equal(base.value, 'https://api.deepseek.com');
  assert.equal(key.value, '');
  assert.equal(vision.checked, false);
  await app.listeners.change[0]({ target: { id: 'cloud-provider', value: 'custom' } });
  assert.equal(model.value, '');
  assert.equal(base.readOnly, false);
});

test('AI attachment upload rejects concurrent uploads and blocks navigation until complete', async () => {
  const app = harness();
  const file = { name: 'synthetic.txt', size: 8 };
  const upload = () => app.listeners.change[0]({ target: { id: 'ai-upload', value: 'synthetic', files: [file] } });
  const pending = upload();
  assert.equal(app.run('state.importBusy'), true);
  app.run(`navigate('settings')`);
  assert.equal(app.location.hash, '#home');
  await upload();
  assert.equal(app.requests.length, 1);
  app.requests[0].resolve({ id: 'synthetic-doc' }); await tick();
  app.requests[1].resolve(fixture); await pending;
  assert.equal(app.run('state.aiDocument'), 'synthetic-doc');
  assert.equal(app.run('state.importBusy'), false);
});

test('AI upload reports saved state accurately if refresh fails', async () => {
  const app = harness();
  const pending = app.listeners.change[0]({ target: { id: 'ai-upload', value: '', files: [{ name: 'synthetic.txt', size: 8 }] } });
  app.requests[0].resolve({ id: 'synthetic-doc' }); await tick();
  app.requests[1].reject(new Error('synthetic offline')); await pending;
  assert.equal(app.run('state.importBusy'), false);
  assert.match(app.run('document.querySelector("#toast").textContent'), /已保存/);
});

test('attachment selection updates its visible filename without losing text draft', async () => {
  const app = harness();
  app.location.hash = '#assistant';
  app.run(`state.aiText='synthetic retained text';state.data.documents=[{id:'doc',filename:'synthetic selected.txt'}]`);
  await app.listeners.change[0]({ target: { name: 'document_id', value: 'doc', closest: () => ({}) } });
  assert.ok(app.root.innerHTML.includes('synthetic selected.txt'));
  assert.equal(app.run('state.aiText'), 'synthetic retained text');
});

test('record form cannot overwrite a dirty dialog or crash when creation is refused', () => {
  const app = harness();
  app.modal.open = true;
  app.modal.innerHTML = 'synthetic unsaved input';
  app.modal.querySelector = selector => selector.includes('data-dirty') ? { dataset: { dirty: 'true' } } : null;
  assert.equal(app.run('recordForm()'), false);
  assert.equal(app.modal.innerHTML, 'synthetic unsaved input');
});

test('record form opens split reference pane when linked to a document and cleans preview URLs on close', () => {
  const app = harness();
  const revoked = [];
  app.context.URL.revokeObjectURL = url => revoked.push(url);
  app.run(`state.data.documents=[{id:'doc-img',filename:'报告.png',mime:'image/png',size:1234,sha256:'a'.repeat(64)}];state.previewURLs=['blob:synthetic-1']`);
  assert.equal(app.run(`recordForm('observation', null, 'doc-img')`), true);
  assert.ok(app.modal.className.includes('split-modal'));
  assert.ok(app.modal.innerHTML.includes('id="record-ref-pane"'));
  app.run('closeModal()');
  assert.deepEqual(revoked, ['blob:synthetic-1']);
  assert.equal(app.run('state.previewURLs.length'), 0);
});

test('unsaved quick meal draft prompts before leaving wearables route and clears on confirm', () => {
  const app = harness();
  let cleared = false;
  app.context.WearableUI = { hasQuickDraft: () => !cleared, clearQuickDrafts: () => { cleared = true; }, view: () => '<div>wearables</div>', enter() {}, hydrateThumbs() {}, state: { day: '2026-11-13' } };
  app.location.hash = '#wearables';
  app.run(`state.route='wearables';navigate('home')`);
  assert.equal(app.leaveModal.open, true);
  assert.equal(app.location.hash, '#wearables');
  assert.equal(cleared, false);
  app.leaveListeners['#leave-confirm']();
  assert.equal(cleared, true);
  assert.equal(app.location.hash, '#home');
});

test('ai-route rejects deleted document safely without opening broken modal', async () => {
  const app = harness();
  app.run(`state.data.analyses=[{id:'a1',task:'document',document_id:'missing-doc',result:{departments:[{name:'全科',evidence:'synthetic'}]}}];state.data.documents=[]`);
  const target = { disabled: false, isConnected: false, dataset: { action: 'ai-route', id: 'a1' }, closest: selector => selector === '[data-action]' ? target : null };
  await app.listeners.click[0]({ target });
  assert.equal(app.modal.open, false);
  assert.equal(app.run('document.querySelector("#toast").className'), 'visible error');
});

test('Codex engine switching resets sharing and closes old consent', () => {
  const app = harness();
  app.modal.open = true;
  app.run(`state.aiProfile=true;state.aiRecords=true;state.aiText='保留文字';selectEngine('codex')`);
  assert.equal(app.run('state.aiEngine'), 'codex');
  assert.equal(app.run('state.aiProfile || state.aiRecords'), false);
  assert.equal(app.run('state.aiText'), '保留文字');
  assert.equal(app.modal.open, false);
  app.run(`state.aiBusy=true;selectEngine('api')`);
  assert.equal(app.run('state.aiEngine'), 'codex');
});

test('Codex engine switching preserves dirty settings until confirmed', () => {
  const app = harness();
  app.dirty.push(form('cloud-config-form', [], { dirty: 'true' }));
  app.run(`selectEngine('codex',true)`);
  assert.equal(app.run('state.aiEngine'), 'api');
  app.leaveListeners['#leave-cancel']();
  assert.equal(app.location.hash, '#home');
});

test('Codex preview freezes provider and task in consent dialog', async () => {
  const app = harness(), analysis = form('cloud-analysis-form', [['text', '合成']]);
  app.run(`state.route='assistant';state.aiEngine='codex'`);
  const pending = app.listeners.submit[0]({ target: analysis, preventDefault() {} });
  assert.equal(app.requests[0].url, '/api/codex/prepare');
  app.requests[0].resolve({ approval_id: 'synthetic', text: '合成', notice: '合成', model: '合成' });
  await pending;
  assert.ok(app.modal.innerHTML.includes('data-engine="codex"'));
  assert.ok(app.modal.innerHTML.includes('data-task="breakfast"'));
});

test('Codex consent submission cannot be rerouted by current engine', async () => {
  const app = harness(), consent = form('cloud-consent-form', [['consent', 'on']], { approval: 'synthetic', engine: 'codex', task: 'document' });
  const pending = app.listeners.submit[0]({ target: consent, preventDefault() {} });
  assert.equal(app.requests[0].url, '/api/codex/run');
  app.requests[0].resolve({ id: 'synthetic' }); await tick();
  app.requests[1].resolve(fixture); await tick();
  app.requests[2].resolve(fixture); await pending;
  assert.equal(app.location.hash, '#home');
  assert.equal(app.run('state.aiBusy'), false);
});

test('Codex configuration uses rendered revision and does not carry keys', async () => {
  const app = harness(), config = form('codex-config-form', [['model', 'synthetic']], { revision: 'rendered' });
  const pending = app.listeners.submit[0]({ target: config, preventDefault() {} });
  assert.equal(app.requests[0].url, '/api/codex/config');
  assert.deepEqual(JSON.parse(app.requests[0].options.body), { model: 'synthetic', vision: false, revision: 'rendered' });
  app.requests[0].resolve({}); await tick(); app.requests[1].resolve(fixture); await pending;
  assert.equal(config.dataset.saving, undefined);
});

test('Codex cancellation can recover active operation after browser reload', async () => {
  const app = harness();
  app.run(`state.data.codex={operation:'in-flight'};`);
  const pending = app.run('cancelCodex()');
  assert.equal(app.requests[0].url, '/api/codex/cancel');
  assert.equal(JSON.parse(app.requests[0].options.body).approval_id, 'in-flight');
  const duplicate = app.run('cancelCodex()'); await duplicate;
  assert.equal(app.requests.length, 1);
  app.requests[0].resolve({notice:'合成'}); await tick(); app.requests[1].resolve(fixture); await pending;
  assert.equal(app.run('state.codexCancelBusy'), false);
});

test('Codex login links reject nonofficial origins and escape account display', () => {
  const app = harness();
  for (const value of ['http://auth.openai.com/', 'https://auth.openai.com.evil.test/', 'https://user@auth.openai.com/', 'https://auth.openai.com/#hash', 'javascript:alert(1)']) {
    assert.equal(app.run(`safeCodexLoginURL(${JSON.stringify(value)})`), '');
  }
  assert.equal(app.run(`safeCodexLoginURL('https://auth.openai.com/authorize')`), 'https://auth.openai.com/authorize');
  app.run(`state.data.codex={authenticated:true,models:[],account:{email:'<script>secret</script>'}}`);
  assert.ok(!app.run('codexConnectionView()').includes('<script>secret'));
});

test('known routes, invalid hashes and missing state safely resolve', () => {
  const app = harness();
  for (const route of ['home', 'departments', 'timeline', 'documents', 'trends', 'care', 'meals', 'assistant', 'summary', 'models', 'settings']) {
    assert.equal(app.run(`routeState('#${route}', state.data).route`), route);
  }
  for (const hash of ['#nonsense', '#%E0%A4%A', '#<script>', '#', '#__proto__']) {
    assert.equal(app.run(`routeState(${JSON.stringify(hash)}, state.data).route`), 'home');
  }
  app.run('state.data=null; render()');
  assert.equal(app.root.innerHTML, '');
});

test('subroutes preserve tasks, care tabs, department and history details', () => {
  const app = harness();
  app.run(`state.data.departments=[{name:'全科'}];state.data.records=[{id:'opaque-record-id',department:'自定义科室'}];state.data.analyses=[{id:'opaque-analysis-id',task:'document'}]`);
  assert.equal(app.run(`routeState('#assistant?task=chat',state.data).task`), 'chat');
  assert.equal(app.run(`routeState('#assistant?analysis=opaque-analysis-id',state.data).task`), 'document');
  assert.equal(app.run(`routeState('#care?tab=condition',state.data).care`), 'condition');
  assert.equal(app.run(`routeState('#care?tab=bad',state.data).care`), 'medication');
  assert.equal(app.run(`routeState('#departments?department=0',state.data).department`), '全科');
  assert.equal(app.run(`routeState('#departments?department=999',state.data).department`), '');
  assert.equal(app.run(`routeState('#departments?custom=opaque-record-id',state.data).department`), '自定义科室');
  assert.equal(app.run(`routeState('#assistant?analysis=deleted-id',state.data).analysisId`), '');
});

test('unsaved form blocks render and rejected navigation leaves input intact', () => {
  const app = harness(), profile = form('profile-form', [], { dirty: 'true' });
  app.root.innerHTML = 'synthetic unsaved form';
  app.dirty.push(profile);
  app.run(`render(); navigate('#timeline')`);
  assert.equal(app.leaveModal.open, true);
  app.leaveListeners['#leave-cancel']();
  assert.equal(app.location.hash, '#home');
  assert.equal(app.root.innerHTML, 'synthetic unsaved form');
  assert.equal(profile.dataset.dirty, 'true');
  app.run(`navigate('#timeline')`); app.leaveListeners['#leave-confirm']();
  assert.equal(app.location.hash, '#timeline');
  assert.equal(profile.dataset.dirty, undefined);
});

test('saving form blocks navigation without discarding dirty status', () => {
  const app = harness(), profile = form('profile-form', [], { dirty: 'true', saving: 'true' });
  app.saving(profile); app.dirty.push(profile);
  app.run(`navigate('#timeline')`);
  assert.equal(app.location.hash, '#home');
  assert.equal(profile.dataset.dirty, 'true');
});

test('mobile menu and import discard repaint saved values before opening a sheet', () => {
  for (const open of ['mobileMenu', 'importMenu']) {
    const app = harness(), profile = form('profile-form', [], { dirty: 'true' });
    app.root.innerHTML = 'synthetic-unsaved-value';
    app.dirty.push(profile);
    app.run(`${open}()`);
    assert.equal(app.leaveModal.open, true);
    assert.equal(app.root.innerHTML, 'synthetic-unsaved-value');
    app.leaveListeners['#leave-confirm']();
    assert.equal(app.modal.open, true);
    assert.ok(!app.root.innerHTML.includes('synthetic-unsaved-value'));
    assert.equal(profile.dataset.dirty, undefined);
  }
});

test('browser back cancellation restores route without rendering away input', () => {
  const app = harness();
  app.run(`state.locationHash='#settings'`);
  app.dirty.push(form('profile-form', [], { dirty: 'true' }));
  app.location.hash = '#home';
  app.windowListeners.hashchange();
  assert.equal(app.location.hash, '#settings');
});

test('accepted browser back uses captured destination and clears only dirty flags', () => {
  const app = harness();
  app.run(`state.locationHash='#settings'`);
  const profile = form('profile-form', [['name', '合成']], { dirty: 'true', version: 'old' });
  app.dirty.push(profile); app.location.hash = '#home';
  app.windowListeners.hashchange();
  app.leaveListeners['#leave-confirm']();
  assert.equal(app.location.hash, '#home');
  assert.equal(profile.dataset.version, 'old');
  assert.equal(profile.dataset.dirty, undefined);
});

test('page leave confirmation is in-app and does not use blocking window.confirm', () => {
  assert.ok(!source.includes('window.confirm'));
  const html = fs.readFileSync(path.join(__dirname, '../health_journal/web/index.html'), 'utf8');
  for (const id of ['leave-modal', 'leave-title', 'leave-message', 'leave-cancel', 'leave-confirm']) assert.ok(html.includes(`id="${id}"`));
});

test('escape and close preserve unconfirmed dialog input', () => {
  const app = harness(), record = form('record-form', [], { dirty: 'true' });
  app.modal.open = true;
  app.modal.querySelector = selector => selector.includes('data-dirty') && record.dataset.dirty === 'true' ? record : null;
  let prevented = false;
  app.modalListeners.cancel({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(app.modal.open, true);
  app.leaveListeners['#leave-confirm'](); assert.equal(app.modal.open, false);
});

test('replacing a dialog retains its new confirmation callback', () => {
  const app = harness(); app.modal.open = true;
  app.run(`confirmation('synthetic', 'test', () => 'retained')`);
  assert.equal(app.run('state.confirmation()'), 'retained');
});

test('out-of-order state responses cannot overwrite a newer snapshot', async () => {
  const app = harness();
  const older = app.run('refresh(false)'), newer = app.run('refresh(false)');
  app.requests[1].resolve({ ...fixture, profile_version: 'newer' }); await newer;
  app.requests[0].resolve({ ...fixture, profile_version: 'older' }); await older;
  assert.equal(app.run('state.data.profile_version'), 'newer');
});

test('profile submission uses rendered version even after background refresh', async () => {
  const app = harness(), profile = form('profile-form', [['name', '合成未保存']], { version: 'original-form-version', dirty: 'true' });
  app.context.testForm = profile;
  app.run(`state.data.profile_version='new-background-version'`);
  const pending = app.listeners.submit[0]({ target: profile, preventDefault() {} });
  assert.equal(JSON.parse(app.requests[0].options.body)._version, 'original-form-version');
  assert.ok(profile.controls.every(control => control.disabled));
  const repeated = app.listeners.submit[0]({ target: profile, preventDefault() {} }); await repeated;
  assert.equal(app.requests.length, 1);
  app.requests[0].resolve({}); await tick();
  app.requests[1].resolve(fixture); await pending;
  assert.equal(profile.dataset.dirty, undefined);
  assert.ok(profile.controls.every(control => !control.disabled));
});

test('consent preview uses captured fields before controls are disabled', async () => {
  const app = harness(), analysis = form('cloud-analysis-form', [['text', '合成早餐原文'], ['document_id', 'synthetic-doc'], ['include_profile', 'on']]);
  app.run(`state.route='assistant'`);
  const pending = app.listeners.submit[0]({ target: analysis, preventDefault() {} });
  const sent = JSON.parse(app.requests[0].options.body);
  assert.equal(sent.text, '合成早餐原文'); assert.equal(sent.document_id, 'synthetic-doc');
  assert.equal(sent.include_profile, true); assert.equal(sent.include_records, false);
  app.requests[0].resolve({ approval_id: 'synthetic-approval', source: null, endpoint: 'https://example.com', model: 'synthetic', notice: '合成', text: '合成早餐原文', system_prompt: '合成' });
  await pending;
  assert.equal(app.modal.open, true); assert.ok(app.modal.innerHTML.includes('合成早餐原文'));
});

test('late preview does not open over a different page', async () => {
  const app = harness(), analysis = form('cloud-analysis-form', [['text', '合成']]);
  app.context.testForm = analysis;
  const pending = app.run(`previewCloud(testForm,new URLSearchParams(testForm.fields))`);
  analysis.isConnected = false; app.run(`state.route='settings'`);
  app.requests[0].resolve({}); await pending;
  assert.equal(app.modal.open, false);
});

test('late cloud completion cannot replace a dirty settings page or its form version', async () => {
  const app = harness();
  app.location.hash = '#assistant?task=breakfast';
  const pending = app.run(`runCloud('synthetic-approval')`);
  const profile = form('profile-form', [['name', '合成未保存']], { dirty: 'true', version: 'original-form-version' });
  app.dirty.push(profile); app.location.hash = '#settings';
  app.run(`state.route='settings'`); app.root.innerHTML = 'synthetic unsaved settings';
  app.requests[0].resolve({ id: 'synthetic-analysis-id' }); await tick();
  app.requests[1].resolve({ ...fixture, profile_version: 'new-background-version' }); await pending;
  assert.equal(app.location.hash, '#settings');
  assert.equal(app.root.innerHTML, 'synthetic unsaved settings');
  assert.equal(profile.dataset.version, 'original-form-version');
  assert.equal(profile.dataset.dirty, 'true');
  assert.equal(app.run('state.aiBusy'), false);
});

test('task switching keeps only in-memory drafts and resets sharing opt-ins', () => {
  const app = harness();
  app.run(`state.aiText='合成早餐草稿';state.aiProfile=true;selectTask('document');state.aiText='合成报告草稿';selectTask('breakfast')`);
  assert.equal(app.run('state.aiText'), '合成早餐草稿');
  assert.equal(app.run('state.aiProfile'), false);
  app.run(`selectTask('document')`);
  assert.equal(app.run('state.aiText'), '合成报告草稿');
  assert.ok(!/localStorage|sessionStorage/.test(source));
});

test('beforeunload warns about unsaved input and in-flight cloud requests', () => {
  const app = harness();
  let prevented = false;
  app.run('state.aiBusy=true');
  app.windowListeners.beforeunload({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
});

test('uploaded timestamps use local calendar, not sliced UTC date', () => {
  const app = harness();
  assert.equal(app.run(`localDate('2026-11-12T20:30:00+00:00')`), new Date('2026-11-12T20:30:00+00:00').toLocaleDateString('zh-CN'));
  assert.ok(!source.includes('doc.created_at.slice(0, 10)'));
});

test('deleted entities and invalid series index fail cleanly without throwing', async () => {
  const app = harness();
  app.run(`state.series=-5;state.data.records=[{id:'obs',kind:'observation',title:'血红蛋白',date:'2026-11-01',department:'',topic:'',notes:'',source_label:'',document_id:null,verification:'verified',version:1,updated_at:'2026-11-01T00:00:00Z',data:{value:130,comparator:'=',unit:'g/L',lab:'',reference_low:null,reference_high:null}}]`);
  assert.ok(app.run('trendsView()').includes('血红蛋白'));
  assert.equal(app.run('state.series'), 0);
  const toast = app.run('document.querySelector("#toast")');
  for (const [action, extra] of [['edit-record', {}], ['delete-analysis', {}], ['download-document', {}], ['swap-meal', { meal: 'breakfast' }]]) {
    const target = { disabled: false, isConnected: false, dataset: { action, id: 'missing-id', ...extra }, closest: selector => selector === '[data-action]' ? target : null };
    await app.listeners.click[0]({ target });
    assert.equal(toast.className, 'visible error');
    assert.equal(app.requests.length, 0);
  }
});
