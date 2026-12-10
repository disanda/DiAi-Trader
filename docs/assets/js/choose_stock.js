const state = { watchlists: [], selectedId: null, symbolPage: 1, symbolQuery: '' };

const $ = id => document.getElementById(id);
const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
const parseSymbols = value => [...new Set(String(value || '').split(/[\s,，;；]+/).map(item => item.trim().toUpperCase()).filter(Boolean))];
const typeLabel = type => ({future:'期货', etf:'ETF', index:'指数', stock:'A股', usstock:'美股', unknown:'未知'}[type] || type || '未知');
const formatTime = value => value ? String(value).replace('T', ' ') : '—';

let toastTimer;
function showToast(message, kind = 'success') {
  const toast = $('toast');
  toast.textContent = message;
  toast.className = `toast ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.textContent = ''; }, 4000);
}

async function loadWatchlists(preferredId) {
  const status = $('subjectMeta');
  status.classList.remove('error');
  try {
    const response = await fetch('/watchlists', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok || !payload.success) throw new Error(payload.error || '读取失败');
    state.watchlists = payload.watchlists || [];
    const id = preferredId ?? state.selectedId;
    state.selectedId = state.watchlists.find(item => item.id === id)?.id ?? state.watchlists[0]?.id ?? null;
    render();
    return true;
  } catch (error) {
    status.classList.add('error');
    status.textContent = `无法读取自选标的：${error.message}`;
    if (!state.watchlists.length) $('groupList').textContent = '刷新页面可重试。';
    return false;
  }
}

function render() {
  const totalSymbols = new Set(state.watchlists.flatMap(item => item.symbols)).size;
  $('subjectMeta').textContent = `${state.watchlists.length} 个列表，${totalSymbols} 个不重复代码`;
  const groupList = $('groupList');
  groupList.innerHTML = state.watchlists.length ? `
    <ul class="subject-group-list">${state.watchlists.map(item => `
      <li><button type="button" class="link-button subject-group" data-group="${escapeHtml(item.id)}"
          aria-pressed="${item.id === state.selectedId}" aria-controls="subjectDetail">
        ${escapeHtml(item.name)}（${item.symbols.length}）
      </button></li>`).join('')}</ul>` : '<p>还没有自选列表。</p>';
  renderDetail();
}

function renderDetail() {
  const item = state.watchlists.find(entry => entry.id === state.selectedId);
  if (!item) {
    $('subjectDetail').innerHTML = '<p>新建自选后可在此查看代码清单。</p>';
    return;
  }
  const counts = {};
  item.symbols.forEach(symbol => {
    const type = item.asset_types?.[symbol] || 'unknown';
    counts[type] = (counts[type] || 0) + 1;
  });
  const typeSummary = Object.entries(counts).map(([type, count]) => escapeHtml(typeLabel(type)) + ' ' + count).join('，');
  $('subjectDetail').innerHTML = `
    <header class="section-bar">
      <h2>${escapeHtml(item.name)}</h2>
      <div class="toolbar">
        <button type="button" id="btnEditGroup">编辑</button>
        <button type="button" class="danger" id="btnDeleteGroup">删除</button>
      </div>
    </header>
    <p><code>configs/trading/watchlists/${escapeHtml(item.id)}.json</code></p>
    <dl class="metrics">
      <div><dt>代码分类</dt><dd>${typeSummary || '—'}</dd></div>
      <div><dt>创建时间</dt><dd>${escapeHtml(formatTime(item.created_at))}</dd></div>
      <div><dt>最近编辑</dt><dd>${escapeHtml(formatTime(item.updated_at))}</dd></div>
    </dl>
    <div class="section-bar">
      <h3>代码清单</h3>
      <input id="symbolSearch" type="search" aria-label="筛选代码" placeholder="筛选代码" value="${escapeHtml(state.symbolQuery)}">
    </div>
    <div class="table-scroll table-viewport pane-content" id="symbolTableScroll" role="region" aria-label="自选标的代码清单" tabindex="0">
      <table id="symbolList">
        <thead><tr><th scope="col">代码</th><th scope="col">类型</th></tr></thead>
        <tbody id="symbolRows"></tbody>
      </table>
    </div>
    <div class="toolbar pagination" id="symbolPager"></div>`;
  renderSymbols(item);
  $('btnEditGroup').addEventListener('click', () => openGroupModal(item));
  $('btnDeleteGroup').addEventListener('click', event => deleteGroup(item, event.currentTarget));
  $('symbolSearch').addEventListener('input', event => {
    state.symbolQuery = event.target.value;
    state.symbolPage = 1;
    renderSymbols(item);
  });
}

function renderSymbols(item) {
  const query = state.symbolQuery.trim().toUpperCase();
  const symbols = item.symbols.filter(symbol => symbol.includes(query));
  const pageSize = 200;
  const pages = Math.max(1, Math.ceil(symbols.length / pageSize));
  state.symbolPage = Math.min(state.symbolPage, pages);
  const offset = (state.symbolPage - 1) * pageSize;
  const visible = symbols.slice(offset, offset + pageSize);
  $('symbolRows').innerHTML = visible.length ? visible.map(symbol => `
    <tr><th scope="row">${escapeHtml(symbol)}</th><td>${escapeHtml(typeLabel(item.asset_types?.[symbol]))}</td></tr>
  `).join('') : '<tr><td colspan="2">没有匹配的代码。</td></tr>';
  $('symbolPager').innerHTML = `
    <span role="status">${symbols.length ? `${offset + 1}–${offset + visible.length} / ${symbols.length}` : '0 个代码'}</span>
    <div class="toolbar" ${pages === 1 ? 'hidden' : ''}>
      <button type="button" data-page="-1" ${state.symbolPage === 1 ? 'disabled' : ''}>上一页</button>
      <span>${state.symbolPage} / ${pages}</span>
      <button type="button" data-page="1" ${state.symbolPage === pages ? 'disabled' : ''}>下一页</button>
    </div>`;
  $('symbolPager').querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => {
    state.symbolPage += Number(button.dataset.page);
    resetScrollRegion($('symbolTableScroll'));
    renderSymbols(item);
    const buttons = [...$('symbolPager').querySelectorAll('[data-page]:enabled')];
    (buttons.find(item => item.dataset.page === button.dataset.page) ?? buttons[0])?.focus({preventScroll: true});
  }));
  $('symbolTableScroll').scrollTo({top: 0, behavior: 'instant'});
}

function openGroupModal(item = null) {
  $('groupModalTitle').textContent = item ? '编辑自选' : '新建自选';
  $('groupKey').value = item?.id || '';
  $('groupKey').readOnly = Boolean(item);
  $('groupName').value = item?.name || '';
  $('groupSymbols').value = (item?.symbols || []).join('\n');
  $('groupFormHint').textContent = item ? '文件标识创建后固定，代码会自动去重并转为大写。'
    : '文件标识可使用字母、数字、点、短横线和下划线。代码可混合 A 股、ETF、指数和期货合约。';
  $('groupFormError').hidden = true;
  $('groupModal').showModal();
  $(item ? 'groupName' : 'groupKey').focus();
}

function showFormError(message) {
  const error = $('groupFormError');
  error.textContent = message;
  error.hidden = false;
}

function focusSelectedGroup() {
  const selected = $('groupList').querySelector('[aria-pressed="true"]');
  (selected ?? $('btnAddGroup')).focus();
}

async function saveGroup(event) {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('[type="submit"]');
  if (submit.disabled) return;
  const symbols = parseSymbols($('groupSymbols').value);
  if (!symbols.length) return showFormError('请至少填写一个代码。');
  const payload = { id: $('groupKey').value.trim(), name: $('groupName').value.trim(), symbols };
  $('groupFormError').hidden = true;
  submit.disabled = true;
  try {
    const response = await fetch('/watchlist', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || '保存失败');
    $('groupModal').close();
    state.symbolQuery = '';
    state.symbolPage = 1;
    if (await loadWatchlists(result.id)) focusSelectedGroup();
    showToast(`已保存 ${result.name}（${result.symbols.length} 个代码）`);
  } catch (error) {
    showFormError(error.message);
  } finally {
    submit.disabled = false;
  }
}

async function deleteGroup(item, button) {
  if (!window.confirm(`确定删除自选「${item.name}」吗？此操作不可恢复。`)) return;
  button.disabled = true;
  try {
    const response = await fetch(`/watchlist?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || '删除失败');
    state.symbolQuery = '';
    state.symbolPage = 1;
    if (await loadWatchlists()) focusSelectedGroup();
    showToast('已删除自选');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

$('groupList').addEventListener('click', event => {
  const button = event.target.closest('[data-group]');
  if (!button || button.dataset.group === state.selectedId) return;
  state.selectedId = button.dataset.group;
  state.symbolPage = 1;
  state.symbolQuery = '';
  $('groupList').querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
  button.setAttribute('aria-pressed', 'true');
  renderDetail();
});
$('btnAddGroup').addEventListener('click', () => openGroupModal());
$('groupForm').addEventListener('submit', saveGroup);
document.querySelectorAll('[data-close="groupModal"]').forEach(button => {
  button.addEventListener('click', () => $('groupModal').close());
});

loadWatchlists();
