# PDF 中文字体

审计 PDF（`src/services/audit-pdf-service.ts`）导出中文需要真实中文字体。
pdfkit 内置的 `Helvetica` 是单字节 WinAnsi 编码、**不含中文字形**，写入时不报错，
但会把 UTF-16 码元当原始字节塞进内容流，PDF 阅读器渲染出乱码（2026-07-19 实测坐实）。

## 请放入本目录

首选 **Noto Sans SC**（SIL OFL 1.1 许可，嵌入 PDF 与随安装包再分发均无争议）：

- `NotoSansSC-Regular.ttf`（必需）
- `NotoSansSC-Bold.ttf`（可选；缺失时粗体回退为常规体，只失去加粗视觉，不产生乱码）

获取：https://fonts.google.com/noto/specimen/Noto+Sans+SC （下载后取静态 TTF）

## 格式限制（勿踩）

⚠ **只能用 `.ttf` / `.otf`，不能用 `.ttc`**。TrueType 集合无法被 pdfkit/fontkit 嵌入，
实测 `msyh.ttc`（微软雅黑）与 `simsun.ttc`（宋体）均抛
`this.font.createSubset is not a function`，指定族名的三参数写法也报
`Not a supported font format`。**所以微软雅黑和宋体都不可用。**

## 没放字体会怎样

不会静默出乱码。`resolveCjkFont()`（`src/services/pdf-font.ts`）解析不到字体时，
导出直接返回 `success:false` + 明确错误文案，不生成任何文件。

开发机上若本目录为空，会自动回退 Windows 系统字体（`simhei.ttf` 黑体等，纯 .ttf），
因此本地仍可正常导出；**但正式分发必须放入随包字体**，不能依赖目标机器自带字体。
