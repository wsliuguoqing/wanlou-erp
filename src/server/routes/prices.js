'use strict';
/**
 * 供应商物料价格表
 * - 同一供应商同一物料只保留一条当前价，改价写历史，随时可查涨价/降价记录
 * - 按物料比价：列出各供应商报价，标出最低价，进货时据此选渠道
 * - 支持 Excel 模板导入/导出，价格变动后可直接重导覆盖
 */
const { route, bad, notFound, forbidden, logAction, pageParams, pageMeta, clampPage } = require('../http-framework');
const { db, now, today } = require('../db');
const { buildXlsx, readTable, S } = require('../xlsx');
const { round2, sendFile, XLSX_MIME } = require('../biz-common');

const round4 = n => Math.round((Number(n) || 0) * 10000) / 10000;

function materialOf(id) {
  return db.prepare('SELECT * FROM materials WHERE id=?').get(id);
}

function writeLog(priceId, supplierId, materialId, oldPrice, newPrice, userId, remark) {
  db.prepare(`INSERT INTO supplier_price_logs(price_id,supplier_id,material_id,old_price,new_price,changed_by,changed_at,remark)
              VALUES (?,?,?,?,?,?,?,?)`)
    .run(priceId, supplierId, materialId, oldPrice, newPrice, userId, now(), remark || '');
}

/** 新增/修改价格（同一供应商+物料只有一条，重复录入即改价） */
function upsertPrice(ctx, id) {
  ctx.need('price.manage');
  const b = ctx.body || {};
  const supplierId = Number(b.supplier_id);
  const materialId = Number(b.material_id);
  if (!supplierId) bad('请选择供应商');
  if (!materialId) bad('请选择物料');
  const supplier = db.prepare('SELECT * FROM suppliers WHERE id=?').get(supplierId);
  if (!supplier) notFound('供应商不存在');
  const mat = materialOf(materialId);
  if (!mat) notFound('物料不存在');
  const price = Number(b.price);
  if (!(price >= 0)) bad('请填写有效单价');

  const row = {
    price: round4(price),
    min_qty: Number(b.min_qty) || 1,
    lead_days: Number(b.lead_days) || 0,
    tax_rate: b.tax_rate === undefined || b.tax_rate === '' ? 13 : Number(b.tax_rate),
    effective_date: b.effective_date || today(),
    remark: b.remark || ''
  };

  let priceId = id;
  let oldPrice = null;
  if (priceId) {
    const old = db.prepare('SELECT * FROM supplier_prices WHERE id=?').get(priceId);
    if (!old) notFound('价格记录不存在');
    oldPrice = old.price;
    db.prepare(`UPDATE supplier_prices SET supplier_id=?,material_id=?,price=?,min_qty=?,lead_days=?,tax_rate=?,
                effective_date=?,remark=?,status=?,updated_by=?,updated_at=? WHERE id=?`)
      .run(supplierId, materialId, row.price, row.min_qty, row.lead_days, row.tax_rate,
        row.effective_date, row.remark, b.status === undefined ? old.status : (Number(b.status) ? 1 : 0),
        ctx.user.userId, now(), priceId);
  } else {
    const exist = db.prepare('SELECT * FROM supplier_prices WHERE supplier_id=? AND material_id=?').get(supplierId, materialId);
    if (exist) {
      priceId = exist.id;
      oldPrice = exist.price;
      db.prepare(`UPDATE supplier_prices SET price=?,min_qty=?,lead_days=?,tax_rate=?,effective_date=?,remark=?,
                  status=1,updated_by=?,updated_at=? WHERE id=?`)
        .run(row.price, row.min_qty, row.lead_days, row.tax_rate, row.effective_date, row.remark,
          ctx.user.userId, now(), priceId);
    } else {
      const r = db.prepare(`INSERT INTO supplier_prices(supplier_id,material_id,price,min_qty,lead_days,tax_rate,
          effective_date,remark,status,created_at,updated_by,updated_at)
          VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`)
        .run(supplierId, materialId, row.price, row.min_qty, row.lead_days, row.tax_rate,
          row.effective_date, row.remark, now(), ctx.user.userId, now());
      priceId = Number(r.lastInsertRowid);
    }
  }
  if (oldPrice === null || Number(oldPrice) !== Number(row.price)) {
    writeLog(priceId, supplierId, materialId, oldPrice, row.price, ctx.user.userId, b.remark || '');
  }
  logAction(ctx, id ? 'update' : 'create', 'supplier_price',
    `${supplier.name} · ${mat.name} 单价 ${oldPrice === null ? '新增' : oldPrice} → ${row.price}`);
  return { id: priceId };
}

/* ==================== 列表 ==================== */
route('GET', '/api/supplier-prices', async (ctx) => {
  ctx.need('price.view');
  const { keyword = '', supplier_id = '', material_id = '', active = '' } = ctx.query;
  let where = ' WHERE 1=1';
  const args = [];
  if (keyword) {
    where += ' AND (s.name LIKE ? OR m.name LIKE ? OR m.code LIKE ? OR m.model LIKE ? OR m.brand LIKE ?)';
    args.push(...Array(5).fill(`%${keyword}%`));
  }
  if (supplier_id) { where += ' AND sp.supplier_id=?'; args.push(Number(supplier_id)); }
  if (material_id) { where += ' AND sp.material_id=?'; args.push(Number(material_id)); }
  if (active === '1') where += ' AND sp.status=1';

  const base = ` FROM supplier_prices sp
                 LEFT JOIN suppliers s ON s.id=sp.supplier_id
                 LEFT JOIN materials m ON m.id=sp.material_id`;
  const agg = db.prepare(`SELECT COUNT(*) n${base}${where}`).get(...args);
  const pg = clampPage(pageParams(ctx.query), agg.n);
  const rows = db.prepare(`SELECT sp.*, s.name AS supplier_name, m.name AS material_name, m.code AS material_code,
                                  m.model AS material_model, m.spec AS material_spec, m.model_edited,
                                  m.unit, m.brand, u.name AS updater_name
                           ${base} LEFT JOIN users u ON u.id=sp.updated_by
                           ${where} ORDER BY m.name, sp.price ASC LIMIT ? OFFSET ?`)
    .all(...args, pg.size, pg.offset);

  // 每个物料的最低报价，用于列表里标红/标绿提示
  const best = new Map();
  for (const r of db.prepare('SELECT material_id, MIN(price) p FROM supplier_prices WHERE status=1 GROUP BY material_id').all()) {
    best.set(r.material_id, r.p);
  }
  return {
    list: rows.map(r => ({
      ...r,
      isLowest: best.has(r.material_id) && Number(best.get(r.material_id)) === Number(r.price)
    })),
    page: pageMeta(agg.n, pg),
    suppliers: db.prepare('SELECT id,name FROM suppliers WHERE status=1 ORDER BY name').all(),
    stats: {
      count: agg.n,
      supplierCount: db.prepare('SELECT COUNT(DISTINCT supplier_id) n FROM supplier_prices WHERE status=1').get().n,
      materialCount: db.prepare('SELECT COUNT(DISTINCT material_id) n FROM supplier_prices WHERE status=1').get().n
    }
  };
});

/* ==================== 比价 ==================== */
route('GET', '/api/supplier-prices/compare', async (ctx) => {
  ctx.need('price.view');
  const ids = String(ctx.query.material_ids || '').split(',').map(s => Number(s)).filter(Boolean);
  if (ctx.query.material_id) ids.push(Number(ctx.query.material_id));
  const keyword = String(ctx.query.keyword || '').trim();

  let materials = [];
  if (ids.length) {
    materials = db.prepare(`SELECT * FROM materials WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  } else if (keyword) {
    materials = db.prepare(`SELECT * FROM materials
                            WHERE name LIKE ? OR code LIKE ? OR model LIKE ? OR brand LIKE ? OR spec LIKE ?
                            ORDER BY name LIMIT 50`).all(...Array(5).fill(`%${keyword}%`));
  } else {
    // 不带条件时返回最近维护过的 30 个物料，方便直接看比价总览
    materials = db.prepare(`SELECT m.* FROM materials m
                            WHERE EXISTS (SELECT 1 FROM supplier_prices sp WHERE sp.material_id=m.id AND sp.status=1)
                            ORDER BY (SELECT MAX(updated_at) FROM supplier_prices sp WHERE sp.material_id=m.id) DESC
                            LIMIT 30`).all();
  }

  const items = materials.map(m => {
    const rows = db.prepare(`SELECT sp.*, s.name AS supplier_name, s.contact AS supplier_contact, s.phone AS supplier_phone
                             FROM supplier_prices sp JOIN suppliers s ON s.id=sp.supplier_id
                             WHERE sp.material_id=? AND sp.status=1
                             ORDER BY sp.price ASC, sp.lead_days ASC`).all(m.id);
    const lowest = rows[0] || null;
    return {
      material_id: m.id, name: m.name, code: m.code, unit: m.unit,
      model: Number(m.model_edited) === 1 ? (m.model || '') : (m.spec || ''),
      spec: Number(m.model_edited) === 1 ? (m.spec || '') : '',
      brand: m.brand || '',
      count: rows.length,
      lowest: lowest ? {
        supplier_id: lowest.supplier_id, supplier_name: lowest.supplier_name,
        price: lowest.price, lead_days: lowest.lead_days, updated_at: lowest.updated_at
      } : null,
      prices: rows.map(r => ({
        id: r.id, supplier_id: r.supplier_id, supplier_name: r.supplier_name,
        price: r.price, min_qty: r.min_qty, lead_days: r.lead_days,
        tax_rate: r.tax_rate, effective_date: r.effective_date, remark: r.remark,
        updated_at: r.updated_at,
        isLowest: lowest && r.id === lowest.id
      }))
    };
  });

  const map = {};
  for (const it of items) if (it.lowest) map[it.material_id] = it.lowest;
  return { items, map };
});

/* ==================== 改价历史 ==================== */
route('GET', '/api/supplier-prices/history', async (ctx) => {
  ctx.need('price.view');
  const { price_id = '', material_id = '', supplier_id = '' } = ctx.query;
  let where = ' WHERE 1=1';
  const args = [];
  if (price_id) { where += ' AND l.price_id=?'; args.push(Number(price_id)); }
  if (material_id) { where += ' AND l.material_id=?'; args.push(Number(material_id)); }
  if (supplier_id) { where += ' AND l.supplier_id=?'; args.push(Number(supplier_id)); }
  const rows = db.prepare(`SELECT l.*, s.name AS supplier_name, m.name AS material_name, u.name AS user_name
                           FROM supplier_price_logs l
                           LEFT JOIN suppliers s ON s.id=l.supplier_id
                           LEFT JOIN materials m ON m.id=l.material_id
                           LEFT JOIN users u ON u.id=l.changed_by
                           ${where} ORDER BY l.id DESC LIMIT 200`).all(...args);
  return { list: rows };
});

/* ==================== 维护 ==================== */
route('POST', '/api/supplier-prices', async (ctx) => upsertPrice(ctx, null));
route('PUT', '/api/supplier-prices/:id', async (ctx) => upsertPrice(ctx, Number(ctx.params.id)));

route('DELETE', '/api/supplier-prices/:id', async (ctx) => {
  ctx.need('price.manage');
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM supplier_prices WHERE id=?').get(id);
  if (!row) notFound('价格记录不存在');
  db.prepare('DELETE FROM supplier_prices WHERE id=?').run(id);
  logAction(ctx, 'delete', 'supplier_price', `删除价格记录 #${id}`);
  return {};
});

/* ==================== 模板 / 导入 / 导出 ==================== */
route('GET', '/api/supplier-prices/template', async (ctx) => {
  ctx.need('price.view');
  const head = ['供应商名称', '物料编号', '物料名称', '单价', '最小起订量', '交期(天)', '生效日期', '备注'];
  const rows = [
    [{ v: '供应商物料价格表：同一供应商+同一物料只保留一条当前价，重复导入即改价。供应商名称和物料编号/名称要对得上系统里的档案。', s: S.title }],
    [],
    head.map(h => ({ v: h, s: S.head })),
    [{ v: '示例：3M中国', s: S.text }, { v: '示例：M0001', s: S.text }, { v: '示例：3M 电工胶带', s: S.text },
      { v: 5.2, s: S.num }, { v: 1, s: S.int }, { v: 3, s: S.int }, { v: today(), s: S.text }, { v: '示例行，导入时跳过', s: S.text }]
  ];
  for (let i = 0; i < 20; i++) rows.push([]);
  const buf = buildXlsx([{
    name: '供应商价格表',
    cols: [26, 16, 30, 12, 12, 10, 14, 22],
    rows,
    merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 7 } }]
  }]);
  return sendFile(ctx, buf, '供应商物料价格表模板.xlsx', XLSX_MIME);
});

const HEADER_MAP = [
  { key: 'supplier', words: ['供应商'] },
  { key: 'code', words: ['物料编号', '编号', '料号'] },
  { key: 'name', words: ['物料名称', '物料', '名称', '产品'] },
  { key: 'price', words: ['单价', '价格'] },
  { key: 'min_qty', words: ['起订', '最小'] },
  { key: 'lead_days', words: ['交期', '天数'] },
  { key: 'effective_date', words: ['生效'] },
  { key: 'remark', words: ['备注', '说明'] }
];

route('POST', '/api/supplier-prices/import', async (ctx) => {
  ctx.need('price.manage');
  const { filename = '', content = '', dryRun = true } = ctx.body || {};
  if (!content) bad('请选择要导入的表格文件');
  const buf = Buffer.from(String(content), 'base64');
  if (!buf.length) bad('文件内容为空');
  if (buf.length > 15 * 1024 * 1024) bad('文件超过 15MB，请拆分后导入');

  let table;
  try { table = readTable(buf, filename); } catch (e) { bad('无法读取文件：' + e.message); }

  let headerIdx = -1, map = {};
  for (let i = 0; i < table.length; i++) {
    const cells = (table[i] || []).map(c => String(c || '').replace(/\s/g, ''));
    if (cells.some(c => c.includes('供应商')) && cells.some(c => c.includes('单价') || c.includes('价格'))) {
      headerIdx = i;
      cells.forEach((text, idx) => {
        for (const h of HEADER_MAP) {
          if (map[h.key] !== undefined) continue;
          if (h.words.some(w => text.includes(w))) { map[h.key] = idx; break; }
        }
      });
      break;
    }
  }
  if (headerIdx < 0) bad('模板格式不对：没有找到包含「供应商」和「单价」的表头行');

  const cell = (row, key) => (map[key] === undefined ? '' : String(row[map[key]] ?? '').trim());
  const rows = [], errors = [];
  for (let i = headerIdx + 1; i < table.length; i++) {
    const r = table[i] || [];
    const supplierName = cell(r, 'supplier');
    const code = cell(r, 'code');
    const name = cell(r, 'name');
    const priceText = cell(r, 'price');
    if (!supplierName && !name && !code) continue;
    if (/^示例/.test(supplierName) || /^示例/.test(code) || /^示例/.test(name)) continue;
    if (!supplierName) { errors.push(`第 ${i + 1} 行：缺少供应商名称`); continue; }
    const supplier = db.prepare('SELECT * FROM suppliers WHERE name=?').get(supplierName);
    if (!supplier) { errors.push(`第 ${i + 1} 行：供应商「${supplierName}」不存在`); continue; }
    let mat = code ? db.prepare('SELECT * FROM materials WHERE code=?').get(code) : null;
    if (!mat && name) mat = db.prepare('SELECT * FROM materials WHERE name=?').get(name);
    if (!mat && name) mat = db.prepare('SELECT * FROM materials WHERE name LIKE ? ORDER BY id LIMIT 1').get(`%${name}%`);
    if (!mat) { errors.push(`第 ${i + 1} 行：物料「${code || name}」不存在`); continue; }
    const price = Number(priceText);
    if (!(price >= 0) || priceText === '') { errors.push(`第 ${i + 1} 行：单价必须填写`); continue; }
    const exist = db.prepare('SELECT * FROM supplier_prices WHERE supplier_id=? AND material_id=?').get(supplier.id, mat.id);
    rows.push({
      supplier_id: supplier.id, supplier_name: supplier.name,
      material_id: mat.id, material_name: mat.name, material_code: mat.code, unit: mat.unit,
      price: round4(price), old_price: exist ? exist.price : null,
      min_qty: Number(cell(r, 'min_qty')) || 1,
      lead_days: Number(cell(r, 'lead_days')) || 0,
      effective_date: cell(r, 'effective_date') || today(),
      remark: cell(r, 'remark')
    });
  }

  if (errors.length) return { aborted: true, errors, rows: [], added: 0, updated: 0 };
  if (!rows.length) bad('文件里没有可导入的价格行');
  if (dryRun) {
    return {
      aborted: false, errors: [], rows,
      added: rows.filter(r => r.old_price === null).length,
      updated: rows.filter(r => r.old_price !== null).length
    };
  }

  const up = db.prepare(`INSERT INTO supplier_prices(supplier_id,material_id,price,min_qty,lead_days,tax_rate,
      effective_date,remark,status,created_at,updated_by,updated_at)
      VALUES (?,?,?,?,?,13,?,?,1,?,?,?)
      ON CONFLICT(supplier_id,material_id) DO UPDATE SET
        price=excluded.price, min_qty=excluded.min_qty, lead_days=excluded.lead_days,
        effective_date=excluded.effective_date, remark=excluded.remark,
        status=1, updated_by=excluded.updated_by, updated_at=excluded.updated_at`);
  let added = 0, updated = 0;
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      up.run(r.supplier_id, r.material_id, r.price, r.min_qty, r.lead_days, r.effective_date, r.remark,
        now(), ctx.user.userId, now());
      const rec = db.prepare('SELECT id,price FROM supplier_prices WHERE supplier_id=? AND material_id=?')
        .get(r.supplier_id, r.material_id);
      if (r.old_price === null) added++;
      else if (Number(r.old_price) !== Number(r.price)) updated++;
      writeLog(rec.id, r.supplier_id, r.material_id, r.old_price, r.price, ctx.user.userId, '批量导入');
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  logAction(ctx, 'import', 'supplier_price', `导入供应商价格表 ${rows.length} 行`);
  return { aborted: false, errors: [], rows: [], added, updated };
});

route('GET', '/api/supplier-prices/export', async (ctx) => {
  ctx.need('price.view');
  const rows = db.prepare(`SELECT s.name AS supplier_name, m.code, m.name AS material_name, m.model, m.spec,
                                  m.unit, sp.price, sp.min_qty, sp.lead_days, sp.effective_date, sp.remark, sp.updated_at
                           FROM supplier_prices sp
                           JOIN suppliers s ON s.id=sp.supplier_id
                           JOIN materials m ON m.id=sp.material_id
                           WHERE sp.status=1
                           ORDER BY m.name, sp.price`).all();
  const sheet = [
    [{ v: '供应商物料价格表', s: S.title }],
    [],
    ['供应商', '物料编号', '品牌', '物料名称', '型号 / 规格', '单位', '单价', '起订量', '交期(天)', '生效日期', '备注', '更新时间']
      .map(h => ({ v: h, s: S.head }))
  ];
  rows.forEach(r => sheet.push([
    { v: r.supplier_name, s: S.text }, { v: r.code, s: S.text }, { v: r.brand || '', s: S.text },
    { v: r.material_name, s: S.text },
    { v: [r.model, r.spec].filter(Boolean).join(' · '), s: S.text }, { v: r.unit || '', s: S.text },
    { v: Number(r.price) || 0, s: S.num }, { v: Number(r.min_qty) || 1, s: S.int },
    { v: Number(r.lead_days) || 0, s: S.int }, { v: r.effective_date || '', s: S.text },
    { v: r.remark || '', s: S.text }, { v: r.updated_at || '', s: S.text }
  ]));
  const buf = buildXlsx([{
    name: '供应商价格表',
    cols: [26, 16, 30, 24, 8, 12, 10, 10, 14, 20, 20],
    rows: sheet,
    merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 10 } }]
  }]);
  return sendFile(ctx, buf, `供应商物料价格表_${today()}.xlsx`, XLSX_MIME);
});

module.exports = { upsertPrice };
