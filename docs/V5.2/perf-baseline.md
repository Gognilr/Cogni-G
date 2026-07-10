# 性能基线报告

生成时间：2026-07-10T10:24:09.696Z

## 一、结论

本报告是 V5.2 P1 的本机性能基线，使用隔离 `userData` 启动 Electron，并在 smoke 模式下跳过 ML 服务自启动。结果只做趋势记录，不进入阻断门。

| 指标 | 数值 |
| --- | --- |
| 平台 | win32 10.0.26200 x64 |
| CPU | 16 x 13th Gen Intel(R) Core(TM) i5-13400 |
| 内存 | 32 GB |
| Node | v20.19.0 |
| Electron | 28.3.3 |
| 隔离 userData | C:\Users\ADMINI~1\AppData\Local\Temp\gzt_perf_1783679049695 |
| launch → firstWindow | 924 ms |
| 等待初始化表单 | 451 ms |
| 初始化管理员 → 主界面 | 4072 ms |
| launch → 主界面可用 | 6037 ms |

## 二、场景耗时

| 场景 | 类型 | 状态 | 耗时 | DOM 节点/API 明细 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 首次打开首页 | route | ok | 31 ms | nodes=28, text=20 |  |
| 首次进入图谱 | route | ok | 731 ms | nodes=415, text=474 |  |
| 首次进入 ML 监控 | route | ok | 41 ms | nodes=97, text=457 |  |
| 首次进入经济中心 | route | ok | 19 ms | nodes=25, text=86 |  |
| 经济中心核算 API | api | ok | 4 ms | {"taskId":2,"createdForBaseline":true,"ok":true,"inner_ms":1} |  |
| 首次打开 DOE 列表 | route | ok | 34 ms | nodes=31, text=61 |  |
| DOE 列表 API | api | ok | 2 ms | {"count":0,"inner_ms":0} |  |
| 首次打开放大项目页 | route | ok | 29 ms | nodes=27, text=56 |  |
| 放大项目列表/摘要 API | api | ok | 2 ms | {"count":0,"firstProjectId":null,"summaryOk":false,"inner_ms":0} |  |

## 三、读法

- `route` 代表真实切页后的首屏可见耗时，包含页面 render 与首批异步读接口。
- `api` 代表当前隔离 demo 库上的关键读路径耗时，用来辅助定位页面慢是 UI 还是数据访问。
- `degraded` 不代表失败，只表示页面 active 已切换但通用 settle 判定未等到，需结合截图/后续 UI 专项确认。

## 四、后续建议

1. 后续每次做 R/P/S 波次前后复跑 `npm run perf:baseline`，保留 JSON 作为趋势样本。
2. P2 慢查询结果应和本报告 API 耗时交叉看：页面慢但 API 快，优先查 DOM/渲染；API 慢则查 SQL/服务层。
3. 本脚本暂不进 `npm run verify`，避免本机性能波动造成误阻断。

## 五、产物

- JSON 明细：`docs/V5.2/metrics/perf-baseline-2026-07-10.json`
- 复跑命令：`npm run perf:baseline`
