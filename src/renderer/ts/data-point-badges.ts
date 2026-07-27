export {};

/**
 * V6.0 X1（B 档）首个 TypeScript 渲染 helper。
 *
 * 编译为无框架 IIFE，仍暴露既有 window.dataPointBadges 契约；不得引入
 * React/Vue/Angular/Lit/Web Components，也不得依赖 Vite 开发服务器。
 */
type ValueKind = 'OBSERVED' | 'CALCULATED' | 'PREDICTED' | 'SIMULATED' | 'RECOMMENDED' | 'ASSUMED';
type AcquisitionSource = 'FILE' | 'MANUAL' | 'INTERNAL';
type VerificationStatus = 'UNVERIFIED' | 'VERIFIED' | 'APPROVED';
type QualityGrade = 'A' | 'B' | 'C' | 'BLOCKED';
type BadgeTone = 'success' | 'info' | 'warning' | 'danger';

interface DataPointBadgeInput {
  valueKind?: ValueKind | string | null;
  acquisitionSource?: AcquisitionSource | string | null;
  verificationStatus?: VerificationStatus | string | null;
  qualityGrade?: QualityGrade | string | null;
}

interface DataPointBadgesApi {
  labelValueKind(code: ValueKind | string): string;
  labelAcquisitionSource(code: AcquisitionSource | string): string;
  labelVerificationStatus(code: VerificationStatus | string): string;
  labelQualityGrade(code: QualityGrade | string): string;
  renderDataPointBadges(point: DataPointBadgeInput | null | undefined): string;
}

declare global {
  interface Window {
    t?: (key: string) => string;
    escapeHtml?: (value: string) => string;
    dataPointBadges?: DataPointBadgesApi;
  }
}

const valueKindLabels: Readonly<Record<ValueKind, string>> = {
  OBSERVED: '实测',
  CALCULATED: '计算',
  PREDICTED: '预测',
  SIMULATED: '仿真',
  RECOMMENDED: '建议',
  ASSUMED: '假设',
};

const acquisitionSourceLabels: Readonly<Record<AcquisitionSource, string>> = {
  FILE: '文件导入',
  MANUAL: '人工录入',
  INTERNAL: '系统内部',
};

const verificationStatusLabels: Readonly<Record<VerificationStatus, string>> = {
  UNVERIFIED: '未核验',
  VERIFIED: '已核验',
  APPROVED: '已批准',
};

const qualityGradeLabels: Readonly<Record<QualityGrade, string>> = {
  A: 'A 级',
  B: 'B 级',
  C: 'C 级',
  BLOCKED: '已阻断',
};

const qualityGradeTone: Readonly<Record<QualityGrade, BadgeTone>> = {
  A: 'success',
  B: 'info',
  C: 'warning',
  BLOCKED: 'danger',
};

function translate(key: string): string {
  return typeof window.t === 'function' ? window.t(key) : key;
}

function escape(value: unknown): string {
  const text = String(value);
  return typeof window.escapeHtml === 'function' ? window.escapeHtml(text) : text;
}

function labelFrom<T extends string>(labels: Readonly<Record<T, string>>, code: T | string): string {
  const raw = String(code);
  return translate(labels[raw as T] || raw);
}

function labelValueKind(code: ValueKind | string): string {
  return labelFrom(valueKindLabels, code);
}

function labelAcquisitionSource(code: AcquisitionSource | string): string {
  return labelFrom(acquisitionSourceLabels, code);
}

function labelVerificationStatus(code: VerificationStatus | string): string {
  return labelFrom(verificationStatusLabels, code);
}

function labelQualityGrade(code: QualityGrade | string): string {
  return labelFrom(qualityGradeLabels, code);
}

function renderDataPointBadges(point: DataPointBadgeInput | null | undefined): string {
  if (!point || typeof point !== 'object') return '';
  const tone = qualityGradeTone[point.qualityGrade as QualityGrade] || 'info';
  const parts: string[] = [];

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
  return parts.join(' ');
}

window.dataPointBadges = {
  labelValueKind,
  labelAcquisitionSource,
  labelVerificationStatus,
  labelQualityGrade,
  renderDataPointBadges,
};
