'use strict';
/**
 * 补货计划
 * 口径：取最近 N 天（默认 30 天）已审核出库的动销物料，算日均销量，
 * 再结合当前库存、安全库存、供应商交期，给出建议补货量；
 * 建议供应商取供应商物料价格表里该物料的最低价。
 * 胶带母卷按「可用宽度 → 需要补几支」计算，其他物料按销售单位计算。
 */
const { route, bad, logAction, pageParams, pageMeta, clampPage } = require('../http-framework');
const { db, today } = require('../db');
const { buildXlsx, S } = require('../xlsx');
const { round2, setting, sendFile, XLSX_MIME } = require('../biz-common');

function shiftDate(dateStr, days) {
  // 只对日期字符串做 UTC 偏移，避免东八区时区把日期算偏一天
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 各物料在窗口内的销量（按单据明细原始单位）与出库宽度 */
function salesMap(startDate) {
  const rows = db.prepare(`
    SELECT di.material_id,
           SUM(di.qty) AS qty,
           SUM(di.qty * CASE WHEN di.cut_width > 0 THEN di.cut_width
                             WHEN m.type='master' AND m.sub_unit='mm' THEN m.base_width
                             ELSE 0 END) AS width,
           COUNT(DISTINCT d.id) AS doc_count,
           MAX(d.doc_date) AS last_date
    FROM docs d
    JOIN doc_items di ON di.doc_id = d.id
    JOIN materials m ON m.id = di.material_id
    WHERE d.type='OUT' AND d.status='approved' AND d.doc_date >= ?
    GROUP BY di.material_id`).all(startDate);
  const map = new Map();
  for (const r of rows) {
    map.set(r.material_id, {
      qty: Number(r.qty) || 0, width: Number(r.width) || 0,
      docCount: r.doc_count, lastDate: r.last_date
    });
  }
  return map;
}

function inventoryMap() {
  const inv = new Map();
  for (const r of db.prepare('SELECT material_id, SUM(qty) qty, SUM(sub_qty) sub_qty FROM inventory GROUP BY material_id').all()) {
    inv.set(r.material_id, { qty: Number(r.qty) || 0, subQty: Number(r.sub_qty) || 0 });
  }
  const rolls = new Map();
  for (const r of db.prepare(`SELECT material_id, COUNT(*) n, SUM(width_total - width_used) width
                              FROM rolls WHERE status='open' GROUP BY material_id`).all()) {
    rolls.set(r.material_id, { count: r.n, width: Number(r.width) || 0 });
  }
  return { inv, rolls };
}

/** 每个物料的最低价供应商 */
function bestSupplierMap() {
  const rows = db.prepare(`SELECT sp.material_id, sp.price, sp.lead_days, sp.updated_at,
                                  s.id AS supplier_id, s.name AS supplier_name
                           FROM supplier_prices sp JOIN suppliers s ON s.id = sp.supplier_id
                           WHERE sp.status = 1
                           ORDER BY sp.material_id, sp.price ASC, sp.lead_days ASC`).all();
  const map = new Map();
  for (const r of rows) if (!map.has(r.material_id)) map.set(r.material_id, r);
  return map;
}

/** 生成补货建议明细（列表与导出共用） */
function buildPlan(ctx) {
  const days = Math.min(365, Math.max(1, parseInt(ctx.query.days, 10) || 30));
  const startDate = shiftDate(today(), -(days - 1));
  const defaultLead = Number(setting('replenish_lead_days', '7')) || 7;
  const sales = salesMap(startDate);
  const { inv, rolls } = inventoryMap();
  const best = bestSupplierMap();

  const keyword = String(ctx.query.keyword || '').trim();
  const onlyMoving = ctx.query.only_moving === '0' ? false : true;
  const supplierId = ctx.query.supplier_id ? Number(ctx.query.supplier_id) : 0;

  let mats = db.prepare('SELECT * FROM materials WHERE status=1 ORDER BY name').all();
  if (keyword) {
    const k = keyword.toLowerCase();
    mats = mats.filter(m => [m.name, m.code, m.model, m.spec, m.brand].join(' ').toLowerCase().includes(k));
  }
  if (supplierId) mats = mats.filter(m => best.get(m.id)?.supplier_id === supplierId);

  const list = [];
  for (const m of mats) {
    const s = sales.get(m.id) || { qty: 0, width: 0, docCount: 0, lastDate: null };
    if (onlyMoving && s.qty <= 0) continue;
    const invRow = inv.get(m.id) || { qty: 0, subQty: 0 };
    const rollRow = rolls.get(m.id) || { count: 0, width: 0 };
    const b = best.get(m.id) || null;
    const leadDays = Number(b?.lead_days) || defaultLead;
    const safety = Number(m.safety_stock) || 0;
    const isRollMaster = m.type === 'master' && m.sub_unit === 'mm';
    const isPackSplit = m.type === 'master' && m.sub_unit && m.sub_unit !== 'mm';
    const perPack = Number(m.base_width) || 1;

    let stockQty, saleUnit, soldQty, dailyQty, suggestQty, suggestUnit, stockText, soldText, suggestText;
    if (isRollMaster) {
      // 母卷：销量按卷记，库存按可用宽度记，补货量换算成「支」
      saleUnit = '卷';
      stockQty = rollRow.width;
      soldQty = s.qty;
      dailyQty = s.qty / days;
      const dailyWidth = s.width / days;
      const needWidth = dailyWidth * leadDays + safety * perPack;
      suggestQty = Math.max(0, Math.ceil((needWidth - rollRow.width) / perPack));
      suggestUnit = '支';
      stockText = `${rollRow.count} 支 / ${Math.round(rollRow.width)} mm`;
      soldText = `${round2(s.qty)} 卷 / ${Math.round(s.width)} mm`;
      suggestText = suggestQty > 0 ? `${suggestQty} 支` : '充足';
    } else if (isPackSplit) {
      saleUnit = m.sub_unit;
      stockQty = invRow.qty * perPack + invRow.subQty;
      soldQty = s.qty;
      dailyQty = s.qty / days;
      suggestQty = Math.max(0, Math.ceil(dailyQty * leadDays + safety - stockQty));
      suggestUnit = m.sub_unit;
      stockText = `${Math.floor(stockQty / perPack)} ${m.unit} + ${round2(stockQty % perPack)} ${m.sub_unit}`;
      soldText = `${round2(s.qty)} ${m.sub_unit}`;
      suggestText = suggestQty > 0
        ? `${Math.floor(suggestQty / perPack)} ${m.unit} + ${round2(suggestQty % perPack)} ${m.sub_unit}`
        : '充足';
    } else {
      saleUnit = m.unit;
      stockQty = invRow.qty;
      soldQty = s.qty;
      dailyQty = s.qty / days;
      suggestQty = Math.max(0, Math.ceil(dailyQty * leadDays + safety - stockQty));
      suggestUnit = m.unit;
      stockText = `${round2(stockQty)} ${m.unit}`;
      soldText = `${round2(s.qty)} ${m.unit}`;
      suggestText = suggestQty > 0 ? `${suggestQty} ${m.unit}` : '充足';
    }

    list.push({
      material_id: m.id, name: m.name, code: m.code,
      model: Number(m.model_edited) === 1 ? (m.model || '') : (m.spec || ''),
      spec: Number(m.model_edited) === 1 ? (m.spec || '') : '',
      brand: m.brand || '', type: m.type, unit: m.unit, sub_unit: m.sub_unit || '',
      safety_stock: safety,
      sold_qty: round2(soldQty), sale_unit: saleUnit, sold_text: soldText,
      daily_qty: Math.round(dailyQty * 1000) / 1000,
      stock_qty: Math.round(stockQty * 100) / 100, stock_text: stockText,
      suggest_qty: suggestQty, suggest_unit: suggestUnit, suggest_text: suggestText,
      turnover_days: dailyQty > 0 ? Math.round((stockQty / dailyQty) * 10) / 10 : null,
      lead_days: leadDays,
      doc_count: s.docCount, last_sale_date: s.lastDate,
      best_supplier_id: b?.supplier_id || null,
      best_supplier: b?.supplier_name || '',
      best_price: b ? Number(b.price) : null,
      price_updated_at: b?.updated_at || null,
      // 预估采购金额属于成本信息，只有能看价格表的人才返回
      estimate_amount: b && ctx.can('price.view') ? round2(suggestQty * Number(b.price)) : null
    });
  }

  const sort = String(ctx.query.sort || 'suggest');
  const cmp = {
    suggest: (a, b2) => b2.suggest_qty - a.suggest_qty || b2.daily_qty - a.daily_qty,
    daily: (a, b2) => b2.daily_qty - a.daily_qty,
    stock: (a, b2) => a.stock_qty - b2.stock_qty,
    turnover: (a, b2) => (a.turnover_days ?? 1e9) - (b2.turnover_days ?? 1e9),
    name: (a, b2) => a.name.localeCompare(b2.name, 'zh')
  }[sort] || ((a, b2) => b2.suggest_qty - a.suggest_qty);
  list.sort(cmp);

  return { list, days, startDate, defaultLead };
}

route('GET', '/api/replenish', async (ctx) => {
  ctx.need('replenish.view');
  const { list, days, startDate, defaultLead } = buildPlan(ctx);
  const pg = clampPage(pageParams(ctx.query), list.length);
  const pageList = list.slice(pg.offset, pg.offset + pg.size);
  const needCount = list.filter(r => r.suggest_qty > 0).length;
  return {
    list: pageList,
    days, startDate, defaultLead,
    page: pageMeta(list.length, pg),
    stats: {
      movingCount: list.length,
      needCount,
      noSupplier: list.filter(r => !r.best_supplier).length,
      estimateTotal: round2(list.reduce((s, r) => s + (r.estimate_amount || 0), 0))
    },
    suppliers: db.prepare('SELECT id,name FROM suppliers WHERE status=1 ORDER BY name').all()
  };
});

route('GET', '/api/replenish/export', async (ctx) => {
  ctx.need('replenish.view');
  const { list, days, startDate } = buildPlan(ctx);
  const rows = [
    [{ v: `补货计划（近 ${days} 天动销，${startDate} 至 ${today()}）`, s: S.title }],
    [],
    ['物料编号', '物料名称', '型号 / 规格', '品牌', '库存', '近' + days + '天销量', '日均销量', '安全库存', '建议补货', '建议供应商', '进货单价', '交期(天)', '周转天数', '最近出库']
      .map(h => ({ v: h, s: S.head }))
  ];
  list.forEach(r => rows.push([
    { v: r.code, s: S.text }, { v: r.name, s: S.text },
    { v: [r.model, r.spec].filter(Boolean).join(' · '), s: S.text }, { v: r.brand, s: S.text },
    { v: r.stock_text, s: S.text }, { v: r.sold_text, s: S.text },
    { v: `${r.daily_qty} ${r.sale_unit}/天`, s: S.text },
    { v: r.safety_stock, s: S.int }, { v: r.suggest_text, s: S.text },
    { v: r.best_supplier || '未维护价格', s: S.text },
    { v: r.best_price === null ? '' : r.best_price, s: S.num },
    { v: r.lead_days, s: S.int },
    { v: r.turnover_days === null ? '' : r.turnover_days, s: S.num },
    { v: r.last_sale_date || '', s: S.text }
  ]));
  const buf = buildXlsx([{
    name: '补货计划',
    cols: [16, 30, 22, 12, 20, 20, 14, 10, 18, 24, 12, 10, 10, 14],
    rows,
    merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 13 } }]
  }]);
  return sendFile(ctx, buf, `补货计划_${today()}.xlsx`, XLSX_MIME);
});

module.exports = { buildPlan };
