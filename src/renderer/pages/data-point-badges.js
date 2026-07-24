/**
 * V6.0 Wave 1 · B1 展示层最小交付：把 IndustrialDataPoint 四正交维度枚举值
 * 渲染成中文人语徽标（Rule 14 UX 五公约①：人语优先，编码只作次要标注）。
 *
 * 与 src/services/industrial-data-point.ts 的四个枚举保持逐值对应，
 * 改动枚举时须同步改这里（无自动化守卫，靠 code review）。
 *
 * ⚠ 当前尚无 B1 数据点在渲染层的天然展示落点（数据点血缘目前只在 data_lineage_records
 * 落库，任务数据编辑视图/工艺组态中心页尚未接入六层包之外的「单条数据点」概念——
 * 那属于 B3 数据上下文流范畴，本任务红线不得碰 task-context-builder）。
 * 因此本文件只提供 helper，尚未接入具体页面；接入点留待 B3 或后续任务，
 * 接入时优先看 page-task-center.js 的任务数据行渲染处。
 */
(function () {
  const T = (key) => (typeof window.t === 'function' ? window.t(key) : key);

  // valueKind → 中文人语标签
  const VALUE_KIND_LABELS = {
    OBSERVED: '实测',
    CALCULATED: '计算',
    PREDICTED: '预测',
    SIMULATED: '仿真',
    RECOMMENDED: '建议',
    ASSUMED: '假设',
  };

  // acquisitionSource → 中文人语标签
  const ACQUISITION_SOURCE_LABELS = {
    FILE: '文件导入',
    MANUAL: '人工录入',
    INTERNAL: '系统内部',
  };

  // verificationStatus → 中文人语标签
  const VERIFICATION_STATUS_LABELS = {
    UNVERIFIED: '未核验',
    VERIFIED: '已核验',
    APPROVED: '已批准',
  };

  // qualityGrade → 中文人语标签 + 徽标语气（供 CSS 变量着色，不写死颜色，Rule 14④/架构纪律①）
  const QUALITY_GRADE_LABELS = {
    A: 'A 级',
    B: 'B 级',
    C: 'C 级',
    BLOCKED: '已阻断',
  };
  const QUALITY_GRADE_TONE = {
    A: 'success',
    B: 'info',
    C: 'warning',
    BLOCKED: 'danger',
  };

  function labelValueKind(code) {
    const zh = VALUE_KIND_LABELS[code] || code;
    return T(zh);
  }
  function labelAcquisitionSource(code) {
    const zh = ACQUISITION_SOURCE_LABELS[code] || code;
    return T(zh);
  }
  function labelVerificationStatus(code) {
    const zh = VERIFICATION_STATUS_LABELS[code] || code;
    return T(zh);
  }
  function labelQualityGrade(code) {
    const zh = QUALITY_GRADE_LABELS[code] || code;
    return T(zh);
  }

  /**
   * 渲染四正交维度为一组 HTML 徽标（人语优先，编码作 title 次要标注）。
   * point: { valueKind, acquisitionSource, verificationStatus, qualityGrade }
   * 调用方负责把返回的 HTML 片段插入已有 gw-card/data-panel 容器（Rule 14④）。
   */
  function renderDataPointBadges(point) {
    if (!point || typeof point !== 'object') return '';
    const esc = typeof window.escapeHtml === 'function' ? window.escapeHtml : (s) => String(s);
    const tone = QUALITY_GRADE_TONE[point.qualityGrade] || 'info';
    const parts = [];
    if (point.valueKind) {
      parts.push(`<span class="gw-badge" title="${esc(point.valueKind)}">${esc(labelValueKind(point.valueKind))}</span>`);
    }
    if (point.acquisitionSource) {
      parts.push(`<span class="gw-badge" title="${esc(point.acquisitionSource)}">${esc(labelAcquisitionSource(point.acquisitionSource))}</span>`);
    }
    if (point.verificationStatus) {
      parts.push(`<span class="gw-badge" title="${esc(point.verificationStatus)}">${esc(labelVerificationStatus(point.verificationStatus))}</span>`);
    }
    if (point.qualityGrade) {
      parts.push(`<span class="gw-badge gw-badge-${esc(tone)}" title="${esc(point.qualityGrade)}">${esc(labelQualityGrade(point.qualityGrade))}</span>`);
    }
    return parts.join(' ');
  }

  window.dataPointBadges = {
    labelValueKind,
    labelAcquisitionSource,
    labelVerificationStatus,
    labelQualityGrade,
    renderDataPointBadges,
  };
})();
