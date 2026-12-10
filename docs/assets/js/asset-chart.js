const dataLoader = new DataLoader();
window.dataLoader = dataLoader;

const marketSelector = document.getElementById('marketSelector');
const loading = document.getElementById('loadingOverlay');
const chartMessage = document.getElementById('assetChartMessage');
const chartCanvas = document.getElementById('assetChart');
const assetContainer = document.getElementById('assetChartContainer');
const klineContainer = document.getElementById('klinesChartContainer');
const legend = document.getElementById('agentLegend');
const logButton = document.getElementById('toggle-log');
const klineButton = document.getElementById('k-line-mode');
const exportButton = document.getElementById('export-chart');
const actionFlow = document.getElementById('actionFlow');
const actionList = document.getElementById('actionList');
const tradeTimeline = document.getElementById('tradeTimeline');
const lineStyles = [
    {dash: [], swatch: 'solid'},
    {dash: [7, 3], swatch: 'dashed'},
    {dash: [2, 3], swatch: 'dotted'},
];
const hiddenSeries = new Set();
const compactAmount = new Intl.NumberFormat('zh-CN', {notation: 'compact', maximumFractionDigits: 2});

let chart = null;
let agents = [];
let series = [];
let dates = [];
let isLogScale = false;
let showKline = false;
let loadingMarket = false;
let selectedAgent = null;
let transactions = [];
let reasoning = new Map();
let tradeRequest = 0;

const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;'}[char]));
const shortName = name => dataLoader.getAgentDisplayName(name);
const actionLabel = (action, side) => ({buy: '买入', sell: '卖出', futures_open: side === 'short' ? '开空' : '开多', futures_close: side === 'short' ? '平空' : '平多'}[action] || action);

function setLoading(message = '', error = false) {
    loading.textContent = message;
    loading.classList.toggle('error', error);
}

function setChartMessage(message = '', error = false) {
    chartMessage.hidden = !message;
    chartMessage.textContent = message;
    chartMessage.classList.toggle('error', error);
}

function updateChartButtons() {
    klineButton.disabled = loadingMarket || !dataLoader.getMarketConfig()?.benchmark_file;
    klineButton.setAttribute('aria-pressed', showKline);
    logButton.disabled = loadingMarket || showKline || !chart;
    logButton.setAttribute('aria-pressed', isLogScale);
    exportButton.disabled = loadingMarket || !dates.length;
}

function createSeries(allData) {
    const market = dataLoader.getMarketConfig();
    const benchmark = market?.benchmark_display_name || market?.benchmark_name;
    let index = 0;
    return Object.entries(allData).map(([name, data]) => {
        const isBenchmark = name === benchmark || name === 'SSE 50';
        const color = isBenchmark ? chartTheme.ink : chartTheme.palette[index % chartTheme.palette.length];
        const style = isBenchmark ? {dash: [10, 4, 2, 4], swatch: 'dashed'} : lineStyles[index++ % lineStyles.length];
        return {
            name,
            data,
            isBenchmark,
            label: shortName(name),
            color,
            ...style,
        };
    });
}

async function loadMarket() {
    if (loadingMarket) return;
    const target = marketSelector.value;
    const refreshButton = document.getElementById('refreshSimulations');
    refreshButton.disabled = true;
    marketSelector.disabled = true;
    loadingMarket = true;
    setLoading('正在加载交易数据…');
    setChartMessage('');
    updateChartButtons();
    clearTrades();
    benchmarkChart.clear();
    hiddenSeries.clear();

    try {
        await dataLoader.initialize();
        await window.configLoader.refreshSimulationAccounts();
        if (!window.configLoader.populateMarketSelector(marketSelector, target)) {
            throw new Error('没有启用的市场配置');
        }
        dataLoader.setMarket(marketSelector.value);
        const market = dataLoader.getMarketConfig();
        document.getElementById('marketSubtitle').textContent = market?.subtitle || '智能体资产与基准表现';
        const data = await dataLoader.loadAllAgentsData();
        series = createSeries(data);
        agents = series.filter(item => !item.isBenchmark);
        dates = [...new Set(series.flatMap(item => item.data.assetHistory.map(point => point.date)))].sort();
        updateStats();
        await renderLeaderboard();
        setLoading('');
        await renderChartMode();
    } catch (error) {
        series = [];
        agents = [];
        dates = [];
        updateStats();
        await renderLeaderboard();
        await renderChartMode();
        setLoading(`无法加载交易数据：${error.message}。刷新页面可重试。`, true);
    } finally {
        loadingMarket = false;
        refreshButton.disabled = false;
        marketSelector.disabled = !marketSelector.value;
        updateChartButtons();
    }
}

function updateStats() {
    const agentDates = agents.flatMap(item => item.data.assetHistory.map(point => point.date)).sort();
    const best = agents.reduce((current, item) => !current || item.data.return > current.data.return ? item : current, null);
    document.getElementById('agent-count').textContent = agents.length;
    document.getElementById('trading-period').textContent = agentDates.length
        ? `${agentDates[0].split(' ')[0]} 至 ${agentDates.at(-1).split(' ')[0]}` : '—';
    document.getElementById('best-performer').textContent = best?.label || '—';
    const bestReturn = document.getElementById('avg-return');
    bestReturn.textContent = best ? dataLoader.formatPercent(best.data.return) : '—';
    bestReturn.className = best ? (best.data.return > 0 ? 'positive' : best.data.return < 0 ? 'negative' : '') : '';
}

async function renderChartMode() {
    assetContainer.hidden = showKline;
    klineContainer.classList.toggle('hidden', !showKline);
    legend.hidden = showKline;
    setChartMessage('');
    if (showKline) {
        chart?.destroy();
        chart = null;
        await benchmarkChart.draw(dataLoader, setChartMessage);
    } else {
        benchmarkChart.clear();
        drawAssetChart();
    }
    updateChartButtons();
}

function drawAssetChart() {
    chart?.destroy();
    chart = null;
    assetContainer.hidden = !dates.length || !window.Chart;
    if (assetContainer.hidden) {
        legend.replaceChildren();
        setChartMessage(!window.Chart ? '图表组件加载失败，可刷新页面重试。' : '当前市场暂无资产曲线。', !window.Chart);
        return;
    }

    const datasets = series.map(item => {
        const values = new Map(item.data.assetHistory.map(point => [point.date, point.value]));
        return {
            label: item.isBenchmark ? `${item.label}（基准）` : item.label,
            data: dates.map(date => values.get(date) ?? null),
            borderColor: item.color,
            backgroundColor: item.color,
            borderDash: item.dash,
            borderWidth: item.isBenchmark ? 2.5 : 2,
            hidden: hiddenSeries.has(item.name),
            pointRadius: values.size === 1 ? 4 : 0,
            pointHoverRadius: 5,
            pointHoverBorderColor: '#ffffff',
            pointHoverBorderWidth: 2,
            spanGaps: true,
        };
    });
    chart = new Chart(chartCanvas, {
        type: 'line',
        data: {labels: dates, datasets},
        options: {
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            layout: {padding: {top: 8, right: 12}},
            interaction: {mode: 'index', intersect: false},
            plugins: {
                legend: {display: false},
                tooltip: {
                    ...chartTheme.tooltip,
                    itemSort: (a, b) => b.parsed.y - a.parsed.y,
                    callbacks: {label: item => `${item.dataset.label} ${dataLoader.formatCurrency(item.parsed.y)}`},
                },
            },
            scales: {
                x: {
                    border: {color: chartTheme.axis},
                    grid: {display: false},
                    ticks: {
                        color: chartTheme.text, maxTicksLimit: 8, maxRotation: 0,
                        callback(value) {
                            const date = this.getLabelForValue(value);
                            if (date.length > 10) return date.slice(5, 16);
                            return this.chart.width < 500 && date.length === 10 ? date.slice(5) : date;
                        },
                    },
                },
                y: {
                    type: isLogScale ? 'logarithmic' : 'linear',
                    border: {color: chartTheme.axis},
                    grid: {color: chartTheme.grid},
                    title: {display: true, text: '资产（元）', color: chartTheme.ink},
                    ticks: {color: chartTheme.text, maxTicksLimit: 7, callback: value => compactAmount.format(value)},
                },
            },
        },
    });
    legend.innerHTML = series.map(({name, label, color, data, isBenchmark, swatch}, index) => `<li>
        <button class="legend-toggle" type="button" aria-pressed="${!hiddenSeries.has(name)}"
          aria-label="${escapeHtml(label)}${isBenchmark ? '（基准）' : ''}曲线" aria-controls="assetChart" data-series-index="${index}">
          <span class="legend-line" aria-hidden="true" style="--line-color:${color};--line-style:${swatch}"></span>${escapeHtml(label)}${isBenchmark ? '（基准）' : ''}
        </button>
        <span class="${data.return > 0 ? 'positive' : data.return < 0 ? 'negative' : ''}">${dataLoader.formatPercent(data.return)}</span>
    </li>`).join('');
    setChartMessage(hiddenSeries.size === series.length ? '曲线均已隐藏，可从图例恢复。' : '');
}

async function renderLeaderboard() {
    const loader = window.transactionLoader;
    const rows = await loader.buildLeaderboard(Object.fromEntries(agents.map(item => [item.name, item.data])));
    document.getElementById('leaderboardRegion').hidden = !rows.length;
    const status = document.getElementById('leaderboardMessage');
    status.hidden = Boolean(rows.length);
    status.textContent = '当前市场暂无可排名的智能体。';
    document.getElementById('leaderboardList').innerHTML = rows.map(item => {
        const resultClass = item.gain > 0 ? 'positive' : item.gain < 0 ? 'negative' : '';
        return `<tr>
            <td class="numeric"><span class="rank-badge" data-rank="${item.rank}">${item.rank}</span></td>
            <th scope="row"><button type="button" class="link-button" data-agent="${escapeHtml(item.agentName)}"
                aria-pressed="false" aria-controls="tradeTimeline">${escapeHtml(item.displayName)}</button></th>
            <td class="numeric">${loader.formatCurrency(item.currentValue)}</td>
            <td class="numeric ${resultClass}">${loader.formatCurrency(item.gain)}</td>
            <td class="numeric ${resultClass}">${loader.formatPercent(item.gainPercent)}</td>
        </tr>`;
    }).join('');
}

function clearTrades() {
    tradeRequest++;
    selectedAgent = null;
    transactions = [];
    reasoning = new Map();
    actionFlow.hidden = true;
    actionFlow.open = false;
    actionList.replaceChildren();
    tradeTimeline.innerHTML = '<p>选择排行榜中的智能体查看交易记录。</p>';
}

async function selectAgent(button) {
    const agent = button.dataset.agent;
    if (loadingMarket || selectedAgent === agent) return;
    clearTrades();
    selectedAgent = agent;
    const currentRequest = tradeRequest;
    const market = dataLoader.getMarket();
    const loader = window.transactionLoader;
    document.querySelectorAll('#leaderboardList button').forEach(item => item.setAttribute('aria-pressed', item === button));
    tradeTimeline.innerHTML = '<p class="status" role="status">正在读取交易记录…</p>';
    const rows = await loader.loadAgentTransactions(agent, market);
    if (currentRequest !== tradeRequest) return;
    transactions = rows.sort((a, b) => new Date(b.date) - new Date(a.date));
    const name = escapeHtml(shortName(agent));
    if (!transactions.length) {
        tradeTimeline.innerHTML = `<p>${name} 暂无交易记录。</p>`;
        return;
    }
    const recent = transactions.slice(0, 20);
    tradeTimeline.innerHTML = `<p><strong>${name}</strong> · 最近 ${recent.length} 笔交易</p>
      <div class="table-scroll table-viewport section-tools" role="region" aria-label="最近交易明细表" tabindex="0">
        <table><thead><tr><th scope="col">时间</th><th scope="col">方向</th><th scope="col">标的</th><th scope="col">数量</th><th scope="col">成交价</th></tr></thead>
          <tbody>${recent.map(row => {
              const stockName = dataLoader.getStockName(row.symbol);
              const price = row.price > 0 ? dataLoader.formatCurrency(row.price) : '—';
              return `<tr><td>${escapeHtml(row.date)}</td><td>${escapeHtml(actionLabel(row.action, row.side))}</td>
                <td>${escapeHtml(row.symbol)}${stockName && stockName !== row.symbol ? ` ${escapeHtml(stockName)}` : ''}</td>
                <td class="numeric">${escapeHtml(row.amount)}${row.action.startsWith('futures_') ? ' 手' : ' 股'}</td><td class="numeric">${price}</td></tr>`;
          }).join('')}</tbody></table>
      </div>`;
    actionFlow.hidden = false;
}

actionFlow.addEventListener('toggle', () => {
    if (!actionFlow.open || actionList.childElementCount || !transactions.length) return;
    actionList.innerHTML = transactions.map((row, index) => `
        <details data-transaction="${index}"><summary>${escapeHtml(row.date)} · ${escapeHtml(actionLabel(row.action, row.side))}
            ${escapeHtml(row.symbol)} × ${escapeHtml(row.amount)}</summary>
          <div class="markdown-content"><p class="status">正在读取决策理由…</p></div>
        </details>`).join('');
    actionList.querySelectorAll('details').forEach(detail => detail.addEventListener('toggle', async () => {
        if (!detail.open || detail.dataset.loaded) return;
        detail.dataset.loaded = 'true';
        const row = transactions[Number(detail.dataset.transaction)];
        const market = dataLoader.getMarket();
        const content = detail.querySelector('.markdown-content');
        if (!reasoning.has(row.date)) {
            reasoning.set(row.date, window.transactionLoader.loadAgentThinking(selectedAgent, row.date, market));
        }
        const text = await reasoning.get(row.date);
        if (!detail.isConnected) return;
        content.replaceChildren(...(text || '该交易暂无决策理由。').split(/\n\n+/).map(value => {
            const paragraph = document.createElement('p');
            paragraph.textContent = value;
            return paragraph;
        }));
    }));
});

function exportData() {
    const quote = value => `"${String(value).replaceAll('"', '""')}"`;
    const headers = ['Date', ...series.map(item => item.label)].map(quote);
    const values = series.map(item => new Map(item.data.assetHistory.map(point => [point.date, point.value])));
    const rows = dates.map(date => [date, ...values.map(points => points.get(date)?.toFixed(2) ?? '')].map(quote).join(','));
    const blob = new Blob(['\uFEFF', [headers.join(','), ...rows].join('\n')], {type: 'text/csv;charset=utf-8'});
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'aitrader_asset_evolution.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

marketSelector.addEventListener('change', loadMarket);
document.getElementById('refreshSimulations').addEventListener('click', loadMarket);
legend.addEventListener('click', event => {
    const button = event.target.closest('[data-series-index]');
    if (!button || !chart) return;
    const index = Number(button.dataset.seriesIndex);
    const name = series[index].name;
    const visible = hiddenSeries.delete(name);
    if (!visible) hiddenSeries.add(name);
    chart.setDatasetVisibility(index, visible);
    chart.update();
    button.setAttribute('aria-pressed', visible);
    setChartMessage(hiddenSeries.size === series.length ? '曲线均已隐藏，可从图例恢复。' : '');
});
document.getElementById('leaderboardList').addEventListener('click', event => {
    const button = event.target.closest('[data-agent]');
    if (button) selectAgent(button);
});
logButton.addEventListener('click', () => {
    isLogScale = !isLogScale;
    drawAssetChart();
    updateChartButtons();
});
klineButton.addEventListener('click', () => {
    showKline = !showKline;
    renderChartMode();
});
exportButton.addEventListener('click', exportData);
window.addEventListener('DOMContentLoaded', loadMarket);
