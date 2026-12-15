'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/seed-bootstrap-20261010-'));
  app.setPath('userData', dir);
  const database = require('../dist/main/database');
  const deliveryPath = path.join(dir, 'delivery.db');
  // 红态阶段使用旧入口，修复后仅改用独立交付入口；断言始终不变。
  const createDelivery = database.createSeedDeliveryDatabase || database.initDatabase;
  const delivery = createDelivery(deliveryPath);
  assert.strictEqual(delivery.prepare('SELECT COUNT(*) AS n FROM system_runtime_profiles').get().n, 0,
    'DELIVERY_PROFILE_MUST_BE_UNSELECTED');
  assert.strictEqual(delivery.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='RUNTIME_MODE_INITIALIZED'").get().n, 0,
    'DELIVERY_MUST_NOT_WRITE_RUNTIME_INITIALIZATION_AUDIT');
  const version = delivery.pragma('user_version', { simple: true });
  database.closeDatabase();
  const original = fs.readFileSync(deliveryPath);
  assert.throws(() => createDelivery(deliveryPath), /SEED_DELIVERY_TARGET_EXISTS/);
  assert.deepStrictEqual(fs.readFileSync(deliveryPath), original, '已有目标不得被重建或改档');
  const normal = database.initDatabase(path.join(dir, 'normal.db'));
  assert.strictEqual(normal.pragma('user_version', { simple: true }), version);
  assert.strictEqual(normal.prepare('SELECT COUNT(*) AS n FROM system_runtime_profiles WHERE is_active=1').get().n, 1,
    '正常首启必须保留运行档案初始化');
  assert.strictEqual(normal.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='RUNTIME_MODE_INITIALIZED'").get().n, 1,
    '正常首启必须保留初始化审计');
  database.closeDatabase();
  console.log('PASS T5：交付库未选档位、审计无改写；正常首启与已有目标保护成立');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
