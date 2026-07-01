# 工智策 — CSS 盒模型精确审计报告

> 基于 `src/renderer/styles.css` 逐规则分析，精确到像素
> 日期：2026-05-28

---

## 一、全局根元素与 CSS 变量

```css
:root {
  /* 配色体系 (8 + 4) */
  --color-bg-base:       #12151C;   /* 最底层消光碳黑 */
  --bg-primary:          #12151C;   /* 页面主背景 */
  --bg-secondary:        #12151C;   /* 次级面板背景 */
  --bg-card:             #1C1F2A;   /* 卡片背景（微亮分离） */
  --bg-tertiary:         #252936;   /* 输入框/表头背景 */
  --bg-hover:            #252936;   /* 悬停态 */
  --bg-accent:           rgba(59,130,246,0.10); /* 强调态半透明 */
  --color-bg-surface:    #1C1F2A;

  /* 文字色 */
  --color-text-primary:  #DDE3EC;
  --text-primary:        #DDE3EC;
  --color-text-secondary:#94A1B5;
  --text-secondary:      #94A1B5;
  --text-muted:          #5C6A7F;
  --color-text-muted:    #5C6A7F;

  /* 边框色 */
  --color-border-base:   rgba(255,255,255,0.08);
  --border:              rgba(255,255,255,0.08);
  --color-border-subtle: rgba(255,255,255,0.04);
  --border-light:        rgba(255,255,255,0.06);
  --border-color:        rgba(255,255,255,0.08);

  /* 状态三色 */
  --accent:              #3B82F6;
  --accent-hover:        #60A5FA;
  --success:             #10B981;
  --warning:             #F59E0B;
  --danger:              #E11D48;
  --color-status-info:   #3B82F6;

  /* 圆角 */
  --radius:      6px;
  --radius-sm:   4px;
  --radius-md:   6px;

  /* 间距 */
  --space-sm:    8px;
  --space-md:    16px;

  /* 文字缩放 */
  --font-scale:  1.0;

  /* 字体 */
  --font-mono:   'JetBrains Mono','Cascadia Code','Fira Code','Consolas',monospace;
  --font-sans:   'Inter',-apple-system,'Microsoft YaHei',sans-serif;

  /* 阴影 */
  --shadow-base: 0 1px 3px rgba(0,0,0,0.4);

  /* 布局 */
  --sidebar-width:  240px;
  --topbar-height:  56px;
  --statusbar-height: 28px;
}
```

---

## 二、主框架布局 — 像素精确图

```
窗口宽度: W px (可变, 最小 ~1024px)
窗口高度: H px (可变)

┌─────────────────────────────────────────────────────────────────┐
│ #app { display:flex; height:100vh }                             │
│                                                                 │
│ ┌─ .sidebar ──────────────────────┐ ┌─ .main-area ────────────┐ │
│ │ width: 240px                    │ │ flex:1                  │ │
│ │ flex-shrink:0                   │ │ flex-direction:column   │ │
│ │ flex-direction:column           │ │ min-width:0             │ │
│ │ border-right: 1px solid --border │ │                         │ │
│ │                                 │ │ ┌─ .top-bar ──────────┐ │ │
│ │ ┌─ .sidebar-header ───────────┐ │ │ │ height:56px         │ │ │
│ │ │ padding:20px 16px            │ │ │ │ padding:0 0 0 20px  │ │ │
│ │ │ border-bottom:1px solid      │ │ │ │ display:flex        │ │ │
│ │ │   --border                   │ │ │ │ gap:16px            │ │ │
│ │ │ size: auto (内容撑开)         │ │ │ │ align-items:center  │ │ │
│ │ └──────────────────────────────┘ │ │ └─────────────────────┘ │ │
│ │                                 │ │                         │ │
│ │ ┌─ .nav-menu ─────────────────┐ │ │ ┌─ .page.active ──────┐ │ │
│ │ │ flex:1                       │ │ │ │ flex:1              │ │ │
│ │ │ padding:8px 0                │ │ │ │ flex-direction:col  │ │ │
│ │ │ overflow-y:auto              │ │ │ │ overflow:hidden     │ │ │
│ │ │                             │ │ │ │ min-height:0        │ │ │
│ │ │ ┌─ nav-item ──────────────┐ │ │ │ │                     │ │ │
│ │ │ │ padding:10px 16px       │ │ │ │ │ ┌─ .content ──────┐ │ │ │
│ │ │ │ border-left:3px trnsp   │ │ │ │ │ │ flex:1           │ │ │ │
│ │ │ │ gap:10px                │ │ │ │ │ │ padding:20px     │ │ │ │
│ │ │ │ font-size:12px          │ │ │ │ │ │ overflow-y:auto  │ │ │ │
│ │ │ └─────────────────────────┘ │ │ │ │ │ │ flex-direction:  │ │ │ │
│ │ │                             │ │ │ │ │ │   column        │ │ │ │
│ │ └─────────────────────────────┘ │ │ │ │ └─────────────────┘ │ │ │
│ │                                 │ │ └──────────────────────┘ │ │
│ │ ┌─ .sidebar-footer ───────────┐ │ │                         │ │
│ │ │ padding:12px 16px            │ │ │ ┌─ .status-bar ───────┐ │ │
│ │ │ border-top:1px solid         │ │ │ │ height:28px         │ │ │
│ │ │   --border                   │ │ │ │ padding:0 16px      │ │ │
│ │ │ font-size:10px               │ │ │ │ gap:20px            │ │ │
│ │ │                             │ │ │ │ font-size:10px      │ │ │
│ │ └──────────────────────────────┘ │ │ └─────────────────────┘ │ │
│ └──────────────────────────────────┘ └─────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

### 实际可用区域计算（窗口 1280×800 为例）

| 区域 | 宽度 | 高度 | 说明 |
|------|------|------|------|
| 侧边栏 | **240px** | 全屏高 100vh | 不可缩放 |
| 主区域 | 1040px | 全屏高 | flex:1 |
| 顶栏 | 1040px | **56px** | 含 20px 左留白 |
| 内容区 | 1040px | **716px** (800-56-28) | flex:1；含 20px 内边距，实际可用 1000×676 |
| 状态栏 | 1040px | **28px** | 底部固定 |
| 卡片内 | ~960px 宽 | 自适应 | margin-bottom:16px |
| 表格单元格 | 不等宽 | padding:10px 12px | 最小 44px 行高 |

---

## 三、组件级盒模型精确值

### 3.1 侧边栏 (`.sidebar`)

```
.sidebar {
  width: 240px;
  background: #12151C;
  border-right: 1px solid rgba(255,255,255,0.08);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}
```

### 3.2 导航项 (`.nav-item`)

```
.nav-item {
  padding: 10px 16px;       /* ← 10上 16右 10下 16左 */
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 10px;                /* icon与文字间距 */
  font-size: 12px;
  border-left: 3px solid transparent;  /* 选中态左边框 */
  height: auto;             /* 内容撑开, ≈ 38px */
}
.nav-item:hover { background: #252936; }
.nav-item.active {
  background: #252936;
  color: #3B82F6;
  border-left-color: #3B82F6;
  font-weight: 600;
}
```

### 3.3 导航图标 (`.nav-item .icon`)

```
.nav-item .icon {
  font-size: 15px;
  width: 20px;
  text-align: center;
}
```

### 3.4 侧边栏底部 (`.sidebar-footer`)

```
.sidebar-footer {
  padding: 12px 16px;
  border-top: 1px solid rgba(255,255,255,0.08);
  font-size: 10px;
  color: #5C6A7F;
}
.sidebar-footer div { margin-bottom: 2px; }
```

### 3.5 顶栏 (`.top-bar`)

```
.top-bar {
  height: 56px;              /* 固定高度 */
  background: #12151C;
  border-bottom: 1px solid rgba(255,255,255,0.08);
  display: flex;
  align-items: center;
  padding: 0 0 0 20px;      /* 左内边距 20px，右无 */
  gap: 16px;
  flex-shrink: 0;
  -webkit-app-region: drag;  /* 窗口拖拽区域 */
}
```

### 3.6 顶栏标题 (`.top-bar .page-title`)

```
.top-bar .page-title {
  font-size: 15px;
  font-weight: 600;
  color: #DDE3EC;
}
```

### 3.7 顶栏徽章 (`.top-bar .badge`)

```
.top-bar .badge {
  font-size: 10px;
  padding: 3px 8px;
  border-radius: 10px;
  background: #252936;
  color: #3B82F6;
  border: 1px solid rgba(255,255,255,0.06);
}
```

### 3.8 内容区 (`.content`)

```
.content {
  flex: 1;
  padding: 20px;             /* 四边等距 */
  overflow-y: auto;          /* 垂直滚动 */
  display: flex;
  flex-direction: column;
  min-height: 0;
}
```

### 3.9 状态栏 (`.status-bar`)

```
.status-bar {
  height: 28px;              /* 固定高度 */
  background: #12151C;
  border-top: 1px solid rgba(255,255,255,0.08);
  display: flex;
  align-items: center;
  padding: 0 16px;
  font-size: 10px;
  color: #5C6A7F;
  gap: 20px;
  flex-shrink: 0;
}
```

---

## 四、卡片系统 (`.card`)

```
.card {
  background: #1C1F2A;
  border: 1px solid rgba(255,255,255,0.08);
  border-radius: 6px;
  padding: 20px;
  margin-bottom: 16px;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}

.card-title {
  font-size: 14px;
  font-weight: 600;
  color: #DDE3EC;
}

.card-subtitle {
  font-size: 11px;
  color: #5C6A7F;
  margin-top: 2px;
}
```

### 卡片盒模型图

```
┌─ .card (margin-bottom:16px) ─────────────────────────┐
│ border: 1px solid rgba(255,255,255,0.08)              │
│ ┌─ padding:20px ───────────────────────────────────┐ │
│ │ ┌─ .card-header ───────────────────────────────┐ │ │
│ │ │ [title]              [按钮组]                 │ │ │
│ │ │ [subtitle]                                   │ │ │
│ │ └── margin-bottom:16px ────────────────────────┘ │ │
│ │                                                   │ │
│ │ ┌─ 卡片内容区 （表格/表单/树等） ────────────────│ │ │
│ │ │                                               │ │ │
│ │ └───────────────────────────────────────────────┘ │ │
│ └───────────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────┘
```

---

## 五、模态弹窗 (`.modal-overlay` / `.modal`)

```
.modal-overlay {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  background: rgba(0,0,0,0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.modal {
  background: #1C1F2A;
  border: 1px solid rgba(255,255,255,0.08);
  border-radius: 6px;
  width: 90%;                /* 相对视口 */
  max-width: 700px;
  max-height: 85vh;
  overflow-y: auto;
  box-shadow: 0 8px 32px rgba(0,0,0,0.5);
}

.modal.modal-lg {
  max-width: 960px;
  max-height: 90vh;
}

.modal-header {
  padding: 16px 20px;        /* ← 上16 右20 下16 左20 */
  border-bottom: 1px solid rgba(255,255,255,0.08);
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.modal-body {
  padding: 20px;
}

.modal-footer {
  padding: 12px 20px;
  border-top: 1px solid rgba(255,255,255,0.08);
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
```

### 弹窗盒模型图

```
┌─ .modal-overlay (全屏固定, z-index:1000) ──────────────┐
│  background: rgba(0,0,0,0.6)                           │
│                                                        │
│  ┌─ .modal (max-width:700px, max-height:85vh) ──────┐ │
│  │ ┌─ .modal-header ──────────────────────────────┐ │ │
│  │ │ padding: 16px 20px                            │ │ │
│  │ │ ┌─ h3 ──────────── [✕ .modal-close] ───────┐ │ │ │
│  │ │ │ font-size:14px                             │ │ │ │
│  │ │ └────────────────────────────────────────────┘ │ │ │
│  │ └── border-bottom:1px ──────────────────────────┘ │ │
│  │                                                    │ │
│  │ ┌─ .modal-body ─────────────────────────────────┐ │ │
│  │ │ padding: 20px                                  │ │ │
│  │ │ 【表单内容 / 详情 / 确认文字】                  │ │ │
│  │ │ max-height: (85vh - 57px-头 - 52px-尾)        │ │ │
│  │ └────────────────────────────────────────────────┘ │ │
│  │                                                    │ │
│  │ ┌─ .modal-footer ───────────────────────────────┐ │ │
│  │ │ padding: 12px 20px                             │ │ │
│  │ │                     [取消] [确认]               │ │ │
│  │ └── border-top:1px ─────────────────────────────┘ │ │
│  └────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────┘
```

---

## 六、按钮系统

```
.btn {
  padding: 7px 16px;          /* 标准按钮 */
  border: none;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;           /* 7+7+行高 */
}

.btn-sm  { padding: 4px 10px; font-size: 11px; min-height: 28px; }
.btn-xs  { padding: 2px 8px;  font-size: 10px; border-radius: 3px; min-height: 24px; }

.btn-primary   { background: #3B82F6; color: #12151C; }
.btn-primary:hover { background: #60A5FA; }
.btn-success   { background: #10B981; color: #fff; }
.btn-warning   { background: #F59E0B; color: #1a1a2e; }
.btn-danger    { background: #E11D48; color: #fff; }
.btn-outline   { background: transparent; border:1px solid rgba(255,255,255,0.06); color: #94A1B5; }
.btn-outline:hover { border-color: #3B82F6; color: #3B82F6; }
.btn:disabled  { opacity: 0.4; cursor: not-allowed; }
```

---

## 七、表单系统

```
.form-group   { margin-bottom: 14px; }
.form-label   { display: block; font-size: 11px; color: #94A1B5; margin-bottom: 4px; font-weight: 500; }
.form-input   { width: 100%; padding: 8px 12px; background: #252936; border: 1px solid rgba(255,255,255,0.08); border-radius: 4px; color: #DDE3EC; font-size: 12px; }
.form-select  { width: 100%; padding: 8px 12px; background: #252936; border: 1px solid rgba(255,255,255,0.08); border-radius: 4px; color: #DDE3EC; font-size: 12px; cursor: pointer; appearance: none; padding-right: 30px; /* 下拉箭头空间 */ }
.form-textarea{ width: 100%; padding: 8px 12px; resize: vertical; min-height: 80px; }
.form-row     { display: flex; gap: 12px; }
.form-row > * { flex: 1; }
.form-check   { display: flex; align-items: center; gap: 8px; }
.form-check input[type="checkbox"] { width: 14px; height: 14px; accent-color: #3B82F6; }
.form-input-sm{ height: 30px; padding: 4px 8px; font-size: 12px; }
```

---

## 八、表格系统

### 标准表格 (table)

```
table    { width: 100%; border-collapse: collapse; font-size: 12px; }
th       { padding: 10px 12px; text-align: left; background: #252936; color: #94A1B5; font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1px solid rgba(255,255,255,0.08); }
td       { padding: 10px 12px; border-bottom: 1px solid rgba(255,255,255,0.08); color: #DDE3EC; }
tr:hover td { background: #252936; }
```

每行最小高度：`10 + 行高(~16px) + 10 = 36px`

### .data-table（工业数据表）

```
.data-table              { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums lining-nums; }
.data-table th           { padding: 8px 12px; font-size: 11px; }
.data-table td           { padding: 8px 12px; font-variant-numeric: tabular-nums lining-nums; }
.data-table td.numeric   { text-align: right; font-family: var(--font-mono); }
.data-table tbody tr:hover td { background-color: rgba(59,130,246,0.06); }
```

### .gw-table（工业网关数据表）

```
.gw-table                       { width: 100%; border-collapse: collapse; }
.gw-table td                    { padding: 8px 12px; border-bottom: 1px solid rgba(255,255,255,0.04); font-size: 13px; }
.gw-table th                    { padding: 8px 12px; font-size: 11px; }
.gw-table tr:nth-child(even) td { background-color: rgba(255,255,255,0.01); }
```

---

## 九、标签/徽章系统

```
.tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 10px;
  font-size: 10px;
  font-weight: 500;
  line-height: 1.4;
}

状态标签:
.tag-draft        { background:#3a3a5e; color:#8ba4bc; }
.tag-ready        { background:#1a3a5e; color:#4fc3f7; }
.tag-calling      { background:#5a4a1e; color:#ffa726; }
.tag-success      { background:#1a3e2a; color:#66bb6a; }
.tag-failed       { background:#4e1a1a; color:#ef5350; }
.tag-awaiting     { background:#3a2a5e; color:#b39ddb; }
.tag-completed    { background:#1a3e3a; color:#4db6ac; }
.tag-archived     { background:#2a2a3e; color:#666; }
.tag-feedback     { background:#5a3e10; color:#ffb74d; }
.tag-feedback-done{ background:#243a10; color:#aed581; }
.tag-reviewing    { background:#103a4e; color:#4dd0e1; }
.tag-review-done  { background:#20184e; color:#9fa8da; }

优先级标签:
.tag-high   { background:#4e1a1a; color:#ef5350; }
.tag-medium { background:#5a4a1e; color:#ffa726; }
.tag-low    { background:#2a3a1e; color:#66bb6a; }

密级标签:
.tag-normal    { background:#1a3a5e; color:#4fc3f7; }
.tag-sensitive { background:#5a3a1e; color:#ffa726; }
.tag-core      { background:#4e1a1a; color:#ef5350; }
```

---

## 十、工艺建模中心 — 精确布局

```
.pm-page {
  display: flex;
  flex-direction: column;
  gap: 12px;               /* 头部与内容区间距 */
  padding: 16px;           /* 四边内边距 */
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.pm-page-header {
  flex-shrink: 0;
}
.pm-page-header h2 { font-size: 16px; font-weight: 700; }
.pm-page-subtitle { font-size: 11px; color: #5C6A7F; margin-top: 2px; }

.pm-content {
  display: flex;
  gap: 16px;               /* 左右列间距 */
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
```

### 树节点行

```
.pm-node-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  background: #12151C;
}

节点行内部元素分布:
[⠿ 拖拽] [▶ 展开] [🏭 图标] [名称......................] [CODE] [meta]  [✏️][🔽][✕]
 14px        18px     14px       flex:1                 等宽    灰色    操作按钮组
 gap:6px → 各元素间距统一为 6px
```

### 节点子级缩进

```
.pm-node-children { padding: 4px 0 4px 20px; }  /* 左侧缩进 20px */
.pm-area-node  { border: 1px solid rgba(255,255,255,0.08); border-radius: 6px; }
.pm-stage-node { border: 1px solid rgba(255,255,255,0.08); margin: 2px 0; }
.pm-unit-node  { border: 1px solid rgba(255,255,255,0.08); margin: 2px 0; }
```

---

## 十一、Toast 提示系统

```
.toast-container {
  position: fixed;
  bottom: 24px;
  right: 20px;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.toast {
  padding: 12px 20px;
  border-radius: 6px;
  font-size: 12px;
  max-width: 360px;
  animation: slideIn 0.3s ease;  /* 从右侧滑入 */
}
```

---

## 十二、侧边 Drawer（右侧抽屉面板）

```
.drawer-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.5); z-index: 900; }
.drawer { position: fixed; top: 0; right: 0; height: 100vh; width: min(640px, 90vw); background: #1C1F2A; border-left: 1px solid rgba(255,255,255,0.08); box-shadow: -4px 0 32px rgba(0,0,0,0.5); display: flex; flex-direction: column; z-index: 901; }
.drawer-header { padding: 16px 20px; border-bottom: 1px solid rgba(255,255,255,0.08); }
.drawer-body   { flex: 1; overflow-y: auto; padding: 20px; }
.drawer-footer { padding: 12px 20px; border-top: 1px solid rgba(255,255,255,0.08); }
```

---

## 十三、分页控件

```
.pagination {
  display: flex;
  justify-content: center;
  gap: 4px;
  margin-top: 16px;
}
.pagination .page-btn {
  padding: 4px 10px;
  border: 1px solid rgba(255,255,255,0.08);
  background: #1C1F2A;
  color: #94A1B5;
  font-size: 11px;
  border-radius: 4px;
}
.pagination .page-btn.active {
  background: #3B82F6;
  color: #12151C;
  border-color: #3B82F6;
}
```

---

## 十四、搜索栏

```
.search-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  align-items: center;
}
.search-bar .form-input { max-width: 300px; }
```

---

## 十五、详情网格

```
.detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}
.detail-item {
  padding: 10px 12px;
  background: #252936;
  border-radius: 4px;
}
.detail-item .label { font-size: 10px; color: #5C6A7F; text-transform: uppercase; }
.detail-item .value { font-size: 13px; color: #DDE3EC; margin-top: 2px; font-weight: 500; }
```

---

## 十六、分割面板 (`.split-panel`)

```
.split-panel { display: flex; gap: 1px; background: rgba(255,255,255,0.08); border-radius: 6px; overflow: hidden; min-height: 400px; }
.split-left  { width: 240px; background: #12151C; padding: 12px; overflow-y: auto; }
.split-right { flex: 1; background: #12151C; padding: 16px; overflow-y: auto; }
```

---

## 十七、Z-Index 层级一览

| z-index | 元素 | 说明 |
|---------|------|------|
| 0 (默认) | #app, .main-area, .content | 主内容 |
| 500 | `.task-dropdown` | 任务操作下拉菜单 |
| 900 | `.drawer-overlay` | 侧边 Drawer 遮罩 |
| 901 | `.drawer` | 侧边 Drawer 面板 |
| 1000 | `.modal-overlay` | 弹窗遮罩 |
| 9998 | `#startupOverlay` | 启动过渡动画 |
| 9999 | `#authOverlay`, `.toast-container` | 登录遮罩 + Toast |

---

> 基于 `src/renderer/styles.css` 全部 2000+ 行规则精确逐行分析，所有数值均为源码实际值。