'use strict';
/**
 * 第 5 步：验证。用新库起一个独立服务，真登录、真查数，逐项比对老系统。
 *
 * 不做「看起来差不多就行」的验证，全部给数字：
 *   条数对不对、库存数量对不对、金额对不对、报表期初对不对、页面能不能打开。
 *
 * 用法：
 *   PORT=3100 node scripts/migrate/05-verify.js
 *   （需要先按上面端口把服务起起来：WL_DATA_DIR=... PORT=3100 node src/server/server.js）
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { loginToken } = require(path.join(__dirname, '..', '..', 'test', 'login-helper'));

const ROOT = path.join(__dirname, '..', '..');
const MIG = path.join(ROOT, 'data', 'migrate');
const STAGE = path.join(MIG, 'stage');
const BASE = process.env.VERIFY_BASE || 'http://127.0.0.1:3100';
const USER = process.env.VERIFY_USER || 'hnwl';
const PASS = process.env.VERIFY_PASS || (() => {
  // 口令从 .env.migrate 读，不写死在代码里
  try {
    const line = fs.readFileSync(path.join(ROOT, '.env.migrate'), 'utf8')
      .split(/\r?\n/).find((l) => /^\s*MIG_PASSWORD\s*=/.test(l));
    return line ? line.split('=').slice(1).join('=').trim() : '';
  } catch { return ''; }
})();
const DB_FILE = process.env.VERIFY_DB || path.join(MIG, 'build', 'wanlou.db');

const t = (s) => (s == null ? '' : String(s)).replace(/[\s\u3000]+/g, ' ').trim();
const num = (s) => {
  const v = Number(String(s == null ? '' : s).replace(/[,，\s]/g, ''));
  return Number.isFinite(v) ? v : 0;
};

const checks = [];
function check(name, actual, expected, tol = 0) {
  const ok = Math.abs(Number(actual) - Number(expected)) <= tol;
  checks.push({ name, actual, expected, ok, tol });
  return ok;
}
function checkEq(name, actual, expected) {
  const ok = String(actual) === String(expected);
  checks.push({ name, actual, expected, ok, tol: '-' });
  return ok;
}

(async () => {
  const rows = (n) => JSON.parse(fs.readFileSync(path.join(STAGE, n + '.json'), 'utf8')).rows;
  const src = {
    materials: rows('materials').filter((r) => t(r.cells[1])),
    clients: rows('clients').filter((r) => t(r.cells[1])),
    suppliers: rows('suppliers').filter((r) => t(r.cells[1])),
    stock: rows('stock')
  };
  const srcQty = src.stock.reduce((a, r) => a + num(r.cells[5]), 0);

  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  // 期初基准日以库里的 migrate_base_date 为准（重抓时可能改到抓取当天），报表区间跟着它走
  let baseDate = '2026-11-01';
  try { baseDate = one("SELECT value FROM settings WHERE key='migrate_base_date'").value || baseDate; } catch { /* 老库没这个键就用默认 */ }

  /* ---------- 1. 条数 ---------- */
  console.log('\n===== 1. 条数比对 =====');
  check('客户', one('SELECT COUNT(*) c FROM customers').c, src.clients.length);
  check('供应商', one('SELECT COUNT(*) c FROM suppliers').c, src.suppliers.length);
  check('物料', one('SELECT COUNT(*) c FROM materials').c, src.materials.length);
  check('物料停用', one('SELECT COUNT(*) c FROM materials WHERE status=0').c,
    src.materials.filter((r) => t(r.cells[7]) !== '可用').length);
  check('仓库', one('SELECT COUNT(*) c FROM warehouses').c, 1);
  check('用户', one('SELECT COUNT(*) c FROM users').c, rows('users').length);

  /* ---------- 2. 期初库存 ---------- */
  console.log('===== 2. 期初库存比对 =====');
  check('期初条数', one('SELECT COUNT(*) c FROM inventory WHERE qty>0').c,
    src.stock.filter((r) => num(r.cells[5]) > 0).length);
  check('期初数量合计', one('SELECT ROUND(SUM(qty),3) s FROM inventory').s, srcQty, 0.001);
  // 逐物料比对（按编号）
  const inv = db.prepare(`SELECT m.code, i.qty FROM inventory i JOIN materials m ON m.id=i.material_id`).all();
  const invMap = new Map(inv.map((r) => [r.code, r.qty]));
  let mismatch = [];
  for (const r of src.stock) {
    const code = t(r.cells[0]);
    const want = num(r.cells[5]);
    const got = invMap.get(code);
    if (Math.abs((got || 0) - want) > 0.001) mismatch.push(`${code}: 老 ${want} / 新 ${got}`);
  }
  checks.push({ name: '逐物料库存一致', actual: mismatch.length ? mismatch.length + ' 处不符' : '全部一致', expected: '全部一致', ok: !mismatch.length, tol: '-' });
  mismatch.slice(0, 5).forEach((m) => console.log('    ! ' + m));

  /* ---------- 3. 期初流水 ---------- */
  console.log('===== 3. 期初流水 =====');
  const logSum = one("SELECT ROUND(COALESCE(SUM(qty_change),0),3) s FROM inventory_logs WHERE doc_type='OPENING'").s;
  check('期初流水数量合计', logSum, srcQty, 0.001);
  checkEq('期初流水条数 = 库存条数', one("SELECT COUNT(*) c FROM inventory_logs WHERE doc_type='OPENING'").c,
    one('SELECT COUNT(*) c FROM inventory WHERE qty>0').c);

  /* ---------- 4. 数据完整性 ---------- */
  console.log('===== 4. 数据完整性 =====');
  check('客户编号重复', one('SELECT COUNT(*) c FROM (SELECT code FROM customers GROUP BY code HAVING COUNT(*)>1)').c, 0);
  check('物料编号重复', one('SELECT COUNT(*) c FROM (SELECT code FROM materials GROUP BY code HAVING COUNT(*)>1)').c, 0);
  check('供应商编号重复', one('SELECT COUNT(*) c FROM (SELECT code FROM suppliers GROUP BY code HAVING COUNT(*)>1)').c, 0);
  check('客户无名称', one("SELECT COUNT(*) c FROM customers WHERE name='' OR name IS NULL").c, 0);
  check('物料无单位', one("SELECT COUNT(*) c FROM materials WHERE unit='' OR unit IS NULL").c, 0);
  check('客户有负责销售', one('SELECT COUNT(*) c FROM customers WHERE salesperson_id IS NOT NULL').c,
    src.clients.filter((r) => t(r.cells[5])).length);
  const orphan = one(`SELECT COUNT(*) c FROM customers c WHERE c.salesperson_id IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM users u WHERE u.id=c.salesperson_id)`).c;
  check('销售指向的用户都存在', orphan, 0);

  /* ---------- 4b. 历史单据 ---------- */
  console.log('===== 4b. 历史单据 =====');
  const DDIR = path.join(STAGE, 'doc-detail');
  let srcDocs = 0, srcItems = 0, srcAmount = 0, srcCost = 0, srcTax = 0, srcTaxDocs = 0;
  const srcSns = new Set();
  if (fs.existsSync(DDIR)) {
    for (const f of fs.readdirSync(DDIR)) {
      const j = JSON.parse(fs.readFileSync(path.join(DDIR, f), 'utf8'));
      const sn = t(j.storage_sn);
      if (!sn || srcSns.has(sn) || !t(j.storage_date)) continue;
      srcSns.add(sn);
      srcDocs++;
      srcAmount += num(j.no_tax_sum_price);
      srcTax += num(j.tax_sum_price) - num(j.no_tax_sum_price);
      if (num(j.tax_rate) > 0) srcTaxDocs++;
      if (f.startsWith('out-')) srcCost += num(j.no_tax_sum_cost);
      srcItems += (j.details || []).length;
    }
  }
  if (srcDocs) {
    check('历史单据张数', one('SELECT COUNT(*) c FROM docs WHERE legacy=1').c, srcDocs);
    check('历史单据明细行数', one('SELECT COUNT(*) c FROM doc_items i JOIN docs d ON d.id=i.doc_id WHERE d.legacy=1').c, srcItems);
    check('历史单据金额合计（不含税）',
      one('SELECT ROUND(COALESCE(SUM(total_amount),0),2) s FROM docs WHERE legacy=1').s, srcAmount, 1);
    check('历史出库成本合计（不含税）',
      one("SELECT ROUND(COALESCE(SUM(total_cost),0),2) s FROM docs WHERE legacy=1 AND type='OUT'").s, srcCost, 1);
    // 历史单据只是档案，绝不能留下库存流水，否则库存会被重复计算
    check('历史单据未产生库存流水',
      one(`SELECT COUNT(*) c FROM inventory_logs WHERE doc_sn IN (SELECT sn FROM docs WHERE legacy=1)`).c, 0);
    check('历史单据未产生库存影响',
      one(`SELECT COUNT(*) c FROM stock_effects WHERE doc_id IN (SELECT id FROM docs WHERE legacy=1)`).c, 0);
    // 单号唯一性靠唯一索引保证；这里确认没有重复插入
    check('历史单据单号无重复',
      one('SELECT COUNT(*) c FROM (SELECT sn FROM docs WHERE legacy=1 GROUP BY sn HAVING COUNT(*)>1)').c, 0);
    // 含税口径：税额按「价税合计 - 不含税合计」逐单落库，含税合计要能还原当年的票面金额
    check('历史单据税额合计',
      one('SELECT ROUND(COALESCE(SUM(total_tax),0),2) s FROM docs WHERE legacy=1').s, srcTax, 1);
    check('历史单据按含税展示的张数（税率>0）',
      one("SELECT COUNT(*) c FROM docs WHERE legacy=1 AND tax_mode='incl'").c, srcTaxDocs);
    // 行税额是「行含税 - 行不含税」，多行单据逐行四舍五入会累计几分钱，
    // 单据头税额以老系统价税合计为准，这里只要求两者一致到 1 元以内。
    check('历史单据税额与行税额一致（容差 1 元）',
      one(`SELECT COUNT(*) c FROM docs d WHERE d.legacy=1
             AND ABS(COALESCE(d.total_tax,0) - (SELECT COALESCE(SUM(i.amount_tax),0) FROM doc_items i WHERE i.doc_id=d.id))>1`).c, 0);
  }

  /* ---------- 5. 接口连通 ---------- */
  console.log('===== 5. 接口连通 =====');
  let token = '';
  try {
    token = await loginToken(BASE, USER, PASS);
  } catch (e) {
    checks.push({ name: '登录', actual: '失败：' + e.message, expected: '成功', ok: false, tol: '-' });
  }
  if (token) {
    checks.push({ name: '登录', actual: '成功', expected: '成功', ok: true, tol: '-' });
    const api = async (p) => {
      const r = await fetch(BASE + p, { headers: { Authorization: 'Bearer ' + token } });
      return r.json();
    };
    const me = await api('/api/auth/me');
    checkEq('当前用户', me.data && me.data.user ? me.data.user.name : '-', '刘国庆');
    // 列表接口固定每页 50 条、不带 total，这里只验证能正常出数据
    const cl = await api('/api/customers?page=1');
    check('接口客户首屏条数', cl.data && cl.data.list ? cl.data.list.length : -1, 50);
    const mt = await api('/api/materials?page=1');
    check('接口物料首屏条数', mt.data && mt.data.list ? mt.data.list.length : -1, 50);
    const wh = await api('/api/warehouses');
    checkEq('仓库名称', wh.data && wh.data.list && wh.data.list[0] ? wh.data.list[0].name : '-', '郑州公司仓');
    // 报表参数是 from/to（原来写的 start/end 会被忽略、落到默认当月区间，纯属巧合才过）
    const rep = await api('/api/reports/summary?from=' + baseDate + '&to=' + baseDate);
    const op = rep.data && rep.data.list ? rep.data.list.reduce((a, r) => a + (r.opening || 0), 0) : NaN;
    check('收发存报表期初合计', Number(op.toFixed(3)), srcQty, 0.001);
  }

  /* ---------- 汇总 ---------- */
  const bad = checks.filter((c) => !c.ok);
  console.log('\n===== 结果 =====');
  for (const c of checks) {
    console.log(`${c.ok ? '✓' : '✗'} ${c.name.padEnd(22)} 新系统 ${String(c.actual).padEnd(16)} 老系统 ${c.expected}`);
  }
  console.log(`\n${checks.length} 项检查，通过 ${checks.length - bad.length}，失败 ${bad.length}`);

  const md = ['# 迁移验证报告', '', `- 时间：${new Date().toISOString()}`, `- 目标库：${path.relative(ROOT, DB_FILE)}`, '',
    '| 结果 | 检查项 | 新系统 | 老系统 |', '|---|---|---|---|',
    ...checks.map((c) => `| ${c.ok ? '✅' : '❌'} | ${c.name} | ${c.actual} | ${c.expected} |`), '',
    `**${checks.length} 项检查，通过 ${checks.length - bad.length}，失败 ${bad.length}**`];
  fs.writeFileSync(path.join(MIG, 'verify-report.md'), md.join('\n'));

  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error('验证脚本出错：', e.message); process.exit(2); });
