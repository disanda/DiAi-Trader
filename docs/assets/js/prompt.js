const READONLY_TABS = new Set(['system_trading', 'system_prediction']);
const $ = id => document.getElementById(id);

let currentTab = 'strategy';
let prompts = [];
let selectedIdx = null;
let isDirty = false;
let requestVersion = 0;
let saving = false;

const tabButtons = [...document.querySelectorAll('.tab-btn')];
const newButton = document.querySelector('.btn-new');
const saveButton = document.querySelector('.btn-primary');
const deleteButton = document.querySelector('.btn-danger');

tabButtons.forEach(button => button.addEventListener('click', () => switchTab(button.dataset.tab)));
newButton.addEventListener('click', newPrompt);
saveButton.addEventListener('click', savePrompt);
deleteButton.addEventListener('click', deletePrompt);
$('promptList').addEventListener('click', event => {
    const button = event.target.closest('[data-index]');
    if (button) selectPrompt(Number(button.dataset.index));
});
['editTitle', 'editContent'].forEach(id => $(id).addEventListener('input', () => { isDirty = true; }));

function switchTab(tab) {
    if (tab === currentTab || saving || !confirmDiscard()) return;
    currentTab = tab;
    tabButtons.forEach(button => button.setAttribute('aria-pressed', button.dataset.tab === tab));
    loadPrompts();
}

async function loadPrompts() {
    const version = ++requestVersion;
    const readonly = READONLY_TABS.has(currentTab);
    $('promptListHeading').textContent = readonly ? '系统提示词' : '自定义提示词';
    $('editorHeading').textContent = readonly ? '提示词预览' : '提示词编辑';
    newButton.hidden = readonly;
    newButton.disabled = true;
    $('promptList').replaceChildren();
    setListStatus('正在加载提示词…');
    showEditor(null);

    try {
        const response = await fetch(`/load-prompts?type=${currentTab}`, { cache: 'no-store' });
        const data = await response.json();
        if (version !== requestVersion) return;
        if (!response.ok || !data.success) throw new Error(data.error || '加载失败');
        prompts = Array.isArray(data.prompts) ? data.prompts : [];
        renderList();
        newButton.disabled = false;
        if (readonly && prompts.length === 1) selectPrompt(0);
    } catch (error) {
        if (version !== requestVersion) return;
        prompts = [];
        setListStatus(`无法读取提示词：${error.message}。刷新页面可重试。`, true);
    }
}

function setListStatus(message, error = false) {
    const status = $('promptListStatus');
    status.textContent = message;
    status.classList.toggle('error', error);
}

function renderList() {
    const list = $('promptList');
    const readonly = READONLY_TABS.has(currentTab);
    const fragment = document.createDocumentFragment();
    prompts.forEach((prompt, index) => {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'link-button';
        button.dataset.index = index;
        button.textContent = prompt.title || '未命名';
        button.setAttribute('aria-pressed', index === selectedIdx);
        button.setAttribute('aria-controls', 'editPanel');
        item.appendChild(button);
        fragment.appendChild(item);
    });
    list.replaceChildren(fragment);
    setListStatus(prompts.length ? '' : readonly ? '暂无系统提示词。' : '暂无提示词，可以新建一条。');
}

function selectPrompt(index) {
    if (index === selectedIdx || saving || !confirmDiscard()) return;
    showEditor(prompts[index], index);
    $('promptList').querySelectorAll('[data-index]').forEach(button => {
        button.setAttribute('aria-pressed', Number(button.dataset.index) === index);
    });
}

function showEditor(prompt, index = null) {
    selectedIdx = index;
    isDirty = false;
    const readonly = READONLY_TABS.has(currentTab);
    $('emptyState').hidden = Boolean(prompt);
    $('emptyState').textContent = readonly ? '选择系统提示词查看内容。' : '选择一条提示词，或新建提示词。';
    $('editorWrap').hidden = !prompt;
    if (!prompt) return;
    $('editTitle').value = prompt.title || '';
    $('editContent').value = prompt.content || '';
    $('editTitle').readOnly = readonly;
    $('editContent').readOnly = readonly;
    saveButton.hidden = readonly;
    deleteButton.hidden = readonly || index === null;
    setEditorStatus(readonly ? '系统提示词为只读。' : '可在「启动模拟」中选择使用此提示词。');
}

function newPrompt() {
    if (saving || !confirmDiscard()) return;
    $('promptList').querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
    showEditor({ title: '', content: '' });
    $('editTitle').focus();
}

async function savePrompt() {
    if (saving || READONLY_TABS.has(currentTab)) return;
    const title = $('editTitle').value.trim();
    if (!title) {
        setEditorStatus('请填写提示词标题。', true);
        $('editTitle').focus();
        return;
    }
    const index = selectedIdx ?? prompts.length;
    const updated = prompts.slice();
    updated[index] = { ...prompts[index], id: prompts[index]?.id ?? Date.now(), title, content: $('editContent').value };

    if (await persistPrompts(updated)) {
        prompts = updated;
        showEditor(prompts[index], index);
        renderList();
        setEditorStatus('已保存。');
        saveButton.focus();
    }
}

async function deletePrompt() {
    if (saving || selectedIdx === null || READONLY_TABS.has(currentTab)) return;
    const name = prompts[selectedIdx].title || '该提示词';
    if (!window.confirm(`确定要删除「${name}」吗？`)) return;
    const updated = prompts.filter((_, index) => index !== selectedIdx);

    if (await persistPrompts(updated)) {
        prompts = updated;
        showEditor(null);
        renderList();
        newButton.focus();
        $('toast').textContent = '已删除提示词。';
        setTimeout(() => { $('toast').textContent = ''; }, 4000);
    }
}

async function persistPrompts(updated) {
    setSaving(true);
    setEditorStatus('正在保存…');
    try {
        const response = await fetch('/save-prompt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: currentTab, prompts: updated }),
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || '保存失败');
        return true;
    } catch (error) {
        setEditorStatus(`保存失败：${error.message}`, true);
        return false;
    } finally {
        setSaving(false);
    }
}

function setSaving(active) {
    saving = active;
    [...tabButtons, newButton, saveButton, deleteButton, ...$('promptList').querySelectorAll('button')]
        .forEach(button => { button.disabled = active; });
    $('editTitle').readOnly = active;
    $('editContent').readOnly = active;
}

function setEditorStatus(message, error = false) {
    $('metaStatus').textContent = message;
    $('metaStatus').classList.toggle('error', error);
}

function confirmDiscard() {
    return !isDirty || window.confirm('有未保存的改动，确定要放弃吗？');
}

loadPrompts();
