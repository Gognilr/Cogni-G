# 注册机独立打包（2026-10-21）

负责人要求打包现有注册机，未修改签发逻辑或项目依赖清单。通过npm exec临时使用pkg@5.8.1，按既有build:license-tool参数构建node18-win-x64独立控制台EXE。

程序：[license-tool.exe](../../../../scripts/license-tool.exe)，37669984字节，SHA-256 e621653d77add7416e8c28a8d2b463a207b814a2edaab4d914f5d96918e8a6ec，NotSigned。仅授权人员使用。

运行时读取EXE同目录的.keys/license_private.pem、license_public_b64.txt和issued_licenses.json；输出许可证和签发记录也在该.keys目录。当前scripts下已有外置密钥，用户可直接双击EXE使用。不要选择菜单1生成新密钥，已有许可证依赖原密钥；本轮没有读取/复制/嵌入私钥，没有生成密钥或签发真实许可证。

build exit0；独立无密钥scratch启动菜单→查看空记录→尝试制作时缺私钥拒绝→正常退出，5项检查通过、exit0，未产生.keys。只完成构建/启动/缺钥拒绝验证，不冒领真实签发和客户端导入验收。

已知原版限制：菜单2绑定的是注册机本机指纹，不能在新签发时粘贴客户机器码；菜单3补发支持粘贴客户机器码但依赖历史签发记录。原旗舰版特性清单含advanced.analytics且缺工艺图谱编辑等当前功能，打包不会修正这些既有逻辑。不将原版注册机宣称为已适配当前完整授权流程。

未修改产品源码或package/lock，未运行完整verify，未提交推送。
