// ── 工艺图谱节点类型常量（R2 首刀从 page-process-graph.js 抽出）──────────────
// 依赖：t()（app.js 已在此之前加载）
// 被依赖：page-process-graph.js（index.html 中紧跟其后加载）

// 节点类型 → X6 形状与尺寸
var _PG_NODE_SHAPES = {
  'reactor':        { shape: 'rect',    w: 90, h: 54, rx: 8 },
  'tank':           { shape: 'ellipse', w: 80, h: 60, rx: 0 },
  'heat-exchanger': { shape: 'rect',    w: 90, h: 44, rx: 4 },
  'pump':           { shape: 'ellipse', w: 56, h: 56, rx: 0 },
  'valve':          { shape: 'ellipse', w: 44, h: 44, rx: 0 },
  'sensor':         { shape: 'rect',    w: 60, h: 36, rx: 4 },
  'unit':           { shape: 'rect',    w: 90, h: 50, rx: 6 },
  // CogniGraph Builder P1 — 物料口节点类型
  'source':         { shape: 'rect',    w: 80, h: 46, rx: 23 }, // 圆角矩形象征进料口
  'sink':           { shape: 'rect',    w: 80, h: 46, rx: 23 }, // 圆角矩形象征产品口
  'sample':         { shape: 'rect',    w: 70, h: 40, rx: 4 },  // 小矩形象征采样点
  // V6.7 J13：装置级公用工程接入口。与 source/sink 同为"装置边界口"，故用同族圆角矩形；
  // 略宽是因为它一个节点同时承载电/蒸汽/燃料气三项计量。
  'utility':        { shape: 'rect',    w: 96, h: 46, rx: 23 },
  // #10 治标：针状焦延迟焦化装置专用设备
  'furnace':        { shape: 'rect',    w: 100, h: 54, rx: 8 },
  'coke-drum':      { shape: 'rect',    w: 70,  h: 70, rx: 6 },
  'fractionator':   { shape: 'rect',    w: 80,  h: 80, rx: 4 },
  // V6.7 J13：通用塔器。6 个预制包（抽提塔/精制槽/吸收塔/萃取精馏塔/层析柱/纯化器）一直在用
  // 这个类型，却从未在本文件登记过——界面把裸英文 'tower' 直接上屏，与 J4 同型。
  'tower':          { shape: 'rect',    w: 64,  h: 88, rx: 6 },
  'condenser':      { shape: 'rect',    w: 90,  h: 44, rx: 6 },
};

var _PG_NODE_TYPE_LABELS = {
  'reactor': '反应器', 'tank': '储罐', 'heat-exchanger': '换热器',
  'pump': '泵', 'valve': '阀门', 'sensor': '传感器/仪表', 'unit': '操作单元',
  // P1 物料口
  'source': '进料口', 'sink': '产品口', 'sample': '采样点',
  // V6.7 J13：装置级公用工程（电/蒸汽/燃料气）接入边界
  'utility': '公用工程接入口',
  // #10 治标：针状焦延迟焦化装置专用设备
  'furnace': '加热炉', 'coke-drum': '焦炭鼓', 'fractionator': '分馏塔', 'condenser': '冷凝器',
  'tower': '塔器',
  // 第三期：完整化工设备地基
  'sphere': '球罐', 'silo': '料仓/料斗', 'packed-column': '填料塔',
  'fixed-bed': '固定床反应器', 'fluidized-bed': '流化床反应器', 'tubular-reactor': '管式反应器',
  'crystallizer': '结晶器', 'air-cooler': '空冷器', 'plate-exchanger': '板式换热器',
  'reciprocating-pump': '往复泵', 'turbine': '透平/膨胀机', 'ejector': '喷射器',
  'centrifuge': '离心机', 'dryer': '干燥器', 'crusher': '破碎机', 'screen': '振动筛', 'conveyor': '输送机',
  'control-valve': '调节阀', 'check-valve': '止回阀', 'relief-valve': '安全阀',
  'separator': '分离器', 'cyclone': '旋风分离器', 'filter': '过滤器', 'mixer': '混合器',
  'compressor': '压缩机', 'cooling-tower': '冷却塔', 'flare': '火炬',
};

// 节点类型 → 画布描边颜色（在编辑态给各类节点不同颜色区分）
var _PG_NODE_TYPE_COLORS = {
  'source':         '#10B981',  // 绿：原料/进料
  'sink':           '#7C3AED',  // 紫：产品
  'sample':         '#F59E0B',  // 琥珀：中间采样
  'utility':        '#0EA5E9',  // 天蓝：公用工程（与物料的绿/紫区分开）
  'reactor':        '#3B82F6',  // 蓝：反应器
  'tank':           '#3B82F6',
  'heat-exchanger': '#F97316',  // 橙：换热器
  'pump':           '#06B6D4',  // 青：泵
  'valve':          '#8B5CF6',  // 紫：阀门
  'sensor':         '#EC4899',  // 粉：传感器
  'unit':           '#5C6A7F',  // 灰：通用单元
  // #10 治标：针状焦延迟焦化装置专用设备
  'furnace':        '#EF4444',  // 红：加热炉
  'coke-drum':      '#D97706',  // 深琥珀：焦炭鼓
  'fractionator':   '#2563EB',  // 深蓝：分馏塔
  'tower':          '#1D4ED8',  // 靛蓝：通用塔器（与分馏塔同族、可区分）
  'condenser':      '#0891B2',  // 青蓝：冷凝器
  // 第三期：完整化工设备地基（按功能分色）
  'sphere':            '#3B82F6', // 蓝：储存
  'silo':              '#64748B', // 石板灰：固体料仓
  'packed-column':     '#0EA5E9', // 天蓝：塔器
  'fixed-bed':         '#2563EB', // 深蓝：反应器
  'fluidized-bed':     '#1D4ED8',
  'tubular-reactor':   '#4F46E5', // 靛蓝：管式反应器
  'crystallizer':      '#6366F1',
  'air-cooler':        '#FB923C', // 橙：换热
  'plate-exchanger':   '#EA580C',
  'cooling-tower':     '#0891B2', // 青蓝
  'reciprocating-pump':'#0891B2', // 青：流体机械
  'compressor':        '#22D3EE',
  'turbine':           '#14B8A6', // 蓝绿
  'ejector':           '#2DD4BF',
  'mixer':             '#06B6D4',
  'separator':         '#0891B2', // 分离设备
  'cyclone':           '#0E7490',
  'centrifuge':        '#14B8A6',
  'filter':            '#0D9488',
  'control-valve':     '#7C3AED', // 紫：阀门
  'check-valve':       '#A78BFA',
  'relief-valve':      '#EF4444', // 红：安全阀
  'crusher':           '#A16207', // 棕：固体处理
  'screen':            '#CA8A04',
  'conveyor':          '#78716C',
  'dryer':             '#B45309',
  'flare':             '#F97316', // 橙：火炬
};

// P0-A3：可挂载"操作周期"卡片的设备节点类型（周期维度——P0-A1 设备类目落地前的务实选择）
var _PG_CYCLE_CAPABLE_TYPES = ['reactor', 'tank', 'heat-exchanger', 'unit', 'furnace', 'coke-drum', 'fractionator',
  'fixed-bed', 'fluidized-bed', 'tubular-reactor', 'crystallizer', 'packed-column', 'sphere', 'silo', 'dryer', 'separator'];

// 组件坞分组定义（第三期：完整化工设备地基；图标由 _pgRenderStencil 渲染对应 P&ID 符号缩略图，不用 emoji）
var _PG_STENCIL_GROUPS = [
  {
    label: t('物料口'),
    tip: t('节点类型决定数据进任务上下文数据包哪一层'),
    items: [
      { type: 'source', label: t('进料口 (Source)'), color: 'var(--color-legacy-10b981)', desc: t('→ 原料质量 layer2') },
      { type: 'sink',   label: t('产品口 (Sink)'),   color: 'var(--color-legacy-7c3aed)', desc: t('→ 产品质量 layer5') },
      { type: 'sample', label: t('采样点 (Sample)'), color: 'var(--color-legacy-f59e0b)', desc: t('→ 中间产出 layer4') },
    ],
  },
  {
    label: t('反应器'),
    items: [
      { type: 'reactor',         label: t('反应器（搅拌）'), color: 'var(--color-legacy-3b82f6)' },
      { type: 'fixed-bed',       label: t('固定床反应器'),   color: 'var(--color-legacy-2563eb)' },
      { type: 'fluidized-bed',   label: t('流化床反应器'),   color: 'var(--color-legacy-1d4ed8)' },
      { type: 'tubular-reactor', label: t('管式反应器'),     color: 'var(--color-legacy-4f46e5)' },
      { type: 'crystallizer',    label: t('结晶器'),         color: 'var(--color-legacy-6366f1)' },
    ],
  },
  {
    label: t('塔器'),
    items: [
      { type: 'fractionator',  label: t('分馏塔'),          color: 'var(--color-legacy-2563eb)' },
      { type: 'packed-column', label: t('填料塔/吸收塔'),   color: 'var(--color-legacy-0ea5e9)' },
    ],
  },
  {
    label: t('分离设备'),
    items: [
      { type: 'separator',  label: t('分离器/闪蒸罐'), color: 'var(--color-legacy-0891b2)' },
      { type: 'cyclone',    label: t('旋风分离器'),     color: 'var(--color-legacy-0e7490)' },
      { type: 'centrifuge', label: t('离心机'),         color: 'var(--color-legacy-14b8a6)' },
      { type: 'filter',     label: t('过滤器'),         color: 'var(--color-legacy-0d9488)' },
    ],
  },
  {
    label: t('储存容器'),
    items: [
      { type: 'tank',   label: t('储罐'),     color: 'var(--color-legacy-3b82f6)' },
      { type: 'sphere', label: t('球罐'),     color: 'var(--color-legacy-3b82f6)' },
      { type: 'silo',   label: t('料仓/料斗'), color: 'var(--color-legacy-64748b)' },
    ],
  },
  {
    label: t('换热设备'),
    items: [
      { type: 'heat-exchanger',  label: t('管壳换热器'),   color: 'var(--color-legacy-f97316)' },
      { type: 'plate-exchanger', label: t('板式换热器'),   color: 'var(--color-legacy-ea580c)' },
      { type: 'air-cooler',      label: t('空冷器'),       color: 'var(--color-legacy-fb923c)' },
      { type: 'cooling-tower',   label: t('冷却塔'),       color: 'var(--color-legacy-0891b2)' },
      { type: 'furnace',         label: t('加热炉'),       color: 'var(--color-legacy-ef4444)' },
    ],
  },
  {
    label: t('流体机械'),
    items: [
      { type: 'pump',               label: t('离心泵'),     color: 'var(--color-legacy-06b6d4)' },
      { type: 'reciprocating-pump', label: t('往复泵'),     color: 'var(--color-legacy-0891b2)' },
      { type: 'compressor',         label: t('压缩机'),     color: 'var(--color-legacy-22d3ee)' },
      { type: 'turbine',            label: t('透平/膨胀机'), color: 'var(--color-legacy-14b8a6)' },
      { type: 'ejector',            label: t('喷射器'),     color: 'var(--color-legacy-2dd4bf)' },
      { type: 'mixer',              label: t('混合器'),     color: 'var(--color-legacy-06b6d4)' },
    ],
  },
  {
    label: t('阀门仪表'),
    items: [
      { type: 'valve',         label: t('阀门'),       color: 'var(--color-legacy-8b5cf6)' },
      { type: 'control-valve', label: t('调节阀'),     color: 'var(--color-legacy-7c3aed)' },
      { type: 'check-valve',   label: t('止回阀'),     color: 'var(--color-legacy-a78bfa)' },
      { type: 'relief-valve',  label: t('安全阀'),     color: 'var(--color-legacy-ef4444)' },
      { type: 'sensor',        label: t('传感器/仪表'), color: 'var(--color-legacy-ec4899)' },
    ],
  },
  {
    label: t('固体处理'),
    items: [
      { type: 'crusher',  label: t('破碎机/磨机'), color: 'var(--color-legacy-a16207)' },
      { type: 'screen',   label: t('振动筛'),     color: 'var(--color-legacy-ca8a04)' },
      { type: 'conveyor', label: t('输送机'),     color: 'var(--color-legacy-78716c)' },
      { type: 'dryer',    label: t('干燥器'),     color: 'var(--color-legacy-b45309)' },
    ],
  },
  {
    label: t('公用与其他'),
    items: [
      { type: 'flare', label: t('火炬/烟囱'), color: 'var(--color-legacy-f97316)' },
      { type: 'unit',  label: t('操作单元'),  color: 'var(--color-legacy-5c6a7f)' },
    ],
  },
  {
    label: t('焦化专用'),
    tip: t('针状焦延迟焦化装置专用设备'),
    items: [
      { type: 'coke-drum',    label: t('焦炭鼓'), color: 'var(--color-legacy-d97706)' },
      { type: 'condenser',    label: t('冷凝器'), color: 'var(--color-legacy-0891b2)' },
    ],
  },
];

var _PG_EDGE_COLORS = {
  'material': '#10B981',    // 物料流：正常绿
  'energy':   '#F59E0B',    // 能量流：琥珀黄
  'signal':   '#3B82F6',    // 信号流：工业蓝
};
