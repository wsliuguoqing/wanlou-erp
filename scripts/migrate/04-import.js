'use strict';
/**
 * 第 4 步：映射 + 装载。把 stage/ 里的原始数据写进一个**全新的**新系统数据库。
 *
 * 为什么写新库而不是改线上库：出问题时线上业务一秒都没停，删掉 build 目录重跑就行。
 * 校验通过后再用 05-switch.js 原子替换。
 *
 * 用法：
 *   node scripts/migrate/04-import.js            # 重建 build 库并导入
 *   node scripts/migrate/04-import.js --keep     # 保留已有 build 库（调试用）
 *
 * 产物：
 *   data/migrate/build/wanlou.db     导入好的新库
 *   data/migrate/import-report.md    导入报表（条数、金额、异常清单）
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const MIG = path.join(ROOT, 'data', 'migrate');
const STAGE = path.join(MIG, 'stage');
const BUILD = path.join(MIG, 'build');
const KEEP = process.argv.includes('--keep');

/* ==================================================================
 * 映射规则：这里集中所有「老系统 → 新系统」的口径决定，改这里就够了
 * ================================================================== */

/** 基准日：这一天之前的库存作为期初，之前的单据不参与库存流转 */
const BASE_DATE = process.env.MIG_BASE_DATE || '2026-11-01';
/** 期初流水的时间戳要早于基准日，否则收发存报表的「期初」会算成 0 */
const OPENING_AT = new Date(new Date(BASE_DATE + 'T00:00:00+08:00').getTime() - 1000)
  .toISOString().slice(0, 19).replace('T', ' ');

/**
 * 所有迁移账号的初始密码。
 * 不写死在这里——口令属于凭据，写在 .env.migrate（已被 .gitignore 忽略）。
 * 没配就用一个明显需要修改的占位值，避免把真实口令提交进仓库。
 */
function readEnvFile() {
  const env = {};
  const file = path.join(ROOT, '.env.migrate');
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}
const ENV_FILE = readEnvFile();
const INIT_PASSWORD = process.env.MIG_PASSWORD || ENV_FILE.MIG_PASSWORD || 'ChangeMe@2026';
if (INIT_PASSWORD === 'ChangeMe@2026') {
  console.warn('! 没有配置 MIG_PASSWORD，迁移账号的初始密码将使用占位值 ChangeMe@2026，请登录后立即修改');
}

/** 老系统「职务」→ 新系统角色 */
const ROLE_MAP = {
  '管理员': 'admin',
  '管理': 'manager',
  '总经理': 'manager',
  '销售': 'sales',
  '采购': 'purchaser',
  '财务': 'finance',
  '出纳': 'finance',
  '文员': 'finance',
  '库管': 'purchaser'
};

/**
 * 客户级别：老系统 L1/L2 混着 A/B（还有「L1,A」这种手填的脏值）
 * 新系统只有 A/B/C 三档，A 最好。
 * 口径：L1→B，L2→C，显式的 A→A、B→B，空的按 C。
 * 想改直接改这张表。
 */
const LEVEL_MAP = { L1: 'B', L2: 'C', A: 'A', B: 'B', C: 'C' };
const LEVEL_DEFAULT = 'C';

/** 供应商级别：老系统只有 L3，新系统按 A/B/C 分，统一给 B */
const SUPPLIER_LEVEL = 'B';

const t = (s) => (s == null ? '' : String(s)).replace(/[\s\u3000]+/g, ' ').trim();
const num = (s) => {
  const v = Number(String(s == null ? '' : s).replace(/[,，\s]/g, ''));
  return Number.isFinite(v) ? v : 0;
};
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** 客户级别归一：兼容「L1，A」「L1,A」「L1;A」这类脏值，取最高档 */
function normLevel(raw) {
  const s = t(raw);
  if (!s) return LEVEL_DEFAULT;
  const tokens = s.split(/[,，;；\/|]+|\s+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
  const mapped = tokens.map((k) => LEVEL_MAP[k]).filter(Boolean);
  if (!mapped.length) return LEVEL_DEFAULT;
  // A 最好 → 排序取第一个
  return mapped.sort()[0];
}

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

/* ---------------- 准备 build 库 ---------------- */
if (!KEEP) {
  try {
    fs.rmSync(BUILD, { recursive: true, force: true });
  } catch (e) {
    // 最常见原因：预览服务还开着，SQLite 文件被占用删不掉
    throw new Error(`清空 ${path.relative(ROOT, BUILD)} 失败（多半是预览服务还开着占用了数据库）。\n` +
      `请先停掉占用该目录的服务再重跑。原始错误：${e.message}`);
  }
}
fs.mkdirSync(BUILD, { recursive: true });
process.env.WL_DATA_DIR = BUILD;

const { db, hashPassword, now } = require(path.join(ROOT, 'src', 'server', 'db.js'));

const report = {
  startedAt: new Date().toISOString(),
  baseDate: BASE_DATE,
  openingAt: OPENING_AT,
  counts: {},
  anomalies: [],
  skipped: []
};
const note = (msg) => report.anomalies.push(msg);

/* ---------------- 读 stage ---------------- */
const stage = {};
for (const n of ['materials', 'clients', 'suppliers', 'stock', 'units', 'users', 'departments', 'roles']) {
  const f = readJson(path.join(STAGE, n + '.json'), null);
  if (!f) throw new Error(`缺少 stage/${n}.json，先跑 03-extract.js`);
  stage[n] = f;
}

const detail = (dir, id) => readJson(path.join(STAGE, dir, id + '.json'), null);

const ts = now();

/* ---------------- 1. 仓库 ---------------- */
// 老系统只有「郑州公司仓」一个仓，新库种子自带「主仓库」，直接改名沿用，避免出现两个仓
const stockPageRows = stage.stock.rows;
const OLD_WAREHOUSE = '郑州公司仓';
const wh = db.prepare('SELECT id,name FROM warehouses ORDER BY id LIMIT 1').get();
db.prepare('UPDATE warehouses SET name=?, address=?, keeper=? WHERE id=?')
  .run(OLD_WAREHOUSE, '河南省郑州市', '', wh.id);
const WID = wh.id;
report.counts.warehouses = 1;

/* ---------------- 2. 用户 ---------------- */
const userRows = stage.users.rows; // [用户名, 姓名, 操作, 邮箱, 手机号, 职务, 状态]
const oldStaffIdByUser = {};       // 用户名 → 老系统 staff id（详情接口里的 sale_staff_id 是数字 id）
const userMap = {};                // 老系统数字 id → 新系统 id

const insUser = db.prepare(`INSERT INTO users(username,password_hash,name,role,phone,status,created_at)
  VALUES (?,?,?,?,?,?,?)`);

// 先把种子里那个 admin 用真实账号替换掉，避免多出一个没人用的「超级管理员」
db.prepare('DELETE FROM users').run();

for (const r of userRows) {
  const username = t(r.cells[0]);
  const name = t(r.cells[1]);
  const phone = t(r.cells[4]);
  const duty = t(r.cells[5]);
  const enabled = t(r.cells[6]) === '已启用';
  if (!username) { note(`用户缺用户名，跳过：${JSON.stringify(r.cells)}`); continue; }
  const role = ROLE_MAP[duty] || 'sales';
  if (!ROLE_MAP[duty]) note(`用户 ${username} 的职务「${duty}」没有对应角色，先给 sales`);
  const info = insUser.run(username, hashPassword(INIT_PASSWORD), name, role, phone, enabled ? 1 : 0, ts);
  userMap[r.id] = Number(info.lastInsertRowid);
  oldStaffIdByUser[username] = r.id;
}
report.counts.users = userRows.length;
report.counts.usersEnabled = userRows.filter((r) => t(r.cells[6]) === '已启用').length;

/* ---------------- 3. 客户 ---------------- */
const insCustomer = db.prepare(`INSERT INTO customers(code,name,contact,phone,address,salesperson_id,level,remark,status,created_at)
  VALUES (?,?,?,?,?,?,?,?,?,?)`);

let cOK = 0, cDis = 0;
/** 老系统 id → 新系统 id，历史单据要用它找客户/供应商 */
const custIdByOldId = new Map();
const suppIdByOldId = new Map();
const matIdByOldId = new Map();
/** 编号|名称 → 新 id：老系统重号物料靠名称才能区分开 */
const matIdByKey = new Map();
for (const r of stage.clients.rows) {
  const id = r.id;
  const code = t(r.cells[1]);
  const name = t(r.cells[2]);
  const region = t(r.cells[4]);
  const salesName = t(r.cells[5]);
  const remark = t(r.cells[6]);
  const levelRaw = r.cells[7];
  const adminRemark = t(r.cells[8]);
  if (!code || !name) { report.skipped.push(`客户缺编号或名称：${JSON.stringify(r.cells.slice(1, 3))}`); continue; }

  const d = (detail('client-detail', id) || {}).info || {};
  // 收货信息优先：出库单直接要用；合同/开票联系人放进备注，需要时能查到
  const contact = t(d.shipping_contacter) || t(d.contract_contacter) || '';
  const phone = t(d.shipping_phone) || t(d.contract_phone) || t(d.contract_mobile) || '';
  const address = t(d.shipping_address) || t(d.contract_address) || '';

  const extra = [];
  if (region) extra.push(`地区：${region}`);
  if (t(d.contract_contacter) || t(d.contract_phone) || t(d.contract_mobile)) {
    extra.push(`合同联系人：${t(d.contract_contacter)} ${t(d.contract_phone)} ${t(d.contract_mobile)}`.trim());
  }
  if (t(d.contract_email)) extra.push(`合同邮箱：${t(d.contract_email)}`);
  if (t(d.contract_address)) extra.push(`合同地址：${t(d.contract_address)}`);
  if (t(d.invoice_contacter) || t(d.invoice_phone)) {
    extra.push(`开票联系人：${t(d.invoice_contacter)} ${t(d.invoice_phone)}`.trim());
  }
  if (t(d.invoice_address)) extra.push(`开票地址：${t(d.invoice_address)}`);
  if (num(d.credit_amount) > 0) extra.push(`资信：${num(d.credit_amount)} 元 / ${num(d.credit_time)} 天`);
  if (remark) extra.push(`备注：${remark}`);
  if (adminRemark) extra.push(`管理员备注：${adminRemark}`);

  // 负责销售：老系统给的是姓名 + sale_staff_id，优先用 id 精确匹配
  let sid = userMap[d.sale_staff_id] || null;
  if (!sid && salesName) {
    const hit = Object.entries(stage.users.rows).find(([, u]) => t(u.cells[1]) === salesName);
    if (hit) sid = userMap[hit[1].id] || null;
  }
  if (!sid && salesName) note(`客户 ${code} 的负责销售「${salesName}」在用户表里找不到，置空`);

  const disabled = String(d.disabled) === '1';
  if (disabled) cDis++;
  const ci = insCustomer.run(code, name, contact, phone, address, sid, normLevel(levelRaw),
    extra.join('\n'), disabled ? 0 : 1, ts);
  custIdByOldId.set(String(id), Number(ci.lastInsertRowid));
  cOK++;
}
report.counts.customers = cOK;
report.counts.customersDisabled = cDis;

/* ---------------- 4. 供应商 ---------------- */
const insSupplier = db.prepare(`INSERT INTO suppliers(code,name,contact,phone,address,remark,status,created_at,
  region,mobile,email,credit_days,credit_amount,level) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

let sOK = 0;
for (const r of stage.suppliers.rows) {
  const code = t(r.cells[1]);
  const name = t(r.cells[2]);
  const region = t(r.cells[4]);
  const contact = t(r.cells[5]);
  const remark = t(r.cells[6]);
  const adminRemark = t(r.cells[8]);
  if (!code || !name) { report.skipped.push(`供应商缺编号或名称：${JSON.stringify(r.cells.slice(1, 3))}`); continue; }

  const d = (detail('supplier-detail', r.id) || {}).info || {};
  const phone = t(d.mobile) || t(d.phone) || '';
  const address = t(d.address) || '';
  const extra = [];
  if (remark) extra.push(`备注：${remark}`);
  if (adminRemark) extra.push(`管理员备注：${adminRemark}`);

  const sin = insSupplier.run(code, name, t(d.contacter) || contact, phone, address, extra.join('\n'),
    String(d.disabled) === '1' ? 0 : 1, ts,
    region || t(d.region) || '', t(d.mobile) || '', t(d.email) || '',
    num(d.credit_time), num(d.credit_amount), SUPPLIER_LEVEL);
  suppIdByOldId.set(String(r.id), Number(sin.lastInsertRowid));
  sOK++;
}
report.counts.suppliers = sOK;

/* ---------------- 5. 物料 ---------------- */
const insMaterial = db.prepare(`INSERT INTO materials(code,name,brand,spec,unit,type,barcode,base_width,min_waste,
  cut_fee,parent_id,safety_stock,cost,batch_manage,status,created_at,sub_unit,model,model_edited,sale_price)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

// 库存页能给出成本（不含税单价）和报警数，按物料编号建索引
const stockByCode = new Map();
for (const r of stage.stock.rows) {
  const code = t(r.cells[0]);
  if (!code) continue;
  stockByCode.set(code, {
    cost: num(r.cells[12]),
    minStock: num(r.cells[9]),
    maxStock: num(r.cells[10]),
    salePrice: num(r.cells[11]),
    qty: num(r.cells[5])
  });
}

const usedCodes = new Set();
const matIdByCode = new Map();
let mOK = 0, mDis = 0, mDup = 0;
for (const r of stage.materials.rows) {
  let code = t(r.cells[1]);
  const brand = t(r.cells[3]);
  const name = t(r.cells[4]);
  const model = t(r.cells[5]);
  const unit = t(r.cells[6]);
  const status = t(r.cells[7]) === '可用' ? 1 : 0;
  if (!code || !name) { report.skipped.push(`物料缺编号或名称：${JSON.stringify(r.cells.slice(1, 5))}`); continue; }

  // 新系统 code 必须唯一，老系统有重号（同一编号挂两个不同产品），加后缀并留痕
  if (usedCodes.has(code)) {
    const orig = code;
    let n = 2;
    while (usedCodes.has(code + '-' + n)) n++;
    code = orig + '-' + n;
    mDup++;
    note(`物料编号重复：${orig}（${name} / ${model}）→ 导入为 ${code}，请人工确认是否应合并`);
  }
  usedCodes.add(code);

  const s = stockByCode.get(t(r.cells[1])) || {};
  // model_edited=1：老系统的「型号」是人工维护的真实型号，新系统只有在 model_edited=1 时
  // 才把 model 当型号显示（=0 时显示 spec，规格列为空就会整列空白）
  const info = insMaterial.run(
    code, name, brand, '', unit, 'normal', '', null, 10, 0, null,
    s.minStock || 0, s.cost || 0, 0, status, ts, '', model, model ? 1 : 0, s.salePrice || 0
  );
  matIdByCode.set(t(r.cells[1]), Number(info.lastInsertRowid));
  matIdByOldId.set(String(r.id), Number(info.lastInsertRowid));
  matIdByKey.set(t(r.cells[1]) + '|' + name, Number(info.lastInsertRowid));
  if (!status) mDis++;
  mOK++;
}
report.counts.materials = mOK;
report.counts.materialsDisabled = mDis;
report.counts.materialDupFixed = mDup;

/* ---------------- 6. 期初库存 ---------------- */
const insInv = db.prepare('INSERT INTO inventory(material_id,warehouse_id,qty,sub_qty) VALUES (?,?,?,0) ' +
  'ON CONFLICT(material_id,warehouse_id) DO UPDATE SET qty=excluded.qty');
const insLog = db.prepare(`INSERT INTO inventory_logs(material_id,warehouse_id,doc_type,doc_sn,qty_change,
  qty_before,qty_after,cost,amount,remark,operator_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);

let iOK = 0, qtySum = 0, amtSum = 0;
for (const r of stockPageRows) {
  const code = t(r.cells[0]);
  const qty = num(r.cells[5]);
  const cost = num(r.cells[12]);
  const mid = matIdByCode.get(code);
  if (!mid) { note(`库存页的物料 ${code} 在物料表里找不到，跳过`); continue; }
  if (!qty) continue;
  insInv.run(mid, WID, qty);
  insLog.run(mid, WID, 'OPENING', `OPEN-${BASE_DATE}`, qty, 0, qty, cost,
    Math.round(qty * cost * 100) / 100, `老系统期初结转（基准日 ${BASE_DATE}）`, null, OPENING_AT);
  qtySum += qty;
  amtSum += qty * cost;
  iOK++;
}
report.counts.inventoryRows = iOK;
report.counts.inventoryQty = Math.round(qtySum * 1000) / 1000;
report.counts.inventoryAmount = Math.round(amtSum * 100) / 100;

/* ---------------- 7. 历史单据（只读档案） ----------------
 * 为什么要单独一层：期初库存已经包含历史上所有出入库的净结果（来自老系统库存页的当前数量），
 * 所以历史单据绝不能再走一遍库存流转，否则库存翻倍。这里只把单据头 + 明细落成档案：
 *   - legacy=1，前端/接口一律只读，不能改、不能提交、不能审核、不能作废
 *   - 不写 inventory_logs / stock_effects，不影响成本、库存、应收应付
 *   - 金额统一用**不含税**口径，与库存成本、毛利口径一致；含税金额与税率写进备注
 * 老系统此刻还在用，重跑 03b 再跑本步骤即可增量补齐。
 * ---------------------------------------------------------- */
const DDIR = path.join(STAGE, 'doc-detail');
const STATUS_MAP = { '1': 'approved', '0': 'pending', '-1': 'rejected' };
const staffIdByName = new Map(stage.users.rows.map((r) => [t(r.cells[1]), r.id]));

const insDoc = db.prepare(`INSERT INTO docs(type,sn,doc_date,partner_id,warehouse_id,contract_sn,
  salesperson_id,status,total_amount,total_cost,total_tax,tax_mode,tax_rate,paid_amount,pay_status,invoice_status,carrier,
  receiver,receiver_phone,receiver_addr,remark,created_by,created_at,submitted_at,audited_by,
  audited_at,audit_reason,legacy) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`);
const insDocItem = db.prepare(`INSERT INTO doc_items(doc_id,material_id,qty,price,amount,cost_price,
  cost_amount,batch_no,remark,tax_rate,price_tax,amount_tax) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);

/** 收货信息老系统是一整串「姓名，电话，地址」，尽量拆回三个字段 */
function splitReceiver(raw) {
  const s = t(raw);
  if (!s) return { name: '', phone: '', addr: '' };
  const parts = s.split(/[，,]/).map((x) => x.trim()).filter(Boolean);
  const phoneIdx = parts.findIndex((p) => /^[0-9\-+ ]{6,}$/.test(p));
  if (phoneIdx === 0) return { name: '', phone: parts[0], addr: parts.slice(1).join('，') };
  if (phoneIdx > 0) return { name: parts[0], phone: parts[phoneIdx], addr: parts.slice(phoneIdx + 1).join('，') };
  return { name: parts[0] || '', phone: '', addr: parts.slice(1).join('，') };
}

const docStat = { docs: 0, items: 0, noPartner: 0, noMat: 0, emptyDoc: 0, byType: {}, byStatus: {} };
const docSnSeen = new Set();

if (fs.existsSync(DDIR)) {
  for (const kind of ['in', 'out']) {
    const files = fs.readdirSync(DDIR).filter((f) => f.startsWith(kind + '-'))
      .sort((a, b) => Number(a.slice(kind.length + 1, -5)) - Number(b.slice(kind.length + 1, -5)));
    for (const f of files) {
      const j = readJson(path.join(DDIR, f), null);
      if (!j) continue;

      const type = kind === 'in' ? 'IN' : 'OUT';
      const sn = t(j.storage_sn);
      const date = t(j.storage_date);
      if (!sn || !date) { note(`历史单据 ${f} 缺单号或日期，跳过`); continue; }
      if (docSnSeen.has(sn)) { note(`历史单据单号重复：${sn}，跳过后者`); continue; }
      docSnSeen.add(sn);

      // 往来单位
      let partnerId = null;
      if (kind === 'in') {
        partnerId = suppIdByOldId.get(t(j.supplier_id)) || null;
        if (!partnerId) docStat.noPartner++;
      } else {
        partnerId = custIdByOldId.get(t(j.client_id)) || null;
        if (!partnerId) docStat.noPartner++;
      }

      // 业务员 / 经手人
      let salesId = null;
      if (kind === 'out') {
        salesId = userMap[t(j.salesperson_id)] || userMap[staffIdByName.get(t(j.salesperson_name))] || null;
      } else {
        salesId = userMap[t(j.create_staff_id)] || null;
        if (!salesId && t(j.create_staff_name)) salesId = userMap[staffIdByName.get(t(j.create_staff_name))] || null;
      }

      // 审核信息：最后一条「通过」的流水
      const wf = Array.isArray(j.workflow) ? j.workflow : [];
      const pass = wf.filter((w) => String(w.audit_result) === '1').pop();
      const deny = wf.filter((w) => String(w.audit_result) === '-1').pop();
      const status = STATUS_MAP[String(j.status)] || 'approved';
      const auditedAt = pass ? t(pass.audit_time) || null : null;
      const auditedBy = pass ? userMap[staffIdByName.get(t(pass.audit_staff))] || null : null;
      const auditReason = deny ? t(deny.audit_reason) : '';

      // 金额：total_amount 存不含税（成本/毛利口径），税额单独存 total_tax。
      // 老系统开单时按含税价录入的最多（价税合计是业务员实际填的那个数），
      // 所以税率大于 0 的历史单据按「含税」口径展示，单面看到的就是当年的数。
      const amount = num(j.no_tax_sum_price);
      const cost = kind === 'out' ? num(j.no_tax_sum_cost) : 0;
      const taxAmount = num(j.tax_sum_price);
      const taxRate = num(j.tax_rate);
      const totalTax = round2(taxAmount - amount);
      const taxMode = taxRate > 0 ? 'incl' : 'excl';

      const meta = [];
      meta.push(`老系统迁移单据（原单号 ${sn}，${kind === 'in' ? '入库' : '出库'}）`);
      const origType = kind === 'in' ? t(j.storage_in_type_show) : t(j.storage_out_type_show);
      if (origType && origType !== (kind === 'in' ? '正常入库' : '正常出库')) meta.push(`原单类型：${origType}`);
      if (kind === 'out' && t(j.invoice_status_show)) meta.push(`开票：${t(j.invoice_status_show)}`);
      if (t(j.remark)) meta.push(`原备注：${t(j.remark)}`);
      if (auditReason) meta.push(`驳回原因：${auditReason}`);

      const rc = kind === 'out' ? splitReceiver(j.receiving_info) : { name: '', phone: '', addr: '' };

      const di = insDoc.run(
        type, sn, date, partnerId, WID,
        t(kind === 'in' ? j.purchase_contract_sn : j.sale_contract_sn) || null,
        salesId, status, round2(amount), round2(cost), totalTax, taxMode, round2(taxRate), 0, 'unpaid',
        Number(j.invoice_status) || 0,
        kind === 'out' ? t(j.logistics_company) : '',
        rc.name, rc.phone, rc.addr,
        meta.join('\n'),
        salesId, t(j.create_time) || date + ' 00:00:00', t(j.create_time) || date + ' 00:00:00',
        auditedBy, auditedAt, auditReason || null
      );
      const docId = Number(di.lastInsertRowid);

      // 明细
      const details = Array.isArray(j.details) ? j.details : [];
      if (!details.length) docStat.emptyDoc++;
      for (const d of details) {
        const msn = t(d.material_sn);
        const mname = t(d.material_name);
        const mid = matIdByKey.get(msn + '|' + mname) || matIdByCode.get(msn)
          || matIdByOldId.get(t(d.material_id));
        if (!mid) {
          docStat.noMat++;
          if (docStat.noMat <= 20) note(`历史单据 ${sn} 的物料「${msn} ${mname}」在新系统找不到，该行未导入`);
          continue;
        }
        const qty = num(d.material_number);
        const price = num(d.no_tax_unit_price);
        const lineAmt = num(d.no_tax_sum_price);
        const lineCost = kind === 'out' ? num(d.no_tax_sum_cost) : 0;
        // 行级含税价与税额也一并存下来，单面上才能按含税口径还原当时的单价
        const priceTax = num(d.tax_unit_price);
        const lineTax = round2(num(d.tax_sum_price) - lineAmt);
        insDocItem.run(docId, mid, qty, price, lineAmt,
          qty ? round2(lineCost / qty) : 0, lineCost,
          '', t(d.remark) || '',
          round2(num(d.tax_rate) || taxRate), priceTax, lineTax);
        docStat.items++;
      }

      docStat.docs++;
      docStat.byType[type] = (docStat.byType[type] || 0) + 1;
      docStat.byStatus[status] = (docStat.byStatus[status] || 0) + 1;
    }
  }
}

report.counts.legacyDocs = docStat.docs;
report.counts.legacyItems = docStat.items;
report.counts.legacyByType = docStat.byType;
report.counts.legacyByStatus = docStat.byStatus;
if (docStat.noPartner) note(`历史单据中 ${docStat.noPartner} 张的客户/供应商没匹配上，往来单位置空`);
if (docStat.noMat) note(`历史单据中 ${docStat.noMat} 行明细的物料没匹配上，未导入`);
if (docStat.emptyDoc) note(`历史单据中 ${docStat.emptyDoc} 张没有明细行`);

/* ---------------- 8. 收尾 ---------------- */
db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('migrated_from','SUM进销存 psi.sumdz.cn')").run();
db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('migrated_at',?)").run(new Date().toISOString());
db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('migrate_base_date',?)").run(BASE_DATE);

report.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(MIG, 'import-report.json'), JSON.stringify(report, null, 2));

const lines = [
  '# 数据迁移报告',
  '',
  `- 执行时间：${report.startedAt}`,
  `- 期初基准日：${BASE_DATE}（期初流水时间 ${OPENING_AT}）`,
  `- 初始密码：所有迁移账号统一为 \`${INIT_PASSWORD}\`，请登录后立即修改`,
  '',
  '## 导入条数',
  '',
  '| 对象 | 数量 |',
  '|---|---|',
  `| 仓库 | ${report.counts.warehouses} |`,
  `| 用户 | ${report.counts.users}（启用 ${report.counts.usersEnabled}） |`,
  `| 客户 | ${report.counts.customers}（停用 ${report.counts.customersDisabled}） |`,
  `| 供应商 | ${report.counts.suppliers} |`,
  `| 物料 | ${report.counts.materials}（停用 ${report.counts.materialsDisabled}） |`,
  `| 期初库存 | ${report.counts.inventoryRows} 个物料，合计 ${report.counts.inventoryQty} 单位 |`,
  `| 期初金额 | ${report.counts.inventoryAmount} 元 |`,
  `| 历史单据 | ${report.counts.legacyDocs} 张（入库 ${(report.counts.legacyByType || {}).IN || 0} / 出库 ${(report.counts.legacyByType || {}).OUT || 0}），明细 ${report.counts.legacyItems} 行 |`,
  '',
  '## 历史单据口径',
  '',
  '- 只读档案：`docs.legacy=1`，不可编辑、提交、审核、作废，也不会产生任何库存变动。',
  '- 期初库存已包含历史出入库的净结果，历史单据若再走一遍流转会导致库存翻倍，因此刻意隔离。',
  '- 金额为**不含税**口径（与库存成本、毛利一致），含税金额与税率写在各单据备注里。',
  '- 不参与应收/应付余额计算：老系统没有收款记录，算进去会得到「历史全部未收」的假数字，应收从切换日起算。',
  '',
  '## 需要人工确认',
  '',
  ...(report.anomalies.length ? report.anomalies.map((a) => '- ' + a) : ['- 无']),
  '',
  '## 跳过的记录',
  '',
  ...(report.skipped.length ? report.skipped.map((a) => '- ' + a) : ['- 无'])
];
fs.writeFileSync(path.join(MIG, 'import-report.md'), lines.join('\n'));

console.log('\n===== 导入完成 =====');
console.log(JSON.stringify(report.counts, null, 2));
console.log(`\n异常 ${report.anomalies.length} 条，跳过 ${report.skipped.length} 条`);
if (report.anomalies.length) report.anomalies.slice(0, 10).forEach((a) => console.log('  ! ' + a));
console.log('\n报表：data/migrate/import-report.md');
console.log('新库：data/migrate/build/wanlou.db');
