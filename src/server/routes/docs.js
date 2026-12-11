'use strict';
/**
 * 单据模块：入库 / 出库 / 销售退货 / 采购退货
 * 核心：审批通过才动库存，作废原路回滚，移动加权平均成本，胶带分切按宽度扣减
 */
const { route, bad, notFound, forbidden, logAction, pageParams, pageMeta, clampPage } = require('../http-framework');
const { db, now, today } = require('../db');
const { nextCode } = require('./base');
const { userName, userPhone, amountInWords, materialSnapshot, lastPriceHint, docOwnerRole, canAccessDoc } = require('../biz-common');

/* 退货单引用的原单（出库单/入库单）。老库升级时补字段 */
try { db.exec('ALTER TABLE docs ADD COLUMN origin_doc_id INTEGER'); } catch { /* 已存在 */ }
try { db.exec('ALTER TABLE docs ADD COLUMN return_status TEXT'); } catch { /* 已存在 */ }

/* 记录库存影响，便于作废时精确回滚 */
db.exec(`CREATE TABLE IF NOT EXISTS stock_effects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL,
  kind TEXT NOT NULL,          -- inv | roll_create | roll_consume
  material_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  ref_id INTEGER,              -- rolls.id
  qty_delta REAL DEFAULT 0,
  width_delta REAL DEFAULT 0,
  cost REAL DEFAULT 0,
  batch_no TEXT
)`);

const DOC_META = {
  IN:    { name: '入库单',   partner: 'supplier', view: 'inbound.view', create: 'inbound.create', edit: 'inbound.edit', audit: 'inbound.audit', void: 'inbound.void', prefixKey: 'sn_prefix_IN' },
  OUT:   { name: '出库单',   partner: 'customer', view: 'outbound.view', create: 'outbound.create', edit: 'outbound.edit', audit: 'outbound.audit', void: 'outbound.void', prefixKey: 'sn_prefix_OUT' },
  SRET:  { name: '销售退货单', partner: 'customer', view: 'sret.view', create: 'sret.create', edit: 'sret.create', audit: 'sret.audit', void: 'sret.void', prefixKey: 'sn_prefix_SRET' },
  PRET:  { name: '采购退货单', partner: 'supplier', view: 'pret.view', create: 'pret.create', edit: 'pret.create', audit: 'pret.audit', void: 'pret.void', prefixKey: 'sn_prefix_PRET' }
};

const STATUS_NAME = { draft: '草稿', pending: '待审核', approved: '已审核', rejected: '已驳回', void: '已作废' };

function setting(key, def = '') {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return r ? r.value : def;
}

/* ---------------- 单号 ---------------- */
/**
 * 单号里的日期用「单据日期」，不是开单当天。
 * 补录历史单据时（比如现在补 2025 年 1 月的单），单号要跟单据日期一致，
 * 否则单号写着 20261030、单据日期是 2025-01-05，对账时对不上。
 */
function makeSn(type, salespersonId, docDate) {
  const meta = DOC_META[type];
  const day = String(docDate || today()).slice(0, 10).replace(/-/g, '');
  let prefix;
  if (type === 'OUT') {
    const employeeNo = String(db.prepare('SELECT employee_no FROM users WHERE id=?').get(salespersonId)?.employee_no || '').trim();
    if (!employeeNo) bad('所选销售人员尚未分配工号，请先在员工管理中补充工号');
    prefix = `CK${employeeNo}${day}`;
  } else {
    prefix = `${setting(meta.prefixKey, 'SN')}${day}`;
  }
  const row = db.prepare('SELECT sn FROM docs WHERE type=? AND substr(sn,1,?)=? ORDER BY id DESC LIMIT 1')
    .get(type, prefix.length, prefix);
  let n = 1;
  if (row) {
    const tail = String(row.sn).slice(prefix.length);
    const parsed = parseInt(tail, 10);
    if (!isNaN(parsed)) n = parsed + 1;
  }
  return `${prefix}${String(n).padStart(4, '0')}`;
}

/* ---------------- 库存基础操作 ---------------- */
function invGet(materialId, warehouseId) {
  const r = db.prepare('SELECT qty FROM inventory WHERE material_id=? AND warehouse_id=?').get(materialId, warehouseId);
  return r ? r.qty : 0;
}
function invSet(materialId, warehouseId, qty) {
  db.prepare(`INSERT INTO inventory(material_id,warehouse_id,qty) VALUES (?,?,?)
              ON CONFLICT(material_id,warehouse_id) DO UPDATE SET qty=excluded.qty`)
    .run(materialId, warehouseId, qty);
}
function adjustPackStock(materialId, warehouseId, delta, mat) {
  const current = db.prepare('SELECT qty,sub_qty FROM inventory WHERE material_id=? AND warehouse_id=?')
    .get(materialId, warehouseId) || { qty: 0, sub_qty: 0 };
  const perPack = Number(mat.base_width) || 1;
  const before = roundSubQty((current.qty || 0) * perPack + (current.sub_qty || 0), mat);
  const after = roundSubQty(before + delta, mat);
  if (after < -1e-7) throw new Error(`${mat.name} 库存不足`);
  const parts = splitPackStock(after, perPack, mat);
  db.prepare(`INSERT INTO inventory(material_id,warehouse_id,qty,sub_qty) VALUES (?,?,?,?)
              ON CONFLICT(material_id,warehouse_id) DO UPDATE SET qty=excluded.qty,sub_qty=excluded.sub_qty`)
    .run(materialId, warehouseId, parts.whole, parts.loose);
  return { before, after, whole: parts.whole, loose: parts.loose, perPack };
}
function writeLog({ materialId, warehouseId, docType, docSn, delta, before, after, cost, amount, remark, operatorId }) {
  db.prepare(`INSERT INTO inventory_logs(material_id,warehouse_id,doc_type,doc_sn,qty_change,qty_before,qty_after,cost,amount,remark,operator_id,created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(materialId, warehouseId, docType, docSn, delta, before, after, cost || 0, amount || 0, remark || '', operatorId || null, now());
}

/** 普通物料/子卷入出库：改 inventory，并按移动加权更新成本 */
function moveInventory({ materialId, warehouseId, delta, cost, docType, docSn, operatorId, remark }) {
  const mat = db.prepare('SELECT * FROM materials WHERE id=?').get(materialId);
  const before = invGet(materialId, warehouseId);
  const after = before + delta;
  if (after < -1e-9) bad(`${mat.name} 库存不足，当前可用 ${fmt(before)}`);

  invSet(materialId, warehouseId, round3(after));

  // 移动加权平均：仅在入库时重算
  if (delta > 0 && cost > 0) {
    const totalAmount = before * (mat.cost || 0) + delta * cost;
    const newCost = after > 0 ? totalAmount / after : cost;
    db.prepare('UPDATE materials SET cost=? WHERE id=?').run(round4(newCost), materialId);
  }

  writeLog({
    materialId, warehouseId, docType, docSn, delta, before, after,
    cost: cost || mat.cost, amount: Math.abs(delta) * (cost || mat.cost || 0),
    remark, operatorId
  });
  db.prepare(`INSERT INTO stock_effects(doc_id,kind,material_id,warehouse_id,qty_delta,cost)
              VALUES (?,?,?,?,?,?)`)
    .run(docSn.__docId || 0, 'inv', materialId, warehouseId, delta, cost || mat.cost || 0);
}

/** 母卷：入库生成物理卷 */
function createRolls({ docId, materialId, warehouseId, count, unitCost, batchNo }) {
  const mat = db.prepare('SELECT * FROM materials WHERE id=?').get(materialId);
  if (!mat.base_width) bad(`${mat.name} 未设置母卷宽度`);
  const ins = db.prepare(`INSERT INTO rolls(material_id,warehouse_id,batch_no,width_total,width_used,cost,status,created_at)
                          VALUES (?,?,?,?,0,?,'open',?)`);
  for (let i = 0; i < count; i++) {
    const r = ins.run(materialId, warehouseId, batchNo || '', mat.base_width, unitCost, now());
    db.prepare('INSERT INTO stock_effects(doc_id,kind,material_id,warehouse_id,ref_id,width_delta,cost,batch_no) VALUES (?,?,?,?,?,?,?,?)')
      .run(docId, 'roll_create', materialId, warehouseId, Number(r.lastInsertRowid), mat.base_width, unitCost, batchNo || '');
  }
  // 母卷成本按加权平均记录
  const openRolls = db.prepare("SELECT * FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open'").all(materialId, warehouseId);
  const totalCost = openRolls.reduce((s, r) => s + r.cost, 0);
  db.prepare('UPDATE materials SET cost=? WHERE id=?')
    .run(round4(openRolls.length ? totalCost / openRolls.length : unitCost), materialId);

  writeLog({
    materialId, warehouseId, docType: 'IN', docSn: '', delta: count, before: openRolls.length - count,
    after: openRolls.length, cost: unitCost, amount: count * unitCost, remark: '母卷入库', operatorId: null
  });
}

/** 母卷：按宽度分切消耗（FIFO），返回消耗总成本 */
function consumeRollWidth({ docId, materialId, warehouseId, needWidth, operatorId, docSn }) {
  let remain = needWidth;
  let totalCost = 0;
  const openBefore = db.prepare("SELECT COUNT(*) c FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open'")
    .get(materialId, warehouseId).c;
  let closed = 0; // 本次分切把几卷切完了
  const rolls = db.prepare("SELECT * FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open' ORDER BY id")
    .all(materialId, warehouseId);
  for (const roll of rolls) {
    if (remain <= 1e-9) break;
    const avail = roll.width_total - roll.width_used;
    if (avail <= 1e-9) continue;
    const take = Math.min(avail, remain);
    const newUsed = roll.width_used + take;
    const leftover = roll.width_total - newUsed;
    const minWaste = db.prepare('SELECT min_waste FROM materials WHERE id=?').get(materialId)?.min_waste ?? 10;
    const status = leftover <= 1e-9 ? 'used' : (leftover < minWaste ? 'waste' : 'open');
    if (status !== 'open') closed += 1;
    db.prepare('UPDATE rolls SET width_used=?, status=? WHERE id=?').run(round3(newUsed), status, roll.id);
    totalCost += (take / roll.width_total) * roll.cost;
    db.prepare('INSERT INTO stock_effects(doc_id,kind,material_id,warehouse_id,ref_id,width_delta,cost) VALUES (?,?,?,?,?,?,?)')
      .run(docId, 'roll_consume', materialId, warehouseId, roll.id, -take, (take / roll.width_total) * roll.cost);
    remain -= take;
  }
  if (remain > 1e-6) bad('母卷可用宽度不足');

  // 分切只是消耗宽度，不把整卷拿走：卷数只有当某卷被切完（变成 used / 料头）时才减 1。
  // 以前按「切走的宽度占总宽的比例」记成 -0.083 卷，单位是卷却带小数，
  // 既看不懂，也让按流水汇总的卷数和实际在库对不上。
  writeLog({
    materialId, warehouseId, docType: 'OUT', docSn,
    delta: -closed,
    before: openBefore, after: openBefore - closed,
    cost: closed ? round4(totalCost / closed) : 0, amount: round2(totalCost),
    remark: `分切占用 ${round3(needWidth)}mm${closed ? `，切完 ${closed} 卷` : '，卷数不变'}`,
    operatorId
  });
  return totalCost;
}

/** 母卷：整卷出库。silent=true 时不单独写流水，由调用方汇总写一条 */
function consumeWholeRoll({ docId, materialId, warehouseId, operatorId, docSn, silent }) {
  const roll = db.prepare("SELECT * FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open' ORDER BY id LIMIT 1")
    .get(materialId, warehouseId);
  if (!roll) bad('没有可用的整卷母卷');
  db.prepare("UPDATE rolls SET width_used=width_total, status='used' WHERE id=?").run(roll.id);
  db.prepare('INSERT INTO stock_effects(doc_id,kind,material_id,warehouse_id,ref_id,width_delta,cost) VALUES (?,?,?,?,?,?,?)')
    .run(docId, 'roll_consume', materialId, warehouseId, roll.id, -(roll.width_total - roll.width_used), roll.cost);
  if (!silent) writeLog({
    materialId, warehouseId, docType: 'OUT', docSn, delta: -1,
    before: 1, after: 0, cost: roll.cost, amount: roll.cost, remark: '整卷母卷出库', operatorId
  });
  return roll.cost;
}

/** 找或建同规格子卷物料 */
function ensureSubMaterial(masterId, width, unitCost, createdBy) {
  const master = db.prepare('SELECT * FROM materials WHERE id=?').get(masterId);
  const spec = `${width}mm`;
  let sub = db.prepare('SELECT * FROM materials WHERE parent_id=? AND spec=?').get(masterId, spec);
  if (sub) {
    if (unitCost > 0) db.prepare('UPDATE materials SET cost=? WHERE id=?').run(round4(unitCost), sub.id);
    return sub;
  }
  const code = nextCode('materials', 'M');
  const r = db.prepare(`INSERT INTO materials(code,name,brand,spec,unit,type,base_width,min_waste,cut_fee,parent_id,safety_stock,cost,created_by,status,created_at)
                        VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?,1,?)`)
    .run(code, master.name, master.brand || '', spec, '卷', 'sub', null, 10,
      master.cut_fee || 0, masterId, round4(unitCost || 0), createdBy || null, now());
  return db.prepare('SELECT * FROM materials WHERE id=?').get(Number(r.lastInsertRowid));
}

/* ---------------- 计算单据合计 ---------------- */
function calcDoc(docId) {
  const items = db.prepare('SELECT * FROM doc_items WHERE doc_id=?').all(docId);
  let amount = 0, cost = 0, tax = 0;
  for (const it of items) {
    amount += Number(it.amount) || 0;
    cost += Number(it.cost_amount) || 0;
    tax += Number(it.amount_tax) || 0;
  }
  db.prepare('UPDATE docs SET total_amount=?, total_cost=?, total_tax=? WHERE id=?')
    .run(round2(amount), round2(cost), round2(tax), docId);
  return { amount, cost, tax };
}

/* ---------------- 保存单据（草稿/提交） ---------------- */
/** 老系统迁来的历史单据是只读档案。
 *  期初库存已经把历史的出入库算进去了，这些单据如果再走一遍审核/作废，
 *  库存和成本会被重复计算，所以一律拦在接口层。 */
function assertWritable(doc) {
  if (Number(doc.legacy) === 1) {
    bad('这是老系统迁移的历史单据，只能查看不能修改；如需调整请新建单据');
  }
}

function saveDoc(ctx, docId, type, submit) {
  const meta = DOC_META[type];
  ctx.need(submit ? meta.create : meta.edit);
  const b = ctx.body;
  if (docId) {
    const old = db.prepare('SELECT * FROM docs WHERE id=?').get(docId);
    if (old) assertWritable(old);
  }

  // 兼容 customer_id / supplier_id
  if (!b.partner_id) {
    if (meta.partner === 'customer' && b.customer_id) b.partner_id = b.customer_id;
    if (meta.partner === 'supplier' && b.supplier_id) b.partner_id = b.supplier_id;
  }

  if (!b.warehouse_id) bad('请选择仓库');
  if (!b.partner_id) bad(`请选择${meta.partner === 'customer' ? '客户' : '供应商'}`);
  if (!Array.isArray(b.items) || b.items.length === 0) bad('至少添加一行明细');

  const warehouse = db.prepare('SELECT * FROM warehouses WHERE id=?').get(b.warehouse_id);
  if (!warehouse) bad('仓库不存在');

  // 退货必须引用原单行价格。按物料 id 关联会在同一张采购单包含同物料多批次时串价。
  let originItems = null;
  let originDoc = null;
  if (type === 'PRET' || type === 'SRET') {
    const expectedOriginType = type === 'PRET' ? 'IN' : 'OUT';
    originDoc = b.origin_doc_id
      ? db.prepare('SELECT * FROM docs WHERE id=?').get(b.origin_doc_id)
      : null;
    if (!originDoc || originDoc.type !== expectedOriginType || originDoc.status !== 'approved') {
      bad('退货单必须引用已审核的原单');
    }
    if (Number(originDoc.partner_id) !== Number(b.partner_id) || Number(originDoc.warehouse_id) !== Number(b.warehouse_id)) {
      bad('退货单的往来单位和仓库必须与原单一致');
    }
    originItems = db.prepare('SELECT * FROM doc_items WHERE doc_id=?').all(originDoc.id);
  }

  let doc;
  if (docId) {
    doc = db.prepare('SELECT * FROM docs WHERE id=?').get(docId);
    if (!doc || doc.type !== type) notFound('单据不存在');
    if (!['draft', 'rejected'].includes(doc.status)) bad('只有草稿或已驳回的单据可以修改');
    if (!canAccessDoc(ctx, doc)) forbidden('只能修改自己的单据');
  }

  const docDate = b.doc_date || today();
  const requestedByOriginItem = new Map();

  // 含税口径：老系统开单时要先选「含税 / 不含税」再填税率，单面显示的就是所填口径。
  // 这里按同样规则落库：total_amount 永远是不含税（成本/毛利/报表的口径），
  // 税额单独存 total_tax，含税合计 = 两者相加，前端按 tax_mode 决定哪个当主金额显示。
  // 退货单强制继承原单口径，否则同一批货会出现「含税退、不含税买」的对不上账。
  let taxMode = b.tax_mode === 'incl' ? 'incl' : 'excl';
  let taxRate = Number(b.tax_rate);
  if (!Number.isFinite(taxRate) || taxRate < 0) taxRate = Number(setting('tax_rate', '13')) || 0;
  taxRate = Math.min(100, round2(taxRate));
  if (type === 'PRET' || type === 'SRET') {
    if (originDoc) {
      taxMode = originDoc.tax_mode === 'incl' ? 'incl' : 'excl';
      taxRate = Number(originDoc.tax_rate) || 0;
    }
  }
  const taxFactor = 1 + taxRate / 100;

  // 取得用户可读的成本：只有有 cost.view 权限才接受前端传来的成本，否则由系统算
  const itemsPrepared = b.items.map(it => {
    const mat = db.prepare('SELECT * FROM materials WHERE id=?').get(it.material_id);
    if (!mat) bad('物料不存在');
    let originItem = null;
    if (originItems) {
      const candidates = originItems.filter(row => Number(row.material_id) === Number(mat.id));
      originItem = it.origin_item_id
        ? candidates.find(row => Number(row.id) === Number(it.origin_item_id))
        : candidates.length === 1 ? candidates[0] : null;
      if (!originItem) {
        bad(candidates.length > 1
          ? `${mat.name} 在原单有多行，请重新查询原单后选择对应批次退货`
          : `${mat.name} 不在所引用的原单中`);
      }
    }
    const isPackSplit = mat.type === 'master' && mat.sub_unit && mat.sub_unit !== 'mm';
    const perPack = Number(mat.base_width) || 1;
    let qty = Number(it.qty) || 0;
    let qtyWhole = null, qtySub = null;
    if (isPackSplit) {
      const hasUnitParts = it.qty_whole !== undefined || it.qty_sub !== undefined;
      if (hasUnitParts) {
        qtyWhole = Number(it.qty_whole) || 0;
        qtySub = Number(it.qty_sub) || 0;
        if (qtyWhole < 0 || (type !== 'IN' && !Number.isInteger(qtyWhole))) {
          bad(`${mat.name} 整单位数量必须是非负${type === 'IN' ? '数' : '整数'}`);
        }
        if (qtySub < 0) bad(`${mat.name} 零单位数量不能为负`);
        const step = mat.sub_unit === '米' ? 0.1 : 1;
        if (Math.abs(qtySub / step - Math.round(qtySub / step)) > 1e-6) {
          bad(`${mat.name} 的 ${mat.sub_unit} 数量最小按 ${step} 递增`);
        }
        qty = roundSubQty(qtyWhole * perPack + qtySub, mat);
      } else if (type === 'IN') {
        // 兼容旧接口：旧入库单的 qty 表示整单位数量。
        qtyWhole = qty;
        qtySub = 0;
        qty = roundSubQty(qty * perPack, mat);
      } else {
        // 兼容旧接口：出库、退货的 qty 按零单位记录。
        qty = roundSubQty(qty, mat);
        const parts = splitPackStock(qty, perPack, mat);
        qtyWhole = parts.whole;
        qtySub = parts.loose;
      }
    }
    if (qty <= 0) bad(`${mat.name} 数量必须大于 0`);
    if (originItem) {
      const sourceQty = isPackSplit && originDoc.type === 'IN' && originItem.qty_whole == null
        ? Number(originItem.qty) * perPack : Number(originItem.qty);
      const legacyUnambiguous = originItems.filter(row => Number(row.material_id) === Number(mat.id)).length === 1;
      const prior = db.prepare(`SELECT COALESCE(SUM(ri.qty),0) q
                                FROM docs rd JOIN doc_items ri ON ri.doc_id=rd.id
                                WHERE rd.type=? AND rd.origin_doc_id=? AND rd.status IN ('pending','approved')
                                  AND rd.id<>COALESCE(?, -1)
                                  AND (ri.origin_item_id=? OR (ri.origin_item_id IS NULL AND ?=1 AND ri.material_id=?))`)
        .get(type, originDoc.id, docId || null, originItem.id, legacyUnambiguous ? 1 : 0, mat.id).q;
      const sameSourceInRequest = requestedByOriginItem.get(originItem.id) || 0;
      if (prior + sameSourceInRequest + qty > sourceQty + 1e-9) {
        bad(`${mat.name} 本行来源数量 ${round3(sourceQty)}，已退 ${round3(prior + sameSourceInRequest)}，最多还可退 ${round3(Math.max(0, sourceQty - prior - sameSourceInRequest))}`);
      }
      requestedByOriginItem.set(originItem.id, sameSourceInRequest + qty);
    }
    // 退货按原单行价格，且按原单的计价格式取（含税单取含税价），避免两种口径混用
    const entryPrice = Number(originItem
      ? (taxMode === 'incl' ? (originItem.price_tax || originItem.price) : originItem.price)
      : it.price) || 0;
    if (entryPrice < 0) bad('单价不能为负');
    const isPurchasePrice = type === 'IN' || type === 'PRET';
    // 入库若录了拆散数量，整件与散件全部按最小单位单价；只有整件数量时按整单位单价。
    const priceBasis = (type === 'IN' || type === 'PRET') && isPackSplit
      ? (type === 'PRET'
        ? (it.price_basis === 'sub' || it.price_basis === 'pack'
          ? it.price_basis : originItem?.price_basis === 'sub' ? 'sub' : 'pack')
        : (it.price_basis === 'sub' || it.price_basis === 'pack'
          ? it.price_basis : qtySub > 0 ? 'sub' : 'pack'))
      : '';
    const subUnitPurchasePrice = priceBasis === 'sub';
    // 录入口径下的金额（整箱按整单位计价时，金额 = 箱数 × 箱价）
    const amountEntered = round2(isPackSplit && isPurchasePrice && !subUnitPurchasePrice
      ? (qty / perPack) * entryPrice
      : qty * entryPrice);
    // 落库统一拆成「不含税单价 / 不含税金额 / 税额」三件，前端要哪个口径都能还原
    let price, amount, amountTax;
    if (taxMode === 'incl') {
      price = round4(entryPrice / taxFactor);
      amount = round2(amountEntered / taxFactor);
      amountTax = round2(amountEntered - amount);   // 含税金额 - 不含税金额，保证两者相加不差分
    } else {
      price = round4(entryPrice);
      amount = amountEntered;
      amountTax = round2(amount * taxRate / 100);
    }
    const priceTax = taxMode === 'incl' ? round4(entryPrice) : round4(price * taxFactor);
    let costPrice = Number(mat.cost) || 0;
    let costAmount = round2(costPrice * qty);
    let cutWidth = null, cutQty = null;

    if (type === 'OUT' && mat.type === 'master' && mat.sub_unit === 'mm') {
      cutWidth = Number(it.cut_width) || 0;
      cutQty = qty; // 数量即卷数
      if (cutWidth > 0) {
        if (cutWidth > mat.base_width) bad(`${mat.name} 切取宽度不能大于母卷宽度 ${mat.base_width}mm`);
        // 成本 = 按宽度比例分摊母卷成本 + 分切费
        const share = cutWidth / mat.base_width;
        costPrice = round4(costPrice * share + (mat.cut_fee || 0));
        costAmount = round2(costPrice * qty * 1);
      } else {
        costPrice = Number(mat.cost) || 0;
        costAmount = round2(costPrice * qty);
      }
    } else if (isPackSplit) {
      // 整进零出物料的平均成本按零单位记录。
      costPrice = Number(mat.cost) || 0;
      costAmount = round2(costPrice * qty);
    }
    // 上面的通用物料成本初始化不能覆盖退货来源行的成本/采购价格快照。
    if (originItem && type === 'PRET') {
      // 采购退货的财务金额按原采购行价格，不能按退货时的移动平均价重算。
      costPrice = priceBasis === 'sub' && isPackSplit
        ? price
        : (isPackSplit ? price / (Number(mat.base_width) || 1) : price);
      costAmount = amount;
    } else if (originItem && type === 'SRET') {
      // 销售退货收入按原销售价冲回，库存成本取原出库行成本快照。
      costPrice = Number(originItem.cost_price) || Number(mat.cost) || 0;
      costAmount = Number(originItem.cost_amount) > 0
        ? round2(Number(originItem.cost_amount) * qty / (Number(originItem.qty) || qty))
        : round2(costPrice * qty);
    }
    return {
      material_id: mat.id, qty, price, amount,
      tax_rate: taxRate, price_tax: priceTax, amount_tax: amountTax,
      qty_whole: qtyWhole, qty_sub: qtySub, price_basis: priceBasis,
      origin_item_id: originItem?.id || null,
      cost_price: costPrice, cost_amount: costAmount,
      cut_width: cutWidth, cut_qty: cutQty,
      batch_no: it.batch_no || '', remark: it.remark || ''
    };
  });

  const status = submit ? 'pending' : 'draft';
  // 写库和库存校验放在一个事务里：校验不过要整单回滚，
  // 否则被拒绝的单据会留在「待审核」里继续占用库存。
  db.exec('BEGIN');
  try {
    const id = writeDocAndCheck(ctx, docId, type, submit, b, meta, docDate, status, itemsPrepared,
      { mode: taxMode, rate: taxRate });
    db.exec('COMMIT');
    return { id };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function writeDocAndCheck(ctx, docId, type, submit, b, meta, docDate, status, itemsPrepared, tax) {
  const taxMode = tax?.mode || 'excl';
  const taxRate = Number(tax?.rate) || 0;
  let id = docId;

  if (!id) {
    const sn = makeSn(type, b.salesperson_id || ctx.user.userId, docDate);
    const r = db.prepare(`INSERT INTO docs(type,sn,doc_date,partner_id,warehouse_id,contract_sn,salesperson_id,status,
        total_amount,total_cost,total_tax,tax_mode,tax_rate,invoice_status,carrier,receiver,receiver_phone,receiver_addr,remark,source_doc_id,
        origin_doc_id,source,created_by,created_at,submitted_at)
        VALUES (?,?,?,?,?,?,?,?,0,0,0,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(type, sn, docDate, b.partner_id, b.warehouse_id, b.contract_sn || '',
        b.salesperson_id || ctx.user.userId, status,
        taxMode, taxRate,
        Number(b.invoice_status) || 0, b.carrier || '', b.receiver || '',
        b.receiver_phone || '', b.receiver_addr || '', b.remark || '',
        b.source_doc_id || null, b.origin_doc_id || null, b.source || '',
        ctx.user.userId, now(), submit ? now() : null);
    id = Number(r.lastInsertRowid);
  } else {
    db.prepare(`UPDATE docs SET doc_date=?,partner_id=?,warehouse_id=?,contract_sn=?,salesperson_id=?,status=?,
                tax_mode=?,tax_rate=?,
                invoice_status=?,carrier=?,receiver=?,receiver_phone=?,receiver_addr=?,remark=?,source_doc_id=?,
                origin_doc_id=?,source=?,submitted_at=?,audit_reason=NULL WHERE id=?`)
      .run(docDate, b.partner_id, b.warehouse_id, b.contract_sn || '', b.salesperson_id || ctx.user.userId,
        status, taxMode, taxRate,
        Number(b.invoice_status) || 0, b.carrier || '', b.receiver || '',
        b.receiver_phone || '', b.receiver_addr || '', b.remark || '',
        b.source_doc_id || null, b.origin_doc_id || null, b.source || '', submit ? now() : null, id);
    db.prepare('DELETE FROM doc_items WHERE doc_id=?').run(id);
  }

  const insItem = db.prepare(`INSERT INTO doc_items(doc_id,material_id,qty,price,amount,cost_price,cost_amount,cut_width,cut_qty,batch_no,remark,qty_whole,qty_sub,price_basis,origin_item_id,tax_rate,price_tax,amount_tax)
                              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const it of itemsPrepared) {
    insItem.run(id, it.material_id, it.qty, it.price, it.amount, it.cost_price, it.cost_amount,
      it.cut_width, it.cut_qty, it.batch_no, it.remark, it.qty_whole, it.qty_sub, it.price_basis, it.origin_item_id,
      it.tax_rate, it.price_tax, it.amount_tax);
  }
  calcDoc(id);

  if (submit) {
    // 提交审批时就校验库存，不要等到审核才报不足
    const savedItems = db.prepare('SELECT * FROM doc_items WHERE doc_id=?').all(id);
    checkStockEnough(type, b.warehouse_id, savedItems, id);

    const needApproval = setting('need_approval', '1') === '1';
    if (!needApproval) {
      approveDoc(ctx, id, true); // 外层 saveDoc 已开事务
    }
  }

  logAction(ctx, docId ? 'update' : 'create', type.toLowerCase(),
    `${meta.name} ${db.prepare('SELECT sn FROM docs WHERE id=?').get(id).sn}`);
  return id;
}

/**
 * 校验库存是否够扣。提交审批和审核通过两处都调用，避免「提交时不报、审核才报」。
 * excludeDocId：校验自己时要排除自己已占用的量（编辑场景）
 */
function checkStockEnough(type, warehouseId, items, excludeDocId) {
  if (!['OUT', 'PRET'].includes(type)) return;

  // 其他待审核单据已占用的量，防止两张单重复占同一批库存
  // 历史迁移单据要排除：它们只是归档，不写库存流水、也不会被审核放行，
  // 算成「占用」会让开单时一直提示被这些单据占着，实际库存却没人减。
  const pendingHold = new Map();
  const holdRows = db.prepare(`
    SELECT di.material_id, d.sn, d.type, di.cut_width, SUM(di.qty) q
    FROM docs d JOIN doc_items di ON di.doc_id = d.id
    WHERE d.status='pending' AND d.warehouse_id=? AND d.type IN ('OUT','PRET')
      AND COALESCE(d.legacy,0)=0
      ${excludeDocId ? 'AND d.id != ?' : ''}
    GROUP BY di.material_id, d.id, di.cut_width`).all(
    ...(excludeDocId ? [warehouseId, excludeDocId] : [warehouseId]));
  for (const r of holdRows) {
    const cur = pendingHold.get(r.material_id) || { qty: 0, width: 0, docs: [] };
    if (r.cut_width > 0) cur.width += r.cut_width * r.q;
    else cur.qty += r.q;
    cur.docs.push({ sn: r.sn, type: r.type, qty: r.q, cutWidth: r.cut_width });
    pendingHold.set(r.material_id, cur);
  }

  const holdSources = (hold, unit) => hold.docs.length
    ? `；占用单据：${hold.docs.map(d => {
      const kind = d.type === 'PRET' ? '采购退货' : '出库';
      const amount = d.cutWidth > 0
        ? `${round3(d.qty)} 件×${round3(d.cutWidth)}mm`
        : `${round3(d.qty)} ${unit || ''}`.trim();
      return `${d.sn}（${kind} ${amount}）`;
    }).join('、')}`
    : '';

  // 同一张单里同一物料可能分成多行，必须先按物料合并本单需求，再跟库存比。
  // 数量为 0 的行不占库存，直接跳过，也不计入「N 行合计」的行数。
  const needByMaterial = new Map();
  for (const it of items) {
    const q = Number(it.qty) || 0;
    if (q <= 0) continue;
    const key = Number(it.material_id);
    let agg = needByMaterial.get(key);
    if (!agg) {
      agg = { materialId: key, rows: 0, qty: 0, cutWidth: 0, wholeQty: 0, cutRows: [] };
      needByMaterial.set(key, agg);
    }
    const cw = Number(it.cut_width) || 0;
    agg.rows += 1;
    agg.qty += q;
    if (cw > 0) {
      agg.cutWidth += cw * q;
      agg.cutRows.push({ cutWidth: cw, qty: q });
    } else {
      agg.wholeQty += q;
    }
  }

  for (const agg of needByMaterial.values()) {
    const mat = db.prepare('SELECT * FROM materials WHERE id=?').get(agg.materialId);
    if (!mat) bad('物料不存在');
    const hold = pendingHold.get(agg.materialId) || { qty: 0, width: 0, docs: [] };
    const rowNote = agg.rows > 1 ? `（本单 ${agg.rows} 行合计）` : '';

    if (mat.type === 'master' && mat.sub_unit === 'mm') {
      const openRolls = db.prepare("SELECT * FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open' ORDER BY id")
        .all(agg.materialId, warehouseId);
      for (const row of agg.cutRows) {
        if (mat.base_width && row.cutWidth > mat.base_width) {
          bad(`${mat.name} 分切宽度 ${row.cutWidth}mm 超过整${mat.unit}宽度 ${mat.base_width}mm`);
        }
      }
      // 整卷出库和分切都按 rolls 的 id 顺序取卷，所以被整卷占掉的卷不能再算进可分切宽度
      const wholeNeed = Math.round(agg.wholeQty);
      const holdWhole = Math.round(hold.qty);
      if (wholeNeed > 0) {
        const availRolls = openRolls.length - holdWhole;
        if (wholeNeed > availRolls) {
          const holdNote = holdWhole > 0 ? `（其中 ${holdWhole} ${mat.unit}被其他待审核单据占用${holdSources(hold, mat.unit)}）` : '';
          bad(`${mat.name} 可用整${mat.unit} ${Math.max(0, availRolls)} ${mat.unit}${holdNote}，本次需要 ${wholeNeed} ${mat.unit}${rowNote}`);
        }
      }
      if (agg.cutWidth > 0) {
        // 跳过被其他待审核单据和本单整卷行占用的卷，再减去其他单据已分切的宽度
        const availRaw = openRolls.slice(holdWhole + wholeNeed)
          .reduce((s, r) => s + (r.width_total - r.width_used), 0);
        const avail = availRaw - hold.width;
        if (agg.cutWidth > avail + 1e-6) {
          const holdNote = (hold.width > 0 || holdWhole > 0)
            ? `（其中 ${holdWhole} ${mat.unit}整${mat.unit} + ${round3(hold.width)}mm 被其他待审核单据占用${holdSources(hold, 'mm')}）` : '';
          const wholeNote = wholeNeed > 0 ? `（本单另有 ${wholeNeed} ${mat.unit}整${mat.unit}出库）` : '';
          bad(`${mat.name} 可用宽度 ${round3(Math.max(0, avail))}mm${holdNote}${wholeNote}，本次需要 ${round3(agg.cutWidth)}mm${rowNote}，不足`);
        }
      }
    } else if (mat.type === 'master' && mat.sub_unit) {
      const inv = db.prepare('SELECT qty, sub_qty FROM inventory WHERE material_id=? AND warehouse_id=?')
        .get(agg.materialId, warehouseId) || { qty: 0, sub_qty: 0 };
      const perBox = mat.base_width || 1;
      const needLoose = roundSubQty(agg.qty, mat);
      const availTotal = roundSubQty((inv.qty || 0) * perBox + (inv.sub_qty || 0) - hold.qty, mat);
      if (needLoose > availTotal + 1e-9) {
        const holdNote = hold.qty > 0 ? `（其中 ${hold.qty} ${mat.sub_unit} 被其他待审核单据占用${holdSources(hold, mat.sub_unit)}）` : '';
        bad(`${mat.name} 可用 ${inv.qty} ${mat.unit} + ${inv.sub_qty} ${mat.sub_unit}（共 ${availTotal} ${mat.sub_unit}）${holdNote}，本次需要 ${needLoose} ${mat.sub_unit}${rowNote}，不足`);
      }
    } else {
      const avail = invGet(agg.materialId, warehouseId) - hold.qty;
      if (agg.qty > avail + 1e-9) {
        const holdNote = hold.qty > 0 ? `（其中 ${round3(hold.qty)} 被其他待审核单据占用${holdSources(hold, mat.unit)}）` : '';
        bad(`${mat.name} 可用库存 ${round3(Math.max(0, avail))} ${mat.unit || ''}${holdNote}，本次需要 ${round3(agg.qty)}${rowNote}，不足`);
      }
    }
  }
}

/* ---------------- 审批通过：执行库存变动 ----------------
 * 库存变动是逐行执行的，中途某一行扣不动就必须整单回滚，
 * 否则前面几行已经扣掉的库存会凭空消失（单据还停在待审核或被驳回，库存却少了）。
 * saveDoc 在「无需审批」时会调用本函数，那时外层已经开了事务，用 inTx 标记避免嵌套。
 */
function approveDoc(ctx, docId, inTx) {
  if (inTx) return approveDocInner(ctx, docId);
  db.exec('BEGIN');
  try {
    const r = approveDocInner(ctx, docId);
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function approveDocInner(ctx, docId) {
  const doc = db.prepare('SELECT * FROM docs WHERE id=?').get(docId);
  if (!doc) notFound('单据不存在');
  assertWritable(doc);
  if (doc.status !== 'pending') bad('只有待审核的单据可以审核');
  if (ctx.user.role !== 'admin' && ctx.user.role !== 'manager') forbidden('只有主管或超级管理员可以审核');

  const items = db.prepare('SELECT * FROM doc_items WHERE doc_id=?').all(docId);

  // 先做库存可行性校验
  checkStockEnough(doc.type, doc.warehouse_id, items, docId);

  let totalCost = 0;

  for (const it of items) {
    const mat = db.prepare('SELECT * FROM materials WHERE id=?').get(it.material_id);
    const tag = { docId, material_id: it.material_id, warehouse_id: doc.warehouse_id };
    // 记录 effect 时用 doc_id 关联
    const pushEffect = (kind, refId, qtyDelta, widthDelta, cost) => {
      db.prepare(`INSERT INTO stock_effects(doc_id,kind,material_id,warehouse_id,ref_id,qty_delta,width_delta,cost,batch_no)
                  VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(docId, kind, it.material_id, doc.warehouse_id, refId || null, qtyDelta || 0, widthDelta || 0, cost || 0, it.batch_no || '');
    };

    if (doc.type === 'IN') {
      // 模式 A：胶带母卷（按宽度 mm 分切），每卷建一条 rolls 记录
      if (mat.type === 'master' && mat.sub_unit === 'mm') {
        const unitCost = it.qty > 0 ? it.amount / it.qty : 0;
        for (let i = 0; i < Math.round(it.qty); i++) {
          const r = db.prepare(`INSERT INTO rolls(material_id,warehouse_id,batch_no,width_total,width_used,cost,status,created_at)
                                VALUES (?,?,?,?,0,?,'open',?)`)
            .run(it.material_id, doc.warehouse_id, it.batch_no || '', mat.base_width, unitCost, now());
          pushEffect('roll_create', Number(r.lastInsertRowid), 0, mat.base_width, unitCost);
        }
        const openRolls = db.prepare("SELECT * FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open'").all(it.material_id, doc.warehouse_id);
        const avg = openRolls.reduce((s, r) => s + r.cost, 0) / (openRolls.length || 1);
        db.prepare('UPDATE materials SET cost=? WHERE id=?').run(round4(avg), it.material_id);
        writeLog({ materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'IN', docSn: doc.sn,
          delta: it.qty, before: openRolls.length - it.qty, after: openRolls.length,
          cost: unitCost, amount: it.amount, remark: '母卷入库', operatorId: ctx.user.userId });
        totalCost += it.amount;
      }
      // 模式 B：整进零出，按零单位累计库存，展示时拆为整单位 + 零单位
      else if (mat.type === 'master' && mat.sub_unit) {
        const perPack = Number(mat.base_width) || 1;
        const moveQty = it.qty_whole == null
          ? roundSubQty(it.qty * perPack, mat) // 兼容升级前已提交的整单位入库单
          : roundSubQty(it.qty, mat);
        const stock = adjustPackStock(it.material_id, doc.warehouse_id, moveQty, mat);
        const newCost = stock.after > 0
          ? (stock.before * (mat.cost || 0) + it.amount) / stock.after
          : it.amount / Math.max(moveQty, 1e-9);
        db.prepare('UPDATE materials SET cost=? WHERE id=?').run(round4(newCost), it.material_id);
        writeLog({
          materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'IN', docSn: doc.sn,
          delta: moveQty, before: stock.before, after: stock.after,
          cost: round4(it.amount / moveQty), amount: it.amount,
          remark: `入库 ${stock.whole} ${mat.unit} + ${stock.loose} ${mat.sub_unit}`, operatorId: ctx.user.userId
        });
        pushEffect('subqty', null, moveQty, 0, round4(it.amount / Math.max(moveQty, 1e-9)));
        totalCost += it.amount;
      }
      // 普通物料
      else {
        const before = invGet(it.material_id, doc.warehouse_id);
        const after = before + it.qty;
        invSet(it.material_id, doc.warehouse_id, round3(after));
        const newCost = after > 0 ? (before * (mat.cost || 0) + it.amount) / after : (it.amount / it.qty);
        db.prepare('UPDATE materials SET cost=? WHERE id=?').run(round4(newCost), it.material_id);
        writeLog({ materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'IN', docSn: doc.sn,
          delta: it.qty, before, after, cost: it.price, amount: it.amount, remark: '', operatorId: ctx.user.userId });
        pushEffect('inv', null, it.qty, 0, it.price);
        totalCost += it.amount;
      }
      // 入库明细的成本快照 = 本行采购价（入库单新建时物料成本还是 0，
      // 不在这里回填的话，入库单明细的成本列永远是 0，导出 Excel 也带 0 出去）
      db.prepare('UPDATE doc_items SET cost_price=?, cost_amount=? WHERE id=?')
        .run(round4(it.qty > 0 ? it.amount / it.qty : 0), round2(it.amount), it.id);
    }

    else if (doc.type === 'OUT') {
      // 模式 A：胶带母卷（按宽度 mm 分切）
      if (mat.type === 'master' && mat.sub_unit === 'mm') {
        if (it.cut_width > 0) {
          const need = it.cut_width * it.qty;
          const cost = consumeRollWidth({
            docId, materialId: it.material_id, warehouseId: doc.warehouse_id,
            needWidth: need, operatorId: ctx.user.userId, docSn: doc.sn
          });
          ensureSubMaterial(it.material_id, it.cut_width, it.cost_price, ctx.user.userId);
          totalCost += cost;
        } else {
          // 整卷出库：逐个消耗，但只写一条汇总流水
          const n = Math.round(it.qty);
          const beforeRolls = db.prepare("SELECT COUNT(*) c FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open'")
            .get(it.material_id, doc.warehouse_id).c;
          let cost = 0;
          for (let i = 0; i < n; i++) {
            cost += consumeWholeRoll({ silent: true,
              docId, materialId: it.material_id, warehouseId: doc.warehouse_id,
              operatorId: ctx.user.userId, docSn: doc.sn
            });
          }
          writeLog({
            materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'OUT', docSn: doc.sn,
            delta: -n, before: beforeRolls, after: beforeRolls - n,
            cost: n ? round4(cost / n) : 0, amount: round2(cost),
            remark: `整${mat.unit}母卷出库 ${n} ${mat.unit}`, operatorId: ctx.user.userId
          });
          totalCost += cost;
        }
      }
      // 模式 B：按零单位出库，优先消耗已拆包装
      else if (mat.type === 'master' && mat.sub_unit) {
        const needLoose = roundSubQty(it.qty, mat);
        const stock = adjustPackStock(it.material_id, doc.warehouse_id, -needLoose, mat);
        const unitCost = Number(mat.cost) || 0;
        const cost = round2(unitCost * needLoose);
        writeLog({
          materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'OUT', docSn: doc.sn,
          delta: -needLoose, before: stock.before, after: stock.after,
          cost: unitCost, amount: cost, remark: `拆箱出库 ${needLoose} ${mat.sub_unit}`, operatorId: ctx.user.userId
        });
        db.prepare('UPDATE doc_items SET cost_price=?,cost_amount=? WHERE id=?')
          .run(unitCost, cost, it.id);
        pushEffect('subqty', null, -needLoose, 0, unitCost);
        totalCost += cost;
      }
      // 普通物料
      else {
        const before = invGet(it.material_id, doc.warehouse_id);
        const after = before - it.qty;
        invSet(it.material_id, doc.warehouse_id, round3(after));
        const cost = (mat.cost || 0) * it.qty;
        writeLog({ materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'OUT', docSn: doc.sn,
          delta: -it.qty, before, after, cost: mat.cost, amount: cost, remark: '', operatorId: ctx.user.userId });
        db.prepare('UPDATE doc_items SET cost_price=?,cost_amount=? WHERE id=?')
          .run(Number(mat.cost) || 0, round2(cost), it.id);
        pushEffect('inv', null, -it.qty, 0, mat.cost || 0);
        totalCost += cost;
      }
    }

    else if (doc.type === 'SRET') { // 客户退货：库存增加
      // 模式 A：胶带母卷，退整卷
      if (mat.type === 'master' && mat.sub_unit === 'mm') {
        for (let i = 0; i < Math.round(it.qty); i++) {
          const r = db.prepare(`INSERT INTO rolls(material_id,warehouse_id,batch_no,width_total,width_used,cost,status,created_at)
                                VALUES (?,?,?,?,0,?,'open',?)`)
            .run(it.material_id, doc.warehouse_id, it.batch_no || '', mat.base_width, it.cost_price, now());
          pushEffect('roll_create', Number(r.lastInsertRowid), 0, mat.base_width, it.cost_price);
        }
        totalCost += it.cost_amount;
      }
      // 模式 B：退回零单位，增加散装数量
      else if (mat.type === 'master' && mat.sub_unit) {
        const stock = adjustPackStock(it.material_id, doc.warehouse_id, it.qty, mat);
        const unitCost = Number(it.cost_price) || Number(mat.cost) || 0;
        const cost = Number(it.cost_amount) || round2(unitCost * it.qty);
        const newCost = stock.after > 0
          ? (stock.before * (Number(mat.cost) || 0) + cost) / stock.after
          : unitCost;
        db.prepare('UPDATE materials SET cost=? WHERE id=?').run(round4(newCost), it.material_id);
        writeLog({
          materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'SRET', docSn: doc.sn,
          delta: it.qty, before: stock.before, after: stock.after,
          cost: unitCost, amount: cost, remark: `客户退货 ${it.qty} ${mat.sub_unit}`, operatorId: ctx.user.userId
        });
        pushEffect('subqty', null, it.qty, 0, unitCost);
        totalCost += cost;
      }
      // 普通物料
      else {
        const before = invGet(it.material_id, doc.warehouse_id);
        const after = before + it.qty;
        invSet(it.material_id, doc.warehouse_id, round3(after));
        const returnCost = Number(it.cost_amount) || round2((Number(it.cost_price) || Number(mat.cost) || 0) * it.qty);
        const newCost = after > 0 ? (before * (mat.cost || 0) + returnCost) / after : (it.cost_price || mat.cost);
        db.prepare('UPDATE materials SET cost=? WHERE id=?').run(round4(newCost), it.material_id);
        writeLog({ materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'SRET', docSn: doc.sn,
          delta: it.qty, before, after, cost: it.cost_price, amount: returnCost, remark: '客户退货入库', operatorId: ctx.user.userId });
        pushEffect('inv', null, it.qty, 0, it.cost_price);
        totalCost += returnCost;
      }
    }

    else if (doc.type === 'PRET') { // 退回供应商：库存减少
      // 模式 A：胶带母卷，退整卷
      if (mat.type === 'master' && mat.sub_unit === 'mm') {
        const n = Math.round(it.qty);
        const beforeRolls = db.prepare("SELECT COUNT(*) c FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open'")
          .get(it.material_id, doc.warehouse_id).c;
        for (let i = 0; i < n; i++) {
          consumeWholeRoll({ silent: true, docId, materialId: it.material_id, warehouseId: doc.warehouse_id,
            operatorId: ctx.user.userId, docSn: doc.sn });
        }
        writeLog({
          materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'PRET', docSn: doc.sn,
          delta: -n, before: beforeRolls, after: beforeRolls - n,
          cost: n ? round4(it.amount / n) : 0, amount: it.amount,
          remark: `退回供应商 ${n} ${mat.unit}`, operatorId: ctx.user.userId
        });
        totalCost += it.amount;
      }
      // 模式 B：按零单位退回供应商，优先扣除散装数量
      else if (mat.type === 'master' && mat.sub_unit) {
        const needLoose = roundSubQty(it.qty, mat);
        const stock = adjustPackStock(it.material_id, doc.warehouse_id, -needLoose, mat);
        const unitCost = Number(it.cost_price) || Number(mat.cost) || 0;
        const cost = Number(it.amount) || round2(unitCost * needLoose);
        const newCost = stock.after > 0
          ? (stock.before * (Number(mat.cost) || 0) - cost) / stock.after
          : 0;
        db.prepare('UPDATE materials SET cost=? WHERE id=?').run(round4(Math.max(0, newCost)), it.material_id);
        writeLog({
          materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'PRET', docSn: doc.sn,
          delta: -needLoose, before: stock.before, after: stock.after,
          cost: unitCost, amount: cost, remark: `退回供应商 ${needLoose} ${mat.sub_unit}`, operatorId: ctx.user.userId
        });
        pushEffect('subqty', null, -needLoose, 0, unitCost);
        totalCost += cost;
      }
      // 普通物料
      else {
        const before = invGet(it.material_id, doc.warehouse_id);
        const after = before - it.qty;
        invSet(it.material_id, doc.warehouse_id, round3(after));
        const returnCost = Number(it.amount) || round2((Number(it.cost_price) || Number(mat.cost) || 0) * it.qty);
        const newCost = after > 0
          ? (before * (Number(mat.cost) || 0) - returnCost) / after
          : 0;
        db.prepare('UPDATE materials SET cost=? WHERE id=?').run(round4(Math.max(0, newCost)), it.material_id);
        writeLog({ materialId: it.material_id, warehouseId: doc.warehouse_id, docType: 'PRET', docSn: doc.sn,
          delta: -it.qty, before, after, cost: it.cost_price, amount: returnCost,
          remark: '退回供应商', operatorId: ctx.user.userId });
        pushEffect('inv', null, -it.qty, 0, it.cost_price);
        totalCost += returnCost;
      }
    }
  }

  db.prepare(`UPDATE docs SET status='approved', audited_by=?, audited_at=?, total_cost=? WHERE id=?`)
    .run(ctx.user.userId, now(), round2(totalCost), docId);
  calcDoc(docId);

  // 退货单审核通过后，回写原单的退货状态（部分退货 / 全部退货）
  if ((doc.type === 'SRET' || doc.type === 'PRET') && doc.origin_doc_id) {
    syncOriginReturnStatus(doc.origin_doc_id, doc.type);
  }

  logAction(ctx, 'approve', doc.type.toLowerCase(), `审核通过 ${doc.sn}`);
}

/**
 * 把一张单据已产生的库存变动按 stock_effects 原样退回。
 * 作废已审核单据用它；驳回时发现残留变动（历史脏数据）也用它。
 * 退完清掉 effects，避免同一笔被回滚两次。
 */
function revertStockEffects(ctx, doc, remark) {
  const effects = db.prepare('SELECT * FROM stock_effects WHERE doc_id=?').all(doc.id);
  // 母卷回滚要按物料汇总，回滚完再补一条 VOID 流水：
  // 否则宽度退回去了、卷数也变回 open，流水里却没有对应的 +1，
  // 按流水汇总的卷数就会比实际在库少。
  const rollGroups = new Map();
  for (const e of effects) {
    if (e.kind === 'inv') {
      const before = invGet(e.material_id, e.warehouse_id);
      const after = before - e.qty_delta;
      invSet(e.material_id, e.warehouse_id, round3(after));
      writeLog({ materialId: e.material_id, warehouseId: e.warehouse_id, docType: 'VOID', docSn: doc.sn,
        delta: -e.qty_delta, before, after, cost: e.cost, amount: Math.abs(e.qty_delta) * (e.cost || 0),
        remark, operatorId: ctx.user.userId });
    } else if (e.kind === 'subqty') {
      const mat = db.prepare('SELECT * FROM materials WHERE id=?').get(e.material_id);
      const stock = adjustPackStock(e.material_id, e.warehouse_id, -e.qty_delta, mat);
      writeLog({ materialId: e.material_id, warehouseId: e.warehouse_id, docType: 'VOID', docSn: doc.sn,
        delta: -e.qty_delta, before: stock.before, after: stock.after, cost: e.cost,
        amount: Math.abs(e.qty_delta) * (e.cost || 0), remark, operatorId: ctx.user.userId });
    } else if (e.kind === 'roll_create') {
      db.prepare('DELETE FROM rolls WHERE id=?').run(e.ref_id);
    } else if (e.kind === 'roll_consume') {
      const roll = db.prepare('SELECT * FROM rolls WHERE id=?').get(e.ref_id);
      if (roll) {
        const newUsed = Math.max(0, roll.width_used + e.width_delta); // width_delta 是负值
        const leftover = roll.width_total - newUsed;
        const status = leftover >= (db.prepare('SELECT min_waste FROM materials WHERE id=?').get(e.material_id)?.min_waste ?? 10)
          ? 'open' : (leftover <= 1e-9 ? 'used' : 'waste');
        db.prepare('UPDATE rolls SET width_used=?, status=? WHERE id=?').run(round3(newUsed), status, roll.id);
        const gk = `${e.material_id}|${e.warehouse_id}`;
        const g = rollGroups.get(gk) || { materialId: e.material_id, warehouseId: e.warehouse_id, cost: 0 };
        g.cost += Number(e.cost) || 0;
        rollGroups.set(gk, g);
      }
    }
  }
  // 母卷：按原出库流水的卷数变动反向补一条，保证流水合计 = 在库卷数
  for (const g of rollGroups.values()) {
    const orig = db.prepare(`SELECT COALESCE(SUM(qty_change),0) d, COUNT(*) n FROM inventory_logs
                             WHERE doc_sn=? AND material_id=? AND warehouse_id=? AND doc_type='OUT'`)
      .get(doc.sn, g.materialId, g.warehouseId);
    if (!orig.n) continue;
    const before = db.prepare("SELECT COUNT(*) c FROM rolls WHERE material_id=? AND warehouse_id=? AND status='open'")
      .get(g.materialId, g.warehouseId).c;
    const delta = -Number(orig.d);
    writeLog({
      materialId: g.materialId, warehouseId: g.warehouseId, docType: 'VOID', docSn: doc.sn,
      delta, before, after: before + delta,
      cost: round4(g.cost), amount: round2(g.cost),
      remark: `${remark}（母卷卷数回滚${delta ? ` ${delta > 0 ? '+' : ''}${round3(delta)} 卷` : '，卷数不变'}）`,
      operatorId: ctx.user.userId
    });
  }
  db.prepare('DELETE FROM stock_effects WHERE doc_id=?').run(doc.id);
}

/** 根据已退数量，标记原单为部分退货或全部退货 */
function syncOriginReturnStatus(originId, retType) {
  const origin = db.prepare('SELECT * FROM docs WHERE id=?').get(originId);
  if (!origin) return;
  const originItems = db.prepare('SELECT material_id, SUM(qty) q FROM doc_items WHERE doc_id=? GROUP BY material_id').all(originId);
  const retRows = db.prepare(`SELECT ri.material_id, COALESCE(SUM(ri.qty),0) q
                              FROM docs rd JOIN doc_items ri ON ri.doc_id=rd.id
                              WHERE rd.type=? AND rd.origin_doc_id=? AND rd.status='approved'
                              GROUP BY ri.material_id`).all(retType, originId);
  const retMap = new Map(retRows.map(r => [r.material_id, r.q]));

  let anyReturned = false, allReturned = originItems.length > 0;
  for (const it of originItems) {
    const r = retMap.get(it.material_id) || 0;
    if (r > 0) anyReturned = true;
    if (r + 1e-9 < it.q) allReturned = false;
  }
  const st = allReturned ? 'full' : (anyReturned ? 'partial' : null);
  db.prepare('UPDATE docs SET return_status=? WHERE id=?').run(st, originId);
}

/* ---------------- 作废：回滚库存 ---------------- */
function voidDoc(ctx, docId) {
  if (ctx.user.role !== 'admin') forbidden('只有超级管理员可以作废单据');
  const doc = db.prepare('SELECT * FROM docs WHERE id=?').get(docId);
  if (!doc) notFound('单据不存在');
  assertWritable(doc);
  if (doc.status === 'void') bad('单据已作废');
  if (doc.status !== 'approved') {
    db.prepare("UPDATE docs SET status='void', void_reason=? WHERE id=?").run(ctx.body.reason || '', docId);
    logAction(ctx, 'void', doc.type.toLowerCase(), `作废未审核单据 ${doc.sn}`);
    return {};
  }

  // 回滚也要整体成功或整体不动，中途失败不能留半截库存
  db.exec('BEGIN');
  try {
    revertStockEffects(ctx, doc, '单据作废回滚');
    db.prepare("UPDATE docs SET status='void', void_reason=? WHERE id=?")
      .run(ctx.body.reason || '', docId);

    // 作废退货单后，原单的退货状态要跟着回退
    if ((doc.type === 'SRET' || doc.type === 'PRET') && doc.origin_doc_id) {
      syncOriginReturnStatus(doc.origin_doc_id, doc.type);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }

  logAction(ctx, 'void', doc.type.toLowerCase(), `作废单据 ${doc.sn}，库存已回滚`);
  return {};
}

/* ---------------- 路由 ---------------- */

/**
 * 单据筛选条件。
 * 列表页和批量导出共用这一份——两边各拼一遍迟早走样，导出的单据集合
 * 跟页面上看到的对不上，对账时最难查。
 *
 * @param {string} type  OUT / IN / SRET / PRET
 * @param {object} q     与列表页同名的一组筛选参数（ctx.query 或前端传的 filter）
 * @param {object} user  当前用户，用于数据隔离
 * @returns {{ where: string, args: any[] }}
 */
function buildDocWhere(type, q, user) {
  const { keyword = '', status = '', from = '', to = '', supplier = '', contract = '', model = '',
    customer = '', product = '', brand = '', material_keyword = '', salesperson = '', source = '' } = q || {};
  let where = ' WHERE d.type = ?';
  const args = [type];
  // 数据隔离：销售员只看客户侧自己的单，采购员只看供应商侧自己的单。
  if (user.role === 'sales') { where += ' AND (d.created_by = ? OR d.salesperson_id = ?)'; args.push(user.userId, user.userId); }
  if (user.role === docOwnerRole(type)) { where += ' AND d.created_by = ?'; args.push(user.userId); }
  if (keyword) { where += ' AND (d.sn LIKE ? OR d.contract_sn LIKE ?)'; args.push(`%${keyword}%`, `%${keyword}%`); }
  if (contract) { where += ' AND d.contract_sn LIKE ?'; args.push(`%${contract}%`); }
  if (type === 'IN' && supplier) { where += ' AND EXISTS (SELECT 1 FROM suppliers sf WHERE sf.id=d.partner_id AND sf.name LIKE ?)'; args.push(`%${supplier}%`); }
  if (type === 'IN' && model) {
    where += ' AND EXISTS (SELECT 1 FROM doc_items fi JOIN materials fm ON fm.id=fi.material_id WHERE fi.doc_id=d.id AND (fm.model LIKE ? OR (fm.model_edited=0 AND fm.spec LIKE ?)))';
    args.push(`%${model}%`, `%${model}%`);
  }
  if (type === 'OUT') {
    if (customer) { where += ' AND EXISTS (SELECT 1 FROM customers cf WHERE cf.id=d.partner_id AND cf.name LIKE ?)'; args.push(`%${customer}%`); }
    if (product) { where += ' AND EXISTS (SELECT 1 FROM doc_items pf JOIN materials pm ON pm.id=pf.material_id WHERE pf.doc_id=d.id AND pm.name LIKE ?)'; args.push(`%${product}%`); }
    if (brand) { where += ' AND EXISTS (SELECT 1 FROM doc_items bf JOIN materials bm ON bm.id=bf.material_id WHERE bf.doc_id=d.id AND bm.brand LIKE ?)'; args.push(`%${brand}%`); }
    if (material_keyword) {
      where += ' AND EXISTS (SELECT 1 FROM doc_items kf JOIN materials km ON km.id=kf.material_id WHERE kf.doc_id=d.id AND (km.name LIKE ? OR km.code LIKE ? OR km.model LIKE ? OR km.spec LIKE ? OR km.brand LIKE ? OR km.barcode LIKE ?))';
      args.push(...Array(6).fill(`%${material_keyword}%`));
    }
    if (salesperson) { where += ' AND EXISTS (SELECT 1 FROM users sf WHERE sf.id=d.salesperson_id AND (sf.name LIKE ? OR sf.employee_no LIKE ?))'; args.push(`%${salesperson}%`, `%${salesperson}%`); }
    // 客户来源筛选（淘宝 / 拼多多 / 京东 / 抖音 / 转介绍 / 手动填写）
    if (source) { where += ' AND d.source = ?'; args.push(source); }
  }
  if (status) {
    where += ' AND d.status = ?';
    args.push(status);
  } else {
    // 默认只显示非作废状态的单据(草稿、待审核、已审核、已驳回),需要看作废的单据时手动筛选
    where += " AND d.status != 'void'";
  }
  if (from) { where += ' AND d.doc_date >= ?'; args.push(from); }
  if (to) { where += ' AND d.doc_date <= ?'; args.push(to); }
  return { where, args };
}

function listRoute(type) {
  route('GET', `/api/docs/${type.toLowerCase()}`, async (ctx) => {
    const meta = DOC_META[type];
    ctx.need(meta.view);
    // 条件单独拼：列表要联表取名称，合计/计数不用联表，两者参数不能混用
    const { where, args: wArgs } = buildDocWhere(type, ctx.query, ctx.user);

    // 合计与总条数要按全部筛选结果算，不受当前页影响
    const agg = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(d.total_amount),0) AS amt FROM docs d' + where)
      .get(...wArgs);

    // 出库单列表要显示开票流转状态：取这张单最近一次开票申请
    const invCols = type === 'OUT'
      ? `, (SELECT ir.status FROM invoice_requests ir WHERE ir.doc_id = d.id ORDER BY ir.id DESC LIMIT 1) AS inv_req,
           (SELECT ir.id FROM invoice_requests ir WHERE ir.doc_id = d.id ORDER BY ir.id DESC LIMIT 1) AS inv_req_id`
      : '';
    const sql = `SELECT d.*,
                 CASE WHEN ? = 'customer' THEN c.name ELSE s.name END AS partner_name,
                 u.name AS creator_name, a.name AS auditor_name,
                 sp.name AS salesperson_name, sp.employee_no AS salesperson_employee_no${invCols}
               FROM docs d
               LEFT JOIN customers c ON ? = 'customer' AND c.id = d.partner_id
               LEFT JOIN suppliers s ON ? = 'supplier' AND s.id = d.partner_id
               LEFT JOIN users u ON u.id = d.created_by
               LEFT JOIN users sp ON sp.id = d.salesperson_id
               LEFT JOIN users a ON a.id = d.audited_by` + where + ' ORDER BY d.id DESC LIMIT ? OFFSET ?';

    const pg = clampPage(pageParams(ctx.query), agg.n);
    const rows = db.prepare(sql).all(meta.partner, meta.partner, meta.partner, ...wArgs, pg.size, pg.offset);

    // 入库单和采购退货单：进货价就是成本，不显示成本列；出库单才显示成本与毛利
    const showCost = ctx.can('cost.view') && type !== 'IN' && type !== 'PRET';
    const list = rows.map(r => {
      const o = { ...r, statusName: STATUS_NAME[r.status] };
      if (!showCost) { delete o.total_cost; }
      return o;
    });
    return {
      list, totalAmount: round2(agg.amt), statusNames: STATUS_NAME,
      page: pageMeta(agg.n, pg)
    };
  });
}

function createRoute(type) {
  const meta = DOC_META[type];
  route('POST', `/api/docs/${type.toLowerCase()}`, async (ctx) => {
    return saveDoc(ctx, null, type, ctx.body.submit !== false);
  });
}

function updateRoute(type) {
  route('PUT', `/api/docs/${type.toLowerCase()}/:id`, async (ctx) => {
    return saveDoc(ctx, Number(ctx.params.id), type, ctx.body.submit !== false);
  });
}

function detailRoute(type) {
  route('GET', `/api/docs/${type.toLowerCase()}/:id`, async (ctx) => {
    const meta = DOC_META[type];
    ctx.need(meta.view);
    const id = Number(ctx.params.id);
    const doc = db.prepare('SELECT * FROM docs WHERE id=? AND type=?').get(id, type);
    if (!doc) notFound('单据不存在');
    if (!canAccessDoc(ctx, doc, { allowSalesperson: true })) {
      forbidden('只能查看自己的单据');
    }
    const partnerTable = meta.partner === 'customer' ? 'customers' : 'suppliers';
    const partner = db.prepare(`SELECT * FROM ${partnerTable} WHERE id=?`).get(doc.partner_id);
    const items = db.prepare('SELECT i.*, m.name AS material_name, m.code AS material_code, m.brand AS material_brand, m.model AS material_model, m.model_edited AS material_model_edited, m.spec AS material_spec, m.unit, m.type AS material_type, m.sub_unit, m.base_width FROM doc_items i LEFT JOIN materials m ON m.id=i.material_id WHERE i.doc_id=?').all(id);
    const creator = db.prepare('SELECT name FROM users WHERE id=?').get(doc.created_by);
    const auditor = doc.audited_by ? db.prepare('SELECT name FROM users WHERE id=?').get(doc.audited_by) : null;
    const warehouse = db.prepare('SELECT name FROM warehouses WHERE id=?').get(doc.warehouse_id);

    // 入库单和采购退货单：进货价就是成本，不显示成本列；出库单才显示成本与毛利
    const showCost = ctx.can('cost.view') && type !== 'IN' && type !== 'PRET';
    const out = {
      ...doc,
      statusName: STATUS_NAME[doc.status],
      partner, items,
      creator_name: creator?.name || '',
      auditor_name: auditor?.name || '',
      warehouse_name: warehouse?.name || ''
    };
    if (!showCost) { delete out.total_cost; out.items = out.items.map(i => { const c = { ...i }; delete c.cost_price; delete c.cost_amount; return c; }); }
    // 出库单：带上最近一次开票申请，详情弹窗据此决定显示「申请开票」还是「查看开票」
    if (type === 'OUT') {
      const ir = db.prepare(`SELECT id, sn, status, invoice_type, invoice_no, invoice_date, amount_total,
          reject_reason, applied_at, applicant_name FROM invoice_requests WHERE doc_id=? ORDER BY id DESC LIMIT 1`).get(id);
      out.invoice = ir || null;
      out.invoice_files = ir
        ? db.prepare('SELECT id, kind, filename, size FROM invoice_files WHERE request_id=? ORDER BY id').all(ir.id)
        : [];
    }
    return out;
  });
}

for (const t of Object.keys(DOC_META)) {
  listRoute(t); createRoute(t); updateRoute(t); detailRoute(t);
}

/* ---------- 提交审核 ---------- */
route('POST', '/api/docs/:id/submit', async (ctx) => {
  const id = Number(ctx.params.id);
  const doc = db.prepare('SELECT * FROM docs WHERE id=?').get(id);
  if (!doc) notFound('单据不存在');
  assertWritable(doc);
  if (!['draft', 'rejected'].includes(doc.status)) bad('当前状态不能提交');
  const meta = DOC_META[doc.type];
  ctx.need(meta.create);
  if (!canAccessDoc(ctx, doc)) forbidden('只能提交自己的单据');

  // 草稿走这个接口提交时同样要校验库存，不能只在新建/编辑页面校验
  const items = db.prepare('SELECT * FROM doc_items WHERE doc_id=?').all(id);
  checkStockEnough(doc.type, doc.warehouse_id, items, id);

  db.prepare("UPDATE docs SET status='pending', submitted_at=? WHERE id=?").run(now(), id);
  logAction(ctx, 'submit', doc.type.toLowerCase(), `提交审核 ${doc.sn}`);
  return {};
});

/* ---------- 审核通过 ---------- */
route('POST', '/api/docs/:id/approve', async (ctx) => {
  approveDoc(ctx, Number(ctx.params.id));
  return {};
});

/* ---------- 驳回 ---------- */
route('POST', '/api/docs/:id/reject', async (ctx) => {
  const id = Number(ctx.params.id);
  const doc = db.prepare('SELECT * FROM docs WHERE id=?').get(id);
  if (!doc) notFound('单据不存在');
  assertWritable(doc);
  if (doc.status !== 'pending') bad('只有待审核的单据可以驳回');
  if (ctx.user.role !== 'admin' && ctx.user.role !== 'manager') forbidden('只有主管或超级管理员可以驳回');
  if (!ctx.body.reason) bad('请填写驳回原因');

  // 待审核的单据不该有库存变动。若有，说明是历史脏数据（审核中途失败且未回滚），
  // 驳回时一并回滚，避免库存被这张单一直吃掉。
  const leftover = db.prepare('SELECT COUNT(*) c FROM stock_effects WHERE doc_id=?').get(id).c;
  db.exec('BEGIN');
  try {
    if (leftover > 0) revertStockEffects(ctx, doc, '驳回回滚');
    db.prepare("UPDATE docs SET status='rejected', audited_by=?, audited_at=?, audit_reason=? WHERE id=?")
      .run(ctx.user.userId, now(), ctx.body.reason, id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  logAction(ctx, 'reject', doc.type.toLowerCase(),
    `驳回 ${doc.sn}：${ctx.body.reason}${leftover > 0 ? '（并回滚残留库存变动）' : ''}`);
  return {};
});

/* ---------- 作废 ---------- */
route('POST', '/api/docs/:id/void', async (ctx) => {
  voidDoc(ctx, Number(ctx.params.id));
  return {};
});

/* ---------- 付款/收款核销 ---------- */
route('POST', '/api/docs/:id/payment', async (ctx) => {
  const id = Number(ctx.params.id);
  const doc = db.prepare('SELECT * FROM docs WHERE id=?').get(id);
  if (!doc) notFound('单据不存在');
  assertWritable(doc);
  if (doc.status !== 'approved') bad('只有已审核的单据可以登记收付款');
  const isReceive = ['OUT', 'SRET'].includes(doc.type);
  ctx.need(isReceive ? 'payment.receive' : 'payment.pay');
  const amount = Number(ctx.body.amount) || 0;
  if (amount === 0) bad('金额不能为 0');

  const r = db.prepare(`INSERT INTO payments(type,partner_id,pay_date,amount,method,remark,created_by,created_at)
                        VALUES (?,?,?,?,?,?,?,?)`)
    .run(isReceive ? 'receive' : 'pay', doc.partner_id, ctx.body.pay_date || today(),
      amount, ctx.body.method || '银行转账', ctx.body.remark || '', ctx.user.userId, now());
  db.prepare('INSERT INTO payment_allocations(payment_id,doc_id,amount) VALUES (?,?,?)')
    .run(Number(r.lastInsertRowid), id, amount);

  const paid = (Number(doc.paid_amount) || 0) + amount;
  const total = Math.abs(Number(doc.total_amount) || 0);
  const status = paid <= 0 ? 'unpaid' : (paid >= total - 0.01 ? 'paid' : 'partial');
  db.prepare('UPDATE docs SET paid_amount=?, pay_status=? WHERE id=?').run(round2(paid), status, id);
  logAction(ctx, isReceive ? 'receive' : 'pay', doc.type.toLowerCase(),
    `${doc.sn} 登记${isReceive ? '收款' : '付款'} ${amount}`);
  return { paid_amount: round2(paid), pay_status: status };
});

/* ---------- 上次单价提示（只给员工参考，不自动填入输入框） ---------- */
route('GET', '/api/docs/price-hint', async (ctx) => {
  const type = String(ctx.query.type || 'OUT').toUpperCase();
  const meta = DOC_META[type];
  if (!meta) bad('单据类型不正确');
  ctx.need(meta.view);
  const materialId = Number(ctx.query.material_id);
  if (!materialId) bad('缺少物料');
  const snap = materialSnapshot(materialId);
  if (!snap) notFound('物料不存在');
  return { ...lastPriceHint(materialId, 'out'), unit: snap.unit, name: snap.name };
});

/* ---------- 按单号查原单，供退货引用 ---------- */
route('GET', '/api/docs/lookup/:sn', async (ctx) => {
  const sn = String(ctx.params.sn || '').trim();
  if (!sn) bad('请输入单号');
  const doc = db.prepare('SELECT * FROM docs WHERE sn=?').get(sn);
  if (!doc) notFound(`没有找到单号 ${sn}`);

  const meta = DOC_META[doc.type];
  ctx.need(meta.view);
  if (doc.status !== 'approved') bad(`单号 ${sn} 当前状态是「${STATUS_NAME[doc.status]}」，只有已审核的单据才能退货`);
  if (ctx.user.role === 'sales' && doc.created_by !== ctx.user.userId && doc.salesperson_id !== ctx.user.userId) {
    forbidden('只能查询自己的单据');
  }

  const partnerTable = meta.partner === 'customer' ? 'customers' : 'suppliers';
  const partner = db.prepare(`SELECT id,name FROM ${partnerTable} WHERE id=?`).get(doc.partner_id);
  const warehouse = db.prepare('SELECT name FROM warehouses WHERE id=?').get(doc.warehouse_id);
  const items = db.prepare(`SELECT i.*, m.name AS material_name, m.code AS material_code,
                                   m.brand AS material_brand,
                                   m.model AS material_model, m.model_edited AS material_model_edited,
                                   m.spec AS material_spec, m.unit, m.type AS material_type, m.sub_unit, m.base_width
                            FROM doc_items i LEFT JOIN materials m ON m.id=i.material_id
                            WHERE i.doc_id=?`).all(doc.id);

  // 该单已退过多少，避免重复退
  const retType = doc.type === 'OUT' ? 'SRET' : 'PRET';
  const returned = db.prepare(`SELECT ri.origin_item_id, ri.material_id, COALESCE(SUM(ri.qty),0) q
                               FROM docs rd JOIN doc_items ri ON ri.doc_id=rd.id
                               WHERE rd.type=? AND rd.origin_doc_id=? AND rd.status IN ('pending','approved')
                               GROUP BY ri.origin_item_id, ri.material_id`).all(retType, doc.id);
  const retByOriginItem = new Map(returned.filter(r => r.origin_item_id != null).map(r => [r.origin_item_id, r.q]));
  const legacyRetByMaterial = new Map();
  for (const r of returned) if (r.origin_item_id == null) {
    legacyRetByMaterial.set(r.material_id, (legacyRetByMaterial.get(r.material_id) || 0) + r.q);
  }
  const legacyRemainder = new Map(legacyRetByMaterial);

  return {
    doc: {
      id: doc.id, sn: doc.sn, type: doc.type, doc_date: doc.doc_date,
      partner_id: doc.partner_id, partner_name: partner?.name || '',
      warehouse_id: doc.warehouse_id, warehouse_name: warehouse?.name || '',
      contract_sn: doc.contract_sn, total_amount: doc.total_amount,
      // 含税口径：tax_mode='incl' 表示单面主金额按含税显示，
      // total_tax 是税额，含税合计 = total_amount + total_tax
      tax_mode: doc.tax_mode || 'excl', tax_rate: Number(doc.tax_rate) || 0,
      total_tax: Number(doc.total_tax) || 0,
      salesperson_id: doc.salesperson_id,
      // 1 = 老系统迁来的历史档案：前端据此隐藏编辑/审核按钮
      legacy: Number(doc.legacy) || 0
    },
    items: items.map(it => {
      const linkedReturned = retByOriginItem.get(it.id) || 0;
      // 兼容旧退货明细：旧数据未绑定原单行时，按原单行顺序分配已退数量，避免重复计算可退量。
      const legacyAvailable = legacyRemainder.get(it.material_id) || 0;
      const legacyReturned = Math.min(legacyAvailable, Math.max(0, it.qty - linkedReturned));
      if (legacyReturned > 0) legacyRemainder.set(it.material_id, legacyAvailable - legacyReturned);
      const already = linkedReturned + legacyReturned;
      const isPackSplit = it.material_type === 'master' && it.sub_unit && it.sub_unit !== 'mm';
      const perPack = Number(it.base_width) || 1;
      const qty = isPackSplit && doc.type === 'IN' && it.qty_whole == null
        ? it.qty * perPack : it.qty;
      const parts = isPackSplit
        ? (it.qty_whole != null || it.qty_sub != null
          ? { whole: Number(it.qty_whole) || 0, loose: Number(it.qty_sub) || 0 }
          : doc.type === 'IN'
            ? { whole: Number(it.qty) || 0, loose: 0 }
            : splitPackStock(qty, perPack, it))
        : { whole: null, loose: null };
      return {
        id: it.id, origin_item_id: it.id, material_id: it.material_id, material_name: it.material_name,
        material_code: it.material_code, material_model: it.material_model, material_model_edited: it.material_model_edited, material_spec: it.material_spec,
        unit: it.unit, material_type: it.material_type, sub_unit: it.sub_unit, base_width: it.base_width,
        qty, qty_whole: parts.whole, qty_sub: parts.loose, price: it.price, amount: it.amount,
        tax_rate: Number(it.tax_rate) || 0, price_tax: Number(it.price_tax) || 0,
        amount_tax: Number(it.amount_tax) || 0,
        price_basis: it.price_basis || (doc.type === 'IN' && isPackSplit ? 'pack' : ''),
        cut_width: it.cut_width, batch_no: it.batch_no,
        returned_qty: already,
        returnable: isPackSplit && it.sub_unit === '米'
          ? Math.round(Math.max(0, qty - already) * 10) / 10
          : round3(Math.max(0, qty - already))
      };
    })
  };
});

/* ---------- 开票 ---------- */
route('POST', '/api/docs/:id/invoice', async (ctx) => {
  ctx.need('outbound.invoice');
  const id = Number(ctx.params.id);
  const doc = db.prepare('SELECT * FROM docs WHERE id=?').get(id);
  if (!doc) notFound('单据不存在');
  if (doc.type !== 'OUT') bad('只有出库单需要开票');
  if (doc.status !== 'approved') bad('只有已审核的出库单才能改开票状态');
  // 历史迁移单据允许改开票标记：只写 docs.invoice_status，不写库存流水、不动金额，
  // 老系统留下的单子恰恰最需要补开票做账期对账（和「申请开票」的口径保持一致）
  const next = Number(ctx.body.invoice_status) === 1 ? 1 : 0;
  if (!next) {
    const issued = db.prepare("SELECT sn FROM invoice_requests WHERE doc_id=? AND status='issued'").get(id);
    if (issued) bad(`这张单的开票结论已由申请 ${issued.sn} 完成，要撤销请到开票管理里处理`);
  }
  db.prepare('UPDATE docs SET invoice_status=? WHERE id=?').run(next, id);
  logAction(ctx, 'invoice', doc.type.toLowerCase(), `${doc.sn} 开票状态更新为${next ? '已开票' : '未开票'}`);
  return { invoice_status: next };
});

/* ---------------- 数值工具 ---------------- */
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function round3(n) { return Math.round((Number(n) || 0) * 1000) / 1000; }
function round4(n) { return Math.round((Number(n) || 0) * 10000) / 10000; }
function roundSubQty(n, mat) {
  return mat?.sub_unit === '米'
    ? Math.round((Number(n) || 0) * 10) / 10
    : round3(n);
}
function splitPackStock(total, perPack, mat) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const whole = Math.floor((safeTotal + 1e-8) / perPack);
  const loose = roundSubQty(safeTotal - whole * perPack, mat);
  return { whole, loose };
}
function fmt(n) { return round3(n); }

/* ---------------- 单据详情 ---------------- */
route('GET', '/api/docs/:id', async (ctx) => {
  const id = Number(ctx.params.id);
  const doc = db.prepare('SELECT * FROM docs WHERE id=?').get(id);
  if (!doc) notFound('单据不存在');
  const meta = DOC_META[doc.type];
  ctx.need(meta.view);
  // 打印/详情走的通用入口，同样要过角色隔离，
  // 否则把单号直接拼进来就能绕过 /api/docs/{类型}/:id 的校验
  if (!canAccessDoc(ctx, doc, { allowSalesperson: true })) forbidden('只能查看自己的单据');
  // 明细字段与 /api/docs/{类型}/:id 保持一致，打印模板两边都能直接用
  const items = db.prepare(`SELECT di.*, m.name AS material_name, m.code AS material_code,
      m.brand AS material_brand,
      m.model AS material_model, m.model_edited AS material_model_edited, m.spec AS material_spec,
      m.unit, m.type AS material_type, m.sub_unit, m.base_width
    FROM doc_items di LEFT JOIN materials m ON m.id=di.material_id WHERE di.doc_id=?`).all(id);
  // 打印模板要用：往来单位、仓库、业务员、公司抬头
  const isOut = doc.type === 'OUT' || doc.type === 'SRET';
  const partner = doc.partner_id
    ? db.prepare(`SELECT * FROM ${isOut ? 'customers' : 'suppliers'} WHERE id=?`).get(doc.partner_id)
    : null;
  const wh = doc.warehouse_id ? db.prepare('SELECT name FROM warehouses WHERE id=?').get(doc.warehouse_id) : null;
  return {
    ...doc,
    items,
    partner_name: partner?.name || '',
    partner_contact: partner?.contact || '',
    partner_phone: partner?.phone || '',
    partner_address: partner?.address || '',
    warehouse_name: wh?.name || '',
    salesperson_name: userName(doc.salesperson_id),
    salesperson_phone: userPhone(doc.salesperson_id),
    creator_name: userName(doc.created_by),
    // 单面大写金额跟显示口径一致：含税单写含税合计，不含税单写不含税合计
    amount_words: amountInWords(doc.tax_mode === 'incl'
      ? (Number(doc.total_amount) || 0) + (Number(doc.total_tax) || 0)
      : (doc.total_amount || 0)),
    company: {
      name: setting('company_name', '河南万楼商贸有限公司'),
      address: setting('company_address', ''),
      phone: setting('company_phone', '')
    }
  };
});

/* ---------------- 列表 ---------------- */
route('GET', '/api/docs', async (ctx) => {
  const type = ctx.query.type || 'OUT';
  const meta = DOC_META[type];
  if (!meta) bad('单据类型无效');
  ctx.need(meta.view);

  const pg = pageParams(ctx.query);
  const warehouseId = ctx.query.warehouse_id || '';
  const status = ctx.query.status || '';
  const partnerId = ctx.query.partner_id || '';
  const from = ctx.query.from || '';
  const to = ctx.query.to || '';

  let where = ['type=?'];
  const args = [type];
  if (warehouseId) { where.push('warehouse_id=?'); args.push(warehouseId); }
  if (status) { where.push('status=?'); args.push(status); }
  if (partnerId) { where.push('partner_id=?'); args.push(partnerId); }
  if (from) { where.push('doc_date>=?'); args.push(from); }
  if (to) { where.push('doc_date<=?'); args.push(to); }

  // 数据隔离：销售员只看客户侧自己的单，采购员只看供应商侧自己的单。
  // 角色名必须跟 users 表里的值一致（purchaser），写成 purchase 会静默失效。
  if (ctx.user.role === docOwnerRole(type)) {
    where.push('created_by=?');
    args.push(ctx.user.userId);
  }

  const sql = 'SELECT * FROM docs WHERE ' + where.join(' AND ') + ' ORDER BY id DESC LIMIT ? OFFSET ?';
  const list = db.prepare(sql).all(...args, pg.size, pg.offset);
  const total = db.prepare('SELECT COUNT(*) c FROM docs WHERE ' + where.join(' AND ')).get(...args).c;

  const whs = db.prepare('SELECT id,name FROM warehouses').all();
  const whMap = new Map(whs.map(w => [w.id, w.name]));
  const partners = db.prepare(`SELECT id,name FROM ${meta.partner === 'customer' ? 'customers' : 'suppliers'}`).all();
  const pMap = new Map(partners.map(p => [p.id, p.name]));
  const users = db.prepare('SELECT id,name FROM users').all();
  const uMap = new Map(users.map(u => [u.id, u.name]));

  return {
    list: list.map(d => ({
      id: d.id, sn: d.sn, type: d.type, doc_date: d.doc_date,
      warehouse_id: d.warehouse_id, warehouse_name: whMap.get(d.warehouse_id) || '',
      partner_id: d.partner_id, partner_name: pMap.get(d.partner_id) || '',
      contract_sn: d.contract_sn, total_amount: d.total_amount, remark: d.remark, source: d.source || '',
      status: d.status, status_name: STATUS_NAME[d.status] || '',
      created_by: d.created_by, created_by_name: uMap.get(d.created_by) || '',
      created_at: d.created_at
    })),
    // 与其它列表接口保持一致：分页信息统一放在 page 里（原来这里叫 pagination，
    // 前端按 page 取，取不到就是 undefined）
    page: pageMeta(total, pg)
  };
});

/* ---------------- 新建 ---------------- */
route('POST', '/api/docs', async (ctx) => {
  const type = ctx.body.type || 'OUT';
  const meta = DOC_META[type];
  if (!meta) bad('单据类型无效');
  return saveDoc(ctx, null, type, false);
});

/* ---------------- 编辑 ---------------- */
route('PUT', '/api/docs/:id', async (ctx) => {
  const id = Number(ctx.params.id);
  const doc = db.prepare('SELECT * FROM docs WHERE id=?').get(id);
  if (!doc) notFound('单据不存在');
  return saveDoc(ctx, id, doc.type, false);
});


module.exports = { DOC_META, STATUS_NAME, round2, round3, round4, approveDoc, voidDoc, buildDocWhere };
