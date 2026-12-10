class LaunchSimulationPage {
    constructor() {
        this.settings = null;
        this.running = false;
        this.saving = false;
        this.mount();
        this.load();
    }

    mount() {
        document.getElementById('launchContent').innerHTML = `
          <div class="toolbar launch-tabs" role="group" aria-label="设置模块">
            <button type="button" data-tab="trading" aria-controls="launchTrading" aria-pressed="true">交易设置</button>
            <button type="button" data-tab="prediction" aria-controls="launchPrediction" aria-pressed="false">预测设置</button>
            <button type="button" id="openTerminal" aria-controls="simTerminal" hidden>查看运行日志</button>
          </div>
          <p class="status" id="launchStatus" role="status">正在读取模拟设置…</p>
          <div id="launchSettings" hidden>
            <div class="workspace-layout launch-layout" id="launchTrading" data-panel="trading">
              <section class="workspace-pane rule-block" aria-labelledby="tradingRules" tabindex="0">
                <h2 id="tradingRules">交易规则</h2>
                <div class="launch-fields">
                  <label class="launch-field">开始日期 <input name="date_range.init_date" type="date"></label>
                  <label class="launch-field">结束日期 <input name="date_range.end_date" type="date"></label>
                  <label class="launch-field">初始资金 <input name="agent_config.initial_cash" type="number" min="0" step="any"></label>
                  <label class="launch-field">自选标的 <select name="log_config.Ashare_symbols" id="ashareSymbolsSelect"></select></label>
                </div>
                <details class="launch-advanced">
                  <summary>高级设置</summary>
                  <div class="launch-fields">
                    <label class="launch-field">最大 Agent 步数 <input name="agent_config.max_steps" type="number" min="1"></label>
                    <label class="launch-field">最大重试次数 <input name="agent_config.max_retries" type="number" min="0"></label>
                    <label class="launch-field">重试间隔（秒） <input name="agent_config.base_delay" type="number" min="0" step="any"></label>
                    <label class="launch-field full">交易日志目录 <input name="log_config.model_data_path" type="text"></label>
                    <label class="launch-field full">行情数据目录 <input name="log_config.Ashare_data_path" type="text"></label>
                  </div>
                </details>
                <section class="launch-prompt-box" aria-labelledby="tradingPrompts">
                  <h3 id="tradingPrompts">运行提示词</h3>

                  <h4>交易策略提示词</h4><div id="strategyPromptOptions" class="launch-prompt-options"></div>
                  <h4>日志格式提示词</h4><div id="journalPromptOptions" class="launch-prompt-options"></div>
                </section>
              </section>
              <div class="workspace-pane pane-fill rule-block">
                <div class="pane-content launch-run-content pane-sections" role="region" aria-label="交易模型与运行输出" tabindex="0">
                  <section aria-labelledby="tradingModelHeading">
                    <header class="section-bar"><h2 id="tradingModelHeading">交易模型</h2><button type="button" data-add-model="trading">添加模型</button></header>
                    <div id="tradingModels"></div>

                  </section>
                  <section class="rule-block launch-terminal" id="simTerminal" aria-labelledby="terminalHeading" hidden>
                    <header class="section-bar"><h2 id="terminalHeading">运行输出</h2><button type="button" id="closeTerminal">关闭日志</button></header>
                    <pre class="log-output" id="simOutput" role="log" tabindex="0"></pre>
                  </section>
                </div>
                <div class="toolbar launch-actions">
                  <button type="button" data-save="trading">保存交易设置</button>
                  <button type="button" id="runSimulation">开始交易</button>
                </div>
              </div>
            </div>
            <div class="workspace-layout launch-layout" id="launchPrediction" data-panel="prediction" hidden>
              <section class="workspace-pane rule-block" aria-labelledby="predictionRules" tabindex="0">
                <h2 id="predictionRules">预测规则</h2>
                <div class="launch-fields">
                  <label class="launch-field full">指定预测日期（留空时使用日期范围） <input name="prediction_date" type="date"></label>
                  <label class="launch-field">预测范围开始 <input name="prediction_start_date" type="date"></label>
                  <label class="launch-field">预测范围结束 <input name="prediction_end_date" type="date"></label>
                  <label class="launch-field">回看交易日数 <input name="history_days" type="number" min="60" max="250" required></label>
                  <label class="launch-field">新闻检索 <select name="news.mode"><option value="tavily_live">启用</option><option value="disabled">关闭</option></select></label>
                  <div class="toolbar launch-field full">
                    <button type="button" id="predictionSymbolsButton">配置预测标的</button>
                    <span id="predictionSymbolsSummary"></span>
                  </div>
                </div>
                <details class="launch-advanced">
                  <summary>高级设置</summary>
                  <div class="launch-fields">
                    <label class="launch-field">模型并发数 <input name="concurrency" type="number" min="1" max="32" required></label>
                    <label class="launch-field">单次预测最大模型轮数 <input name="max_agent_steps" type="number" min="1" max="20" required></label>
                    <label class="launch-field">新闻最大条数 <input name="news.max_results" type="number" min="1" max="20" required></label>
                    <label class="launch-field">单条新闻摘要字数 <input name="news.max_content_chars" type="number" min="0" max="10000" required></label>
                  </div>
                </details>
                <section class="launch-prompt-box" aria-labelledby="predictionPrompts">
                  <h3 id="predictionPrompts">预测风格</h3>

                  <div id="predictionPromptOptions" class="launch-prompt-options"></div>
                </section>
              </section>
              <div class="workspace-pane pane-fill rule-block">
                <div class="pane-content launch-run-content pane-sections" role="region" aria-label="预测模型与运行输出" tabindex="0">
                  <section aria-labelledby="predictionModelHeading">
                    <header class="section-bar"><h2 id="predictionModelHeading">预测模型</h2><button type="button" data-add-model="prediction">添加模型</button></header>
                    <div id="predictionModels"></div>

                  </section>
                </div>
                <div class="toolbar launch-actions">
                  <button type="button" data-save="prediction">保存预测设置</button>
                  <button type="button" id="runPrediction">开始预测</button>
                </div>
              </div>
            </div>
          </div>
          <p class="toast" id="launchNotice" role="status"></p>
          <dialog class="modal-sheet" id="modelModal" aria-labelledby="modelModalTitle">
            <header class="modal-head"><h2 id="modelModalTitle">添加模型</h2><button type="button" data-close-model>关闭</button></header>
            <form class="modal-form" id="modelForm">
              <label>模型名称 <input name="name" required autofocus></label>
              <label>Base model <input name="basemodel" required></label>
              <label>Signature <input name="signature"></label>
              <label>API Base URL <input name="openai_base_url"></label>
              <label id="modelApiFormatField" hidden>接口格式 <select name="api_format">
                <option value="gpt">OpenAI Chat Completions</option><option value="claude">Anthropic Messages</option>
              </select></label>
              <label>密钥环境变量名 <input name="api_key_env" pattern="[A-Za-z_][A-Za-z0-9_]*" aria-describedby="modelEnvHint"></label>
              <p class="form-hint" id="modelEnvHint">留空会自动生成变量名。实际密钥请填入项目根目录的 <code>.env</code>。</p>
              <div class="toolbar modal-actions"><button type="button" data-close-model>取消</button><button type="submit">添加模型</button></div>
            </form>
          </dialog>
          <dialog class="modal-sheet" id="predictionSymbolsModal" aria-labelledby="symbolsModalTitle">
            <header class="modal-head"><h2 id="symbolsModalTitle">预测标的</h2><button type="button" data-close-symbols>关闭</button></header>
            <form class="modal-form" id="predictionSymbolsForm">
              <label>标的类型 <select id="predictionAssetType" autofocus><option value="stock">股票</option><option value="index">指数</option><option value="etf">ETF</option></select></label>
              <label>从已有标的组载入 <select id="predictionGroupSelect"><option value="">手工输入</option></select></label>
              <label>预测代码 <textarea id="predictionSymbolsInput" rows="6" placeholder="每行一个代码，或用逗号分隔" required></textarea></label>
              <p class="form-hint">可继续增删代码。保存预测设置时会一起写入配置。</p>
              <p class="status error" id="predictionSymbolsError" role="alert" hidden></p>
              <div class="toolbar modal-actions"><button type="button" data-close-symbols>取消</button><button type="submit">应用标的</button></div>
            </form>
          </dialog>`;
        document.querySelectorAll('.launch-tabs [data-tab]').forEach(button => {
            button.addEventListener('click', () => this.switchTab(button));
        });
        document.querySelectorAll('[data-save]').forEach(button => {
            button.addEventListener('click', () => this.save(button.dataset.save));
        });
        document.querySelectorAll('[data-add-model]').forEach(button => {
            button.addEventListener('click', () => this.addModel(button.dataset.addModel));
        });
        document.getElementById('runSimulation').addEventListener('click', () => this.run('trading'));
        document.getElementById('runPrediction').addEventListener('click', () => this.run('prediction'));
        document.getElementById('openTerminal').addEventListener('click', () => this.showTerminal());
        document.getElementById('closeTerminal').addEventListener('click', () => {
            document.getElementById('simTerminal').hidden = true;
            const button = document.getElementById('openTerminal');
            button.hidden = false;
            button.focus();
        });
        document.getElementById('modelForm').addEventListener('submit', event => {
            event.preventDefault();
            this.saveModelModal();
        });
        document.getElementById('predictionSymbolsForm').addEventListener('submit', event => {
            event.preventDefault();
            this.savePredictionSymbols();
        });
        document.getElementById('predictionSymbolsButton').addEventListener('click', () => this.openPredictionSymbols());
        document.querySelectorAll('[data-close-model], [data-close-symbols]').forEach(button => {
            button.addEventListener('click', () => button.closest('dialog').close());
        });
        document.getElementById('launchSettings').addEventListener('click', event => {
            const button = event.target.closest('[data-remove-model]');
            if (button) this.removeModel(button.dataset.removeModel, Number(button.dataset.index));
        });
    }

    async load() {
        const status = document.getElementById('launchStatus');
        try {
            const response = await fetch('/launch-settings', {cache: 'no-store'});
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.error || `HTTP ${response.status}`);
            this.settings = result.data;
            await this.loadTradingWatchlists();
            for (const section of ['trading', 'prediction']) {
                this.fillFields(section);
                this.renderModels(section);
            }
            this.renderPromptSettings();
            this.loadPredictionGroups();
            this.renderPredictionSymbolSummary();
            status.textContent = '';
            document.getElementById('launchSettings').hidden = false;
        } catch (error) {
            status.textContent = `无法读取设置：${error.message}。刷新页面可重试。`;
            status.classList.add('error');
        }
    }

    async loadTradingWatchlists() {
        const select = document.getElementById('ashareSymbolsSelect');
        const current = this.settings.trading.log_config?.Ashare_symbols || '';
        select.replaceChildren(new Option('选择自选标的', ''));
        let items = [];
        try {
            const response = await fetch('/watchlists', {cache: 'no-store'});
            const payload = await response.json();
            if (!response.ok || !payload.success) throw new Error(payload.error || '自选标的读取失败');
            items = payload.watchlists || [];
            select.append(...items.map(item => new Option(`${item.name}（${item.symbols.length} 个标的）`, item.id)));
        } catch {
            select.options[0].textContent = '自选标的读取失败';
        }
        if (current && !items.some(item => item.id === current)) select.append(new Option(`${current}（历史配置）`, current));
        select.value = current;
    }

    renderPromptSettings() {
        const options = this.settings.prompt_options || {};
        const selection = this.settings.trading.prompt_selection || {};
        for (const [key, hostId] of [['strategy', 'strategyPromptOptions'], ['journal', 'journalPromptOptions']]) {
            const selected = (selection[key] || []).map(String);
            document.getElementById(hostId).innerHTML = (options[key] || []).map(item => `<label>
              <input type="checkbox" data-prompt-kind="${key}" value="${this.escape(item.id)}" ${selected.includes(String(item.id)) ? 'checked' : ''}>
              <span>${this.escape(item.title)}</span></label>`).join('') || '暂无可选提示词。';
        }
        const current = this.settings.prediction.prompt_profile;
        document.getElementById('predictionPromptOptions').innerHTML = (options.prediction_style || []).map(item => `<label>
          <input type="radio" name="prompt_profile" value="${this.escape(item.id)}" ${String(current) === String(item.id) ? 'checked' : ''}>
          <span>${this.escape(item.title)}</span></label>`).join('') || '暂无可选预测风格。';
    }

    escape(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
    }

    switchTab(button) {
        document.querySelectorAll('.launch-tabs [data-tab]').forEach(item => item.setAttribute('aria-pressed', item === button));
        document.querySelectorAll('[data-panel]').forEach(panel => { panel.hidden = panel.dataset.panel !== button.dataset.tab; });
        const content = document.querySelector('[data-panel]:not([hidden]) .launch-run-content');
        const terminal = document.getElementById('simTerminal');
        if (terminal.parentElement !== content) content.appendChild(terminal);
    }

    async loadPredictionGroups() {
        const select = document.getElementById('predictionGroupSelect');
        try {
            const response = await fetch('/symbol-groups', {cache: 'no-store'});
            const payload = await response.json();
            if (!response.ok || !payload.success) throw new Error(payload.error || '标的组读取失败');
            const groups = payload.groups || [];
            select.append(...groups.map(group => new Option(`${group.market_label} · ${group.name}（${group.symbols.length}）`, group.id)));
            select.addEventListener('change', () => {
                const group = groups.find(item => item.id === select.value);
                if (!group) return;
                document.getElementById('predictionAssetType').value = group.market === 'etfs' ? 'etf' : 'stock';
                document.getElementById('predictionSymbolsInput').value = group.symbols.join('\n');
            });
        } catch {
            select.disabled = true;
            select.options[0].textContent = '标的组读取失败，可手工输入';
        }
    }

    openPredictionSymbols() {
        const data = this.settings.prediction;
        document.getElementById('predictionAssetType').value = data.asset_type || 'index';
        document.getElementById('predictionGroupSelect').value = '';
        document.getElementById('predictionSymbolsInput').value = (data.symbols || []).join('\n');
        document.getElementById('predictionSymbolsError').hidden = true;
        document.getElementById('predictionSymbolsModal').showModal();
    }

    savePredictionSymbols() {
        const raw = document.getElementById('predictionSymbolsInput').value;
        const symbols = [...new Set(raw.toUpperCase().split(/[\s,，;；]+/).filter(Boolean))];
        if (!symbols.length) {
            const error = document.getElementById('predictionSymbolsError');
            error.textContent = '请至少填写一个预测标的代码。';
            error.hidden = false;
            return;
        }
        this.settings.prediction.asset_type = document.getElementById('predictionAssetType').value;
        this.settings.prediction.symbols = symbols;
        this.renderPredictionSymbolSummary();
        document.getElementById('predictionSymbolsModal').close();
    }

    renderPredictionSymbolSummary() {
        const {asset_type, symbols} = this.settings.prediction;
        const label = {stock: '股票', index: '指数', etf: 'ETF'}[asset_type || 'index'];
        document.getElementById('predictionSymbolsSummary').textContent = `${label || asset_type} · ${symbols?.length ?? 0} 个标的`;
    }

    fillFields(section) {
        const panel = document.querySelector(`[data-panel="${section}"]`);
        for (const input of panel.querySelectorAll('[name]')) {
            const value = input.name.split('.').reduce((node, key) => node?.[key], this.settings[section]);
            if (input.type === 'date' && /^\d{8}$/.test(String(value || ''))) {
                const date = String(value);
                input.value = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
            } else {
                input.value = value ?? '';
            }
        }
    }

    envName(section, model, index) {
        if (model.api_key_env) return model.api_key_env;
        const slug = String(model.signature || model.name || `model_${index}`).toUpperCase()
            .replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || `MODEL_${index}`;
        return `${section === 'trading' ? 'DIAI_SIM' : 'DIAI_PREDICT'}_${slug}_${index}_API_KEY`;
    }

    renderModels(section, openIndices = []) {
        const host = document.getElementById(`${section}Models`);
        const models = this.settings[section].models || [];
        host.innerHTML = models.map((model, index) => {
            model.api_key_env = this.envName(section, model, index);
            const e = value => this.escape(value);
            const enabled = model.enabled !== false;
            return `<details class="launch-model" data-index="${index}" ${openIndices.includes(index) ? 'open' : ''}>
              <summary><span data-model-title>${e(model.name || `模型 ${index + 1}`)}</span> <small data-model-state>${enabled ? '（已启用）' : '（已停用）'}</small></summary>
              <div class="toolbar launch-model-controls">
                <label><input type="checkbox" data-model-field="enabled" ${enabled ? 'checked' : ''}>启用</label>
                <button type="button" class="danger" data-remove-model="${section}" data-index="${index}">移除模型</button>
              </div>
              <div class="launch-fields">
                <label class="launch-field">模型名称 <input data-model-field="name" value="${e(model.name)}"></label>
                <label class="launch-field">Base model <input data-model-field="basemodel" value="${e(model.basemodel)}"></label>
                <label class="launch-field">Signature <input data-model-field="signature" value="${e(model.signature)}"></label>
                <label class="launch-field">API Base URL <input data-model-field="openai_base_url" value="${e(model.openai_base_url)}"></label>
                <label class="launch-field full">密钥环境变量名
                  <input data-model-field="api_key_env" value="${e(model.api_key_env)}" pattern="[A-Za-z_][A-Za-z0-9_]*">
                  ${model.has_api_key ? '<small class="success">已检测到对应密钥。</small>' : ''}
                </label>
                ${section === 'prediction' ? `<label class="launch-field">接口格式 <select data-model-field="api_format">
                    <option value="gpt">OpenAI Chat Completions</option>
                    <option value="claude" ${model.api_format === 'claude' ? 'selected' : ''}>Anthropic Messages</option>
                  </select></label>
                  <label class="launch-field">Temperature <input type="number" step="any" data-model-field="temperature" value="${e(model.temperature)}" placeholder="0.1"></label>
                  <label class="launch-field">单轮请求超时（秒） <input type="number" min="1" step="any" data-model-field="timeout_seconds" value="${e(model.timeout_seconds)}" placeholder="90"></label>` : ''}
              </div>
            </details>`;
        }).join('') || '<p>暂无模型配置。</p>';
        host.querySelectorAll('[data-model-field="enabled"]').forEach(input => {
            input.addEventListener('change', () => {
                input.closest('details').querySelector('[data-model-state]').textContent = input.checked ? '（已启用）' : '（已停用）';
            });
        });
        host.querySelectorAll('[data-model-field="name"]').forEach(input => {
            input.addEventListener('input', () => {
                const model = input.closest('details');
                model.querySelector('[data-model-title]').textContent = input.value.trim() || `模型 ${Number(model.dataset.index) + 1}`;
            });
        });
    }

    openModels(section) {
        return [...document.querySelectorAll(`#${section}Models details[open]`)].map(item => Number(item.dataset.index));
    }

    addModel(section) {
        this.modalSection = section;
        document.getElementById('modelForm').reset();
        document.getElementById('modelApiFormatField').hidden = section !== 'prediction';
        document.getElementById('modelModal').showModal();
    }

    saveModelModal() {
        const section = this.modalSection;
        const form = document.getElementById('modelForm');
        this.collectModelFields(section);
        const models = this.settings[section].models ||= [];
        const fields = new FormData(form);
        const index = models.length;
        const model = {
            name: fields.get('name').trim(), basemodel: fields.get('basemodel').trim(),
            signature: fields.get('signature').trim() || `model_${index + 1}`,
            enabled: true, openai_base_url: fields.get('openai_base_url').trim(), api_key_env: fields.get('api_key_env').trim(),
        };
        if (section === 'prediction') model.api_format = fields.get('api_format');
        model.api_key_env = this.envName(section, model, index);
        models.push(model);
        this.renderModels(section, [...this.openModels(section), index]);
        document.getElementById('modelModal').close();
        document.querySelector(`#${section}Models details[data-index="${index}"] summary`)?.focus();
    }

    removeModel(section, index) {
        this.collectModelFields(section);
        const open = this.openModels(section).filter(item => item !== index).map(item => item > index ? item - 1 : item);
        this.settings[section].models.splice(index, 1);
        this.renderModels(section, open);
        document.querySelector(`[data-add-model="${section}"]`)?.focus();
    }

    collectModelFields(section) {
        for (const card of document.querySelectorAll(`#${section}Models details`)) {
            const index = Number(card.dataset.index);
            const model = this.settings[section].models[index];
            for (const input of card.querySelectorAll('[data-model-field]')) {
                let value = input.type === 'checkbox' ? input.checked : input.value.trim();
                if (input.type === 'number' && value !== '') value = Number(value);
                model[input.dataset.modelField] = value;
            }
            model.api_key_env = this.envName(section, model, index);
        }
    }

    collect(section) {
        const panel = document.querySelector(`[data-panel="${section}"]`);
        const data = this.settings[section];
        for (const input of panel.querySelectorAll('[name]')) {
            if (input.type === 'radio' && !input.checked) continue;
            const keys = input.name.split('.');
            let node = data;
            for (const key of keys.slice(0, -1)) node = node[key] ||= {};
            let value = input.value;
            if (input.type === 'number') value = value === '' ? null : Number(value);
            if (input.tagName === 'SELECT' && (value === 'true' || value === 'false')) value = value === 'true';
            node[keys.at(-1)] = value;
        }
        if (section === 'trading') {
            data.prompt_selection = {strategy: [], journal: []};
            panel.querySelectorAll('[data-prompt-kind]:checked').forEach(input => data.prompt_selection[input.dataset.promptKind].push(input.value));
        }
        this.collectModelFields(section);
        return data;
    }

    validate(section) {
        const panel = document.querySelector(`[data-panel="${section}"]`);
        const invalid = panel.querySelector('input:invalid, select:invalid');
        if (!invalid) return true;
        const model = invalid.closest('details');
        if (model) model.open = true;
        return invalid.reportValidity();
    }

    setBusy() {
        const busy = this.saving || this.running;
        document.querySelectorAll('#launchSettings :is(button, input, select):not(#closeTerminal)').forEach(element => { element.disabled = busy; });
    }

    async save(section, quiet = false) {
        if (this.saving || !this.validate(section)) return false;
        const data = this.collect(section);
        this.saving = true;
        this.setBusy();
        this.notice('正在保存设置…');
        try {
            const response = await fetch('/launch-settings', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({section, data}),
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.error || `HTTP ${response.status}`);
            this.renderModels(section, this.openModels(section));
            if (!quiet) this.notice('设置已保存。');
            return true;
        } catch (error) {
            this.notice(`保存失败：${error.message}`, true);
            return false;
        } finally {
            this.saving = false;
            this.setBusy();
        }
    }

    async run(section) {
        if (this.saving || this.running || !this.validate(section)) return;
        const data = this.collect(section);
        const trading = section === 'trading';
        const enabled = (data.models || []).filter(model => model.enabled !== false);
        if (!enabled.length) {
            this.notice(trading ? '请至少启用一个交易模型。' : '请至少启用一个预测模型。', true);
            return;
        }
        if (!trading && !data.symbols?.length) {
            this.notice('请先配置至少一个预测标的。', true);
            return;
        }
        const title = trading ? '模拟交易' : '预测任务';
        const scope = trading ? `${enabled.length} 个交易模型` : `${data.symbols.length} 个预测标的 · ${enabled.length} 个模型`;
        if (!window.confirm(`即将启动${title}（${scope}）。是否继续？`)) return;
        this.running = true;
        try {
            if (await this.save(section, true)) {
                await this.streamTask(trading ? '/run-agent' : '/run-prediction',
                    trading ? {config_path: 'configs/trading/config.json'} : {}, title);
            }
        } finally {
            this.running = false;
            this.setBusy();
        }
    }

    showTerminal() {
        const terminal = document.getElementById('simTerminal');
        document.getElementById('openTerminal').hidden = true;
        terminal.hidden = false;
        terminal.scrollIntoView({block: 'nearest'});
        document.getElementById('simOutput').focus({preventScroll: true});
    }

    async streamTask(url, payload, title) {
        const output = document.getElementById('simOutput');
        output.textContent = '正在启动…\n';
        this.showTerminal();
        try {
            const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
            if (!response.ok) {
                const result = await response.json().catch(() => ({}));
                throw new Error(result.error || `HTTP ${response.status}`);
            }
            if (!response.body) throw new Error('当前浏览器无法读取任务日志');
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let failed = false;
            let completed = false;
            function handleLine(line) {
                if (!line.startsWith('data:')) return;
                const raw = line.slice(5).trim();
                if (raw === '[DONE]') {
                    completed = true;
                    return;
                }
                const event = JSON.parse(raw);
                const text = event.message || event.line;
                if (event.type === 'error') failed = true;
                if (text) {
                    output.append(`${text}\n`);
                    output.scrollTop = output.scrollHeight;
                }
            }
            while (true) {
                const {value, done} = await reader.read();
                buffer += decoder.decode(value, {stream: !done});
                const lines = buffer.split('\n');
                buffer = lines.pop();
                lines.forEach(handleLine);
                if (done) break;
            }
            if (buffer) handleLine(buffer);
            if (!completed) throw new Error('任务日志提前结束');
            this.notice(failed ? `${title}发生错误，请查看运行日志。` : `${title}已结束。`, failed);
        } catch (error) {
            output.append(`\n运行失败：${error.message}\n`);
            this.notice(`运行失败：${error.message}`, true);
        }
    }

    notice(message, error = false) {
        const node = document.getElementById('launchNotice');
        node.textContent = message;
        node.classList.toggle('error', error);
        clearTimeout(this.noticeTimer);
        this.noticeTimer = setTimeout(() => { node.textContent = ''; }, 4500);
    }
}

window.launchSimulationPage = new LaunchSimulationPage();
