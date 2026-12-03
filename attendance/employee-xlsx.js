/* Create a single Excel workbook locally, with one worksheet per employee. */
(function(root){
  'use strict';
  const NS='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const REL='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PKG='http://schemas.openxmlformats.org/package/2006/relationships';
  const XML='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const esc=v=>String(v??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
  function truncate(s,n){let t=s.slice(0,n);return /[\ud800-\udbff]$/.test(t)?t.slice(0,-1):t;}
  function sheetName(name,id,used){
    const clean=s=>String(s??'').replace(/[\[\]:*?/\\\u0000-\u001f]/g,'_').trim().replace(/^'+|'+$/g,'');
    let base=clean(name)||clean(id)||'社員'; if(base.toLowerCase()==='history')base='History_';
    let candidate=truncate(base,31).replace(/'+$/g,''), n=1;
    while(used.has(candidate.toLowerCase())){const suffix='_'+(++n);candidate=truncate(base,31-suffix.length)+suffix;}
    used.add(candidate.toLowerCase());return candidate;
  }
  function col(n){let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;}
  function worksheet(rows, customWidths){
    if(rows.length>1048576)throw new Error('Excelの1シートの行数上限を超えています。');
    const last=col(rows[0].length-1)+rows.length;
    const widths=customWidths || [13,8,20,24,13,13,25,15,13,13,25,18,17,25,60];
    const cols=widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('');
    const sheet=rows.map((row,i)=>`<row r="${i+1}">${row.map((v,j)=>{
      const addr=col(j)+(i+1), style=i===0?1:0;
      if(typeof v==='number'&&Number.isFinite(v))return `<c r="${addr}" s="${style}"><v>${v}</v></c>`;
      return `<c r="${addr}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    }).join('')}</row>`).join('');
    return XML+`<worksheet xmlns="${NS}"><dimension ref="A1:${last}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="17"/><cols>${cols}</cols><sheetData>${sheet}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
  }
  function create(records,rowsForExport){
    const groups=new Map();for(const r of records){if(!groups.has(r.id))groups.set(r.id,[]);groups.get(r.id).push(r);}
    if(!groups.size)throw new Error('出力対象の社員がありません。');
    const used=new Set();const sheets=[...groups].sort((a,b)=>a[1][0].name.localeCompare(b[1][0].name,'ja')||String(a[0]).localeCompare(String(b[0]))).map(([id,rs])=>({name:sheetName(rs[0].name,id,used),rows:rowsForExport(rs.slice().sort((a,b)=>a.date.localeCompare(b.date)))}));
    return workbook(sheets);
  }
  // 既存の照合判定をそのまま使用し、1社員・1日を最終退勤店舗に1回だけ計上。
  function createOvertime(records){
    const groups=new Map();
    const headers=['日付','曜日','社員ID','氏名（打刻基準）','予定開始','予定終了','出勤打刻','退勤打刻','残業（予定超過・分）','最終退勤店舗','予定店舗','打刻店舗（当日）','備考'];
    const overtime=records.filter(r=>r.status==='残業（予定超過）' && Number.isFinite(r.diffMinutes) && r.diffMinutes>0);
    for(const r of overtime){
      const store=String(r.checkoutStore||'').trim();
      const key=store ? 'store:'+root.AttendanceEngine.norm(store) : 'unknown';
      if(!groups.has(key))groups.set(key,{store:store||'店舗要確認',unknown:!store,records:[]});
      groups.get(key).records.push(r);
    }
    const used=new Set();
    const widths=[14,8,20,24,13,13,13,13,25,25,27,30,65];
    const sheets=[...groups.values()].sort((a,b)=>Number(a.unknown)-Number(b.unknown)||a.store.localeCompare(b.store,'ja')).map(g=>({
      name:sheetName(g.store,'店舗',used), widths,
      rows:[headers,...g.records.slice().sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name,'ja')||String(a.id).localeCompare(String(b.id))).map(r=>[
        r.date,r.weekday,r.id,r.name,r.planStart,r.planEnd,r.clockIn,r.clockOut,r.diffMinutes,r.checkoutStore||'',r.plannedStores,r.workedStores,
        [r.notes,g.unknown?'最終退勤店舗が空欄または特定できません':''].filter(Boolean).join('、')
      ])]
    }));
    if(!sheets.length)sheets.push({name:'残業なし',rows:[['集計結果'],['設定基準以上の残業（予定超過）はありません。']],widths:[65]});
    return workbook(sheets);
  }
  function workbook(sheets){
    const files=[];const put=(name,content)=>files.push({name,content});
    put('[Content_Types].xml',XML+`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((s,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
    put('_rels/.rels',XML+`<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    put('xl/workbook.xml',XML+`<workbook xmlns="${NS}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s,i)=>`<sheet name="${esc(s.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`);
    put('xl/_rels/workbook.xml.rels',XML+`<Relationships xmlns="${PKG}">${sheets.map((s,i)=>`<Relationship Id="rId${i+1}" Type="${REL}/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length+1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`);
    put('xl/styles.xml',XML+`<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF26364A"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
    sheets.forEach((s,i)=>put(`xl/worksheets/sheet${i+1}.xml`,worksheet(s.rows,s.widths)));
    return root.AttendanceEngine.zipStore(files);
  }
  root.AttendanceEmployeeXlsx={create,createOvertime};
})(typeof window!=='undefined'?window:globalThis);
