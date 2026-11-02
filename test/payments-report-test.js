'use strict';
/**
 * 回归：收付款流水接口（财务对账页面用）
 *
 * 关注三件事：
 *   1. 一笔付款能查到它核销到哪张单（docs 里带单号、单据金额、本次核销）
 *   2. 合计金额与笔数按「筛选后的全量」算，不随页码变
 *   3. 日期、往来单位、方式、关键字四个筛选真的起作用
 *
 * 用法：先启动服务（建议用临时数据库），再 node test/payments-report-test.js
 */
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:3000';
let token = '';
let failed = 0;

async function api(path, method = 'GET', body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json();
  if (!json.ok) throw new Error(`${method} ${path} -> ${json.message}`);
  return json.data;
}

function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg);
  else { console.error('  ✗ ' + msg); failed++; }
}

(async () => {
  console.log('\n========== 收付款流水测试 ==========\n');

  const { loginRaw } = require('./login-helper');
  const lr = await loginRaw(BASE, 'admin', 'admin123');
  if (!lr.json.ok) throw new Error('登录失败：' + lr.json.message);
  token = lr.json.data.token;
  await api('/api/users/' + lr.json.data.user.id, 'PUT', { employee_no: 'ADMIN-PAYRPT' });
  console.log('  ✓ 超管登录');

  const ts = Date.now();
  const wh = await api('/api/warehouses', 'POST', { name: '流水测试仓' + ts });
  const supName = '流水测试供应商' + ts;   // 新增接口只返回 id，名字自己留着比对
  const sup = await api('/api/suppliers', 'POST', { name: supName, contact: '张', phone: '02100000001' });
  const mat = await api('/api/materials', 'POST', { name: '流水测试物料' + ts, unit: '个', type: 'normal', cost: 10 });

  // 一张已审核的入库单，然后分两笔付款
  const inDoc = await api('/api/docs/in', 'POST', {
    warehouse_id: wh.id, partner_id: sup.id, submit: true,
    items: [{ material_id: mat.id, qty: 100, price: 10 }]
  });
  await api(`/api/docs/${inDoc.id}/approve`, 'POST', {});
  const sn = (await api(`/api/docs/${inDoc.id}`)).sn;

  const payDate = '2025-06-15';
  await api(`/api/docs/${inDoc.id}/payment`, 'POST', { amount: 400, pay_date: payDate, method: '现金', remark: '流水测试首付款' });
  await api(`/api/docs/${inDoc.id}/payment`, 'POST', { amount: 600, pay_date: payDate, method: '银行转账', remark: '流水测试尾款' });
  console.log('  ✓ 已生成 2 笔付款（400 现金 + 600 转账）');

  /* 1. 列表 + 核销明细 */
  const d1 = await api(`/api/payments?type=pay&partner_id=${sup.id}&size=50`);
  assert(d1.list.length === 2, `按供应商筛出 2 笔（实际 ${d1.list.length}）`);
  assert(d1.sum === 1000, `合计 1000（实际 ${d1.sum}）`);
  assert(d1.count === 2, `笔数 2（实际 ${d1.count}）`);
  assert(d1.partners === 1, `涉及往来单位 1 家（实际 ${d1.partners}）`);
  const first = d1.list[0];
  assert(first.partner_name === supName, `往来单位名称取到供应商名（${first.partner_name}）`);
  assert(Array.isArray(first.docs) && first.docs.length === 1, '每笔都挂着 1 张核销单据');
  assert(first.docs[0].sn === sn, `核销单据号正确（${first.docs[0].sn}）`);
  assert(first.docs[0].doc_total === 1000, `单据金额 1000（实际 ${first.docs[0].doc_total}）`);
  assert(first.docs[0].doc_paid === 1000, `单据已结 1000（实际 ${first.docs[0].doc_paid}）`);
  assert(!!first.operator, `有经办人（${first.operator}）`);

  /* 2. 方式筛选 */
  const d2 = await api(`/api/payments?type=pay&partner_id=${sup.id}&method=${encodeURIComponent('现金')}`);
  assert(d2.list.length === 1 && d2.list[0].amount === 400, `按方式筛出现金那 1 笔（实际 ${d2.list.length} 笔）`);

  /* 3. 日期筛选：付款日在 7 月就没有记录 */
  const d3 = await api(`/api/payments?type=pay&partner_id=${sup.id}&from=2025-07-01&to=2025-07-31`);
  assert(d3.list.length === 0, `7 月区间无记录（实际 ${d3.list.length}）`);
  const d4 = await api(`/api/payments?type=pay&partner_id=${sup.id}&from=2025-06-01&to=2025-06-30`);
  assert(d4.list.length === 2, `6 月区间 2 笔（实际 ${d4.list.length}）`);

  /* 4. 关键字：单号 / 备注 都能搜到 */
  const d5 = await api(`/api/payments?type=pay&partner_id=${sup.id}&keyword=${encodeURIComponent(sn)}`);
  assert(d5.list.length === 2, `按单号搜到 2 笔（实际 ${d5.list.length}）`);
  const d6 = await api(`/api/payments?type=pay&partner_id=${sup.id}&keyword=${encodeURIComponent('尾款')}`);
  assert(d6.list.length >= 1 && d6.sum === 600, `按备注「尾款」搜到 1 笔 600（实际 ${d6.sum}）`);

  /* 5. 分页时合计不缩水 */
  const d7 = await api(`/api/payments?type=pay&partner_id=${sup.id}&size=1`);
  assert(d7.list.length === 1, '每页 1 条时只返回 1 条');
  assert(d7.sum === 1000 && d7.count === 2, '合计与笔数仍按全量算（合计 1000 / 2 笔）');

  /* 6. 收款方向的权限口径：超管两个方向都能看 */
  const d8 = await api('/api/payments?type=receive&size=1');
  assert(Array.isArray(d8.list), '收款方向可访问');

  console.log(failed ? `\n❌ ${failed} 项失败` : '\n✅ 全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error('\n💥 测试异常：', e.message);
  process.exit(1);
});
