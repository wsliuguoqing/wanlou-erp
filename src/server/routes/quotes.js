'use strict';
/**
 * 报价单模块
 * - 销售自己开报价单：选客户 → 搜物料自动带默认售价 → 改价 → 打印/导出
 * - 支持用 Excel 模板批量导入报价明细
 * - 每日报价单数量统计
 * - 报价单可一键转合同
 * 报价单不动库存、不进审批流，与原有单据模块完全隔离。
 */
const { route, bad, notFound, forbidden, logAction, pageParams, pageMeta, clampPage } = require('../http-framework');
const { db, now, today } = require('../db');
const { buildXlsx, readTable, S } = require('../xlsx');
const {
  setting, round2, bizSn, materialSnapshot, defaultSalePrice, lastPriceHint, amountInWords,
  sendFile, XLSX_MIME, customerOf, userName, userPhone, scopeSqlForSales
} = require('../biz-common');

const QUOTE_STATUS = { draft: '草稿', sent: '已发出', accepted: '已成交', void: '已作废' };

function quoteItems(quoteId) {
  // 行上存了品牌快照；老数据快照为空时回查物料档案，保证明细里品牌不丢
  return db.prepare(`SELECT qi.*, COALESCE(NULLIF(qi.brand,''), m.brand, '') AS brand
                     FROM quote_items qi LEFT JOIN materials m ON m.id=qi.material_id
                     WHERE qi.quote_id=? ORDER BY qi.id`).all(quoteId);
}

function canSee(ctx, q) {
  if (ctx.user.role !== 'sales') return true;
  return q.created_by === ctx.user.userId || q.salesperson_id === ctx.user.userId;
}

/** 明细规整：物料快照 + 数量单价校验 + 金额计算 */
function prepareItems(items) {
  if (!Array.isArray(items) || !items.length) bad('至少添加一行报价明细');
  return items.map((it, i) => {
    const no = i + 1;
    const qty = Number(it.qty) || 0;
    const price = Number(it.price) || 0;
    if (qty <= 0) bad(`第 ${no} 行数量必须大于 0`);
    if (price < 0) bad(`第 ${no} 行单价不能为负`);
    const snap = it.material_id ? materialSnapshot(it.material_id) : null;
    if (!snap && !String(it.name || '').trim()) bad(`第 ${no} 行请先选择物料`);
    return {
      material_id: snap ? snap.material_id : null,
      name: snap ? snap.name : String(it.name).trim(),
      model: snap ? snap.model : (it.model || ''),
      spec: snap ? snap.spec : (it.spec || ''),
      brand: snap ? snap.brand : (it.brand || ''),
      unit: snap ? snap.unit : (it.unit || ''),
      qty: round3(qty),
      price: round2(price),
      amount: round2(qty * price),
      remark: it.remark || ''
    };
  });
}

function round3(n) { return Math.round((Number(n) || 0) * 1000) / 1000; }

function insertItems(quoteId, rows) {
  const ins = db.prepare(`INSERT INTO quote_items(quote_id,material_id,name,model,spec,brand,unit,qty,price,amount,remark)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const r of rows) {
    ins.run(quoteId, r.material_id, r.name, r.model, r.spec, r.brand, r.unit, r.qty, r.price, r.amount, r.remark);
  }
}

function sumAmount(rows) {
  return round2(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0));
}

function saveQuote(ctx, id) {
  const b = ctx.body || {};
  if (id) ctx.need('quote.edit'); else ctx.need('quote.create');

  const customer = customerOf(Number(b.customer_id));
  if (!customer) bad('请选择客户');
  if (ctx.user.role === 'sales' && customer.salesperson_id && customer.salesperson_id !== ctx.user.userId) {
    forbidden('只能给自己负责的客户报价');
  }
  const rows = prepareItems(b.items);
  const discount = Math.max(0, Number(b.discount) || 0);
  const total = round2(sumAmount(rows) - discount);
  const quoteDate = b.quote_date || today();
  const salesperson = ctx.user.role === 'sales' ? ctx.user.userId : (Number(b.salesperson_id) || ctx.user.userId);
  const status = ['draft', 'sent', 'accepted'].includes(b.status) ? b.status : 'draft';

  let quoteId = id;
  db.exec('BEGIN');
  try {
    if (!quoteId) {
      const sn = bizSn('quotes', 'sn_prefix_QUOTE', 'BJ', quoteDate);
      const r = db.prepare(`INSERT INTO quotes(sn,quote_date,customer_id,contact,phone,address,salesperson_id,
          valid_days,status,total_amount,discount,remark,template_name,created_by,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(sn, quoteDate, customer.id, b.contact || customer.contact || '', b.phone || customer.phone || '',
          b.address || customer.address || '', salesperson,
          Number(b.valid_days) || Number(setting('quote_valid_days', '30')) || 30,
          status, total, discount, b.remark || '', b.template_name || '',
          ctx.user.userId, now(), now());
      quoteId = Number(r.lastInsertRowid);
    } else {
      const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(quoteId);
      if (!q) notFound('报价单不存在');
      if (!canSee(ctx, q)) forbidden('只能修改自己的报价单');
      if (q.status === 'void') bad('已作废的报价单不能修改');
      db.prepare(`UPDATE quotes SET quote_date=?,customer_id=?,contact=?,phone=?,address=?,salesperson_id=?,
                  valid_days=?,status=?,total_amount=?,discount=?,remark=?,template_name=?,updated_at=? WHERE id=?`)
        .run(quoteDate, customer.id, b.contact ?? q.contact, b.phone ?? q.phone, b.address ?? q.address,
          salesperson, Number(b.valid_days) || q.valid_days || 30, status, total, discount,
          b.remark ?? q.remark, b.template_name ?? q.template_name, now(), quoteId);
      db.prepare('DELETE FROM quote_items WHERE quote_id=?').run(quoteId);
    }
    insertItems(quoteId, rows);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  logAction(ctx, id ? 'update' : 'create', 'quote',
    `${id ? '修改' : '新建'}报价单 ${db.prepare('SELECT sn FROM quotes WHERE id=?').get(quoteId).sn}`);
  return { id: quoteId, total_amount: total };
}

/* ==================== 列表 ==================== */
route('GET', '/api/quotes', async (ctx) => {
  ctx.need('quote.view');
  const { keyword = '', status = '', from = '', to = '', customer_id = '' } = ctx.query;
  let where = ' WHERE 1=1';
  const args = [];
  const scope = scopeSqlForSales(ctx, 'q');
  where += scope.sql; args.push(...scope.args);
  if (keyword) {
    where += ' AND (q.sn LIKE ? OR c.name LIKE ? OR q.contact LIKE ?)';
    args.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }
  if (status) { where += ' AND q.status=?'; args.push(status); }
  if (customer_id) { where += ' AND q.customer_id=?'; args.push(Number(customer_id)); }
  if (from) { where += ' AND q.quote_date>=?'; args.push(from); }
  if (to) { where += ' AND q.quote_date<=?'; args.push(to); }

  const base = `FROM quotes q LEFT JOIN customers c ON c.id=q.customer_id`;
  const agg = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(q.total_amount),0) amt ${base}${where}`).get(...args);
  const pg = clampPage(pageParams(ctx.query), agg.n);
  const rows = db.prepare(`SELECT q.*, c.name AS customer_name, u.name AS salesperson_name,
                                  cr.name AS creator_name
                           ${base}
                           LEFT JOIN users u ON u.id=q.salesperson_id
                           LEFT JOIN users cr ON cr.id=q.created_by
                           ${where} ORDER BY q.id DESC LIMIT ? OFFSET ?`)
    .all(...args, pg.size, pg.offset);

  // 统计：今天、本月（按当前用户可见范围，不受筛选条件影响）
  const t = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total_amount),0) amt FROM quotes q
                        WHERE q.quote_date=? AND q.status!='void'${scope.sql}`).get(today(), ...scope.args);
  const month = today().slice(0, 7);
  const m = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total_amount),0) amt FROM quotes q
                        WHERE substr(q.quote_date,1,7)=? AND q.status!='void'${scope.sql}`).get(month, ...scope.args);

  return {
    list: rows.map(r => ({ ...r, statusName: QUOTE_STATUS[r.status] || r.status })),
    page: pageMeta(agg.n, pg),
    totalAmount: round2(agg.amt),
    stats: {
      todayCount: t.n, todayAmount: round2(t.amt),
      monthCount: m.n, monthAmount: round2(m.amt),
      allCount: agg.n
    },
    statusNames: QUOTE_STATUS
  };
});

/* ==================== 每日报价数量统计 ==================== */
route('GET', '/api/quotes/stats', async (ctx) => {
  ctx.need('quote.view');
  let days = parseInt(ctx.query.days, 10);
  if (!Number.isFinite(days) || days < 1) days = 30;
  if (days > 365) days = 365;
  const scope = scopeSqlForSales(ctx, 'q');
  const rows = db.prepare(`SELECT q.quote_date AS date, COUNT(*) AS count, COALESCE(SUM(q.total_amount),0) AS amount
                           FROM quotes q
                           WHERE q.status!='void' AND q.quote_date >= date(?, ?)${scope.sql}
                           GROUP BY q.quote_date ORDER BY q.quote_date`)
    .all(today(), `-${days - 1} days`, ...scope.args);
  const map = new Map(rows.map(r => [r.date, r]));
  // 补齐没有报价的日期，前端画柱状图不会断档。
  // 日期一律按「字符串 + UTC 偏移」推算，避免本地时区把日期算偏一天。
  const list = [];
  const baseDate = new Date(`${today()}T00:00:00Z`);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(baseDate.getTime() - i * 86400e3);
    const key = d.toISOString().slice(0, 10);
    const hit = map.get(key);
    list.push({ date: key, count: hit ? hit.count : 0, amount: hit ? round2(hit.amount) : 0 });
  }
  const total = list.reduce((s, r) => s + r.count, 0);
  const maxCount = list.reduce((s, r) => Math.max(s, r.count), 0);
  return { list, days, total, maxCount, avg: round2(total / days) };
});

/* ==================== 默认售价（选物料时自动带出） ==================== */
route('GET', '/api/quotes/default-price', async (ctx) => {
  ctx.need('quote.view');
  const materialId = Number(ctx.query.material_id);
  if (!materialId) bad('缺少物料');
  const snap = materialSnapshot(materialId);
  if (!snap) notFound('物料不存在');
  const d = defaultSalePrice(materialId);
  return { ...d, unit: snap.unit, name: snap.name, sale_price: snap.sale_price };
});

/* ==================== 上次单价提示（只提示，不自动填入） ==================== */
route('GET', '/api/quotes/price-hint', async (ctx) => {
  ctx.need('quote.view');
  const materialId = Number(ctx.query.material_id);
  if (!materialId) bad('缺少物料');
  const snap = materialSnapshot(materialId);
  if (!snap) notFound('物料不存在');
  return { ...lastPriceHint(materialId, 'quote'), unit: snap.unit, name: snap.name };
});

/* ==================== 报价单模板（Excel） ==================== */
route('GET', '/api/quotes/template', async (ctx) => {
  ctx.need('quote.create');
  const head = ['物料编号', '物料名称', '型号 / 规格', '数量', '单位', '单价', '备注'];
  const rows = [
    [{ v: '报价单导入模板：把下面的明细替换成要报的物料。物料编号和名称填一个即可，单价留空则自动带出默认售价。', s: S.title }],
    [],
    head.map(h => ({ v: h, s: S.head })),
    [{ v: '示例：M0001', s: S.text }, { v: '示例：3M 电工胶带', s: S.text }, { v: '示例：1500# 18mm', s: S.text },
      { v: 10, s: S.int }, { v: '卷', s: S.text }, { v: 5.5, s: S.num }, { v: '示例行，导入时自动跳过', s: S.text }]
  ];
  for (let i = 0; i < 12; i++) rows.push([]);
  const buf = buildXlsx([{
    name: '报价明细',
    cols: [16, 30, 22, 10, 8, 12, 24],
    rows,
    merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 6 } }]
  }]);
  return sendFile(ctx, buf, '报价单导入模板.xlsx', XLSX_MIME);
});

/* ==================== 模板导入 ==================== */
const IMPORT_HEADER = [
  { key: 'code', words: ['编号', '料号'] },
  { key: 'name', words: ['物料', '名称', '产品'] },
  { key: 'model', words: ['型号', '规格'] },
  { key: 'qty', words: ['数量'] },
  { key: 'unit', words: ['单位'] },
  { key: 'price', words: ['单价', '价格'] },
  { key: 'remark', words: ['备注', '说明'] }
];

function headerMap(cells) {
  const map = {};
  cells.forEach((raw, idx) => {
    const text = String(raw || '').replace(/\s/g, '');
    if (!text) return;
    for (const h of IMPORT_HEADER) {
      if (map[h.key] !== undefined) continue;
      if (h.words.some(w => text.includes(w))) { map[h.key] = idx; break; }
    }
  });
  return map;
}

route('POST', '/api/quotes/import', async (ctx) => {
  ctx.need('quote.create');
  const { filename = '', content = '', dryRun = true } = ctx.body || {};
  if (!content) bad('请选择要导入的模板文件');
  const buf = Buffer.from(String(content), 'base64');
  if (!buf.length) bad('文件内容为空');
  if (buf.length > 15 * 1024 * 1024) bad('文件超过 15MB，请拆分后导入');

  let table;
  try { table = readTable(buf, filename); } catch (e) { bad('无法读取文件：' + e.message); }
  if (!Array.isArray(table) || !table.length) bad('文件里没有数据');

  let headerIdx = -1, map = {};
  for (let i = 0; i < table.length; i++) {
    const cells = (table[i] || []).map(c => String(c || ''));
    if (cells.some(c => c.includes('数量')) && cells.some(c => c.includes('物料') || c.includes('名称') || c.includes('产品'))) {
      headerIdx = i; map = headerMap(cells); break;
    }
  }
  if (headerIdx < 0) bad('模板格式不对：没有找到包含「物料」和「数量」的表头行');
  if (map.qty === undefined) bad('模板缺少「数量」列');

  const cell = (row, key) => (map[key] === undefined ? '' : String(row[map[key]] ?? '').trim());
  const rows = [], errors = [];
  for (let i = headerIdx + 1; i < table.length; i++) {
    const r = table[i] || [];
    const code = cell(r, 'code');
    const name = cell(r, 'name');
    const qtyText = cell(r, 'qty');
    const priceText = cell(r, 'price');
    if (!code && !name) continue;
    if (/^示例/.test(code) || /^示例/.test(name)) continue;   // 模板里的示例行不导入
    const qty = Number(qtyText);
    if (!(qty > 0)) { errors.push(`第 ${i + 1} 行：数量必须大于 0`); continue; }

    let mat = null;
    if (code) mat = db.prepare('SELECT * FROM materials WHERE code=?').get(code);
    if (!mat && name) mat = db.prepare('SELECT * FROM materials WHERE name=?').get(name);
    if (!mat && name) mat = db.prepare('SELECT * FROM materials WHERE name LIKE ? ORDER BY id LIMIT 1').get(`%${name}%`);
    if (!mat) { errors.push(`第 ${i + 1} 行：找不到物料「${code || name}」`); continue; }

    const price = Number(priceText) > 0 ? round2(Number(priceText)) : null;
    const d = price === null ? defaultSalePrice(mat.id) : { price, source: '表格填写' };
    const snap = materialSnapshot(mat.id);
    rows.push({
      material_id: mat.id, name: snap.name,
      model: cell(r, 'model') || snap.model,
      unit: snap.unit, qty: round3(qty), price: d.price, priceSource: d.source,
      amount: round2(qty * d.price), remark: cell(r, 'remark')
    });
  }

  if (errors.length) {
    return { aborted: true, errors, rows: [], matched: 0, total: 0 };
  }
  if (!rows.length) bad('文件里没有可导入的明细行');

  const total = sumAmount(rows);
  if (dryRun) {
    return { aborted: false, errors: [], rows, matched: rows.length, total, dryRun: true };
  }

  // 确认导入：按当前选择的客户生成一张报价单
  const customerId = Number(ctx.body.customer_id);
  if (!customerId) bad('导入前请先选择客户');
  ctx.body = {
    ...ctx.body,
    customer_id: customerId,
    items: rows.map(r => ({ material_id: r.material_id, qty: r.qty, price: r.price, remark: r.remark })),
    template_name: filename
  };
  const result = saveQuote(ctx, null);
  return { ...result, sn: db.prepare('SELECT sn FROM quotes WHERE id=?').get(result.id).sn, imported: rows.length };
});

/* ==================== 导出 Excel（可直接打印） ==================== */
route('GET', '/api/quotes/:id/export', async (ctx) => {
  ctx.need('quote.export');
  const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(Number(ctx.params.id));
  if (!q) notFound('报价单不存在');
  if (!canSee(ctx, q)) forbidden('只能导出自己的报价单');
  const items = quoteItems(q.id);
  const customer = customerOf(q.customer_id) || {};
  const buf = quoteSheet({
    quote: q, items, customer,
    salesperson: userName(q.salesperson_id),
    salespersonPhone: userPhone(q.salesperson_id),
    company: {
      name: setting('company_name', '河南万楼商贸有限公司'),
      address: setting('company_address', ''),
      phone: setting('company_phone', '')
    }
  });
  return sendFile(ctx, buf, `报价单_${q.sn}.xlsx`, XLSX_MIME);
});

/**
 * 报价单 Excel
 * 按公司纸质模板排版：抬头居中、收发件左右分栏、明细带框、合计与说明在下，
 * 并预设 A4 一页宽、横向居中、表头每页重复、页脚页码 —— 打开按 Ctrl+P 就能打印，
 * 不用再手工调列宽、缩放和打印区域。
 */
function quoteSheet({ quote, items, customer, salesperson, salespersonPhone, company = {} }) {
  const coName = company.name || '河南万楼商贸有限公司';
  const coAddr = company.address || '';
  const rows = [];
  const merges = [];
  const span = (r, c1, c2) => merges.push({ s: { r, c: c1 }, e: { r, c: c2 } });
  const blank = (h) => { const r = [{ v: '', s: S.plain }]; r._h = h; rows.push(r); };
  /** 左右两栏的一行（标签 + 内容），用于收发件信息 */
  const pair = (left, right) => {
    const row = [
      { v: left, s: S.plain }, { v: '', s: S.plain }, { v: '', s: S.plain }, { v: '', s: S.plain },
      { v: right, s: S.plain }, { v: '', s: S.plain }, { v: '', s: S.plain }, { v: '', s: S.plain }
    ];
    row._h = 20;
    rows.push(row);
    span(rows.length - 1, 0, 3);
    span(rows.length - 1, 4, 7);
  };

  // 抬头
  rows.push(Object.assign([{ v: coName, s: S.title }], { _h: 30 }));
  span(0, 0, 7);
  rows.push(Object.assign([{ v: '报 价 单', s: S.big }], { _h: 34 }));
  span(1, 0, 7);
  blank(8);

  // 收发件信息
  pair(`收件单位：${customer.name || ''}`, `发件单位：${coName}`);
  pair(`收 件 人：${quote.contact || customer.contact || ''}`, `发 件 人：${salesperson || ''}`);
  pair(`电　　话：${quote.phone || customer.phone || ''}`, `电　　话：${salespersonPhone || company.phone || ''}`);
  pair(`日　　期：${quote.quote_date}`, `报价单号：${quote.sn}`);
  blank(6);

  // 明细表头（打印时每页重复这一行）
  const head = ['序号', '产品名称', '型号及规格', '单位', '数量', '单价（RMB）', '合价（RMB）', '备注']
    .map(h => ({ v: h, s: S.head }));
  head._h = 28;
  rows.push(head);
  const headRow = rows.length;

  let sum = 0;
  items.forEach((it, i) => {
    sum += Number(it.amount) || 0;
    const row = [
      { v: i + 1, s: S.textC },
      { v: it.name || '', s: S.text },
      { v: [it.model, it.spec].filter(Boolean).join(' · '), s: S.text },
      { v: it.unit || '', s: S.textC },
      { v: Number(it.qty) || 0, s: S.int },
      { v: Number(it.price) || 0, s: S.money },
      { v: Number(it.amount) || 0, s: S.money },
      { v: it.remark || '', s: S.text }
    ];
    row._h = 22;
    rows.push(row);
  });

  // 合计（右对齐，金额落在「合价」那一列下面）
  const total = (label, val) => {
    const row = [
      { v: label, s: S.sumLbl }, { v: '', s: S.sumLbl }, { v: '', s: S.sumLbl },
      { v: '', s: S.sumLbl }, { v: '', s: S.sumLbl }, { v: '', s: S.sumLbl },
      { v: val, s: S.moneyBold }, { v: '', s: S.sumLbl }
    ];
    row._h = 22;
    rows.push(row);
    span(rows.length - 1, 0, 5);
  };
  total('明细合计：', round2(sum));
  if (Number(quote.discount) > 0) total('优惠：', -round2(quote.discount));
  total('应收合计：', round2(quote.total_amount));

  rows.push(Object.assign([{ v: `金额大写：${amountInWords(quote.total_amount)}`, s: S.plain }], { _h: 22 }));
  span(rows.length - 1, 0, 7);

  // 说明（与原模板一致）
  const note = (text) => { const r = [{ v: text, s: S.note }]; r._h = 18; rows.push(r); };
  note(`报价有效期：${quote.valid_days || 30} 天（自报价之日起算）`);
  note('交货周期：');
  note('3M 一系列产品都有，需要其它的型号请来电咨询');
  note('祝：合作愉快！');
  if (coAddr) note(`地址：${coAddr}`);
  note('备注：以上价格只供参考，超过一周请重新询价');
  if (quote.remark) note(`备注：${quote.remark}`);

  // 签字栏
  blank(18);
  pair('报价人签字：', '客户确认（签字盖章）：');
  pair(`日期：${quote.quote_date}`, '日期：');

  return buildXlsx([{
    name: '报价单',
    cols: [6, 30, 22, 7, 8, 11, 13, 18],
    rows,
    merges,
    printTitles: `${headRow}:${headRow}`,
    printOptions: { horizontalCentered: true },
    margins: { left: 0.55, right: 0.55, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 },
    page: { paperSize: 9, orientation: 'portrait', fitToWidth: 1, fitToHeight: 0 },
    footer: { center: '第 &P 页 / 共 &N 页' }
  }]);
}

/* ==================== 详情 ==================== */
route('GET', '/api/quotes/:id', async (ctx) => {
  ctx.need('quote.view');
  const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(Number(ctx.params.id));
  if (!q) notFound('报价单不存在');
  if (!canSee(ctx, q)) forbidden('只能查看自己的报价单');
  const customer = customerOf(q.customer_id);
  return {
    ...q,
    statusName: QUOTE_STATUS[q.status] || q.status,
    amount_words: amountInWords(q.total_amount),
    items: quoteItems(q.id),
    customer,
    customer_name: customer?.name || '',
    salesperson_name: userName(q.salesperson_id),
    salesperson_phone: userPhone(q.salesperson_id),
    creator_name: userName(q.created_by),
    creator_phone: userPhone(q.created_by),
    // 打印模板抬头用：公司名称 / 地址 / 总机电话，取系统设置
    company: {
      name: setting('company_name', '河南万楼商贸有限公司'),
      address: setting('company_address', ''),
      phone: setting('company_phone', '')
    },
    contract: q.contract_id ? db.prepare('SELECT id,sn,status FROM contracts WHERE id=?').get(q.contract_id) : null
  };
});

/* ==================== 新建 / 修改 / 状态 / 删除 ==================== */
route('POST', '/api/quotes', async (ctx) => saveQuote(ctx, null));

route('PUT', '/api/quotes/:id', async (ctx) => saveQuote(ctx, Number(ctx.params.id)));

route('POST', '/api/quotes/:id/status', async (ctx) => {
  ctx.need('quote.edit');
  const id = Number(ctx.params.id);
  const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(id);
  if (!q) notFound('报价单不存在');
  if (!canSee(ctx, q)) forbidden('只能修改自己的报价单');
  const status = String(ctx.body.status || '');
  if (!['draft', 'sent', 'accepted', 'void'].includes(status)) bad('状态不合法');
  db.prepare('UPDATE quotes SET status=?, updated_at=? WHERE id=?').run(status, now(), id);
  logAction(ctx, 'update', 'quote', `报价单 ${q.sn} 状态改为 ${QUOTE_STATUS[status]}`);
  return { status };
});

route('DELETE', '/api/quotes/:id', async (ctx) => {
  ctx.need('quote.delete');
  const id = Number(ctx.params.id);
  const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(id);
  if (!q) notFound('报价单不存在');
  if (ctx.user.role !== 'admin' && !canSee(ctx, q)) forbidden('只能删除自己的报价单');
  if (q.contract_id) bad('该报价单已生成合同，不能删除；可改为作废');
  db.prepare('DELETE FROM quote_items WHERE quote_id=?').run(id);
  db.prepare('DELETE FROM quotes WHERE id=?').run(id);
  logAction(ctx, 'delete', 'quote', `删除报价单 ${q.sn}`);
  return {};
});

module.exports = { QUOTE_STATUS, quoteItems, quoteSheet, prepareItems };
