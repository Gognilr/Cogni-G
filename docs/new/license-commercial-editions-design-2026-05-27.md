# 工智策商业授权版本设计方案

> 日期：2026-05-27
> 目标：为工智策设计可商业化的版本层级与模块授权策略
> 授权模式：版本分层 + 部分高级模块单独授权

---

## 1. 设计结论

最适合工智策当前商业化阶段的模式是：

**版本分层 + 高级模块单独授权的混合模式**

推荐基础版本层级：

1. 标准版
2. 企业版
3. 旗舰版

在版本之外，再允许对部分高级模块做单独授权。

这样做的优势：

- 销售好理解
- 客户好选择
- 后续定价灵活
- 容易适配不同规模客户

---

## 2. 商业设计原则

版本设计建议遵循以下原则：

1. 标准版解决基础使用
2. 企业版承载主要成交能力
3. 旗舰版承载高价值差异化能力
4. 高级模块用于大客户加配

不要把所有功能都做成纯模块化售卖。先有清晰版本层级，再用少量高级模块增强灵活性，销售成本更低。

---

## 3. 推荐版本分层

### 3.1 标准版

定位：

- 小规模试点
- 基础工艺分析
- 单团队使用

建议开放能力：

- 基础任务管理
- 基础工艺数据录入
- 基础规则管理
- 单模型调用
- 基础审计查看
- 基础脱敏
- 基础建议查看

建议不开放：

- 模型训练
- 多模型调度
- 高级脱敏
- 高级反馈分析
- 高级审计导出

### 3.2 企业版

定位：

- 核心生产部门正式使用
- 标准化工艺优化流程
- 多岗位协同使用

建议开放能力：

- 标准版全部能力
- ML 预测
- 历史归档训练
- 离线 CDP 包能力
- 审计导出
- 结构化反馈管理
- 多规则约束应用
- 高级脱敏恢复控制

企业版应成为主销售版本。

### 3.3 旗舰版

定位：

- 深度工业智能化建设客户
- 高价值重点客户
- 追求完整闭环和深度分析能力

建议开放能力：

- 企业版全部能力
- 多模型调度
- 反推优化高级能力
- 高级反馈分析
- 提示词管理中心
- 更强的审计能力
- 高级脱敏策略
- 专家经验与案例资产深度分析

旗舰版应承载差异化壁垒能力。

---

## 4. 推荐模块授权策略

以下模块适合作为独立增强项。

### 4.1 模型增强模块

- `multi.model.dispatch`
- `advanced.reverse.infer`
- `prompt.management`

### 4.2 安全增强模块

- `advanced.desensitization`
- `advanced.restore.audit`
- `high.security.audit.export`

### 4.3 反馈分析模块

- `expert.feedback.analytics`
- `case.asset.analysis`

### 4.4 运维治理模块

- `backup.restore`
- `advanced.audit.export`

---

## 5. 建议功能位与版本映射

### 5.1 功能位清单

```text
task.basic
process.basic
rule.basic
model.call
ml.predict
ml.train
offline.cdp
audit.export
backup.restore
advanced.desensitization
advanced.restore.audit
multi.model.dispatch
prompt.management
expert.feedback.analytics
case.asset.analysis
advanced.reverse.infer
```

### 5.2 版本映射建议

#### 标准版

```text
task.basic
process.basic
rule.basic
model.call
```

#### 企业版

```text
标准版全部
ml.predict
ml.train
offline.cdp
audit.export
advanced.desensitization
advanced.restore.audit
```

#### 旗舰版

```text
企业版全部
multi.model.dispatch
prompt.management
expert.feedback.analytics
case.asset.analysis
advanced.reverse.infer
backup.restore
```

---

## 6. 混合授权销售策略建议

### 6.1 推荐销售主路径

建议商业主路径为：

1. 标准版用于试点
2. 企业版作为主成交版本
3. 旗舰版面向重点客户

### 6.2 推荐加配策略

对于已购买企业版的客户，可单独加配：

- 多模型调度
- 高级反馈分析
- 高级反推优化
- 高级审计导出

这样可以更灵活地做商务报价。

---

## 7. 授权控制策略建议

### 7.1 标准版控制重点

- 限制模型训练
- 限制高级脱敏恢复
- 限制多模型能力
- 限制高级反馈分析

### 7.2 企业版控制重点

- 开放训练和离线能力
- 保留高级分析模块作为增配项

### 7.3 旗舰版控制重点

- 尽量开放全部核心能力
- 对极高价值模块保留单独商务配置空间

---

## 8. 与授权文件的映射方式

建议许可证中同时保留：

- `edition`
- `features`

这样既能按版本做大范围控制，也能按功能位做细粒度控制。

示例：

```json
{
  "edition": "enterprise",
  "features": [
    "task.basic",
    "process.basic",
    "rule.basic",
    "model.call",
    "ml.predict",
    "ml.train",
    "offline.cdp",
    "audit.export",
    "advanced.desensitization"
  ]
}
```

---

## 9. 推荐商务策略

### 9.1 低成本试点切入

可先给客户：

- 标准版短期授权
- 限定模块试用
- 小规模部署

### 9.2 正式落地转企业版

当客户形成实际使用后，升级到企业版。

### 9.3 重点客户转旗舰版 + 高级模块

对愿意做深度建设的客户：

- 旗舰版
- 叠加高级反馈分析
- 叠加高级反推和多模型能力

---

## 10. 最终建议

对于工智策当前阶段，最推荐的商业授权结构是：

**标准版 / 企业版 / 旗舰版三层结构 + 少量高价值模块单独授权。**

其中：

- 标准版负责试点和低门槛进入
- 企业版负责主成交
- 旗舰版负责高价值客户
- 模块授权负责商务灵活性和后续加配空间

这套结构最适合当前产品从项目型交付向标准化产品交付过渡。
