const chartTheme = (() => {
    const background = '#f8fafc';
    const ink = '#172033';
    const text = '#334155';
    const axis = '#94a3b8';
    const grid = '#dce4ee';
    const up = '#c5162e';
    const down = '#00763f';
    const blue = '#2459a6';

    return {
        ink, text, axis, grid, up, down, blue,
        palette: [blue, '#087b83', '#ac5419', '#78349d', '#a12863', '#416f28'],
        tooltip: {
            backgroundColor: '#ffffff', titleColor: ink, bodyColor: ink,
            borderColor: axis, borderWidth: 1, cornerRadius: 2, padding: 8,
        },
        candles: {
            upColor: up, downColor: down, borderUpColor: up, borderDownColor: down,
            wickUpColor: up, wickDownColor: down,
        },
        candleLegend: `<li><span class="candle-key" style="--candle-color:${up};--candle-fill:${up}" aria-hidden="true"></span>上涨（实心）</li>
            <li><span class="candle-key" style="--candle-color:${down};--candle-fill:${down}" aria-hidden="true"></span>下跌（实心）</li>`,
        priceOptions() {
            return {
                layout: {textColor: text, background: {color: background}, fontFamily: 'system-ui, sans-serif'},
                grid: {vertLines: {color: '#eaf0f6'}, horzLines: {color: grid}},
                crosshair: {
                    vertLine: {color: axis, width: 1, labelBackgroundColor: text},
                    horzLine: {color: axis, labelBackgroundColor: text},
                },
                rightPriceScale: {borderColor: axis},
                timeScale: {borderColor: axis, rightOffset: 3},
                handleScroll: {vertTouchDrag: false},
            };
        },
    };
})();
