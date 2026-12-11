'use strict';
const { route, bad, notFound, forbidden, logAction, pageParams, pageMeta, clampPage } = require('../http-framework');
const { db, now, today } = require('../db');
const { round2, round3, round4 } = require('./docs');
const { totalStock, receivableMap, payableMap } = require('./base');

/* ==================== 库存查询 ==================== */
route('GET', '/api/inventory', async (ctx) => {
  ctx.need('inventory.view');
  const { keyword = '', brand = '', uploaded_by = '', type = '', warehouse_id = '', low = '' } = ctx.query;
  if (uploaded_by && !ctx.can('material.create')) forbidden('只有有物料上传权限的员工可以按上传员工筛选');
  const showCost = ctx.can('cost.view');

  let sql = 'SELECT m.*,u.name AS uploader_name FROM materials m LEFT JOIN users u ON u.id=m.created_by WHERE m.status=1';
  const args = [];
  if (keyword) {
    sql += ' AND (m.name LIKE ? OR m.code LIKE ? OR m.model LIKE ? OR m.spec LIKE ? OR m.brand LIKE ? OR m.barcode LIKE ?)';
    args.push(...Array(6).fill(`%${keyword}%`));
  }
  if (brand) { sql += ' AND m.brand LIKE ?'; args.push(`%${brand}%`); }
  if (uploaded_by) { sql += ' AND m.created_by=?'; args.push(Number(uploaded_by)); }
  if (type) { sql += ' AND m.type=?'; args.push(type); }
  sql += ' ORDER BY m.id DESC';
  const mats = db.prepare(sql).all(...args);

  const wid = warehouse_id ? Number(warehouse_id) : null;
  const warehouses = db.prepare('SELECT id,name FROM warehouses WHERE status=1').all();
  const typeName = { normal: '整进整出', master: '整进零出', sub: '已拆分', waste: '余料', product: '成品' };

  let rows = mats.map(m => {
    // 模式 A：胶带母卷（按宽度 mm 分切）
    if (m.type === 'master' && m.sub_unit === 'mm') {
      const rollSql = wid
        ? "SELECT * FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open'"
        : "SELECT * FROM rolls WHERE material_id=? AND status='open'";
      const open = wid
        ? db.prepare(rollSql).all(m.id, wid)
        : db.prepare(rollSql).all(m.id);
      const wasteSql = wid
        ? "SELECT COUNT(*) n FROM rolls WHERE material_id=? AND warehouse_id=? AND status='waste'"
        : "SELECT COUNT(*) n FROM rolls WHERE material_id=? AND status='waste'";
      const waste = wid ? db.prepare(wasteSql).get(m.id, wid).n : db.prepare(wasteSql).get(m.id).n;
      const availableWidth = open.reduce((s, r) => s + (r.width_total - r.width_used), 0);
      const row = {
        material_id: m.id, code: m.code, name: m.name, model: m.model, model_edited: m.model_edited, brand: m.brand, spec: m.spec, unit: m.unit, sub_unit: m.sub_unit,
        type: m.type, typeName: typeName[m.type], uploader_name: m.uploader_name || '', warehouse_id: wid || null,
        warehouse_name: wid ? (warehouses.find(w => w.id === wid)?.name || '') : '全部仓库',
        qty: open.length, available_width: round3(availableWidth), sub_qty: 0,
        roll_count: open.length, waste_count: waste,
        safety_stock: m.safety_stock, base_width: m.base_width, min_waste: m.min_waste,
        cost: m.cost, amount: round2(open.reduce((s, r) => s + r.cost, 0))
      };
      if (!showCost) { delete row.cost; delete row.amount; }
      return row;
    }
    // 模式 B：箱装小卷（整箱 + 散卷），或普通物料
    const stockRows = wid
      ? db.prepare('SELECT qty,sub_qty FROM inventory WHERE material_id=? AND warehouse_id=?').all(m.id, wid)
      : db.prepare('SELECT qty,sub_qty FROM inventory WHERE material_id=?').all(m.id);
    const qty = stockRows.reduce((s, r) => s + r.qty, 0);
    const subQty = m.type === 'master' && m.sub_unit ? stockRows.reduce((s, r) => s + (r.sub_qty || 0), 0) : 0;
    const row = {
      material_id: m.id, code: m.code, name: m.name, model: m.model, model_edited: m.model_edited, brand: m.brand, spec: m.spec, unit: m.unit, sub_unit: m.sub_unit,
      type: m.type, typeName: typeName[m.type], uploader_name: m.uploader_name || '', warehouse_id: wid || null,
      warehouse_name: wid ? (warehouses.find(w => w.id === wid)?.name || '') : '全部仓库',
      qty: round3(qty), sub_qty: subQty, available_width: null, roll_count: 0, waste_count: 0,
      safety_stock: m.safety_stock, base_width: m.base_width, cost: m.cost,
      amount: round2((qty * (m.base_width || 1) + subQty) * (m.cost || 0))  // 总成本 = (整箱数 × 每箱小卷数 + 散卷数) × 单价
    };
    if (!showCost) { delete row.cost; delete row.amount; }
    return row;
  });

  if (low === '1') rows = rows.filter(r => r.qty < (r.safety_stock || 0));

  const totalQty = rows.reduce((s, r) => s + (r.qty || 0), 0);
  const totalAmount = showCost ? round2(rows.reduce((s, r) => s + (r.amount || 0), 0)) : null;
  const lowCount = rows.filter(r => (r.qty || 0) < (r.safety_stock || 0)).length;

  // 统计按全部筛选结果算，列表按页切（低库存筛选在内存里做，故在此分页）
  const stats = {
    kindCount: rows.length,
    lowCount,
    totalAmount: totalAmount,
    zeroCount: rows.filter(r => (r.qty || 0) <= 0).length
  };
  const all = ctx.query.all === '1';
  const pg = clampPage(pageParams(ctx.query), rows.length);
  const list = all ? rows : rows.slice(pg.offset, pg.offset + pg.size);

  const uploaders = ctx.can('material.create')
    ? db.prepare(`SELECT DISTINCT u.id,u.name,u.employee_no FROM users u JOIN materials m ON m.created_by=u.id
                  WHERE u.status=1 AND m.status=1 ORDER BY u.name`).all()
    : [];
  return {
    list, warehouses, uploaders, typeName, stats,
    page: all ? null : pageMeta(rows.length, pg)
  };
});

/* ---------- 单物料库存流水 ---------- */
route('GET', '/api/inventory/logs', async (ctx) => {
  ctx.need('inventory.log');
  const { material_id = '', from = '', to = '', warehouse_id = '' } = ctx.query;
  // 条件单独攒：列表与计数共用同一套，避免两处写岔
  let where = ' WHERE 1=1';
  const args = [];
  if (material_id) { where += ' AND l.material_id=?'; args.push(Number(material_id)); }
  if (warehouse_id) { where += ' AND l.warehouse_id=?'; args.push(Number(warehouse_id)); }
  if (from) { where += ' AND l.created_at >= ?'; args.push(from + ' 00:00:00'); }
  if (to) { where += ' AND l.created_at <= ?'; args.push(to + ' 23:59:59'); }

  // 分页
  const pg = pageParams(ctx.query);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM inventory_logs l${where}`).get(...args).n;

  // 品牌 / 名称 / 型号规格 一起带出来，前端流水表要展示产品三要素
  const rows = db.prepare(`SELECT l.*, m.name AS material_name, m.code AS material_code,
                                  m.brand AS material_brand, m.model AS material_model, m.model_edited,
                                  m.spec AS material_spec, m.unit, m.type AS material_type, m.sub_unit
                           FROM inventory_logs l LEFT JOIN materials m ON m.id=l.material_id
                           ${where} ORDER BY l.id DESC LIMIT ? OFFSET ?`).all(...args, pg.size, pg.offset);

  const showCost = ctx.can('cost.view');
  const list = rows.map(r => {
    const o = { ...r };
    if (!showCost) { delete o.cost; delete o.amount; }
    return o;
  });
  return { list, page: pageMeta(total, pg) };
});

/* ---------- 母卷明细（每支的剩余宽度） ---------- */
route('GET', '/api/inventory/rolls', async (ctx) => {
  ctx.need('inventory.view');
  const { material_id = '' } = ctx.query;
  if (!material_id) bad('请指定物料');
  const pg = pageParams(ctx.query);
  const total = db.prepare('SELECT COUNT(*) AS c FROM rolls WHERE material_id=?').get(Number(material_id)).c;
  const rows = db.prepare(`SELECT r.*, m.name AS material_name, w.name AS warehouse_name
                           FROM rolls r LEFT JOIN materials m ON m.id=r.material_id
                           LEFT JOIN warehouses w ON w.id=r.warehouse_id
                           WHERE r.material_id=? ORDER BY r.id LIMIT ? OFFSET ?`).all(Number(material_id), pg.size, pg.offset);
  const showCost = ctx.can('cost.view');
  return {
    list: rows.map(r => {
      const o = { ...r, remain_width: round3(r.width_total - r.width_used) };
      if (!showCost) delete o.cost;
      return o;
    }),
    page: pageMeta(total, pg)
  };
});

/* ==================== 报表：待结转库存清单（利润表） ==================== */
route('GET', '/api/reports/carryover', async (ctx) => {
  ctx.need('report.carryover');
  const { from = '', to = '', customer_id = '', salesperson_id = '', invoice_status = '', all = '' } = ctx.query;

  // 筛选条件单独攒，列表和合计共用同一套，避免两处口径写岔
  let where = ` WHERE d.type='OUT' AND d.status='approved'`;
  const args = [];
  if (from) { where += ' AND d.doc_date >= ?'; args.push(from); }
  if (to) { where += ' AND d.doc_date <= ?'; args.push(to); }
  if (customer_id) { where += ' AND d.partner_id = ?'; args.push(Number(customer_id)); }
  if (salesperson_id) { where += ' AND d.salesperson_id = ?'; args.push(Number(salesperson_id)); }
  if (invoice_status !== '') { where += ' AND d.invoice_status = ?'; args.push(Number(invoice_status)); }
  if (ctx.user.role === 'sales') { where += ' AND d.salesperson_id = ?'; args.push(ctx.user.userId); }

  // 合计用 SQL 聚合算全量，不跟着分页走
  const agg = db.prepare(`SELECT COUNT(*) n,
                                 COALESCE(SUM(d.total_amount),0) amount,
                                 COALESCE(SUM(d.total_cost),0) cost
                          FROM docs d${where}`).get(...args);
  const total = agg.n;
  const profit = round2(agg.amount - agg.cost);

  const sql = `SELECT d.id, d.sn, d.doc_date, d.contract_sn, d.total_amount, d.total_cost,
                      d.invoice_status, d.paid_amount, d.pay_status,
                      c.name AS customer_name, u.name AS salesperson_name
               FROM docs d
               LEFT JOIN customers c ON c.id=d.partner_id
               LEFT JOIN users u ON u.id=d.salesperson_id
               ${where} ORDER BY d.doc_date DESC, d.id DESC`;

  let rows, page = null;
  if (all === '1') {
    rows = db.prepare(sql).all(...args);
  } else {
    const pg = clampPage(pageParams(ctx.query), total);
    rows = db.prepare(sql + ' LIMIT ? OFFSET ?').all(...args, pg.size, pg.offset);
    page = pageMeta(total, pg);
  }

  const list = rows.map(r => {
    const p = round2((r.total_amount || 0) - (r.total_cost || 0));
    const rate = r.total_amount > 0 ? round4(p / r.total_amount) : 0;
    return {
      ...r,
      profit: p, margin: (rate * 100).toFixed(2) + '%',
      invoice_text: r.invoice_status === 0 ? '否' : '是'
    };
  });

  return {
    list,
    page,
    total,
    summary: {
      amount: round2(agg.amount),
      cost: round2(agg.cost),
      profit,
      margin: agg.amount > 0 ? ((profit / agg.amount) * 100).toFixed(2) + '%' : '0.00%'
    }
  };
});

/* ==================== 报表：进销存汇总 ==================== */
route('GET', '/api/reports/summary', async (ctx) => {
  ctx.need('report.summary');
  const { from = '', to = '', warehouse_id = '' } = ctx.query;
  const start = from || today().slice(0, 8) + '01';
  const end = to || today();

  const mats = db.prepare('SELECT * FROM materials WHERE status=1').all();
  const list = mats.map(m => {
    const inv = (wid) => {
      let sql = `SELECT COALESCE(SUM(qty_change),0) s FROM inventory_logs
                 WHERE material_id=? AND created_at < ? AND doc_type != 'VOID'`;
      const args = [m.id, start + ' 00:00:00'];
      if (warehouse_id) { sql += ' AND warehouse_id=?'; args.push(Number(warehouse_id)); }
      return db.prepare(sql).get(...args).s;
    };
    // 仅 mm 胶带母卷从 rolls 表读取支数；其他整进零出物料以零单位流水统计。
    let opening = inv();
    if (m.type === 'master' && m.sub_unit === 'mm') {
      let sql = `SELECT COUNT(*) n FROM rolls WHERE material_id=? AND created_at < ?`;
      const args = [m.id, start + ' 00:00:00'];
      if (warehouse_id) { sql += ' AND warehouse_id=?'; args.push(Number(warehouse_id)); }
      opening = db.prepare(sql).get(...args).n;
    }

    const mover = (types, sign) => {
      let sql = `SELECT COALESCE(SUM(qty_change),0) s FROM inventory_logs
                 WHERE material_id=? AND created_at >= ? AND created_at <= ? AND doc_type IN (${types.map(() => '?').join(',')})`;
      const args = [m.id, start + ' 00:00:00', end + ' 23:59:59', ...types];
      if (warehouse_id) { sql += ' AND warehouse_id=?'; args.push(Number(warehouse_id)); }
      return db.prepare(sql).get(...args).s;
    };

    const inQty = Math.abs(mover(['IN', 'SRET'], 1));
    const outQty = Math.abs(mover(['OUT', 'PRET'], -1));
    const closing = m.type === 'master' && m.sub_unit === 'mm'
      ? (() => {
          let sql = "SELECT COUNT(*) n FROM rolls WHERE material_id=? AND status='open'";
          const args = [m.id];
          if (warehouse_id) { sql += ' AND warehouse_id=?'; args.push(Number(warehouse_id)); }
          return db.prepare(sql).get(...args).n;
        })()
      : opening + inQty - outQty;

    return {
      code: m.code, name: m.name, brand: m.brand || '',
      model: Number(m.model_edited) === 1 ? (m.model || '') : (m.spec || ''),
      spec: Number(m.model_edited) === 1 ? (m.spec || '') : '',
      unit: m.type === 'master' && m.sub_unit && m.sub_unit !== 'mm' ? m.sub_unit : m.unit,
      opening: round3(opening), in_qty: round3(inQty), out_qty: round3(outQty), closing: round3(closing),
      opening_amount: round2(opening * (m.cost || 0)),
      closing_amount: round2(closing * (m.cost || 0))
    };
  }).filter(r => r.opening || r.in_qty || r.out_qty || r.closing);

  return { list, period: { from: start, to: end } };
});

/* ==================== 报表：利润统计 ==================== */
route('GET', '/api/reports/profit', async (ctx) => {
  ctx.need('report.profit');
  const { from = '', to = '', by = 'customer' } = ctx.query;
  let sql = `SELECT d.id, d.total_amount, d.total_cost, d.partner_id, d.salesperson_id
             FROM docs d WHERE d.type='OUT' AND d.status='approved'`;
  const args = [];
  if (from) { sql += ' AND d.doc_date >= ?'; args.push(from); }
  if (to) { sql += ' AND d.doc_date <= ?'; args.push(to); }
  const docs = db.prepare(sql).all(...args);

  const map = new Map();
  for (const d of docs) {
    let key, name;
    if (by === 'salesperson') {
      key = d.salesperson_id;
      name = key ? (db.prepare('SELECT name FROM users WHERE id=?').get(key)?.name || '未指定') : '未指定';
    } else if (by === 'material') {
      // 按商品统计需要读明细
      const items = db.prepare(`SELECT i.*, m.name AS mn FROM doc_items i LEFT JOIN materials m ON m.id=i.material_id WHERE i.doc_id=?`).all(d.id);
      for (const it of items) {
        const k = it.material_id;
        const cur = map.get(k) || { name: it.mn, amount: 0, cost: 0, count: new Set() };
        cur.amount += it.amount || 0;
        cur.cost += it.cost_amount || 0;
        cur.count.add(d.id);
        map.set(k, cur);
      }
      continue;
    } else {
      key = d.partner_id;
      name = key ? (db.prepare('SELECT name FROM customers WHERE id=?').get(key)?.name || '未指定') : '未指定';
    }
    const cur = map.get(key) || { name, amount: 0, cost: 0, count: new Set() };
    cur.amount += d.total_amount || 0;
    cur.cost += d.total_cost || 0;
    cur.count.add(d.id);
    map.set(key, cur);
  }

  const list = [...map.values()].map(v => {
    const profit = v.amount - v.cost;
    return {
      name: v.name,
      amount: round2(v.amount),
      cost: round2(v.cost),
      profit: round2(profit),
      margin: v.amount > 0 ? ((profit / v.amount) * 100).toFixed(2) + '%' : '0.00%',
      order_count: v.count.size
    };
  }).sort((a, b) => b.amount - a.amount);

  return { list, by };
});

/* ==================== 应收 / 应付 ==================== */
route('GET', '/api/reports/receivable', async (ctx) => {
  ctx.need('ar.view');
  const arMap = receivableMap();
  const list = [];
  for (const [cid, balance] of arMap) {
    if (Math.abs(balance) < 0.01) continue;
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(cid);
    if (!c) continue;
    const last = db.prepare(`SELECT MAX(doc_date) d FROM docs WHERE partner_id=? AND type='OUT' AND status='approved'`).get(cid);
    list.push({
      customer_id: cid, name: c.name, contact: c.contact, phone: c.phone,
      balance: round2(balance), last_date: last?.d || ''
    });
  }
  list.sort((a, b) => b.balance - a.balance);
  return { list, total: round2(list.reduce((s, r) => s + r.balance, 0)) };
});

route('GET', '/api/reports/payable', async (ctx) => {
  ctx.need('ap.view');
  const apMap = payableMap();
  const list = [];
  for (const [sid, balance] of apMap) {
    if (Math.abs(balance) < 0.01) continue;
    const s = db.prepare('SELECT * FROM suppliers WHERE id=?').get(sid);
    if (!s) continue;
    const last = db.prepare(`SELECT MAX(doc_date) d FROM docs WHERE partner_id=? AND type='IN' AND status='approved'`).get(sid);
    list.push({
      supplier_id: sid, name: s.name, contact: s.contact, phone: s.phone,
      balance: round2(balance), last_date: last?.d || ''
    });
  }
  list.sort((a, b) => b.balance - a.balance);
  return { list, total: round2(list.reduce((s, r) => s + r.balance, 0)) };
});

/* ==================== 收付款流水 ==================== */
/**
 * 财务对账用：一笔收付款核销到哪张单、哪天、多少钱，全列出来。
 * 之前只有 type + 分页，财务想查「这个月收了多少、谁还欠着」只能翻单据列表。
 */
route('GET', '/api/payments', async (ctx) => {
  const type = ctx.query.type === 'pay' ? 'pay' : 'receive';
  ctx.need(type === 'pay' ? 'payment.pay' : 'payment.receive');

  const { from = '', to = '', partner_id = '', method = '', keyword = '' } = ctx.query;
  // 计数和列表共用同一段 from/where：users 是主键关联，不会放大行数
  let where = ' FROM payments p LEFT JOIN users u ON u.id=p.created_by WHERE p.type=?';
  const args = [type];
  if (from) { where += ' AND p.pay_date >= ?'; args.push(from); }
  if (to) { where += ' AND p.pay_date <= ?'; args.push(to); }
  if (partner_id) { where += ' AND p.partner_id = ?'; args.push(Number(partner_id)); }
  if (method) { where += ' AND p.method = ?'; args.push(method); }
  if (keyword) {
    // 单号/备注/经办人一起搜：财务手上通常只有单号或一句备注
    where += ` AND (p.remark LIKE ? OR EXISTS (
      SELECT 1 FROM payment_allocations ka JOIN docs kd ON kd.id=ka.doc_id
      WHERE ka.payment_id=p.id AND kd.sn LIKE ?) OR EXISTS (
      SELECT 1 FROM users ku WHERE ku.id=p.created_by AND ku.name LIKE ?))`;
    args.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const agg = db.prepare('SELECT COUNT(*) AS n, IFNULL(SUM(p.amount),0) AS s, COUNT(DISTINCT p.partner_id) AS pc' + where).get(...args);
  const pg = clampPage(pageParams(ctx.query), agg.n);
  const rows = db.prepare(`SELECT p.*, u.name AS operator, u.employee_no AS operator_no${where}
                           ORDER BY p.pay_date DESC, p.id DESC LIMIT ? OFFSET ?`)
    .all(...args, pg.size, pg.offset);

  // 往来单位名称：收款挂客户，付款挂供应商，两张表 id 会撞车，必须按类型分开查
  const names = new Map(
    db.prepare(`SELECT id,name FROM ${type === 'receive' ? 'customers' : 'suppliers'}`).all()
      .map(r => [r.id, r.name])
  );

  // 核销明细：一次查完当前页的单据，避免每行再查一次
  const allocMap = new Map();
  if (rows.length) {
    const ids = rows.map(r => r.id);
    const allocs = db.prepare(`SELECT a.payment_id, a.amount, d.id AS doc_id, d.sn, d.type AS doc_type,
                                      d.doc_date, d.total_amount AS doc_total, d.paid_amount AS doc_paid
                               FROM payment_allocations a LEFT JOIN docs d ON d.id=a.doc_id
                               WHERE a.payment_id IN (${ids.map(() => '?').join(',')})
                               ORDER BY a.id`).all(...ids);
    for (const a of allocs) {
      if (!allocMap.has(a.payment_id)) allocMap.set(a.payment_id, []);
      allocMap.get(a.payment_id).push({
        doc_id: a.doc_id, sn: a.sn || '', doc_type: a.doc_type || '',
        doc_date: a.doc_date || '', doc_total: round2(a.doc_total || 0),
        doc_paid: round2(a.doc_paid || 0), amount: round2(a.amount)
      });
    }
  }

  const list = rows.map(r => ({
    id: r.id, type: r.type, partner_id: r.partner_id,
    partner_name: names.get(r.partner_id) || '',
    pay_date: r.pay_date, amount: round2(r.amount), method: r.method || '',
    remark: r.remark || '', operator: r.operator || '', operator_no: r.operator_no || '',
    created_at: r.created_at, docs: allocMap.get(r.id) || []
  }));

  return {
    list, page: pageMeta(agg.n, pg),
    sum: round2(agg.s), count: agg.n, partners: agg.pc
  };
});

/* ==================== 操作日志 ==================== */
route('GET', '/api/logs', async (ctx) => {
  ctx.need('log.view');
  const { keyword = '', from = '', to = '' } = ctx.query;
  let sql = ' FROM operation_logs WHERE 1=1';
  const args = [];
  if (keyword) { sql += ' AND (username LIKE ? OR action LIKE ? OR module LIKE ? OR detail LIKE ?)'; args.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`); }
  if (from) { sql += ' AND created_at >= ?'; args.push(from + ' 00:00:00'); }
  if (to) { sql += ' AND created_at <= ?'; args.push(to + ' 23:59:59'); }

  const total = db.prepare('SELECT COUNT(*) AS n' + sql).get(...args).n;
  const pg = clampPage(pageParams(ctx.query), total);
  const list = db.prepare('SELECT *' + sql + ' ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(...args, pg.size, pg.offset);
  return { list, page: pageMeta(total, pg) };
});

/* ==================== 经营趋势（按月销售额与毛利） ==================== */
route('GET', '/api/reports/trend', async (ctx) => {
  ctx.need('report.profit');
  const thisYear = Number(ctx.query.year) || Number(today().slice(0, 4));
  const cmpYear = Number(ctx.query.compare_year) || (thisYear - 1);

  /** 取某年 12 个月的销售额与成本 */
  function yearMonths(y) {
    const rows = db.prepare(`
      SELECT substr(doc_date,1,7) ym,
             COALESCE(SUM(total_amount),0) amount,
             COALESCE(SUM(total_cost),0) cost,
             COUNT(*) cnt
      FROM docs
      WHERE type='OUT' AND status='approved' AND substr(doc_date,1,4)=?
      GROUP BY ym`).all(String(y));
    const map = new Map(rows.map(r => [r.ym, r]));
    return Array.from({ length: 12 }, (_, i) => {
      const ym = `${y}-${String(i + 1).padStart(2, '0')}`;
      const r = map.get(ym) || { amount: 0, cost: 0, cnt: 0 };
      const amount = round2(r.amount);
      const cost = round2(r.cost);
      return {
        month: i + 1, ym, amount, cost,
        profit: round2(amount - cost),
        margin: amount > 0 ? round4((amount - cost) / amount) : 0,
        count: r.cnt
      };
    });
  }

  const cur = yearMonths(thisYear);
  const prev = yearMonths(cmpYear);

  const sumOf = arr => arr.reduce((a, m) => ({
    amount: round2(a.amount + m.amount),
    cost: round2(a.cost + m.cost),
    profit: round2(a.profit + m.profit),
    count: a.count + m.count
  }), { amount: 0, cost: 0, profit: 0, count: 0 });

  const curTotal = sumOf(cur);
  const prevTotal = sumOf(prev);

  const nowMonth = Number(today().slice(5, 7));
  const isCurrentYear = thisYear === Number(today().slice(0, 4));
  const thisMonth = cur[nowMonth - 1] || { amount: 0, profit: 0 };
  const sameMonthLastYear = prev[nowMonth - 1] || { amount: 0, profit: 0 };

  // 年初至今对比（只比到当前月，避免拿整年比半年）
  const ytdCur = sumOf(isCurrentYear ? cur.slice(0, nowMonth) : cur);
  const ytdPrev = sumOf(isCurrentYear ? prev.slice(0, nowMonth) : prev);

  const growth = (a, b) => b > 0 ? round4((a - b) / b) : (a > 0 ? 1 : 0);

  return {
    year: thisYear, compareYear: cmpYear, currentMonth: nowMonth,
    months: cur, compareMonths: prev,
    total: curTotal, compareTotal: prevTotal,
    thisMonth: {
      ym: thisMonth.ym, amount: thisMonth.amount, profit: thisMonth.profit,
      lastYearAmount: sameMonthLastYear.amount,
      lastYearProfit: sameMonthLastYear.profit,
      amountGrowth: growth(thisMonth.amount, sameMonthLastYear.amount),
      profitGrowth: growth(thisMonth.profit, sameMonthLastYear.profit)
    },
    ytd: {
      amount: ytdCur.amount, profit: ytdCur.profit,
      lastYearAmount: ytdPrev.amount, lastYearProfit: ytdPrev.profit,
      amountGrowth: growth(ytdCur.amount, ytdPrev.amount),
      profitGrowth: growth(ytdCur.profit, ytdPrev.profit)
    },
    availableYears: db.prepare(`SELECT DISTINCT substr(doc_date,1,4) y FROM docs
                                WHERE type='OUT' AND status='approved' ORDER BY y DESC`)
      .all().map(r => Number(r.y))
  };
});

/* ==================== 系统设置 ==================== */
route('GET', '/api/settings', async (ctx) => {
  const rows = db.prepare('SELECT * FROM settings').all();
  const obj = {};
  for (const r of rows) {
    // 印章图片是几百 KB 的 base64，单独走 /api/settings/seal，免得每次进页面都拉一遍
    if (r.key === 'seal_image') continue;
    // AI 密钥只在服务端用，任何登录用户都读不到，只告诉设置页「配没配」
    if (r.key === 'ai_key') { obj.ai_key_set = r.value ? '1' : '0'; continue; }
    obj[r.key] = r.value;
  }
  return { settings: obj };
});

/** 电子签章图片：合同预览、打印、导出 PDF 都要用，登录后即可读取 */
route('GET', '/api/settings/seal', async (ctx) => {
  const get = db.prepare('SELECT value FROM settings WHERE key=?');
  return {
    image: get.get('seal_image')?.value || '',
    size_mm: Number(get.get('seal_size_mm')?.value) || 40
  };
});

const SEAL_MAX_BYTES = 300 * 1024; // 原始图片不超过 300KB

route('PUT', '/api/settings', async (ctx) => {
  ctx.need('setting.manage');
  const body = ctx.body || {};

  // 印章图片：只接受 png/jpeg 的 data URI，并限制大小，避免把库撑大
  if ('seal_image' in body) {
    const img = String(body.seal_image || '');
    if (img && !/^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/.test(img)) {
      bad('印章图片格式不正确，请上传 PNG 或 JPG');
    }
    if (img && img.length * 0.75 > SEAL_MAX_BYTES) bad('印章图片太大，请压缩到 300KB 以内');
  }
  if ('seal_size_mm' in body) {
    const n = Number(body.seal_size_mm);
    if (!(n >= 20 && n <= 60)) bad('印章尺寸请填 20～60 毫米之间');
  }

  const up = db.prepare(`INSERT INTO settings(key,value) VALUES (?,?)
                         ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
  for (const [k, v] of Object.entries(body)) {
    // AI 密钥留空表示「不改」，避免设置页每次保存都把已配好的密钥清掉
    if (k === 'ai_key' && String(v).trim() === '') continue;
    up.run(k, String(v));
  }
  logAction(ctx, 'update', 'setting', '修改系统设置');
  return {};
});

/* ==================== 数据备份 ==================== */
/**
 * 备份打包：数据库 + 发票原件。
 * 发票 PDF/XML 存在磁盘（data/files/invoices），只备份 .db 会把发票弄丢，
 * 所以这里统一打成一个 ZIP。没开过票时包里只有 wanlou.db，跟以前一样能用。
 */
route('GET', '/api/backup/download', async (ctx) => {
  ctx.need('backup.manage');
  const fs = require('node:fs');
  const path = require('node:path');
  const { DB_FILE, DATA_DIR } = require('../db');
  const { zipStore } = require('../xlsx');
  if (!fs.existsSync(DB_FILE)) bad('数据库文件不存在');

  const files = [{ name: 'wanlou.db', data: fs.readFileSync(DB_FILE) }];
  const walk = (dir, prefix) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      const rel = prefix + '/' + ent.name;
      if (ent.isDirectory()) walk(abs, rel);
      else files.push({ name: rel, data: fs.readFileSync(abs) });
    }
  };
  walk(path.join(DATA_DIR, 'files', 'invoices'), 'files/invoices');

  const buf = zipStore(files);
  const name = `wanlou-backup-${today()}.zip`;
  ctx.res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Content-Length': buf.length
  });
  ctx.res.end(buf);
  logAction(ctx, 'backup', 'system', `下载数据备份（${files.length} 个文件）`);
  return null;
});

module.exports = {};
