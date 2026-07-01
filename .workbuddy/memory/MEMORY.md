# 工智策 (CogniPlant) 项目记忆

## 项目概况
- **名称**: chemical-process-decision-client (工智策 / CogniPlant)
- **版本**: v2.3.1
- **类型**: Electron + TypeScript 桌面客户端
- **用途**: 本地保密的化工工艺智能决策
- **核心技术栈**: Electron 28, TypeScript 5.3, Python ML (XGBoost), better-sqlite3, AntV X6 工艺组态画布

## Git 配置
- 已初始化本地 Git 仓库，分支 `main`
- `.gitignore` 已配置，排除依赖、构建产物、数据库、敏感文件
- 暂未配置远程仓库

## 关键目录
- `src/` - TypeScript 源码（主进程 + 渲染进程 + 服务层 + 仓库层）
- `ml/` - Python ML 推理服务与模型
- `docs/` - 项目文档与开发日志
- `交付文档/` - 产品交付文档（操作手册、架构说明等）
- `CdpGateway/` - CDP 外发网关子项目
- `resources/` - 行业工艺包 (.cgpack)
- `scripts/` - 构建与工具脚本
