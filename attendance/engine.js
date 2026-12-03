/* 勤怠照合ロジック。ブラウザ内で完結し、外部通信は行いません。 */
(function (root) {
  'use strict';
  const MINUTE = 60000;
  const DAY = 86400000;
  const neededShift = ['日にち', '曜日', '開始時間', '終了時間', '表示名', 'グループ名', '休憩時間'];
  const neededPunch = ['打刻日時', '社員ID', '氏名', '種別', '拠点名'];
  const text = v => v == null ? '' : String(v).trim();
  const norm = v => text(v).normalize('NFKC').replace(/[\s\u3000]+/g, '').toLowerCase();
  const iso = d => new Date(d).toISOString().slice(0, 10);
  const dateStart = d => Date.parse(d + 'T00:00:00Z');
  const timeLabel = ms => ms == null ? '' : new Date(ms).toISOString().slice(11, 16);
  const dayLabel = ms => ms == null ? '' : new Date(ms).toISOString().slice(0, 10);
  const weekday = d => '日月火水木金土'[new Date(dateStart(d)).getUTCDay()];
  function csvParse(raw) {
    const str = String(raw).replace(/^\uFEFF/, '');
    const head = str.split(/\r?\n/, 1)[0];
    const delimiter = head.includes('\t') ? '\t' : head.includes(';') && !head.includes(',') ? ';' : ',';
    const data = []; let row = []; let cell = ''; let inQuotes = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '"') {
        if (inQuotes && str[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = !inQuotes;
      } else if (ch === delimiter && !inQuotes) { row.push(cell); cell = ''; }
      else if ((ch === '\n' || ch === '\r') && !inQuotes) {
        if (ch === '\r' && str[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.some(v => text(v))) data.push(row);
        row = [];
      } else cell += ch;
    }
    if (inQuotes) throw new Error('CSVの引用符（"）が閉じられていません。');
    row.push(cell);
    if (row.some(v => text(v))) data.push(row);
    if (!data.length) throw new Error('CSVが空です。');
    const headers = data.shift().map((s, i) => i === 0 ? text(s).replace(/^\uFEFF/, '') : text(s));
    return { headers, rows: data.map(r => Object.fromEntries(headers.map((h, i) => [h, text(r[i])]))), count: data.length };
  }
  function checkHeaders(table, needed, label) {
    const missing = needed.filter(h => !table.headers.includes(h));
    if (missing.length) throw new Error(`${label}CSVのヘッダーが不足しています：${missing.join('、')}`);
  }
  function parseDate(raw) {
    const v = text(raw);
    const m = v.match(/^(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})/);
    if (m) {
      const y = Number(m[1]), mon = Number(m[2]), d = Number(m[3]);
      const test = new Date(Date.UTC(y, mon - 1, d));
      return test.getUTCFullYear() === y && test.getUTCMonth() === mon - 1 && test.getUTCDate() === d ? iso(test) : null;
    }
    if (/^\d+(\.\d+)?$/.test(v)) {
      const ms = Math.round((Number(v) - 25569) * DAY);
      return Number.isFinite(ms) && ms > -2208988800000 && ms < 4102444800000 ? iso(ms) : null;
    }
    return null;
  }
  function parseDateTime(raw) {
    const str = text(raw);
    const m = str.match(/^(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})(?:日)?[ T\s]*(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (m) {
      const y = +m[1], mo = +m[2], d = +m[3], h = +m[4], min = +m[5], sec = +(m[6] || 0);
      if (h > 23 || min > 59 || sec > 59) return null;
      const ms = Date.UTC(y, mo - 1, d, h, min, sec);
      return parseDate(`${y}-${mo}-${d}`) ? ms : null;
    }
    if (/^\d+(\.\d+)?$/.test(str)) {
      const ms = Math.round((Number(str) - 25569) * DAY);
      return Number.isFinite(ms) ? ms : null;
    }
    return null;
  }
  function timeMinutes(raw) {
    const s = text(raw);
    const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (m) {
      const hh = +m[1], mm = +m[2];
      return hh <= 24 && mm < 60 && !(hh === 24 && mm) ? hh * 60 + mm : null;
    }
    if (/^\d+(\.\d+)?$/.test(s)) {
      const v = Number(s);
      if (v >= 0 && v < 1) return Math.round(v * 1440);
    }
    return null;
  }
  const minutesToClock = min => min == null ? '' : `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
  function shiftPersonKey(r) { return 'name:' + norm(r.display); }
  function normalizeKind(v) {
    const n = norm(v);
    if (/退勤|終業|退社|clock.?out/.test(n)) return 'out';
    if (/出勤|始業|出社|clock.?in/.test(n)) return 'in';
    return '';
  }
  function parseInputs(shiftCsv, punchCsv) {
    // 各CSVを独立して解析するため、列順・任意列・文字コードの違いに対応。
    const raws = Array.isArray(shiftCsv) ? shiftCsv : [shiftCsv];
    if (!raws.length) throw new Error('シフトCSVを選択してください。');
    const tables = raws.map((raw, i) => {
      const label = raws.length > 1 ? `シフトCSV ${i + 1}` : 'シフトCSV';
      try {
        const table = csvParse(raw);
        checkHeaders(table, neededShift, 'シフト');
        return table;
      } catch (err) { throw new Error(`${label}：${err.message}`); }
    });
    const signatures = new Set();
    for (const table of tables) {
      if (!table.count) continue;
      const signature = JSON.stringify(table.rows.map(row => neededShift.map(key => [key,row[key]])));
      if (signatures.has(signature)) throw new Error('同じ内容のシフトCSVが選択されています。別のエリアのCSVを選択してください。');
      signatures.add(signature);
    }
    const pu = csvParse(punchCsv);
    checkHeaders(pu, neededPunch, '打刻');
    const errors = [];
    const shifts = tables.flatMap((sh, fileIndex) => sh.rows.map((r, i) => {
      const source = raws.length > 1 ? `シフトCSV ${fileIndex + 1}・${i + 2}行目` : `シフト${i + 2}行目`;
      const date = parseDate(r['日にち']);
      const display = text(r['表示名']);
      const person = {
        date, name: display,
        display, group: text(r['グループ名']), startMin: timeMinutes(r['開始時間']),
        endMin: timeMinutes(r['終了時間']),
        rest: text(r['休憩時間']),
        rowNumber: i + 2
      };
      if (!date) { if (Object.values(r).some(Boolean)) errors.push(`${source}：日付が認識できません`); return null; }
      if (!person.display) { errors.push(`${source}：表示名がありません`); return null; }
      person.key = shiftPersonKey(person);
      return person;
    }).filter(Boolean));
    const punches = pu.rows.map((r, i) => {
      const at = parseDateTime(r['打刻日時']);
      const id = text(r['社員ID']);
      const kind = normalizeKind(r['種別']);
      if (!at || !id) { if (Object.values(r).some(Boolean)) errors.push(`打刻${i + 2}行目：日時または社員IDが不正です`); return null; }
      return { at, id, name: text(r['氏名']), kind, store: text(r['拠点名']), originalKind: text(r['種別']), rowNumber: i + 2 };
    }).filter(Boolean).sort((a, b) => a.at - b.at);
    const clockNames = new Map();
    punches.forEach(p => { if (p.name) clockNames.set(p.id, p.name); });
    const idsByName = new Map();
    for (const [id, name] of clockNames) {
      const key = norm(name);
      if (!idsByName.has(key)) idsByName.set(key, new Set());
      idsByName.get(key).add(id);
    }
    const persons = new Map();
    shifts.forEach(s => { if (!persons.has(s.key)) persons.set(s.key, { key: s.key, name: s.name, display: s.display }); });
    const stores = [...new Set(punches.map(p => p.store).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
    const groups = [...new Set(shifts.map(s => s.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
    return { shifts, punches, clockNames, idsByName, persons: [...persons.values()], stores, groups, errors, inputCount: {shifts: tables.reduce((sum, table) => sum + table.count, 0), shiftFiles: tables.map(table => table.count), punches: pu.count} };
  }
  function suggestPerson(p, data) {
    const ids = data.idsByName.get(norm(p.display));
    return ids && ids.size === 1 ? [...ids][0] : '';
  }
  function suggestStore(g, data) {
    const options = data.stores.filter(s => norm(s) === norm(g));
    return options.length === 1 ? options[0] : '';
  }
  function reconcile(data, personAliases, storeAliases, settings) {
    const threshold = Math.max(1, Math.round(Number(settings?.threshold || 30)));
    const maxHours = 20;
    const from = text(settings?.from), to = text(settings?.to);
    const inRange = d => (!from || d >= from) && (!to || d <= to);
    const today = settings?.today || (() => {
      const parts = new Intl.DateTimeFormat('en-US', {timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
      const values = Object.fromEntries(parts.map(p => [p.type,p.value]));
      return `${values.year}-${values.month}-${values.day}`;
    })();
    const shiftByKey = new Map(), unresolved = [];
    for (const s of data.shifts) {
      if (!inRange(s.date)) continue;
      const id = Object.prototype.hasOwnProperty.call(personAliases, s.key) ? personAliases[s.key] : suggestPerson(s, data);
      if (!id || !data.clockNames.has(id)) {
        unresolved.push({ date: s.date, display: s.display,
          group: s.group, start: minutesToClock(s.startMin), end: minutesToClock(s.endMin),
          reason: '社員IDを対応表で指定してください' });
        continue;
      }
      const key = `${id}||${s.date}`;
      if (!shiftByKey.has(key)) shiftByKey.set(key, []);
      shiftByKey.get(key).push(s);
    }
    const punchByKey = new Map();
    function ensure(id, day) {
      const k = `${id}||${day}`;
      if (!punchByKey.has(k)) punchByKey.set(k, {ins: [], outs: [], pairs: [], stores: new Set(), checkoutStores: new Map(), ignored: 0});
      return punchByKey.get(k);
    }
    const pending = new Map();
    for (const p of data.punches) {
      if (!p.kind) continue;
      if (p.kind === 'in') {
        const day = dayLabel(p.at), e = ensure(p.id, day);
        e.ins.push(p.at); if (p.store) e.stores.add(p.store);
        pending.set(p.id, { at: p.at, day });
      } else {
        const open = pending.get(p.id);
        const diff = open ? (p.at - open.at) / MINUTE : -1;
        const valid = open && diff >= 0 && diff <= maxHours * 60;
        const day = valid ? open.day : dayLabel(p.at);
        const e = ensure(p.id, day);
        e.outs.push(p.at); if (p.store) e.stores.add(p.store);
        // 残業一覧の店舗は、その日の最終退勤打刻の拠点を使用する。
        if (!e.checkoutStores.has(p.at)) e.checkoutStores.set(p.at, new Set());
        e.checkoutStores.get(p.at).add(p.store);
        if (valid) { e.pairs.push({start: open.at, end:p.at, minutes:diff}); pending.delete(p.id); }
      }
    }
    const keys = [...new Set([...shiftByKey.keys(), ...punchByKey.keys()])];
    const results = [];
    for (const key of keys) {
      const divider = key.lastIndexOf('||'), id = key.slice(0, divider), date = key.slice(divider + 2);
      if (!inRange(date)) continue;
      const shifts = shiftByKey.get(key) || [];
      const punch = punchByKey.get(key);
      const ins = punch?.ins.slice().sort((a,b)=>a-b) || [];
      const outs = punch?.outs.slice().sort((a,b)=>a-b) || [];
      const stores = [...(punch?.stores || [])];
      const groups = [...new Set(shifts.map(s => s.group).filter(Boolean))];
      const remarks = [];
      let endAt = null, startAt = null, badSchedule = false;
      shifts.forEach(s => {
        if (s.startMin === null || s.endMin === null) { badSchedule = true; return; }
        const st = dateStart(date) + s.startMin * MINUTE;
        let en = dateStart(date) + s.endMin * MINUTE;
        if (en <= st) en += DAY;
        if (startAt === null || st < startAt) startAt = st;
        if (endAt === null || en > endAt) endAt = en;
      });
      const incomplete = !!punch && (ins.length === 0 || outs.length === 0 || ins.length !== outs.length || punch.pairs.length !== ins.length);
      let status = '通常出勤'; let diffMinutes = null;
      if (shifts.length && !punch) status = date < today ? '欠勤候補' : date === today ? '本日未確定' : '予定（未来）';
      else if (!shifts.length && punch) status = 'シフト外出勤';
      else if (incomplete) status = '打刻要確認';
      else if (shifts.length && (badSchedule || endAt == null)) { status = '打刻要確認'; remarks.push('シフト終了時間が不正です'); }
      else if (shifts.length && outs.length) {
        diffMinutes = Math.trunc((outs[outs.length - 1] - endAt) / MINUTE);
        if (diffMinutes <= -threshold) status = '早退';
        else if (diffMinutes >= threshold) status = '残業（予定超過）';
      }
      if (incomplete) remarks.push('出退勤打刻の欠落・順序・重複を確認');
      for (const g of groups) {
        const mapped = Object.prototype.hasOwnProperty.call(storeAliases, g) ? storeAliases[g] : suggestStore(g, data);
        if (!mapped) remarks.push('店舗対応未設定：' + g);
        else if (stores.length && !stores.some(x => norm(x) === norm(mapped))) remarks.push('予定店舗と打刻店舗が異なります：' + g);
      }
      const finalCheckoutStores = outs.length ? [...(punch.checkoutStores.get(outs[outs.length - 1]) || [])] : [];
      const checkoutStore = finalCheckoutStores.length === 1 ? finalCheckoutStores[0] : '';
      const elapsedMinutes = punch ? Math.round(punch.pairs.reduce((n,p)=>n+p.minutes,0)) : null;
      results.push({date, weekday: weekday(date), id, name: data.clockNames.get(id) || '',
        planStart: startAt == null ? shifts.length ? minutesToClock(shifts[0].startMin) : '' : timeLabel(startAt),
        planEnd: endAt == null ? shifts.length ? minutesToClock(shifts[shifts.length - 1].endMin) : '' : (dayLabel(endAt) !== date ? '翌' : '') + timeLabel(endAt),
        plannedStores: groups.join(' / '), breaks: [...new Set(shifts.map(s => s.rest).filter(Boolean))].join(' / '),
        clockIn: ins.length ? timeLabel(ins[0]) : '', clockOut: outs.length ? (dayLabel(outs[outs.length - 1]) !== date ? '翌' : '') + timeLabel(outs[outs.length - 1]) : '',
        workedStores: stores.join(' / '), checkoutStore, elapsedMinutes: elapsedMinutes != null && punch.pairs.length ? elapsedMinutes : null,
        diffMinutes, status, notes: [...new Set(remarks)].join('、')});
    }
    results.sort((a,b)=>a.date.localeCompare(b.date) || a.name.localeCompare(b.name, 'ja') || a.id.localeCompare(b.id));
    unresolved.sort((a,b)=>a.date.localeCompare(b.date));
    return { results, unresolved, threshold };
  }
  function formatDuration(min) {
    if (min == null) return '—';
    const sign = min < 0 ? '-' : '';
    const a = Math.abs(Math.round(min));
    return `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2,'0')}`;
  }
  function csvStringify(rows) {
    const safe = v => {
      const s = v == null ? '' : String(v);
      // 入力データ由来の数式文字列が表計算ソフトで実行されないようにする
      const clean = /^[=+@]/.test(s) || /^-(?!\d+(\.\d+)?$)/.test(s) ? "'" + s : s;
      return '"' + clean.replace(/"/g, '""') + '"';
    };
    return '\uFEFF' + rows.map(row => row.map(safe).join(',')).join('\r\n');
  }
  // 無圧縮ZIPを標準APIだけで生成。社員別CSVの一括出力用。
  function zipStore(files) {
    if (files.length > 65535) throw new Error('ZIP化できるファイル数を超えています。');
    const encoder = new TextEncoder(), locals = [], centrals = [];
    let offset = 0;
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
    function crc32(data) {
      let c = 0xFFFFFFFF;
      for (const byte of data) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
      return (c ^ 0xFFFFFFFF) >>> 0;
    }
    const u16 = (dv, o, v) => dv.setUint16(o, v, true);
    const u32 = (dv, o, v) => dv.setUint32(o, v >>> 0, true);
    for (const f of files) {
      const name = encoder.encode(f.name), bytes = typeof f.content === 'string' ? encoder.encode(f.content) : f.content;
      if (name.length > 65535) throw new Error('ファイル名が長すぎます。');
      const crc = crc32(bytes);
      const lh = new Uint8Array(30 + name.length), l = new DataView(lh.buffer);
      u32(l,0,0x04034b50);u16(l,4,20);u16(l,6,0x0800);u16(l,8,0);u32(l,14,crc);
      u32(l,18,bytes.length);u32(l,22,bytes.length);u16(l,26,name.length);lh.set(name,30);
      const ch = new Uint8Array(46 + name.length), c = new DataView(ch.buffer);
      u32(c,0,0x02014b50);u16(c,4,20);u16(c,6,20);u16(c,8,0x0800);u16(c,10,0);
      u32(c,16,crc);u32(c,20,bytes.length);u32(c,24,bytes.length);u16(c,28,name.length);u32(c,42,offset);ch.set(name,46);
      locals.push(lh,bytes);centrals.push(ch);offset += lh.length + bytes.length;
    }
    const centerBytes = centrals.reduce((n,x)=>n+x.length,0);
    const end = new Uint8Array(22), e = new DataView(end.buffer);
    u32(e,0,0x06054b50);u16(e,8,files.length);u16(e,10,files.length);
    u32(e,12,centerBytes);u32(e,16,offset);
    const out = new Uint8Array(offset + centerBytes + end.length);
    let pos=0;
    for (const part of [...locals,...centrals,end]) {out.set(part,pos);pos+=part.length;}
    return out;
  }
  root.AttendanceEngine = { parseInputs, suggestPerson, suggestStore, reconcile, csvParse, csvStringify, zipStore, formatDuration, norm };
})(typeof window !== 'undefined' ? window : globalThis);
