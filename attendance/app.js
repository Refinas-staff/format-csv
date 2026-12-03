(function () {
  'use strict';
  const Engine = window.AttendanceEngine;
  const $ = id => document.getElementById(id);
  const state = {files: {shift: null, shift2: null, punch: null}, parsed:null, result:null, personMap:{}, storeMap:{}, page:1};
  const HEADERS = ['日付','曜日','社員ID','氏名（打刻基準）','予定開始','予定終了','予定店舗','予定休憩',
    '出勤打刻','退勤打刻','打刻店舗','打刻間経過時間','退勤差分（分）','判定','備考'];
  const safe = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  // 旧版で保存された勤怠対応表だけを削除する。読み込み・保存は行わない。
  try {
    for (const key of ['attendance_v1_person', 'attendance_v1_person_display_v2', 'attendance_v1_store']) {
      window.localStorage.removeItem(key);
    }
  } catch { /* ストレージへのアクセスが禁止されている場合も処理を続ける */ }
  // 戻る・進む操作でページが復元されても、前回の入力を引き継がない。
  window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
  async function readCsvFile(file) {
    const bytes = await file.arrayBuffer();
    let value;
    try { value = new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
    catch { value = new TextDecoder('shift_jis').decode(bytes); }
    return value;
  }
  function showMessage(text, kind) {
    const el = $('loadMessage'); el.textContent = text; el.className = 'message' + (kind ? ' ' + kind : '');
  }
  const uploadFields = {shift:'shiftFileName', shift2:'shiftFile2Name', punch:'punchFileName'};
  const uploadLabels = {shift:'シフトCSV ①', shift2:'シフトCSV ②', punch:'打刻CSV'};
  const uploadVersions = {shift:0, shift2:0, punch:0};
  function invalidateResults() {
    state.parsed = null; state.result = null;
    $('analyzeBtn').disabled = true;
    $('mappingSection').classList.add('hidden');
    $('resultsSection').classList.add('hidden');
  }
  function prepareInputs() {
    const missing = Object.keys(uploadFields).filter(key => !state.files[key]);
    if (missing.length) return showMessage(`${missing.map(key => uploadLabels[key]).join('・')}を選択してください。`);
    state.parsed = Engine.parseInputs([state.files.shift.raw, state.files.shift2.raw], state.files.punch.raw);
    setupMappings();
    const counts = state.parsed.inputCount;
    const summary = `シフト① ${counts.shiftFiles[0].toLocaleString()}行 ＋ シフト② ${counts.shiftFiles[1].toLocaleString()}行 ＝ 合計 ${counts.shifts.toLocaleString()}行・打刻 ${counts.punches.toLocaleString()}行`;
    showMessage(`${summary}を読み込みました。「照合を実行」を押してください。`, 'success');
    $('mappingSection').classList.remove('hidden');
    $('analyzeBtn').disabled = false;
    if (state.parsed.errors.length) showMessage(`${summary}。ただし不正データ ${state.parsed.errors.length}件があります（先頭：${state.parsed.errors[0]}）。`, 'error');
  }
  async function onUpload(type, f) {
    const version = ++uploadVersions[type];
    state.files[type] = null;
    invalidateResults();
    $(uploadFields[type]).textContent = f ? f.name : '未選択';
    if (!f) { prepareInputs(); return; }
    try {
      if (!/\.(csv|tsv|txt)$/i.test(f.name)) throw new Error('CSV / TSV / TXT形式のファイルを選択してください。');
      const raw = await readCsvFile(f);
      if (version !== uploadVersions[type]) return;
      state.files[type] = {name:f.name, raw};
      prepareInputs();
    } catch (err) {
      if (version !== uploadVersions[type]) return;
      invalidateResults();
      showMessage(err.message || String(err), 'error');
    }
  }
  function setupMappings() {
    const data = state.parsed;
    $('peopleBadge').textContent = data.persons.length;
    $('storesBadge').textContent = data.groups.length;
    const ppl = $('peopleMapBody'); ppl.replaceChildren();
    for (const p of data.persons) {
      const auto = Engine.suggestPerson(p, data);
      const choice = Object.prototype.hasOwnProperty.call(state.personMap, p.key) ? state.personMap[p.key] : auto;
      const tr = document.createElement('tr');
      tr.innerHTML = `<td class="strong">${safe(p.display)}</td><td></td><td></td>`;
      const select = document.createElement('select');
      select.setAttribute('aria-label', `${p.name} の社員ID`);
      select.add(new Option('— 未設定 —', ''));
      for (const [id, name] of [...data.clockNames].sort((a,b)=>a[1].localeCompare(b[1],'ja'))) select.add(new Option(`${name}（${id}）`, id));
      select.value = data.clockNames.has(choice) ? choice : '';
      const cellStatus = tr.children[2];
      const updateStatus = () => {cellStatus.textContent = select.value ? '照合済' : '要設定';cellStatus.className = select.value ? 'status-ok' : 'status-missing';};
      updateStatus();
      select.addEventListener('change', () => {state.personMap[p.key] = select.value; updateStatus();});
      tr.children[1].appendChild(select);
      ppl.appendChild(tr);
    }
    const tbody = $('storesMapBody'); tbody.replaceChildren();
    for (const group of data.groups) {
      const auto = Engine.suggestStore(group, data);
      const choice = Object.prototype.hasOwnProperty.call(state.storeMap, group) ? state.storeMap[group] : auto;
      const tr = document.createElement('tr');
      tr.innerHTML = `<td class="strong">${safe(group)}</td><td></td><td></td>`;
      const select = document.createElement('select');
      select.setAttribute('aria-label', `${group} の打刻拠点`);
      select.add(new Option('— 未設定 —', ''));
      data.stores.forEach(store => select.add(new Option(store, store)));
      select.value = data.stores.includes(choice) ? choice : '';
      const badge = tr.children[2];
      const refresh = () => {badge.textContent = select.value ? '照合済' : '要設定';badge.className=select.value ? 'status-ok' : 'status-missing';};
      refresh();
      select.addEventListener('change', () => {state.storeMap[group] = select.value; refresh();});
      tr.children[1].appendChild(select); tbody.appendChild(tr);
    }
  }
  function currentMappings() {
    const person = {...state.personMap}, store = {...state.storeMap};
    const per = [...$('peopleMapBody').querySelectorAll('tr')];
    state.parsed.persons.forEach((p,i) => {person[p.key] = per[i].querySelector('select').value;});
    const sto = [...$('storesMapBody').querySelectorAll('tr')];
    state.parsed.groups.forEach((g,i) => {store[g] = sto[i].querySelector('select').value;});
    return {person,store};
  }
  function analyze() {
    if (!state.parsed) return showMessage('まずシフトCSV 2つと打刻CSV 1つを読み込んでください。','error');
    try {
      const threshold = Number($('threshold').value);
      if (!Number.isInteger(threshold) || threshold < 1 || threshold > 600) throw new Error('早退・残業の判定基準は1〜600分の整数で指定してください。');
      if ($('dateFrom').value && $('dateTo').value && $('dateFrom').value > $('dateTo').value) throw new Error('集計開始日は終了日以前にしてください。');
      const aliases = currentMappings();
      state.result = Engine.reconcile(state.parsed, aliases.person, aliases.store,
        {threshold,from:$('dateFrom').value,to:$('dateTo').value});
      $('resultsSection').classList.remove('hidden');
      populateEmployees(); state.page = 1; renderResults();
      showMessage(`照合完了：${state.result.results.length.toLocaleString()}件・未照合シフト${state.result.unresolved.length.toLocaleString()}件。`, 'success');
      $('resultsSection').scrollIntoView({behavior:'smooth',block:'start'});
    } catch (err) {showMessage(err.message || String(err),'error');}
  }
  function populateEmployees() {
    const select = $('employeeSelect'); const old=select.value;
    select.replaceChildren(new Option('全社員',''));
    const entries = [...new Map(state.result.results.map(r=>[r.id,r.name])).entries()].sort((a,b)=>a[1].localeCompare(b[1],'ja'));
    entries.forEach(([id,name])=>select.add(new Option(`${name}（${id}）`,id)));
    select.value = entries.some(([id])=>id===old) ? old : '';
  }
  function getFiltered() {
    const id=$('employeeSelect').value,status=$('statusSelect').value,q=Engine.norm($('queryInput').value);
    return state.result.results.filter(r => (!id||r.id===id)&&(!status||r.status===status)&&(!q||Engine.norm([r.date,r.id,r.name,r.plannedStores,r.workedStores,r.notes].join(' ')).includes(q)));
  }
  function statusClass(s) {
    if (s==='欠勤候補') return 'absence';
    if (s==='早退') return 'early';
    if (s==='シフト外出勤') return 'off';
    if (s.startsWith('残業')) return 'overtime';
    if (s==='打刻要確認') return 'issue';
    if (s==='本日未確定'||s==='予定（未来）') return 'future';
    return '';
  }
  const num = n => Number(n || 0).toLocaleString('ja-JP');
  function renderResults() {
    if (!state.result) return;
    const all=state.result.results, filtered=getFiltered(), tbody=$('resultRows');
    const selected=$('employeeSelect').value;
    $('resultSummaryText').textContent = selected ? `${state.parsed.clockNames.get(selected)}さんの勤怠 / 表示 ${num(filtered.length)}件` : `全社員の勤怠 / 表示 ${num(filtered.length)}件`;
    const metricData = selected ? all.filter(r=>r.id===selected) : all;
    const value = test=>metricData.filter(test).length;
    $('totalCount').textContent=num(metricData.length);
    $('absenceCount').textContent=num(value(r=>r.status==='欠勤候補'));
    $('offCount').textContent=num(value(r=>r.status==='シフト外出勤'));
    $('earlyCount').textContent=num(value(r=>r.status==='早退'));
    $('overtimeCount').textContent=num(value(r=>r.status.startsWith('残業')));
    $('issueCount').textContent=num(value(r=>r.status==='打刻要確認'));
    const PAGE = 100;
    const pages = Math.max(1,Math.ceil(filtered.length/PAGE));
    state.page = Math.min(state.page,pages);
    const shown=filtered.slice((state.page-1)*PAGE,state.page*PAGE);
    if (!shown.length) tbody.innerHTML='<tr><td class="empty" colspan="7">該当する勤怠データがありません。</td></tr>';
    else tbody.innerHTML=shown.map(r=>{
      const diff = r.diffMinutes == null ? '—' : `${r.diffMinutes>0?'+':''}${r.diffMinutes}分`;
      const diffClass = r.diffMinutes >= state.result.threshold ? 'plus' : r.diffMinutes <= -state.result.threshold ? 'minus' : '';
      return `<tr><td><div class="strong">${safe(r.date)}</div><div class="secondary">（${safe(r.weekday)}）</div></td>
        <td><div class="strong">${safe(r.name)}</div><div class="secondary">${safe(r.id)}</div></td>
        <td><div>${safe(r.planStart || '—')} – ${safe(r.planEnd || '—')}</div><div class="secondary">休憩：${safe(r.breaks || '—')}</div></td>
        <td><div class="strong">${safe(r.clockIn || '—')} – ${safe(r.clockOut || '—')}</div><div class="secondary">打刻間：${safe(Engine.formatDuration(r.elapsedMinutes))}</div></td>
        <td><div>${safe(r.plannedStores || '—')}</div><div class="secondary">実績：${safe(r.workedStores || '—')}</div></td>
        <td><span class="diff ${diffClass}">${safe(diff)}</span></td>
        <td><span class="pill ${statusClass(r.status)}">${safe(r.status)}</span>${r.notes ? `<span class="notes">${safe(r.notes)}</span>`:''}</td></tr>`;
    }).join('');
    const pagination=$('tablePager');pagination.replaceChildren();
    const counter=document.createElement('span');counter.textContent=`${num(filtered.length)}件中 ${filtered.length ? num((state.page-1)*PAGE+1) : 0}–${num(Math.min(state.page*PAGE,filtered.length))}件表示`;pagination.append(counter);
    if (pages>1) {
      const controls=document.createElement('div');
      const prev=document.createElement('button');prev.textContent='← 前へ';prev.disabled=state.page===1;
      prev.addEventListener('click',()=>{state.page--;renderResults();});
      const current=document.createElement('span');current.textContent=` ${state.page} / ${pages}ページ `;
      const next=document.createElement('button');next.textContent='次へ →';next.disabled=state.page===pages;
      next.addEventListener('click',()=>{state.page++;renderResults();});
      controls.append(prev,current,next);pagination.append(controls);
    }
    renderUnresolved();
  }
  function renderUnresolved() {
    const list=state.result.unresolved;
    $('unresolvedArea').classList.toggle('hidden',!list.length);
    $('unresolvedCount').textContent=num(list.length)+'件';
    $('unresolvedRows').innerHTML=list.slice(0,100).map(r=>`<tr><td>${safe(r.date)}</td><td>${safe(r.display)}</td><td>${safe(r.group)}</td><td>${safe(r.start)} – ${safe(r.end)}</td></tr>`).join('');
    if (list.length>100) $('unresolvedRows').insertAdjacentHTML('beforeend',`<tr><td colspan="4" class="empty">最初の100件を表示しています。全件はCSVから確認してください。</td></tr>`);
  }
  function rowsForExport(list) {
    return [HEADERS,...list.map(r=>[r.date,r.weekday,r.id,r.name,r.planStart,r.planEnd,r.plannedStores,r.breaks,r.clockIn,r.clockOut,r.workedStores,Engine.formatDuration(r.elapsedMinutes),r.diffMinutes==null?'':r.diffMinutes,r.status,r.notes])];
  }
  function download(name,rows) {
    const blob=new Blob([Engine.csvStringify(rows)],{type:'text/csv;charset=utf-8'});
    const url=URL.createObjectURL(blob), link=document.createElement('a');
    link.href=url;link.download=name;document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),3000);
  }
  // ファイル選択とドロップは同じ読み込み処理を通す。
  const isFileDrag = event => Array.from(event.dataTransfer?.types || []).includes('Files');
  // ファイルを欄外に落としてもブラウザがファイルを開かないようにする。
  for (const eventName of ['dragover', 'drop']) {
    document.addEventListener(eventName, event => {
      if (isFileDrag(event)) event.preventDefault();
    });
  }
  for (const [type, inputId] of Object.entries({shift:'shiftFile',shift2:'shiftFile2',punch:'punchFile'})) {
    const input = $(inputId), card = input.closest('.upload-card');
    let dragDepth = 0;
    const clearDrag = () => {dragDepth = 0; card.classList.remove('drag-active');};
    const load = file => {
      if (!file) return;
      input.value = ''; // 同じファイルを再選択できるようにする。
      if (!/\.(csv|tsv|txt)$/i.test(file.name)) {
        showMessage(`${uploadLabels[type]}：CSV / TSV / TXT形式のファイルを指定してください。`, 'error');
        return;
      }
      onUpload(type, file);
    };
    input.addEventListener('change', () => load(input.files?.[0]));
    card.addEventListener('dragenter', event => {
      if (!isFileDrag(event)) return;
      event.preventDefault(); dragDepth++; card.classList.add('drag-active');
    });
    card.addEventListener('dragover', event => {
      if (!isFileDrag(event)) return;
      event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
      card.classList.add('drag-active');
    });
    card.addEventListener('dragleave', event => {
      if (!isFileDrag(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) clearDrag();
    });
    card.addEventListener('drop', event => {
      if (!isFileDrag(event)) return;
      event.preventDefault(); clearDrag();
      const files = Array.from(event.dataTransfer.files || []);
      if (files.length !== 1) {
        showMessage(`${uploadLabels[type]}：各欄にファイルを1つずつドロップしてください。`, 'error');
        return;
      }
      load(files[0]);
    });
    document.addEventListener('drop', clearDrag);
    document.addEventListener('dragend', clearDrag);
  }
  $('analyzeBtn').addEventListener('click',analyze);
  $('rematchBtn').addEventListener('click',analyze);
  $('peopleTab').addEventListener('click',()=>tab('people'));
  $('storesTab').addEventListener('click',()=>tab('stores'));
  function tab(which) {
    for(const key of ['people','stores']) {
      $(key+'Panel').classList.toggle('hidden',key!==which);
      $(key+'Tab').classList.toggle('active',key===which);
      $(key+'Tab').setAttribute('aria-selected',key===which?'true':'false');
    }
  }
  for (const id of ['employeeSelect','statusSelect','queryInput']) $(id).addEventListener(id==='queryInput'?'input':'change',()=>{state.page=1;renderResults();});
  $('exportAllBtn').addEventListener('click',()=>state.result && download('勤怠照合_全社員.csv',rowsForExport(state.result.results)));
  $('exportEmployeeBtn').addEventListener('click',()=>{
    if (!state.result) return;
    try {
      const content=window.AttendanceEmployeeXlsx.create(state.result.results,rowsForExport);
      const blob=new Blob([content],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download='勤怠照合_社員別.xlsx';document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),3000);
    } catch(err) {showMessage(err.message || String(err),'error');}
  });
  $('exportOvertimeBtn').addEventListener('click',()=>{
    if (!state.result) return;
    try {
      const content=window.AttendanceEmployeeXlsx.createOvertime(state.result.results);
      const blob=new Blob([content],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download='勤怠照合_店舗別残業.xlsx';document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),3000);
    } catch(err) {window.alert('店舗別残業Excelの出力に失敗しました：'+(err.message || String(err)));}
  });
  $('exportFilteredBtn').addEventListener('click',()=>{
    if (!state.result) return;
    const selected=$('employeeSelect').value;
    const name=selected ? (state.parsed.clockNames.get(selected) || '社員').replace(/[\\/:*?"<>|]/g,'_') : '絞り込み';
    download(`勤怠照合_${name}.csv`,rowsForExport(getFiltered()));
  });
  $('exportUnresolvedBtn').addEventListener('click',()=>{
    if (!state.result) return;
    download('未照合シフト.csv', [['日付','表示名','グループ名','開始時間','終了時間','理由'],
      ...state.result.unresolved.map(r=>[r.date,r.display,r.group,r.start,r.end,r.reason])]);
  });
})();
