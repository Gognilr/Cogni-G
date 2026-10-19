# G8 种子回执退役专项收据

本目录保留 G8-06 原始红态、种子退役专项绿态及命名变异红态。绿色门在隔离 DEVELOPMENT 数据库中验证未知外部 FK 继续阻断且阻断前事实计数不变；删除该测试外部引用后，再验证内置回执的自有 raw/binding/source/contribution 子事实清理、同值客户回执支撑的规范读数与来源保留、`foreign_key_check=0`。绿色 exit 为 0。

内存变异通过 `Module._compile` 将已构建 `seed-factory/service.js` 中 `receiptChildren.has(table)` 改为 `false`，不改工作区产品或 dist。exit 为 1，命中 `G8_SEED_FACTORY_RETIRES_OWN_RECEIPT_CHILDREN`。Q-G8-06 原始产品红态 exit 为 1，错误称 `historian_receipt_bindings.batch_id` 有 4 行引用并要求手工清除；该错误已由当前退役专项覆盖，原日志保留。

在 Q-G8-08 build 后，v65 原门重跑 exit 0，日志为 `seed-entry-q08-green.log`，计划、规范读数、任务、反馈与预测计数均有输出。B3 单位断言按 unit_code / display_label 返回契约更正后 14/14、exit 0，日志为 `B3-unit-canonical-green.log`。七个旧 fixture 的原始 exit 1 属于旧投影结构门红，不能混作本次产品回退反例；迁移后的退出码与分类见 `receipt.json`。

全部日志及数字退出码均来自本机落盘结果；没有将 fixture 红态描述为产品缺陷，也没有将旧门部分通过描述为全门通过。
