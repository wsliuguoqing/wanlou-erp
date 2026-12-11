'use strict';
/**
 * 开票模块：销售对已审核出库单提开票申请 → 财务按申请开票、上传发票原件（PDF/XML/OFD）→ 完成
 *
 * 设计要点：
 * - 一单一票：同一张出库单可多次申请，每次对应一张发票；申请时把开票资料做快照，
 *   客户档案后来改税号也不影响历史申请。
 * - 金额整单开：申请金额固定取单据的不含税/税额/价税合计，不允许改。
 * - 文件落磁盘（data/files/invoices/年月/），库里只存元数据，避免 PDF 把 .db 撑大。
 * - 状态：pending 待开票 → issued 已开票 / rejected 已驳回；申请人可 cancelled 撤回。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { route, bad, notFound, forbidden, logAction, pageParams, pageMeta, clampPage } = require('../http-framework');
const { db, now, today, DATA_DIR } = require('../db');
const { canAccessDoc } = require('../biz-common');

const STATUS_NAME = { pending: '待开票', issued: '已开票', rejected: '已驳回', cancelled: '已撤回' };
const TYPE_NAME = { special: '增值税专用发票', normal: '增值税普通发票', electronic: '电子普通发票' };
const MAX_FILE = 10 * 1024 * 1024;                       // 单文件 10MB（base64 后约 13.4MB，低于 20MB 请求上限）
const ALLOW_EXT = { '.pdf': 'pdf', '.xml': 'xml', '.ofd': 'ofd', '.png': 'image', '.jpg': 'image', '.jpeg': 'image' };
const MIME = {
  '.pdf': 'application/pdf', '.xml': 'application/xml', '.ofd': 'application/ofd',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg'
};

/* ---------------- 小工具 ---------------- */
function nextInvoiceSn() {
  const prefix = 'KP' + today().replace(/-/g, '');
  const rows = db.prepare('SELECT sn FROM invoice_requests WHERE sn LIKE ?').all(prefix + '%');
  let max = 0;
  for (const r of rows) {
    const tail = String(r.sn).slice(prefix.length);
    if (/^\d+$/.test(tail)) max = Math.max(max, parseInt(tail, 10));
  }
  return prefix + String(max + 1).padStart(3, '0');
}

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

/** 销售只能看与自己有关的申请（自己提的 / 单据业务员是自己 / 单据自己开的） */
function scopeOf(ctx) {
  const u = ctx.user;
  if (u.role === 'sales') {
    return { sql: ' AND (ir.applicant_id = ? OR d.salesperson_id = ? OR d.created_by = ?)', args: [u.userId, u.userId, u.userId] };
  }
  return { sql: '', args: [] };
}

function loadRequest(id) {
  const r = db.prepare(`SELECT ir.*, d.status AS doc_status, d.doc_date, d.total_amount AS doc_amount,
      d.total_tax AS doc_tax, d.tax_mode, d.tax_rate AS doc_tax_rate, d.legacy,
      d.salesperson_id, d.created_by, d.partner_id
    FROM invoice_requests ir LEFT JOIN docs d ON d.id = ir.doc_id WHERE ir.id = ?`).get(id);
  if (!r) notFound('开票申请不存在');
  return r;
}

/** 越权判断：销售只能碰与自己相关的申请 */
function assertVisible(ctx, r) {
  ctx.need('invoice.view');
  if (ctx.user.role !== 'sales') return;
  const mine = Number(r.applicant_id) === ctx.user.userId
    || Number(r.salesperson_id) === ctx.user.userId
    || Number(r.created_by) === ctx.user.userId;
  if (!mine) forbidden('只能查看自己的开票申请');
}

function filesOf(requestId) {
  return db.prepare('SELECT id, request_id, doc_id, kind, filename, mime, size, uploaded_by, created_at FROM invoice_files WHERE request_id=? ORDER BY id').all(requestId);
}

/* ---------------- 列表 ---------------- */
route('GET', '/api/invoices', async (ctx) => {
  ctx.need('invoice.view');
  const { status = '', q = '', from = '', to = '', page } = ctx.query;
  const scope = scopeOf(ctx);

  let where = ' WHERE 1=1' + scope.sql;
  const args = [...scope.args];
  if (status && STATUS_NAME[status]) { where += ' AND ir.status = ?'; args.push(status); }
  if (q) {
    where += ` AND (ir.sn LIKE ? OR ir.doc_sn LIKE ? OR ir.customer_name LIKE ? OR ir.title LIKE ?
                OR ir.tax_no LIKE ? OR ir.invoice_no LIKE ?)`;
    args.push(...Array(6).fill(`%${q}%`));
  }
  if (from) { where += ' AND date(ir.applied_at) >= ?'; args.push(from); }
  if (to) { where += ' AND date(ir.applied_at) <= ?'; args.push(to); }

  const agg = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(ir.amount_total),0) AS amt FROM invoice_requests ir LEFT JOIN docs d ON d.id=ir.doc_id' + where).get(...args);
  const pg = clampPage(pageParams({ ...ctx.query, size: ctx.query.size || 20 }), agg.n);

  const rows = db.prepare(`SELECT ir.*, u.name AS applicant_display
      FROM invoice_requests ir LEFT JOIN docs d ON d.id = ir.doc_id
      LEFT JOIN users u ON u.id = ir.applicant_id` + where + ' ORDER BY ir.id DESC LIMIT ? OFFSET ?')
    .all(...args, pg.size, pg.offset).map(r => ({
      ...r,
      statusName: STATUS_NAME[r.status],
      typeName: TYPE_NAME[r.invoice_type] || '',
      fileCount: db.prepare('SELECT COUNT(*) AS n FROM invoice_files WHERE request_id=?').get(r.id).n
    }));

  // 顶部标签上的数量：按当前权限范围统计，不受状态筛选影响
  const counts = { all: 0, pending: 0, issued: 0, rejected: 0, cancelled: 0 };
  const cs = db.prepare('SELECT ir.status, COUNT(*) AS n FROM invoice_requests ir LEFT JOIN docs d ON d.id=ir.doc_id'
    + ' WHERE 1=1' + scope.sql + ' GROUP BY ir.status').all(...scope.args);
  for (const r of cs) { counts[r.status] = r.n; counts.all += r.n; }

  return { list: rows, page: pageMeta(agg.n, pg), totalAmount: round2(agg.amt), counts, statusNames: STATUS_NAME, typeNames: TYPE_NAME };
});

/* ---------------- 角标 / 看板数字 ---------------- */
route('GET', '/api/invoices/summary', async (ctx) => {
  if (!ctx.can('invoice.view')) return { pending: 0, unread: 0 };
  const scope = scopeOf(ctx);
  const pending = db.prepare('SELECT COUNT(*) AS n FROM invoice_requests ir LEFT JOIN docs d ON d.id=ir.doc_id'
    + " WHERE ir.status='pending'" + scope.sql).get(...scope.args).n;
  const unread = db.prepare('SELECT COUNT(*) AS n FROM invoice_requests ir LEFT JOIN docs d ON d.id=ir.doc_id'
    + " WHERE ir.status='issued' AND COALESCE(ir.seen,0)=0" + scope.sql).get(...scope.args).n;
  return { pending, unread };
});

/* ---------------- 可申请开票的出库单 ---------------- */
route('GET', '/api/invoices/applicable-docs', async (ctx) => {
  ctx.need('invoice.apply');
  const { q = '' } = ctx.query;
  const u = ctx.user;
  let sql = `SELECT d.id, d.sn, d.doc_date, d.total_amount, d.total_tax, d.tax_rate,
      c.name AS customer_name, c.id AS customer_id
    FROM docs d LEFT JOIN customers c ON c.id = d.partner_id
    WHERE d.type='OUT' AND d.status='approved'
      AND COALESCE(d.invoice_status,0) <> 1
      AND NOT EXISTS (SELECT 1 FROM invoice_requests ir WHERE ir.doc_id=d.id AND ir.status='pending')`;
  const args = [];
  if (u.role === 'sales') { sql += ' AND (d.salesperson_id=? OR d.created_by=?)'; args.push(u.userId, u.userId); }
  if (q) { sql += ' AND (d.sn LIKE ? OR c.name LIKE ?)'; args.push(`%${q}%`, `%${q}%`); }
  sql += ' ORDER BY d.doc_date DESC, d.id DESC LIMIT 30';
  const list = db.prepare(sql).all(...args).map(d => ({
    ...d, amount_total: round2((Number(d.total_amount) || 0) + (Number(d.total_tax) || 0))
  }));
  return { list };
});

/* ---------------- 我的待办（看板用） ---------------- */
route('GET', '/api/invoices/todo', async (ctx) => {
  if (!ctx.can('invoice.view')) return { pending: [], unread: [] };
  const scope = scopeOf(ctx);
  const pending = db.prepare(`SELECT ir.id, ir.sn, ir.doc_sn, ir.customer_name, ir.amount_total, ir.applied_at, ir.agent,
      ir.applicant_name FROM invoice_requests ir LEFT JOIN docs d ON d.id=ir.doc_id
      WHERE ir.status='pending'` + scope.sql + ' ORDER BY ir.applied_at LIMIT 6').all(...scope.args);
  const unread = db.prepare(`SELECT ir.id, ir.sn, ir.doc_sn, ir.customer_name, ir.amount_total, ir.invoice_no,
      ir.handled_at FROM invoice_requests ir LEFT JOIN docs d ON d.id=ir.doc_id
      WHERE ir.status='issued' AND COALESCE(ir.seen,0)=0` + scope.sql + ' ORDER BY ir.handled_at DESC LIMIT 6').all(...scope.args);
  return { pending, unread };
});

/* ---------------- 详情 ---------------- */
route('GET', '/api/invoices/:id', async (ctx) => {
  const r = loadRequest(Number(ctx.params.id));
  assertVisible(ctx, r);

  const doc = db.prepare('SELECT * FROM docs WHERE id=?').get(r.doc_id) || {};
  const partner = doc.partner_id ? db.prepare('SELECT * FROM customers WHERE id=?').get(doc.partner_id) : null;
  const items = db.prepare(`SELECT di.*, m.name AS material_name, m.code AS material_code, m.brand AS material_brand,
      m.model AS material_model, m.model_edited AS material_model_edited, m.spec AS material_spec, m.unit
    FROM doc_items di LEFT JOIN materials m ON m.id=di.material_id WHERE di.doc_id=?`).all(r.doc_id);
  const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(r.customer_id || doc.partner_id);

  // 申请人打开详情就算「已看到」开票结果，销售页面的红点随之消失
  if (r.status === 'issued' && Number(r.seen) === 0) {
    const mine = Number(r.applicant_id) === ctx.user.userId || Number(r.salesperson_id) === ctx.user.userId
      || ctx.user.role !== 'sales';
    if (mine) db.prepare('UPDATE invoice_requests SET seen=1 WHERE id=?').run(r.id);
  }

  return {
    request: {
      ...r,
      statusName: STATUS_NAME[r.status],
      typeName: TYPE_NAME[r.invoice_type] || '',
      files: filesOf(r.id)
    },
    doc: {
      id: doc.id, sn: doc.sn, doc_date: doc.doc_date, status: doc.status,
      total_amount: doc.total_amount, total_tax: doc.total_tax, tax_mode: doc.tax_mode,
      invoice_status: doc.invoice_status, remark: doc.remark
    },
    partner: partner || null,
    // 客户档案上现有的开票资料：财务可对比申请快照是否已过期
    customer: customer || null,
    items
  };
});

/* ---------------- 提交申请 ---------------- */
route('POST', '/api/invoices', async (ctx) => {
  ctx.need('invoice.apply');
  const b = ctx.body || {};
  const docId = Number(b.doc_id);
  if (!docId) bad('请选择出库单');
  const doc = db.prepare("SELECT * FROM docs WHERE id=? AND type='OUT'").get(docId);
  if (!doc) notFound('出库单不存在');
  if (doc.status !== 'approved') bad('只有已审核的出库单才能申请开票');
  // 历史迁移单据也要能开票：开票只改 docs.invoice_status，不写库存流水、不动金额，
  // 而老系统留下来的单子恰恰最需要补开发票做账期对账
  if (Number(doc.invoice_status) === 1) bad('这张出库单已经开过票了');
  if (!canAccessDoc(ctx, doc, { allowSalesperson: true })) forbidden('只能为自己的出库单申请开票');

  const open = db.prepare("SELECT id, sn FROM invoice_requests WHERE doc_id=? AND status='pending'").get(docId);
  if (open) bad(`这张单已有一张开票申请（${open.sn}）正在处理中`);

  const title = String(b.title || '').trim();
  if (!title) bad('请填写发票抬头（公司名称）');
  const taxNo = String(b.tax_no || '').trim();
  const type = TYPE_NAME[b.invoice_type] ? b.invoice_type : 'special';
  // 专票必须填税号，普票对企业客户同样需要；这里只做最低限度校验，避免挡住真实业务
  if (type === 'special' && !taxNo) bad('开专用发票必须填写纳税人识别号');

  const amount = round2(doc.total_amount);
  const amountTax = round2(doc.total_tax);
  const amountTotal = round2(amount + amountTax);
  if (amountTotal <= 0) bad('单据金额为 0，无需开票');

  const cust = doc.partner_id ? db.prepare('SELECT name FROM customers WHERE id=?').get(doc.partner_id) : null;
  const ts = now();
  const sn = nextInvoiceSn();
  const info = db.prepare(`INSERT INTO invoice_requests(
      sn, doc_id, doc_sn, customer_id, customer_name, status,
      title, tax_no, reg_addr, reg_phone, bank_name, bank_account,
      invoice_type, tax_rate, amount, amount_tax, amount_total, remark,
      applicant_id, applicant_name, applied_at, agent, seen, created_at)
    VALUES (?,?,?,?,?,'pending', ?,?,?,?,?,?, ?,?,?,?,?,?, ?,?,?,?,0,?)`).run(
    sn, docId, doc.sn, doc.partner_id || null, cust ? cust.name : '', 
    title, taxNo, String(b.reg_addr || '').trim(), String(b.reg_phone || '').trim(),
    String(b.bank_name || '').trim(), String(b.bank_account || '').trim(),
    type, Number(doc.tax_rate) || 0, amount, amountTax, amountTotal, String(b.remark || '').trim(),
    ctx.user.userId, ctx.user.name || '', ts, ctx.user.role === 'sales' ? 0 : 1, ts
  );

  logAction(ctx, 'invoice.apply', 'invoice', `${sn} 申请开票 ${doc.sn}（${amountTotal}）`);
  return { id: Number(info.lastInsertRowid), sn };
});

/* ---------------- 驳回 ---------------- */
route('POST', '/api/invoices/:id/reject', async (ctx) => {
  ctx.need('invoice.manage');
  const r = loadRequest(Number(ctx.params.id));
  if (r.status !== 'pending') bad('只有待开票的申请可以驳回');
  const reason = String((ctx.body || {}).reason || '').trim();
  if (!reason) bad('请填写驳回原因');
  db.prepare("UPDATE invoice_requests SET status='rejected', reject_reason=?, handler_id=?, handler_name=?, handled_at=? WHERE id=?")
    .run(reason, ctx.user.userId, ctx.user.name || '', now(), r.id);
  logAction(ctx, 'invoice.reject', 'invoice', `${r.sn} 驳回：${reason}`);
  return {};
});

/* ---------------- 撤回（申请人自己） ---------------- */
route('POST', '/api/invoices/:id/cancel', async (ctx) => {
  ctx.need('invoice.view');
  const r = loadRequest(Number(ctx.params.id));
  if (r.status !== 'pending') bad('只有待开票的申请可以撤回');
  const mine = Number(r.applicant_id) === ctx.user.userId
    || (ctx.user.role !== 'sales' && ctx.can('invoice.manage'));
  if (!mine) forbidden('只能撤回自己提交的申请');
  db.prepare("UPDATE invoice_requests SET status='cancelled', handled_at=? WHERE id=?").run(now(), r.id);
  logAction(ctx, 'invoice.cancel', 'invoice', `${r.sn} 撤回开票申请`);
  return {};
});

/* ---------------- 上传发票文件 ---------------- */
route('POST', '/api/invoices/:id/files', async (ctx) => {
  ctx.need('invoice.manage');
  const r = loadRequest(Number(ctx.params.id));
  if (!['pending', 'issued'].includes(r.status)) bad('当前状态不能上传发票');
  const b = ctx.body || {};
  const filename = String(b.filename || '').trim();
  const data = String(b.data || '');
  if (!filename || !data) bad('缺少文件内容');
  const ext = path.extname(filename).toLowerCase();
  if (!ALLOW_EXT[ext]) bad('只支持 PDF、XML、OFD、PNG、JPG 格式');
  const buf = Buffer.from(data.includes(',') ? data.slice(data.indexOf(',') + 1) : data, 'base64');
  if (!buf.length) bad('文件内容为空');
  if (buf.length > MAX_FILE) bad('单个文件不能超过 10MB');

  // 按月分目录，文件名用随机串，避免同名覆盖和中文字符编码问题
  const ym = today().slice(0, 7).replace('-', '');
  const dir = path.join(DATA_DIR, 'files', 'invoices', ym);
  fs.mkdirSync(dir, { recursive: true });
  const saved = `${r.sn}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(dir, saved), buf);

  const rel = ['files', 'invoices', ym, saved].join('/');
  const info = db.prepare(`INSERT INTO invoice_files(request_id, doc_id, kind, filename, mime, size, path, uploaded_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(
    r.id, r.doc_id, ALLOW_EXT[ext], filename, MIME[ext] || 'application/octet-stream',
    buf.length, rel, ctx.user.userId, now()
  );
  logAction(ctx, 'invoice.file', 'invoice', `${r.sn} 上传发票文件 ${filename}`);
  return { id: Number(info.lastInsertRowid), size: buf.length, kind: ALLOW_EXT[ext] };
});

route('DELETE', '/api/invoices/files/:fid', async (ctx) => {
  ctx.need('invoice.manage');
  const f = db.prepare('SELECT * FROM invoice_files WHERE id=?').get(Number(ctx.params.fid));
  if (!f) notFound('文件不存在');
  const r = loadRequest(f.request_id);
  if (r.status === 'cancelled') bad('申请已撤回，不能改动文件');
  try { fs.unlinkSync(path.join(DATA_DIR, f.path)); } catch { /* 文件可能已不在，忽略 */ }
  db.prepare('DELETE FROM invoice_files WHERE id=?').run(f.id);
  logAction(ctx, 'invoice.file.del', 'invoice', `${r.sn} 删除发票文件 ${f.filename}`);
  return {};
});

/* ---------------- 下载 / 预览 ---------------- */
route('GET', '/api/invoices/files/:fid', async (ctx) => {
  const f = db.prepare('SELECT * FROM invoice_files WHERE id=?').get(Number(ctx.params.fid));
  if (!f) notFound('文件不存在');
  const r = loadRequest(f.request_id);
  assertVisible(ctx, r);
  const abs = path.join(DATA_DIR, f.path);
  let buf;
  try { buf = fs.readFileSync(abs); } catch { notFound('文件已丢失，请联系财务重新上传'); }

  const inline = ctx.query.inline === '1' && (f.kind === 'pdf' || f.kind === 'image');
  const encoded = encodeURIComponent(f.filename);
  ctx.res.writeHead(200, {
    'Content-Type': f.mime || 'application/octet-stream',
    'Content-Length': buf.length,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${encoded}"; filename*=UTF-8''${encoded}`,
    'Cache-Control': 'no-store'
  });
  ctx.res.end(buf);
  return {};
});

/* ---------------- 完成开票 ---------------- */
route('POST', '/api/invoices/:id/issue', async (ctx) => {
  ctx.need('invoice.manage');
  const r = loadRequest(Number(ctx.params.id));
  if (r.status !== 'pending') bad('只有待开票的申请可以完成开票');
  const b = ctx.body || {};
  const invoiceNo = String(b.invoice_no || '').trim();
  if (!invoiceNo) bad('请填写发票号码');
  const files = filesOf(r.id);
  if (!files.length) bad('请先上传发票文件（PDF 或 XML）');

  const invDate = String(b.invoice_date || '').trim() || today();
  const amount = round2(b.invoice_amount) || r.amount_total;

  // 允许在完成时把修正过的开票资料回写到客户档案，下次申请不用重填
  if (b.sync_customer && r.customer_id) {
    db.prepare(`UPDATE customers SET invoice_title=?, invoice_tax_no=?, invoice_addr=?, invoice_phone=?,
        invoice_bank=?, invoice_account=? WHERE id=?`)
      .run(r.title, r.tax_no, r.reg_addr, r.reg_phone, r.bank_name, r.bank_account, r.customer_id);
  }

  db.prepare(`UPDATE invoice_requests SET status='issued', invoice_no=?, invoice_code=?, invoice_date=?,
      invoice_amount=?, handler_id=?, handler_name=?, handled_at=?, seen=0 WHERE id=?`)
    .run(invoiceNo, String(b.invoice_code || '').trim(), invDate, amount,
      ctx.user.userId, ctx.user.name || '', now(), r.id);
  db.prepare('UPDATE docs SET invoice_status=1 WHERE id=?').run(r.doc_id);

  logAction(ctx, 'invoice.issue', 'invoice', `${r.sn} 完成开票 ${invoiceNo}（${amount}）`);
  return { sn: r.sn, doc_sn: r.doc_sn };
});

module.exports = { STATUS_NAME, TYPE_NAME };
