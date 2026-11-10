# N1 第二轮 T 组功能测试包

本目录保留构建日志、数字退出码、安装器身份、包内逐文件一致性和正式包原生启动证据。最终包身份以 [artifacts.json](artifacts.json) 和[动态基线](../../../CURRENT_BASELINE.md)为准；早期主程序各版保留为试构建，不作为最终交付。

- 主程序最终目录：`release/V6.9-20261026-N1-T-group-complete/`，351482610B，SHA-256 `9332e52e3ef315727eb03ce23d1887aa4d8c1ee2eb1579095841f1330ded24e3`。
- 网关最终目录：`release/CdpGateway-V6.9-20261023-N1-T-group/`，100353264B，SHA-256 `e3ee6c95d98572951564e9eb38b84a51e5debebdf79ca6cb5f006fce06331771`。
- 两者均NotSigned；[独立身份复核](installer-final-identity.json)与[逐文件一致性](package-consistency.json)分别记账，主程序1931运行文件/6396侧车文件、网关14运行文件一致。

## 检查范围

- 主程序与网关均为未签名功能测试包，输出到新目录，未覆盖旧安装器，未执行 NSIS 安装。
- 正式包打包常量禁止调试，RunAsNode、NODE_OPTIONS 与 Node inspect fuse 均禁用。带调试开关的原生拒绝说明须实际观察，退出后 9333 无监听；无开关的首屏另行观察。
- 取证变体只留在仓库外 scratch，不对外分发。负责人允许的差异为调试常量及 inspect fuse；ASAR 内部与物理文件逐文件摘要见 main-variant-comparison.json、gateway-variant-comparison.json。EXE 仅 inspect fuse 一个字节变化。
- 激活页自动化使用取证变体，隔离空库、合成管理员，不导入真实许可证或密钥。正式包原生首启和此探针分别记账。
- 包内文件与当前构建/renderer、冻结 ML 侧车逐项比较；不带数据库、模型或私钥。证据见 package-consistency.json。

## 收口进度

最终主程序与网关构建、包内一致性及取证变体逐文件哈希均数字exit0。两正式包原生拒绝调试（退出1、9333无监听）、无开关首屏观察均数字exit0；观察后仅清理自有测试进程树，不声称正常退出按钮已验收。主程序与网关回退变体均在 T7_PACKAGED_DEBUG_SWITCH_REFUSED 命名断言exit1。取证变体激活页数字exit0，1440/1280截图已人工检查，均无横向溢出、页面异常0、非预期控制台错误0；已有meta frame-ancestors控制台警告1条如实保留，不称控制台零消息。最终完整verify于2026-10-28数字exit0；UI数字exit0，149.2秒/0失败/0警告。各 .exit 是该次实际进程退出码；legacy 反例为预期业务命名断言转红，不能把早期探针自身异常算作有效红。

完整门与 UI 的最终状态见[批次收据](../20261022-T组开发/README.md)。独立 Claude 复核、新机器安装、真实许可和现场/发布边界仍需单独实走。
