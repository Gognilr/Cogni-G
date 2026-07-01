# 工智策授权体系开发实现方案

> 日期：2026-05-27
> 目标：将授权与许可证设计方案转化为可开发落地的实现任务
> 授权模式：混合商业模式 + 企业主体 + 激活数限制 + 可选机器绑定

---

## 1. 实现目标

本方案的目标是在当前 Electron 架构下，用较低成本实现一套可离线、可审计、可控制功能范围的软件授权体系。

本次开发落地范围包括：

1. 许可证文件结构落地
2. 主进程授权校验服务
3. 关键 IPC 功能位拦截
4. 本地激活记录机制
5. 宽限期与降级控制
6. 发证工具最小实现
7. 审计日志落地

---

## 2. 实现边界

### 2.1 本次要做

- `license.json` 文件解析
- `Ed25519` 签名校验
- 主进程 `LicenseService`
- 功能位校验
- 企业主体信息校验
- 到期时间与宽限期校验
- 最大激活数控制
- 可选设备指纹逻辑
- 关键 IPC 二次校验
- 授权相关审计日志

### 2.2 本次不做

- 在线授权平台
- 远程吊销机制
- 云端激活统计
- 高强度反调试与反逆向体系
- 复杂许可证管理后台

---

## 3. 建议模块划分

### 3.1 主进程模块

建议新增：

```text
src/main/services/license/
  LicenseService.ts
  LicenseTypes.ts
  LicenseVerifier.ts
  LicenseFingerprint.ts
  LicenseAuditService.ts
  LicenseFeatureGuard.ts
```

### 3.2 工具端模块

建议新增：

```text
tools/license/
  generate-keypair.ts
  issue-license.ts
  verify-license.ts
```

### 3.3 渲染层支持

建议新增：

```text
src/renderer/pages/
  page-license-center.js
```

用于展示：

- 当前客户名称
- 授权版本
- 到期时间
- 宽限期状态
- 已开放功能
- 激活状态

---

## 4. 数据结构定义

### 4.1 LicensePayload

```typescript
type LicensePayload = {
  license_id: string;
  product: 'gongzhice';
  customer_name: string;
  customer_code: string;
  edition: string;
  issued_at: string;
  expires_at: string;
  grace_period_days: number;
  features: string[];
  activation: {
    mode: 'company' | 'company_plus_machine_limit' | 'machine_strict';
    max_activations: number;
    fingerprints?: string[];
  };
  constraints?: {
    max_concurrent_users?: number;
    allow_offline?: boolean;
    allow_backup_restore?: boolean;
  };
};
```

### 4.2 LicenseFile

```typescript
type LicenseFile = LicensePayload & {
  signature: string;
};
```

### 4.3 ActivationRecord

```typescript
type ActivationRecord = {
  license_id: string;
  activated_at: string;
  machine_fingerprint: string;
  activation_hash: string;
};
```

---

## 5. 主进程授权服务设计

### 5.1 LicenseService 职责

核心职责：

1. 加载许可证
2. 校验签名
3. 校验有效期
4. 计算宽限期状态
5. 校验授权功能
6. 管理激活状态
7. 输出当前授权上下文

### 5.2 核心接口建议

```typescript
class LicenseService {
  loadFromFile(filePath: string): Promise<void>;
  getCurrentLicense(): LicensePayload | null;
  getRuntimeStatus(): LicenseRuntimeStatus;
  requireFeature(feature: string): void;
  isFeatureEnabled(feature: string): boolean;
  validateActivation(): Promise<void>;
  getMachineFingerprint(): Promise<string>;
}
```

### 5.3 运行态状态结构

```typescript
type LicenseRuntimeStatus = {
  valid: boolean;
  expired: boolean;
  in_grace_period: boolean;
  edition: string | null;
  customer_name: string | null;
  expires_at: string | null;
  enabled_features: string[];
  machine_fingerprint?: string;
};
```

---

## 6. 签名校验实现

### 6.1 建议库

Node.js 侧建议：

- 使用 `tweetnacl`
- 或 Node.js 原生 `crypto` 的 `ed25519`

优先建议用原生 `crypto`。

### 6.2 校验流程

```text
1. 读取 license 文件
2. 解析 JSON
3. 取出 signature
4. 对剩余 payload 做 canonicalize
5. 使用公钥验证签名
6. 校验失败则拒绝加载许可证
```

### 6.3 实现注意事项

- JSON 需要 canonicalize，避免字段顺序影响签名
- 签名前后使用完全相同的序列化规则
- 签名失败时要输出审计日志

---

## 7. 激活与机器绑定实现

### 7.1 默认模式

默认采用：

**企业主体 + 激活数限制 + 可选机器绑定**

### 7.2 机器指纹策略

建议读取以下信息组合后哈希：

- 主板序列号
- CPU 信息
- 系统盘序列号
- 主网卡 MAC

最终生成：

```text
fingerprint = SHA-256(board + cpu + disk + mac)
```

### 7.3 本地激活文件

建议位置：

```text
%APPDATA%/chemical-decision-system/license-activation.json
```

内容示例：

```json
{
  "license_id": "LIC-20260527-001",
  "activated_at": "2026-05-27T08:00:00Z",
  "machine_fingerprint": "HASH_VALUE",
  "activation_hash": "HASH2"
}
```

### 7.4 激活逻辑

#### 企业主体模式

- 只校验许可证合法性和功能位

#### 企业 + 激活数模式

- 第一次运行生成本地激活记录
- 运行时检查当前机器是否已激活

#### 企业 + 激活数 + 机器绑定模式

- 如果许可证中存在允许的设备指纹列表，则校验当前设备是否在列表中

---

## 8. 功能位校验实现

### 8.1 校验原则

- 前端可做展示控制
- 真正执行必须在主进程二次校验

### 8.2 首批建议接入授权校验的功能

```text
model.callModel                -> model.call
ml.trainFromArchived           -> ml.train
ml.trainFromExcel              -> ml.train
cdp.export                     -> offline.cdp
audit.exportPdf                -> audit.export
backup.restore                 -> backup.restore
desensitization.restore        -> advanced.desensitization
prompt.create/update           -> prompt.management
```

### 8.3 Feature Guard 示例

```typescript
function requireLicensedFeature(feature: string) {
  licenseService.requireFeature(feature);
}

ipcMain.handle('model:callModel', async (...args) => {
  requireLicensedFeature('model.call');
  return modelService.callModel(...args);
});
```

---

## 9. 宽限期与降级策略实现

### 9.1 状态定义

运行态建议分为：

- `valid`
- `grace`
- `expired`

### 9.2 宽限期行为

建议宽限期默认 7 天。

宽限期内：

- 允许查看已有数据
- 允许查看审计记录
- 禁止调用模型
- 禁止训练模型
- 禁止高级脱敏恢复能力

### 9.3 实现建议

```typescript
if (status === 'grace') {
  disableFeatures([
    'model.call',
    'ml.train',
    'advanced.desensitization'
  ]);
}
```

---

## 10. 审计与日志落地

### 10.1 建议新增审计事件

- license_load_success
- license_load_failed
- license_signature_invalid
- license_expired
- license_grace_started
- feature_access_denied
- activation_created
- activation_mismatch

### 10.2 建议记录字段

- `license_id`
- `customer_name`
- `edition`
- `feature`
- `result`
- `operator`
- `occurred_at`

---

## 11. 发证工具最小实现

### 11.1 需要的脚本

#### `generate-keypair.ts`

作用：

- 生成 Ed25519 公私钥对

#### `issue-license.ts`

作用：

- 接收 JSON payload
- 做 canonicalize
- 用私钥签名
- 输出完整 `license.json`

#### `verify-license.ts`

作用：

- 用于内部验证签发结果是否正确

### 11.2 发证流程

```text
1. 准备客户授权信息
2. 生成 payload
3. 使用私钥签名
4. 输出 license.json
5. 用 verify-license.ts 做二次核验
6. 交付客户
```

---

## 12. 开发任务拆解

### 第一批任务

1. 定义许可证 JSON 结构
2. 实现 LicenseService
3. 实现 Ed25519 签名校验
4. 实现功能位判断
5. 接入首批关键 IPC 校验
6. 实现宽限期逻辑
7. 实现授权相关审计日志

### 第二批任务

1. 实现设备指纹采集
2. 实现本地激活记录
3. 实现 page-license-center 页面
4. 实现许可证状态查询 IPC
5. 完成发证工具脚本

### 第三批任务

1. 增强降级策略
2. 增加更多功能位
3. 补充单元测试和集成测试
4. 增加许可证异常处理提示

---

## 13. 测试与验收建议

### 13.1 测试场景

1. 合法许可证启动成功
2. 被篡改许可证启动失败
3. 过期许可证进入宽限期
4. 宽限期内关键功能被禁用
5. 未授权功能执行被拦截
6. 激活记录缺失时重新生成
7. 机器指纹不匹配时拒绝高级功能

### 13.2 验收标准

- 客户无法通过修改 JSON 绕过授权
- 主进程能稳定拦截未授权关键功能
- 到期/宽限期行为符合设计
- 本地审计能清楚记录授权相关事件

---

## 14. 最终结论

这套开发实现方案可以在当前 Electron 架构下，以较低成本快速落地一套可离线、可控、可审计的企业授权体系。

优先建议先完成：

1. 许可证签名校验
2. 关键 IPC 功能位拦截
3. 宽限期与降级策略
4. 发证工具最小实现

这四项完成后，就已经具备基本商业交付能力。
