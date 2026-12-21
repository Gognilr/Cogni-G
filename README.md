# 工智策（Cogni-G）

> 面向化工与流程工业的本地保密工艺智能决策桌面端（Electron + TypeScript + SQLite + 本地冻结 Python ML 侧车 + 独立离线外发网关）。

---

## 核心定位与安全边界

- **敏感工艺数据不出厂**：工艺结构、DCS/LIMS 实测数据、字段字典、规则边界与本厂训练模型全部存储于本地 SQLite 与本机受控目录；外发云端大模型前强制经过六层白名单脱敏投影与人工外发预览确认，严禁携带未脱敏真值、位号或工厂文档出境。
- **离线双机物理隔离**：支持在线直连与离线双机两种部署形态；在物理隔离场景下，主程序导出脱敏 `.cdp` 请求包，由独立程序 **工智策·外发网关（`CdpGateway`）** 在外网机执行流式模型调用并生成 `.cdpr` 回包，导回主程序本地逆向还原与安全规则校验。
- **只出建议、不下发控制指令**：系统所有推理、多方案比选、放大推演与报告均明确标注为工程参考建议，不直接接入 DCS 控制回路。
- **前台极简、后台专业**：面向现场工程师隐藏复杂算法参数配置，在后台静默编排物料衡算与粗差协调、稳态检测、目标反推、局部灵敏度、样本稀疏区诊断、因果发现与异常根因检索等专业引擎；依赖本厂 ML 权重的引擎仅在本工艺存在经回测合格上岗（`QUALIFIED` + `active`）的本厂模型时运行，不随包附带合成模型。

---

## 仓库目录结构

```text
Cogni-G/
├── src/                  # 主程序源码（Electron 主进程、Preload、服务层、SQLite 仓储、渲染层）
├── ml/                   # 本地 Python 机器学习与机理引擎侧车（PyInstaller 冻结为独立可执行文件）
├── CdpGateway/           # 独立离线外发网关 Electron 应用（处理 .cdp -> 云端模型 -> .cdpr）
├── resources/            # 随包静态资源（19 个行业工艺包 .cgpack、字体与默认配置）
├── build/                # NSIS 安装/卸载脚本（Windows 中文路径与数据保护护栏）
├── scripts/              # 构建、打包、ML 供应链接封签、注册机、安全与契约校验脚本
├── test/                 # 核心单元测试、V1.0.0 聚合审计回归与 UI 冒烟套件
├── docs/                 # 精简核心文档（架构、核心裁定、路线图、工程基线与协作契约）
├── README.md             # 项目总览（本文件）
├── AGENTS.md / CLAUDE.md # AI 工程协作入口
└── package.json          # 主程序依赖、打包配置与精简两级门禁脚本
```

---

## 本地环境要求

工具链版本已精确锁定（见 [docs/CURRENT_BASELINE.md](docs/CURRENT_BASELINE.md)）：

- **Node.js**：`24.14.1`（npm `11.11.0`）
- **Electron**：`43.2.0`（主程序与 `CdpGateway` 保持一致）
- **Python（ML 侧车）**：`3.11.9`（x64，依赖锁定于 `ml/requirements.lock`，PyInstaller `6.21.0`）
- **操作系统**：Windows 10/11 x64（主交付目标）

---

## 快速开始

### 1. 安装依赖

```bash
npm ci
npm --prefix CdpGateway ci
```

如需运行或冻结本地 Python ML 侧车：

```bash
python -m venv ml/.venv
ml/.venv/Scripts/python.exe -m pip install --require-hashes -r ml/requirements.lock
```

### 2. 开发与构建

```bash
# 冷构建渲染层（Vite）与主进程（TypeScript）
npm run build

# 启动主程序（开发环境）
npm start

# 启动或测试外发网关
npm --prefix CdpGateway test
```

### 3. 质量门禁（两级体系）

```bash
# 日常完整提交门（约 3–4 分钟：编译 + 静态安全 + IPC 契约 + 高危安全门 + 聚合回归 + 1180 主单测 + 网关测试 + 文档门）
npm run verify

# 快速 PR 门（约 20 秒）
npm run ci:pr

# 发版前 UI 冒烟测试（约 2.5 分钟）
npm run test:ui
```

### 4. 打包与发布

- **未签名功能测试包（用于实机验证，不要求 clean Git）**：通过 `scripts/prepare-fieldtest-ml-staging.js` 与 `scripts/electron-builder-fieldtest.cjs` 构建。
- **正式封签发布门（要求完全 clean 的 Git 提交与受控离线 wheelhouse）**：

```bash
npm run verify:release
```

- **独立注册机编译（内部签发使用，不含私钥）**：

```bash
npm run build:license-tool
```

---

## 核心文档索引

- [当前工程基线与版本锁](docs/CURRENT_BASELINE.md)
- [产品路线图与 v1.0.0 发版状态](docs/ROADMAP.md)
- [系统架构说明](docs/ARCHITECTURE.md)
- [核心产品裁定与安全铁律](docs/DECISIONS.md)
- [AI 工程协作契约](docs/AI_ENGINEERING_CONTRACT.md)
- [仓库代码导览](docs/reference/AGENT_REPO_GUIDE.md)
- [长效专题设计](docs/specs/)（工艺图谱可视化增强、经济模块暂时下线底账）

---

## 交付与验收边界声明

本仓库源码门禁通过（`npm run verify` exit 0）仅代表**代码实现与本地测试基线通过**，不自动等同于现场生产验收或正式商业签发；正式发布须另行完成实机装机测试、代码数字签名、SBOM/provenance 校验及负责人签字放行。
