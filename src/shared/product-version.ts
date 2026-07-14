/**
 * 正式产品显示版本与 Electron/npm 技术包版本分离。
 *
 * Electron Builder 依赖 package.json 的三段 SemVer（当前为 1.1.5），
 * 不能把第四段修订号直接写入包版本。所有面向用户、报告和发行说明的
 * 版本口径统一使用这里的正式显示版本，避免把研发战线或技术包版本误作产品版本。
 */
export const PRODUCT_DISPLAY_VERSION = 'V1.1.5.6';
export const PRODUCT_SHORT_VERSION = '5.6';

export const PRODUCT_VERSION_LABEL = `${PRODUCT_DISPLAY_VERSION}（${PRODUCT_SHORT_VERSION}）`;
