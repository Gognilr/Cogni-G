# 整改后功能测试包收据

安装包位于 release/V6.9-20261019-review-eacad000/工智策 Setup 1.1.5.exe，351,471,250字节，SHA-256 eacad0000716ad5b8f23865d5d149f32651915ac9c213075d62532a2ddb5896e。NotSigned，仅功能测试，不是正式发布。

解包构建、NSIS构建、修后包校验与隔离首启均取得数字exit0。dist运行文件1216个、renderer86个逐文件匹配；侧车6396个文件的staging/包内树SHA完全相同；无seed-db/DB文件、无随包模型。model空目录被builder省略是正常布局。

首启显式PRODUCTION、独立scratch userData，实际到达管理员初始化页且截图已人工检查。数据库198表，唯一系统账号1、人工账号0、回执/规范观测/稳态窗/任务全0；未创建管理员、未注入许可证/模型/API密钥，未执行NSIS安装或卸载。

首次校验遇到继承的scratch脚本重复else语法错误，原exit1保留为校验器启动失败，不能算包缺陷或有效业务反例；修后脚本新增模式/空业务表断言，verify-first-run-fixed.exit=0。

真实许可下导入分析、新机器NSIS安装与现场仍待证，I5由负责人组织。解包目录及首启临时库保留在scratch供独立复核：自动审批审查拒绝了移动/删除清理命令（blocked by policy、未提供更具体原因），操作未执行；无须用户手工清理。
