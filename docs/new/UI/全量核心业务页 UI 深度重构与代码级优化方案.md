# **核心业务页 UI 深度重构与代码级优化方案 (全量完整版)**

基于系统原生 JS 架构，针对现有 DOM 拼接模式引发的“弹窗泛滥 (Modal Hell)”、“层级混乱”、“空间利用率低”、“视觉割裂”等顽疾，提供精确到全部 17 个模块的组件树重构方案。

## **模块一：核心分析与决策引擎 (Core Engine)**

### **1\. 专家决策中心 (page-decision-center.js)**

**源码诊断**：当前通过 viewDecisionDetail(taskId) 触发一个庞大的 showModal。弹窗内塞入了血缘卡片、SHAP 柱图、k-匿名性及多条建议，建议内部还有折叠展开，极易误触关闭。

**🚀 重构方案：【双栏决策工作台 (Review Workspace)】**

彻底废弃弹窗！点击“查看”直接切入全屏视图。

* **DOM结构 (CSS Grid)**：  
  * 左栏 360px (上下文诊断区)：纵向排列 trust-score-card (蜘蛛图) 和 shap-impact-card (SHAP 柱图)。  
  * 右栏 1fr (操作流)：顶部吸顶操作条（批量采纳/DPO裁判），下方平铺建议卡片，滚动查看，永不遮挡。

### **2\. 工艺建模中心 (page-process-modeling.js)**

**源码诊断**：采用无限嵌套手风琴结构。源码中有复杂的拖拽排序 (pmDragStart) 和行内编辑 (pm-inline-form)，在最内层配置几十个指标选项时极其拥挤。

**🚀 重构方案：【IDE 风格分屏导航 (Split-pane IDE Layout)】**

* **DOM结构**：  
  * 左侧 280px (资产树)：仅显示 🏭区域、⚙️工段、🔲单元。拖拽排序仅在此处进行。  
  * 右侧 1fr (属性面板)：选中“单元”后，右侧直接渲染宽屏 DataGrid 展示指标。点击“新增”从右侧滑出抽屉 (Drawer) 填写 \[min\~max\] 和脱敏等级，避免树结构变形。

### **3\. 工艺图谱画布 (page-process-graph.js)**

**源码诊断**：使用 AntV X6。\_pgDetailPanel 占用了右侧固定空间，导致底图被挤压。

**🚀 重构方案：【全屏沉浸画布 \+ 悬浮 HUD 仪表盘】**

* 画布占据 100vw \* 100vh。  
* 顶部的工具栏（放大/缩小）改为居中悬浮在底部的毛玻璃控制条（类似 Mac Dock）。  
* 详情面板脱离文档流 (position: absolute)，点击节点时从右侧滑出悬浮覆盖，不挤压重绘画布。

### **4\. 多模型结果对比 (page-model-results.js)**

**源码诊断**：多个模型的预测结果（.model-result-card）纵向堆叠，必须上下频繁滚动才能对比 GPT-4 和 DeepSeek 的区别。

**🚀 重构方案：【横向对比栅格 (Horizontal Compare Grid)】**

* 构建横向泳道图。列为不同模型，行为对比维度（置信度、推荐动作、约束边界）。  
* 引入**全屏拖拽热区**：无需点击按钮，.cdp 文件拖入页面任意位置即可触发高斯模糊遮罩并导入。

## **模块二：任务流转与业务管理 (Workflow & Business)**

### **5\. 分析任务中心 (page-task-center.js)**

**源码诊断**：传统的表格列表（List View）。虽然有 ANALYSIS\_TASK\_STATUSES 状态枚举，但无法直观看出任务卡在哪个环节。

**🚀 重构方案：【全生命周期看板 (Kanban Board)】**

* 将表格改造为 Trello 式的纵向看板。分列：“数据采集中”、“模型调度中 (Calling)”、“待审核/分析失败”。  
* 任务卡片上直接透出“图谱绑定率”的微型进度条，直观反映数据质量。

### **6\. 反馈结果中心 (page-feedback-center.js)**

**源码诊断**：与任务中心极其类似的表格，包含 active 和 softarchived 两个 Tab 切换。

**🚀 重构方案：【时间轴与归档池 (Timeline & Archive Pool)】**

* 既然是处理后置流程（待反馈 → 复盘中），应强化“时间观念”。  
* 活跃列表采用带有倒计时（SLA）的高亮卡片，督促专家填写反馈；“软归档”页面视觉做“降噪降饱和”处理，辅以一键 ↩ 恢复 操作。

### **7\. 案例复盘中心 (page-case-review.js)**

**源码诊断**：点击详情后，通过 showModal 弹出 five-part-section，包含大段的结果摘要和偏差摘要文字。

**🚀 重构方案：【沉浸式阅读器 (Inbox Reading View)】**

* 坚决摒弃弹窗读长文！采用类似 Outlook 的左右分栏。  
* 左侧：历史案例列表（可根据 window.calcPageSize 动态计算高度）。  
* 右侧：固定的富文本阅读区。如果是 markGolden 标记的案例，在右上角打上金灿灿的“🏅 黄金案例”印章图层。

## **模块三：知识与合规域 (Knowledge & Compliance)**

### **8\. 专家经验中心 (page-experience-center.js)**

**源码诊断**：列表嵌套手风琴 (\_expAccordion)，将触发条件、推荐动作、禁止动作全都折叠在一起。

**🚀 重构方案：【语义化胶囊网格 (Semantic Rule Grid)】**

* 专家经验是业务的灵魂。将数据提取为“逻辑链卡片”平铺。  
* 卡片内部采用高对比度胶囊标签：\[⚡ 当: 触发条件\] ➡️ \[🎯 建议: 推荐动作\] ❌ \[🚫 禁止: 禁止动作\]。  
* 启/禁用状态 (enabled) 用精美的原生 Switch 开关替代文字标签。

### **9\. 规则与约束中心 (page-rules-center.js)**

**源码诊断**：与专家中心类似，只是增删改查。

**🚀 重构方案：【高密度紧凑数据表 (Compact DataTable)】**

* 针对硬性规则，采用紧凑型表格。增加 Priority (优先级) 列，以红、黄、蓝小圆点直接标识高、中、低风险。

### **10\. 上下文预览 (page-context-view.js)**

**源码诊断**：在一个 max-w-3xl 的容器里，用 \<pre\> 标签硬打印 L1-L6 的 JSON 和大段文本，阅读极其困难。

**🚀 重构方案：【开发者级代码树 (IDE Code Tree Viewer)】**

* 引入 JSON 折叠视图引擎。左侧提供“锚点电梯导航”（L5-产品质量、L6-约束边界）。  
* 右侧的代码块提供语法高亮 (Syntax Highlighting) 和悬浮的“一键复制 (Copy)”按钮。

### **11\. 保密与审计中心 (page-audit-center.js)**

**源码诊断**：一个页面塞入了 8 个功能，包括虚拟滚动日志、K-匿名性 DP 预算、矩阵配置。极度臃肿。

**🚀 重构方案：【侧边栏二级路由菜单 (Secondary Sidebar Workspace)】**

* 将顶部的横向 Tab 改为左侧深色导航栏（Nav）。  
* 右侧内容区切分：  
  * **审计日志**：采用 Timeline（时间轴）视图代替 Table。  
  * **字段分类矩阵**：采用三列瀑布流 (Kanban)，绿(A)、黄(B)、红(C) 直观展示。  
  * **本地知识库**：强化 RAG 提示词，注入大文本区域采用黑客帝国风的暗色系终端样式。

## **模块四：AI 调度与提示词工程 (AI Infrastructure)**

### **12\. 提示词中心 (page-prompt-center.js)**

**源码诊断**：详情区大量使用 \<textarea\> 展示 Role, Task, Data prompt，甚至 Diff 对比 (renderLineDiff) 也是用 DIV 强拼的。

**🚀 重构方案：【专业级 Prompt IDE (Monaco Editor Style)】**

* 摒弃 \<textarea\>！改用代码编辑器级别的 UI，黑底白字，等宽字体。  
* 对 Prompt 中的变量（如 {{process\_graph}}）实现高亮标识（Badge）。  
* **版本对比 (Diff)**：改为严格的双栏 Flex 布局，左边红色背景（删除行），右边绿色背景（新增行），提供大屏对比抽屉。

### **13\. 模型接口配置 (page-model-config.js)**

**源码诊断**：一个简单的配置列表，点击新建在一个弹窗里填 Vendor 和 API Key。

**🚀 重构方案：【云原生应用市场风格 (Cloud App Store)】**

* 首页渲染为精美的厂商卡片（OpenAI 绿色徽标、DeepSeek 蓝色徽标、本地专属徽标）。  
* 点击卡片滑出设置抽屉，加入**一键 Ping 测速按钮**，并在卡片外置显示 🟢 45ms 延迟，增强工业系统的掌控感。

### **14\. ML 服务监控 (page-ml-monitor.js)**

**源码诊断**：顶部状态栏 \+ 几个 div 方块展示 SFT/DPO 的语料统计。

**🚀 重构方案：【Grafana 监控仪表盘 (Grafana Dashboard)】**

* mlCheckHealth 和 mlServiceDot 不应只是文字。加入 SVG 动画（呼吸灯效果）表示服务运行中。  
* 统计数据采用微缩火花线 (Sparkline) 或环形进度条展示（例如 DPO 已验证 80/100）。  
* “重建 RAG 索引”增加一个模拟终端控制台，打印伪代码流。

## **模块五：系统基建域 (System Administration)**

**源码诊断**：设置、备份、许可证等散落在不同的零碎页面，缺乏一体化的系统管理体验。

**🚀 重构方案：【统一偏好设置面板 (macOS Preferences Layout)】**

整合 page-settings.js、page-backup.js、page-license-center.js 到同一个大的布局规范下，甚至可以合入同一个物理或视觉路由。

### **15\. 系统设置 (page-settings.js)**

* **优化**：左侧竖排大类，右侧是表单。放弃顶部切页。主题颜色切换（Dark/Light）增加可视化的缩略图预览。

### **16\. 数据备份中心 (page-backup.js)**

* **优化**：加入视觉动效。点击“创建备份”时，不要只弹 Toast。页面中心显示一个“保险箱加密 (Vaulting...)”的进度条动效（配合 updateProgress 的数值），让数据安全操作具有仪式感。

### **17\. 许可证管理中心 (page-license-center.js)**

* **优化**：将原本枯燥的文本，渲染为一张华丽的【数字证书 (Digital Certificate)】卡片。  
* 利用 status.tier (standard/enterprise/flagship) 给卡片赋予不同的材质渐变色（如旗舰版使用黑金渐变）。  
* 机器指纹 fingerprint 采用专属的等宽字体块（且带有一键复制功能），彰显工业软件防伪级别。

**结语**：这份详尽的全局 UI 重构蓝图，彻底清除了现有代码中因原生 JS 拼接而带来的“视觉随意性”，完全对齐了顶级 B 端工业软件和云原生控制台的设计标准。只要您一声令下，我随时可以将上述**任意一个页面**的构想转化为完美运行的 HTML+JS 源码。