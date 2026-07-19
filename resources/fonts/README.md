# PDF 中文字体

审计 PDF（`src/services/audit-pdf-service.ts`）导出中文需要真实中文字体。
pdfkit 内置的 `Helvetica` 是单字节 WinAnsi 编码、**不含中文字形**，写入时不报错，
但会把 UTF-16 码元当原始字节塞进内容流，PDF 阅读器渲染出乱码（2026-07-19 实测坐实）。

## 本目录已随包字体（无需再放）

**Noto Sans SC**（SIL OFL 1.1，许可全文见 `OFL.txt`），取自官方发布
`notofonts/noto-cjk` release `Sans2.004` 的 `18_NotoSansSC.zip`：

- `NotoSansSC-Regular.otf`（8.3 MB）
- `NotoSansSC-Bold.otf`（8.5 MB）

⚠ **必须用静态字重，不要换成可变字体**。Google Fonts 仓库里的
`NotoSansSC[wght].ttf` 是可变字体，其**默认实例是 Thin（wght=100）**
（实测 `postscriptName=NotoSansSC-Thin`，字重轴 min/default/max = 100/100/900）。
pdfkit 嵌入的是默认实例，用它会让整份审计报告渲染成发丝般的极细体——
**字体嵌入、字形映射、自动化断言全部正常通过，但打印出来不可用**。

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
