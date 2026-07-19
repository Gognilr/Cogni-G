/**
 * pdf-font.ts
 * PDF 导出的中文字体解析。
 *
 * 背景（2026-07-19 实测坐实的真实缺陷）：审计 PDF 此前只用 pdfkit 内置的
 * `Helvetica` 标准字体，而该字体是单字节 WinAnsi 编码、**不含任何中文字形**。
 * `doc.text('草稿 / 非正式')` **不抛异常**，而是把 UTF-16 码元当原始字节写进内容流
 * （实测内容流为 `<83497a3f975e6b635f0f>`），PDF 阅读器按 WinAnsi 逐字节渲染，
 * 最终显示为 `Iz?^kc_` 一类乱码。因为它静默"成功"，缺陷长期无人发现。
 *
 * 解析顺序：
 *   ① 随包字体 resources/fonts/（首选 Noto Sans SC，SIL OFL 许可，嵌入与再分发无争议）
 *   ② Windows 系统中文字体兜底
 *   ③ 都没有 → 返回 null，由调用方 **loud 报错并拒绝导出**（绝不静默产出乱码：
 *      审计 PDF 是给监管/客户的交付物，一份乱码报告比没有报告危害更大）
 *
 * ⚠ **只接受 `.ttf` / `.otf`，不要往候选表里加 `.ttc`**：pdfkit/fontkit 无法直接
 * 嵌入 TrueType 集合，实测 `msyh.ttc` 与 `simsun.ttc` 均抛
 * `this.font.createSubset is not a function`，三参数指定族名亦报
 * `Not a supported font format`。故微软雅黑/宋体（均为 .ttc）不可用，
 * 兜底选中的是 `simhei.ttf`（黑体）等纯 .ttf 字体。
 */

import fs from 'fs';
import path from 'path';

export interface CjkFontPaths {
  /** 正文字体文件绝对路径 */
  regular: string;
  /** 粗体字体文件绝对路径；无独立粗体时回退为 regular（视觉上失去加粗，但不产生乱码） */
  bold: string;
  /** 来源标识，便于诊断与测试断言：'bundled' | 'system' */
  source: 'bundled' | 'system';
}

/** 随包字体目录：开发态在仓库 resources/fonts，打包态在 process.resourcesPath/fonts。 */
export function bundledFontDirs(): string[] {
  const dirs: string[] = [];
  try {
    // 延迟 require，避免非 Electron 上下文（纯 node 脚本）引入失败
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron');
    if (app && app.isPackaged && process.resourcesPath) {
      dirs.push(path.join(process.resourcesPath, 'fonts'));
    }
  } catch {
    /* 非 Electron 上下文：仅用仓库路径 */
  }
  dirs.push(path.join(__dirname, '..', '..', 'resources', 'fonts'));
  dirs.push(path.join(process.cwd(), 'resources', 'fonts'));
  return dirs;
}

/** 随包字体候选文件名（按优先级）。Noto Sans SC 为首选。 */
const BUNDLED_REGULAR = ['NotoSansSC-Regular.ttf', 'NotoSansSC-Regular.otf', 'NotoSansSC.ttf'];
const BUNDLED_BOLD = ['NotoSansSC-Bold.ttf', 'NotoSansSC-Bold.otf'];

/**
 * Windows 系统中文字体兜底候选（**必须是 .ttf/.otf，.ttc 不可用，见文件头**）。
 * simhei=黑体、Deng=等线、simkai=楷体，Win10/11 默认均自带。
 */
const SYSTEM_CANDIDATES = [
  'C:\\Windows\\Fonts\\simhei.ttf',
  'C:\\Windows\\Fonts\\Deng.ttf',
  'C:\\Windows\\Fonts\\simkai.ttf',
];

function firstExisting(paths: string[]): string | null {
  for (const p of paths) {
    try {
      if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {
      /* 忽略单个候选的探测异常，继续下一个 */
    }
  }
  return null;
}

/**
 * 解析可用的中文字体。
 * @param overrideCandidates 仅供测试注入：给空数组即可模拟「系统与随包字体都不存在」。
 * @returns 找到则返回路径三元组；一个都没有则返回 **null**（调用方必须 loud 失败）。
 */
export function resolveCjkFont(overrideCandidates?: {
  bundledDirs?: string[];
  systemPaths?: string[];
}): CjkFontPaths | null {
  const bundledDirs = overrideCandidates?.bundledDirs ?? bundledFontDirs();
  const systemPaths = overrideCandidates?.systemPaths ?? SYSTEM_CANDIDATES;

  // ① 随包字体优先
  const bundledRegular = firstExisting(
    bundledDirs.flatMap((d) => BUNDLED_REGULAR.map((f) => path.join(d, f))),
  );
  if (bundledRegular) {
    const bundledBold = firstExisting(
      bundledDirs.flatMap((d) => BUNDLED_BOLD.map((f) => path.join(d, f))),
    );
    return { regular: bundledRegular, bold: bundledBold || bundledRegular, source: 'bundled' };
  }

  // ② 系统字体兜底
  const sys = firstExisting(systemPaths);
  if (sys) return { regular: sys, bold: sys, source: 'system' };

  // ③ 都没有
  return null;
}

/** 字体缺失时对用户可见的错误文案（中英一致口径，调用方直接透出）。 */
export const CJK_FONT_MISSING_ERROR =
  '未找到可用的中文字体，已中止导出以避免生成乱码报告。'
  + '请将 NotoSansSC-Regular.ttf（或 .otf）放入 resources/fonts/ 目录后重试'
  + '（注意：微软雅黑 msyh.ttc、宋体 simsun.ttc 为 TrueType 集合格式，PDF 引擎无法嵌入，不可用）。';
