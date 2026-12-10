const benchmarkChart = (() => {
    let chart;
    let request;
    let tooltip;
    const legend = document.getElementById('benchmarkLegend');

    function clear() {
        request?.abort();
        request = null;
        chart?.remove();
        chart = null;
        legend.hidden = true;
        if (tooltip) tooltip.hidden = true;
    }

    function toCandles(series) {
        return Object.entries(series).map(([date, prices]) => {
            const close = Number.parseFloat(prices['4. close'] ?? prices['4. sell price'] ?? prices.close ?? prices.price);
            const open = Number.parseFloat(prices['1. open'] ?? prices.open ?? close);
            const high = Number.parseFloat(prices['2. high'] ?? prices.high ?? close);
            const low = Number.parseFloat(prices['3. low'] ?? prices.low ?? close);
            return {time: date, open, high, low, close};
        }).filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.time)
            && [row.open, row.high, row.low, row.close].every(Number.isFinite))
            .sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
    }

    function bindTooltip(host, candles) {
        if (!tooltip) {
            tooltip = document.createElement('div');
            tooltip.className = 'chart-tooltip';
            tooltip.hidden = true;
            document.body.appendChild(tooltip);
        }
        chart.subscribeCrosshairMove(({point, time, seriesData}) => {
            const data = seriesData.get(candles);
            tooltip.hidden = !point || !data || time == null;
            if (tooltip.hidden) return;
            const date = typeof time === 'number' ? new Date(time * 1000).toISOString().slice(0, 16).replace('T', ' ')
                : typeof time === 'object' ? `${time.year}-${String(time.month).padStart(2, '0')}-${String(time.day).padStart(2, '0')}` : time;
            const change = data.close - data.open;
            const changeText = data.open > 0 ? `${(change / data.open * 100).toFixed(2)}%` : change.toFixed(2);
            const move = change > 0 ? '上涨' : change < 0 ? '下跌' : '持平';
            const rows = [['open', '开盘'], ['high', '最高'], ['low', '最低'], ['close', '收盘']];
            tooltip.innerHTML = `<strong>${date}</strong>` + rows.map(([key, label]) =>
                `<div class="chart-tooltip-row" data-quote="${key}"><span>${label}</span><b>${data[key].toFixed(2)}</b></div>`).join('')
                + `<p class="${change > 0 ? 'rise' : change < 0 ? 'fall' : ''}">开盘至收盘 ${move} ${changeText}</p>`;
            const rect = host.getBoundingClientRect();
            const padding = 8;
            const x = rect.left + point.x + 12;
            const y = rect.top + point.y + 12;
            tooltip.style.left = `${Math.max(padding, Math.min(window.innerWidth - tooltip.offsetWidth - padding, x))}px`;
            tooltip.style.top = `${Math.max(padding, Math.min(window.innerHeight - tooltip.offsetHeight - padding, y))}px`;
        });
    }

    async function draw(dataLoader, reportStatus) {
        clear();
        const host = document.getElementById('klinesChart');
        const container = host.parentElement;
        container.hidden = true;
        if (!window.LightweightCharts) {
            reportStatus('K 线组件加载失败，可刷新页面重试。', true);
            return;
        }
        const config = dataLoader.getMarketConfig();
        if (!config?.benchmark_file) {
            reportStatus('当前市场暂无基准 K 线配置。');
            return;
        }
        const controller = new AbortController();
        request = controller;
        reportStatus('正在加载基准 K 线…');
        try {
            const response = await fetch(`${dataLoader.baseDataPath}/${config.benchmark_file}`, {signal: controller.signal});
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const payload = await response.json();
            if (controller.signal.aborted) return;
            const raw = payload['Time Series (Daily)'] || payload['Time Series ({freq})'] || {};
            const rows = toCandles(raw);
            if (!rows.length) {
                reportStatus('当前市场暂无基准 K 线数据。');
                return;
            }
            container.hidden = false;
            const options = chartTheme.priceOptions();
            chart = LightweightCharts.createChart(host, {
                ...options,
                autoSize: true,
                timeScale: {...options.timeScale, timeVisible: false, secondsVisible: false},
            });
            const candles = chart.addCandlestickSeries(chartTheme.candles);
            candles.setData(rows);
            chart.timeScale().fitContent();
            bindTooltip(host, candles);
            legend.innerHTML = chartTheme.candleLegend;
            legend.hidden = false;
            reportStatus('');
        } catch (error) {
            if (controller.signal.aborted) return;
            container.hidden = true;
            clear();
            reportStatus(`无法读取基准 K 线：${error.message}`, true);
        }
    }

    return {draw, clear};
})();
