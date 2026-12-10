# 预测与模拟交易配置

| 文件（相对于 `configs/`） | 用途 |
| --- | --- |
| `prediction/config.json` | 预测日期、模式、行情路径、历史窗口、并发数、新闻和输出目录 |
| `prediction/models.json` | 预测模型、启用状态、接口、密钥变量名及超时重试参数 |
| `prediction/symbols.json` | 要预测的标的代码列表 `symbols` |
| `prediction/prompt.json` | 可供 `prompt_profile` 选择的预测风格 |
| `trading/config.json` | 交易日期、初始资金、交易代理、数据目录和提示词选择 |
| `trading/models.json` | 交易模型、账户签名、启用状态及接口设置 |
| `trading/symbols.json` | `Ashare_symbols` 选择的交易标的组或自选池名称 |
| `trading/watchlists/*.json` | 网页维护的自选池 |
| `trading/prompt.json`、`trading/journal.json` | 可选的交易策略与复盘提示词 |
| `display/config.yaml` | 网页的市场、历史账户、图表和缓存设置 |

在项目根目录启动网页服务后，可在「开始模拟」编辑两套运行设置，在提示词页面编辑预测风格、交易策略和复盘模板。模型文件的 `api_key_env` 填写环境变量名，密钥值放在项目根目录的 `.env` 或进程环境中。新闻搜索的变量名示例见 `prediction/.env.example`。

```bash
python docs/bs_server.py 8888
python -m predict_v2.main --mode validate --date 20261023
python main_client.py
```

两条命令行入口也支持自定义单文件配置，分别使用 `--config <路径>` 和 `main_client.py <路径>`。仅发布静态网页时，将 `configs/display/config.yaml` 复制到发布目录的根目录。本地网页服务会直接提供该配置。
