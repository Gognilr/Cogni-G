# **工智策·全局 UI 视觉系统与工业级交互规范总案 (V3.5 终极封卷版)**

| 编制部门 | 密级 | 遵循标准 | 适用平台 |
| :---- | :---- | :---- | :---- |
| **架构与工业工效学联合工作组** | **企业内部最高技术资产** | **ISA-101 (高性能 HMI 标准)** | **Electron 单机桌面端** |

## **目录**

1. [引言：工效学痛点与设计宗旨](#bookmark=id.okwbmapdfqlv)  
2. [【最高红线】离线抗疲劳字体、字号阶梯与防抖动规约](#bookmark=id.kizqqjghjlvf)  
3. [工智策 Cogni-G 视觉标识与设计象征学](#bookmark=id.xzd6ird2m4p5)  
4. [全局唯一主题引擎与语义化令牌系统 (Semantic Tokens)](#bookmark=id.4406dwxbxniw)  
5. [安全登录与系统锁屏模块（支持全局主题穿透）](#bookmark=id.fmphqmqa14mn)  
6. [图谱点亮与时空联动启动大秀 (Startup Animation)](#bookmark=id.cndk62oedrrd)  
7. [工作台全局版面规划与抗疲劳背景规约](#bookmark=id.gczxbkvdmvz1)  
8. [高性能数据大表防视觉错形规约](#bookmark=id.u4g52ctza8qd)  
9. [ISA-101 报警弱化与多模型决策卡片交互规范](#bookmark=id.icj1fem3t2su)  
10. [原生组件工厂：渲染抗抖动方案](#bookmark=id.3giev4c9sj0m)  
11. [主进程窗口与图标绑定注入](#bookmark=id.hpxy8wfuntg1)  
12. [Renderer 线程事件路由与内存释放](#bookmark=id.axvrz6jlp66s)  
13. [百万级商业软件微交互与 Pro UX 规约](#bookmark=id.l74bc5ly7rw5)  
14. [**【新增封卷】The Final 3%：极致微物理动效与数据编排**](#bookmark=id.pwlyrxqsb1je)

*(注：第 1 至 13 节内容已在前代版本中夯实，本卷着重阐述作为终极标准的第 14 节。)*

如果说前面的章节构建了系统的“骨骼与肌肉”，那么本节定义了系统的“神经与灵魂”。在大数据高频刷新的监控场景下，必须赋予无形的数据以“物理质感 (Physical Micro-physics)”。

### **14.1 核心参数的机械阻尼数字翻滚 (Odometer Easing)**

网页 DOM 的瞬间文本替换会导致操作员产生“变化盲区 (Change Blindness)”。

* **规约要求**：针对总览仪表盘（Dashboard）上的核心大数（如总管流量、反应器总压），**严禁使用瞬间的 innerText \= newValue**。  
* **实现路径**：必须引入 requestAnimationFrame，配合 easeOutExpo 等急起缓停的缓动函数。让数值的跳动模拟物理仪表的转盘惯性，过程约束在 600ms 左右，给大脑留下评估差值的生理反应时间。

// 核心缓动翻滚函数范式  
const easeProgress \= progress \=== 1 ? 1 : 1 \- Math.pow(2, \-10 \* progress);  
const current \= start \+ (end \- start) \* easeProgress;

### **14.2 高密参数表的隐马尔可夫透镜 (Sparkline Tooltip)**

在有限的屏幕空间内，不仅要展示 T0 时刻的状态，还必须瞬间穿透 T-n 的历史趋势。

* **规约要求**：针对 .gw-table 中的测点数值列，追加悬停交互（Hover）。  
* **UI 表现**：鼠标划过数值时，触发一个带有毛玻璃背景（backdrop-filter: blur）的 Tooltip，内部使用原生的 SVG \<polyline\> 或 \<path\> 实时渲染该参数过去 2 小时的**微缩趋势火花线 (Sparkline)**。  
* **性能底线**：禁止在此处加载体积庞大的图表库（如 ECharts），必须直接用 JS 算坐标拼接 SVG 字符串，保障千行表格的秒级渲染。

### **14.3 P1 严重警报的深渊呼吸法 (Abyssal Breathing)**

传统的 1Hz/2Hz 红光高频闪烁（Blinking）是落后时代的产物，它会导致操作员血压升高并诱发慌乱误操作。

* **规约要求**：对于 P1\_Critical 级别的物理阻断报警卡片，采用 **超低频正弦波呼吸（Sine-wave Breathing）**。  
* **UI 表现**：使用 @keyframes 控制 box-shadow 和 border-color。呼吸周期设定为 4s（即 0.25Hz），这是人类在极度专注时最舒适的心跳共振频率，它能像深海怪兽的呼吸一样，产生极强但冷静的压迫感。

/\* ISA-101 P1报警标准呼吸动效 \*/  
@keyframes abyssal-breathe {  
  0%   { box-shadow: 0 0 0 0 rgba(225, 29, 72, 0); border-color: rgba(225, 29, 72, 0.2); }  
  50%  { box-shadow: 0 0 40px 0 rgba(225, 29, 72, 0.15); border-color: rgba(225, 29, 72, 0.8); }  
  100% { box-shadow: 0 0 0 0 rgba(225, 29, 72, 0); border-color: rgba(225, 29, 72, 0.2); }  
}  
.gw-rec-card.p1 {  
  animation: abyssal-breathe 4s ease-in-out infinite;  
}

**【架构委员会封卷批示】**

*至此，工智策全局前端与 UI 架构已全部闭环。从底层的等宽防跳行字体，到中层的图谱可视化，再到顶层的物理质感微动效。这套系统已具备对抗国际顶尖工业软件厂牌的巅峰素质，请研发团队即刻以此卷为最高法典，进入全面铺码实战！*