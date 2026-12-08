'use strict';
/**
 * 筛选栏的输入提示（客户 / 供应商 / 产品 / 品牌 / 型号 / 物料 / 销售人员）
 *
 * 为什么单独做一个接口：候选要「按常用往下排」，常用 = 这个名字在单据里出现的次数。
 * 这个统计前端算不出来（列表接口只给当前页），所以放服务端一次算好，前端只管渲染。
 *
 * 写法上把「单据次数」预聚合成一张小表再 JOIN，而不是直接 JOIN 明细后 GROUP BY：
 * 后者在 1300 客户 × 4000 单据上要 300ms，前者 2ms（实测）。
 *
 * 约定：返回 { list: [{ value, note }] }。
 *   value 直接填进筛选框，note 是右侧的灰色补充信息（联系人、品牌型号之类）。
 */
const { route } = require('../http-framework');
const { db } = require('../db');

const LIMIT_DEF = 20;
const LIMIT_MAX = 50;

/** 关键字清洗：去掉换行、压缩空格，太长截断（LIKE 串太长没意义还慢） */
function cleanQ(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 40);
}

/** 把「联系人 · 电话」「品牌 · 型号」这类非空片段拼成一行 */
function joinNote(...parts) {
  return parts.map((p) => String(p == null ? '' : p).trim()).filter(Boolean).join(' · ');
}

/* 往来单位在单据里出现的次数：只数对应类型、未作废的单。
   统计不看 legacy：历史单就是老系统的真实业务量，越常用的越该排在前面。 */
const partnerUse = (type) => `
  SELECT partner_id, COUNT(*) AS n FROM docs
   WHERE type = '${type}' AND status <> 'void' GROUP BY partner_id`;

/* 物料在单据明细里被用到的次数（同样只数对应类型、未作废的单） */
const materialUse = (type) => `
  SELECT di.material_id AS mid, COUNT(*) AS n
    FROM doc_items di JOIN docs d ON d.id = di.doc_id
   WHERE d.type = '${type}' AND d.status <> 'void'
   GROUP BY di.material_id`;

const SQL = {
  // 出库单「客户名称」
  customer: `
    SELECT c.name AS value, c.contact, c.phone, COALESCE(u.n, 0) AS n
      FROM customers c
      LEFT JOIN (${partnerUse('OUT')}) u ON u.partner_id = c.id
     WHERE c.status = 1 AND c.name LIKE ?
     ORDER BY n DESC, c.name
     LIMIT ?`,

  // 入库单「供应商名称」
  supplier: `
    SELECT s.name AS value, s.contact, s.phone, COALESCE(u.n, 0) AS n
      FROM suppliers s
      LEFT JOIN (${partnerUse('IN')}) u ON u.partner_id = s.id
     WHERE s.status = 1 AND s.name LIKE ?
     ORDER BY n DESC, s.name
     LIMIT ?`,

  // 出库单「产品名称」：物料名，按被出库的次数排
  product: `
    SELECT m.name AS value, m.brand, m.model, m.spec, m.model_edited, m.code, COALESCE(u.n, 0) AS n
      FROM materials m
      LEFT JOIN (${materialUse('OUT')}) u ON u.mid = m.id
     WHERE m.status = 1 AND m.name LIKE ?
     ORDER BY n DESC, m.name
     LIMIT ?`,

  // 出库单「品牌」
  brand: `
    SELECT m.brand AS value, COALESCE(SUM(u.n), 0) AS n
      FROM materials m
      LEFT JOIN (${materialUse('OUT')}) u ON u.mid = m.id
     WHERE m.status = 1 AND COALESCE(m.brand, '') <> '' AND m.brand LIKE ?
     GROUP BY m.brand
     ORDER BY n DESC, m.brand
     LIMIT ?`,

  // 出库单「物料关键词」：名称/编码/型号/规格/品牌/条码都能搜，命中就是候选
  material: `
    SELECT m.name AS value, m.brand, m.model, m.spec, m.model_edited, m.code, COALESCE(u.n, 0) AS n
      FROM materials m
      LEFT JOIN (${materialUse('OUT')}) u ON u.mid = m.id
     WHERE m.status = 1 AND (m.name LIKE ? OR m.code LIKE ? OR m.model LIKE ? OR m.spec LIKE ?
           OR COALESCE(m.brand, '') LIKE ? OR COALESCE(m.barcode, '') LIKE ?)
     ORDER BY n DESC, m.name
     LIMIT ?`,

  // 入库单「物料型号」：型号取值规则与页面一致（人工改过看 model，否则看 spec）
  model: `
    SELECT CASE WHEN m.model_edited = 0 THEN COALESCE(m.spec, '') ELSE COALESCE(m.model, '') END AS value,
           m.name, m.brand, COALESCE(SUM(u.n), 0) AS n
      FROM materials m
      LEFT JOIN (${materialUse('IN')}) u ON u.mid = m.id
     WHERE m.status = 1
       AND CASE WHEN m.model_edited = 0 THEN COALESCE(m.spec, '') ELSE COALESCE(m.model, '') END <> ''
       AND (CASE WHEN m.model_edited = 0 THEN COALESCE(m.spec, '') ELSE COALESCE(m.model, '') END LIKE ?
            OR m.name LIKE ?)
     GROUP BY value
     ORDER BY n DESC, value
     LIMIT ?`,

  // 出库单「销售人员 / 工号」：名字和工号都能搜
  salesperson: `
    SELECT u.name AS value, u.employee_no, COALESCE(x.n, 0) AS n
      FROM users u
      LEFT JOIN (SELECT salesperson_id, COUNT(*) AS n FROM docs
                  WHERE type = 'OUT' AND status <> 'void' GROUP BY salesperson_id) x
        ON x.salesperson_id = u.id
     WHERE u.status = 1 AND (u.name LIKE ? OR COALESCE(u.employee_no, '') LIKE ?)
     ORDER BY n DESC, u.name
     LIMIT ?`
};

/** 每个类型要绑定几个 LIKE 参数 */
const LIKE_COUNT = { customer: 1, supplier: 1, product: 1, brand: 1, material: 6, model: 2, salesperson: 2 };

/** 组装右侧说明文字；没有补充信息时给个使用次数，让「常用」有据可看 */
function noteOf(type, r) {
  if (type === 'customer' || type === 'supplier') {
    return joinNote(r.contact, r.phone) || (Number(r.n) > 0 ? `${r.n} 单` : '');
  }
  if (type === 'product' || type === 'material') {
    // 与页面上的「品牌 · 型号规格」保持一致，选的时候能分清同名不同款
    const spec = Number(r.model_edited) === 0 ? r.spec : r.model;
    return joinNote(r.brand, spec, r.code) || (Number(r.n) > 0 ? `${r.n} 次` : '');
  }
  if (type === 'model') return joinNote(r.brand, r.name) || (Number(r.n) > 0 ? `${r.n} 次` : '');
  if (type === 'salesperson') return joinNote(r.employee_no);
  return '';
}

route('GET', '/api/suggest', async (ctx) => {
  const type = String(ctx.query.type || '').trim();
  const sql = SQL[type];
  if (!sql) return { list: [] };

  const q = cleanQ(ctx.query.q);
  const limit = Math.min(LIMIT_MAX, Math.max(1, Number(ctx.query.limit) || LIMIT_DEF));
  const kw = `%${q}%`;
  const args = [...Array(LIKE_COUNT[type] || 1).fill(kw), limit];

  const rows = db.prepare(sql).all(...args);
  const list = [];
  const seen = new Set();   // 型号/品牌分组后偶尔会有重名，去一下
  for (const r of rows) {
    const value = String(r.value == null ? '' : r.value).trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    list.push({ value, note: noteOf(type, r) });
  }
  return { list };
});
