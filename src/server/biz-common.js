'use strict';
/**
 * 报价单 / 合同 / 供应商价格表 共用的基础函数。
 * 独立成文件，避免各路由模块互相 require 造成循环依赖。
 */
const { db, today } = require('./db');

function setting(key, def = '') {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return r ? r.value : def;
}

/** 人民币金额大写，合同正文要用 */
function amountInWords(n) {
  const num = Math.abs(Number(n) || 0);
  if (num === 0) return '零元整';
  const digits = '零壹贰叁肆伍陆柒捌玖';
  const units = ['', '拾', '佰', '仟'];
  const bigUnits = ['', '万', '亿', '兆'];
  const intPart = Math.floor(num);
  const decPart = Math.round((num - intPart) * 100);

  let intStr = '';
  if (intPart === 0) intStr = '零';
  else {
    const groups = [];
    let rest = intPart;
    while (rest > 0) { groups.push(rest % 10000); rest = Math.floor(rest / 10000); }
    for (let g = groups.length - 1; g >= 0; g--) {
      const group = groups[g];
      let gs = '';
      let zero = false;
      for (let i = 3; i >= 0; i--) {
        const d = Math.floor(group / Math.pow(10, i)) % 10;
        if (d === 0) { if (gs) zero = true; }
        else {
          if (zero) { gs += '零'; zero = false; }
          gs += digits[d] + units[i];
        }
      }
      if (gs) intStr += gs + bigUnits[g];
      else if (intStr && g > 0) intStr += '零';
    }
    intStr = intStr.replace(/零+$/, '') || '零';
  }

  let out = intStr + '元';
  if (decPart === 0) return out + '整';
  const jiao = Math.floor(decPart / 10), fen = decPart % 10;
  if (jiao) out += digits[jiao] + '角';
  if (fen) out += (jiao ? '' : '零') + digits[fen] + '分';
  return out;
}

const round2 = n => Math.round((Number(n) || 0) * 100) / 100;
const round3 = n => Math.round((Number(n) || 0) * 1000) / 1000;

/**
 * 业务单号：前缀 + 单据日期(YYYYMMDD) + 3 位流水，例如 BJ20261101001
 * table 只允许内部固定值，不做用户输入拼接。
 */
function bizSn(table, prefixKey, fallbackPrefix, date) {
  const prefix = setting(prefixKey, fallbackPrefix) || fallbackPrefix;
  const day = String(date || today()).slice(0, 10).replace(/-/g, '');
  const head = `${prefix}${day}`;
  const row = db.prepare(`SELECT sn FROM ${table} WHERE substr(sn,1,?)=? ORDER BY id DESC LIMIT 1`)
    .get(head.length, head);
  let n = 1;
  if (row) {
    const parsed = parseInt(String(row.sn).slice(head.length), 10);
    if (!isNaN(parsed)) n = parsed + 1;
  }
  return `${head}${String(n).padStart(3, '0')}`;
}

/** 物料快照：报价单/合同要能长期打印，物料改名后旧单据不受影响 */
function materialSnapshot(materialId) {
  const m = db.prepare('SELECT * FROM materials WHERE id=?').get(materialId);
  if (!m) return null;
  const edited = Number(m.model_edited) === 1;
  return {
    material_id: m.id,
    name: m.name,
    model: edited ? (m.model || '') : (m.spec || ''),
    spec: edited ? (m.spec || '') : '',
    brand: m.brand || '',
    unit: m.unit || '',
    type: m.type,
    sub_unit: m.sub_unit || '',
    base_width: m.base_width,
    cost: Number(m.cost) || 0,
    sale_price: Number(m.sale_price) || 0
  };
}

/**
 * 报价默认单价，优先级：
 * 1. 物料档案里维护的「默认售价」
 * 2. 这个物料上一次的报价
 * 3. 上一次已审核出库的成交价
 * 4. 成本 × 1.4（仅作参考，提示核对）
 */
function defaultSalePrice(materialId) {
  const snap = materialSnapshot(materialId);
  if (!snap) return { price: 0, source: '物料不存在' };
  if (snap.sale_price > 0) return { price: round2(snap.sale_price), source: '物料默认售价' };

  const lastQuote = db.prepare(`SELECT i.price FROM quote_items i JOIN quotes q ON q.id=i.quote_id
                                WHERE i.material_id=? AND q.status!='void' AND i.price>0
                                ORDER BY i.id DESC LIMIT 1`).get(materialId);
  if (lastQuote && Number(lastQuote.price) > 0) return { price: round2(lastQuote.price), source: '上次报价' };

  const lastOut = db.prepare(`SELECT i.price FROM doc_items i JOIN docs d ON d.id=i.doc_id
                              WHERE i.material_id=? AND d.type='OUT' AND d.status='approved' AND i.price>0
                              ORDER BY i.id DESC LIMIT 1`).get(materialId);
  if (lastOut && Number(lastOut.price) > 0) return { price: round2(lastOut.price), source: '上次成交价' };

  if (snap.cost > 0) return { price: round2(snap.cost * 1.4), source: '成本×1.4 参考价，请核对' };
  return { price: 0, source: '暂无参考价，请手工填写' };
}

/**
 * 上次单价提示：只给员工参考，不往输入框里填值，必须本人手填。
 * kind = 'quote' 报价单 → 先看这个物料上次报了多少
 * kind = 'out'   出库单 → 先看这个物料上次实际成交多少
 * 都没有时退回物料默认售价、成本×1.4，并如实标注来源，避免员工误当历史价。
 */
function lastPriceHint(materialId, kind = 'quote') {
  const snap = materialSnapshot(materialId);
  if (!snap) return { price: 0, source: '' };

  const lastQuotePrice = () => {
    const r = db.prepare(`SELECT i.price FROM quote_items i JOIN quotes q ON q.id=i.quote_id
                          WHERE i.material_id=? AND q.status!='void' AND i.price>0
                          ORDER BY i.id DESC LIMIT 1`).get(materialId);
    return r && Number(r.price) > 0 ? round2(r.price) : 0;
  };
  const lastOutPrice = () => {
    const r = db.prepare(`SELECT i.price FROM doc_items i JOIN docs d ON d.id=i.doc_id
                          WHERE i.material_id=? AND d.type='OUT' AND d.status='approved' AND i.price>0
                          ORDER BY i.id DESC LIMIT 1`).get(materialId);
    return r && Number(r.price) > 0 ? round2(r.price) : 0;
  };

  const order = kind === 'out'
    ? [['上次成交价', lastOutPrice], ['上次报价', lastQuotePrice]]
    : [['上次报价', lastQuotePrice], ['上次成交价', lastOutPrice]];
  for (const [source, fn] of order) {
    const p = fn();
    if (p > 0) return { price: p, source };
  }
  if (snap.sale_price > 0) return { price: round2(snap.sale_price), source: '默认售价' };
  if (snap.cost > 0) return { price: round2(snap.cost * 1.4), source: '成本参考' };
  return { price: 0, source: '' };
}

/** 下发文件（xlsx / docx 通用） */
function sendFile(ctx, buffer, filename, mime) {
  const encoded = encodeURIComponent(filename);
  ctx.res.writeHead(200, {
    'Content-Type': mime || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Length': buffer.length,
    'Content-Disposition': `attachment; filename="${encoded}"; filename*=UTF-8''${encoded}`,
    'Cache-Control': 'no-store'
  });
  ctx.res.end(buffer);
  return {};
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 客户名称（报价单/合同头部用） */
function customerOf(id) {
  return id ? db.prepare('SELECT * FROM customers WHERE id=?').get(id) : null;
}
function userName(id) {
  return id ? (db.prepare('SELECT name FROM users WHERE id=?').get(id)?.name || '') : '';
}
/** 员工电话：报价单、出库单模板上的「发件人电话」用 */
function userPhone(id) {
  return id ? (db.prepare('SELECT phone FROM users WHERE id=?').get(id)?.phone || '') : '';
}

/** 数据隔离：销售员只能看自己开的 / 自己负责的 */
function scopeSqlForSales(ctx, alias = 'q') {
  if (ctx.user.role !== 'sales') return { sql: '', args: [] };
  return { sql: ` AND (${alias}.created_by=? OR ${alias}.salesperson_id=?)`, args: [ctx.user.userId, ctx.user.userId] };
}

/**
 * 单据归属哪个角色管：
 *   出库单 / 销售退货 → 销售员（客户侧）
 *   入库单 / 采购退货 → 采购员（供应商侧）
 *   盘点单等其它类型不属于任何角色，返回 null 表示不限制。
 *
 * 注意角色名是 purchaser，不是 purchase。之前 docs.js 里写成 'purchase'，
 * 条件永远不成立，采购员能看到所有人的入库单，属于权限漏洞。
 */
function docOwnerRole(type) {
  if (type === 'OUT' || type === 'SRET') return 'sales';
  if (type === 'IN' || type === 'PRET') return 'purchaser';
  return null;
}

/**
 * 当前用户能否访问这张单据（列表/详情/修改/提交/导出统一口径）。
 * opts.allowSalesperson：查看类操作允许「该客户的负责销售」看，改单类操作不允许。
 */
function canAccessDoc(ctx, doc, opts = {}) {
  const owner = docOwnerRole(doc.type);
  if (!owner || ctx.user.role !== owner) return true;
  if (doc.created_by === ctx.user.userId) return true;
  if (opts.allowSalesperson && owner === 'sales' && doc.salesperson_id === ctx.user.userId) return true;
  return false;
}

module.exports = {
  setting, round2, round3, bizSn, materialSnapshot, defaultSalePrice, lastPriceHint, amountInWords,
  sendFile, XLSX_MIME, DOCX_MIME, customerOf, userName, userPhone, scopeSqlForSales,
  docOwnerRole, canAccessDoc
};
