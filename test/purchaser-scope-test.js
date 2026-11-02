'use strict';
/**
 * 回归：采购员的数据隔离
 *
 * 曾经的问题：docs.js 里判断采购员用的是 role === 'purchase'，
 * 而 users 表里的角色值是 'purchaser'，条件永远不成立。
 * 结果采购员在「入库单」列表能看到全公司的入库单，
 * 直接改地址里的单号也能打开别人的单、甚至提交审核。
 *
 * 这里覆盖四条路：列表、详情、提交、导出，
 * 同时验证采购员自己的单照常能看能用（隔离不能误伤自己）。
 *
 * 用法：先启动服务（可用临时数据库），再 node test/purchaser-scope-test.js
 */
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:3000';
let token = '';
let failed = 0;

async function api(path, method = 'GET', body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let json;
  try { json = await res.json(); } catch { throw new Error(`${method} ${path} -> 非 JSON 响应（${res.status}）`); }
  if (!json.ok) {
    const err = new Error(`${method} ${path} -> ${json.message}`);
    err.status = res.status;
    throw err;
  }
  return json.data;
}

/** 期望这次调用被拒绝，返回 { status, message }；没被拒绝返回 null */
async function expectReject(path, method, body) {
  try { await api(path, method, body); return null; }
  catch (e) { return { status: e.status, message: e.message }; }
}

function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg);
  else { console.error('  ✗ ' + msg); failed++; }
}

/** 换账号登录（滑块由 login-helper 处理） */
async function loginAs(username, password) {
  const { loginRaw } = require('./login-helper');
  const lr = await loginRaw(BASE, username, password);
  if (!lr.json.ok) throw new Error(`登录失败 ${username}：` + lr.json.message);
  token = lr.json.data.token;
  return lr.json.data;
}

(async () => {
  console.log('\n========== 采购员数据隔离回归 ==========\n');

  const admin = await loginAs('admin', 'admin123');
  console.log('  ✓ 超管登录');
  // 开入库单要求录单人（admin）有工号
  await api('/api/users/' + admin.user.id, 'PUT', { employee_no: 'ADMIN-PURSCOPE' });

  const ts = Date.now();
  const wh = await api('/api/warehouses', 'POST', { name: '隔离测试仓' + ts, address: '郑州' });
  const supA = await api('/api/suppliers', 'POST', { name: '隔离供应商A' + ts, contact: '张', phone: '02100000001' });
  const supB = await api('/api/suppliers', 'POST', { name: '隔离供应商B' + ts, contact: '李', phone: '02100000002' });
  const mat = await api('/api/materials', 'POST', {
    name: '隔离测试物料' + ts, unit: '个', type: 'normal', cost: 10
  });

  // 采购员账号
  const purName = 'pur' + ts;
  const pur = await api('/api/users', 'POST', {
    username: purName, password: 'test1234', name: '采购测试员', role: 'purchaser', employee_no: 'E' + ts
  });

  // 超管（相当于另一个采购员）先开一张入库单，停在草稿
  const adminDoc = await api('/api/docs/in', 'POST', {
    warehouse_id: wh.id, partner_id: supA.id, submit: false,
    items: [{ material_id: mat.id, qty: 100, price: 8 }]
  });
  const adminSn = (await api(`/api/docs/in?size=50`)).list.find(d => d.id === adminDoc.id)?.sn;
  assert(!!adminSn, `超管的入库单已建好（${adminSn}）`);

  /* ---------- 切到采购员 ---------- */
  await loginAs(purName, 'test1234');
  console.log('  ✓ 采购员登录');

  /* 1. 列表里看不到别人的入库单 */
  const list = await api('/api/docs/in?size=200');
  assert(Array.isArray(list.list), '入库单列表可访问');
  assert(!list.list.some(d => d.id === adminDoc.id), '采购员列表里看不到超管开的入库单');

  /* 2. 详情：直接改单号也打不开（含打印用的通用入口 /api/docs/:id） */
  const detail = await expectReject(`/api/docs/in/${adminDoc.id}`, 'GET');
  assert(detail && detail.status === 403, `采购员打不开别人的入库单详情（${detail ? detail.status : '未拦截'}）`);
  const generic = await expectReject(`/api/docs/${adminDoc.id}`, 'GET');
  assert(generic && generic.status === 403, `采购员走通用详情/打印入口同样被拦（${generic ? generic.status : '未拦截'}）`);

  /* 3. 提交：不能把别人的草稿提交审核 */
  const submit = await expectReject(`/api/docs/${adminDoc.id}/submit`, 'POST', {});
  assert(submit && submit.status === 403, `采购员不能提交别人的入库单（${submit ? submit.status : '未拦截'}）`);

  /* 4. 导出：不能导出别人的单 */
  const exp = await expectReject(`/api/export/docs/in/${adminDoc.id}`, 'GET');
  assert(exp && (exp.status === 403 || exp.status === 404), `采购员不能导出别人的入库单（${exp ? exp.status : '未拦截'}）`);

  /* 5. 采购员自己开的单，照常能看、能提交（隔离不能误伤自己） */
  const ownDoc = await api('/api/docs/in', 'POST', {
    warehouse_id: wh.id, partner_id: supB.id, submit: false,
    items: [{ material_id: mat.id, qty: 20, price: 7.5 }]
  });
  const ownDetail = await api(`/api/docs/in/${ownDoc.id}`);
  assert(ownDetail.id === ownDoc.id, '采购员能看自己的入库单详情');
  await api(`/api/docs/${ownDoc.id}/submit`, 'POST', {});
  const ownList = await api('/api/docs/in?size=200');
  const mine = ownList.list.find(d => d.id === ownDoc.id);
  assert(!!mine && mine.status === 'pending', '采购员能提交自己的入库单（状态已变待审核）');
  assert(!ownList.list.some(d => d.id === adminDoc.id), '提交后列表里依然只有自己的单');

  /* 6. 财务/主管不受限制（该看全部）——这里用超管复核同一接口 */
  await loginAs('admin', 'admin123');
  const adminList = await api('/api/docs/in?size=200');
  assert(adminList.list.some(d => d.id === adminDoc.id), '超管仍能看到全部入库单（没有被误伤）');

  console.log(failed ? `\n❌ ${failed} 项失败` : '\n✅ 全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error('\n💥 测试异常：', e.message);
  process.exit(1);
});
