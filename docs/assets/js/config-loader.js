// Config Loader Utility
// Loads and manages the YAML configuration file

class ConfigLoader {
    constructor() {
        this.config = null;
        this.configPath = './config.yaml';
    }

    // Load the YAML configuration file
    async loadConfig() {
        if (this.config) {
            return this.config;
        }

        try {
            console.log('Loading configuration from:', this.configPath);
            const response = await fetch(this.configPath);
            if (!response.ok) {
                throw new Error(`Failed to load config: ${response.status}`);
            }

            const yamlText = await response.text();
            this.config = jsyaml.load(yamlText);
            console.log('Configuration loaded successfully:', this.config);
            console.log('【CONFIG.YAML 原始内容前300字符】：');
            console.log(yamlText.substring(0, 300));
            console.log('是否包含 markets.cn？ → ', yamlText.includes('markets') && yamlText.includes('cn'));
            return this.config;
        } catch (error) {
            console.error('Error loading configuration:', error);
            throw error;
        }
    }

    async refreshSimulationAccounts() {
        try {
            const response = await fetch('simulation-accounts', {cache: 'no-store'});
            const payload = response.ok ? await response.json() : {};
            this.simulationMarkets = Object.fromEntries((payload.groups || []).map(group => [group.id, group]));
        } catch {
            this.simulationMarkets = {};
        }
    }

    // Get all enabled agents for a specific market (or legacy global list)
    getEnabledAgents(marketId = null) {
        // If market ID provided, use market-specific agents
        if (marketId) {
            const marketConfig = this.getMarketConfig(marketId);
            if (marketConfig && marketConfig.agents) {
                return marketConfig.agents;
            }
        }

        // Fallback to legacy global agents list
        if (!this.config || !this.config.agents) {
            return [];
        }
        return this.config.agents.filter(agent => agent.enabled !== false);
    }

    // Get all agent folders (enabled only) for a specific market
    getAgentFolders(marketId = null) {
        return this.getEnabledAgents(marketId).map(agent => agent.folder);
    }


    // Get agent configuration by folder name from market or legacy config
    getAgentConfig(folderName, marketId = null) {
        const normalizedFolder = folderName.split('/').pop();
        let agentsList;
        if (marketId) {
            const marketConfig = this.getMarketConfig(marketId);
            agentsList = marketConfig && marketConfig.agents ? marketConfig.agents : [];
        } else {
            agentsList = this.config && this.config.agents ? this.config.agents : [];
        }
        return agentsList.find(a => a.folder === folderName || a.folder === normalizedFolder) || null;
    }


    // Get display name for agent
    getDisplayName(folderName, marketId = null) {
        const agent = this.getAgentConfig(folderName, marketId);
        return agent ? (agent.display_name || folderName.split('/').pop()) : folderName.split('/').pop(); //兼容性
    }

    // Get icon path for agent
    getIcon(folderName, marketId = null) {
        const agent = this.getAgentConfig(folderName, marketId);
        return agent ? agent.icon : './figs/stock.svg';
    }

    // Get color for agent
    getColor(folderName, marketId = null) {
        const agent = this.getAgentConfig(folderName, marketId);
        return agent ? agent.color : null;
    }

    // Get benchmark configuration
    getBenchmarkConfig() {
        if (!this.config || !this.config.benchmark) {
            return null;
        }
        return this.config.benchmark;
    }

    // Get data path configuration
    getDataPath() {
        if (!this.config || !this.config.data) {
            return './data';
        }
        return this.config.data.base_path;
    }

    // Get price file prefix
    getPriceFilePrefix() {
        if (!this.config || !this.config.data) {
            return 'daily_prices_';
        }
        return this.config.data.price_file_prefix;
    }

    // Get benchmark file name
    getBenchmarkFile() {
        if (!this.config || !this.config.data) {
            return 'index_daily_sse_50.json';
        }
        return this.config.data.benchmark_file;
    }

    // Get chart configuration
    getChartConfig() {
        if (!this.config || !this.config.chart) {
            return {
                default_scale: 'linear',
                max_ticks: 15,
                point_radius: 0,
                point_hover_radius: 7,
                border_width: 3,
                tension: 0.42
            };
        }
        return this.config.chart;
    }

    // Get UI configuration
    getUIConfig() {
        if (!this.config || !this.config.ui) {
            return {
                initial_value: 10000,
                max_recent_trades: 20,
                date_formats: {
                    daily: 'YYYY-MM-DD'
                }
            };
        }
        return this.config.ui;
    }

    // Get cache configuration
    getCacheConfig() {
        if (!this.config || !this.config.cache) {
            return {
                enabled: true,
                max_age_days: 7,
                show_performance_metrics: true
            };
        }
        return this.config.cache;
    }

    // Check if an agent is enabled
    isAgentEnabled(folderName) {
        const agent = this.getAgentConfig(folderName);
        return agent ? agent.enabled : false;
    }

    // Get all agents (including disabled ones)
    getAllAgents() {
        if (!this.config || !this.config.agents) {
            return [];
        }
        return this.config.agents;
    }

    // Get market configuration
    getMarketConfig(marketId) {
        if (!this.config || !this.config.markets) {
            return null;
        }
        return this.simulationMarkets?.[marketId] || this.config.markets[marketId];
    }

    // Get all enabled markets
    getEnabledMarkets() {
        if (!this.config || !this.config.markets) {
            return {};
        }
        const enabledMarkets = {...this.simulationMarkets};
        for (const [key, market] of Object.entries(this.config.markets)) {
            if (market.enabled !== false) {
                enabledMarkets[key] = market;
            }
        }
        return enabledMarkets;
    }

    populateMarketSelector(select, current) {
        const markets = this.getEnabledMarkets();
        const entries = [
            ['local:agent_data_astock/T2_2026-11', '本地模拟 T2'],
            ['sse50', 'A股（上证50）']
        ].filter(([key]) => markets[key]);
        select.replaceChildren(...entries.map(([key, label]) => new Option(label, key)));
        if (entries.some(([key]) => key === current)) select.value = current;
        if (!entries.length) select.append(new Option('暂无已启用市场', ''));
        return select.value;
    }
}

// Create a global instance
window.configLoader = new ConfigLoader();
