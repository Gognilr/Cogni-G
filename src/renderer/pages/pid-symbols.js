// ─────────────────────────────────────────────────────────────────────────────
// pid-symbols.js — P&ID 工艺设备符号库（AntV X6 自定义节点）
//
// 设计：每个设备类型对应一条「单 path body」——主轮廓 + 内部细节（塔盘/炉管/搅拌/
// 蜗壳等）合并为同一条 SVG path 的多个子路径。好处：
//   ① 选中高亮（page-process-graph.js `_pgSelectNode` 对 body/stroke 赋值）一次给
//      整个符号统一着色，无需多 selector 协调；
//   ② 标签置于符号下方（textVerticalAnchor:'top' + refY:'100%'），不与内部细节重叠。
// 颜色全部由调用方（_pgBuildNodeConfig）按 _PG_NODE_TYPE_COLORS 注入到 body/stroke，
// 本文件不写死设备色（仅给注册期中性默认）。坐标在各自 w×h 局部坐标系内（无负值）。
//
// 加载顺序：index.html 中置于 @antv/x6 之后、page-process-graph.js 之前。
// page-process-graph / page-task-data-editor 在建图前各自惰性调用 registerPidSymbols()。
// ─────────────────────────────────────────────────────────────────────────────
(function () {
  'use strict';

  // X6 渲染到 SVG，presentation 属性里写 var(--css) 浏览器不解析 → 回退默认黑色
  // （「节点黑底看不清字」根因）。这里把主题 CSS 变量解析成具体色值（随暗/亮主题翻转）。
  function _pidCssColor(name, fallback) {
    try {
      var v = (getComputedStyle(document.body).getPropertyValue(name) || '').trim();
      return v || fallback;
    } catch (e) { return fallback; }
  }

  // type → { w, h, d }；d 为合并子路径。tower/condenser 复用塔/换热器。
  var SYMBOLS = {
    // 立式容器（带上下封头）
    'tank': {
      w: 80, h: 64,
      d: 'M10,18 Q10,4 40,4 Q70,4 70,18 L70,46 Q70,60 40,60 Q10,60 10,46 Z',
    },
    // 分馏塔（塔体 + 4 道塔盘）
    'fractionator': {
      w: 70, h: 84,
      d: 'M14,8 Q14,3 35,3 Q56,3 56,8 L56,76 Q56,81 35,81 Q14,81 14,76 Z'
       + ' M17,24 L53,24 M17,38 L53,38 M17,52 L53,52 M17,66 L53,66',
    },
    // 焦炭塔（锥底）
    'coke-drum': {
      w: 70, h: 78,
      d: 'M14,12 Q14,5 35,5 Q56,5 56,12 L56,46 L35,72 L14,46 Z',
    },
    // 反应器（带搅拌轴 + 桨叶）
    'reactor': {
      w: 84, h: 64,
      d: 'M12,18 Q12,8 42,8 Q72,8 72,18 L72,46 Q72,56 42,56 Q12,56 12,46 Z'
       + ' M42,3 L42,42 M33,42 L51,42 M36,48 L48,48',
    },
    // 加热炉（炉膛 + 两道炉管 + 明火）
    'furnace': {
      w: 100, h: 56,
      d: 'M6,8 L94,8 L94,48 L6,48 Z'
       + ' M16,20 L84,20 M16,30 L84,30'
       + ' M50,38 Q44,45 47,50 Q50,46 50,50 Q53,46 53,50 Q56,45 50,38 Z',
    },
    // 管壳式换热器（壳体 + U 形管束 + 接管）
    'heat-exchanger': {
      w: 90, h: 44,
      d: 'M14,7 Q5,7 5,22 Q5,37 14,37 L76,37 Q85,37 85,22 Q85,7 76,7 Z'
       + ' M16,15 L70,15 Q76,15 76,22 Q76,29 70,29 L16,29'
       + ' M30,7 L30,2 M50,7 L50,2',
    },
    // 离心泵（蜗壳圆 + 叶轮三角 + 出口/底座）
    'pump': {
      w: 56, h: 56,
      d: 'M6,30 A22,22 0 1,0 50,30 A22,22 0 1,0 6,30 Z'
       + ' M17,40 L28,18 L39,40 Z'
       + ' M28,8 L28,2 M13,52 L43,52',
    },
    // 阀门（蝶形 + 阀杆 + 手轮）
    'valve': {
      w: 48, h: 44,
      d: 'M8,14 L8,34 L24,24 Z M40,14 L40,34 L24,24 Z'
       + ' M24,24 L24,9 M16,9 L32,9',
    },
    // 仪表 / 传感器（ISA 圆泡）
    'sensor': {
      w: 52, h: 44,
      d: 'M5,23 A21,21 0 1,0 47,23 A21,21 0 1,0 5,23 Z',
    },

    // ── 第二期补齐：物料口 / 通用单元 ──────────────────────────────────────
    // 进料口（右向进料箭头：尾矩形 + 箭头，象征物料进入工艺）
    'source': {
      w: 62, h: 44,
      d: 'M4,14 L36,14 L36,6 L58,22 L36,38 L36,30 L4,30 Z',
    },
    // 产品口（右向五边形 off-page 连接符，象征产品离开工艺）
    'sink': {
      w: 62, h: 44,
      d: 'M4,8 L42,8 L58,22 L42,36 L4,36 Z',
    },
    // 采样点（锥形瓶：瓶颈 + 三角瓶身 + 液面线，呼应组件坞 ⚗ 图标）
    'sample': {
      w: 48, h: 50,
      d: 'M19,4 L29,4 L29,16 L42,44 L6,44 L19,16 Z M16,4 L32,4 M13,37 L35,37',
    },
    // 操作单元（带顶栏的工艺块：圆角矩形 + 顶部分隔线，区别于裸矩形）
    'unit': {
      w: 90, h: 50,
      d: 'M8,6 L82,6 Q86,6 86,10 L86,40 Q86,44 82,44 L8,44 Q4,44 4,40 L4,10 Q4,6 8,6 Z M4,17 L86,17',
    },

    // ── 第二期补齐：常见工艺设备（供行业包自定义设备类目就近匹配）────────────
    // 压缩机 / 鼓风机（梯形：进口窄→出口宽）
    'compressor': {
      w: 64, h: 48,
      d: 'M8,8 L56,16 L56,32 L8,40 Z',
    },
    // 过滤器 / 过滤器（立式胶囊 + 斜向滤网线）
    'filter': {
      w: 48, h: 60,
      d: 'M10,8 Q10,3 24,3 Q38,3 38,8 L38,52 Q38,57 24,57 Q10,57 10,52 Z'
       + ' M14,18 L34,30 M14,30 L34,42',
    },
    // 分离器 / 闪蒸罐（卧式胶囊容器 + 气液界面线）
    'separator': {
      w: 96, h: 46,
      d: 'M22,4 Q4,4 4,23 Q4,42 22,42 L74,42 Q92,42 92,23 Q92,4 74,4 Z'
       + ' M12,27 L84,27',
    },
    // 冷却塔（双曲收腰塔身 + 顶部水盘线）
    'cooling-tower': {
      w: 70, h: 64,
      d: 'M14,4 L56,4 L46,30 L60,60 L10,60 L24,30 Z M14,4 L56,4',
    },
    // 旋风分离器（上柱体 + 下倒锥 + 切向进口）
    'cyclone': {
      w: 56, h: 70,
      d: 'M10,6 L46,6 L46,34 L28,64 L10,34 Z M46,12 L54,12',
    },
    // 混合器（容器 + 静态混合内件折线）
    'mixer': {
      w: 84, h: 48,
      d: 'M10,8 L74,8 L74,40 L10,40 Z M18,14 L66,34 M18,34 L66,14',
    },

    // ── 第三期补齐：完整化工设备地基 ────────────────────────────────────────
    // 储存容器 -----------------------------------------------------------------
    // 球罐（球形储罐 + 两腿 + 赤道线，LPG/液化气储存）
    'sphere': {
      w: 60, h: 64,
      d: 'M6,28 A24,24 0 1,0 54,28 A24,24 0 1,0 6,28 Z M6,28 L54,28 M16,49 L12,62 M44,49 L48,62',
    },
    // 料仓 / 料斗（柱体 + 锥底 + 出料口，固体料仓）
    'silo': {
      w: 56, h: 70,
      d: 'M8,6 L48,6 L48,40 L34,64 L22,64 L8,40 Z M8,13 L48,13 M25,64 L25,68 L31,68 L31,64',
    },
    // 塔器 ---------------------------------------------------------------------
    // 填料塔 / 吸收塔 / 汽提塔（高塔身 + 两段填料斜线）
    'packed-column': {
      w: 54, h: 88,
      d: 'M12,6 Q12,2 27,2 Q42,2 42,6 L42,82 Q42,86 27,86 Q12,86 12,82 Z'
       + ' M12,22 L42,22 M12,40 L42,40 M16,26 L24,36 M26,26 L34,36'
       + ' M12,52 L42,52 M12,70 L42,70 M16,56 L24,66 M26,56 L34,66',
    },
    // 反应器 -------------------------------------------------------------------
    // 固定床反应器（立式容器 + 催化剂床斜纹带）
    'fixed-bed': {
      w: 60, h: 78,
      d: 'M12,8 Q12,3 30,3 Q48,3 48,8 L48,70 Q48,75 30,75 Q12,75 12,70 Z'
       + ' M12,30 L48,30 M12,50 L48,50 M16,34 L26,46 M28,34 L38,46 M40,34 L46,42',
    },
    // 流化床反应器（立式容器 + 分布板 + 流化气泡）
    'fluidized-bed': {
      w: 60, h: 78,
      d: 'M12,8 Q12,3 30,3 Q48,3 48,8 L48,70 Q48,75 30,75 Q12,75 12,70 Z'
       + ' M14,54 L46,54 M22,34 a4,4 0 1,0 8,0 a4,4 0 1,0 -8,0'
       + ' M32,44 a3,3 0 1,0 6,0 a3,3 0 1,0 -6,0 M25,24 a3,3 0 1,0 6,0 a3,3 0 1,0 -6,0',
    },
    // 管式反应器 / PFR（蛇形盘管）
    'tubular-reactor': {
      w: 64, h: 52,
      d: 'M8,10 L52,10 Q60,10 60,18 Q60,26 52,26 L12,26 Q4,26 4,34 Q4,42 12,42 L56,42',
    },
    // 结晶器（容器 + 内导流筒回路）
    'crystallizer': {
      w: 64, h: 60,
      d: 'M12,12 Q12,6 32,6 Q52,6 52,12 L52,48 Q52,54 32,54 Q12,54 12,48 Z'
       + ' M26,10 L26,40 M38,10 L38,40 M26,40 Q32,46 38,40',
    },
    // 换热设备 -----------------------------------------------------------------
    // 空冷器 / 鳍片风扇冷却器（管束箱 + 两个风扇）
    'air-cooler': {
      w: 96, h: 46,
      d: 'M8,20 L88,20 L88,44 L8,44 Z'
       + ' M28,8 A11,11 0 1,0 28,30 A11,11 0 1,0 28,8 M20,11 L36,27 M36,11 L20,27'
       + ' M68,8 A11,11 0 1,0 68,30 A11,11 0 1,0 68,8 M60,11 L76,27 M76,11 L60,27',
    },
    // 板式换热器（框架 + 多片竖板）
    'plate-exchanger': {
      w: 56, h: 60,
      d: 'M10,6 L46,6 L46,54 L10,54 Z M16,6 L16,54 M22,6 L22,54 M28,6 L28,54 M34,6 L34,54 M40,6 L40,54',
    },
    // 流体机械 -----------------------------------------------------------------
    // 往复泵 / 容积泵（泵壳方块 + 圆 + 进出口接管）
    'reciprocating-pump': {
      w: 60, h: 48,
      d: 'M8,10 L52,10 L52,42 L8,42 Z M30,26 m-11,0 a11,11 0 1,0 22,0 a11,11 0 1,0 -22,0'
       + ' M0,26 L8,26 M52,26 L60,26',
    },
    // 透平 / 膨胀机（沿流向扩张的梯形 + 轴）
    'turbine': {
      w: 64, h: 48,
      d: 'M8,18 L8,30 L56,42 L56,6 Z M56,24 L62,24',
    },
    // 喷射器 / 蒸汽喷射（收缩段 + 扩散段 + 动力喷嘴）
    'ejector': {
      w: 72, h: 40,
      d: 'M4,14 L30,14 L30,8 L44,20 L30,32 L30,26 L4,26 Z M44,20 L68,12 L68,28 Z M37,2 L37,14',
    },
    // 分离 / 固体处理 ----------------------------------------------------------
    // 离心机（外壳圆 + 内转鼓 + 进料）
    'centrifuge': {
      w: 60, h: 56,
      d: 'M8,28 A22,22 0 1,0 52,28 A22,22 0 1,0 8,28 Z'
       + ' M30,28 m-10,0 a10,10 0 1,0 20,0 a10,10 0 1,0 -20,0 M30,6 L30,2',
    },
    // 干燥器 / 转鼓（卧式滚筒 + 托轮）
    'dryer': {
      w: 88, h: 48,
      d: 'M10,14 L78,14 L78,38 L10,38 Z M10,14 Q4,26 10,38 M78,14 Q84,26 78,38'
       + ' M22,38 L18,44 L26,44 Z M66,38 L62,44 L70,44 Z',
    },
    // 破碎机 / 磨机（料斗 + 锯齿破碎面）
    'crusher': {
      w: 60, h: 46,
      d: 'M10,8 L50,8 L50,26 L36,26 L30,40 L24,26 L10,26 Z M18,15 L24,21 L30,15 L36,21 L42,15',
    },
    // 振动筛（斜置筛面 + 筛网 + 弹簧）
    'screen': {
      w: 72, h: 34,
      d: 'M8,14 L64,10 L66,18 L10,22 Z M14,20 L16,18 M24,19 L26,17 M34,18 L36,16 M44,17 L46,15'
       + ' M10,23 L7,31 M64,19 L67,27',
    },
    // 输送机 / 皮带（两滚筒 + 上下皮带）
    'conveyor': {
      w: 96, h: 40,
      d: 'M16,10 A10,10 0 1,0 16,30 A10,10 0 1,0 16,10 M80,10 A10,10 0 1,0 80,30 A10,10 0 1,0 80,10'
       + ' M16,8 L80,8 M16,32 L80,32',
    },
    // 阀门 / 公用 --------------------------------------------------------------
    // 调节阀（球阀体 + 膜头执行机构）
    'control-valve': {
      w: 52, h: 58,
      d: 'M10,42 L10,54 L26,48 Z M42,42 L42,54 L26,48 Z M26,48 L26,30 M14,30 A12,12 0 0,1 38,30 L38,30 Z',
    },
    // 止回阀（阀体 + 阀瓣 + 流向箭头）
    'check-valve': {
      w: 52, h: 42,
      d: 'M8,10 L8,30 L26,20 Z M44,10 L44,30 L26,20 Z M26,20 L37,12'
       + ' M12,37 L34,37 M34,37 L30,34 M34,37 L30,40',
    },
    // 安全阀 / 泄压阀（角式阀体 + 弹簧）
    'relief-valve': {
      w: 48, h: 58,
      d: 'M10,52 L10,40 L22,40 L22,52 Z M22,46 L38,46'
       + ' M16,40 L16,32 L21,28 L13,24 L21,20 L13,16 L21,12 L16,8',
    },
    // 火炬 / 烟囱（塔架 + 火焰）
    'flare': {
      w: 44, h: 82,
      d: 'M16,78 L16,22 L28,22 L28,78 Z M16,22 Q22,6 28,22 M22,22 Q18,12 22,5 Q26,12 22,22 Z',
    },
  };

  // ── 别名 / 归一映射 ──────────────────────────────────────────────────────────
  // 同义码（含行业包惯用的下划线码：coke_drum / heat_exchanger 等）→ 已有符号。
  // pidSymbolFor 还会做「下划线↔连字符」归一与关键字子串就近匹配，故此表只列不规则同义词。
  var ALIASES = {
    // 塔器
    'tower': 'fractionator', 'column': 'fractionator', 'frac-tower': 'fractionator',
    'distillation-column': 'fractionator', 'distillation': 'fractionator',
    'scrubber': 'packed-column', 'absorber': 'packed-column', 'stripper': 'packed-column',
    'absorption-tower': 'packed-column', 'wash-tower': 'packed-column', 'packed-bed-column': 'packed-column',
    // 换热
    'condenser': 'heat-exchanger', 'exchanger': 'heat-exchanger', 'reboiler': 'heat-exchanger',
    'shell-tube': 'heat-exchanger', 'shell-and-tube': 'heat-exchanger',
    'aircooler': 'air-cooler', 'fin-fan': 'air-cooler', 'air-cooled': 'air-cooler', 'fin-fan-cooler': 'air-cooler',
    'plate': 'plate-exchanger', 'phe': 'plate-exchanger', 'plate-heat-exchanger': 'plate-exchanger',
    // 容器 / 储存
    'drum-vessel': 'tank', 'drum': 'tank', 'vessel': 'tank',
    'accumulator': 'tank', 'receiver': 'tank', 'surge-drum': 'tank', 'reflux-drum': 'tank',
    'spherical-tank': 'sphere', 'ball-tank': 'sphere', 'lpg-sphere': 'sphere',
    'hopper': 'silo', 'bin': 'silo', 'storage-bin': 'silo',
    // 加热
    'calciner': 'furnace', 'heater': 'furnace', 'fired-heater': 'furnace', 'kiln': 'furnace', 'boiler': 'furnace',
    // 反应器
    'agitator': 'reactor', 'stirred-tank': 'reactor', 'cstr': 'reactor', 'autoclave': 'reactor',
    'fixed-bed-reactor': 'fixed-bed', 'packed-bed': 'fixed-bed', 'catalyst-bed': 'fixed-bed', 'trickle-bed': 'fixed-bed',
    'fluid-bed': 'fluidized-bed', 'fluidised-bed': 'fluidized-bed', 'fcc-reactor': 'fluidized-bed',
    'pfr': 'tubular-reactor', 'tubular': 'tubular-reactor', 'coil-reactor': 'tubular-reactor',
    // 流体机械
    'blower': 'compressor', 'fan': 'compressor',
    'expander': 'turbine', 'steam-turbine': 'turbine', 'gas-turbine': 'turbine',
    'eductor': 'ejector', 'steam-jet': 'ejector', 'jet-pump': 'ejector',
    'pd-pump': 'reciprocating-pump', 'plunger-pump': 'reciprocating-pump',
    'metering-pump': 'reciprocating-pump', 'dosing-pump': 'reciprocating-pump', 'positive-displacement-pump': 'reciprocating-pump',
    // 分离 / 固体
    'strainer': 'filter',
    'flash': 'separator', 'flash-drum': 'separator', 'knockout': 'separator',
    'ko-drum': 'separator', 'kod': 'separator', 'three-phase-separator': 'separator',
    'decanter': 'separator', 'settler': 'separator', 'flash-vessel': 'separator',
    'ball-mill': 'crusher', 'mill': 'crusher', 'grinder': 'crusher', 'pulverizer': 'crusher',
    'belt-conveyor': 'conveyor', 'belt': 'conveyor', 'screw-conveyor': 'conveyor',
    'vibrating-screen': 'screen', 'sieve': 'screen', 'shaker': 'screen',
    'rotary-dryer': 'dryer', 'drier': 'dryer', 'spray-dryer': 'dryer',
    // 阀门 / 仪表
    'globe-valve': 'control-valve', 'globe': 'control-valve', 'regulating-valve': 'control-valve',
    'non-return-valve': 'check-valve', 'nrv': 'check-valve',
    'psv': 'relief-valve', 'safety-valve': 'relief-valve', 'prv': 'relief-valve', 'pressure-relief': 'relief-valve',
    'transmitter': 'sensor', 'gauge': 'sensor', 'meter': 'sensor',
    'analyzer': 'sensor', 'indicator': 'sensor',
    // 公用
    'stack': 'flare', 'chimney': 'flare', 'flare-stack': 'flare',
  };
  // 关键字子串 → 符号（自定义码如 feed_pump / product_tank / reflux_drum 兜底匹配）。
  // 顺序 = 优先级：更具体的多词键排前，避免 'drum' 抢在 'coke-drum'/'ko-drum' 之前命中。
  var KEYWORDS = [
    // 换热（具体型在通用 exchanger/cooler 之前）
    ['cooling-tower', 'cooling-tower'], ['cooling', 'cooling-tower'],
    ['coke-drum', 'coke-drum'], ['coker', 'coke-drum'],
    ['air-cool', 'air-cooler'], ['fin-fan', 'air-cooler'], ['aircool', 'air-cooler'],
    ['plate', 'plate-exchanger'],
    ['reboiler', 'heat-exchanger'],
    ['heat-exchanger', 'heat-exchanger'], ['exchanger', 'heat-exchanger'], ['cooler', 'heat-exchanger'],
    ['condenser', 'condenser'],
    // 塔器（填料/吸收/汽提 在通用 column/tower 之前）
    ['packed', 'packed-column'], ['absorb', 'packed-column'], ['strip', 'packed-column'],
    ['scrub', 'packed-column'], ['wash-tower', 'packed-column'],
    ['fractionat', 'fractionator'], ['distill', 'fractionator'], ['column', 'fractionator'], ['tower', 'fractionator'],
    // 分离 / 旋风
    ['cyclone', 'cyclone'],
    ['decant', 'separator'], ['settler', 'separator'], ['ko-drum', 'separator'],
    ['knock', 'separator'], ['flash', 'separator'], ['separator', 'separator'],
    ['centrifuge', 'centrifuge'],
    // 流体机械（往复/容积 在通用 pump 之前）
    ['reciprocat', 'reciprocating-pump'], ['plunger', 'reciprocating-pump'],
    ['metering-pump', 'reciprocating-pump'], ['dosing', 'reciprocating-pump'], ['pd-pump', 'reciprocating-pump'],
    ['compressor', 'compressor'], ['blower', 'compressor'], ['fan', 'compressor'],
    ['turbine', 'turbine'], ['expander', 'turbine'],
    ['ejector', 'ejector'], ['eductor', 'ejector'],
    // 反应器（具体床型/管式 在通用 reactor 之前）
    ['fixed-bed', 'fixed-bed'], ['packed-bed', 'fixed-bed'], ['trickle', 'fixed-bed'],
    ['fluidiz', 'fluidized-bed'], ['fluidis', 'fluidized-bed'], ['fluid-bed', 'fluidized-bed'],
    ['tubular', 'tubular-reactor'], ['pfr', 'tubular-reactor'],
    ['crystalliz', 'crystallizer'],
    ['reactor', 'reactor'], ['agitator', 'reactor'], ['cstr', 'reactor'], ['autoclave', 'reactor'], ['mixer', 'mixer'],
    // 加热
    ['furnace', 'furnace'], ['calciner', 'furnace'], ['fired', 'furnace'], ['heater', 'furnace'],
    ['kiln', 'furnace'], ['boiler', 'furnace'],
    ['filter', 'filter'], ['strainer', 'filter'],
    // 阀门（具体阀型 在通用 valve 之前）
    ['control-valve', 'control-valve'], ['globe', 'control-valve'], ['regulating', 'control-valve'],
    ['check-valve', 'check-valve'], ['non-return', 'check-valve'],
    ['relief', 'relief-valve'], ['safety-valve', 'relief-valve'], ['psv', 'relief-valve'], ['prv', 'relief-valve'],
    ['pump', 'pump'],
    ['valve', 'valve'],
    // 仪表
    ['transmitter', 'sensor'], ['analyzer', 'sensor'], ['sensor', 'sensor'],
    ['gauge', 'sensor'], ['meter', 'sensor'], ['indicator', 'sensor'],
    // 公用 / 火炬
    ['flare', 'flare'], ['stack', 'flare'], ['chimney', 'flare'],
    // 固体处理
    ['crusher', 'crusher'], ['grind', 'crusher'], ['pulveriz', 'crusher'], ['mill', 'crusher'],
    ['screen', 'screen'], ['sieve', 'screen'],
    ['conveyor', 'conveyor'], ['belt', 'conveyor'],
    ['dryer', 'dryer'], ['drier', 'dryer'],
    // 储存容器（球罐/料仓 在通用 tank/drum 之前）
    ['sphere', 'sphere'], ['spheric', 'sphere'],
    ['silo', 'silo'], ['hopper', 'silo'],
    ['accumulator', 'tank'], ['receiver', 'tank'], ['vessel', 'tank'], ['drum', 'tank'], ['tank', 'tank'],
    ['flask', 'sample'], ['sample', 'sample'],
  ];

  var _registered = false;

  // 注册「pid」通用节点：path body（d 由各节点按符号注入）+ 下方 text label。
  // 幂等：重复调用直接返回；X6 未加载时返回 false（调用方回退几何图形）。
  window.registerPidSymbols = function () {
    if (typeof window.X6 === 'undefined' || !window.X6.Graph || !window.X6.Graph.registerNode) return false;
    // 不再用 _registered 早退：每次（每个页面进入）按当前主题重新解析色值再注册（overwrite=true），
    // 这样切换暗/亮主题后重新进入工艺图即拿到对的底色，不会停留在首次注册时的主题。
    var bodyFill  = _pidCssColor('--color-bg-surface', 'var(--color-legacy-1c1f2a)');
    var labelFill = _pidCssColor('--color-text-primary', 'var(--color-legacy-dde3ec)');
    window.X6.Graph.registerNode('pid', {
      markup: [
        { tagName: 'path', selector: 'body' },
        { tagName: 'text', selector: 'label' },
      ],
      attrs: {
        body: {
          fill: bodyFill,
          stroke: 'var(--color-legacy-5c6a7f)',
          strokeWidth: 1.5,
          strokeLinejoin: 'round',
          strokeLinecap: 'round',
        },
        label: {
          // 标签置于符号正下方，避免与内部细节（塔盘/炉管）重叠
          refX: '50%', refY: '100%', refDy: 5,
          textAnchor: 'middle', textVerticalAnchor: 'top',
          fontSize: 11,
          fill: labelFill,
        },
      },
    }, true); // overwrite=true：防重复注册报错
    _registered = true;
    return true;
  };

  // 返回某节点类型的符号定义（{w,h,d}）；无对应符号返回 null（调用方回退 rect/ellipse）。
  // 解析顺序：① 精确码 → ② 大小写归一 → ③ 下划线↔连字符归一（吃掉行业包 coke_drum /
  // heat_exchanger 等下划线码）→ ④ 别名表 → ⑤ 关键字子串就近匹配（feed_pump→pump…）→ null。
  window.pidSymbolFor = function (nodeType) {
    if (!nodeType || typeof nodeType !== 'string') return null;
    if (SYMBOLS[nodeType]) return SYMBOLS[nodeType];                     // ①
    var key = nodeType.trim().toLowerCase();
    if (SYMBOLS[key]) return SYMBOLS[key];                               // ②
    var hyph = key.replace(/[_\s]+/g, '-');
    if (SYMBOLS[hyph]) return SYMBOLS[hyph];                             // ③
    if (ALIASES[hyph] && SYMBOLS[ALIASES[hyph]]) return SYMBOLS[ALIASES[hyph]]; // ④
    if (ALIASES[key] && SYMBOLS[ALIASES[key]]) return SYMBOLS[ALIASES[key]];
    for (var i = 0; i < KEYWORDS.length; i++) {                          // ⑤
      if (hyph.indexOf(KEYWORDS[i][0]) !== -1) {
        var sym = SYMBOLS[KEYWORDS[i][1]];
        if (sym) return sym;
      }
    }
    return null;
  };

  window.PID_SYMBOLS = SYMBOLS;

  // ───────────────────────────────────────────────────────────────────────────
  // 导出工程图纸：把任意只读/可编辑 X6 画布导出为 PNG（复用 @antv/x6-plugin-export）。
  // 插件自带存盘（触发浏览器下载），copyStyles 默认解析 CSS 变量 → 主题色正确。
  // baseName：文件名前缀（不含扩展名/日期）。fmt：'png'（默认）或 'svg'（矢量）。
  // 用 window.t / window.showToast 规避 t 遮蔽风险。
  // ───────────────────────────────────────────────────────────────────────────
  window.exportX6Graph = function (graph, baseName, fmt) {
    var _t = (typeof window.t === 'function') ? window.t : function (s) { return s; };
    var toast = (typeof window.showToast === 'function') ? window.showToast : function () {};
    if (!graph) { toast(_t('画布未就绪，无法导出'), 'error'); return; }
    if (typeof X6PluginExport === 'undefined' || !X6PluginExport.Export) { toast(_t('导出组件未加载'), 'error'); return; }
    try {
      // 惰性注册导出插件（同一画布只注册一次）
      if (!(graph.getPlugin && graph.getPlugin('export'))) graph.use(new X6PluginExport.Export());
      var bgVar = '';
      try { bgVar = (getComputedStyle(document.body).getPropertyValue('--color-bg-base') || '').trim(); } catch (e) { bgVar = ''; }
      var bg = bgVar || '#12151C';
      var stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      var useSvg = (fmt === 'svg');
      var fname = baseName + '_' + stamp + (useSvg ? '.svg' : '.png');
      // #4②：X6 导出插件序列化时会把整图克隆到 body 短暂可见（"底层一闪"）。
      // 盖一层与画布同色的全屏遮罩遮住这一瞬，导出完成后移除（pointer-events:none 不挡交互）。
      var _mask = document.createElement('div');
      _mask.style.cssText = 'position:fixed;inset:0;z-index:99998;background:' + bg + ';pointer-events:none';
      document.body.appendChild(_mask);
      var _dropMask = function () { if (_mask && _mask.parentNode) _mask.parentNode.removeChild(_mask); };
      try {
        if (useSvg) {
          graph.exportSVG(fname, { padding: 24, copyStyles: true });
        } else {
          // scale 2：高 DPI，打印/嵌文档更清晰
          graph.exportPNG(fname, { padding: 24, backgroundColor: bg, quality: 1, copyStyles: true });
        }
      } finally {
        setTimeout(_dropMask, 400);
      }
      toast(_t('图纸已导出：') + fname, 'success');
    } catch (e) {
      toast(_t('导出失败：') + String(e), 'error');
    }
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 设备迷你符号：按 node_type 渲染一枚 P&ID 符号缩略 SVG（替代设备类型 emoji，
  // 与工艺组态画布同源一致）。命中 pidSymbolFor 用真符号，未命中回退通用方块。
  // 用法：window.pidMiniSymbol('reactor', { size: 14, color: 'var(--text-secondary)' })
  // ───────────────────────────────────────────────────────────────────────────
  window.pidMiniSymbol = function (nodeType, opts) {
    opts = opts || {};
    var size = (opts.size != null) ? opts.size : '1em';
    if (typeof size === 'number') size = size + 'px';
    var stroke = opts.color || 'currentColor';
    var cls = 'pid-mini' + (opts.cls ? (' ' + opts.cls) : '');
    var sym = (typeof window.pidSymbolFor === 'function') ? window.pidSymbolFor(nodeType) : null;
    if (sym) {
      return '<svg class="' + cls + '" width="' + size + '" height="' + size + '" viewBox="0 0 ' + sym.w + ' ' + sym.h + '" ' +
        'preserveAspectRatio="xMidYMid meet" fill="none" stroke="' + stroke + '" stroke-width="5" ' +
        'stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="' + sym.d + '"/></svg>';
    }
    return '<svg class="' + cls + '" width="' + size + '" height="' + size + '" viewBox="0 0 24 16" ' +
      'preserveAspectRatio="xMidYMid meet" fill="none" stroke="' + stroke + '" stroke-width="2" aria-hidden="true">' +
      '<rect x="3" y="2" width="18" height="12" rx="2"/></svg>';
  };
})();
