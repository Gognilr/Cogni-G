(function() {
  "use strict";
  const valueKindLabels = {
    OBSERVED: "实测",
    CALCULATED: "计算",
    PREDICTED: "预测",
    SIMULATED: "仿真",
    RECOMMENDED: "建议",
    ASSUMED: "假设"
  };
  const acquisitionSourceLabels = {
    FILE: "文件导入",
    MANUAL: "人工录入",
    INTERNAL: "系统内部"
  };
  const verificationStatusLabels = {
    UNVERIFIED: "未核验",
    VERIFIED: "已核验",
    APPROVED: "已批准"
  };
  const qualityGradeLabels = {
    A: "A 级",
    B: "B 级",
    C: "C 级",
    BLOCKED: "已阻断"
  };
  const qualityGradeTone = {
    A: "success",
    B: "info",
    C: "warning",
    BLOCKED: "danger"
  };
  function translate(key) {
    return typeof window.t === "function" ? window.t(key) : key;
  }
  function escape(value) {
    const text = String(value);
    return typeof window.escapeHtml === "function" ? window.escapeHtml(text) : text;
  }
  function labelFrom(labels, code) {
    const raw = String(code);
    return translate(labels[raw] || raw);
  }
  function labelValueKind(code) {
    return labelFrom(valueKindLabels, code);
  }
  function labelAcquisitionSource(code) {
    return labelFrom(acquisitionSourceLabels, code);
  }
  function labelVerificationStatus(code) {
    return labelFrom(verificationStatusLabels, code);
  }
  function labelQualityGrade(code) {
    return labelFrom(qualityGradeLabels, code);
  }
  function renderDataPointBadges(point) {
    if (!point || typeof point !== "object") return "";
    const tone = qualityGradeTone[point.qualityGrade] || "info";
    const parts = [];
    if (point.valueKind) {
      parts.push(`<span class="gw-badge" title="${escape(point.valueKind)}">${escape(labelValueKind(point.valueKind))}</span>`);
    }
    if (point.acquisitionSource) {
      parts.push(`<span class="gw-badge" title="${escape(point.acquisitionSource)}">${escape(labelAcquisitionSource(point.acquisitionSource))}</span>`);
    }
    if (point.verificationStatus) {
      parts.push(`<span class="gw-badge" title="${escape(point.verificationStatus)}">${escape(labelVerificationStatus(point.verificationStatus))}</span>`);
    }
    if (point.qualityGrade) {
      parts.push(`<span class="gw-badge gw-badge-${escape(tone)}" title="${escape(point.qualityGrade)}">${escape(labelQualityGrade(point.qualityGrade))}</span>`);
    }
    return parts.join(" ");
  }
  window.dataPointBadges = {
    labelValueKind,
    labelAcquisitionSource,
    labelVerificationStatus,
    labelQualityGrade,
    renderDataPointBadges
  };
})();
//# sourceMappingURL=v6-renderer.js.map
