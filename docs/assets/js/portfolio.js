const dataLoader = new DataLoader();
const marketSelect = document.getElementById('marketSelector');
const agentSelect = document.getElementById('agentSelect');
const status = document.getElementById('loadingOverlay');
const holdingsBody = document.getElementById('holdingsTableBody');
const allocationMessage = document.getElementById('allocationMessage');
const allocationContainer = document.getElementById('allocationChartContainer');
const journal = document.getElementById('tradingLog');
const journalContent = document.getElementById('tradingLogContent');

let agents = {};
let allocationChart;
let currentAgent = null;
let portfolioVersion = 0;
let journalRequest;

const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;'}[char]));
const numeric = value => value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
const currency = value => numeric(value) == null ? '—' : dataLoader.formatCurrency(Number(value));

function setStatus(message = '', error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
}

async function loadMarket() {
    const target = marketSelect.value;
    const selectedAgent = agentSelect.value;
    const refreshButton = document.getElementById('refreshSimulations');
    refreshButton.disabled = true;
    marketSelect.disabled = true;
    agentSelect.disabled = true;
    currentAgent = null;
    portfolioVersion++;
    setStatus('正在加载持仓数据…');
    updateMetrics();
    resetJournal('请选择一个智能体。');
    renderHoldings([], null, '正在加载持仓…');
    renderAllocation([], '正在加载持仓…');

    try {
        await dataLoader.initialize();
        await window.configLoader.refreshSimulationAccounts();
        if (!window.configLoader.populateMarketSelector(marketSelect, target)) {
            throw new Error('没有启用的市场配置');
        }
        dataLoader.setMarket(marketSelect.value);
        const market = dataLoader.getMarketConfig();
        const data = await dataLoader.loadAllAgentsData();
        agents = Object.fromEntries(Object.entries(data).filter(([name]) =>
            name !== market?.benchmark_display_name && name !== market?.benchmark_name && name !== 'SSE 50'));
        const names = Object.keys(agents);
        agentSelect.replaceChildren(...names.map(name => new Option(dataLoader.getAgentDisplayName(name), name)));
        if (!names.length) {
            agentSelect.append(new Option('暂无智能体', ''));
            renderHoldings([], null);
            renderAllocation([]);
            setStatus('当前市场暂无智能体持仓数据。');
            return;
        }
        if (names.includes(selectedAgent)) agentSelect.value = selectedAgent;
        agentSelect.disabled = false;
        await loadPortfolio(agentSelect.value);
    } catch (error) {
        agentSelect.replaceChildren(new Option('数据加载失败', ''));
        renderHoldings([], null, '无法读取持仓。');
        renderAllocation([], '无法读取持仓。');
        setStatus(`无法加载持仓数据：${error.message}。刷新页面可重试。`, true);
    } finally {
        refreshButton.disabled = false;
        marketSelect.disabled = !marketSelect.value;
    }
}

async function loadPortfolio(name) {
    currentAgent = name;
    const version = ++portfolioVersion;
    const data = agents[name];
    const holdings = dataLoader.getCurrentHoldings(name);
    updateMetrics(data, holdings);
    resetJournal('正在读取交易日志…');
    if (journal.open) loadJournal(name);
    setStatus('正在读取持仓明细…');
    renderHoldings([], null, '正在读取持仓明细…');
    renderAllocation([], '正在读取持仓明细…');

    try {
        const date = data.assetHistory.at(-1)?.date;
        const rows = (await Promise.all(Object.entries(holdings ?? {}).map(([symbol, holding]) =>
            dataLoader.valueHolding(symbol, holding, date)))).filter(Boolean);
        if (version !== portfolioVersion) return;
        const cash = numeric(holdings?.CASH);
        if (cash > 0) rows.push({symbol: '现金', value: cash});
        rows.sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
        renderHoldings(rows, data.currentValue);
        renderAllocation(rows.filter(row => !row.future));
        setStatus();
    } catch (error) {
        if (version !== portfolioVersion) return;
        renderHoldings([], null, '无法读取持仓明细。');
        renderAllocation([], '无法读取持仓明细。');
        setStatus(`无法读取持仓明细：${error.message}`, true);
    }
}

function updateMetrics(data, holdings) {
    document.getElementById('totalAsset').textContent = currency(data?.currentValue);
    const totalReturn = document.getElementById('totalReturn');
    const result = numeric(data?.return);
    totalReturn.textContent = result == null ? '—' : dataLoader.formatPercent(result);
    totalReturn.className = result > 0 ? 'positive' : result < 0 ? 'negative' : '';
    document.getElementById('cashPosition').textContent = currency(holdings?.CASH);
    const margin = Number(holdings?.$margin ?? 0);
    document.getElementById('frozenMargin').textContent = holdings ? currency(margin) : '—';
    document.getElementById('availableCash').textContent = holdings ? currency(Number(holdings.CASH) - margin) : '—';
    const trades = (data?.positions ?? []).filter(row => row.this_action?.symbol && row.this_action.amount > 0);
    document.getElementById('totalTrades').textContent = data ? trades.length : '—';
    document.getElementById('portfolioTrades').innerHTML = trades.slice(-10).reverse().map(row => {
        const trade = row.this_action;
        const action = {buy: '买入', sell: '卖出', futures_open: trade.side === 'short' ? '开空' : '开多',
            futures_close: trade.side === 'short' ? '平空' : '平多'}[trade.action] ?? trade.action;
        return `<li>${escapeHtml(row.date)} · ${escapeHtml(action)} ${escapeHtml(trade.symbol)} × ${escapeHtml(trade.amount)}
            ${trade.action.startsWith('futures_') ? '手' : '股'} · ${currency(trade.fill_price)}</li>`;
    }).join('') || '<li>暂无成交。</li>';
}

function renderHoldings(rows, total, message = '暂无持仓。') {
    holdingsBody.innerHTML = rows.length ? rows.map(row => {
        const label = escapeHtml(row.symbol);
        const name = row.name && row.name !== row.symbol ? `<br><small>${escapeHtml(row.name)}</small>` : '';
        const weight = !row.future && Number.isFinite(row.value) && total > 0 ? (row.value / total * 100).toFixed(2) + '%' : '—';
        return `<tr><th scope="row">${label}${name}</th>
            <td class="numeric">${row.future ? (row.quantity < 0 ? '空 ' : '多 ') + Math.abs(row.quantity) + ' 手' : escapeHtml(row.quantity ?? '—')}</td><td class="numeric">${currency(row.price)}</td>
            <td class="numeric">${currency(row.value)}</td><td class="numeric">${weight}</td></tr>`;
    }).join('') : `<tr><td colspan="5">${message}</td></tr>`;
}

function renderAllocation(rows, message = '当前持仓暂无可估值数据。') {
    allocationChart?.destroy();
    allocationChart = null;
    const valued = rows.filter(row => row.value > 0);
    const series = valued.slice(0, 10);
    const others = valued.slice(10).reduce((sum, row) => sum + row.value, 0);
    if (others > 0) series.push({symbol: '其他', value: others});

    allocationContainer.hidden = !series.length || !window.Chart;
    allocationMessage.hidden = !allocationContainer.hidden && valued.length === rows.length;
    allocationMessage.classList.toggle('error', Boolean(series.length && !window.Chart));
    allocationMessage.textContent = !series.length ? message : !window.Chart ? '图表组件加载失败，可刷新页面重试。'
        : '部分标的缺少行情。占比按可估值的持仓和现金计算。';
    if (allocationContainer.hidden) return;

    const total = series.reduce((sum, row) => sum + row.value, 0);
    const shares = series.map(row => row.value / total * 100);
    allocationContainer.style.setProperty('--allocation-rows', series.length);
    allocationChart = new Chart(document.getElementById('allocationChart'), {
        type: 'bar',
        data: {
            labels: series.map(row => row.symbol),
            datasets: [{
                data: shares,
                backgroundColor: series.map(row => ['现金', '其他'].includes(row.symbol) ? '#536882' : chartTheme.blue),
                borderRadius: 2,
                maxBarThickness: 17,
            }],
        },
        plugins: [{
            id: 'allocationLabels',
            afterDatasetsDraw(chart) {
                const {ctx} = chart;
                ctx.save();
                ctx.font = '600 12px system-ui, sans-serif';
                ctx.fillStyle = chartTheme.ink;
                ctx.textBaseline = 'middle';
                chart.getDatasetMeta(0).data.forEach(({x, y}, index) => {
                    const share = shares[index];
                    ctx.fillText(share < 0.1 ? '＜0.1%' : `${share.toFixed(1)}%`, x + 5, y);
                });
                ctx.restore();
            },
        }],
        options: {
            indexAxis: 'y',
            animation: false,
            maintainAspectRatio: false,
            layout: {padding: {top: 6, right: 48}},
            plugins: {
                legend: {display: false},
                tooltip: {
                    ...chartTheme.tooltip,
                    callbacks: {
                        label: item => `${currency(series[item.dataIndex].value)} · ${item.parsed.x.toFixed(2)}%`,
                    },
                },
            },
            scales: {
                x: {
                    beginAtZero: true,
                    ticks: {color: chartTheme.text, maxTicksLimit: 6, callback: value => `${value}%`},
                    grid: {color: chartTheme.grid},
                    border: {color: chartTheme.axis},
                },
                y: {ticks: {color: chartTheme.text, autoSkip: false}, grid: {display: false}, border: {color: chartTheme.axis}},
            },
        },
    });
}

function resetJournal(message) {
    journalRequest?.abort();
    journalRequest = null;
    journalContent.textContent = message;
}

async function loadJournal(name) {
    if (!name || journalRequest) return;
    const controller = new AbortController();
    journalRequest = controller;
    journalContent.textContent = '正在读取交易日志…';
    const dates = [...new Set(agents[name].positions?.map(row => row.date?.split(' ')[0]).filter(Boolean))].sort().reverse();
    const entries = document.createDocumentFragment();
    let failed = false;
    for (const date of dates) {
        const path = `${dataLoader.baseDataPath}/${name}/daily_journals/journal_${date.replaceAll('-', '')}.md`;
        try {
            const response = await fetch(path, {signal: controller.signal});
            if (controller.signal.aborted) return;
            if (!response.ok) {
                failed ||= response.status !== 404;
                continue;
            }
            const text = await response.text();
            if (controller.signal.aborted) return;
            const entry = document.createElement('details');
            entry.className = 'journal-entry';
            const summary = document.createElement('summary');
            summary.textContent = date;
            const content = document.createElement('div');
            content.className = 'markdown-content';
            if (window.marked) content.innerHTML = marked.parse(text, {gfm: true, breaks: true, silent: true});
            else content.textContent = text;
            entry.append(summary, content);
            entries.appendChild(entry);
        } catch (error) {
            if (controller.signal.aborted) return;
            failed = true;
        }
    }
    if (entries.childElementCount) journalContent.replaceChildren(entries);
    else journalContent.textContent = failed ? '无法读取交易日志。' : '该智能体暂无交易日志。';
}

journal.addEventListener('toggle', () => { if (journal.open) loadJournal(currentAgent); });
marketSelect.addEventListener('change', loadMarket);
document.getElementById('refreshSimulations').addEventListener('click', loadMarket);
agentSelect.addEventListener('change', () => loadPortfolio(agentSelect.value));
loadMarket();
