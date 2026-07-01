# 工智策软件授权与许可证技术设计方案

> 日期：2026-05-27
> 目标：为企业客户提供一套低成本、可离线、适合局域网和涉密场景的软件授权方案
> 约束条件：不增加硬件；敏感数据不出局域网；适配 Electron 桌面软件；维护成本可控

---

## 1. 方案结论

最适合工智策当前产品形态的低成本授权方案是：

**离线许可证文件 + Ed25519 数字签名 + 企业授权主体 + 可选设备绑定 + 功能位控制 + 主进程二次校验**

这套方案的优势：

- 支持完全离线
- 不依赖公网授权平台
- 实现成本低
- 易于维护和发证
- 适合企业内网和涉密环境
- 能控制授权范围、功能模块、有效期和安装规模

---

## 2. 设计目标

授权体系需要解决 5 个问题：

1. 如何确认客户拥有合法授权
2. 如何确认授权是否过期
3. 如何控制不同客户能用哪些模块
4. 如何控制许可证不能被随意伪造和篡改
5. 如何在不增加太多售后成本的前提下，限制随意复制扩散

本方案追求的是：

- 足够安全
- 足够低成本
- 足够适合企业离线部署

本方案不追求“绝对防破解”，而是追求：

- 提高伪造成本
- 降低滥用概率
- 支撑正常商业授权管理

---

## 3. 总体架构

### 3.1 角色划分

#### 授权发行端

由厂商内部掌握：

- 许可证生成工具
- 私钥
- 客户授权记录

#### 客户端软件

由工智策主进程负责：

- 读取许可证文件
- 校验签名
- 校验有效期
- 校验授权范围
- 校验功能模块访问权限

### 3.2 总体流程

1. 厂商生成许可证内容
2. 使用私钥对许可证签名
3. 将许可证文件交付客户
4. 客户将许可证文件放入指定目录
5. 软件启动时主进程校验许可证
6. 关键功能执行前再次检查授权能力

---

## 4. 推荐许可证结构

### 4.1 文件格式

推荐使用：

- `license.json`
- 或 `license.dat`（内容仍可为 JSON，只是扩展名更中性）

建议最外层结构如下：

```json
{
  "license_id": "LIC-20260527-001",
  "product": "gongzhice",
  "customer_name": "某某化工集团",
  "customer_code": "CHEM-001",
  "edition": "enterprise",
  "issued_at": "2026-05-27T00:00:00Z",
  "expires_at": "2027-05-27T23:59:59Z",
  "grace_period_days": 7,
  "features": [
    "ml.predict",
    "ml.train",
    "model.call",
    "offline.cdp",
    "audit.export",
    "advanced.desensitization"
  ],
  "activation": {
    "mode": "company_plus_machine_limit",
    "max_activations": 3,
    "fingerprints": []
  },
  "constraints": {
    "max_concurrent_users": 3,
    "allow_offline": true,
    "allow_backup_restore": true
  },
  "signature": "BASE64_SIGNATURE"
}
```

---

## 5. 推荐签名方案

### 5.1 使用数字签名，而不是单纯加密

这里的核心不是把许可证“藏起来”，而是防止被伪造和篡改。

推荐算法：

- 首选：`Ed25519`
- 备选：`RSA-2048`

更推荐 `Ed25519`，原因：

- 签名短
- 性能高
- 库支持成熟
- 客户端校验简单
- 非常适合本地桌面软件

### 5.2 密钥分工

#### 厂商侧

- 保管私钥
- 只在内部发证工具中使用

#### 客户端侧

- 只内置公钥
- 用于验证许可证签名

### 5.3 原则

**私钥绝不能进入客户端。**

客户端中即使用户能读到许可证内容，也无法自己生成合法新许可证。

---

## 6. 推荐授权模式

### 6.1 企业授权模式

适合：

- 企业内网
- 多台机器部署
- 需要低售后成本

授权要素：

- 企业名称
- 客户编号
- 功能位
- 到期时间

优点：

- 灵活
- 易部署
- 客户体验好

缺点：

- 防复制强度一般

### 6.2 机器绑定模式

适合：

- 许可证价值高
- 客户部署范围可控
- 愿意承受更多售后支持成本

绑定内容可选：

- 主板序列号
- CPU ID
- 磁盘序列号
- MAC 地址

优点：

- 控制更强

缺点：

- 重装系统、换网卡、换磁盘可能触发重新授权
- 售后成本较高

### 6.3 推荐平衡方案

最推荐的是：

**企业授权 + 最大激活数限制 + 可选机器绑定**

例如：

- 授权主体是某企业
- 最多激活 3 台
- 每台机器生成本地激活记录

这样可以在灵活性和控制力之间取得平衡。

---

## 7. 功能位设计

为了后续商业化灵活，建议使用 feature flags 控制功能开放范围。

### 7.1 推荐功能位

```text
ml.predict
ml.train
model.call
offline.cdp
audit.export
backup.restore
advanced.desensitization
expert.feedback.analytics
prompt.management
multi.model.dispatch
```

### 7.2 功能位控制原则

- UI 展示前可以先判断一次
- 真正执行前必须在主进程再次校验一次
- 关键 IPC 必须做二次授权判断

---

## 8. 主进程授权校验设计

### 8.1 校验时机

主进程至少在以下时机做授权校验：

1. 应用启动时
2. 用户登录成功后
3. 关键功能执行前
4. 定期心跳式本地复核（例如每小时）

### 8.2 启动时校验内容

```text
1. 读取 license 文件
2. 解析 JSON
3. 去掉 signature 字段后重建 canonical payload
4. 用内置公钥校验签名
5. 检查当前时间是否超过 expires_at
6. 检查是否处于宽限期
7. 检查 edition / features / constraints
8. 生成本次运行的 license context
```

### 8.3 关键 IPC 二次校验

重点建议校验的功能：

- `model.callModel`
- `ml.trainFromArchived`
- `backup.restore`
- `audit.exportPdf`
- `desensitization.restore`
- `prompt.createTemplate`
- `prompt.updateTemplate`

### 8.4 主进程示意结构

```typescript
class LicenseService {
  private license: LicensePayload | null = null;

  async loadLicense(filePath: string) {
    const raw = await fs.promises.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw);

    const { signature, ...payload } = parsed;
    const canonical = canonicalize(payload);

    if (!verifyEd25519Signature(canonical, signature, PUBLIC_KEY)) {
      throw new Error('许可证签名校验失败');
    }

    this.validateDates(payload);
    this.license = payload;
  }

  requireFeature(feature: string) {
    if (!this.license) throw new Error('许可证未加载');
    if (!this.license.features.includes(feature)) {
      throw new Error(`当前许可证未授权功能: ${feature}`);
    }
  }

  validateDates(payload: LicensePayload) {
    const now = Date.now();
    const expires = new Date(payload.expires_at).getTime();
    if (now > expires) {
      throw new Error('许可证已过期');
    }
  }
}
```

---

## 9. 本地激活与设备指纹设计

### 9.1 设备指纹原则

不要依赖单一字段，建议用多个字段组合后哈希：

- 主板序列号
- CPU 信息
- 系统盘序列号
- 主网卡 MAC

最终生成：

`fingerprint = SHA-256(board + cpu + disk + mac)`

### 9.2 设计建议

设备指纹要注意稳定性，不建议使用过于容易变化的字段。

推荐做法：

- 优先选较稳定字段
- 允许缺少部分字段时降级组合
- 保存本地激活记录，避免每次都重新生成授权状态

### 9.3 本地激活记录

建议本地记录：

```json
{
  "license_id": "LIC-20260527-001",
  "activated_at": "2026-05-27T08:00:00Z",
  "machine_fingerprint": "HASH_VALUE",
  "activation_hash": "HASH2"
}
```

---

## 10. 宽限期与降级策略

### 10.1 为什么要有宽限期

企业授权场景中，立即锁死软件体验很差，也会增加沟通成本。

### 10.2 推荐策略

到期后进入 7 天宽限期：

- 允许查看数据
- 允许导出部分报告
- 禁止新建高级分析任务
- 禁止调用模型
- 禁止训练模型

### 10.3 降级能力建议

到期宽限期内建议禁用：

- `model.call`
- `ml.train`
- `advanced.desensitization`

保留：

- 基础浏览
- 审计查看
- 已有数据查询

---

## 11. 审计与排障建议

### 11.1 建议记录的授权审计信息

建议在本地数据库或审计日志中记录：

- `license_id`
- `customer_name`
- `edition`
- `expires_at`
- `features_hash`
- `last_verified_at`
- `verification_result`

### 11.2 建议记录的事件

- 启动时许可证校验成功/失败
- 到期提醒
- 宽限期进入
- 关键功能因授权不足被拒绝
- 许可证被替换

这些记录有助于：

- 企业内部审计
- 交付排障
- 售后支持

---

## 12. 风险与对策

### 12.1 风险一：客户直接修改 license 文件

对策：

- 使用数字签名
- 修改任意内容后签名失效

### 12.2 风险二：客户复制许可证给其他企业使用

对策：

- 企业名称绑定
- 客户编号绑定
- 激活数量限制
- 可选设备指纹绑定

### 12.3 风险三：前端绕过 UI 限制

对策：

- 所有关键授权判断放主进程
- 关键 IPC 做 feature 二次校验

### 12.4 风险四：本地软件被逆向

对策：

- 不追求绝对防破解
- 通过签名、公钥校验、主进程校验、关键路径二次校验提高破解成本
- 对核心授权逻辑做适度混淆和拆分

---

## 13. 推荐的最小可用版本

如果希望尽快上线授权体系，建议先做最小可用版本：

1. `license.json`
2. `Ed25519` 签名
3. 主进程内置公钥
4. 校验企业名、到期时间、功能位
5. 关键 IPC 做 feature 校验
6. 可选机器指纹

这套方案已经足够支撑大部分企业授权场景。

---

## 14. 后续增强方向

后续如果业务规模扩大，可以逐步增强：

1. 激活码 + 离线激活请求文件
2. 本地许可证加密存储
3. 更细粒度的角色/模块授权
4. 授权统计与续费提醒工具
5. 厂商内部许可证管理后台

---

## 15. 最终建议

对于工智策当前产品阶段，最佳低成本授权方案是：

**离线许可证文件 + Ed25519 签名 + 企业授权主体 + 可选机器绑定 + 功能位控制 + 主进程二次校验。**

这套方案能够在不依赖公网、不增加硬件、不引入高维护成本的前提下，满足企业授权、涉密部署和商业化交付的核心需求。
