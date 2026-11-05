'use strict';
/**
 * 合同模块
 * - 由报价单自动生成合同（明细、金额、客户信息直接带过来）
 * - 电子签章是单独权限 contract.sign：销售默认没有，需在合同页申请、超管审批开通
 * - 预览/打印走前端 A4 页面，导出走 Word(.docx)
 */
const crypto = require('node:crypto');
const { route, bad, notFound, forbidden, logAction, pageParams, pageMeta, clampPage, clearPermCache } = require('../http-framework');
const { db, now, today } = require('../db');
const { buildDocx, para, table } = require('../docx');
const {
  setting, round2, bizSn, materialSnapshot, sendFile, DOCX_MIME,
  customerOf, userName, scopeSqlForSales, amountInWords
} = require('../biz-common');

const CONTRACT_STATUS = { draft: '草稿', pending_sign: '待签章', signed: '已签章', void: '已作废' };

function contractItems(id) {
  // 行上有品牌快照，老数据为空时回查物料档案
  return db.prepare(`SELECT ci.*, COALESCE(NULLIF(ci.brand,''), m.brand, '') AS brand
                     FROM contract_items ci LEFT JOIN materials m ON m.id=ci.material_id
                     WHERE ci.contract_id=? ORDER BY ci.id`).all(id);
}

function canSee(ctx, c) {
  if (ctx.user.role !== 'sales') return true;
  return c.created_by === ctx.user.userId || c.salesperson_id === ctx.user.userId;
}

function prepareItems(items) {
  if (!Array.isArray(items) || !items.length) bad('合同至少需要一行货物明细');
  return items.map((it, i) => {
    const no = i + 1;
    const qty = Number(it.qty) || 0;
    const price = Number(it.price) || 0;
    if (qty <= 0) bad(`第 ${no} 行数量必须大于 0`);
    if (price < 0) bad(`第 ${no} 行单价不能为负`);
    const snap = it.material_id ? materialSnapshot(it.material_id) : null;
    if (!snap && !String(it.name || '').trim()) bad(`第 ${no} 行请先选择货物`);
    return {
      material_id: snap ? snap.material_id : null,
      name: snap ? snap.name : String(it.name).trim(),
      model: snap ? snap.model : (it.model || ''),
      spec: snap ? snap.spec : (it.spec || ''),
      brand: snap ? snap.brand : (it.brand || ''),
      unit: snap ? snap.unit : (it.unit || ''),
      qty: Math.round(qty * 1000) / 1000,
      price: round2(price),
      amount: round2(qty * price),
      remark: it.remark || ''
    };
  });
}

function insertItems(contractId, rows) {
  const ins = db.prepare(`INSERT INTO contract_items(contract_id,material_id,name,model,spec,brand,unit,qty,price,amount,remark)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const r of rows) {
    ins.run(contractId, r.material_id, r.name, r.model, r.spec, r.brand, r.unit, r.qty, r.price, r.amount, r.remark);
  }
}

function saveContract(ctx, id) {
  const b = ctx.body || {};
  if (id) ctx.need('contract.edit'); else ctx.need('contract.create');

  let quote = null;
  if (!id && b.quote_id) {
    quote = db.prepare('SELECT * FROM quotes WHERE id=?').get(Number(b.quote_id));
    if (!quote) notFound('报价单不存在');
    if (quote.status === 'void') bad('已作废的报价单不能生成合同');
    if (quote.contract_id) {
      const exist = db.prepare('SELECT sn FROM contracts WHERE id=?').get(quote.contract_id);
      if (exist) bad(`该报价单已经生成过合同 ${exist.sn}，请勿重复生成`);
    }
  }

  const customer = customerOf(Number(b.customer_id || quote?.customer_id));
  if (!customer) bad('请选择客户');
  if (ctx.user.role === 'sales' && customer.salesperson_id && customer.salesperson_id !== ctx.user.userId) {
    forbidden('只能给自己负责的客户签合同');
  }

  let rows;
  if (Array.isArray(b.items) && b.items.length) rows = prepareItems(b.items);
  else if (quote) {
    rows = db.prepare('SELECT * FROM quote_items WHERE quote_id=? ORDER BY id').all(quote.id)
      .map(it => ({ ...it }));
    if (!rows.length) bad('报价单没有明细，无法生成合同');
    // 报价单上的优惠要在合同里单独成行，否则合同金额与报价对不上
    if (Number(quote.discount) > 0) {
      rows.push({
        material_id: null, name: '报价优惠', model: '', spec: '', brand: '', unit: '',
        qty: 1, price: -round2(quote.discount), amount: -round2(quote.discount), remark: '报价单优惠'
      });
    }
  } else bad('合同至少需要一行货物明细');

  const amount = round2(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0));
  const contractDate = b.contract_date || today();
  const salesperson = ctx.user.role === 'sales' ? ctx.user.userId : (Number(b.salesperson_id) || ctx.user.userId);
  const title = b.title || `${customer.name} 销售合同`;
  const status = ['draft', 'pending_sign', 'signed'].includes(b.status) ? b.status : 'draft';
  if (status === 'signed' && !ctx.can('contract.sign')) forbidden('没有电子签章权限，请先申请');

  let contractId = id;
  db.exec('BEGIN');
  try {
    if (!contractId) {
      const sn = bizSn('contracts', 'sn_prefix_CONTRACT', 'HT', contractDate);
      const r = db.prepare(`INSERT INTO contracts(sn,contract_date,quote_id,customer_id,title,salesperson_id,amount,
          status,sign_status,delivery_days,pay_terms,warranty,remark,created_by,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(sn, contractDate, quote ? quote.id : (b.quote_id || null), customer.id, title, salesperson, amount,
          status, 'none', Number(b.delivery_days) || 7,
          b.pay_terms || '款到发货，货款结清后安排发货。', b.warranty || '按生产厂家标准执行，质保期内非人为损坏免费更换。',
          b.remark || '', ctx.user.userId, now(), now());
      contractId = Number(r.lastInsertRowid);
      if (quote) db.prepare('UPDATE quotes SET contract_id=? WHERE id=?').run(contractId, quote.id);
    } else {
      const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(contractId);
      if (!c) notFound('合同不存在');
      if (!canSee(ctx, c)) forbidden('只能修改自己的合同');
      if (c.status === 'signed') bad('已签章的合同不能再修改');
      if (c.status === 'void') bad('已作废的合同不能修改');
      db.prepare(`UPDATE contracts SET contract_date=?,customer_id=?,title=?,salesperson_id=?,amount=?,status=?,
                  delivery_days=?,pay_terms=?,warranty=?,remark=?,updated_at=? WHERE id=?`)
        .run(contractDate, customer.id, title, salesperson, amount, status,
          Number(b.delivery_days) || c.delivery_days || 7,
          b.pay_terms ?? c.pay_terms, b.warranty ?? c.warranty, b.remark ?? c.remark, now(), contractId);
      db.prepare('DELETE FROM contract_items WHERE contract_id=?').run(contractId);
    }
    insertItems(contractId, rows);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  logAction(ctx, id ? 'update' : 'create', 'contract',
    `${id ? '修改' : '新建'}合同 ${db.prepare('SELECT sn FROM contracts WHERE id=?').get(contractId).sn}`);
  return { id: contractId, amount };
}

/* ==================== 列表 ==================== */
route('GET', '/api/contracts', async (ctx) => {
  ctx.need('contract.view');
  const { keyword = '', status = '', from = '', to = '', customer_id = '' } = ctx.query;
  let where = ' WHERE 1=1';
  const args = [];
  const scope = scopeSqlForSales(ctx, 'ct');
  where += scope.sql; args.push(...scope.args);
  if (keyword) { where += ' AND (ct.sn LIKE ? OR ct.title LIKE ? OR c.name LIKE ?)'; args.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`); }
  if (status) { where += ' AND ct.status=?'; args.push(status); }
  if (customer_id) { where += ' AND ct.customer_id=?'; args.push(Number(customer_id)); }
  if (from) { where += ' AND ct.contract_date>=?'; args.push(from); }
  if (to) { where += ' AND ct.contract_date<=?'; args.push(to); }

  const base = ' FROM contracts ct LEFT JOIN customers c ON c.id=ct.customer_id';
  const agg = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(ct.amount),0) amt${base}${where}`).get(...args);
  const pg = clampPage(pageParams(ctx.query), agg.n);
  const rows = db.prepare(`SELECT ct.*, c.name AS customer_name, u.name AS salesperson_name,
                                  cr.name AS creator_name, sg.name AS signed_by_name
                           ${base}
                           LEFT JOIN users u ON u.id=ct.salesperson_id
                           LEFT JOIN users cr ON cr.id=ct.created_by
                           LEFT JOIN users sg ON sg.id=ct.signed_by
                           ${where} ORDER BY ct.id DESC LIMIT ? OFFSET ?`)
    .all(...args, pg.size, pg.offset);

  const pending = db.prepare(`SELECT COUNT(*) n FROM contracts ct WHERE ct.status='pending_sign'${scope.sql}`)
    .get(...scope.args).n;

  return {
    list: rows.map(r => ({ ...r, statusName: CONTRACT_STATUS[r.status] || r.status })),
    page: pageMeta(agg.n, pg),
    totalAmount: round2(agg.amt),
    stats: { pendingSign: pending, allCount: agg.n, canSign: ctx.can('contract.sign') },
    statusNames: CONTRACT_STATUS
  };
});

/* ==================== 签章权限：查询 / 申请 ==================== */
route('GET', '/api/contracts/sign-permission', async (ctx) => {
  ctx.need('contract.view');
  const pending = db.prepare("SELECT * FROM sign_requests WHERE user_id=? AND status='pending' ORDER BY id DESC LIMIT 1")
    .get(ctx.user.userId);
  const roleEnabled = !!db.prepare("SELECT enabled FROM role_permissions WHERE role=? AND permission='contract.sign'")
    .get(ctx.user.role)?.enabled;
  return { canSign: ctx.can('contract.sign'), roleEnabled, pending: pending || null };
});

route('POST', '/api/contracts/sign-permission', async (ctx) => {
  ctx.need('contract.view');
  if (ctx.can('contract.sign')) bad('你已经有电子签章权限了');
  const exist = db.prepare("SELECT id FROM sign_requests WHERE user_id=? AND status='pending'").get(ctx.user.userId);
  if (exist) bad('已经提交过申请，请等待超级管理员审批');
  const r = db.prepare(`INSERT INTO sign_requests(user_id,username,name,role,reason,status,created_at)
                        VALUES (?,?,?,?,?, 'pending', ?)`)
    .run(ctx.user.userId, ctx.user.username, ctx.user.name || '', ctx.user.role, ctx.body?.reason || '', now());
  logAction(ctx, 'apply', 'contract', `申请电子签章权限`);
  return { id: Number(r.lastInsertRowid) };
});

route('GET', '/api/sign-requests', async (ctx) => {
  ctx.need('user.manage');
  const rows = db.prepare(`SELECT r.*, h.name AS handler_name FROM sign_requests r
                           LEFT JOIN users h ON h.id=r.handled_by
                           ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.id DESC`).all();
  const roleNames = { sales: '销售员', purchaser: '采购员', finance: '财务', manager: '主管', admin: '超级管理员' };
  return { list: rows.map(r => ({ ...r, roleName: roleNames[r.role] || r.role })) };
});

route('POST', '/api/sign-requests/:id/handle', async (ctx) => {
  ctx.need('user.manage');
  const id = Number(ctx.params.id);
  const req = db.prepare('SELECT * FROM sign_requests WHERE id=?').get(id);
  if (!req) notFound('申请不存在');
  if (req.status !== 'pending') bad('该申请已处理');
  const approve = ctx.body?.approve !== false;
  db.prepare('UPDATE sign_requests SET status=?,handled_by=?,handled_at=?,handle_note=? WHERE id=?')
    .run(approve ? 'approved' : 'rejected', ctx.user.userId, now(), ctx.body?.note || '', id);

  if (approve) {
    // 权限是角色级的：开通后该角色所有账号都能签章
    db.prepare(`INSERT INTO role_permissions(role,permission,enabled) VALUES (?,?,1)
                ON CONFLICT(role,permission) DO UPDATE SET enabled=1`).run(req.role, 'contract.sign');
    clearPermCache();
  }
  logAction(ctx, approve ? 'approve' : 'reject', 'contract',
    `${approve ? '同意' : '拒绝'} ${req.name || req.username} 的电子签章权限申请`);
  return { status: approve ? 'approved' : 'rejected' };
});

/* ==================== 详情 ==================== */
route('GET', '/api/contracts/:id', async (ctx) => {
  ctx.need('contract.view');
  const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(Number(ctx.params.id));
  if (!c) notFound('合同不存在');
  if (!canSee(ctx, c)) forbidden('只能查看自己的合同');
  const customer = customerOf(c.customer_id);
  const quote = c.quote_id ? db.prepare('SELECT id,sn FROM quotes WHERE id=?').get(c.quote_id) : null;
  return {
    ...c,
    statusName: CONTRACT_STATUS[c.status] || c.status,
    amount_words: amountInWords(c.amount),
    items: contractItems(c.id),
    customer,
    customer_name: customer?.name || '',
    salesperson_name: userName(c.salesperson_id),
    creator_name: userName(c.created_by),
    signed_by_name: userName(c.signed_by),
    quote,
    company: {
      name: setting('company_name', '河南万楼商贸有限公司'),
      address: setting('company_address', ''),
      phone: setting('company_phone', ''),
      tax_no: setting('tax_no', '')
    },
    canSign: ctx.can('contract.sign')
  };
});

/* ==================== 新建 / 修改 / 状态 ==================== */
route('POST', '/api/contracts', async (ctx) => saveContract(ctx, null));
route('PUT', '/api/contracts/:id', async (ctx) => saveContract(ctx, Number(ctx.params.id)));

route('POST', '/api/contracts/:id/status', async (ctx) => {
  ctx.need('contract.edit');
  const id = Number(ctx.params.id);
  const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(id);
  if (!c) notFound('合同不存在');
  if (!canSee(ctx, c)) forbidden('只能修改自己的合同');
  if (c.status === 'signed') bad('已签章的合同不能改状态');
  const status = String(ctx.body.status || '');
  if (!['draft', 'pending_sign', 'void'].includes(status)) bad('状态不合法');
  db.prepare('UPDATE contracts SET status=?,updated_at=? WHERE id=?').run(status, now(), id);
  logAction(ctx, 'update', 'contract', `合同 ${c.sn} 状态改为 ${CONTRACT_STATUS[status]}`);
  return { status };
});

/* ==================== 电子签章 ==================== */
route('POST', '/api/contracts/:id/sign', async (ctx) => {
  ctx.need('contract.sign');
  const id = Number(ctx.params.id);
  const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(id);
  if (!c) notFound('合同不存在');
  if (c.status === 'void') bad('已作废的合同不能签章');
  if (c.status === 'signed') bad('该合同已经签章');
  if (!contractItems(id).length) bad('合同没有明细，不能签章');

  const signedAt = now();
  const signNo = 'ES' + crypto.createHash('md5')
    .update(`${c.sn}|${signedAt}|${c.amount}`).digest('hex').slice(0, 12).toUpperCase();
  db.prepare(`UPDATE contracts SET status='signed', sign_status='signed', sign_no=?, signed_at=?,
              signed_by=?, sign_note=?, updated_at=? WHERE id=?`)
    .run(signNo, signedAt, ctx.user.userId, ctx.body?.note || '', signedAt, id);
  logAction(ctx, 'sign', 'contract', `合同 ${c.sn} 完成电子签章 ${signNo}`);
  return { sign_no: signNo, signed_at: signedAt, signed_by_name: ctx.user.name || '' };
});

/* ==================== 导出 Word ==================== */
route('GET', '/api/contracts/:id/export', async (ctx) => {
  ctx.need('contract.export');
  const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(Number(ctx.params.id));
  if (!c) notFound('合同不存在');
  if (!canSee(ctx, c)) forbidden('只能导出自己的合同');
  const customer = customerOf(c.customer_id) || {};
  const items = contractItems(c.id);
  const buf = contractDocx({
    contract: c, items, customer,
    company: {
      name: setting('company_name', '河南万楼商贸有限公司'),
      address: setting('company_address', ''),
      phone: setting('company_phone', ''),
      tax_no: setting('tax_no', '')
    },
    salesperson: userName(c.salesperson_id),
    signedByName: userName(c.signed_by)
  });
  return sendFile(ctx, buf, `销售合同_${c.sn}.docx`, DOCX_MIME);
});

function contractDocx({ contract, items, customer, company, salesperson, signedByName }) {
  const parts = [];
  parts.push(para('销售合同', { align: 'center', bold: true, size: 20, spaceAfter: 200 }));
  parts.push(para(`合同编号：${contract.sn}`, { align: 'right', size: 10.5 }));
  parts.push(para(`签订日期：${contract.contract_date}          签订地点：${company.address || '郑州'}`, { size: 10.5 }));
  parts.push(para('', {}));

  parts.push(para([{ text: '甲方（供方）：', bold: true }, { text: company.name }], { size: 10.5 }));
  parts.push(para(`地址：${company.address || ''}    电话：${company.phone || ''}    税号：${company.tax_no || ''}`, { size: 10.5 }));
  parts.push(para([{ text: '乙方（需方）：', bold: true }, { text: customer.name || '' }], { size: 10.5 }));
  parts.push(para(`联系人：${customer.contact || ''}    电话：${customer.phone || ''}`, { size: 10.5 }));
  parts.push(para(`地址：${customer.address || ''}`, { size: 10.5 }));
  parts.push(para('', {}));
  parts.push(para('经甲乙双方友好协商，就乙方向甲方采购下列货物达成如下协议：', { indent: true, size: 10.5 }));

  const rows = [[
    { text: '序号', bold: true, align: 'center', shade: 'F2F4F2' },
    { text: '货物名称', bold: true, align: 'center', shade: 'F2F4F2' },
    { text: '型号 / 规格', bold: true, align: 'center', shade: 'F2F4F2' },
    { text: '数量', bold: true, align: 'center', shade: 'F2F4F2' },
    { text: '单位', bold: true, align: 'center', shade: 'F2F4F2' },
    { text: '单价(元)', bold: true, align: 'center', shade: 'F2F4F2' },
    { text: '金额(元)', bold: true, align: 'center', shade: 'F2F4F2' }
  ]];
  let sum = 0;
  items.forEach((it, i) => {
    sum += Number(it.amount) || 0;
    rows.push([
      { text: String(i + 1), align: 'center' },
      { text: it.name || '' },
      { text: [it.model, it.spec].filter(Boolean).join(' · ') },
      { text: String(Number(it.qty) || 0), align: 'right' },
      { text: it.unit || '', align: 'center' },
      { text: (Number(it.price) || 0).toFixed(2), align: 'right' },
      { text: (Number(it.amount) || 0).toFixed(2), align: 'right' }
    ]);
  });
  rows.push([
    { text: '合计', bold: true, align: 'center' },
    { text: amountInWords(contract.amount), bold: true, align: 'left' },
    { text: '', }, { text: '', }, { text: '', }, { text: '', },
    { text: (Number(contract.amount) || 0).toFixed(2), bold: true, align: 'right' }
  ]);
  parts.push(table(rows, { widths: [700, 2600, 1900, 900, 700, 1300, 1538], size: 10 }));
  parts.push(para('', {}));

  const clauses = [
    ['一、质量标准', '甲方提供的货物应符合国家相关标准及生产厂家出厂标准，随货提供合格证或质保资料。'],
    ['二、交货方式', `甲方于合同生效后 ${contract.delivery_days || 7} 个工作日内发货，运输方式及运费由双方另行约定。`],
    ['三、付款方式', contract.pay_terms || '款到发货，货款结清后安排发货。'],
    ['四、验收', '乙方收到货物后应及时验收，如有数量或质量问题，应在收货后 7 日内书面通知甲方。'],
    ['五、质量保证', contract.warranty || '按生产厂家标准执行，质保期内非人为损坏免费更换。'],
    ['六、违约责任', '任何一方违约，应赔偿对方因此造成的直接损失；争议协商不成，可向合同签订地人民法院起诉。'],
    ['七、其他', contract.remark || '本合同一式两份，甲乙双方各执一份，自双方签字盖章之日起生效。']
  ];
  for (const [title, text] of clauses) {
    parts.push(para([{ text: title, bold: true }], { size: 10.5, spaceBefore: 80 }));
    parts.push(para(text, { indent: true, size: 10.5 }));
  }

  parts.push(para('', {}));
  parts.push(para('', {}));
  if (contract.sign_status === 'signed') {
    parts.push(para([{ text: '甲方（盖章）：', bold: true }, { text: '（电子签章）', bold: true, color: 'C00000' }], { size: 10.5 }));
    parts.push(para(`签章编号：${contract.sign_no || ''}    签署时间：${contract.signed_at || ''}    签署人：${signedByName || ''}`, { size: 9.5 }));
  } else {
    parts.push(para([{ text: '甲方（盖章）：', bold: true }, { text: '                            经办人：' + salesperson }], { size: 10.5 }));
    parts.push(para('（本页为甲方盖章处，尚未电子签章）', { size: 9.5, color: '808080' }));
  }
  parts.push(para('', {}));
  parts.push(para([{ text: '乙方（盖章）：', bold: true }, { text: '                            经办人：' }], { size: 10.5 }));
  parts.push(para(`日期：${contract.contract_date}                            日期：`, { size: 10.5 }));

  return buildDocx(parts);
}

module.exports = { CONTRACT_STATUS, contractDocx };
