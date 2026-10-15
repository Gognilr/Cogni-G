# 给 ChatGPT（Codex）的开工提示词 · V6.8 安装态收口后续

你在工智策（Cogni-G）仓库 `E:\GitHub\Cogni-G`（Windows，main 分支，直接在工作区改，不开分支、不建 worktree）继续 V6.8 安装态收口的后续工作。全程中文。Claude 在额度恢复后会逐项复核你的交付，**复核前任何行都不得标 ✅**。

## 0. 先读（按序，读完再动手）
1. `AGENTS.md` → `docs/AI_ENGINEERING_CONTRACT.md` → `docs/CURRENT_BASELINE.md`（迁移 head 现为 v113）→ `docs/V6.8/list.md`（尤其 §8 末尾「安装态收口 · 2026-10-10」与 Z1 / Z2 / C1 / C2 / D2 / D3 / H1 / S1-9 各行）。
2. 本轮取证全部收据与缺陷台账：`docs/V6.8/取证/运行产物/Z1-20261010/运行记录.md`、`缺陷台账.md`（DEF-1…5、OBS-1…9 的现象 / 复现 / 证据位置）；`C2-20261010/`、`Z2-20261010/`、`S1-9-20261010/`；Z2 真人实测方案 `docs/V6.8/Z2-真人实测方案.md`。
3. 事实以源码为准；台账里的行号与结论是线索，动手前先自己读源码复核。

## 1. 环境约定（踩过的坑，照做）
- Bash 里所有 npm / node / npx / electron 命令前加 `env -u NODE_ENV`（本机系统级 NODE_ENV=production，不改系统设置）。
- 临时产物只放 `E:\CogniG-scratch\<用途>-<日期>\`，不得放 E 盘根目录，用完删大件。
- 不用 Python 改仓库文件；本机 `sed -i` 会吞 CRLF，改仓库文件用编辑工具或 node 脚本。
- 长任务（verify、seed-factory、electron-builder、PyInstaller）用 `nohup bash run.sh > /dev/null 2>&1 & disown` 脱离，只认**落盘的退出码文件**；只能有一个 verify / 一个应用实例；停 verify 要 `taskkill /T` 整棵进程树。
- 验证分级按共同契约：改代码 / 迁移 / 鉴权 / 跨模块 = D 级，必须完整 `npm run verify`（落盘 exit 0）+ `npm run test:ui`；文档改动跑 `npm run test:docs-truth`、`npm run test:doc-links`。没拿到 exit 0 不得说通过。
- **不提交、不推送**（本轮由负责人决定；若负责人明确让你提交，提交信息中文，只在 main 本地提交，不推送）。

## 2. 红线
- **不得输入、索取或记录任何 API Key / 真实密码**。真实模型的 Key 只能由负责人本人在应用里填。
- 不得改系统 / 安全设置（含运行时安全档位）。
- 审计链、仅追加触发器：除非负责人对**具体动作**当场授权，不得改写 `audit_logs`（上一轮重封 seed-db 副本的审计链是负责人当场授权的特例，不延伸）。
- 取证与测试数据一律用合成数据（`E:\CogniG-scratch\testdata-fcc`），不得使用真实厂数据。
- 不得为了让门变绿而放宽门；红了先归因再决定修产品还是升级门，反例要证明「回退修复后这条会转红，且红在指名的那一条」。

## 3. 负责人已拍板（不要再问）
- DEF-4、DEF-5 立项修复；DEF-3 一并立项（空库没历史案例所以没复现，有案例的库会复现，须先在带案例的库上复验）。
- 3 个通用工段词（催化剂再生 / 主分馏 / 吸收稳定）**不算标识**——它们是工艺包「领域背景」固定文案里的通用技术步骤词。X7 判据口径：区域与工段**编码**、设备位号、字段码、任务编码、客户自定义名称命中才算泄漏；包内固定文案不算（前提：该文案随包固定、客户不可改）。
- 真实模型：负责人会自己填 Key，调用次数 / 费用上限由负责人另行给出，**未给出之前不得发起任何真实调用**。

## 4. 任务（按序，逐项占位 ⬜→🔄 后实施，完成写 §8 记录）

### T1 DEF-4（P0）离线回包被拒
- 事实：`.cdp` 里 `task.process_code` 已是别名（`PROC_…`），网关 `buildResultEnvelope` 原样抄进回包，导入处 `src/main/ipc/task.ts` 约 469 行拿真工艺编码比对 ⇒ `OFFLINE_PROCESS_MISMATCH`。
- 要做：先写**红态门**——真实导出 .cdp → 网关自己的 `runGatewayPipeline`（桩 provider，零网络）→ 真实导入，全程不手改任何字段；先证明现状红，再修（倾向：导入处按导出时留在本机的别名映射比对 / 还原，而不是让网关知道真编码）。同时覆盖 `graph_mode=1` 与 `0` 两种回包契约；`test/v57-p16-gateway-e2e.js` 只用未别名化夹具，要升级而不是删。
- 修完在**安装态**复验（见 T6）。

### T2 DEF-5（P1）数据引擎攒不到配对
- 事实：正式空库上三步导入后 `steady_state_windows=0`、`label_pairings=0`，引擎 3 轮都报「本轮可新增 0 条」；稳态窗检测 `historianImportService.detectSteadyWindows` 只被管理员 IPC 与 seed-factory 调用。
- **先验证再设计**：在隔离库上手动跑稳态检测，看引擎能否开始涨配对（我没验过这一点，可能还有第二堵墙）。再决定方案（倾向：引擎被导入 / 化验触发时自己检测并按 S3-3「唯一且置信」规则确认窗；不得用放宽判据换绿）。
- 门要走产品真实入口：只经操作员三步导入，配对数必须涨起来；反例：删掉检测调用 → 红。注意 D2 / D1 不得被绕过（合成 / 测试来源样本仍不得训练上岗）。

### T3 DEF-3 / DEF-2：出境请求体里的历史案例
- DEF-3：历史案例条目里的「来源任务: AT-… - 任务名」没有别名化、不在标识映射清单、策略覆盖也没标。要在**带历史案例**的库（开发语料库或自建夹具）上复现并修，使 §9 判据 4（本地标识零出境、出境清单与实际内容一致）成立；新增门扫「全库任务编码 / 任务名」零命中。
- DEF-2：多工艺共存时，FCC 任务的出境请求混入针状焦案例、质量滞后策略和 8 个针状焦字段，导致「策略未覆盖」阻断。查案例 / 策略检索是否缺 `process_code` 过滤；修后复验（DEV 语料库 + FCC 任务）完整外发预览无未覆盖项。
- 另：预览里 `油浆回炼比 [fcc_recycle_ratio]：正文含该字段的原始数值「0.198」（未经脱敏）` 要查明是预览误报还是真漏。

### T4 小项
- DEF-1：设置 → 演示数据「安装状态」把 `<span class="num">…</span>` 当文本显示（渲染层转义问题，注意渲染层 XSS 规矩：只放行自己构造的标签，用户输入仍转义）。
- OBS-4：脱敏预览「发送给AI的完整文本」页签是未别名化文本，与实际出境内容不同——改标题 / 加说明，或让它展示真实出境文本，二选一并说明理由。
- OBS-7：Watchdog 回拨任务时，`external_call_audits` 里 `sending` 行应收口（如标「已取消 / 超时」）。
- OBS-8 / OBS-9 / OBS-5 / OBS-6：评估后给建议，**不擅自改产品行为**，写进 §8 请负责人裁定（OBS-9：陌生列也预选候选，有被盲点确认的风险；OBS-5：无 Key 的云端模型仍出现在在线直发候选里）。

### T5 出新包
- 若改动涉及 `ml/`（侧车），按 `scripts/ml-release-build.js` 之外的功能测试路径重冻：`cd ml && .venv\Scripts\python.exe -m PyInstaller --clean --noconfirm ml_server.spec`；否则复用现有 `ml/dist/ml_server`（sha256 `fdd8e36b06d990b67adb694886993245c217b516055ef8b3d25e4b5e3d17a8fc`，改过 `ml/server.py` / `ml/engines/*.py` 必须重冻）。
- 随包语料必须重生成（`COGNIG_ECONOMICS=1`，见 `test/v65-r6-field-artifact.js` 与记忆「打包与现场测试部署」）。**重要**：`seed-factory --db-path` 产出的库过不了 `validate-fieldtest-seed-db`（带 active 运行模式档案与审计行 `RUNTIME_MODE_INITIALIZED`），仓库里没有净化步骤；上一轮的做法见 `docs/V6.8/取证/运行产物/Z1-20261010/sanitize-seed.js`（删档案行与该审计行、按 `computeAuditEntryHash` 重封其后审计链、重建两只仅追加触发器）。**这属于审计链改写，必须先向负责人要当场授权**；更好的方案是让 seed-factory 在 `--db-path` 交付模式下根本不写这两样，请评估并提出（改代码 = D 级）。
- 出包流程：`node scripts/prepare-fieldtest-ml-staging.js <不存在的绝对路径>` → `npm run build` → `node node_modules/electron-builder/out/cli/cli.js --win --config scripts/electron-builder-fieldtest.cjs`（环境变量 `COGNIG_FIELD_TEST_BUILD=1`、`COGNIG_FIELD_TEST_STAGING`、`COGNIG_FIELD_TEST_EPOCH`、`COGNIG_FIELD_TEST_SEED_DB`；语料目录只放主库 `chemical-decision.db`）。**绝不把 seed-db 写进 package.json，不用 `npm run dist`。** 出包后核对：包内 `ml_server.exe` 与冻结的 sha256 相同、随包库 `user_version=113`（或新 head）。

### T6 安装态复验（复用上一轮脚本与做法）
- 旧安装与 userData 的处理照上一轮：当前活动 `%APPDATA%\工智策` 是 PRODUCTION 空库轮（管理员 `z1_admin`），先改名留存（路径写进记录）再装；封存目录 `工智策.pre-Z1-20261010`、`工智策.Z1-DEV语料轮-20261010` 不要删。
- 首启必须是「explorer 打开开始菜单快捷方式」（客户双击同路径），首屏原生对话框用 PowerShell `AppActivate + SendKeys` 作答（按钮顺序：正式生产使用 / 演示·售前 / 开发调试 / 先退出）；之后用 Playwright `_electron` 驱动，`cwd`=安装目录，**不注入任何 `COGNIG_*`**，亮色。辅助脚本样例在 `E:\CogniG-scratch\packaging-20261010\`（`zlib.js`、`z1*.js`、`p2-*.js`、`x7-check.js`）；旧取证引导库 `docs/V6.7/取证/真机取证引导库.js` 里有坑清单，务必读。
- 复验至少：T1 真实离线往返（真 .cdp → 网关 → 导入成功并进入决策）、T2 引擎在只走三步导入时配对数上涨、T3 DEV 语料 + FCC 任务的完整外发预览无未覆盖项且无历史任务编码原文、C1 X7 重扫（`x7-check.js`）。收据落 `docs/V6.8/取证/运行产物/Z1-<日期>/`，缺陷台账同步更新。

### T7 真实模型（**等负责人填 Key 与给上限后才做**）
- 负责人会在 设置 → 模型配置 → DeepSeek-V4-Pro 里自己填 Key（该预设已启用）。你登录好应用、让位给负责人填写，**不得看或存 Key**。
- 拿到调用次数 / 费用上限后：① S1-9 同题新旧提示词对比（旧模板用 git 历史或「恢复出厂」取得；取不到就如实记「只能做新模板单侧评估」）；② Z1 在线直发全链：完整外发预览 → **（取得负责人同意后）确认并发送** → 回包 → 专家决策 → 执行反馈 → 待确认经验草稿 → 驾驶舱，并核对「预览指纹 = 实际发送指纹」、C2 的自动沿用 / 新增别名二次预览 / 策略与地址变化重新预览。只发 FCC 合成数据。记录每次调用的任务、模板版本、token 与费用。

### T8 Z2
- 按 `docs/V6.8/Z2-真人实测方案.md` 备齐材料（业务背景卡、观察记录表、冒烟脚本、环境准备清单）。你自己做的“扮演测试员”只能叫「模型预演（非真人）」，不得记完成率；5 名真人由负责人组织。

## 5. 交付与记录
- list.md 对应行写**实际结论**（安装态 / 运行时轴），仓库轴已 ✅ 的不要回改；§8 新增「### 安装态收口二 · <日期>」，写清：改了什么、门与反例（红在哪条、还原后 sha 一致）、完整 verify 与 test:ui 的**落盘退出码**、安装态复验收据路径、未做 / 待证、需负责人裁定的点。
- 占位时写明执行模型、推理强度、文件所有权；⚠/🔴 门槛以 list.md 为准，不匹配不硬接（DEF-4 / DEF-5 / DEF-3 涉及出境与安全边界，**实现后必须由 Claude 复核**，你不得自审标 ✅）。
- 最后汇报（中文，简短）：改动与门的结果、新包路径 / 大小 / sha256、安装态复验各项通过 / 失败、新增缺陷、待负责人动作、是否已提交。
