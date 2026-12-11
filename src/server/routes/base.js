'use strict';
const { route, bad, notFound, forbidden, logAction, pageParams, pageMeta, clampPage } = require('../http-framework');
const { db, now } = require('../db');

/* ==================== 客户 ==================== */
route('GET', '/api/customers', async (ctx) => {
  ctx.need('customer.view');
  const { keyword = '', status = '', salesperson_id = '', cust_status = '', intent = '', source = '', follow_stage = '', result = '' } = ctx.query;
  let sql = `FROM customers c LEFT JOIN users u ON u.id = c.salesperson_id WHERE 1=1`;
  const args = [];
  // 销售员只能看自己负责的客户
  if (ctx.user.role === 'sales') { sql += ' AND c.salesperson_id = ?'; args.push(ctx.user.userId); }
  if (salesperson_id) { sql += ' AND c.salesperson_id = ?'; args.push(Number(salesperson_id)); }
  if (keyword) { sql += ' AND (c.name LIKE ? OR c.contact LIKE ? OR c.phone LIKE ? OR c.code LIKE ?)'; args.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`); }
  if (status !== '') { sql += ' AND c.status=?'; args.push(Number(status)); }
  // 客户管理：状态 / 意向度 / 来源 / 跟进进度 / 结果
  if (cust_status) { sql += ' AND c.cust_status=?'; args.push(cust_status); }
  if (intent) { sql += ' AND c.intent=?'; args.push(intent); }
  if (source) { sql += ' AND c.source=?'; args.push(source); }
  if (follow_stage) { sql += ' AND c.follow_stage=?'; args.push(follow_stage); }
  if (result) { sql += ' AND c.result=?'; args.push(result); }
  // 今日待跟进
  if (ctx.query.today_follow === '1') { sql += " AND c.next_follow_at IS NOT NULL AND c.next_follow_at<>'' AND c.next_follow_at<=date('now','+8 hours')"; }

  const total = db.prepare('SELECT COUNT(*) AS n ' + sql).get(...args).n;
  const pg = clampPage(pageParams(ctx.query), total);
  // all=1：单据里的客户下拉框要拿全部，不分页
  const list = ctx.query.all === '1'
    ? db.prepare(`SELECT c.*, u.name AS salesperson_name ` + sql + ' ORDER BY c.id DESC').all(...args)
    : db.prepare(`SELECT c.*, u.name AS salesperson_name ` + sql +
        ' ORDER BY c.id DESC LIMIT ? OFFSET ?').all(...args, pg.size, pg.offset);
  // 应收余额
  const arMap = receivableMap();
  const salespeople = ctx.user.role === 'sales'
    ? []
    : db.prepare("SELECT id,name,employee_no FROM users WHERE role='sales' AND status=1 ORDER BY name").all();
  return {
    list: list.map(c => ({ ...c, receivable: arMap.get(c.id) || 0 })),
    page: ctx.query.all === '1' ? null : pageMeta(total, pg), salespeople
  };
});

/* ---------- 客户跟进记录 ---------- */
route('GET', '/api/customers/:id/follows', async (ctx) => {
  ctx.need('customer.view');
  const id = Number(ctx.params.id);
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(id);
  if (!c) notFound('客户不存在');
  if (ctx.user.role === 'sales' && c.salesperson_id !== ctx.user.userId) forbidden('只能查看自己负责的客户');
  const list = db.prepare(`SELECT f.*, u.name AS user_name FROM customer_follows f
                           LEFT JOIN users u ON u.id=f.created_by
                           WHERE f.customer_id=? ORDER BY f.follow_date DESC, f.id DESC`).all(id);
  return { list, customer: c };
});

route('POST', '/api/customers/:id/follows', async (ctx) => {
  ctx.need('customer.edit');
  const id = Number(ctx.params.id);
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(id);
  if (!c) notFound('客户不存在');
  if (ctx.user.role === 'sales' && c.salesperson_id !== ctx.user.userId) forbidden('只能跟进自己负责的客户');
  const b = ctx.body || {};
  const content = String(b.content || '').trim();
  if (!content) bad('请填写跟进内容');
  const followDate = b.follow_date || now().slice(0, 10);
  db.prepare(`INSERT INTO customer_follows(customer_id,follow_date,stage,intent,result,content,next_date,created_by,created_at)
              VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, followDate, b.stage || '', b.intent || '', b.result || '', content, b.next_date || '',
      ctx.user.userId, now());
  // 客户档案上的当前值同步更新，列表里一眼能看到最新进度
  db.prepare(`UPDATE customers SET
                follow_stage = COALESCE(NULLIF(?,''), follow_stage),
                intent       = COALESCE(NULLIF(?,''), intent),
                result       = COALESCE(NULLIF(?,''), result),
                cust_status  = COALESCE(NULLIF(?,''), cust_status),
                last_follow_at = ?,
                next_follow_at = ?
              WHERE id=?`)
    .run(b.stage || '', b.intent || '', b.result || '', b.cust_status || '', followDate, b.next_date || '', id);
  logAction(ctx, 'follow', 'customer', `跟进客户 ${c.name}：${content.slice(0, 40)}`);
  return { id };
});

route('POST', '/api/customers', async (ctx) => {
  ctx.need('customer.create');
  const { name, contact, phone, address, salesperson_id, level, remark } = ctx.body;
  if (!name) bad('客户名称必填');
  const code = ctx.body.code || nextCode('customers', 'C');
  if (db.prepare('SELECT id FROM customers WHERE name=?').get(name)) bad('客户名称已存在');
  const sp = ctx.user.role === 'sales' ? ctx.user.userId : (salesperson_id || null);
  const r = db.prepare(`INSERT INTO customers(code,name,contact,phone,address,salesperson_id,level,remark,status,created_at,
                        cust_status,intent,source,follow_stage,result,next_follow_at,
                        invoice_title,invoice_tax_no,invoice_addr,invoice_phone,invoice_bank,invoice_account)
                        VALUES (?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?, ?,?,?,?,?,?)`)
    .run(code, name, contact || '', phone || '', address || '', sp, level || 'C', remark || '', now(),
      ctx.body.cust_status || '', ctx.body.intent || '', ctx.body.source || '',
      ctx.body.follow_stage || '', ctx.body.result || '', ctx.body.next_follow_at || '',
      ctx.body.invoice_title || '', ctx.body.invoice_tax_no || '', ctx.body.invoice_addr || '',
      ctx.body.invoice_phone || '', ctx.body.invoice_bank || '', ctx.body.invoice_account || '');
  logAction(ctx, 'create', 'customer', `新增客户 ${name}`);
  return { id: Number(r.lastInsertRowid), code };
});

route('PUT', '/api/customers/:id', async (ctx) => {
  ctx.need('customer.edit');
  const id = Number(ctx.params.id);
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(id);
  if (!c) notFound('客户不存在');
  if (ctx.user.role === 'sales' && c.salesperson_id !== ctx.user.userId) forbidden('只能修改自己负责的客户');
  const b = ctx.body;
  db.prepare(`UPDATE customers SET name=?,contact=?,phone=?,address=?,salesperson_id=?,level=?,remark=?,
              cust_status=?,intent=?,source=?,follow_stage=?,result=?,next_follow_at=?,
              invoice_title=?,invoice_tax_no=?,invoice_addr=?,invoice_phone=?,invoice_bank=?,invoice_account=?
              WHERE id=?`)
    .run(b.name ?? c.name, b.contact ?? c.contact, b.phone ?? c.phone, b.address ?? c.address,
      b.salesperson_id ?? c.salesperson_id, b.level ?? c.level, b.remark ?? c.remark,
      b.cust_status ?? c.cust_status, b.intent ?? c.intent, b.source ?? c.source,
      b.follow_stage ?? c.follow_stage, b.result ?? c.result, b.next_follow_at ?? c.next_follow_at,
      b.invoice_title ?? c.invoice_title, b.invoice_tax_no ?? c.invoice_tax_no,
      b.invoice_addr ?? c.invoice_addr, b.invoice_phone ?? c.invoice_phone,
      b.invoice_bank ?? c.invoice_bank, b.invoice_account ?? c.invoice_account, id);
  logAction(ctx, 'update', 'customer', `编辑客户 ${c.name}`);
  return {};
});

// 删除仅超级管理员
route('DELETE', '/api/customers/:id', async (ctx) => {
  if (ctx.user.role !== 'admin') forbidden('只有超级管理员可以删除客户');
  const id = Number(ctx.params.id);
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(id);
  if (!c) notFound('客户不存在');
  const used = db.prepare('SELECT COUNT(*) n FROM docs WHERE partner_id=? AND type IN (?,?)').get(id, 'OUT', 'SRET').n;
  if (used > 0) bad(`该客户有 ${used} 张单据，不能删除，请改为「停用」`);
  db.prepare('DELETE FROM customers WHERE id=?').run(id);
  logAction(ctx, 'delete', 'customer', `删除客户 ${c.name}`);
  return {};
});

/* ==================== 供应商 ==================== */
route('GET', '/api/suppliers', async (ctx) => {
  ctx.need('supplier.view');
  const { keyword = '', status = '' } = ctx.query;
  let sql = ' FROM suppliers WHERE 1=1';
  const args = [];
  if (keyword) { sql += ' AND (name LIKE ? OR contact LIKE ? OR phone LIKE ? OR code LIKE ?)'; args.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`); }
  if (status !== '') { sql += ' AND status=?'; args.push(Number(status)); }

  const total = db.prepare('SELECT COUNT(*) AS n' + sql).get(...args).n;
  const pg = clampPage(pageParams(ctx.query), total);
  // all=1：单据里的供应商下拉框要拿全部，不分页
  const list = ctx.query.all === '1'
    ? db.prepare('SELECT *' + sql + ' ORDER BY id DESC').all(...args)
    : db.prepare('SELECT *' + sql + ' ORDER BY id DESC LIMIT ? OFFSET ?').all(...args, pg.size, pg.offset);
  const apMap = payableMap();
  return {
    list: list.map(s => ({ ...s, payable: apMap.get(s.id) || 0 })),
    page: ctx.query.all === '1' ? null : pageMeta(total, pg)
  };
});

route('POST', '/api/suppliers', async (ctx) => {
  ctx.need('supplier.create');
  const { name, contact, phone, address, remark } = ctx.body;
  if (!name) bad('供应商名称必填');
  const code = ctx.body.code || nextCode('suppliers', 'S');
  if (db.prepare('SELECT id FROM suppliers WHERE name=?').get(name)) bad('供应商名称已存在');
  const r = db.prepare(`INSERT INTO suppliers(code,name,contact,phone,address,remark,status,created_at)
                        VALUES (?,?,?,?,?,?,1,?)`)
    .run(code, name, contact || '', phone || '', address || '', remark || '', now());
  logAction(ctx, 'create', 'supplier', `新增供应商 ${name}`);
  return { id: Number(r.lastInsertRowid), code };
});

route('PUT', '/api/suppliers/:id', async (ctx) => {
  ctx.need('supplier.edit');
  const id = Number(ctx.params.id);
  const s = db.prepare('SELECT * FROM suppliers WHERE id=?').get(id);
  if (!s) notFound('供应商不存在');
  const b = ctx.body;
  db.prepare('UPDATE suppliers SET name=?,contact=?,phone=?,address=?,remark=? WHERE id=?')
    .run(b.name ?? s.name, b.contact ?? s.contact, b.phone ?? s.phone, b.address ?? s.address, b.remark ?? s.remark, id);
  logAction(ctx, 'update', 'supplier', `编辑供应商 ${s.name}`);
  return {};
});

route('DELETE', '/api/suppliers/:id', async (ctx) => {
  if (ctx.user.role !== 'admin') forbidden('只有超级管理员可以删除供应商');
  const id = Number(ctx.params.id);
  const s = db.prepare('SELECT * FROM suppliers WHERE id=?').get(id);
  if (!s) notFound('供应商不存在');
  const used = db.prepare('SELECT COUNT(*) n FROM docs WHERE partner_id=? AND type IN (?,?)').get(id, 'IN', 'PRET').n;
  if (used > 0) bad(`该供应商有 ${used} 张单据，不能删除，请改为「停用」`);
  db.prepare('DELETE FROM suppliers WHERE id=?').run(id);
  logAction(ctx, 'delete', 'supplier', `删除供应商 ${s.name}`);
  return {};
});

/* ==================== 物料 ==================== */
/**
 * normal = 整进整出（只使用一个单位）
 * master = 整进零出（整单位与零单位换算）；sub_unit=mm 时为胶带分切
 * sub    = 已分切子卷（系统自动生成，不手工新建）
 * waste  = 料头（剩余宽度不足，系统自动标记）
 */
const MATERIAL_TYPES = { normal: '整进整出', master: '整进零出', sub: '已拆分', waste: '余料' };
/** 新建物料时可选的类型（拆分件和余料由系统生成） */
const CREATABLE_TYPES = { normal: '整进整出', master: '整进零出' };
/** 常用单位 */
const COMMON_UNITS = ['个', '只', '套', '台', '件', '箱', '盒', '包', '卷', '支', '米', '千克', '吨', '付', '张', '片'];

route('GET', '/api/materials', async (ctx) => {
  ctx.need('material.view');
  const { keyword = '', type = '', warehouse_id = '', all = '' } = ctx.query;
  let where = ' WHERE 1=1';
  const args = [];
  if (keyword) {
    where += ' AND (name LIKE ? OR model LIKE ? OR code LIKE ? OR spec LIKE ? OR brand LIKE ? OR barcode LIKE ?)';
    args.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }
  if (type) { where += ' AND type=?'; args.push(type); }

  // all=1 时不分页：单据录入的物料下拉框要拿到全部物料
  let rows, page = null;
  if (all === '1') {
    rows = db.prepare('SELECT * FROM materials' + where + ' ORDER BY id DESC').all(...args);
  } else {
    const total = db.prepare('SELECT COUNT(*) AS n FROM materials' + where).get(...args).n;
    const pg = clampPage(pageParams(ctx.query), total);
    rows = db.prepare('SELECT * FROM materials' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(...args, pg.size, pg.offset);
    page = pageMeta(total, pg);
  }

  const showCost = ctx.can('cost.view');
  const list = rows.map(m => {
    const stock = totalStock(m.id, warehouse_id || null);
    const item = {
      ...m, typeName: MATERIAL_TYPES[m.type] || m.type,
      stock_qty: stock.qty,
      roll_count: stock.rolls,
      open_width: stock.openWidth,
      sub_qty: stock.subQty
    };
    if (!showCost) { delete item.cost; }
    return item;
  });
  return { list, page, types: MATERIAL_TYPES, creatableTypes: CREATABLE_TYPES, units: COMMON_UNITS };
});

route('GET', '/api/materials/:id', async (ctx) => {
  ctx.need('material.view');
  const id = Number(ctx.params.id);
  const m = db.prepare('SELECT * FROM materials WHERE id=?').get(id);
  if (!m) notFound('物料不存在');
  const showCost = ctx.can('cost.view');
  return {
    ...m,
    cost: showCost ? m.cost : undefined,
    typeName: MATERIAL_TYPES[m.type] || m.type
  };
});

route('POST', '/api/materials', async (ctx) => {
  ctx.need('material.create');
  const b = ctx.body;
  if (!b.name) bad('物料名称必填');
  if (!b.unit) bad('请选择计量单位');
  const type = b.type || 'normal';
  if (!CREATABLE_TYPES[type]) bad('请选择整进整出或整进零出');
  if (type === 'master') {
    if (!b.sub_unit) bad('整进零出物料必须填写零单位（如卷、米；胶带分切使用 mm）');
    if (!(Number(b.base_width) > 0)) bad(`整进零出物料必须填写 1 ${b.unit} = 多少 ${b.sub_unit}`);
  }
  // 胶带母卷（零单位 mm）按「卷」计，分切出去才按 mm 算宽度；统一口径，避免录成「支」
  if (type === 'master' && b.sub_unit === 'mm') b.unit = '卷';
  const code = b.code || nextCode('materials', 'M');
  if (db.prepare('SELECT id FROM materials WHERE code=?').get(code)) bad('物料编号已存在');
  const r = db.prepare(`INSERT INTO materials(code,name,model,model_edited,brand,spec,unit,sub_unit,type,barcode,base_width,min_waste,cut_fee,parent_id,safety_stock,cost,sale_price,batch_manage,created_by,status,created_at)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`)
    .run(code, b.name, b.model || '', 1, b.brand || '', b.spec || '', b.unit,
      type === 'master' ? b.sub_unit : '', type, b.barcode || '',
      type === 'master' ? Number(b.base_width) : null,
      0, 0,   // 分切费与料头阈值已废弃，固定写 0
      b.parent_id || null, Number(b.safety_stock) || 0,
      0,  // 成本由入库单决定，新建物料时一律为 0
      Number(b.sale_price) || 0,   // 默认售价，报价单自动带出
      b.batch_manage ? 1 : 0, ctx.user.userId, now());
  logAction(ctx, 'create', 'material', `新增物料 ${b.name}`);
  return { id: Number(r.lastInsertRowid), code };
});

route('PUT', '/api/materials/:id', async (ctx) => {
  ctx.need('material.edit');
  const id = Number(ctx.params.id);
  const m = db.prepare('SELECT * FROM materials WHERE id=?').get(id);
  if (!m) notFound('物料不存在');
  const b = ctx.body;
  // 胶带母卷（零单位 mm）的整单位固定为「卷」，老数据里可能存成了支
  if (m.type === 'master' && (b.sub_unit ?? m.sub_unit) === 'mm') b.unit = '卷';
  db.prepare(`UPDATE materials SET name=?,model=?,model_edited=1,brand=?,spec=?,unit=?,sub_unit=?,barcode=?,base_width=?,safety_stock=?,sale_price=?,batch_manage=? WHERE id=?`)
    .run(b.name ?? m.name, b.model ?? m.model ?? '', b.brand ?? m.brand, b.spec ?? m.spec, b.unit ?? m.unit,
      b.sub_unit ?? m.sub_unit, b.barcode ?? m.barcode,
      b.base_width ?? m.base_width,
      b.safety_stock ?? m.safety_stock,
      b.sale_price === undefined ? (Number(m.sale_price) || 0) : (Number(b.sale_price) || 0),
      b.batch_manage ?? m.batch_manage, id);
  logAction(ctx, 'update', 'material', `编辑物料 ${m.name}`);
  return {};
});

route('DELETE', '/api/materials/:id', async (ctx) => {
  if (ctx.user.role !== 'admin') forbidden('只有超级管理员可以删除物料');
  const id = Number(ctx.params.id);
  const m = db.prepare('SELECT * FROM materials WHERE id=?').get(id);
  if (!m) notFound('物料不存在');
  const used = db.prepare('SELECT COUNT(*) n FROM doc_items WHERE material_id=?').get(id).n;
  if (used > 0) bad(`该物料有 ${used} 条单据明细，不能删除，请改为「停用」`);
  db.prepare('DELETE FROM inventory WHERE material_id=?').run(id);
  db.prepare('DELETE FROM rolls WHERE material_id=?').run(id);
  db.prepare('DELETE FROM materials WHERE id=?').run(id);
  logAction(ctx, 'delete', 'material', `删除物料 ${m.name}`);
  return {};
});

/* ==================== 仓库 ==================== */
route('GET', '/api/warehouses', async (ctx) => {
  ctx.need('warehouse.view');
  const list = db.prepare('SELECT * FROM warehouses ORDER BY id').all();
  return { list };
});

route('POST', '/api/warehouses', async (ctx) => {
  ctx.need('warehouse.manage');
  const { name, address, keeper } = ctx.body;
  if (!name) bad('仓库名称必填');
  if (db.prepare('SELECT id FROM warehouses WHERE name=?').get(name)) bad('仓库名称已存在');
  const r = db.prepare('INSERT INTO warehouses(name,address,keeper,status,created_at) VALUES (?,?,?,1,?)')
    .run(name, address || '', keeper || '', now());
  logAction(ctx, 'create', 'warehouse', `新增仓库 ${name}`);
  return { id: Number(r.lastInsertRowid) };
});

route('PUT', '/api/warehouses/:id', async (ctx) => {
  ctx.need('warehouse.manage');
  const id = Number(ctx.params.id);
  const w = db.prepare('SELECT * FROM warehouses WHERE id=?').get(id);
  if (!w) notFound('仓库不存在');
  const b = ctx.body;
  db.prepare('UPDATE warehouses SET name=?,address=?,keeper=?,status=? WHERE id=?')
    .run(b.name ?? w.name, b.address ?? w.address, b.keeper ?? w.keeper,
      b.status !== undefined ? Number(b.status) : w.status, id);
  logAction(ctx, 'update', 'warehouse', `编辑仓库 ${w.name}`);
  return {};
});

route('DELETE', '/api/warehouses/:id', async (ctx) => {
  if (ctx.user.role !== 'admin') forbidden('只有超级管理员可以删除仓库');
  const id = Number(ctx.params.id);
  const w = db.prepare('SELECT * FROM warehouses WHERE id=?').get(id);
  if (!w) notFound('仓库不存在');

  const docCount = db.prepare('SELECT COUNT(*) n FROM docs WHERE warehouse_id=?').get(id).n;
  if (docCount > 0) bad(`该仓库关联了 ${docCount} 张单据，不能删除。可以改为「停用」，停用后不再出现在新建单据的选项里。`);

  const invQty = db.prepare('SELECT COALESCE(SUM(qty),0) s FROM inventory WHERE warehouse_id=?').get(id).s;
  const rollCount = db.prepare("SELECT COUNT(*) n FROM rolls WHERE warehouse_id=? AND status!='used'").get(id).n;
  if (invQty > 0 || rollCount > 0) bad('该仓库还有库存，请先出库或调拨后再删除');

  const whCount = db.prepare('SELECT COUNT(*) n FROM warehouses').get().n;
  if (whCount <= 1) bad('至少要保留一个仓库');

  db.prepare('DELETE FROM inventory WHERE warehouse_id=?').run(id);
  db.prepare('DELETE FROM warehouses WHERE id=?').run(id);
  logAction(ctx, 'delete', 'warehouse', `删除仓库 ${w.name}`);
  return {};
});

/* ==================== 工具函数 ==================== */
function nextCode(table, prefix) {
  // 只认 前缀+纯数字 的编号，手工改过的编号（如 MTEST123）不参与计算
  const rows = db.prepare(`SELECT code FROM ${table} WHERE code LIKE ?`).all(`${prefix}%`);
  let max = 0;
  for (const r of rows) {
    const tail = String(r.code).slice(prefix.length);
    if (!/^\d+$/.test(tail)) continue;
    const num = parseInt(tail, 10);
    if (num > max) max = num;
  }
  return prefix + String(max + 1).padStart(4, '0');
}

function totalStock(materialId, warehouseId) {
  const m = db.prepare('SELECT * FROM materials WHERE id=?').get(materialId);
  if (!m) return { qty: 0, rolls: 0, openWidth: 0, subQty: 0 };
  // 胶带母卷（按 mm 分切）：查 rolls 表
  if (m.type === 'master' && m.sub_unit === 'mm') {
    const rows = warehouseId
      ? db.prepare("SELECT * FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open'").all(materialId, warehouseId)
      : db.prepare("SELECT * FROM rolls WHERE material_id=? AND status='open'").all(materialId);
    return { rolls: rows.length, qty: rows.length, openWidth: rows.reduce((s, r) => s + (r.width_total - r.width_used), 0), subQty: 0 };
  }
  // 箱装母卷或普通物料：查 inventory 表
  const row = warehouseId
    ? db.prepare('SELECT qty,sub_qty FROM inventory WHERE material_id=? AND warehouse_id=?').get(materialId, warehouseId)
    : db.prepare('SELECT SUM(qty) qty, SUM(sub_qty) sub_qty FROM inventory WHERE material_id=?').get(materialId);
  return { qty: row?.qty || 0, rolls: 0, openWidth: 0, subQty: row?.sub_qty || 0 };
}

/** 客户应收余额：出库总额 - 已收款（含退货冲减）
 *  老系统迁来的历史单据（legacy=1）不计入：老系统没有记录收款，
 *  算进去会得到「历史全部未收」的假数字。应收从切换日起算。 */
function receivableMap() {
  const map = new Map();
  // 应收按**含税合计**结算（total_amount + total_tax），客户实际付的是含税金额；
  // total_amount 本身是不含税，用于毛利和报表口径。历史单据仍然排除。
  const outs = db.prepare(`SELECT partner_id, SUM(total_amount + COALESCE(total_tax,0)) s FROM docs
                           WHERE type='OUT' AND status='approved' AND COALESCE(legacy,0)=0 GROUP BY partner_id`).all();
  const rets = db.prepare(`SELECT partner_id, SUM(total_amount + COALESCE(total_tax,0)) s FROM docs
                           WHERE type='SRET' AND status='approved' AND COALESCE(legacy,0)=0 GROUP BY partner_id`).all();
  const pays = db.prepare(`SELECT partner_id, SUM(amount) s FROM payments
                           WHERE type='receive' GROUP BY partner_id`).all();
  const add = (rows, sign) => rows.forEach(r => map.set(r.partner_id, (map.get(r.partner_id) || 0) + sign * (r.s || 0)));
  add(outs, 1); add(rets, -1); add(pays, -1);
  return map;
}

/** 供应商应付余额：入库总额 - 已付款（含采购退货冲减）
 *  同样不计入老系统迁来的历史单据，口径同上。 */
function payableMap() {
  const map = new Map();
  const ins = db.prepare(`SELECT partner_id, SUM(total_amount + COALESCE(total_tax,0)) s FROM docs
                          WHERE type='IN' AND status='approved' AND COALESCE(legacy,0)=0 GROUP BY partner_id`).all();
  const rets = db.prepare(`SELECT partner_id, SUM(total_amount + COALESCE(total_tax,0)) s FROM docs
                           WHERE type='PRET' AND status='approved' AND COALESCE(legacy,0)=0 GROUP BY partner_id`).all();
  const pays = db.prepare(`SELECT partner_id, SUM(amount) s FROM payments
                           WHERE type='pay' GROUP BY partner_id`).all();
  const add = (rows, sign) => rows.forEach(r => map.set(r.partner_id, (map.get(r.partner_id) || 0) + sign * (r.s || 0)));
  add(ins, 1); add(rets, -1); add(pays, -1);
  return map;
}

module.exports = { nextCode, totalStock, receivableMap, payableMap, MATERIAL_TYPES };
