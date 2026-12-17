(function (scope) {
  'use strict';
  const meals = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', snack: '加餐' };
  const symbols = { steps: 'walk', sleep: 'moon', heart_rate: 'heart', distance: 'route', breakfast: 'sun', lunch: 'bowl', dinner: 'moon', snack: 'cup' };
  const paths = {
    walk: '<circle cx="14" cy="4" r="2"/><path d="m7 12 4-5 4 2 3 3m-7-5-1 7 4 3 1 5m-5-8-5 8"/>',
    moon: '<path d="M20 14A8 8 0 0 1 10 4a8.5 8.5 0 1 0 10 10Z"/>',
    heart: '<path d="M20 5a5 5 0 0 0-7 0l-1 1-1-1a5 5 0 0 0-7 7l8 8 8-8a5 5 0 0 0 0-7ZM3 11h5l2 4 3-7 2 3h6"/>',
    route: '<circle cx="6" cy="5" r="2"/><circle cx="18" cy="19" r="2"/><path d="M8 5h8a4 4 0 0 1 0 8H8a3 3 0 0 0 0 6h8"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/>',
    bowl: '<path d="M3 10h18a9 9 0 0 1-18 0ZM8 21h8M8 3v3m4-4v4m4-3v3"/>',
    cup: '<path d="M5 8h12v9a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4ZM17 9h2a3 3 0 0 1 0 6h-2M8 2v3m5-3v3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', camera: '<rect x="3" y="6" width="18" height="15" rx="3"/><path d="m8 6 2-3h4l2 3"/><circle cx="12" cy="13" r="4"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    file: '<path d="M5 3h9l5 5v13H5ZM14 3v6h5M8 13h8m-8 4h6"/>', arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  };
  const state = { dashboard: null, dayData: null, query: null, day: '', tab: 'today', panel: 'meals', choices: {}, loading: false, error: '', job: null, busy: false, sequence: 0, pollSequence: 0, detailSequence: 0, timer: null, entered: false, detail: null, photoURL: null, thumbs: new Map(), thumbPending: new Set(), thumbEpoch: 0, quickOrigin: null, quickDrafts: {}, quickIds: {}, quickErrors: {} };
  let app;
  let configured = false;
  let thumbObserver = null, thumbActive = 0;
  const thumbQueue = [];
  function icon(name) { return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.file}</svg>`; }
  function escape(value) { return app.escape(value); }
  function dayBefore(day, count) { const date = new Date(day + 'T12:00:00Z'); date.setUTCDate(date.getUTCDate() - count); return date.toISOString().slice(0, 10); }
  function validDay(day) { return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= '1900-01-01' && day <= '2100-12-31' && !Number.isNaN(Date.parse(day + 'T12:00:00Z')) && dayBefore(day, 0) === day; }
  function number(value) { return value === null || value === undefined || !Number.isFinite(Number(value)) ? '—' : Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 }); }
  function requestedDay() { const hash = typeof location !== 'undefined' ? location.hash : ''; const day = new URLSearchParams(hash.split('?')[1] || '').get('date'); return validDay(day) ? day : app.data().today; }
  function requestedTab() { return new URLSearchParams((typeof location !== 'undefined' ? location.hash : '').split('?')[1] || '').get('tab') === 'review' ? 'review' : 'today'; }
  function selectPanel(panel) {
    if (!['meals', 'activity', 'care'].includes(panel) || state.busy || app.modalOpen?.() || requestedTab() === 'review') return;
    state.panel = panel;
    const layout = document.querySelector('.daily-layout');
    if (layout) layout.dataset.panel = panel;
    for (const button of document.querySelectorAll?.('[data-wearable="panel"]') || []) button.setAttribute('aria-pressed', String(button.dataset.panel === panel));
    hydrateThumbs(state.day || requestedDay());
  }
  function quickIdFor(kind) { if (!state.quickIds[kind]) state.quickIds[kind] = crypto.randomUUID(); return state.quickIds[kind]; }
  function clearQuickDrafts() { state.quickDrafts = {}; state.quickIds = {}; state.quickErrors = {}; }
  function imageDoc(id) { return id ? (app.data()?.documents || []).find(doc => doc.id === id && doc.mime?.startsWith('image/')) || null : null; }
  function clearThumbs() {
    state.thumbEpoch++;
    thumbObserver?.disconnect();
    thumbObserver = null;
    thumbQueue.length = 0;
    for (const url of state.thumbs.values()) {
      if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(url);
    }
    state.thumbs.clear();
    state.thumbPending.clear();
  }
  function hydrateThumbs(day) {
    if (typeof URL === 'undefined' || !URL.createObjectURL || app.route() !== 'wearables' || requestedTab() === 'review') return;
    const docs = new Set(dayMeals(day).map(item => item.document_id).filter(id => imageDoc(id)));
    for (const [docId, url] of [...state.thumbs.entries()]) {
      if (!docs.has(docId)) { URL.revokeObjectURL(url); state.thumbs.delete(docId); }
    }
    const buttons = document.querySelectorAll?.('.daily-meal-thumb.loading[data-id]') || [];
    if (typeof IntersectionObserver !== 'undefined') {
      if (!thumbObserver) thumbObserver = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting && entry.target.isConnected) queueThumb(entry.target.dataset.id);
      }, { rootMargin: '100px' });
      for (const button of buttons) thumbObserver.observe(button);
    } else {
      for (const button of buttons) queueThumb(button.dataset.id);
    }
  }
  function queueThumb(docId) {
    if (!imageDoc(docId) || state.thumbs.has(docId) || state.thumbPending.has(docId)) return;
    state.thumbPending.add(docId);
    thumbQueue.push({ docId, epoch: state.thumbEpoch });
    pumpThumbs();
  }
  function pumpThumbs() {
    while (thumbActive < 2 && thumbQueue.length) {
      const { docId, epoch } = thumbQueue.shift();
      const activeDay = state.day || requestedDay();
      if (epoch !== state.thumbEpoch || app.route() !== 'wearables' || !dayMeals(activeDay).some(item => item.document_id === docId)) { state.thumbPending.delete(docId); continue; }
      thumbActive++;
      app.request('/api/documents/' + docId, { binary: true }).then(blob => {
        if (epoch !== state.thumbEpoch || app.route() !== 'wearables' || !imageDoc(docId) || !dayMeals(state.day || requestedDay()).some(item => item.document_id === docId)) return;
        const url = URL.createObjectURL(blob), doc = imageDoc(docId);
        if (state.thumbs.has(docId)) URL.revokeObjectURL(state.thumbs.get(docId));
        state.thumbs.set(docId, url);
        for (const button of document.querySelectorAll('.daily-meal-thumb[data-id]')) {
          if (button.dataset.id !== docId) continue;
          button.classList.remove('loading');
          button.innerHTML = `<img src="${url}" decoding="async" alt="${escape(doc.filename)}">`;
        }
        while (state.thumbs.size > 12) {
          const [oldId, oldURL] = state.thumbs.entries().next().value;
          URL.revokeObjectURL(oldURL); state.thumbs.delete(oldId);
          for (const button of document.querySelectorAll('.daily-meal-thumb[data-id]')) if (button.dataset.id === oldId) button.innerHTML = icon('camera');
        }
      }).catch(() => {
        if (epoch !== state.thumbEpoch) return;
        for (const button of document.querySelectorAll('.daily-meal-thumb[data-id]')) if (button.dataset.id === docId) { button.classList.remove('loading'); button.setAttribute('aria-label', '照片预览失败，点击重新查看原件'); }
      }).finally(() => {
        thumbActive--;
        if (epoch === state.thumbEpoch) state.thumbPending.delete(docId);
        pumpThumbs();
      });
    }
  }
  function repaint() { if (app.route() === 'wearables') app.render(); }
  function safe(callback) { if (!app.canLeave || app.canLeave(callback)) callback(); }
  function action(label, name, extra = '', style = 'secondary') { return `<button type="button" class="button ${style}" data-wearable="${name}" ${extra}>${label}</button>`; }
  function dayMeals(day) { return (state.dashboard?.meals || []).filter(item => item.day === day); }
  function daySymptoms(day) { return (app.data()?.records || []).filter(item => item.kind === 'symptom' && item.date === day); }
  function dayMedications(day) { return (app.data()?.records || []).filter(item => item.kind === 'medication' && item.data?.status === 'active' && item.data.start_date <= day && (!item.data.end_date || item.data.end_date >= day)); }
  function recentMealNotes(kind) {
    const seen = new Set(), items = [];
    const day = state.day || requestedDay(), first = dayBefore(day, 6);
    const list = (state.dashboard?.meals || []).filter(item => item.day >= first && item.day <= day && item.meal === kind && item.note && item.note !== '已记录用餐，未填写具体内容').sort((first, second) => second.day.localeCompare(first.day) || (second.time || '').localeCompare(first.time || ''));
    for (const entry of list) {
      const normalized = entry.note.trim();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      items.push(normalized);
      if (items.length >= 3) break;
    }
    return items;
  }
  function currentMetric() { return (state.dashboard?.catalog || app.data().wearables?.catalog || []).find(item => item.id === state.query?.metric) || { id: 'steps', name: '步数', unit: '步' }; }

  function chart(days, unit) {
    const values = days.filter(day => Number.isFinite(day.value)).map(day => day.value);
    if (!values.length) return `<div class="daily-chart-empty"><span class="daily-empty-symbol" aria-hidden="true">${icon('file')}</span><p>这段时间暂无设备数据</p><small>可调整日期或使用页首的导入入口。缺失不会补成 0；饮食和症状记录仍可在下方明细查看。</small></div>`;
    const maximum = Math.max(...values, 1), step = 680 / days.length;
    return `<div class="daily-chart"><svg viewBox="0 0 720 174" role="img" aria-label="每日${escape(unit)}，缺失不插值；精确日值见展开的记录表"><line class="daily-grid-line" x1="36" y1="15" x2="716" y2="15"/><line class="daily-grid-line" x1="36" y1="148" x2="716" y2="148"/><text x="2" y="19">${number(maximum)}</text><text x="15" y="151">0</text>${days.map((day, index) => { const missing = !Number.isFinite(day.value), height = missing ? 2 : day.value / maximum * 133; return `<rect class="daily-bar ${missing ? 'missing' : ''} ${day.day === state.day ? 'is-day' : ''}" x="${36 + index * step + step * 0.18}" y="${148 - height}" width="${step * 0.64}" height="${height}" rx="3"><title>${escape(day.day)}：${missing ? '未记录' : number(day.value)} ${escape(unit)}</title></rect>`; }).join('')}</svg><div class="daily-chart-axis"><span>${escape(days[0].day)}</span><span>日值 · 缺失留白</span><span>${escape(days.at(-1).day)}</span></div></div>`;
  }
  function statusView() {
    const job = state.job;
    if (!job || job.state === 'idle') return '';
    const cancel = action(['error', 'cancelled', 'completed'].includes(job.state) ? '关闭本次导入' : '取消本次导入', 'cancel', state.busy ? 'disabled' : '');
    if (job.state !== 'ready') return `<section class="panel wearable-progress" aria-live="polite"><h2>${{ uploading: '正在接收本机文件', parsing: '正在本地解析', error: '此次导入未保存', cancelled: '导入已取消', completed: '已完成本地保存' }[job.state] || '导入状态'}</h2><p>${escape(job.error || (job.result ? `新增 ${job.result.imported} 条；重复 ${job.result.duplicates || 0} 条${job.result.already_imported ? '，该文件与范围已导入' : ''}` : `已检查 ${number(job.progress?.records_seen || 0)} 项，识别 ${number(job.progress?.samples || 0)} 条。解析时可以切页后返回。`))}</p>${cancel}</section>`;
    const report = job.report, first = report.metrics.reduce((value, item) => value < item.first ? value : item.first, '9999-12-31'), last = report.metrics.reduce((value, item) => value > item.last ? value : item.last, '');
    return `<section class="panel wearable-preview"><div class="panel-heading"><div><h2>先选择，再保存</h2><p>${escape(job.filename)} · ${number(report.samples)} 条 · 文件内重复 ${number(report.file_duplicates)} 条</p></div>${app.badge('尚未写入档案', 'amber')}</div><p>请确认这是本人资料。不会覆盖基本档案，不导入姓名、生日、血型、病历或 GPS；不发送给 AI。预览有效 30 分钟。</p><details><summary>跳过项与无效样本</summary><ul>${[...Object.entries(report.unsupported), ...Object.entries(report.invalid)].map(([key, value]) => `<li>${escape(key)}：${number(value)}</li>`).join('') || '<li>未发现跳过项</li>'}</ul></details><form id="wearable-commit-form"><div class="wearable-metric-options">${report.metrics.map(metric => `<label class="check-label"><input name="metrics" type="checkbox" value="${escape(metric.metric)}" checked>${escape(report.catalog.find(item => item.id === metric.metric)?.name || metric.metric)} <small>${number(metric.count)} 条</small></label>`).join('')}</div><div class="wearable-date-fields">${app.inputField('从（结束日）', 'from', first, 'date', 'required')}${app.inputField('至（结束日）', 'to', last, 'date', 'required')}</div><label class="check-label"><input name="confirm" type="checkbox" required>这是我的资料，我确认所选范围保存到本机，桌面数据库未加密</label><p class="form-message" role="alert"></p><div class="form-footer">${cancel}<button class="button primary" type="submit">确认保存选中样本</button></div></form><details><summary>来源清单（${report.sources.length} 个）</summary>${report.sources.map(source => `<p>${escape(source.source_name)} · ${number(source.count)} 条<br><small>${escape(source.device || '未提供设备描述')}</small></p>`).join('')}</details></section>`;
  }
  function calendar(day) {
    const days = Array.from({ length: 7 }, (unused, index) => dayBefore(day, 6 - index)).filter(validDay);
    return `<section class="daily-calendar" aria-label="选择日记日期"><div class="daily-date-control">${action('‹', 'date-previous', 'aria-label="前一天"', 'quiet')}<form id="daily-date-form"><label><span class="sr-only">日记日期</span><input type="date" name="day" value="${escape(day)}" min="1900-01-01" max="${escape(app.data().today)}" required></label><button class="button quiet small" type="submit">查看</button></form>${action('›', 'date-next', `aria-label="后一天" ${day >= app.data().today ? 'disabled' : ''}`, 'quiet')}${action('今天', 'today', '', 'secondary small')}</div><div class="daily-week" role="group" aria-label="最近七日">${days.map(date => `<button type="button" data-wearable="day" data-day="${date}" aria-pressed="${date === day}" aria-label="${date}${dayMeals(date).length ? '，有饮食记录' : ''}" class="${date === day ? 'selected' : ''}"><span>${new Date(date + 'T12:00:00Z').toLocaleDateString('zh-CN', { weekday: 'short', timeZone: 'UTC' })}</span><strong>${date.slice(8)}</strong><i class="${dayMeals(date).length ? 'has-entry' : ''}" aria-hidden="true"></i></button>`).join('')}</div></section>`;
  }
  function mealCard(kind, entries, day) {
    const recent = recentMealNotes(kind);
    const entriesHtml = entries.map(item => {
      const doc = imageDoc(item.document_id);
      const thumbUrl = doc ? state.thumbs.get(doc.id) : '';
      const thumb = doc ? `<button type="button" class="daily-meal-thumb ${thumbUrl ? '' : 'loading'}" data-wearable="food-photo" data-id="${escape(doc.id)}" aria-label="查看关联照片">${thumbUrl ? `<img src="${thumbUrl}" alt="${escape(doc.filename)}">` : icon('camera')}</button>` : '';
      return `<div class="daily-food-entry"><div><span class="daily-entry-time">${escape(item.time || '时间未填')}</span><p class="preserve-lines">${escape(item.note)}</p><small>${escape(item.source || '本人实际饮食')}${item.document_id ? ' · 已关联原件' : ''}</small></div><div class="daily-entry-side">${thumb}<div class="daily-entry-actions">${item.document_id && !doc ? action(icon('file'), 'food-photo', `data-id="${escape(item.document_id)}" aria-label="查看关联原件"`, 'quiet small') : ''}${item.origin === 'journal' ? action('编辑', 'food-edit', `data-id="${escape(item.id)}"`, 'quiet small') : item.origin === 'analysis' ? `<a class="text-link" href="#assistant?task=breakfast&analysis=${escape(item.id)}">原记录</a>` : action('原记录', 'legacy-plan', `data-day="${day}"`, 'quiet small')}</div></div></div>`;
    }).join('');
    const quickId = quickIdFor(kind);
    const recentHtml = recent.length ? `<div class="daily-recent-chips"><span>近 7 天记录：</span>${recent.map(note => `<button type="button" class="daily-recent-chip" data-wearable="quick-fill" data-meal="${kind}" data-note="${escape(note)}" title="${escape(note)}">${escape(note.length > 18 ? [...note].slice(0, 18).join('') + '…' : note)}</button>`).join('')}</div>` : '';
    return `<article class="daily-meal-card ${kind} ${entries.length ? 'has-entries' : 'is-empty'}"><div class="daily-meal-heading"><span class="daily-meal-icon">${icon(symbols[kind])}</span><h3>${meals[kind]}</h3><small>${entries.length ? `${entries.length} 条记录` : '还未记录，不代表没吃'}</small></div>${entriesHtml}<form class="daily-quick-form" data-meal="${kind}" data-id="${quickId}"><div class="daily-quick-row"><input name="note" type="text" maxlength="2000" value="${escape(state.quickDrafts[kind] || '')}" placeholder="${meals[kind]}吃了什么？" aria-label="快速记录${meals[kind]}" required><button type="submit" class="button primary small">记下</button>${action(icon('camera'), 'food-new', `data-meal="${kind}" aria-label="附照片或详细记录${meals[kind]}"`, 'quiet small')}</div><p class="form-message" role="alert">${escape(state.quickErrors[kind] || '')}</p></form>${recentHtml}</article>`;
  }
  function metricsView(day) {
    const metrics = state.dayData?.day === day ? state.dayData.metrics : {};
    const activitySection = `<section class="daily-activity-panel" id="daily-activity" data-daily-section="activity" aria-label="当天活动"><div class="daily-section-title"><div><h2>${day === app.data().today ? '今日活动' : '当天活动'}</h2><p>点击指标查看来源与统计说明</p></div>${action('导入说明', 'help', '', 'quiet small')}</div><div class="daily-metrics-grid">${[
      ['steps', '步数', '步'], ['sleep', '睡眠区间', '小时'], ['heart_rate', '心率采样均值', '次/分'], ['distance', '步行 / 跑步距离', 'km'],
    ].map(([key, label, unit]) => {
      const metric = metrics[key];
      const status = state.loading ? '读取中…' : !metric ? '暂未读取' : metric.conflict ? '多来源待选择' : metric.count && metric.value === null ? '需核对样本' : metric.count ? `${metric.count} 条样本` : '未记录';
      return `<button type="button" class="daily-metric-tile ${key}" data-wearable="metric-details" data-metric="${key}" ${!metric || state.loading ? 'disabled' : ''}><span class="daily-metric-top"><span class="daily-vital-icon ${key}">${icon(symbols[key])}</span><span>${label}</span></span><strong>${number(metric?.value)} <small>${unit}</small></strong><small>${escape(status)}</small></button>`;
    }).join('')}</div></section>`;
    const symptoms = daySymptoms(day), medications = dayMedications(day);
    const careBody = symptoms.length || medications.length
      ? `${symptoms.length ? `<div class="daily-care-group"><span>当天记录的症状</span>${symptoms.map(item => `<button type="button" class="daily-care-item" data-wearable="record-detail" data-id="${escape(item.id)}"><strong>${escape(item.title)}</strong><small>自述 ${escape(item.data.severity)}/10 · ${item.data.status === 'ongoing' ? '持续中' : '已缓解'} · ${item.verification === 'verified' ? '已核对' : '待核对'}</small></button>`).join('')}</div>` : ''}${medications.length ? `<div class="daily-care-group"><span>日期覆盖当天的在用药记录</span>${medications.map(item => `<button type="button" class="daily-care-item" data-wearable="record-detail" data-id="${escape(item.id)}"><strong>${escape(item.title)}</strong><small>${escape(item.data.dose)} · ${escape(item.data.frequency)} · ${item.verification === 'verified' ? '已核对' : '待核对'}</small></button>`).join('')}<small class="daily-care-note">仅显示当前标记在用、起止日期覆盖当天的记录，不代表已确认实际服用，也不能还原完整服药历史。</small></div>` : ''}`
      : '<p class="daily-care-empty">当天未记录，想起来时随手记一条。</p>';
    const careSection = `<section class="daily-care-card" id="daily-care" data-daily-section="care" aria-label="当天症状与用药"><div class="daily-care-head"><h2>症状与用药</h2><a href="#care" class="text-link">全部记录</a></div>${careBody}<div class="daily-care-actions">${action(icon('plus') + '记症状', 'log-symptom', '', 'secondary small')}${action(icon('plus') + '登记用药', 'log-medication', '', 'quiet small')}</div><p class="daily-care-note">与医疗档案共用记录，不是服药打卡。</p></section>`;
    return `<aside class="daily-body-column">${activitySection}${careSection}</aside>`;
  }
  function reviewView() {
    const day = state.day || app.data().today;
    const metadata = state.dashboard?.catalog || app.data().wearables?.catalog || [], query = state.query || { metric: 'steps', from: dayBefore(day, 6) < '1900-01-01' ? '1900-01-01' : dayBefore(day, 6), to: day, source: '' };
    const ready = Boolean(state.dashboard) && !state.loading;
    const metric = currentMetric(), days = ready ? state.dashboard.daily : [], available = days.filter(day => Number.isFinite(day.value));
    const requestedDays = validDay(query.from) && validDay(query.to) ? (Date.parse(query.to + 'T12:00:00Z') - Date.parse(query.from + 'T12:00:00Z')) / 86400000 + 1 : 0;
    const totalDays = ready ? days.length : requestedDays > 0 && requestedDays <= 366 ? requestedDays : null;
    const pendingText = state.loading ? '正在读取记录…' : state.error ? '读取未完成，请重新读取' : '等待本地记录';
    const rangeMeals = (state.dashboard?.meals || []).filter(item => item.day >= query.from && item.day <= query.to);
    const values = available.map(day => day.value);
    const rangeSummary = values.length ? `${number(Math.min(...values))} ～ ${number(Math.max(...values))} ${metric.unit}` : ready ? '暂无数值' : '—';
    return `<section class="panel daily-trends" aria-busy="${state.loading}"><div class="panel-heading"><div><h2>活动与饮食回顾</h2><p>${escape(query.from)} 至 ${escape(query.to)} · 查看设备数据和同一天的饮食记录。</p></div>${action('导出回顾', 'export', ready ? '' : 'disabled', 'secondary small')}</div>
      <form id="wearable-filter-form" class="daily-trend-filters">${app.selectField('指标', 'metric', query.metric, metadata.map(item => [item.id, item.name]))}${app.inputField('开始日期', 'from', query.from, 'date', 'required')}${app.inputField('结束日期', 'to', query.to, 'date', 'required')}${app.selectField('数据来源', 'source', query.source, [['', '单来源日值；多来源留空'], ...(state.dashboard?.sources || []).map(source => [source.source, source.source_name + (source.device ? ' · ' + source.device.slice(0, 60) : '')])])}<button class="button primary small" type="submit">查看区间</button><p class="form-message" role="alert"></p></form>
      <div class="daily-review-stats"><div><span>${escape(metric.name)}有记录</span><strong>${ready ? available.length : '—'} <small>/ ${totalDays ?? '—'} 天</small></strong></div><div><span>已记录日值范围</span><strong>${escape(rangeSummary)}</strong></div><div><span>区间饮食记录</span><strong>${ready ? rangeMeals.length : '—'} <small>条</small></strong></div></div>
      <div class="daily-chart-box">${ready ? chart(days, metric.unit) : `<div class="daily-review-pending" role="status">${escape(pendingText)}</div>`}</div><details class="daily-disclosure"><summary>展开逐日明细${ready ? `（${days.length} 天 · ${rangeMeals.length} 条饮食）` : '（读取后显示）'}</summary>${ready ? `<div class="table-scroll"><table><thead><tr><th>日期</th><th>${escape(metric.name)}</th><th>统计说明</th><th>实际饮食与症状</th></tr></thead><tbody>${days.slice().reverse().map(day => { const mealRows = dayMeals(day.day).map(item => `<p>${escape(meals[item.meal] || item.meal)} · ${escape(item.note)}</p>`).join(''); const symptomRows = daySymptoms(day.day).map(item => `<p>症状 · ${escape(item.title)}（自述 ${item.data.severity}/10）</p>`).join(''); return `<tr><td>${action(escape(day.day), 'day', `data-day="${day.day}"`, 'quiet small')}</td><td>${Number.isFinite(day.value) ? number(day.value) : '—'} ${escape(metric.unit)}</td><td>${escape(day.warning || `${day.count} 条样本`)}</td><td>${mealRows + symptomRows || '未记录'}</td></tr>`; }).join('')}</tbody></table></div>` : `<p class="muted">${escape(pendingText)}</p>`}</details>
      <p class="daily-footnote">${escape(state.dashboard?.notice || '消费级设备数据不是诊断依据。不同来源不直接相加；缺失不按零计算。')}${metric.id === 'sleep' ? '睡眠按样本结束日取并集，不等于按夜统计。' : ''}</p></section>`;
  }
  function managementView() {
    const batches = state.dashboard?.batches || [];
    return `<div class="daily-bottom-utilities"><details class="daily-disclosure daily-management"><summary>${icon('file')} 健康导入与数据管理 <span>${batches.length} 个批次</span></summary>
      <div class="daily-management-body"><p>Apple Watch → iPhone「健康」→ 导出 ZIP/XML → 本机确认。不是实时连接，不索取 Apple ID；保存前可选择指标与日期。</p>
      <div class="daily-inline-actions">${action('导入 Apple 健康', 'select')}${action('查看导入说明', 'help', '', 'quiet')}<a class="text-link" href="#settings">完整本地备份</a></div>
      ${batches.map(batch => `<div class="wearable-batch"><div><strong>${escape(batch.filename)}</strong><small>${escape(batch.created_at)} · ${number(batch.samples)} 条</small></div>${action('移除此批次', 'delete', `data-id="${escape(batch.id)}"`, 'quiet')}</div>`).join('') || '<p class="muted">尚无导入批次。</p>'}
      <p class="daily-footnote">删除批次不改 Apple 健康或饮食；其他批次引用的样本保留。完整 ZIP 包含日记及设备记录，原件互传不包含结构化记录。</p></div></details>
      ${storageView()}</div>`;
  }
  function storageView() {
    return `<footer class="daily-storage-footer"><details><summary>${icon('lock')} 本机保存与备份</summary><p>文字存入本地 SQLite，照片存入附件目录，不是浏览器缓存，也不会自动发给模型。本地不等于加密，请启用磁盘加密并另存备份。</p></details><a href="#settings" class="text-link">查看位置与备份</a></footer>`;
  }
  function view() {
    const day = state.day || requestedDay(), entries = dayMeals(day), latest = app.data().wearables?.latest || '';
    const latestHint = latest && latest < day ? `<div class="daily-latest-bar"><span>已导入设备记录至 ${escape(latest)}</span>${action('查看最近记录日', 'day', `data-day="${latest}"`, 'quiet small')}</div>` : '';
    const urgent = (app.data()?.records || []).some(item => item.kind === 'symptom' && item.data?.red_flags && item.data.status === 'ongoing');
    const alerts = `${urgent && app.data().safety ? `<div class="alert danger daily-care-alert" role="alert"><div><strong>档案中有尚未缓解的危险症状记录</strong><p>${escape(app.data().safety)}</p></div></div>` : ''}${state.error ? `<div class="alert warning" role="alert">${escape(state.error)} ${action('重新读取', 'reload', '', 'secondary small')}</div>` : ''}${statusView()}`;
    if (requestedTab() === 'review') return `<div class="daily-workspace daily-review-page">${app.header('近期回顾', '按日期范围查看趋势与明细；点明细日期可回到当天。', action('导入健康', 'select'))}${alerts}${reviewView()}${managementView()}</div>`;
    const panels = [['meals', '饮食', entries.length], ['activity', '活动', null], ['care', '症状用药', daySymptoms(day).length + dayMedications(day).length]];
    const panelTabs = `<div class="daily-panel-tabs" role="group" aria-label="当天记录分区">${panels.map(([panel, label, count]) => `<button type="button" data-wearable="panel" data-panel="${panel}" aria-controls="daily-${panel}" aria-pressed="${state.panel === panel}">${label}${count ? `<small>${count}</small>` : ''}</button>`).join('')}</div>`;
    return `<div class="daily-workspace daily-today-page"><header class="daily-page-heading"><div><h1>日常手记</h1><p>共用一个日期，分别记录饮食、活动和症状用药。</p></div><div class="daily-inline-actions">${action(icon('plus') + '记一餐', 'food-new', '', 'primary')}${action(icon('file') + '导入健康', 'select')}</div></header>
      ${calendar(day)}${latestHint}${alerts}${panelTabs}
      <div class="daily-layout" data-panel="${state.panel}"><section class="daily-meals-column" id="daily-meals" data-daily-section="meals"><div class="daily-section-title"><div><h2>${day === app.data().today ? '今日饮食' : '当天饮食'}</h2><p>${escape(day)} · ${entries.length} 条人工记录</p></div><a class="text-link" href="#meals">餐单参考 ${icon('arrow')}</a></div>
      <div class="daily-meal-grid">${Object.keys(meals).map(kind => mealCard(kind, entries.filter(item => item.meal === kind), day)).join('')}</div><p class="daily-kind-note">${icon('bowl')}<span>不估算热量，也不会根据步数建议少吃或多吃。</span></p></section>${metricsView(day)}</div>
      ${storageView()}</div>`;
  }

  async function load(query) {
    const day = state.day || requestedDay(), next = query || state.query || { metric: 'steps', from: dayBefore(day, 6) < '1900-01-01' ? '1900-01-01' : dayBefore(day, 6), to: day, source: state.choices.steps || '' }, sequence = ++state.sequence;
    state.day = day; state.query = { ...next }; state.dashboard = null; state.dayData = null; state.loading = true; state.error = '';
    const dayQuery = { date: day, ...Object.fromEntries(Object.entries(state.choices).map(([key, value]) => [key + '_source', value])) };
    try {
      let [dashboard, dayData] = await Promise.all([app.request('/api/wearables?' + new URLSearchParams(next)), app.request('/api/day?' + new URLSearchParams(dayQuery))]);
      if (sequence !== state.sequence) return;
      let staleChoice = false;
      for (const [metric, selected] of Object.entries(state.choices)) {
        if (selected && !dayData.metrics?.[metric]?.sources.some(source => source.source === selected)) {
          state.choices[metric] = '';
          dayQuery[metric + '_source'] = '';
          staleChoice = true;
        }
      }
      if (next.source && !dashboard.sources.some(source => source.source === next.source)) {
        state.query.source = '';
        staleChoice = true;
      }
      if (staleChoice) [dashboard, dayData] = await Promise.all([app.request('/api/wearables?' + new URLSearchParams(state.query)), app.request('/api/day?' + new URLSearchParams(dayQuery))]);
      if (sequence === state.sequence) { state.dashboard = dashboard; state.dayData = dayData; }
      if (sequence === state.sequence && !(next.from <= day && day <= next.to)) {
        const single = await app.request('/api/wearables?' + new URLSearchParams({ from: day, to: day, metric: 'steps', source: '' }));
        if (sequence === state.sequence) state.dashboard.meals = [...state.dashboard.meals, ...single.meals];
      }
      return sequence === state.sequence;
    } catch (error) { if (sequence === state.sequence) { state.error = error.message; state.dashboard = null; state.dayData = null; } return false; }
    finally { if (sequence === state.sequence) { state.loading = false; repaint(); } }
  }
  async function poll() {
    clearTimeout(state.timer); state.timer = null;
    if (app.route() !== 'wearables') return;
    const sequence = ++state.pollSequence;
    try { const job = await app.request('/api/wearables/import'); if (sequence !== state.pollSequence || app.route() !== 'wearables') return; state.job = job; repaint(); }
    catch (error) { if (sequence === state.pollSequence) { state.error = error.message; repaint(); } return; }
    if (['uploading', 'parsing'].includes(state.job.state) && app.route() === 'wearables') state.timer = setTimeout(poll, 1200);
  }
  function enter() {
    const day = requestedDay();
    if (state.tab !== requestedTab()) { state.tab = requestedTab(); state.detailSequence++; clearThumbs(); }
    if (state.entered && state.day === day) return;
    if (state.day !== day) { state.query = null; clearQuickDrafts(); clearThumbs(); }
    state.entered = true; state.day = day; load();
    if (!state.busy && !state.timer) state.timer = setTimeout(poll, 100);
  }
  function chooseDay(day) { if (validDay(day)) safe(() => { state.query = null; state.entered = false; if (app.navigate) app.navigate('wearables?date=' + day); else { state.day = day; load(); } }); }
  async function details(day, metric = state.query?.metric || 'steps', offset = 0, source = '') {
    const captured = state.sequence, detailSequence = ++state.detailSequence, result = await app.request('/api/wearables/details?' + new URLSearchParams({ day, metric, source, offset: String(offset) }));
    if (app.route() !== 'wearables' || captured !== state.sequence || detailSequence !== state.detailSequence) return;
    state.detail = { day, metric, offset, source };
    app.openModal('原始样本 · 非临床核验', `<div class="modal-body"><p>${escape(day)} · 共 ${result.total} 条，本页 ${result.items.length} 条。</p>${result.items.map(item => `<section class="wearable-detail"><strong>${number(item.value)} ${escape(item.unit)} ${escape(item.category)}</strong><p>导出原值：${escape(item.original_value)} ${escape(item.original_unit)}</p><p>${escape(item.source_name)}${item.manual ? ' · 手工录入' : ''}</p><small>${escape(item.start)}<br>${escape(item.end)}<br>${escape(item.device)} · ${escape(item.source_version)}</small></section>`).join('')}<div class="form-footer">${action('上一页', 'previous', offset ? '' : 'disabled')}${action('下一页', 'next', offset + 50 >= result.total ? 'disabled' : '')}</div></div>`, 'record-modal');
  }
  function metricDetails(key) {
    const metric = state.dayData?.metrics[key]; if (!metric) return;
    const explanation = metric.warning || (metric.count ? `当前来源有 ${metric.count} 条样本；统计值不代表医学判断。` : '这一天尚未记录，不代表正常或为零。');
    app.openModal(escape(metric.name) + ' · 记录口径', `<div class="modal-body"><p>${escape(explanation)}</p><p>每个指标独立选择来源；选择仅用于本次页面查看，不改变原始数据或 Apple 健康优先级。</p><form id="daily-source-form" data-metric="${key}">${app.selectField('来源', 'source', state.choices[key] || '', [['', '单来源时统计；多来源留空'], ...metric.sources.map(source => [source.source, source.source_name + ' · ' + (source.device || '未标识设备')])])}<p class="form-message" role="alert"></p><button type="submit" class="button primary">应用来源</button></form>${action('查看原始样本', 'details', `data-day="${state.day}" data-metric="${key}" ${metric.count ? '' : 'disabled'}`)}</div>`);
  }
  function foodForm(kind = 'breakfast', existing = null, quickForm = null) {
    const showForm = () => {
      const item = existing || { id: quickForm?.dataset.id || crypto.randomUUID(), date: state.day || requestedDay(), time: '', meal: Object.hasOwn(meals, kind) ? kind : 'breakfast', note: quickForm?.querySelector('[name="note"]')?.value || '', document_id: null };
      app.openModal(existing ? '编辑这一餐' : '记下这一餐', `<form id="daily-food-form" data-id="${item.id}" data-version="${existing?.version || ''}"><div class="modal-body"><p class="daily-form-intro">记实际吃过的，不必精确称重。</p>
        <div class="form-grid">${app.inputField('用餐日期', 'date', item.date, 'date', `required max="${app.data().today}"`)}${app.inputField('时间（可选）', 'time', item.time, 'time')}${app.selectField('餐次', 'meal', item.meal, Object.entries(meals))}<label class="field full-span"><span>吃了什么、份量与配料</span><textarea name="note" rows="4" maxlength="2000" placeholder="例如：一碗粥、一个鸡蛋。按自己知道的写，不确定的可以注明。" required>${escape(item.note)}</textarea></label>${app.selectField('关联已有原件（可选）', 'document_id', item.document_id || '', [['', '不附原件'], ...(app.data().documents || []).map(doc => [doc.id, doc.filename])])}</div>
        <div class="daily-inline-actions">${action(icon('camera') + '拍一张', 'meal-camera')}${action('相册 / 文件', 'meal-album', '', 'quiet')}</div><input id="daily-meal-camera" type="file" accept="image/jpeg,image/png" capture="environment" hidden><input id="daily-meal-album" type="file" accept=".jpg,.jpeg,.png" hidden>
        <p class="daily-footnote">JPG/PNG，最多 20 MiB。照片先留存为本机原件，取消日记也会保留；不自动识别、不去除 EXIF。HEIC 请先导出为 JPG。</p><p id="daily-photo-status" role="status"></p><p class="form-message" role="alert"></p></div>
        <div class="modal-footer split">${existing ? action('删除这条日记', 'food-delete', `data-id="${item.id}" data-version="${item.version}"`, 'quiet danger-text') : '<span class="daily-save-caption">照片和时间都可留空</span>'}<div><button type="button" data-action="close-modal" class="button secondary">取消</button><button type="submit" class="button primary">保存这一餐</button></div></div></form>`, 'record-modal');
      if (quickForm && app.modalOpen?.()) state.quickOrigin = quickForm;
    };
    if (quickForm) showForm(); else safe(showForm);
  }
  function resetQuickForm(form) {
    form.reset?.();
    const meal = form.dataset?.meal;
    if (meal) { delete state.quickDrafts[meal]; delete state.quickErrors[meal]; state.quickIds[meal] = crypto.randomUUID(); form.dataset.id = state.quickIds[meal]; }
    else form.dataset.id = crypto.randomUUID();
    delete form.dataset.dirty;
  }
  async function photoUpload(input) {
    const file = input.files[0], form = input.closest('form'); input.value = '';
    if (!file || !form || state.busy || form.dataset.saving) return;
    if (!/\.(jpg|jpeg|png)$/i.test(file.name) || !file.size || file.size > 20 * 1024 * 1024) { form.querySelector('.form-message').textContent = '请选择 JPG/PNG，最多 20 MiB；HEIC 不能改扩展名代替转换。'; return; }
    const controls = [...form.querySelectorAll('input,textarea,select,button')].filter(control => !control.disabled);
    form.dataset.saving = 'true'; state.busy = true; controls.forEach(control => { control.disabled = true; });
    try {
      const doc = await app.request('/api/documents', { method: 'POST', headers: { 'X-Filename': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' }, body: file });
      if (!form.isConnected) return;
      const select = form.querySelector('[name="document_id"]');
      if (![...select.options].some(option => option.value === doc.id)) { const option = document.createElement('option'); option.value = doc.id; option.textContent = doc.filename; select.append(option); }
      select.value = doc.id; form.dataset.dirty = 'true'; form.querySelector('#daily-photo-status').textContent = '照片原件已保存到本机；请再保存这一餐。'; await app.refresh(false);
    } catch (error) { if (form.isConnected) form.querySelector('.form-message').textContent = error.message; }
    finally { delete form.dataset.saving; controls.forEach(control => { control.disabled = false; }); state.busy = false; }
  }
  async function photoView(id) {
    const sequence = state.sequence, doc = (app.data().documents || []).find(item => item.id === id);
    if (!doc) throw new Error('原件信息已变化，请刷新');
    if (!doc.mime.startsWith('image/')) { app.navigate('documents'); return; }
    const blob = await app.request('/api/documents/' + id, { binary: true });
    if (sequence !== state.sequence || app.route() !== 'wearables' || app.modalOpen?.()) return;
    if (state.photoURL) URL.revokeObjectURL(state.photoURL);
    state.photoURL = URL.createObjectURL(blob);
    app.openModal('这一餐的原件', `<div class="modal-body"><img class="daily-photo" src="${state.photoURL}" alt="${escape(doc.filename)}"><p>${escape(doc.filename)} · 本机原件，未经图像识别或医学核验。</p></div>`);
  }
  function exportReview() {
    if (!state.dashboard) return;
    const snapshot = JSON.parse(JSON.stringify(state.dashboard)), metric = snapshot.catalog.find(item => item.id === snapshot.metric);
    app.confirmation('导出未加密的日常回顾？', '只包含所示日期的设备日值、来源说明和实际饮食文字，不包含症状、用药或照片。症状和用药可在“就医摘要”查看；TXT 不是完整备份，请只给可信接收者。', () => {
      const content = ['知己 · 日常手记（静态回顾，非诊断）', `${snapshot.from} 至 ${snapshot.to}；${metric.name} / ${metric.unit}`, `来源：${snapshot.source ? snapshot.sources.find(item => item.source === snapshot.source)?.source_name || snapshot.source : '单来源日值；多来源冲突留空'}`, snapshot.notice, ...snapshot.daily.flatMap(day => [`${day.day}：${number(day.value)} ${metric.unit}；${day.warning}`, ...snapshot.meals.filter(meal => meal.day === day.day).map(meal => `${meals[meal.meal] || meal.meal} ${meal.time || ''}：${meal.note}（${meal.source}）`)])].join('\n');
      if (state.photoURL) URL.revokeObjectURL(state.photoURL);
      state.photoURL = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
      app.openModal('回顾已准备好', `<div class="modal-body"><p>未加密，可作为 TXT 导入手机资料版加密保存，不是完整样本同步。</p><a class="button primary" href="${state.photoURL}" download="日常手记回顾.txt">保存回顾 TXT</a></div>`);
    });
  }
  function help() { app.openModal('Apple 健康 · 本地导入', '<div class="modal-body"><ol><li>iPhone 健康 → 头像 → 导出所有健康数据。</li><li>通过自己控制的方式把 ZIP 传到运行本应用的电脑。</li><li>选择 ZIP 或 HealthData 主 XML，预览并选择指标/日期后保存。</li></ol><p>不是实时连接，不索取 Apple ID，不读取 iCloud。256 MiB 上传、1 GiB 展开、100 万样本上限。原始 ZIP/XML 不永久保存，请自己保留。</p><p>不支持 GPS、临床病历或 ECG 波形。记录按结束日原时区归属；来源冲突和重叠不臆造总数。</p><p>照片与日记在电脑文件系统，不在浏览器缓存；桌面未加密，请启用磁盘加密并另存备份。手机独立资料版的数据在手机浏览器，不会自动同步这里。</p></div>'); }
  function configure(adapter) {
    app = adapter;
    if (configured) return;
    configured = true;
    document.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229) && event.target.closest('.daily-quick-form')) event.preventDefault();
    });
    document.addEventListener('input', event => {
      const form = event.target.closest?.('.daily-quick-form');
      if (form?.dataset?.meal) { state.quickDrafts[form.dataset.meal] = String(event.target.value || ''); delete state.quickErrors[form.dataset.meal]; }
    });
    document.addEventListener('click', async event => {
      const target = event.target.closest('[data-wearable]'); if (!target || target.disabled || state.busy) return;
      let needsRepaint = false, ownsBusy = false;
      try {
        const name = target.dataset.wearable;
        if (name === 'select') safe(() => document.querySelector('#apple-health-upload').click());
        if (name === 'help') help();
        if (name === 'reload') { await app.refresh(false); await load(); }
        if (name === 'day') chooseDay(target.dataset.day);
        if (name === 'today') chooseDay(app.data().today);
        if (name === 'date-previous') chooseDay(dayBefore(state.day, 1));
        if (name === 'date-next' && state.day < app.data().today) chooseDay(dayBefore(state.day, -1));
        if (name === 'food-new') foodForm(target.dataset.meal, null, target.closest('article')?.querySelector('.daily-quick-form'));
        if (name === 'panel') selectPanel(target.dataset.panel);
        if (name === 'log-symptom') app.openRecordForm?.('symptom', state.day || requestedDay());
        if (name === 'log-medication') app.openRecordForm?.('medication', state.day || requestedDay());
        if (name === 'record-detail') app.openRecordDetail?.(target.dataset.id);
        if (name === 'quick-fill') {
          const input = document.querySelector(`.daily-quick-form[data-meal="${target.dataset.meal}"] input[name="note"]`);
          state.quickDrafts[target.dataset.meal] = target.dataset.note || '';
          delete state.quickErrors[target.dataset.meal];
          if (input) { input.value = state.quickDrafts[target.dataset.meal]; input.focus?.(); }
        }
        if (name === 'food-edit') { const item = dayMeals(state.day).find(item => item.origin === 'journal' && item.id === target.dataset.id); if (item) foodForm(item.meal, item); }
        if (name === 'food-delete') {
          const form = target.closest('form'), entryId = target.dataset.id, version = Number(target.dataset.version);
          if (form) delete form.dataset.dirty;
          app.confirmation('删除这条实际饮食？', '只删除所选日记，照片原件保留，不改步数或其它用餐记录。已修改的记录会拒绝旧版本删除。', async () => { await app.request('/api/food', { method: 'DELETE', json: { id: entryId, version, confirm: true } }); await app.refresh(false); await load(); app.toast('日记已删除，关联原件保留'); }, '删除日记');
        }
        if (name === 'food-photo') await photoView(target.dataset.id);
        if (name === 'meal-camera') document.querySelector('#daily-meal-camera').click();
        if (name === 'meal-album') document.querySelector('#daily-meal-album').click();
        if (name === 'legacy-plan') app.openPlan?.(target.dataset.day);
        if (name === 'metric-details') metricDetails(target.dataset.metric);
        if (name === 'details') await details(target.dataset.day, target.dataset.metric, 0, state.choices[target.dataset.metric] || '');
        if (name === 'previous' && state.detail) await details(state.detail.day, state.detail.metric, Math.max(0, state.detail.offset - 50), state.detail.source);
        if (name === 'next' && state.detail) await details(state.detail.day, state.detail.metric, state.detail.offset + 50, state.detail.source);
        if (name === 'cancel' && state.job?.id) { state.busy = true; ownsBusy = true; needsRepaint = true; state.pollSequence++; await app.request('/api/wearables/import', { method: 'DELETE', json: { id: state.job.id } }); state.job = null; await poll(); }
        if (name === 'delete') app.confirmation('移除此健康导入批次？', '仅影响本地设备样本，其他批次引用的样本保留；饮食记录不变。请先备份。', async () => { await app.request('/api/wearables/batches', { method: 'DELETE', json: { id: target.dataset.id, confirm: true } }); await app.refresh(false); await load(); }, '确认移除');
        if (name === 'export') exportReview();
      } catch (error) { state.error = error.message; needsRepaint = true; app.toast(error.message, true); }
      finally { if (ownsBusy) state.busy = false; if (needsRepaint) repaint(); }
    });
    document.addEventListener('change', async event => {
      const input = event.target;
      if (['daily-meal-camera', 'daily-meal-album'].includes(input.id)) { await photoUpload(input); return; }
      if (input.id === 'daily-steps-source') { const value = input.value; safe(() => { state.choices.steps = value; if (state.query?.metric === 'steps') state.query.source = value; load(); }); return; }
      if (input.id !== 'apple-health-upload') return;
      const file = input.files[0]; input.value = ''; if (!file || state.busy) return;
      state.busy = true; state.error = '';
      try {
        if (!/\.(zip|xml)$/i.test(file.name) || !file.size || file.size > 256 * 1024 * 1024) throw new Error('请选择非空 ZIP/XML，最多 256 MiB');
        state.job = { state: 'uploading', progress: {} }; repaint();
        state.job = await app.request('/api/wearables/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) }, body: file }); await poll();
      } catch (error) { state.error = error.message; state.job = null; }
      finally { state.busy = false; repaint(); }
    });
    document.addEventListener('submit', async event => {
      const form = event.target;
      const isQuick = Boolean(form.classList?.contains('daily-quick-form'));
      if (!isQuick && !['wearable-filter-form', 'wearable-commit-form', 'daily-date-form', 'daily-source-form', 'daily-food-form'].includes(form.id)) return;
      event.preventDefault(); if (state.busy || form.dataset.saving) return;
      const data = new FormData(form);
      if (form.id === 'daily-date-form') { delete form.dataset.dirty; chooseDay(data.get('day')); return; }
      const controls = [...form.querySelectorAll('input,textarea,select,button')].filter(control => !control.disabled);
      form.dataset.saving = 'true'; state.busy = true; controls.forEach(control => { control.disabled = true; });
      let committed = false;
      try {
        if (isQuick) {
          const note = String(data.get('note') || '').trim();
          if (!note) throw new Error('请先填写吃了什么');
          const targetDay = state.day || requestedDay();
          delete state.quickErrors[form.dataset.meal];
          await app.request('/api/food', { method: 'POST', json: { id: form.dataset.id, date: targetDay, time: '', meal: form.dataset.meal, note, document_id: '' } });
          committed = true; resetQuickForm(form); app.toast('这一餐已保存'); await app.refresh(false); await load();
        } else if (form.id === 'daily-food-form') {
          const payload = { id: form.dataset.id, date: data.get('date'), time: data.get('time'), meal: data.get('meal'), note: data.get('note'), document_id: data.get('document_id') };
          if (form.dataset.version) payload.version = Number(form.dataset.version);
          const saved = await app.request('/api/food', { method: form.dataset.version ? 'PUT' : 'POST', json: payload });
          if (state.quickOrigin?.dataset.id === payload.id) { resetQuickForm(state.quickOrigin); state.quickOrigin = null; }
          committed = true; delete form.dataset.dirty; app.closeSavedModal?.(); state.query = null;
          const keepDay = saved.date !== state.day && Object.values(state.quickDrafts).some(value => value.trim());
          if (!keepDay) { state.day = saved.date; app.replaceDay?.(saved.date); }
          app.toast(keepDay ? `这一餐已保存到 ${saved.date}；其他草稿仍留在当前日期。` : '这一餐已保存');
          await app.refresh(false); await load();
        } else if (form.id === 'daily-source-form') { state.choices[form.dataset.metric] = String(data.get('source') || ''); delete form.dataset.dirty; app.closeSavedModal?.(); await load(); }
        else if (form.id === 'wearable-filter-form') { const query = Object.fromEntries(data); if (query.metric !== state.query?.metric) query.source = ''; if (!await load(query)) throw new Error(state.error || '查询已被更新，请重试'); }
        else { if (!state.job?.id || state.job.state === 'completed') throw new Error('导入预览已使用或失效，请刷新查看'); const result = await app.request('/api/wearables/commit', { method: 'POST', json: { id: state.job.id, metrics: data.getAll('metrics'), from: data.get('from'), to: data.get('to'), confirm: data.has('confirm') } }); committed = true; delete form.dataset.dirty; state.job = { ...state.job, state: 'completed', result }; await app.refresh(false); await poll(); await load(); app.toast('健康样本已保存；今天没有数据时可查看最近记录日'); }
        delete form.dataset.dirty;
      } catch (error) { if (committed) { state.error = (isQuick || form.id === 'daily-food-form' ? '这一餐' : '健康样本') + '已保存，但页面刷新失败，请刷新查看，不必重复新增。'; app.toast(state.error, true); } else { if (isQuick && form.dataset?.meal) state.quickErrors[form.dataset.meal] = error.message; const message = form.querySelector('.form-message'); if (message) message.textContent = error.message; else app.toast(error.message, true); } }
      finally { delete form.dataset.saving; controls.forEach(control => { control.disabled = false; }); state.busy = false; repaint(); }
    });
    window.addEventListener('hashchange', () => { if (app.route() !== 'wearables') { clearTimeout(state.timer); state.timer = null; state.entered = false; state.sequence++; state.pollSequence++; state.detailSequence++; state.loading = false; clearQuickDrafts(); clearThumbs(); } });
    window.addEventListener('beforeunload', event => { if (state.busy) { event.preventDefault(); event.returnValue = ''; } });
    document.querySelector('#modal')?.addEventListener?.('close', () => { if (app.modalOpen?.()) return; if (state.photoURL) URL.revokeObjectURL(state.photoURL); state.photoURL = null; state.quickOrigin = null; });
  }
  scope.WearableUI = { configure, view, enter, dayBefore, validDay, number, chart, state, load, foodForm, chooseDay, requestedTab, selectPanel, hydrateThumbs, clearThumbs, recentMealNotes, clearQuickDrafts, hasQuickDraft: () => Object.values(state.quickDrafts).some(value => value.trim()) };
})(globalThis);
