/** Loads a symbol's history when its chart is opened. */
(function () {
  const averages = [
    [5, chartTheme.blue, 'Solid'], [20, '#087b83', 'Dashed'], [60, '#78349d', 'Dotted'],
    [120, '#ac5419', 'Dashed'], [250, '#a12863', 'Solid'],
  ];
  const bands = [
    ['bollUp', '上轨', '#ac5419', 'Dashed'], ['bollMid', '中轨', chartTheme.blue, 'Solid'],
    ['bollDn', '下轨', '#087b83', 'Dotted'],
  ];
  const macdLines = [['dif', 'DIF', chartTheme.blue, 'Solid'], ['dea', 'DEA', '#ac5419', 'Dashed']];
  const indicatorColors = new Map([
    ...averages.map(([days, color]) => [`MA${days}`, color]),
    ...[...bands, ...macdLines].map(([, label, color]) => [label, color]),
  ]);
  const indicatorStyle = label => {
    const color = indicatorColors.get(label);
    return color ? ` style="color:${color}"` : '';
  };
  const cache = new Map();
  let modal;
  let charts = [];
  let request;
  let timeframe = 'day';
  let lower = 'amount';

  const number = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  const format = (value, digits = 2) => number(value)?.toFixed(digits) ?? '—';
  const percent = value => number(value) == null ? '—' : `${format(value)}%`;
  const direction = value => value > 0 ? 'ast-up' : value < 0 ? 'ast-down' : '';
  const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;'}[char]));
  const date = value => {
    const text = String(value ?? '');
    return text.length === 8 ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}` : text;
  };

  function normalize(records) {
    return (records || []).map(record => ({
      ...record,
      open: number(record.open), high: number(record.high), low: number(record.low), close: number(record.close),
      pre_close: number(record.pre_close), change: number(record.change), pct_chg: number(record.pct_chg),
      vol: number(record.vol), amount: number(record.amount), pe_ttm: number(record.pe_ttm),
    })).filter(record => record.trade_date && record.close != null)
      .sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)));
  }

  function aggregate(rows, unit) {
    if (unit === 'day') return rows;
    const groups = new Map();
    for (const row of rows) {
      let key = date(row.trade_date).slice(0, 7);
      if (unit === 'week') {
        const monday = new Date(`${date(row.trade_date)}T00:00:00Z`);
        monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
        key = monday.toISOString().slice(0, 10);
      }
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return [...groups.values()].map(group => {
      const first = group[0];
      const last = group.at(-1);
      const sum = key => group.some(row => row[key] != null) ? group.reduce((total, row) => total + (row[key] ?? 0), 0) : null;
      return {
        ...last,
        open: first.open,
        high: number(Math.max(...group.map(row => row.high ?? -Infinity))),
        low: number(Math.min(...group.map(row => row.low ?? Infinity))),
        pre_close: first.pre_close,
        change: first.pre_close == null ? null : last.close - first.pre_close,
        pct_chg: first.pre_close ? (last.close / first.pre_close - 1) * 100 : null,
        vol: sum('vol'),
        amount: sum('amount'),
      };
    });
  }

  function withIndicators(rows) {
    const result = [];
    for (const [index, row] of rows.entries()) {
      const indicators = {};
      for (const [days] of averages) {
        indicators[`ma${days}`] = index + 1 >= days
          ? rows.slice(index + 1 - days, index + 1).reduce((sum, item) => sum + item.close, 0) / days : null;
      }
      const mid = indicators.ma20;
      const sd = mid == null ? null : Math.sqrt(rows.slice(index - 19, index + 1)
        .reduce((sum, item) => sum + (item.close - mid) ** 2, 0) / 20);
      const previous = result.at(-1);
      const ema12 = (previous?.ema12 ?? row.close) * 11 / 13 + row.close * 2 / 13;
      const ema26 = (previous?.ema26 ?? row.close) * 25 / 27 + row.close * 2 / 27;
      const dif = ema12 - ema26;
      const dea = previous ? previous.dea * 8 / 10 + dif * 2 / 10 : dif;
      result.push({
        ...row, ...indicators, time: date(row.trade_date),
        bollMid: mid, bollUp: mid == null ? null : mid + 2 * sd, bollDn: mid == null ? null : mid - 2 * sd,
        ema12, ema26, dif, dea, macd: 2 * (dif - dea),
      });
    }
    return result;
  }

  async function load(symbol, source, signal) {
    const key = `${source}:${symbol}`;
    if (cache.has(key)) return cache.get(key);
    const paths = {stocks: 'Astocks', etfs: 'ETFs', future: 'Afuture', 'us-stocks': 'USstocks'};
    const index = source === 'indices' || source === 'us-indices';
    const name = encodeURIComponent(symbol);
    const url = source === 'indices' ? `/astocks-index?symbol=${name}`
      : source === 'us-indices' ? `/market-index?market=usstocks&symbol=${name}`
      : `./data/${paths[source]}/stocks/${name}.json`;
    const response = await fetch(url, {signal, cache: 'force-cache'});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const stock = index ? payload.data : payload;
    if (!stock) throw new Error('没有找到该标的');
    stock.records = normalize(stock.records);
    cache.set(key, stock);
    return stock;
  }

  function destroyCharts() {
    charts.forEach(chart => chart.remove());
    charts = [];
  }

  function close() {
    if (!modal) return;
    const previous = modal;
    modal = null;
    request?.abort();
    request = null;
    destroyCharts();
    previous.close();
    previous.remove();
  }

  function metricRows(rows) {
    return rows.map(([label, value, change, key]) => `<div data-quote="${key || ''}"${indicatorStyle(label)}><dt>${label}</dt><dd class="${direction(change)}">${value}</dd></div>`).join('');
  }

  function tooltipRows(row, chartKey) {
    if (chartKey === 'boll') return [['上轨', format(row.bollUp)], ['中轨', format(row.bollMid)], ['下轨', format(row.bollDn)]];
    if (chartKey === 'macd') return [['DIF', format(row.dif, 4)], ['DEA', format(row.dea, 4)], ['柱值', format(row.macd, 4), row.macd]];
    if (chartKey === 'amount') return [['成交额', format(row.amount, 0)], ['成交量', format(row.vol, 0)], ['涨跌幅', percent(row.pct_chg), row.pct_chg]];
    return [
      ['开盘', format(row.open), null, 'open'], ['最高', format(row.high), null, 'high'], ['最低', format(row.low), null, 'low'],
      ['收盘', format(row.close), null, 'close'], ['涨跌幅', percent(row.pct_chg), row.pct_chg],
      ['成交额 / 成交量', `${format(row.amount, 0)} / ${format(row.vol, 0)}`, null, 'volume'],
      ...averages.map(([days]) => [`MA${days}`, format(row[`ma${days}`])]),
    ];
  }

  function bindTooltip(chart, host, rows, tooltip, chartKey) {
    const byTime = new Map(rows.map(row => [row.time, row]));
    tooltip.hidden = true;
    chart.subscribeCrosshairMove(({point, time}) => {
      const key = time && typeof time === 'object'
        ? `${time.year}-${String(time.month).padStart(2, '0')}-${String(time.day).padStart(2, '0')}` : String(time);
      const row = byTime.get(key);
      tooltip.hidden = !point || !row;
      if (tooltip.hidden) return;
      tooltip.innerHTML = `<strong>${escapeHtml(row.time)}</strong>` + tooltipRows(row, chartKey)
        .map(([label, value, change, key]) => `<div class="chart-tooltip-row" data-quote="${key || ''}"${indicatorStyle(label)}><span>${label}</span><b class="${direction(change)}">${value}</b></div>`).join('');
      tooltip.style.left = `${Math.max(4, Math.min(host.clientWidth - tooltip.offsetWidth - 4, point.x + 12))}px`;
      tooltip.style.top = `${Math.max(4, Math.min(host.clientHeight - tooltip.offsetHeight - 4, point.y + 12))}px`;
    });
  }

  function drawCharts(stock) {
    if (!window.LightweightCharts) return;
    destroyCharts();
    const rows = withIndicators(aggregate(stock.records, timeframe));
    const main = document.getElementById('ast-main-host');
    const low = document.getElementById('ast-low-host');
    const options = chartTheme.priceOptions();
    options.autoSize = true;
    options.rightPriceScale.minimumWidth = 78;
    const primary = LightweightCharts.createChart(main, options);
    charts.push(primary);

    const candles = primary.addCandlestickSeries(chartTheme.candles);
    candles.setData(rows.map(({time, open, high, low, close}) => [open, high, low, close].every(Number.isFinite)
      ? {time, open, high, low, close} : {time}));
    const visibleAverages = averages.filter(([days]) => rows.length >= days)
      .map(([days, color, style]) => [`ma${days}`, `MA${days}`, color, style]);
    document.getElementById('astMainLegend').innerHTML = chartTheme.candleLegend + drawLines(primary, rows, visibleAverages);
    primary.timeScale().fitContent();
    bindTooltip(primary, main, rows, document.getElementById('ast-tooltip'));

    const status = document.getElementById('astLowerStatus');
    const lowerLegend = document.getElementById('astLowerLegend');
    const missing = lower === 'boll' && rows.length < 20 ? '布林带需要至少 20 根当前周期的 K 线。'
      : lower === 'amount' && !rows.some(row => row.amount != null) ? '当前周期暂无成交额数据。' : '';
    low.parentElement.hidden = Boolean(missing);
    status.textContent = missing;
    lowerLegend.replaceChildren();
    if (missing) return;

    const secondary = LightweightCharts.createChart(low, options);
    charts.push(secondary);
    if (lower === 'boll') {
      lowerLegend.innerHTML = drawLines(secondary, rows, bands);
    } else {
      const series = secondary.addHistogramSeries({priceFormat: {type: lower === 'macd' ? 'price' : 'volume'}, priceLineVisible: false});
      series.setData(rows.map(row => {
        const value = row[lower];
        const change = lower === 'macd' ? value : row.close - (row.open ?? row.close);
        const color = change > 0 ? chartTheme.up : change < 0 ? chartTheme.down : chartTheme.axis;
        return value == null ? {time: row.time} : {time: row.time, value, color};
      }));
      if (lower === 'macd') {
        lowerLegend.innerHTML = drawLines(secondary, rows, macdLines) + histogramLegend('正柱', '负柱');
      } else {
        lowerLegend.innerHTML = histogramLegend('上涨时成交额', '下跌时成交额');
      }
    }
    linkTimeScales(primary.timeScale(), secondary.timeScale());
    bindTooltip(secondary, low, rows, document.getElementById('ast-lower-tooltip'), lower);
  }

  function drawLines(chart, rows, lines) {
    return lines.map(([key, label, color, style]) => {
      const series = chart.addLineSeries({
        color, lineWidth: 2, lineStyle: LightweightCharts.LineStyle[style],
        priceLineVisible: false, lastValueVisible: false,
      });
      series.setData(rows.map(row => row[key] == null ? {time: row.time} : {time: row.time, value: row[key]}));
      const swatch = {Solid: 'solid', Dashed: 'dashed', Dotted: 'dotted'}[style];
      return `<li><span class="legend-line" style="--line-color:${color};--line-style:${swatch}" aria-hidden="true"></span>${label}</li>`;
    }).join('');
  }

  function histogramLegend(positive, negative) {
    return [[positive, chartTheme.up], [negative, chartTheme.down]].map(([label, color]) =>
      `<li><span class="candle-key" style="--candle-color:${color};--candle-fill:${color}" aria-hidden="true"></span>${label}</li>`).join('');
  }

  function linkTimeScales(main, secondary) {
    let updating = false;
    const sync = target => range => {
      if (!range || updating) return;
      const current = target.getVisibleLogicalRange();
      if (current && Math.abs(current.from - range.from) < 0.01 && Math.abs(current.to - range.to) < 0.01) return;
      updating = true;
      target.setVisibleLogicalRange(range);
      updating = false;
    };
    sync(secondary)(main.getVisibleLogicalRange());
    main.subscribeVisibleLogicalRangeChange(sync(secondary));
    secondary.subscribeVisibleLogicalRangeChange(sync(main));
  }

  function clickMode(event, stock) {
    const button = event.target.closest('[data-tf], [data-low]');
    if (!button || button.getAttribute('aria-pressed') === 'true') return;
    if (button.dataset.tf) timeframe = button.dataset.tf;
    if (button.dataset.low) lower = button.dataset.low;
    button.parentElement.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    drawCharts(stock);
  }

  function render(stock, symbol) {
    const last = withIndicators(stock.records).at(-1);
    if (!last) {
      modal.querySelector('#astStatus').textContent = '该标的暂无可绘制的历史行情。';
      return;
    }
    const summarized = metricRows([
      ['最新价', format(last.close), null, 'close'], ['涨跌幅', percent(last.pct_chg), last.pct_chg],
      ['开盘', format(last.open), null, 'open'], ['最高', format(last.high), null, 'high'], ['最低', format(last.low), null, 'low'],
      ['上一收盘', format(last.pre_close ?? stock.records.at(-2)?.close)], ['成交额', format(last.amount, 0), null, 'volume'],
      ['成交量', format(last.vol, 0), null, 'volume'],
    ]);
    const indicators = metricRows([
      ...averages.map(([days]) => [`MA${days}`, format(last[`ma${days}`])]),
      ['换手率', percent(last.turnover_rate)], ['市盈率 PE(TTM)', format(last.pe_ttm, 1)],
      ['20 日波动率', percent(number(last.volatility_20) == null ? null : last.volatility_20 * 100)],
    ]);

    modal.querySelector('#astTitle').textContent = `${last.name || stock.name || symbol} (${symbol})`;
    const dateRange = `${date(stock.start_date || stock.records[0].trade_date)} 至 ${date(stock.end_date || last.trade_date)}`;
    modal.querySelector('#astStatus').textContent = `${dateRange} · ${stock.records.length} 个交易日`;
    modal.insertAdjacentHTML('beforeend', `
      <div class="workspace-layout ast-layout">
        <section class="workspace-pane ast-chart rule-block" aria-labelledby="astChartHeading" tabindex="0">
          <h3 id="astChartHeading">历史 K 线</h3>
          ${window.LightweightCharts ? `
            <div class="toolbar ast-toolbar" role="group" aria-label="行情周期">
              <button type="button" data-tf="day" aria-pressed="true">日线</button>
              <button type="button" data-tf="week" aria-pressed="false">周线</button>
              <button type="button" data-tf="month" aria-pressed="false">月线</button>
            </div>
            <p class="form-hint">滚轮或双指缩放，横向拖动平移。</p>
            <ul class="chart-legend" id="astMainLegend" aria-label="K 线及均线图例"></ul>
            <div class="chart-container ast-main-chart">
              <div id="ast-main-host" class="ast-host" role="img" aria-label="历史行情 K 线"></div>
              <div id="ast-tooltip" class="chart-tooltip ast-tooltip" hidden></div>
            </div>
            <div class="toolbar ast-toolbar" role="group" aria-label="副图指标">
              <button type="button" data-low="amount" aria-pressed="true">成交额</button>
              <button type="button" data-low="boll" aria-pressed="false">BOLL</button>
              <button type="button" data-low="macd" aria-pressed="false">MACD</button>
            </div>
            <p class="status" id="astLowerStatus" role="status"></p>
            <ul class="chart-legend" id="astLowerLegend" aria-label="副图图例"></ul>
            <div class="chart-container ast-sub-chart">
              <div id="ast-low-host" class="ast-host" role="img" aria-label="成交额与技术指标副图"></div>
              <div id="ast-lower-tooltip" class="chart-tooltip ast-tooltip" hidden></div>
            </div>` : '<p class="status error">图表组件加载失败，可刷新页面后重试。</p>'}
        </section>
        <div class="workspace-pane pane-sections" role="region" aria-label="最新行情与指标" tabindex="0">
          <section class="rule-block" aria-labelledby="astSummaryHeading">
            <h3 id="astSummaryHeading">最新行情</h3><dl class="metrics">${summarized}</dl>
          </section>
          <section class="rule-block" aria-labelledby="astMetricsHeading">
            <h3 id="astMetricsHeading">最新指标</h3><dl class="metrics">${indicators}</dl>
          </section>
        </div>
      </div>`);
    modal.addEventListener('click', event => clickMode(event, stock));
    drawCharts(stock);
  }

  async function openStock(symbol, source = 'stocks') {
    close();
    timeframe = 'day';
    lower = 'amount';
    const dialog = document.createElement('dialog');
    dialog.className = 'modal-sheet ast-terminal';
    dialog.setAttribute('aria-labelledby', 'astTitle');
    dialog.innerHTML = `<header class="modal-head"><h2 id="astTitle">标的行情</h2><button type="button">关闭</button></header>
      <p class="status" id="astStatus" role="status">正在加载标的行情…</p>`;
    modal = dialog;
    document.body.appendChild(dialog);
    dialog.querySelector('button').addEventListener('click', close);
    dialog.addEventListener('close', () => { if (modal === dialog) close(); });
    dialog.showModal();
    request = new AbortController();

    try {
      const stock = await load(symbol, source, request.signal);
      if (modal === dialog) render(stock, symbol);
    } catch (error) {
      if (modal !== dialog || error.name === 'AbortError') return;
      const status = dialog.querySelector('#astStatus');
      status.textContent = `加载失败：${error.message}`;
      status.classList.add('error');
    }
  }

  window.ASTOCKSChartCard = {
    openStock,
    openIndex: symbol => openStock(symbol, 'indices'),
    openUSIndex: symbol => openStock(symbol, 'us-indices'),
    openUSStock: symbol => openStock(symbol, 'us-stocks'),
    openETF: symbol => openStock(symbol, 'etfs'),
    openFuture: symbol => openStock(symbol, 'future'),
    close,
  };
})();
