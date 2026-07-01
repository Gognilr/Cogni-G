# **工智策 (CogniPlant) 务实落地版 UI/UX 升级规约**

| 适用范围 | 基于现有 src/renderer/ 目录下的 HTML/CSS/JS 结构进行原位替换 |
| :---- | :---- |
| **核心宗旨** | **不凭空增加后端不存在的功能，仅对现有界面的“质感、抗疲劳、交互”进行顶级改造。** |

## **改造一：主页面布局底座纠偏 (index.html)**

基于你原有的 index.html 布局，我们只做两处“必须做”的工效学修正，其余 17 个路由结构完全保留。

### **1\. 修正后的 ASCII 布局图**

* **变更点 1**：顶栏 .top-bar 高度从 48px 提升至 56px（增加呼吸感）。  
* **变更点 2**：绝对剥离原左侧边栏的 \[⊟\]\[⊡\]\[✕\]，移至顶栏最右侧。

┌──────────────────────────────────────────────────────────────────────────┐  
│  \#app  (display: flex; height: 100vh)                                    │  
│                                                                          │  
│  ┌─── .sidebar ──────┐  ┌─── .main-area (flex:1, flex column) ─────────┐│  
│  │  width: 240px     │  │                                              ││  
│  │  (增宽至 240px)   │  │  ┌── .top-bar (56px 高度) ──────────────────┐││  
│  │                   │  │  │ pageTitle │ badge │ controls   \[⊟\]\[⊡\]\[✕\] │││  
│  │ ┌─ .brand-panel ─┐│  │  │ 分析中心    本地...  🎨Aa🔒     (移到这) │││  
│  │ │   \[Logo\]       ││  │  └──────────────────────────────────────────┘││  
│  │ │   工智策       ││  │                                              ││  
│  │ │   CogniPlant   ││  │  ┌── .page.active (flex:1, overflow:hidden)┐││  
│  │ └────────────────┘│  │  │                                         │││  
│  │                   │  │  │  ┌── .content (padding:24px, scroll) ─┐ │││  
│  │ ┌─ .nav-menu ────┐│  │  │  │                                    │ │││  
│  │ │ 业务分析       ││  │  │  │  (你原有的 17 个页面内容在此渲染)  │ │││  
│  │ │  分析任务中心  ││  │  │  │                                    │ │││  
│  ... (原有路由保持不变)

### **2\. 对应的 CSS 修复补丁 (追加至 styles.css)**

/\* 隐藏丑陋的系统默认滚动条，替换为消光灰 \*/  
::-webkit-scrollbar { width: 8px; height: 8px; }  
::-webkit-scrollbar-track { background: transparent; }  
::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.1); border-radius: 4px; }  
::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.2); }

/\* 顶栏控制按钮容器规范 \*/  
.topbar-window-controls {  
  display: flex;  
  \-webkit-app-region: no-drag; /\* 保证按钮可点击 \*/  
  margin-left: 16px;  
}  
.topbar-window-controls button {  
  width: 46px; height: 100%; background: transparent; border: none;  
  color: var(--text-muted); transition: background 0.2s; cursor: pointer;  
}  
.topbar-window-controls button:hover { background: rgba(255,255,255,0.1); }  
.topbar-window-controls button.close:hover { background: var(--danger); color: \#fff; }

## **改造二：统一颜色变量与字体 (styles.css)**

你的原版代码中有 \--bg-primary, \--accent 等变量。我们需要用“消光防疲劳”的色值将它们替换掉，并强制引入 Inter 和 JetBrains Mono。

### **替换现有的 :root 变量**

打开你的 styles.css，将原有的颜色定义更新为：

@import url('\[https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700\&family=JetBrains+Mono:wght@400;700\&display=swap\](https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700\&family=JetBrains+Mono:wght@400;700\&display=swap)');

:root {  
  /\* 基础结构色 \*/  
  \--bg-primary:   \#12151C; /\* 原本可能是偏亮的黑，改为极暗消光黑 \*/  
  \--bg-secondary: \#1A1E26; /\* 侧边栏/顶栏/卡片底色 \*/  
  \--bg-hover:     \#222733;   
  \--border:       rgba(255, 255, 255, 0.08); /\* 极弱边框 \*/

  /\* 文本色 (禁用纯白，防光晕) \*/  
  \--text-primary: \#DCE3EC;  
  \--text-secondary: \#8F9CAE;  
  \--text-muted:   \#546276;

  /\* 品牌与状态色 \*/  
  \--accent:       \#3B82F6; /\* 工业蓝 (你原有的主强调色) \*/  
  \--success:      \#10B981; /\* 正绿 \*/  
  \--warning:      \#F59E0B; /\* 琥珀黄 (Logo靶心色) \*/  
  \--danger:       \#E11D48; /\* 暗红 \*/

  /\* 字体与字号阶梯 \*/  
  \--font-base: "Inter", \-apple-system, sans-serif;  
  \--font-mono: "JetBrains Mono", monospace;  
  \--font-scale: 1; /\* 保留你原有的字号缩放控制 \*/  
}

/\* 强制等宽数字类 (用在表格里) \*/  
.industrial-value {  
  font-family: var(--font-mono) \!important;  
  font-variant-numeric: tabular-nums lining-nums;  
  letter-spacing: \-0.01em;  
}

## **改造三：原位替换启动页动画 (app.js & index.html)**

你原本的 A7: 启动过渡动画 是一条普通的直线进度条。我们用 **“Logo一笔画 \+ 节点点亮”** 动画对其进行原位替换，**且完全不改变你现有的 submitAuth 触发逻辑。**

### **1\. 替换 index.html 中的 \#startupOverlay 结构**

找到 \<div id="startupOverlay"\>...\</div\>，替换为：

\<\!-- A7: 启动过渡动画 (高级图谱联动版) \--\>  
\<div id="startupOverlay"\>  
  \<\!-- 原生 SVG Logo \--\>  
  \<svg viewBox="0 0 120 120" class="startup-logo" style="width: 120px; height: 120px; margin-bottom: 24px;"\>  
    \<path id="startup-logo-path" d="M 96.4 39 L 60 18 L 23.6 39 L 23.6 81 L 60 102 L 96.4 81 L 78.2 70.5" fill="none" stroke="var(--success)" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" /\>  
    \<circle id="startup-logo-core" cx="56" cy="60" r="9.5" fill="var(--warning)" /\>  
  \</svg\>

  \<div class="startup-title"\>工智策\</div\>  
  \<div class="startup-subtitle"\>离线质量预测 · 工艺智能决策\</div\>  
    
  \<\!-- 替换为节点式进度条 \--\>  
  \<div class="startup-progress-wrap" style="position: relative; height: 24px; display: flex; align-items: center;"\>  
    \<div class="startup-progress-bar" style="position: absolute; width: 100%; height: 2px; background: var(--border); z-index: 1;"\>\</div\>  
    \<div id="startupProgressFill" class="startup-progress-fill" style="position: absolute; height: 2px; background: var(--warning); z-index: 2; box-shadow: 0 0 8px rgba(245,158,11,0.5);"\>\</div\>  
    \<div class="startup-nodes" style="position: absolute; width: 100%; display: flex; justify-content: space-between; z-index: 3;"\>  
      \<\!-- 与你的 5 个 steps 对应的 5 个节点 \--\>  
      \<div class="startup-node" id="s-node-0"\>\</div\>\<div class="startup-node" id="s-node-1"\>\</div\>  
      \<div class="startup-node" id="s-node-2"\>\</div\>\<div class="startup-node" id="s-node-3"\>\</div\>  
      \<div class="startup-node" id="s-node-4"\>\</div\>  
    \</div\>  
  \</div\>  
  \<div id="startupStep" class="startup-step"\>\</div\>  
\</div\>

*(配合追加一点 CSS 在 styles.css 中)*:

.startup-node { width: 10px; height: 10px; background: var(--bg-primary); border: 2px solid var(--border); border-radius: 50%; transition: all 0.2s; }  
.startup-node.active { background: var(--warning); border-color: var(--warning); box-shadow: 0 0 10px var(--warning); transform: scale(1.3); }

### **2\. 替换 app.js 中的 runStartupAnimation 函数**

找到你的原函数，替换为带有一笔画联动的版本（总耗时约 2.6 秒）：

// ── A7: 启动过渡动画（解锁成功后运行）──  
async function runStartupAnimation() {  
  var overlay \= document.getElementById('startupOverlay');  
  if (\!overlay) return;  
  var fill \= document.getElementById('startupProgressFill');  
  var stepEl \= document.getElementById('startupStep');  
  var logoPath \= document.getElementById('startup-logo-path');  
  var logoCore \= document.getElementById('startup-logo-core');  
  if (\!fill || \!stepEl || \!logoPath || \!logoCore) return;

  if (overlay.style.display \!== 'flex') {  
    overlay.style.display \= 'flex';  
    void overlay.offsetWidth;  
    overlay.classList.add('startup-visible');  
  }

  // 1\. 初始化 Logo 一笔画状态  
  const pathLength \= logoPath.getTotalLength() || 250;   
  logoPath.style.transition \= 'none';  
  logoPath.style.strokeDasharray \= pathLength;  
  logoPath.style.strokeDashoffset \= pathLength;  
  logoCore.style.transform \= 'scale(0)';  
  logoCore.style.transformOrigin \= '56px 60px';  
    
  void logoPath.offsetWidth; // 强制重绘  
  // 启动一笔画  
  logoPath.style.transition \= 'stroke-dashoffset 2.2s cubic-bezier(0.4, 0, 0.2, 1)';  
  logoPath.style.strokeDashoffset \= '0';

  // 2\. 原有步骤逻辑，稍微拉长一点点时间配合一笔画  
  var steps \= \[  
    { pct: 20, msg: '正在连接数据库...', delay: 500 },  
    { pct: 45, msg: '加载提示词模板...', delay: 600 },  
    { pct: 68, msg: '初始化工艺规则...', delay: 500 },  
    { pct: 88, msg: '加载专家经验...', delay: 600 },  
    { pct: 100, msg: '准备就绪', delay: 400 }  
  \];

  for (var i \= 0; i \< steps.length; i++) {  
    fill.style.width \= steps\[i\].pct \+ '%';  
    stepEl.textContent \= steps\[i\].msg;  
      
    // 点亮进度节点  
    var node \= document.getElementById('s-node-' \+ i);  
    if(node) node.classList.add('active');

    // 终点弹出橘黄靶心  
    if (i \=== steps.length \- 1\) {  
      logoCore.style.transition \= 'transform 0.6s cubic-bezier(0.34, 1.56, 0.64, 1.2)';  
      logoCore.style.transform \= 'scale(1)';  
    }

    await new Promise(function(r) { setTimeout(r, steps\[i\].delay); });  
  }

  await new Promise(function(r) { setTimeout(r, 600); }); // 多停留 0.6 秒让用户看清  
  overlay.classList.add('startup-fadeout');  
  setTimeout(function() {  
    overlay.style.display \= 'none';  
    overlay.classList.remove('startup-visible', 'startup-fadeout');  
  }, 480);  
}

## **改造四：基于实际业务的“多任务队列按钮”动效**

既然你明确了系统内有**多任务队列**功能，那么按钮状态的视觉反馈必须加强，避免使用原生的 disabled 灰色。

### **将以下 CSS 追加至你的 styles.css**

这是完全适配你现有 HTML 结构的纯 CSS 转圈方案，不需要额外引入任何图标库。

/\* 按钮多任务并发微反馈 \*/  
.btn-task {  
  position: relative;  
  display: inline-flex;  
  align-items: center;  
  justify-content: center;  
  gap: 8px;  
  transition: all 0.2s;  
}

/\* 正在排队/处理中 (自动调用橘黄预警色) \*/  
.btn-task.is-processing {  
  background: color-mix(in srgb, var(--warning) 10%, transparent) \!important;  
  border-color: color-mix(in srgb, var(--warning) 30%, transparent) \!important;  
  color: var(--warning) \!important;  
  pointer-events: none;  
}

/\* 虚线机械转圈 \*/  
@keyframes spin-dashed { 100% { transform: rotate(360deg); } }

.btn-task .spinner-icon {  
  display: none;  
  width: 14px; height: 14px;  
  border: 2px dashed var(--warning);  
  border-radius: 50%;  
  animation: spin-dashed 2s linear infinite;  
}

.btn-task.is-processing .spinner-icon { display: block; }  
.btn-task.is-processing .default-icon { display: none; }

### **对应的 JS 控制逻辑 (app.js)**

当你在 page-task-center.js 或其他页面点击按钮发包时，只需执行：

// 假设 btnElement 是用户点击的按钮 DOM  
function handleTaskStart(btnElement) {  
  // 1\. 切换为转圈状态  
  btnElement.classList.add('is-processing');  
  var textSpan \= btnElement.querySelector('.btn-text');  
  var originalText \= textSpan.textContent;  
  textSpan.textContent \= "排队/分析中...";

  // 2\. 发起你的后端实际 API 请求  
  // window.api.gateway.startTask(...).then(() \=\> {  
  //   // 恢复状态或变成成功态  
  //   btnElement.classList.remove('is-processing');  
  //   textSpan.textContent \= "分析完成";  
  // });  
}  
