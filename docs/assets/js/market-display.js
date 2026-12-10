/**
 * market-display.js
 * A股大盘行情展示前端逻辑
 * 功能：行情列表（含颜色/拖拽排序/中文名）、数据更新
 */

const API       = '';

// ── 列定义（顺序 = 初始显示顺序）────────────────────────────────────────
// sticky: 固定列类名；colorFn: 返回颜色类名
const volumeColumns = new Set(['vol', 'amount']);
const COL_DEFS = [
  { key:'ts_code',       label:'标的代码',   sticky:'market-code',  fmt:v=>v||'—',                          colorFn:()=>'',        always:true },
  { key:'name',          label:'名称',       fmt:v=>v||'—',                          colorFn:()=>'',        always:true },
  { key:'pct_chg',       label:'涨跌幅',     fmt:v=>fmtPct(v),                                      colorFn:v=>clr(v),      defaultOn:true },
  { key:'close',         label:'最新价',     fmt:v=>fmtN(v,2),                                      colorFn:()=>'',        defaultOn:true },
  { key:'change',        label:'涨跌额',     fmt:v=>fmtN(v,2),                                      colorFn:v=>clr(v),     defaultOn:true },
  { key:'open',          label:'开盘',       fmt:v=>fmtN(v,2),                                      colorFn:()=>'', defaultOn:true },
  { key:'high',          label:'最高',       fmt:v=>fmtN(v,2),                                      colorFn:()=>'',  defaultOn:true },
  { key:'low',           label:'最低',       fmt:v=>fmtN(v,2),                                      colorFn:()=>'',  defaultOn:true },
  { key:'vol',           label:'成交量(手)', fmt:v=>fmtBig(v),                                      colorFn:()=>'',        defaultOn:true },
  { key:'amount',        label:'成交额(万)', fmt:v=>fmtBig(v!=null?v/1000:null),                   colorFn:()=>'',        defaultOn:true },
  { key:'pe_ttm',        label:'PE(TTM)',    fmt:v=>fmtN(v,1),                                      colorFn:()=>'',        defaultOn:true },
  { key:'pb',            label:'PB',         fmt:v=>fmtN(v,2),                                      colorFn:()=>'',        defaultOn:true },
  { key:'turnover_rate', label:'换手率(%)',  fmt:v=>fmtN(v,2),                                      colorFn:()=>'',        defaultOn:true },
  { key:'total_mv',      label:'总市值(亿)', fmt:v=>fmtBig(v!=null?v/10000:null),                  colorFn:()=>'',        defaultOn:true },
  { key:'circ_mv',       label:'流通市值',   fmt:v=>fmtBig(v!=null?v/10000:null),                  colorFn:()=>'' },
  { key:'mom_5',         label:'动量5日',    fmt:v=>fmtPct(v!=null?v*100:null),                    colorFn:v=>clr(v) },
  { key:'mom_20',        label:'动量20日',   fmt:v=>fmtPct(v!=null?v*100:null),                    colorFn:v=>clr(v) },
  { key:'volatility_20', label:'波动率20',   fmt:v=>v!=null?(v*100).toFixed(2)+'%':'—',            colorFn:()=>'' },
  { key:'ma20_dev',      label:'均线偏离',   fmt:v=>fmtPct(v!=null?v*100:null),                    colorFn:v=>clr(v) },
  { key:'vol_ratio',     label:'量比',       fmt:v=>fmtN(v,2),                                      colorFn:()=>'' },
  { key:'amount_ma5',    label:'额均5日',    fmt:v=>fmtBig(v!=null?v/1000:null),                   colorFn:()=>'' },
];

// 可切换列（非 always=true）
let toggleCols = COL_DEFS.filter(c=>!c.always);
// 当前显示顺序（包含 always 列 + 已启用的 toggle 列）
let colOrder = [
  ...COL_DEFS.filter(c=>c.always),
  ...toggleCols.filter(c=>c.defaultOn),
];

// ── 格式化工具 ────────────────────────────────────────────────────────────
function fmtN(v,d=2){ return v!=null?Number(v).toFixed(d):'—' }
function displayDate(value){
  const date = String(value || '');
  return /^\d{8}$/.test(date) ? `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6)}` : date || '—';
}
function fmtPct(v){
  if(v==null) return '—';
  const n=Number(v);
  return (n>0?'+':'')+n.toFixed(2)+'%';
}
function fmtBig(v){
  if(v==null) return '—';
  v=Number(v);
  if(Math.abs(v)>=10000) return (v/10000).toFixed(1)+'万';
  if(Math.abs(v)>=1000)  return (v/1000).toFixed(1)+'千';
  return v.toFixed(0);
}
// 红涨绿跌
function clr(v){ return v==null?'':v>0?'mkt-up':v<0?'mkt-dn':'mkt-flat' }

// ── 状态 ──────────────────────────────────────────────────────────────────
let allStocks=[], filteredStocks=[];
let curDate='', curPage=1, pageSize=50;
let sortKey='pct_chg', sortAsc=false;
const INDEX_GROUP_ID = '__indices__';
let stockGroups = [], activeGroupId = '__all__';
let snapshotRequest = null, snapshotVersion = 0;

function activeMarketSelection(){
  const group = stockGroups.find(item => item.id === activeGroupId);
  return {market:group?.market || 'astocks', group:group?.key || '__all__'};
}

function cancelStockSnapshot(){
  snapshotVersion++;
  snapshotRequest?.abort();
}

async function fetchStockSnapshot(date=''){
  snapshotRequest?.abort();
  snapshotRequest = new AbortController();
  const params = new URLSearchParams({...activeMarketSelection(), mode:'exact'});
  if(date) params.set('date', date);
  const response = await fetch(`${API}/market-snapshot?${params}`, {
    cache:'no-store', signal:snapshotRequest.signal
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    if (response.status === 404 && payload.error === 'stocks directory not found') {
      return {data: [], dates: [], stock_count: 0};
    }
    throw new Error(payload.error || `HTTP ${response.status}`);
  }
  return response.json();
}
function escapeHtml(value){ return String(value).replace(/[&<>\"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[ch])); }

let snapshotState = 'loading';

async function loadStockGroups() {
  try {
    const res = await fetch(`${API}/astocks-symbol-groups`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    stockGroups = (Array.isArray(payload.groups) ? payload.groups : []).map(group => ({
      ...group,
      isIndexGroup: (group.market === 'astocks' && (group.key === 'system_indices' || group.name === '系统指数'))
        || (group.market === 'usstocks' && /index|指数/i.test(`${group.key} ${group.name}`)),
    }));
    const defaultAll = stockGroups.find(group => group.market === 'astocks' && (group.key === 'all_astocks' || group.name === '全部A股'));
    if (activeGroupId === '__all__' && defaultAll) activeGroupId = defaultAll.id;
  } catch (error) {
    console.warn('标的分组未加载：', error.message);
  }
  renderStockGroups();
}

function groupCategory(group) {
  if (group.isIndexGroup) return '指数';
  return {afuture: '期货', etfs: 'ETF', usstocks: '美股'}[group.market] || 'A 股';
}

function renderStockGroups() {
  const select = document.getElementById('stockGroupSelect');
  const hasAllGroup = stockGroups.some(group => group.market === 'astocks' && (group.key === 'all_astocks' || group.name === '全部A股'));
  const groups = (hasAllGroup ? [] : [{id: '__all__', name: '全部 A 股'}])
    .concat(stockGroups.some(group => group.isIndexGroup) ? [] : [{id: INDEX_GROUP_ID, name: '系统指数', isIndexGroup: true}])
    .concat(stockGroups);
  if (!groups.some(group => group.id === activeGroupId)) activeGroupId = groups[0].id;
  select.replaceChildren();
  for (const category of ['指数', 'A 股', 'ETF', '期货', '美股']) {
    const items = groups.filter(group => groupCategory(group) === category);
    if (!items.length) continue;
    const options = document.createElement('optgroup');
    options.label = category;
    options.append(...items.map(group => new Option(group.name, group.id)));
    select.appendChild(options);
  }
  select.value = activeGroupId;
  select.disabled = false;
}

function showSnapshotState(state, message) {
  snapshotState = state;
  const status = document.getElementById('mktMeta');
  status.textContent = message;
  status.classList.toggle('error', state === 'error');
}

async function loadIndexSnapshot(group) {
  cancelStockSnapshot();
  const version = snapshotVersion;
  try {
    const market = group.market === 'usstocks' ? 'usstocks' : 'astocks';
    const endpoint = market === 'astocks' ? '/astocks-indices' : `/market-indices?market=${market}`;
    const response = await fetch(endpoint, {cache: 'no-store'});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (version !== snapshotVersion) return;
    const rows = payload.data || [];
    const symbols = group.symbols?.length ? new Set(group.symbols) : null;
    allStocks = symbols ? rows.filter(row => symbols.has(row.ts_code)) : rows;
    const selector = document.getElementById('mktDate');
    curDate = allStocks[0]?.trade_date || '';
    selector.replaceChildren(new Option(curDate ? displayDate(curDate) : '最新', curDate));
    const name = group.name || '系统指数';
    showSnapshotState('ready', `${name} · ${allStocks.length} 个标的 · 最新行情`);
  } catch (error) {
    if (version !== snapshotVersion) return;
    showSnapshotState('error', `指数行情加载失败：${error.message}`);
  }
  applyFilter();
}

async function loadAssetSnapshot(date) {
  const version = ++snapshotVersion;
  try {
    const payload = await fetchStockSnapshot(date);
    if (version !== snapshotVersion) return;
    allStocks = payload.data || [];
    const selector = document.getElementById('mktDate');
    const dates = [...(payload.dates || [])].sort().reverse();
    selector.replaceChildren(...dates.map(item => new Option(displayDate(item), item)));
    curDate = date || payload.date || dates[0] || '';
    selector.value = curDate;
    selector.disabled = dates.length === 0;
    const group = stockGroups.find(item => item.id === activeGroupId);
    const updated = payload.updated_at?.replace('T', ' ') || '—';
    const name = group?.name || 'A 股大盘';
    const summary = payload.stock_count ? `本地标的 ${payload.stock_count} 个 · 行情日期 ${displayDate(curDate)} · 更新于 ${updated}`
      : '暂无本地日线数据';
    showSnapshotState('ready', `${name} · ${summary}`
      + (payload.skipped_files?.length ? ` · ${payload.skipped_files.length} 个文件读取异常` : ''));
  } catch (error) {
    if (error.name === 'AbortError' || version !== snapshotVersion) return;
    showSnapshotState('error', `行情加载失败：${error.message}`);
  }
  applyFilter();
}

function activeSymbols() {
  const group = stockGroups.find(item => item.id === activeGroupId);
  return group?.symbols?.length ? new Set(group.symbols) : null;
}

function activeIndexGroup() {
  return activeGroupId === INDEX_GROUP_ID ? {id: INDEX_GROUP_ID} : stockGroups.find(group => group.id === activeGroupId && group.isIndexGroup);
}

async function loadSelectedSnapshot(date = '') {
  const indexGroup = activeIndexGroup();
  allStocks = [];
  curDate = '';
  document.getElementById('mktDate').disabled = true;
  showSnapshotState('loading', '正在加载行情…');
  applyFilter();
  if (indexGroup) {
    await loadIndexSnapshot(indexGroup);
  } else {
    await loadAssetSnapshot(date);
  }
}

async function loadData() {
  const button = document.getElementById('mktRefresh');
  button.disabled = true;
  try {
    await loadStockGroups();
    await loadSelectedSnapshot();
  } finally {
    button.disabled = false;
  }
}

function initColToggleBar(focusKey) {
  const bar = document.getElementById('colToggleBar');
  bar.replaceChildren();
  toggleCols.forEach(col => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = col.label;
    button.dataset.key = col.key;
    button.setAttribute('aria-pressed', colOrder.some(item => item.key === col.key));
    button.draggable = true;

    button.addEventListener('click', () => toggleCol(button, col));
    button.addEventListener('dragstart', event => event.dataTransfer.setData('text/plain', col.key));
    button.addEventListener('dragover', event => event.preventDefault());
    button.addEventListener('drop', event => {
      event.preventDefault();
      moveColumn(event.dataTransfer.getData('text/plain'), toggleCols.indexOf(col));
    });
    button.addEventListener('keydown', event => {
      if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      moveColumn(col.key, toggleCols.indexOf(col) + (event.key === 'ArrowLeft' ? -1 : 1));
    });

    bar.appendChild(button);
    if (col.key === focusKey) button.focus();
  });
}

function moveColumn(key, target) {
  const source = toggleCols.findIndex(col => col.key === key);
  if (source < 0 || target < 0 || target >= toggleCols.length || source === target) return;
  const [moved] = toggleCols.splice(source, 1);
  toggleCols.splice(target, 0, moved);
  rebuildColOrder();
  initColToggleBar(key);
  render();
}

function toggleCol(button, col) {
  const index = colOrder.findIndex(item => item.key === col.key);
  if (index >= 0) {
    if (colOrder.filter(item => !item.always).length <= 1) return;
    colOrder.splice(index, 1);
  } else {
    colOrder.push(col);
    rebuildColOrder();
  }
  button.setAttribute('aria-pressed', index < 0);
  render();
}

function rebuildColOrder() {
  const enabledKeys = new Set(colOrder.map(col => col.key));
  colOrder = [...COL_DEFS.filter(col => col.always), ...toggleCols.filter(col => enabledKeys.has(col.key))];
}

function applyFilter(){
  const q   = document.getElementById('mktSearch').value.toLowerCase().trim();
  const dir = document.getElementById('mktDir').value;
  const symbols = activeSymbols();
  filteredStocks = allStocks.filter(s=>{
    if(symbols && !symbols.has(s.ts_code)) return false;
    if(q && !s.ts_code.toLowerCase().includes(q) && !(s.name||'').toLowerCase().includes(q)) return false;
    if(dir==='up'   && !(s.pct_chg>0))  return false;
    if(dir==='down' && !(s.pct_chg<0))  return false;
    if(dir==='flat' && s.pct_chg!==0)   return false;
    return true;
  });
  doSort(); updateStats(); curPage=1; render();
}

function doSort(){
  filteredStocks.sort((a,b)=>{
    const av=a[sortKey], bv=b[sortKey];
    if(av==null&&bv==null) return 0;
    if(av==null) return 1; if(bv==null) return -1;
    if(av === bv) return 0;
    return sortAsc?(av>bv?1:-1):(av<bv?1:-1);
  });
}

function setSort(key){
  if(sortKey===key) sortAsc=!sortAsc; else{sortKey=key;sortAsc=false;}
  doSort(); curPage=1; render();
}

function updateStats(){
  const up  = filteredStocks.filter(s=>s.pct_chg>0).length;
  const dn  = filteredStocks.filter(s=>s.pct_chg<0).length;
  const fl  = filteredStocks.filter(s=>s.pct_chg===0).length;
  const avg = filteredStocks.length
    ? filteredStocks.reduce((a,s)=>a+(s.pct_chg||0),0)/filteredStocks.length : 0;
  const amt = filteredStocks.reduce((a,s)=>a+(s.amount||0),0);

  document.getElementById('sTot').textContent = filteredStocks.length;
  document.getElementById('sUp').textContent  = up;
  document.getElementById('sDn').textContent  = dn;
  document.getElementById('sFl').textContent  = fl;
  const avgEl = document.getElementById('sAvg');
  avgEl.textContent = filteredStocks.length ? fmtPct(avg) : '—';
  avgEl.className = clr(avg);
  document.getElementById('sAmt').textContent = fmtBig(amt/100000000);
}

function openMarketSymbol(symbol) {
  const group = stockGroups.find(item => item.id === activeGroupId);
  const method = activeIndexGroup() ? (group?.market === 'usstocks' ? 'openUSIndex' : 'openIndex')
    : ({etfs: 'openETF', afuture: 'openFuture', usstocks: 'openUSStock'}[group?.market] || 'openStock');
  window.ASTOCKSChartCard?.[method](symbol);
}

function render() {
  const total = Math.max(1, Math.ceil(filteredStocks.length / pageSize));
  curPage = Math.min(curPage, total);
  const rows = filteredStocks.slice((curPage - 1) * pageSize, curPage * pageSize);

  const head = document.getElementById('mktThead');
  head.innerHTML = `<tr>${colOrder.map(col => {
    const quote = volumeColumns.has(col.key) ? 'volume' : col.key;
    const sorted = sortKey === col.key;
    const direction = sortAsc ? 'ascending' : 'descending';
    return `<th scope="col" data-quote="${quote}" class="${col.sticky || ''}" ${sorted ? `aria-sort="${direction}"` : ''}>
      <button type="button" class="link-button" data-sort="${col.key}">${col.label}${sorted ? ` <span aria-hidden="true">${sortAsc ? '↑' : '↓'}</span>` : ''}</button>
    </th>`;
  }).join('')}</tr>`;

  const empty = {loading: '正在加载行情…', error: '无法加载行情，可点击「刷新」重试。',
    ready: allStocks.length ? '当前筛选条件下暂无数据。' : '当前分组暂无行情。'};
  document.getElementById('mktTbody').innerHTML = rows.length ? rows.map(row => `<tr>
    ${colOrder.map(col => {
      const value = row[col.key];
      if (col.key === 'ts_code') {
        return `<th scope="row" class="market-code"><button type="button" class="link-button" data-symbol="${escapeHtml(value)}">${escapeHtml(col.fmt(value))}</button></th>`;
      }
      const className = col.key === 'name' ? 'mkt-cell-name' : `numeric ${col.colorFn(value, row)}`;
      const quote = volumeColumns.has(col.key) ? 'volume' : col.key;
      return `<td data-quote="${quote}" class="${className}">${escapeHtml(col.fmt(value))}</td>`;
    }).join('')}</tr>`).join('') : `<tr><td colspan="${colOrder.length}">${empty[snapshotState]}</td></tr>`;

  document.getElementById('marketTableScroll').scrollTo({top: 0, behavior: 'instant'});

  document.getElementById('mktExport').disabled = !rows.length;
  document.getElementById('mktPg').hidden = !rows.length;
  document.getElementById('pgCur').textContent = curPage;
  document.getElementById('pgTot').textContent = total;
  document.getElementById('pgTotal').textContent = `共 ${filteredStocks.length} 条`;
  document.getElementById('pgPrev').disabled = curPage <= 1;
  document.getElementById('pgNext').disabled = curPage >= total;
}

function changePage(delta) {
  curPage += delta;
  resetScrollRegion(document.getElementById('marketTableScroll'));
  render();
}

function exportCSV(){
  if(!filteredStocks.length) return;
  const header = colOrder.map(c=>c.label).join(',');
  const rows   = filteredStocks.map(s=>
    colOrder.map(c=>{ const v=s[c.key]; return v!=null?String(v):''; }).join(',')
  );
  const blob = new Blob(['\uFEFF'+[header,...rows].join('\n')],{type:'text/csv;charset=utf-8'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `A股大盘_${curDate}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 0);
}

const downloadModal = document.getElementById('downloadModal');
const updateButton = document.getElementById('btnUpdate');
const downloadButton = document.getElementById('btnQuickDownload');
const drawer = document.getElementById('updateDrawer');
const updateLog = document.getElementById('updateLog');
const openUpdateLog = document.getElementById('openUpdateLog');
let watchlists = [];
let runningDataJob = false;

function openDownloadModal() {
  const now = new Date();
  const localDate = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => index ? String(part).padStart(2, '0') : part).join('-');
  document.getElementById('downloadStart').value ||= localDate(new Date(now.getFullYear(), 0, 1));
  document.getElementById('downloadEnd').value ||= localDate(now);
  document.getElementById('downloadError').hidden = true;
  downloadModal.showModal();
  document.getElementById('downloadAsset').focus();
  toggleDownloadSource();
}

async function loadDownloadWatchlists() {
  const select = document.getElementById('downloadWatch');
  const selectedId = select.value;
  select.disabled = true;
  select.replaceChildren(new Option('正在读取自选标的…', ''));
  try {
    const response = await fetch('/watchlists', {cache: 'no-store'});
    const payload = await response.json();
    if (!response.ok || !payload.success) throw new Error(payload.error || '读取失败');
    watchlists = payload.watchlists || [];
    select.replaceChildren(...watchlists.map(item => new Option(`${item.name}（${item.symbols.length}）`, item.id)));
    if (!watchlists.length) select.append(new Option('暂无自选标的', ''));
    if (watchlists.some(item => item.id === selectedId)) select.value = selectedId;
    select.disabled = !watchlists.length;
  } catch (error) {
    watchlists = [];
    select.replaceChildren(new Option('自选标的读取失败', ''));
  }
}

function toggleDownloadSource() {
  const manual = document.getElementById('downloadSource').value === 'manual';
  document.getElementById('downloadWatchField').hidden = manual;
  document.getElementById('downloadManualField').hidden = !manual;
  document.getElementById('downloadSymbols').required = manual;
  document.getElementById('downloadError').hidden = true;
  if (!manual) loadDownloadWatchlists();
}

function submitDownload(event) {
  event.preventDefault();
  const source = document.getElementById('downloadSource').value;
  const symbols = source === 'watchlist'
    ? watchlists.find(item => item.id === document.getElementById('downloadWatch').value)?.symbols ?? []
    : [...new Set(document.getElementById('downloadSymbols').value.toUpperCase().split(/[\s,，;；]+/).filter(Boolean))];
  const start = document.getElementById('downloadStart').value;
  const end = document.getElementById('downloadEnd').value;
  const message = !symbols.length ? '请选择自选标的或输入标的代码。'
    : start > end ? '结束日期应在开始日期当天或之后。' : '';
  if (message) {
    const error = document.getElementById('downloadError');
    error.textContent = message;
    error.hidden = false;
    return;
  }

  downloadModal.close();
  runDataJob('/quick-download-data', {
    asset_type: document.getElementById('downloadAsset').value,
    symbols,
    start_date: start,
    end_date: end,
  }, '快速下载');
}

function appendLog(message, kind = '') {
  const entry = document.createElement('div');
  entry.className = kind;
  entry.textContent = message;
  updateLog.appendChild(entry);
  updateLog.scrollTop = updateLog.scrollHeight;
}

function showUpdateLog() {
  openUpdateLog.hidden = true;
  drawer.hidden = false;
  drawer.scrollIntoView({block: 'nearest'});
  updateLog.focus({preventScroll: true});
}

async function runDataJob(url, payload, name) {
  if (runningDataJob) return;
  runningDataJob = true;
  updateButton.disabled = downloadButton.disabled = true;
  updateLog.replaceChildren();
  showUpdateLog();
  appendLog(`正在启动${name}…`);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${response.status}`);
    }
    if (!response.body) throw new Error('当前浏览器无法读取任务日志');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let failed = false;
    let completed = false;
    function handleLine(line) {
      if (!line.startsWith('data:')) return;
      const text = line.slice(5).trim();
      if (text === '[DONE]') {
        completed = true;
        return;
      }
      const entry = JSON.parse(text);
      if (entry.type === 'error') failed = true;
      const message = entry.message || entry.line;
      if (message) appendLog(message, {error: 'error', stderr: 'error', success: 'success'}[entry.type] || '');
    }
    while (true) {
      const {value, done} = await reader.read();
      buffer += decoder.decode(value, {stream: !done});
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach(handleLine);
      if (done) break;
    }
    if (buffer) handleLine(buffer);
    if (!completed) throw new Error('任务日志提前结束');
    appendLog(failed ? `${name}发生错误，请查看日志。` : `${name}已结束，可刷新行情。`, failed ? 'error' : 'success');
  } catch (error) {
    appendLog(`${name}失败：${error.message}`, 'error');
  } finally {
    runningDataJob = false;
    updateButton.disabled = downloadButton.disabled = false;
  }
}

document.getElementById('stockGroupSelect').addEventListener('change', event => {
  activeGroupId = event.target.value;
  loadSelectedSnapshot();
});
document.getElementById('mktThead').addEventListener('click', event => {
  const button = event.target.closest('[data-sort]');
  if (!button) return;
  const key = button.dataset.sort;
  setSort(key);
  document.querySelector(`[data-sort="${key}"]`)?.focus({preventScroll: true});
});
document.getElementById('mktTbody').addEventListener('click', event => {
  const button = event.target.closest('[data-symbol]');
  if (button) openMarketSymbol(button.dataset.symbol);
});
document.getElementById('mktSearch').addEventListener('input', applyFilter);
document.getElementById('mktDir').addEventListener('change', applyFilter);
document.getElementById('mktDate').addEventListener('change', event => loadSelectedSnapshot(event.target.value));
document.getElementById('mktRefresh').addEventListener('click', loadData);
document.getElementById('mktExport').addEventListener('click', exportCSV);
document.getElementById('pgPrev').addEventListener('click', () => changePage(-1));
document.getElementById('pgNext').addEventListener('click', () => changePage(1));
document.getElementById('pgSz').addEventListener('change', event => {
  pageSize = Number(event.target.value);
  curPage = 1;
  resetScrollRegion(document.getElementById('marketTableScroll'));
  render();
});
updateButton.addEventListener('click', () => runDataJob('/update-astocks', {start_date: '20250101'}, '全局数据更新'));
downloadButton.addEventListener('click', openDownloadModal);
openUpdateLog.addEventListener('click', showUpdateLog);
document.getElementById('closeUpdateLog').addEventListener('click', () => {
  drawer.hidden = true;
  openUpdateLog.hidden = false;
  openUpdateLog.focus();
});
document.getElementById('downloadSource').addEventListener('change', toggleDownloadSource);
document.getElementById('downloadForm').addEventListener('submit', submitDownload);
downloadModal.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => downloadModal.close()));

initColToggleBar();
loadData();
