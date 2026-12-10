// Data Loader Utility
// Handles loading and processing all trading data
// Canonical market data lives under ./data/Astocks, ./data/ETFs and ./data/USstocks.
// ./data/agent_data_astock/sse_50_day/glm-4.5-air

const chineseMarkets = ['sse50', 'zxg_17', 'zxg_30', 'etf_30']; //'cn', 'zxg', 'csi300', 'zz500', 'gem', 

class DataLoader {
    constructor() {
        this.agentData = {};
        this.priceCache = {};
        this.config = null;
        this.baseDataPath = '';
        this.currentMarket = 'sse50'; // 'us' or 'cn'
        this.contractCache = {};
        this.nameCache = {}; // 新增：专门存股票名称
    }

    // Switch market between US stocks and A-shares
    setMarket(market) {
        this.currentMarket = market;
        this.agentData = {};
        this.priceCache = {};
        this.contractCache = {};
    }

    // Get current market
    getMarket() {
        return this.currentMarket;
    }

    // Get current market configuration
    getMarketConfig() {
        // Map front-end market IDs to config.yaml market keys
        const marketMapping = {
            'sse50':  'sse50',        // sse50 -> config.yaml markets.sse50
            'zxg_17': 'zxg_17',    // zxg_17 -> config.yaml markets.zxg_17
            'zxg_30': 'zxg_30',        // zxg_30 -> config.yaml markets.zxg_30
            'etf_30': 'etf_30',        // etf_30 -> config.yaml markets.etf_30
            'zz500':  'zz500',        // zz500 -> config.yaml markets.zz500
            'cn':     'cn',        // cn -> config.yaml markets.cn
            'us':     'us',        // us -> config.yaml markets.us (if exists)
        };
        
        const configKey = marketMapping[this.currentMarket] || this.currentMarket;
        return window.configLoader.getMarketConfig(configKey);
    }

    // 获取股票名字的简易方法
    getStockName(symbol) {return this.nameCache[symbol] || symbol;} // 如果没找到名字，就返回代码本身

    // Initialize with configuration
    async initialize() {
        if (!this.config) {
            this.config = await window.configLoader.loadConfig();
            this.baseDataPath = window.configLoader.getDataPath();
        }
    }

    // Load all agent names from configuration
    async loadAgentList() {
        try {
            // Ensure config is loaded
            await this.initialize();

            const marketConfig = this.getMarketConfig();
            const agentDataDir = marketConfig ? marketConfig.data_dir : 'agent_data_astock';
            const agents = [];
            
            // Map front-end market IDs to config.yaml market keys
            const marketMapping = {
                'sse50':  'sse50',        // sse50 -> config.yaml markets.sse50
                'zxg_17': 'zxg_17',    // zxg_17 -> config.yaml markets.zxg_17
                'zxg_30': 'zxg_30',        // zxg_30 -> config.yaml markets.zxg_30
                'etf_30': 'etf_30',        // etf_30 -> config.yaml markets.etf_30
                'gem':    'cn',        
                'cn':     'cn',        
                'us':     'us',        
            };
            const configKey = marketMapping[this.currentMarket] || this.currentMarket;
            const enabledAgents = window.configLoader.getEnabledAgents(configKey);

            if (marketConfig?.local_simulation) return enabledAgents.map(agent => agent.folder);

            for (const agentConfig of enabledAgents) {
                try {
                    console.log(`Checking agent: ${agentConfig.folder} in ${agentDataDir}`);
                    // Avoid duplicating agentDataDir if agentConfig.folder already contains it or if agentDataDir is empty
                    let folderPath = agentConfig.folder;
                    if (agentDataDir && agentDataDir.trim() !== '') {
                        folderPath = agentConfig.folder.startsWith(agentDataDir) ? agentConfig.folder : `${agentDataDir}/${agentConfig.folder}`;
                    }
                    const response = await fetch(`${this.baseDataPath}/${folderPath}/position/position.jsonl`, {cache: 'no-store'});
                    if (response.ok) {
                        agents.push(agentConfig.folder);
                        console.log(`Added agent: ${agentConfig.folder}`);
                    } else {
                        console.log(`Agent ${agentConfig.folder} not found (status: ${response.status})`);
                    }
                } catch (e) {
                    console.log(`Agent ${agentConfig.folder} error:`, e.message);
                }
            }

            return agents;
        } catch (error) {
            console.error('Error loading agent list:', error);
            return [];
        }
    }

    // Load position data for a specific agent
    async loadAgentPositions(agentName) {
        try {
            const marketConfig = this.getMarketConfig();
            const agentDataDir = marketConfig ? marketConfig.data_dir : 'agent_data_astock';
            // Avoid duplicating agentDataDir if agentName already contains it or if agentDataDir is empty
            let folderPath = agentName;
            if (agentDataDir && agentDataDir.trim() !== '') {
                folderPath = agentName.startsWith(agentDataDir) ? agentName : `${agentDataDir}/${agentName}`;
            }
            const response = await fetch(`${this.baseDataPath}/${folderPath}/position/position.jsonl`, {cache: 'no-store'});
            if (!response.ok) throw new Error(`Failed to load positions for ${agentName}`);

            const text = await response.text();
            const lines = text.trim().split('\n').filter(line => line.trim() !== '');
            const positions = lines.map(line => {
                try {
                    return JSON.parse(line);
                } catch (parseError) {
                    console.error(`Error parsing line for ${agentName}:`, line, parseError);
                    return null;
                }
            }).filter(pos => pos !== null);

            console.log(`Loaded ${positions.length} positions for ${agentName}`);
            return positions;
        } catch (error) {
            console.error(`Error loading positions for ${agentName}:`, error);
            return [];
        }
    }

    // Load all A-share stock prices from merged.jsonl
    async loadAStockPrices() {
        if (this.getMarketConfig()?.local_simulation && !this.getMarketConfig().price_data_file) return this.priceCache;
        if (Object.keys(this.priceCache).length > 0) {
            return this.priceCache;
        }

        try {
            const marketConfig = this.getMarketConfig();
            // Default to merged.jsonl if not specified
            const priceFile = marketConfig && marketConfig.price_data_file ? marketConfig.price_data_file : 'a_stock_data/sse_50_day/merged.jsonl';
            
            console.log(`Loading A-share prices from ${priceFile}...`);
            const response = await fetch(`${this.baseDataPath}/${priceFile}`);
            if (!response.ok) throw new Error(`Failed to load A-share prices from ${priceFile}`);

            const text = await response.text();
            const lines = text.trim().split('\n');

            for (const line of lines) {
                if (!line.trim()) continue;
                const data = JSON.parse(line);
                if (data.data && Array.isArray(data.data)) {
                    for (const row of data.data) {
                        const symbol = row.ts_code;
                        if (!symbol) continue;
                        this.nameCache[symbol] = row.name || symbol;
                        (this.priceCache[symbol] ||= {})[row.trade_date] = row;
                    }
                    continue;
                }
                // Canonical merged.json uses data: {"000001.SZ": [records...]}
                if (data.data && !Array.isArray(data.data) && typeof data.data === 'object') {
                    const names = data.names || data.name_map || (data.meta && data.meta.name_map) || {};
                    for (const [symbol, records] of Object.entries(data.data)) {
                        if (!Array.isArray(records)) continue;
                        this.priceCache[symbol] ||= {};
                        if (names[symbol]) this.nameCache[symbol] = names[symbol];
                        for (const row of records) {
                            const date = row.trade_date || row.date;
                            if (!date) continue;
                            this.nameCache[symbol] = row.name || this.nameCache[symbol] || symbol;
                            this.priceCache[symbol][date] = row;
                        }
                    }
                    continue;
                }

                // 统一提取 Meta Data 引用
                const metaData = data['Meta Data']; 
                if (!metaData) continue;

                // 使用一致的 metaData 引用来提取字段
                const symbol = metaData['2. Symbol'];
                const name = metaData['2.1. Name'];
                this.nameCache[symbol] = name;// 存入缓存

                this.priceCache[symbol] = data['Time Series (Daily)'];
            }

            console.log(`Loaded prices for ${Object.keys(this.priceCache).length} A-share stocks`);
            return this.priceCache;
        } catch (error) {
            console.error('Error loading A-share prices:', error);
            return {};
        }
    }

    // Load price data for a specific stock symbol
    async loadStockPrice(symbol) {
        if (this.priceCache[symbol]) {
            return this.priceCache[symbol];
        }

        // Check if current market is a Chinese market (including all variants: cn, zxg, csi300, zz500, gem, sse50, etc.)
        const isChinaMarket = this.getMarketConfig()?.local_simulation || this.currentMarket.startsWith('cn') || chineseMarkets.includes(this.currentMarket);
        
        if (isChinaMarket) {
            // Load the lightweight latest snapshot first; fetch full symbol history lazily.
            await this.loadAStockPrices();
            if (this.priceCache[symbol] && Object.keys(this.priceCache[symbol]).length > 1) return this.priceCache[symbol];
            const future = /\.(CFX|SHF|DCE|CZC|INE|GFE)$/i.test(symbol);
            const preferred = this.getMarketConfig()?.price_data_file?.startsWith('ETFs/') ? 'ETFs' : 'Astocks';
            const roots = future ? ['Afuture/stocks'] : [preferred + '/stocks', 'ETFs/stocks', 'Astocks/indices', 'USstocks/stocks'];
            for (const root of new Set(roots)) {
                const response = await fetch(`${this.baseDataPath}/${root}/${encodeURIComponent(symbol)}.json`, {cache: 'no-store'});
                if (!response.ok) continue;
                const payload = await response.json();
                const records = payload.records || [];
                const canonical = Object.fromEntries(records.map(row => [
                    String(row.trade_date || row.date).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'), row,
                ]));
                this.priceCache[symbol] = {...canonical, ...this.priceCache[symbol]};
                this.nameCache[symbol] = payload.name || symbol;
                if (payload.contract) this.contractCache[symbol] = payload.contract;
                break;
            }
            return this.priceCache[symbol] || null;
        }

        // For US stocks, load individual JSON files
        try {
            const priceFilePrefix = window.configLoader.getPriceFilePrefix();
            const filePath = `${this.baseDataPath}/${priceFilePrefix}${symbol}.json`;
            const response = await fetch(filePath);
            if (!response.ok) {
                console.warn(`[loadStockPrice] ❌ ${symbol}: HTTP ${response.status}`);
                throw new Error(`Failed to load price for ${symbol}`);
            }

            const data = await response.json();
            this.priceCache[symbol] = data['Time Series (Daily)'];

            if (!this.priceCache[symbol]) {
                console.warn(`[loadStockPrice] ❌ ${symbol}: No time series data found`);
                return null;
            }

            const dataPointCount = Object.keys(this.priceCache[symbol]).length;
            const sampleDates = Object.keys(this.priceCache[symbol]).sort().slice(0, 3);
            console.log(`[loadStockPrice] ✅ ${symbol}: ${dataPointCount} points, samples: ${sampleDates.join(', ')}`);

            return this.priceCache[symbol];
        } catch (error) {
            console.error(`[loadStockPrice] ❌ ${symbol}:`, error.message);
            return null;
        }
    }

    // Get closing price for a symbol on a specific date/time
    async getClosingPrice(symbol, dateOrTimestamp) {
        const prices = await this.loadStockPrice(symbol);
        if (!prices) {
            return null;
        }

        const isChinaMarket = this.getMarketConfig()?.local_simulation || this.currentMarket.startsWith('cn') || chineseMarkets.includes(this.currentMarket);
        const date = dateOrTimestamp.slice(0, 10);
        let entry = prices[date];
        if (!entry && isChinaMarket) {
            const previous = Object.keys(prices).filter(key => key.length === 10 && key < date).sort().pop();
            entry = prices[previous];
        }
        const price = entry && (entry['4. close'] || entry['4. sell price'] || entry['4. sell'] || entry.close || entry['1. buy price']);
        return price ? parseFloat(price) : null;
    }

    async getTradePrice(symbol, dateOrTimestamp, action) {
        const prices = await this.loadStockPrice(symbol);
        if (!prices) {
            return null;
        }

        const dayData = prices[dateOrTimestamp.slice(0, 10)];

        if (!dayData) {
            return null;
        }

        let priceKey;
        if (action === 'buy') {
            // 支持多种可能的开盘/买价字段名
            priceKey = dayData['1. open'] || 
                       dayData['1. buy price'] ||  // ← 新增：实际字段
                       dayData['1. buy'] ||
                       dayData['open'];
        } else { // sell
            // 支持多种可能的收盘/卖价字段名
            priceKey = dayData['4. close'] || 
                       dayData['4. sell price'] ||  // ← 已支持，但保留
                       dayData['4. sell'] ||
                       dayData['close'];
        }

        const price = priceKey || dayData['4. sell price']; // 最后兼容旧逻辑
        return price ? parseFloat(price) : null;
    }

    async valueHolding(symbol, holding, date) {
        const future = holding && typeof holding === 'object';
        const quantity = Number(future ? holding.qty : holding);
        if (!quantity || symbol.startsWith('$') || symbol === 'CASH') return null;
        const price = date ? await this.getClosingPrice(symbol, date) : null;
        const contract = this.contractCache[symbol];
        const units = contract?.trade_unit && contract.quote_unit?.endsWith('/' + contract.trade_unit)
            ? contract.per_unit : null;
        const multiplier = Number(contract?.multiplier ?? units);
        const value = !(price > 0) ? null : future
            ? (multiplier > 0 ? (price - holding.avg) * quantity * multiplier : null)
            : quantity * price;
        return {symbol, quantity, future, price, value, name: this.getStockName(symbol)};
    }

    async calculateAssetValue(position, date) {
        const holdings = await Promise.all(Object.entries(position.positions).map(([symbol, holding]) =>
            this.valueHolding(symbol, holding, date)));
        return holdings.reduce((equity, row) => equity + (row?.value ?? 0), Number(position.positions.CASH || 0));
    }

    // Load complete data for an agent including asset values over time
    async loadAgentData(agentName) {
        console.log(`Starting to load data for ${agentName} in ${this.currentMarket} market...`);
        const positions = await this.loadAgentPositions(agentName);
        if (positions.length === 0) {
            console.log(`No positions found for ${agentName}`);
            return null;
        }

        console.log(`Processing ${positions.length} positions for ${agentName}...`);

        let assetHistory = [];
        
        const marketConfig = this.getMarketConfig();

        const positionsByDate = {};
        positions.forEach(position => {
            const dateKey = position.date.slice(0, 10);
            // Skip weekends when building position map
            const d = new Date(dateKey + 'T00:00:00');
            const dayOfWeek = d.getDay();
            if ((dayOfWeek === 0 || dayOfWeek === 6) && (!marketConfig?.local_simulation || position.this_action)) {
                console.log(`Skipping weekend date ${dateKey} from position data`);
                return; // Skip this position (it's a weekend)
            }

            // Keep the position with the highest ID for each date (most recent)
            if (!positionsByDate[dateKey] || position.id > positionsByDate[dateKey].id) {
                positionsByDate[dateKey] = {
                    ...position,
                    dateKey: dateKey,  // Store normalized date for price lookup
                    originalDate: position.date  // Keep original for reference
                };
            }
        });

        // Convert to array and sort by date
        const uniquePositions = Object.values(positionsByDate).sort((a, b) => {
            return a.dateKey.localeCompare(b.dateKey);
        });

        console.log(`Reduced from ${positions.length} to ${uniquePositions.length} unique daily positions for ${agentName}`);

        if (uniquePositions.length === 0) {
            console.warn(`No unique positions for ${agentName}`);
            return null;
        }

        // Get date range
        const startDate = new Date(uniquePositions[0].dateKey + 'T00:00:00');
        const endDate = new Date(uniquePositions[uniquePositions.length - 1].dateKey + 'T00:00:00');

        // Create a map of positions by date for quick lookup
        const positionMap = {};
        uniquePositions.forEach(pos => {
            positionMap[pos.dateKey] = pos;
        });

        // Fill all dates in range (skip weekends)
        let currentPosition = null;
        for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
            // Extract date string in local timezone (avoid UTC conversion issues)
            const year = d.getFullYear();
            const month = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            const dateStr = `${year}-${month}-${day}`;
            const dayOfWeek = d.getDay();

            // Skip weekends (Saturday = 6, Sunday = 0)
            if ((dayOfWeek === 0 || dayOfWeek === 6) && (!marketConfig?.local_simulation || !positionMap[dateStr])) {
                console.log(`Skipping weekend in gap-fill loop: ${dateStr} (day ${dayOfWeek})`);
                continue;
            }

            // Use position for this date if exists, otherwise use last known position
            if (positionMap[dateStr]) {
                currentPosition = positionMap[dateStr];
                console.log(`[${agentName}] Date ${dateStr}: Updated currentPosition (id=${currentPosition.id})`);
            } else {
                console.log(`[${agentName}] Date ${dateStr}: Using previous currentPosition (id=${currentPosition?.id})`);
            }

            // Skip if we don't have any position yet
            if (!currentPosition) {
                console.log(`[${agentName}] Date ${dateStr}: No position available, skipping`);
                continue;
            }

            // Calculate asset value using current iteration date for price lookup
            const assetValue = await this.calculateAssetValue(currentPosition, dateStr);
            console.log(`[${agentName}] Date ${dateStr}: assetValue = ${assetValue}`);

            if (assetValue === null || isNaN(assetValue)) {
                console.warn(`Skipping date ${dateStr} for ${agentName} due to missing price data`);
                continue;
            }

            assetHistory.push({
                date: dateStr,
                value: assetValue,
                id: currentPosition.id,
                action: positionMap[dateStr]?.this_action || null  // Only show action if position changed
            });
        }

        // Check if we have enough valid data
        if (assetHistory.length === 0) {
            console.error(`❌ ${agentName}: NO VALID ASSET HISTORY`);
            return null;
        }

        const result = {
            name: agentName,
            positions: positions,
            assetHistory: assetHistory,
            initialValue: assetHistory[0]?.value || 10000,
            currentValue: assetHistory[assetHistory.length - 1]?.value || 0,
            return: assetHistory.length > 0 ?
                ((assetHistory[assetHistory.length - 1].value - assetHistory[0].value) / assetHistory[0].value * 100) : 0
        };

        console.log(`Successfully loaded data for ${agentName}:`, {
            positions: positions.length,
            assetHistory: assetHistory.length,
            initialValue: result.initialValue,
            currentValue: result.currentValue,
            return: result.return,
            dateRange: assetHistory.length > 0 ?
                `${assetHistory[0].date} to ${assetHistory[assetHistory.length - 1].date}` : 'N/A',
            sampleDates: assetHistory.slice(0, 5).map(h => h.date)
        });

        return result;
    }

    // Load benchmark data (QQQ for US, SSE 50 for A-shares)
    async loadBenchmarkData() {
        // Determine which benchmark to load based on market type
        // Treat a set of front-end market IDs as CN (A-shares) markets

        if (this.currentMarket === 'us') {
            // For US markets, return null (QQQ loading not implemented)
            console.warn('US market benchmark (QQQ) loading not implemented');
            return null;
        } else if (chineseMarkets.includes(this.currentMarket) || this.currentMarket.startsWith('cn')) {
            // For all CN market variants (including sse50, zxg), load SSE 50 Index or market-specific benchmark
            return await this.loadSSE50Data();
        }

        return null;
    }

    // Load SSE 50 Index data for A-shares
    async loadSSE50Data() {
        try {
            console.log('Loading SSE 50 Index data...');

            const marketConfig = this.getMarketConfig();
            const benchmarkFile = marketConfig ? marketConfig.benchmark_file : null;
            if (marketConfig?.local_simulation && !benchmarkFile) return null;

            // Try the configured benchmark file first, then fall back to common filenames
            const candidates = [];
            if (benchmarkFile) candidates.push(benchmarkFile);
            // derive directory
            const dir = benchmarkFile ? benchmarkFile.split('/').slice(0, -1).join('/') : 'data/Astocks/indices';
            candidates.push(`${dir}/index_daily_sh000001.json`);
            candidates.push(`${dir}/index_daily_sse_50.json`);
            candidates.push(`${dir}/index_daily_000016.SH.json`);
            candidates.push(`${dir}/index_daily_000001.SH.json`);

            let response = null;
            let foundFile = null;
            for (const f of candidates) {
                try {
                    // normalize path to avoid double slashes
                    const path = `${this.baseDataPath}/${f}`.replace(/\\/g, '/').replace(/\/\//g, '/');
                    // Try fetch
                    // console.log('Trying benchmark path:', path);
                    const r = await fetch(path);
                    if (r.ok) {
                        response = r;
                        foundFile = f;
                        break;
                    }
                } catch (e) {
                    // ignore and try next
                }
            }

            if (!response) {
                console.warn('SSE 50 Index data not found in candidates:', candidates);
                throw new Error('Failed to load SSE 50 Index data');
            }

            const data = await response.json();

            const timeSeries = data['Time Series (Daily)'] || data['Time Series ({freq})'];

            if (!timeSeries) {
                console.warn('SSE 50 Index data not found (no Time Series key) in', foundFile);
                return null;
            }

            const benchmarkName = marketConfig ? marketConfig.benchmark_display_name : 'SSE 50';
            
            return this.createBenchmarkAssetHistory(benchmarkName, timeSeries, 'CNY');
        } catch (error) {
            console.error('Error loading SSE 50 data:', error);
            return null;
        }
    }

    // Create benchmark asset history from time series data
    createBenchmarkAssetHistory(name, timeSeries, currency) {
        try {
            // Convert to asset history format
            const assetHistory = [];
            const dates = Object.keys(timeSeries).sort();

            // Calculate benchmark performance starting from first agent's initial value
            const agentNames = Object.keys(this.agentData);
            const uiConfig = window.configLoader.getUIConfig();
            let initialValue = uiConfig.initial_value; // Default initial value from config

            if (agentNames.length > 0) {
                const firstAgent = this.agentData[agentNames[0]];
                if (firstAgent && firstAgent.assetHistory.length > 0) {
                    initialValue = firstAgent.assetHistory[0].value;
                }
            }

            // Find the earliest start date and latest end date across all agents
            let startDate = null;
            let endDate = null;
            if (agentNames.length > 0) {
                agentNames.forEach(agentName => {
                    const agent = this.agentData[agentName];
                    if (agent && agent.assetHistory.length > 0) {
                        const agentStartDate = agent.assetHistory[0].date;
                        const agentEndDate = agent.assetHistory[agent.assetHistory.length - 1].date;

                        if (!startDate || agentStartDate < startDate) {
                            startDate = agentStartDate;
                        }
                        if (!endDate || agentEndDate > endDate) {
                            endDate = agentEndDate;
                        }
                    }
                });
            }

            let benchmarkStartPrice = null;
            let currentValue = initialValue;
            
            // Build a price map for easy lookup
            const priceMap = {};
            for (const date of dates) {
                const closePrice = timeSeries[date]['4. close'] || timeSeries[date]['4. sell price'];
                if (closePrice) {
                    priceMap[date] = parseFloat(closePrice);
                }
            }

            for (const timestamp of dates) {
                // Skip if outside agent date range
                if (startDate && timestamp < startDate) continue;
                if (endDate && timestamp > endDate) continue;

                const price = priceMap[timestamp];
                
                if (!price) {
                    // console.warn(`No price found for ${timestamp}`);
                    continue;
                }

                if (!benchmarkStartPrice) {
                    benchmarkStartPrice = price;
                }

                // Calculate benchmark performance relative to start
                const benchmarkReturn = (price - benchmarkStartPrice) / benchmarkStartPrice;
                currentValue = initialValue * (1 + benchmarkReturn);

                assetHistory.push({
                    date: timestamp,
                    value: currentValue,
                    id: `${name.toLowerCase().replace(/\s+/g, '-')}-${timestamp}`,
                    action: null
                });
            }

            const result = {
                name: name,
                positions: [],
                assetHistory: assetHistory,
                initialValue: initialValue,
                currentValue: assetHistory.length > 0 ? assetHistory[assetHistory.length - 1].value : initialValue,
                return: assetHistory.length > 0 ?
                    ((assetHistory[assetHistory.length - 1].value - assetHistory[0].value) / assetHistory[0].value * 100) : 0,
                currency: currency
            };

            console.log(`Successfully loaded ${name} data:`, {
                assetHistory: assetHistory.length,
                initialValue: result.initialValue,
                currentValue: result.currentValue,
                return: result.return
            });

            return result;
        } catch (error) {
            console.error(`Error creating benchmark asset history for ${name}:`, error);
            return null;
        }
    }

    // Load all agents data with caching
    async loadAllAgentsData() {
        const startTime = performance.now();
        console.log('Starting to load all agents data...');

        // Try to load from cache first or Cache miss or disabled - fall back to live calculation
        console.log('⚠ Cache miss - performing live calculation (slow path)');
        const calcStartTime = performance.now();

        const agents = await this.loadAgentList();
        console.log('Found agents:', agents);
        const allData = {};

        for (const agent of agents) {
            console.log(`Loading data for ${agent}...`);
            const data = await this.loadAgentData(agent);
            if (data) {
                allData[agent] = data;
                console.log(`Successfully added ${agent} to allData`);
            } else {
                console.log(`Failed to load data for ${agent}`);
            }
        }

        console.log('Final allData:', Object.keys(allData));
        this.agentData = allData;

        // Load benchmark data (QQQ for US, SSE 50 for A-shares)
        const benchmarkData = await this.loadBenchmarkData();
        if (benchmarkData) {
            allData[benchmarkData.name] = benchmarkData;
            console.log(`Successfully added ${benchmarkData.name} to allData`);
        }

        const calcTime = performance.now() - calcStartTime;
        const totalTime = performance.now() - startTime;

        return allData;
    }

    // Get current holdings for an agent (latest position)
    getCurrentHoldings(agentName) {
        const data = this.agentData[agentName];
        if (!data || !data.positions || data.positions.length === 0) return null;

        const latestPosition = data.positions[data.positions.length - 1];
        return latestPosition && latestPosition.positions ? latestPosition.positions : null;
    }

    // Get trade history for an agent
    getTradeHistory(agentName) {
        const data = this.agentData[agentName];
        if (!data) {
            console.log(`[getTradeHistory] No data for agent: ${agentName}`);
            return [];
        }

        console.log(`[getTradeHistory] Agent: ${agentName}, Total positions: ${data.positions.length}`);

        const allActions = data.positions.filter(p => p.this_action);
        console.log(`[getTradeHistory] Positions with this_action: ${allActions.length}`);

        const trades = data.positions
            .filter(p => p.this_action && p.this_action.action !== 'no_trade')
            .map(p => ({
                date: p.date,
                action: p.this_action.action,
                symbol: p.this_action.symbol,
                amount: p.this_action.amount
            }))
            .reverse(); // Most recent first

        console.log(`[getTradeHistory] Actual trades (excluding no_trade): ${trades.length}`);
        console.log(`[getTradeHistory] First 3 trades:`, trades.slice(0, 3));

        return trades;
    }

    // Format number as currency
    formatCurrency(value) {
        const marketConfig = this.getMarketConfig();
        const currency = 'CNY' // marketConfig ? marketConfig.currency : 'CNY';
        const locale = 'zh-CN' // this.currentMarket = 'zh-CN' // === 'cn' ? 'zh-CN' : 'en-US' ;

        return new Intl.NumberFormat(locale, {
            style: 'currency',
            currency: currency,
            minimumFractionDigits: 2
        }).format(value);
    }

    // Format percentage
    formatPercent(value) {
        const sign = value >= 0 ? '+' : '';
        return `${sign}${value.toFixed(2)}%`;
    }

    // // Get nice display name for agent
    // getAgentDisplayName(agentName) {
    //     const displayName = window.configLoader.getDisplayName(agentName, this.currentMarket);
    //     if (displayName) return displayName;

    //     // Fallback to legacy names
    //     const names = {
    //         'gemini-2.5-flash': 'Gemini-2.5-flash',
    //         'qwen3-max': 'Qwen3-max',
    //         'MiniMax-M2': 'MiniMax-M2',
    //         'gpt-5': 'GPT-5',
    //         'deepseek-chat-v3.1': 'DeepSeek-v3.1',
    //         'claude-3.7-sonnet': 'Claude 3.7 Sonnet',
    //         'QQQ Invesco': 'QQQ ETF',
    //         'SSE 50 Index': 'SSE 50 Index' 
    //     };
    //     return names[agentName] || agentName;
    // }

    // 修复bug Repeat similar normalization for getAgentDisplayName and getAgentBrandColor
    getAgentDisplayName(agentName) {
        const display = window.configLoader.getDisplayName(agentName, this.currentMarket);
        if (display) return display;

        const normalizedName = this.getAgentIconKey(agentName);
        const fallbackDisplay = window.configLoader.getDisplayName(normalizedName, this.currentMarket);
        if (fallbackDisplay) return fallbackDisplay;

        // Legacy
        const names = {
            'glm-4.5-air': 'GLM 4.5 air',
            'glm-4.5-flash': 'GLM 4.5 flash',
            'gpt-oss-120b': 'gpt-oss-120b',
            'qwen3-235b-a22b': 'qwen3-235b-a22b',
            // Add others
            'SSE 50 Index': 'SSE 50 Index'
        };
        return names[normalizedName] || normalizedName;
    }

    // Get icon for agent (SVG file path)  获得走势图的agent icon
    getAgentIcon(agentName) { 
        // Try full agentName first (matches YAML folder)
        const icon = window.configLoader.getIcon(agentName, this.currentMarket);
        //const normalizedName = agentName.split('/').pop();  // e.g., "agent_data_astock/ZSG_17_day/glm-4.5-flash" -> "glm-4.5-flash"
        //const icon = window.configLoader.getIcon(normalizedName, this.currentMarket);
        if (icon) return icon;

        // Fallback to normalized name 修复走势图 icon bug
        const normalizedName = this.getAgentIconKey(agentName);
        const fallbackIcon = window.configLoader.getIcon(normalizedName, this.currentMarket);
        if (fallbackIcon) return fallbackIcon;

        // Fallback to legacy icons
        const icons = {
            'gemini-2.5-flash': './figs/google.svg',
            'qwen3-max': './figs/qwen.svg',
            'MiniMax-M2': './figs/minimax.svg',
            'gpt-5': './figs/openai.svg',
            'claude-3.7-sonnet': './figs/claude-color.svg',
            'deepseek-chat-v3.1': './figs/deepseek.svg',
            'QQQ Invesco': './figs/stock.svg',
            'SSE 50 Index': './figs/stock.svg'
        };
        return icons[agentName] || './figs/stock.svg';
    }

    // // Get agent name without version suffix for icon lookup
    // getAgentIconKey(agentName) {
    //     // This method is kept for backward compatibility
    //     return agentName;
    // }

    // 修复无icon bug Get agent name without version suffix for icon lookup (existing, but enhance for full paths)
    getAgentIconKey(agentName) {
        return agentName.split('/').pop();  // e.g., "agent_data_astock/ZSG_17_day/glm-4.5-flash" -> "glm-4.5-flash"
    }

    // Get icon for agent
    getAgentIcon(agentName) {
        // Try full name first
        console.log(`[getAgentIcon] Input: ${agentName}`);
        let icon = window.configLoader.getIcon(agentName, this.currentMarket);
        if (icon) {
        console.log(`[getAgentIcon] Found with full: ${icon}`);
        return icon;
        }

        // Normalize and try again
        const normalizedName = this.normalizeAgentName(agentName);
        icon = window.configLoader.getIcon(normalizedName, this.currentMarket);
        console.log(`[getAgentIcon] Found with normalized: ${icon}`);
        if (icon) return icon;

        // Legacy fallbacks (based on your config.yaml)
        const icons = {
            'glm-4.5-air': './figs/zhipu-color.svg',
            'glm-4.5-flash': './figs/zhipu-color.svg',
            'gpt-oss-120b': './figs/openai.svg',
            'qwen3-235b-a22b': './figs/qwen.svg',
            // Add more if needed
            'SSE 50 Index': './figs/stock.svg'
        };
        return icons[normalizedName] || './figs/stock.svg';  // Default icon
    }

    // // Get brand color for agent
    // getAgentBrandColor(agentName) {
    //     const color = window.configLoader.getColor(agentName, this.currentMarket);
    //     console.log(`[getAgentBrandColor] agentName: ${agentName}, market: ${this.currentMarket}, color: ${color}`);
    //     if (color) return color;

    //     // Fallback to legacy colors
    //     const colors = {
    //         'gemini-2.5-flash': '#8A2BE2',
    //         'qwen3-max': '#0066ff',
    //         'MiniMax-M2': '#ff0000',
    //         'gpt-5': '#10a37f',
    //         'deepseek-chat-v3.1': '#4a90e2',
    //         'claude-3.7-sonnet': '#cc785c',
    //         'QQQ Invesco': '#ff6b00',
    //         'SSE 50 Index': '#e74c3c'
    //     };
    //     return colors[agentName] || null;
    // }

    getAgentBrandColor(agentName) {
        const color = window.configLoader.getColor(agentName, this.currentMarket);
        if (color) return color;

        const normalizedName = this.getAgentIconKey(agentName);
        const fallbackColor = window.configLoader.getColor(normalizedName, this.currentMarket);
        if (fallbackColor) return fallbackColor;

        // Legacy
        const colors = {
            'glm-4.5-air': '#6610f2',
            'glm-4.5-flash': '#6610f2',
            'gpt-oss-120b': '#00ffcc',
            'qwen3-235b-a22b': '#00d4ff',
            // Add others
            'SSE 50 Index': '#e74c3c'
        };
        return colors[normalizedName] || null;
    }

}

// Export for use in other modules and expose globally
window.DataLoader = DataLoader;
