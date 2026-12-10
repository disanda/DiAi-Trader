const $ = id => document.getElementById(id);
const directions = {up: '上涨', down: '下跌', flat: '平收'};
const candles = {strong_up: '强涨', up: '上涨', down: '下跌', strong_down: '强跌', flat: '平收'};
const wideLayout = matchMedia('(min-width: 1000px) and (min-height: 520px)');
const priceFormat = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 4});
const priceFields = ['open', 'high', 'low', 'close'];

const state = {
    models: new Map(), leaderboard: [], periods: {}, period: 'all',
    model: '', symbol: 'all', date: 'latest', recordKey: null, visible: [],
};

const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
}[char]));
const dateText = value => {
    const day = String(value ?? '');
    return /^\d{8}$/.test(day) ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}` : day || '—';
};
const percent = (value, digits = 0) => Number.isFinite(value) ? `${value.toFixed(digits)}%` : '—';
const changeText = value => Number.isFinite(value) ? `${value > 0 ? '+' : ''}${percent(value, 2)}` : '';
const confidence = prediction => prediction.confidence ?? prediction.confidence_probability * 100;
const directionClass = value => value === 'up' ? 'rise' : value === 'down' ? 'fall' : '';
const directionText = value => Object.hasOwn(directions, value) ? directions[value] : '—';

function symbolText(record) {
    return record.name && record.name !== record.ts_code ? `${record.name}（${record.ts_code}）` : record.ts_code;
}

function collectModels(batches, leaderboard) {
    const models = new Map(leaderboard.map(agent => [String(agent.agent_id), {
        id: String(agent.agent_id), name: agent.agent_name, records: [],
    }]));
    for (const batch of batches) {
        const id = String(batch.agent_id);
        const model = models.get(id) || {id, name: batch.agent_name || id, records: []};
        models.set(id, model);
        const date = String(batch.prediction_date ?? '');
        for (const item of batch.predictions || []) {
            if (!item.prediction || item.error || typeof item.ts_code !== 'string') continue;
            const asset = item.asset_type || batch.asset_type || 'index';
            model.records.push({
                ...item, date, modelName: model.name,
                symbolKey: `${asset}:${item.ts_code}`,
                key: JSON.stringify([date, asset, item.ts_code]),
                lookbackDays: batch.lookback_days,
            });
        }
    }
    for (const model of models.values()) {
        model.records.sort((a, b) => b.date.localeCompare(a.date) || a.ts_code.localeCompare(b.ts_code));
    }
    return models;
}

async function loadCompetition() {
    const refresh = $('pcRefresh');
    const status = $('pcMeta');
    refresh.disabled = true;
    status.classList.remove('error');
    status.textContent = '正在读取预测和验证结果…';
    try {
        const response = await fetch('/predict-results', {cache: 'no-store'});
        const payload = await response.json();
        if (!response.ok || !payload.success) throw new Error(payload.error || `HTTP ${response.status}`);
        state.leaderboard = payload.leaderboard || [];
        state.periods = payload.periods || {};
        state.models = collectModels(payload.data || [], state.leaderboard);
        const verified = state.leaderboard.reduce((total, item) => total + item.verified_predictions, 0);
        status.textContent = state.models.size ? `${state.models.size} 个模型 · ${verified} 条已验证` : '暂无预测结果。';
        renderModelOptions();
        renderRanking();
        renderFilters();
        renderOverview();
    } catch (error) {
        status.textContent = `读取结果失败 · ${error.message}`;
        status.classList.add('error');
        if (!state.models.size) {
            $('pcRankingRows').innerHTML = '<tr><td colspan="5">点击「刷新结果」重试。</td></tr>';
            $('pcOverviewRows').innerHTML = '<tr><td colspan="5">暂无可显示的预测。</td></tr>';
            $('pcDetail').textContent = '暂无预测详情。';
        }
    } finally {
        refresh.disabled = false;
    }
}

function renderModelOptions() {
    const models = [...state.models.values()];
    if (!state.models.has(state.model)) {
        state.model = models.find(model => model.records.length)?.id || models[0]?.id || '';
    }
    const select = $('pcModel');
    select.replaceChildren(...(models.length
        ? models.map(model => new Option(model.name, model.id))
        : [new Option('暂无模型', '')]));
    select.value = state.model;
    select.disabled = !models.length;
}

function renderRanking() {
    const period = state.periods[state.period];
    const rows = state.period === 'all' ? state.leaderboard : period?.leaderboard || [];
    const dates = period?.dates || [];
    let note = '按方向准确率排序';
    if (state.period !== 'all') {
        note = dates.length
            ? `${dates.length > 1 ? dateText(dates.at(-1)) + ' 至 ' : ''}${dateText(dates[0])} · ${dates.length} 个交易日`
            : '暂无已验证预测日';
    }
    $('pcPeriodNote').textContent = rows.length || state.period !== 'all' ? note : '';
    $('pcPeriods').querySelectorAll('[data-period]').forEach(button => {
        button.setAttribute('aria-pressed', button.dataset.period === state.period);
    });
    $('pcRankingRows').innerHTML = rows.length ? rows.map((item, index) => `
        <tr>
            <th scope="row"><span class="rank-badge" data-rank="${index + 1}">${index + 1}</span> <button type="button" class="link-button" data-agent="${escapeHtml(item.agent_id)}"
                aria-pressed="${String(item.agent_id) === state.model}" aria-controls="pcOverview">${escapeHtml(item.agent_name)}</button></th>
            <td class="numeric">${escapeHtml(item.verified_predictions)}</td>
            <td class="numeric">${escapeHtml(item.direction_correct)}</td>
            <td class="numeric">${percent(item.direction_accuracy, 1)}</td>
            <td class="numeric">${percent(item.candle_accuracy, 1)}</td>
        </tr>`).join('') : '<tr><td colspan="5">暂无排名数据。</td></tr>';
    $('pcLeaderboard').scrollTop = 0;
}

function renderFilters() {
    const records = state.models.get(state.model)?.records || [];
    const symbols = new Map(records.map(record => [record.symbolKey, symbolText(record)]));
    const dates = [...new Set(records.map(record => record.date))];
    if (state.symbol !== 'all' && !symbols.has(state.symbol)) state.symbol = 'all';
    if (state.date !== 'all' && !dates.includes(state.date)) state.date = 'latest';

    const symbol = $('pcSymbol');
    symbol.replaceChildren(new Option('全部标的', 'all'),
        ...[...symbols].sort((a, b) => a[0].localeCompare(b[0])).map(([key, text]) => new Option(text, key)));
    symbol.value = state.symbol;
    symbol.disabled = !symbols.size;

    const date = $('pcDateSelect');
    date.replaceChildren(new Option('最新预测日', 'latest'), new Option('全部日期', 'all'),
        ...dates.map(day => new Option(dateText(day), day)));
    date.value = state.date;
    date.disabled = !dates.length;
}

function chooseModel(id) {
    if (!state.models.has(id)) return;
    state.model = id;
    $('pcModel').value = id;
    $('pcRankingRows').querySelectorAll('[data-agent]').forEach(button => {
        button.setAttribute('aria-pressed', button.dataset.agent === id);
    });
    renderFilters();
    renderOverview();
}

function renderOverview() {
    const records = state.models.get(state.model)?.records || [];
    const matching = records.filter(record => state.symbol === 'all' || record.symbolKey === state.symbol);
    const date = state.date === 'latest' ? matching[0]?.date : state.date;
    state.visible = state.date === 'all' ? matching : matching.filter(record => record.date === date);
    const selected = state.visible.find(record => record.key === state.recordKey) || state.visible[0];
    $('pcOverviewCount').textContent = state.models.size ? `${state.visible.length} 条预测` : '';
    $('pcOverviewRows').innerHTML = state.visible.length ? state.visible.map((record, index) => `
        <tr>
            <th scope="row"><button type="button" class="link-button" data-prediction="${index}"
                aria-pressed="${record === selected}" aria-controls="pcDetail">${escapeHtml(record.name || record.ts_code)}</button>
                ${record.name && record.name !== record.ts_code ? `<small>${escapeHtml(record.ts_code)}</small>` : ''}</th>
            <td>${escapeHtml(dateText(record.date))}</td>
            <td class="${directionClass(record.prediction.direction)}">${directionText(record.prediction.direction)}</td>
            <td class="numeric">${percent(confidence(record.prediction))}</td>
            <td>${overviewActual(record)}</td>
        </tr>`).join('') : '<tr><td colspan="5">当前筛选没有预测。</td></tr>';
    $('pcOverview').scrollTop = 0;
    renderDetail(selected);
}

function overviewActual(record) {
    if (!record.actual) return '待验证';
    const direction = record.actual.direction;
    const correct = record.verification?.direction_correct;
    return `<span class="${directionClass(direction)}">${directionText(direction)}</span>`
        + (typeof correct === 'boolean' ? `<small>${correct ? '判对' : '判错'}</small>` : '');
}

function trend(value) {
    const direction = directionText(value.direction);
    const candle = Object.hasOwn(candles, value.candle_class) ? candles[value.candle_class] : '';
    return [direction, candle !== direction ? candle : ''].filter(Boolean).join(' · ');
}

function priceTable(prediction, actual) {
    const prices = [prediction, actual].map(item => priceFields.map(key => item?.[key] ?? item?.[`predicted_${key}`]));
    if (!prices.some(series => series.some(Number.isFinite))) return '';
    const row = (label, values) => `<tr><th scope="row">${label}</th>${values
        .map((value, index) => `<td class="numeric" data-quote="${priceFields[index]}">${Number.isFinite(value) ? priceFormat.format(value) : '—'}</td>`).join('')}</tr>`;
    return `<div class="table-scroll pc-prices"><table>
        <caption>预测与实际 OHLC</caption>
        <thead><tr><th scope="col">日线</th><th scope="col" class="numeric" data-quote="open">开盘</th><th scope="col" class="numeric" data-quote="high">最高</th>
            <th scope="col" class="numeric" data-quote="low">最低</th><th scope="col" class="numeric" data-quote="close">收盘</th></tr></thead>
        <tbody>${row('预测', prices[0])}${row('实际', prices[1])}</tbody>
    </table></div>`;
}

function reportSection(title, content) {
    return content ? `<section class="pc-report-section"><h4>${title}</h4>${content}</section>` : '';
}

function reportContent(record) {
    const report = record.report || {};
    const previous = record.previous_verified_prediction;
    const previousLine = previous?.actual
        ? `<p class="status">${escapeHtml(dateText(previous.prediction_date))} · 预测${directionText(previous.prediction)} · 实际${directionText(previous.actual.direction)}</p>`
        : '';
    const viewpoints = Array.isArray(report.viewpoints) && report.viewpoints.length
        ? `<ul>${report.viewpoints.map(point => `<li>${escapeHtml(point)}</li>`).join('')}</ul>` : '';
    const paragraph = text => text ? `<p>${escapeHtml(text)}</p>` : '';
    return [
        reportSection('上一轮复盘', previousLine + paragraph(report.reflection)),
        reportSection('市场形势', paragraph(report.situation || record.prediction.market_analysis)),
        reportSection('预测依据', paragraph(report.thinking || record.prediction.rationale)),
        reportSection('五条观点', viewpoints),
        reportSection('方向判断', paragraph(report.direction_note)),
    ].join('');
}

function renderDetail(record) {
    state.recordKey = record?.key ?? null;
    const host = $('pcDetail');
    if (!record) {
        host.textContent = '当前筛选没有可查看的预测。';
        return;
    }
    const {prediction, actual, verification} = record;
    const sessions = record.data_quality?.selected_count ?? record.lookback?.length ?? record.lookbackDays;
    const change = changeText(prediction.expected_pct_change);
    const actualChange = changeText(actual?.pct_chg);
    const report = reportContent(record);
    host.innerHTML = `<article id="pcPredictionDetail">
        <header><h3>${escapeHtml(symbolText(record))}</h3>
            <p class="status">${escapeHtml(record.modelName)} · ${escapeHtml(dateText(record.date))}</p></header>
        <dl class="pc-detail-metrics">
            <div><dt>预测走势</dt><dd><span class="${directionClass(prediction.direction)}">${trend(prediction)}${change ? ' · ' + change : ''}</span>
                <small>置信度 ${percent(confidence(prediction))}</small></dd></div>
            <div><dt>实际走势</dt><dd>${actual
                ? `<span class="${directionClass(actual.direction)}">${trend(actual)}${actualChange ? ' · ' + actualChange : ''}</span>` : '待验证'}</dd></div>
            <div><dt>数据截止</dt><dd>${escapeHtml(dateText(record.as_of_date))}${Number.isFinite(sessions) ? ` · ${sessions} 个交易日` : ''}</dd></div>
            <div><dt>结果验证</dt><dd>${verification
                ? `方向${verification.direction_correct ? '正确' : '错误'} · 四分类${verification.candle_correct ? '正确' : '错误'}` : '待验证'}</dd></div>
        </dl>
        ${priceTable(prediction, actual)}
        ${report || '<p class="status pc-report-section">这条预测暂无报告。</p>'}
    </article>`;
    host.scrollTop = 0;
}

$('pcRefresh').addEventListener('click', loadCompetition);
$('pcPeriods').addEventListener('click', event => {
    const button = event.target.closest('[data-period]');
    if (!button) return;
    state.period = button.dataset.period;
    renderRanking();
});
$('pcRankingRows').addEventListener('click', event => {
    const button = event.target.closest('[data-agent]');
    if (button) chooseModel(button.dataset.agent);
});
$('pcModel').addEventListener('change', event => chooseModel(event.target.value));
$('pcSymbol').addEventListener('change', event => {
    state.symbol = event.target.value;
    renderOverview();
});
$('pcDateSelect').addEventListener('change', event => {
    state.date = event.target.value;
    renderOverview();
});
$('pcOverviewRows').addEventListener('click', event => {
    const button = event.target.closest('[data-prediction]');
    if (!button) return;
    $('pcOverviewRows').querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    renderDetail(state.visible[Number(button.dataset.prediction)]);
    if (!wideLayout.matches) {
        $('pcWorkspace').dataset.view = 'detail';
        $('pcDetailHeading').focus({preventScroll: true});
    }
});
$('pcBack').addEventListener('click', () => {
    $('pcWorkspace').dataset.view = 'browse';
    const target = $('pcOverviewRows').querySelector('[aria-pressed="true"]') || $('pcModel');
    target.focus({preventScroll: true});
});

loadCompetition();
