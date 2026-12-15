# 临时核对：Windows 受限读宿主

普通导入仍用原 Worker。只有本机临时核对使用本宿主；用户、设备、显式单机档位、许可证和具名授权全部仍须通过，不因宿主可用而自动获得读权。宿主只接收一次字节流，不接工作簿路径。Node 的权限开关只是缩小文件访问面，不是 OS 沙箱；硬内存边界来自 Windows Job 的总提交量，**不是工作集、V8 堆或整机内存**。

## 发布约束

1. 仅在隔离 x64 构建机用正式锁定工具链、正常 TypeScript 构建的同一源码，执行本目录 build.cjs，唯一参数为仓库外全新绝对目录。输出 review-job.exe、node.exe、review-parser.cjs。审核运行时来源及分发权，保留 NODE-LICENSE.txt 与 THIRD-PARTY-NOTICES.txt，审核完成并签署可执行件后再固定摘要。
2. 最低 Windows 内部版本、最低物理内存及 Job 提交上限须有最低装机测量与审批，不从机器自动推测。由独立审核端对 src/services/workbook-review-release.ts 的严格 schema 所描述的 UTF-8 JSON 原文做 Ed25519 签名。approval.json 仅含 payload、signature 两个 base64 字符串。审批记录覆盖应用版本、平台、签发依据、到期时间及五份文件的 SHA-256。仓库不收私钥、真实工作簿或授权文件。
3. 审批后方可另行审阅写入 WORKBOOK_RELEASE_PIN（公钥 SPKI DER 的 base64 和整个 approval.json 字节摘要）。当前为 null：不能用部署配置或命令行填预算、调换公钥或启用核对。正式打包只从显式 COGNIG_REVIEW_STAGING 取该六件，核对来源与打包后目录，运行时从 resources/workbook-review 复核。无审批时不指定 staging，正式其他功能可继续打包，核对不得降级。
4. 在隔离 Windows 安装态走原「打开或更换 Excel」入口，用批准的合成夹具检查清单与隐藏页物理索引、百分数及原格、选表期间文件变化、取消、换用户、锁屏、撤权、修复态、受限宿主退出、超时与整机最低预算。检查异常时无残留进程、无结果、无临时原表和日志内容，重开不复活。独立核对未批准包、错版本、错签名、文件缺失、未经批准的预算不得向子进程交付工作簿字节。运行期用例见 test/workbook-review-host.cjs；其模拟通信不能替代实际平台证明。
