'use strict';
/**
 * 2026-11 新增功能的端到端测试
 * 覆盖：报价单（默认售价/导入/导出/每日统计）、合同（转合同/电子签章权限申请）、
 *       供应商价格表（维护/比价/历史）、补货计划、客户跟进字段、出库单客户来源
 * 用法：node test/new-features-test.js
 * 依赖：先启动服务（默认 http://127.0.0.1:3000，可用 TEST_BASE 覆盖）
 */
const { loginRaw } = require('./login-helper');
const { buildXlsx } = require('../src/server/xlsx');

const BASE = process.env.TEST_BASE || 'http://127.0.0.1:3000';
let token = '';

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
  try { json = await res.json(); } catch { throw new Error(`${method} ${path} -> 返回非 JSON`); }
  if (!json.ok) {
    const err = new Error(`${method} ${path} -> ${json.message}`);
    err.status = res.status;
    throw err;
  }
  return json.data;
}

/** 下载类接口：返回 { status, type, size } */
async function download(path) {
  const res = await fetch(BASE + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type') || '', size: buf.length, buf };
}

function assert(cond, msg) {
  if (!cond) { console.error('  ✗ 断言失败: ' + msg); process.exitCode = 1; }
  else console.log('  ✓ ' + msg);
}

async function expectFail(fn, pattern, msg) {
  try { await fn(); assert(false, msg + '（居然成功了）'); }
  catch (e) { assert(pattern.test(e.message), msg + '：' + e.message); }
}

async function loginAs(username, password) {
  const r = await loginRaw(BASE, username, password);
  if (!r.json.ok) throw new Error(`登录 ${username} 失败：` + r.json.message);
  return r.json.data.token;
}

(async () => {
  console.log('\n========== 新增功能端到端测试 ==========\n');
  const ts = Date.now();

  /* ---------- 0. 超管登录 ---------- */
  const lr = await loginRaw(BASE, 'admin', 'admin123');
  if (!lr.json.ok) throw new Error('超管登录失败：' + lr.json.message);
  token = lr.json.data.token;
  const adminId = lr.json.data.user.id;
  await api('/api/users/' + adminId, 'PUT', { employee_no: 'ADMIN-NF' });
  // 记录销售角色原本有没有签章权限：测试会开通它，跑完要还原，否则重复跑会互相干扰
  const rolesBefore = await api('/api/roles');
  const salesHadSign = rolesBefore.roles.sales.permissions.includes('contract.sign');
  console.log('✓ 超管登录');

  /* ---------- 1. 基础档案 ---------- */
  const wh = await api('/api/warehouses', 'POST', { name: '新功能仓' + ts });
  const supA = await api('/api/suppliers', 'POST', { name: '低价供应商' + ts });
  const supB = await api('/api/suppliers', 'POST', { name: '高价供应商' + ts });
  const cust = await api('/api/customers', 'POST', {
    name: '报价客户' + ts, contact: '李经理', phone: '13900000001',
    source: '淘宝', intent: '高', cust_status: '跟进中', follow_stage: '初次接触', result: '待跟进'
  });
  const matA = await api('/api/materials', 'POST', {
    name: '冷缩终端' + ts, model: 'N-10/' + ts, spec: '10kV', brand: '3M', unit: '套', type: 'normal', sale_price: 88
  });
  const matB = await api('/api/materials', 'POST', {
    name: '胶带母卷' + ts, model: 'M-1200', spec: '1200mm', brand: '3M', unit: '卷', type: 'master',
    sub_unit: 'mm', base_width: 1200
  });
  console.log('✓ 建仓库 / 供应商 / 客户 / 物料');

  const custList = await api('/api/customers?keyword=' + encodeURIComponent('报价客户' + ts));
  const custRow = custList.list.find(c => c.id === cust.id);
  assert(custRow && custRow.source === '淘宝' && custRow.intent === '高' && custRow.follow_stage === '初次接触',
    '客户列表返回来源、意向度、跟进进度、结果');

  const matList = await api('/api/materials?keyword=' + encodeURIComponent('冷缩终端' + ts));
  assert(Number(matList.list.find(m => m.id === matA.id)?.sale_price) === 88, '物料可维护默认售价');

  /* ---------- 2. 客户跟进 ---------- */
  await api(`/api/customers/${cust.id}/follows`, 'POST', {
    content: '电话沟通，客户要 10 套', stage: '需求确认', intent: '高', result: '待跟进', next_date: '2026-12-01'
  });
  const follows = await api(`/api/customers/${cust.id}/follows`);
  assert(follows.list.length === 1 && follows.list[0].content.includes('10 套'), '客户跟进记录可新增并查询');
  const custAfter = (await api('/api/customers?keyword=' + encodeURIComponent('报价客户' + ts))).list.find(c => c.id === cust.id);
  assert(custAfter.follow_stage === '需求确认' && custAfter.next_follow_at === '2026-12-01',
    '跟进后客户档案自动同步跟进进度和下次跟进日期');

  /* ---------- 3. 供应商价格表 ---------- */
  const pA = await api('/api/supplier-prices', 'POST', {
    supplier_id: supA.id, material_id: matA.id, price: 50, lead_days: 3
  });
  await api('/api/supplier-prices', 'POST', { supplier_id: supB.id, material_id: matA.id, price: 56, lead_days: 1 });
  let compare = await api('/api/supplier-prices/compare?material_id=' + matA.id);
  const cmpRow = compare.items[0];
  assert(cmpRow && cmpRow.count === 2 && Number(cmpRow.lowest.price) === 50 && cmpRow.lowest.supplier_name === '低价供应商' + ts,
    '比价按单价升序，标出最低价供应商');

  await api('/api/supplier-prices/' + pA.id, 'PUT', {
    supplier_id: supA.id, material_id: matA.id, price: 47, lead_days: 3
  });
  compare = await api('/api/supplier-prices/compare?material_id=' + matA.id);
  assert(Number(compare.items[0].lowest.price) === 47, '价格表改价后比价结果同步更新');
  const history = await api('/api/supplier-prices/history?price_id=' + pA.id);
  assert(history.list.length >= 2 && Number(history.list[0].new_price) === 47, '改价留下历史记录');
  const priceTemplate = await download('/api/supplier-prices/template');
  assert(priceTemplate.status === 200 && priceTemplate.size > 1000, '价格表模板可下载');

  /* ---------- 4. 报价单 ---------- */
  const dp = await api('/api/quotes/default-price?material_id=' + matA.id);
  assert(Number(dp.price) === 88 && dp.source.includes('默认售价'), '选物料自动带出默认售价');

  const quote = await api('/api/quotes', 'POST', {
    customer_id: cust.id, quote_date: '2026-11-01', valid_days: 15, status: 'sent',
    items: [{ material_id: matA.id, qty: 10, price: 88 }, { material_id: matB.id, qty: 2, price: 200 }],
    discount: 10, remark: '含税'
  });
  assert(Number(quote.total_amount) === 1270, '报价单金额 = 明细合计 - 优惠');

  const quoteDetail = await api('/api/quotes/' + quote.id);
  assert(quoteDetail.items.length === 2 && quoteDetail.items[0].name.includes('冷缩终端') && quoteDetail.sn.startsWith('BJ'),
    '报价单保存物料快照并自动编号');

  // 单价提示：报价单优先看上次报价，只提示不填值
  const qHint = await api('/api/quotes/price-hint?material_id=' + matA.id);
  assert(Number(qHint.price) === 88 && qHint.source === '上次报价',
    '报价单选物料时提示该物料上次报价，需业务员手工填写');

  const quoteList = await api('/api/quotes?keyword=' + quoteDetail.sn);
  assert(quoteList.list.length === 1 && quoteList.stats.todayCount >= 0, '报价单列表可按单号搜索');
  assert(quoteList.list[0].customer_name === '报价客户' + ts, '报价单列表显示客户名称');

  const daily = await api('/api/quotes/stats?days=7');
  assert(daily.list.length === 7 && daily.list[6].date === new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10),
    '每日报价数量统计补齐最近 7 天');
  assert(daily.list.some(r => r.count >= 1), '统计里包含今天的报价数量');

  const qXlsx = await download(`/api/quotes/${quote.id}/export`);
  assert(qXlsx.status === 200 && qXlsx.size > 1000, '报价单可导出 Excel');
  const qTpl = await download('/api/quotes/template');
  assert(qTpl.status === 200 && qTpl.size > 1000, '报价单模板可下载');

  // 用模板格式造一个 xlsx，验证导入预览能匹配物料并带出默认价
  const tplBuf = buildXlsx([{
    name: '报价明细',
    cols: [16, 30, 22, 10, 8, 12, 24],
    rows: [
      ['物料编号', '物料名称', '型号 / 规格', '数量', '单位', '单价', '备注'],
      [matA.code, matA.name || '', '', 3, '套', '', '导入测试']
    ]
  }]);
  const imp = await api('/api/quotes/import', 'POST', {
    filename: 'quote.xlsx', content: tplBuf.toString('base64'), dryRun: true
  });
  assert(imp.rows.length === 1 && Number(imp.rows[0].price) === 88 && imp.total === 264,
    '模板导入预览匹配物料并按默认售价计算');
  const imported = await api('/api/quotes/import', 'POST', {
    filename: 'quote.xlsx', content: tplBuf.toString('base64'), dryRun: false, customer_id: cust.id
  });
  assert(imported.imported === 1 && imported.sn.startsWith('BJ'), '确认导入后生成一张报价单');

  /* ---------- 5. 合同 + 电子签章 ---------- */
  const contract = await api('/api/contracts', 'POST', { quote_id: quote.id, contract_date: '2026-11-01' });
  assert(Number(contract.amount) === 1270, '由报价单生成合同，金额一致');
  const cDetail = await api('/api/contracts/' + contract.id);
  assert(cDetail.items.length === 3 && cDetail.items.some(i => i.name === '报价优惠') && cDetail.quote.sn === quoteDetail.sn,
    '合同明细由报价单带入，优惠单独成行');
  await expectFail(() => api('/api/contracts', 'POST', { quote_id: quote.id }),
    /已经生成过合同/, '同一报价单不能重复生成合同');

  const cDocx = await download(`/api/contracts/${contract.id}/export`);
  assert(cDocx.status === 200 && cDocx.size > 3000 && cDocx.type.includes('word'), '合同可导出 Word');

  // 销售默认没有签章权限
  const salesUser = 'nf_sales_' + ts;
  const salesPwd = 'nf123456';
  const sales = await api('/api/users', 'POST', {
    username: salesUser, name: '测试销售' + ts, employee_no: 'NF' + String(ts).slice(-6),
    password: salesPwd, role: 'sales'
  });
  const adminToken = token;
  token = await loginAs(salesUser, salesPwd);
  const salesPerm = await api('/api/contracts/sign-permission');
  assert(salesPerm.canSign === false, '销售默认没有电子签章权限');
  await expectFail(() => api(`/api/contracts/${contract.id}/sign`, 'POST'), /缺少权限/, '销售直接签章被拒绝');
  const req = await api('/api/contracts/sign-permission', 'POST', { reason: '需要给客户签合同' });
  assert(!!req.id, '销售可提交电子签章权限申请');
  await expectFail(() => api('/api/contracts/sign-permission', 'POST'), /已经提交过申请/, '重复申请被拦截');

  token = adminToken;
  const reqList = await api('/api/sign-requests');
  assert(reqList.list.some(r => r.id === req.id && r.status === 'pending'), '超管能看到待审批的签章申请');
  await api(`/api/sign-requests/${req.id}/handle`, 'POST', { approve: true, note: '同意' });

  token = await loginAs(salesUser, salesPwd);
  const salesPerm2 = await api('/api/contracts/sign-permission');
  assert(salesPerm2.canSign === true, '超管审批后销售获得电子签章权限');

  // 销售看不到别人的合同，先自己建一份
  const salesQuote = await api('/api/quotes', 'POST', {
    customer_id: cust.id, quote_date: '2026-11-01',
    items: [{ material_id: matA.id, qty: 1, price: 88 }]
  });
  const salesContract = await api('/api/contracts', 'POST', { quote_id: salesQuote.id });
  const signRes = await api(`/api/contracts/${salesContract.id}/sign`, 'POST', { note: '电子签章测试' });
  assert(!!signRes.sign_no, '有权限后合同可完成电子签章');
  const signedDetail = await api('/api/contracts/' + salesContract.id);
  assert(signedDetail.status === 'signed' && signedDetail.sign_status === 'signed' && !!signedDetail.signed_at,
    '签章后合同状态为已签章并记录签章时间');
  await expectFail(() => api(`/api/contracts/${salesContract.id}/sign`, 'POST'), /已经签章/, '重复签章被拦截');
  const signedDocx = await download(`/api/contracts/${salesContract.id}/export`);
  assert(signedDocx.status === 200 && signedDocx.size > 3000, '已签章合同可导出 Word');

  /* ---------- 6. 出库单客户来源 + 补货计划 ---------- */
  token = adminToken;
  const inbound = await api('/api/docs/in', 'POST', {
    warehouse_id: wh.id, partner_id: supA.id,
    items: [{ material_id: matA.id, qty: 100, price: 50 }]
  });
  await api('/api/docs/' + inbound.id + '/approve', 'POST');

  const outbound = await api('/api/docs/out', 'POST', {
    warehouse_id: wh.id, partner_id: cust.id, source: '抖音',
    items: [{ material_id: matA.id, qty: 30, price: 88 }]
  });
  await api('/api/docs/' + outbound.id + '/approve', 'POST');
  const outList = await api('/api/docs/out?keyword=' + encodeURIComponent(''));
  const outRow = outList.list.find(d => d.id === outbound.id);
  assert(outRow && outRow.source === '抖音', '出库单保存并回显客户来源');
  const outFiltered = await api('/api/docs/out?source=' + encodeURIComponent('抖音'));
  assert(outFiltered.list.some(d => d.id === outbound.id), '出库单列表可按客户来源筛选');
  const outDetail = await api('/api/docs/out/' + outbound.id);
  assert(outDetail.source === '抖音', '出库单详情显示客户来源');

  // 单价只提示上次成交价，不自动填值（前端把提示渲染在输入框下方）
  const outHint = await api('/api/docs/price-hint?type=OUT&material_id=' + matA.id);
  assert(Number(outHint.price) === 88 && outHint.source === '上次成交价',
    '出库单选物料时提示上次成交价，供业务员手工填价');

  const plan = await api('/api/replenish?days=30');
  const planRow = plan.list.find(r => r.material_id === matA.id);
  assert(planRow && planRow.sold_qty === 30, '补货计划统计近 30 天动销数量');
  assert(planRow.daily_qty === 1, '补货计划算出日均销量');
  assert(planRow.best_supplier === '低价供应商' + ts && Number(planRow.best_price) === 47,
    '补货计划推荐价格最低的供应商');
  assert(planRow.suggest_qty === 0 && planRow.suggest_text === '充足',
    '库存够覆盖交期时不给补货建议');

  // 把安全库存调高，模拟「低于安全库存要补货」的场景
  await api('/api/materials/' + matA.id, 'PUT', {
    name: '冷缩终端' + ts, model: 'N-10/' + ts, spec: '10kV', brand: '3M',
    unit: '套', type: 'normal', safety_stock: 200
  });
  const plan2 = await api('/api/replenish?days=30');
  const planRow2 = plan2.list.find(r => r.material_id === matA.id);
  assert(planRow2.suggest_qty > 0 && planRow2.suggest_text.includes('套'),
    '低于安全库存时给出建议补货量：' + planRow2.suggest_text);
  assert(plan2.stats.needCount >= 1, '补货计划统计需要补货的物料数');
  const planXlsx = await download('/api/replenish/export?days=30');
  assert(planXlsx.status === 200 && planXlsx.size > 1000, '补货计划可导出 Excel');

  /* ---------- 6.5 含税 / 不含税 ---------- */
  {
    // 含税录入：113 × 2 = 226 含税，13% 税率 -> 不含税 200 + 税额 26
    const dIncl = await api('/api/docs/out', 'POST', {
      warehouse_id: wh.id, partner_id: cust.id, doc_date: '2026-11-05',
      tax_mode: 'incl', tax_rate: 13,
      items: [{ material_id: matA.id, qty: 2, price: 113 }]
    });
    const incl = await api('/api/docs/out/' + dIncl.id);
    assert(incl.tax_mode === 'incl' && incl.total_amount === 200 && incl.total_tax === 26,
      `含税单拆出不含税 200 / 税额 26（实际 ${incl.total_amount} / ${incl.total_tax}）`);
    assert(incl.items[0].price === 100 && incl.items[0].price_tax === 113,
      '含税单同时保留不含税单价 100 和含税单价 113');

    // 不含税录入：100 × 2 + 13% = 226，与含税单结果一致
    const dExcl = await api('/api/docs/out', 'POST', {
      warehouse_id: wh.id, partner_id: cust.id, doc_date: '2026-11-05',
      tax_mode: 'excl', tax_rate: 13,
      items: [{ material_id: matA.id, qty: 2, price: 100 }]
    });
    const excl = await api('/api/docs/out/' + dExcl.id);
    assert(excl.tax_mode === 'excl' && excl.total_amount === 200 && excl.total_tax === 26,
      '不含税单按 13% 算出同样税额');
    assert(excl.items[0].price_tax === 113, '不含税单也能还原含税单价');

    // 应收按含税合计结算（客户实际付的是含税金额）
    await api('/api/docs/' + dExcl.id + '/approve', 'POST');
    const custAfter = await api('/api/customers?keyword=' + encodeURIComponent('报价客户' + ts));
    const cRow = custAfter.list.find(x => x.id === cust.id);
    assert(cRow && Number(cRow.receivable) >= 226,
      `应收余额按含税合计累计（当前 ${cRow && cRow.receivable}）`);
  }

  /* ---------- 7. 销售数据隔离 ---------- */
  token = await loginAs(salesUser, salesPwd);
  const salesQuotes = await api('/api/quotes?page=1&size=100');
  assert(salesQuotes.list.every(q => q.created_by === sales.id || q.salesperson_id === sales.id),
    '销售只能看到自己的报价单');
  const salesContracts = await api('/api/contracts?page=1&size=100');
  assert(salesContracts.list.every(c => c.created_by === sales.id || c.salesperson_id === sales.id),
    '销售只能看到自己的合同');

  token = adminToken;
  const allQuotes = await api('/api/quotes?page=1&size=100');
  assert(allQuotes.list.length >= 3, '超管能看到全部报价单');

  /* ---------- 7.5 导出：Excel 与 PDF ---------- */
  {
    const qs = await api('/api/quotes?page=1&size=1');
    assert(qs.list.length > 0, '有报价单可供导出');
    const qid = qs.list[0].id;

    const xres = await fetch(`${BASE}/api/quotes/${qid}/export`, { headers: { Authorization: 'Bearer ' + token } });
    const xbuf = Buffer.from(await xres.arrayBuffer());
    assert(xres.status === 200 && xbuf.slice(0, 2).toString() === 'PK' && xbuf.length > 2000,
      '报价单可导出 Excel（' + Math.round(xbuf.length / 1024) + 'KB）');

    const html = '<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body><div class="a4"><h1>报价单</h1>'
      + '<p>中文渲染测试 壹仟贰佰捌拾元整</p></div></body></html>';
    const pres = await fetch(`${BASE}/api/print/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ html, filename: '测试.pdf' })
    });
    if (pres.status === 400 && /没有找到 Edge 或 Chrome/.test(await pres.clone().text())) {
      console.log('  - 跳过 PDF 检查：本机未安装 Edge/Chrome');
    } else {
      const pbuf = Buffer.from(await pres.arrayBuffer());
      assert(pres.status === 200 && pbuf.slice(0, 5).toString() === '%PDF-' && pbuf.length > 1000,
        '可导出 PDF（' + Math.round(pbuf.length / 1024) + 'KB）');
    }
  }

  /* ---------- 7.6 电子签章图片 ---------- */
  {
    // 1×1 的透明 PNG，够用来验证存取链路
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const before = await api('/api/settings/seal');
    assert(typeof before.image === 'string', '签章设置可读取（当前' + (before.image ? '已上传' : '未上传') + '）');

    await api('/api/settings', 'PUT', { seal_image: PNG, seal_size_mm: 45 });
    const after = await api('/api/settings/seal');
    assert(after.image === PNG && Number(after.size_mm) === 45, '上传印章图片与尺寸后能读回');

    const all = await api('/api/settings');
    assert(!('seal_image' in all.settings), '印章图片不随系统设置一起返回，避免每次加载都传大图');

    let rejected = '';
    try { await api('/api/settings', 'PUT', { seal_image: 'data:text/html;base64,PHNjcmlwdD4=' }); }
    catch (e) { rejected = e.message; }
    assert(/图片格式不正确/.test(rejected), '非图片格式的印章会被拒绝');

    let tooBig = '';
    try { await api('/api/settings', 'PUT', { seal_image: 'data:image/png;base64,' + 'A'.repeat(500 * 1024) }); }
    catch (e) { tooBig = e.message; }
    assert(/太大/.test(tooBig), '超过 300KB 的印章图片会被拒绝');

    await api('/api/settings', 'PUT', { seal_image: before.image || '', seal_size_mm: before.size_mm || 40 });
    const restored = await api('/api/settings/seal');
    assert(restored.image === (before.image || ''), '测试结束后还原印章设置');
  }

  /* ---------- 8. 还原测试改动的角色权限 ---------- */
  if (!salesHadSign) {
    const rolesNow = await api('/api/roles');
    const perms = rolesNow.roles.sales.permissions.filter(p => p !== 'contract.sign');
    await api('/api/roles/sales', 'PUT', { permissions: perms });
    const check = await api('/api/roles');
    assert(!check.roles.sales.permissions.includes('contract.sign'), '测试结束后收回销售角色的签章权限');
  }

  console.log('\n========== 新增功能测试结束 ==========\n');
})().catch(e => { console.error('\n✗ 测试中断：', e.message); process.exitCode = 1; });
