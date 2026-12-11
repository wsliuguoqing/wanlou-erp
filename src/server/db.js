'use strict';
/**
 * 数据库层：schema 定义 + 初始化种子数据
 * 使用 Node 22 内置 node:sqlite，无需安装任何依赖
 */
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');

const DATA_DIR = process.env.WL_DATA_DIR || path.join(__dirname, '..', '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'wanlou.db');

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,                -- sales|purchaser|finance|manager|admin
  phone TEXT,
  status INTEGER NOT NULL DEFAULT 1, -- 1启用 0停用
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT NOT NULL,
  permission TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (role, permission)
);

CREATE TABLE IF NOT EXISTS warehouses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  address TEXT,
  keeper TEXT,
  status INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  contact TEXT,
  phone TEXT,
  address TEXT,
  salesperson_id INTEGER,
  level TEXT DEFAULT 'C',
  remark TEXT,
  status INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  contact TEXT,
  phone TEXT,
  address TEXT,
  remark TEXT,
  status INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- 物料：type = normal 普通 | master 母卷 | sub 子卷 | waste 料头 | product 成品
CREATE TABLE IF NOT EXISTS materials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  model TEXT DEFAULT '',
  model_edited INTEGER NOT NULL DEFAULT 0,
  brand TEXT,
  spec TEXT,
  unit TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'normal',
  barcode TEXT,
  base_width REAL,          -- 母卷原始宽度 mm
  min_waste REAL DEFAULT 10,-- 料头阈值 mm
  cut_fee REAL DEFAULT 0,   -- 分切费 元/卷
  parent_id INTEGER,        -- 子卷指向母卷
  safety_stock REAL DEFAULT 0,
  cost REAL DEFAULT 0,      -- 移动加权平均成本
  batch_manage INTEGER DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- 普通/子卷/成品的库存数量（按物料+仓库）
CREATE TABLE IF NOT EXISTS inventory (
  material_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  qty REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (material_id, warehouse_id)
);

-- 母卷：每一支物理卷单独一行，记录剩余宽度
CREATE TABLE IF NOT EXISTS rolls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  material_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  batch_no TEXT,
  width_total REAL NOT NULL,
  width_used REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,   -- 该支母卷的成本
  status TEXT NOT NULL DEFAULT 'open', -- open | waste(料头) | used
  created_at TEXT NOT NULL
);

-- 单据：出库/入库/销售退货/采购退货/盘点 统一表
CREATE TABLE IF NOT EXISTS docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,        -- OUT|IN|SRET|PRET|CHECK
  sn TEXT NOT NULL UNIQUE,
  doc_date TEXT NOT NULL,
  partner_id INTEGER,        -- 客户或供应商 id
  warehouse_id INTEGER NOT NULL,
  contract_sn TEXT,
  salesperson_id INTEGER,
  status TEXT NOT NULL DEFAULT 'draft', -- draft|pending|approved|rejected|void
  total_amount REAL DEFAULT 0,
  total_cost REAL DEFAULT 0,
  paid_amount REAL DEFAULT 0,
  pay_status TEXT DEFAULT 'unpaid',     -- unpaid|partial|paid
  invoice_status INTEGER DEFAULT 0,     -- 0未开 1已开 2随货开
  carrier TEXT,
  receiver TEXT,
  receiver_phone TEXT,
  receiver_addr TEXT,
  remark TEXT,
  source_doc_id INTEGER,     -- 退货关联的原单
  created_by INTEGER,
  created_at TEXT NOT NULL,
  submitted_at TEXT,
  audited_by INTEGER,
  audited_at TEXT,
  audit_reason TEXT,
  void_reason TEXT
);

CREATE TABLE IF NOT EXISTS doc_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL,
  material_id INTEGER NOT NULL,
  qty REAL NOT NULL DEFAULT 0,
  price REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL DEFAULT 0,
  cost_price REAL DEFAULT 0,
  cost_amount REAL DEFAULT 0,
  cut_width REAL,            -- 母卷分切宽度
  cut_qty REAL,              -- 分切出的卷数
  batch_no TEXT,
  remark TEXT
);

CREATE TABLE IF NOT EXISTS inventory_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  material_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  doc_type TEXT,
  doc_sn TEXT,
  qty_change REAL NOT NULL,
  qty_before REAL NOT NULL,
  qty_after REAL NOT NULL,
  cost REAL,
  amount REAL,
  remark TEXT,
  operator_id INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,       -- receive 收款 | pay 付款
  partner_id INTEGER NOT NULL,
  pay_date TEXT NOT NULL,
  amount REAL NOT NULL,
  method TEXT,
  remark TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL,
  doc_id INTEGER NOT NULL,
  amount REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS operation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  username TEXT,
  action TEXT,
  module TEXT,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

/* ---------------- AI 营销话术库 ----------------
 * 超管在设置页点「请求 AI 生成」拿 50 条，逐条编辑确认后整批入库。
 * 只追加不删除：每次保存都是一批新的，老批次留着备查、也能被循环使用。
 * 员工登录页按「本周第几个工作日」取当天那 10 条（周一 1-10、周二 11-20…），
 * 周末随机抽 10 条。这样一批 50 条正好覆盖一周 5 个工作日。
 */
CREATE TABLE IF NOT EXISTS ai_copies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  tag TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_copies_batch ON ai_copies(batch_id, seq);

/* ---------------- 报价单 ----------------
 * 独立于 docs 表：报价不动库存、不走审批流，避免影响原有单据逻辑。
 * 物料名称/型号/单位在下单时做快照，物料改名或停用后旧报价单仍能正确打印。
 */
CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sn TEXT NOT NULL UNIQUE,
  quote_date TEXT NOT NULL,
  customer_id INTEGER,
  contact TEXT,
  phone TEXT,
  address TEXT,
  salesperson_id INTEGER,
  valid_days INTEGER DEFAULT 30,
  status TEXT NOT NULL DEFAULT 'draft',   -- draft 草稿 | sent 已发出 | accepted 已成交 | void 作废
  total_amount REAL DEFAULT 0,
  discount REAL DEFAULT 0,
  remark TEXT,
  template_name TEXT,
  contract_id INTEGER,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS quote_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quote_id INTEGER NOT NULL,
  material_id INTEGER,
  name TEXT,
  model TEXT,
  spec TEXT,
  brand TEXT,
  unit TEXT,
  qty REAL NOT NULL DEFAULT 0,
  price REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL DEFAULT 0,
  remark TEXT
);

/* ---------------- 合同 ----------------
 * 由报价单生成，或手工新建。电子签章单独授权（contract.sign）。
 */
CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sn TEXT NOT NULL UNIQUE,
  contract_date TEXT NOT NULL,
  quote_id INTEGER,
  customer_id INTEGER,
  title TEXT,
  salesperson_id INTEGER,
  amount REAL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft',   -- draft 草稿 | pending_sign 待签章 | signed 已签章 | void 作废
  sign_status TEXT DEFAULT 'none',        -- none | signed
  sign_no TEXT,
  signed_at TEXT,
  signed_by INTEGER,
  sign_note TEXT,
  delivery_days INTEGER DEFAULT 7,
  pay_terms TEXT,
  warranty TEXT,
  remark TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS contract_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contract_id INTEGER NOT NULL,
  material_id INTEGER,
  name TEXT,
  model TEXT,
  spec TEXT,
  brand TEXT,
  unit TEXT,
  qty REAL NOT NULL DEFAULT 0,
  price REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL DEFAULT 0,
  remark TEXT
);

/* 电子签章权限申请：销售默认没有签章权限，申请后由超管审批开通 */
CREATE TABLE IF NOT EXISTS sign_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  username TEXT,
  name TEXT,
  role TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
  handled_by INTEGER,
  handled_at TEXT,
  handle_note TEXT,
  created_at TEXT NOT NULL
);

/* ---------------- 供应商物料价格表 ----------------
 * 同一供应商 + 同一物料只有一条当前价，改价写一条历史，便于追溯涨价降价。
 */
CREATE TABLE IF NOT EXISTS supplier_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER NOT NULL,
  material_id INTEGER NOT NULL,
  price REAL NOT NULL DEFAULT 0,
  min_qty REAL DEFAULT 1,
  lead_days INTEGER DEFAULT 0,
  tax_rate REAL DEFAULT 13,
  effective_date TEXT,
  remark TEXT,
  status INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_by INTEGER,
  updated_at TEXT,
  UNIQUE(supplier_id, material_id)
);

CREATE TABLE IF NOT EXISTS supplier_price_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  price_id INTEGER,
  supplier_id INTEGER,
  material_id INTEGER,
  old_price REAL,
  new_price REAL,
  changed_by INTEGER,
  changed_at TEXT,
  remark TEXT
);

/* ---------------- 客户跟进 ----------------
 * 客户档案上的跟进进度/意向度/来源是当前值，这里保留每一次跟进记录。
 */
CREATE TABLE IF NOT EXISTS customer_follows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  follow_date TEXT NOT NULL,
  stage TEXT,
  intent TEXT,
  result TEXT,
  content TEXT,
  next_date TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);

/* ---------------- 开票申请 ----------------
 * 销售对已审核的出库单提开票申请，财务按申请开票并上传发票文件（PDF/XML/OFD）。
 * 一单一票：同一张出库单可以分多次申请，每次对应一张发票。
 * 开票资料在申请时做快照：客户档案后改了税号，历史申请仍按当时的资料留档。
 */
CREATE TABLE IF NOT EXISTS invoice_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sn TEXT NOT NULL UNIQUE,                    -- KP20261211001
  doc_id INTEGER NOT NULL,
  doc_sn TEXT NOT NULL DEFAULT '',            -- 单据号快照
  customer_id INTEGER,
  customer_name TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',     -- pending 待开票 | issued 已开票 | rejected 已驳回 | cancelled 已撤回
  title TEXT NOT NULL DEFAULT '',             -- 公司名称（发票抬头）
  tax_no TEXT DEFAULT '',
  reg_addr TEXT DEFAULT '',                   -- 注册地址
  reg_phone TEXT DEFAULT '',                  -- 注册电话
  bank_name TEXT DEFAULT '',
  bank_account TEXT DEFAULT '',
  invoice_type TEXT DEFAULT 'special',        -- special 专票 | normal 普票 | electronic 电子普票
  tax_rate REAL DEFAULT 0,
  amount REAL DEFAULT 0,                      -- 不含税金额
  amount_tax REAL DEFAULT 0,                  -- 税额
  amount_total REAL DEFAULT 0,                -- 价税合计（申请开票金额）
  remark TEXT DEFAULT '',
  applicant_id INTEGER,
  applicant_name TEXT DEFAULT '',
  applied_at TEXT,
  agent INTEGER NOT NULL DEFAULT 0,           -- 1 = 主管代提
  handler_id INTEGER,
  handler_name TEXT DEFAULT '',
  handled_at TEXT,
  reject_reason TEXT DEFAULT '',
  invoice_no TEXT DEFAULT '',                 -- 发票号码
  invoice_code TEXT DEFAULT '',               -- 发票代码（纸质专票才有）
  invoice_date TEXT DEFAULT '',
  invoice_amount REAL DEFAULT 0,              -- 实开价税合计
  seen INTEGER NOT NULL DEFAULT 0,            -- 销售是否已看到开票结果（红点用）
  created_at TEXT NOT NULL
);

/* 发票文件：磁盘存原件，库里只留元数据（PDF 几百 KB 塞进库会拖慢备份） */
CREATE TABLE IF NOT EXISTS invoice_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL,
  doc_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'pdf',           -- pdf | xml | ofd | image | other
  filename TEXT NOT NULL,
  mime TEXT DEFAULT '',
  size INTEGER DEFAULT 0,
  path TEXT NOT NULL,                         -- 相对 data 目录的路径
  uploaded_by INTEGER,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_docs_type_date ON docs(type, doc_date);
CREATE INDEX IF NOT EXISTS idx_docs_status ON docs(status);
CREATE INDEX IF NOT EXISTS idx_items_doc ON doc_items(doc_id);
CREATE INDEX IF NOT EXISTS idx_logs_mat ON inventory_logs(material_id, created_at);
CREATE INDEX IF NOT EXISTS idx_rolls_mat ON rolls(material_id, warehouse_id, status);
CREATE INDEX IF NOT EXISTS idx_quote_date ON quotes(quote_date);
CREATE INDEX IF NOT EXISTS idx_quote_items ON quote_items(quote_id);
CREATE INDEX IF NOT EXISTS idx_contract_quote ON contracts(quote_id);
CREATE INDEX IF NOT EXISTS idx_contract_items ON contract_items(contract_id);
CREATE INDEX IF NOT EXISTS idx_sp_material ON supplier_prices(material_id, status);
CREATE INDEX IF NOT EXISTS idx_sp_supplier ON supplier_prices(supplier_id);
CREATE INDEX IF NOT EXISTS idx_cf_customer ON customer_follows(customer_id, follow_date);
CREATE INDEX IF NOT EXISTS idx_inv_req_doc ON invoice_requests(doc_id);
CREATE INDEX IF NOT EXISTS idx_inv_req_status ON invoice_requests(status);
CREATE INDEX IF NOT EXISTS idx_inv_file_req ON invoice_files(request_id);
`;

db.exec(SCHEMA);

/* ---------------- 工具 ---------------- */
function now() {
  const d = new Date(Date.now() + 8 * 3600e3); // 统一按东八区存字符串
  return d.toISOString().slice(0, 19).replace('T', ' ');
}
function today() { return now().slice(0, 10); }

function hashPassword(pwd) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pwd, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(pwd, stored) {
  try {
    const [salt, hash] = stored.split(':');
    const test = crypto.scryptSync(pwd, salt, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(test, 'hex'));
  } catch { return false; }
}

/* ---------------- 权限定义 ---------------- */
// 每个权限：模块.动作
const ALL_PERMISSIONS = [
  'outbound.view', 'outbound.create', 'outbound.edit', 'outbound.delete', 'outbound.audit', 'outbound.void', 'outbound.invoice',
  'inbound.view', 'inbound.create', 'inbound.edit', 'inbound.delete', 'inbound.audit', 'inbound.void', 'inbound.pay',
  'sret.view', 'sret.create', 'sret.audit', 'sret.void',
  'pret.view', 'pret.create', 'pret.audit', 'pret.void',
  'customer.view', 'customer.create', 'customer.edit', 'customer.delete',
  'supplier.view', 'supplier.create', 'supplier.edit', 'supplier.delete',
  'material.view', 'material.create', 'material.edit', 'material.delete',
  'warehouse.view', 'warehouse.manage',
  'inventory.view', 'inventory.log',
  'check.view', 'check.create', 'check.audit', 'check.void',
  'report.carryover', 'report.summary', 'report.profit',
  'ar.view', 'ap.view',
  'payment.receive', 'payment.pay',
  'quote.view', 'quote.create', 'quote.edit', 'quote.delete', 'quote.export',
  'contract.view', 'contract.create', 'contract.edit', 'contract.sign', 'contract.export',
  'price.view', 'price.manage',
  'replenish.view',
  'invoice.view', 'invoice.apply', 'invoice.manage',   // 开票：查看 / 提申请 / 财务处理
  'cost.view',                 // 查看成本与毛利
  'user.manage', 'log.view', 'setting.manage', 'backup.manage', 'migration.manage'
];

const DEFAULT_ROLE_PERMISSIONS = {
  sales: [
    'outbound.view', 'outbound.create', 'outbound.edit', 'outbound.delete',
    'sret.view', 'sret.create',
    'customer.view', 'customer.create', 'customer.edit',
    'material.view', 'inventory.view', 'inventory.log', 'warehouse.view',
    // 报价单销售可以自己开、自己改、自己导出打印
    'quote.view', 'quote.create', 'quote.edit', 'quote.delete', 'quote.export',
    // 合同能看能建，但电子签章默认没有，需要向超管申请
    'contract.view', 'contract.create', 'contract.edit', 'contract.export',
    // 销售：能对自己的出库单提开票申请，看到开票进度，但不能替财务开票
    'invoice.view', 'invoice.apply'
  ],
  purchaser: [
    'inbound.view', 'inbound.create', 'inbound.edit', 'inbound.delete',
    'pret.view', 'pret.create',
    'supplier.view', 'supplier.create', 'supplier.edit',
    'material.view', 'material.create', 'material.edit',
    'inventory.view', 'inventory.log', 'warehouse.view',
    'check.view', 'check.create',
    'price.view', 'price.manage', 'replenish.view'
  ],
  finance: [
    'outbound.view', 'outbound.invoice', 'inbound.view', 'inbound.pay',
    'sret.view', 'pret.view',
    'customer.view', 'supplier.view', 'material.view',
    'inventory.view', 'inventory.log', 'warehouse.view',
    'check.view',
    'report.carryover', 'report.summary', 'report.profit',
    'ar.view', 'ap.view', 'payment.receive', 'payment.pay',
    'quote.view', 'contract.view', 'contract.export',
    'price.view', 'replenish.view',
    'cost.view',
    // 财务：开票的实际处理方
    'invoice.view', 'invoice.manage'
  ],
  manager: [
    'outbound.view', 'outbound.create', 'outbound.edit', 'outbound.audit', 'outbound.invoice',
    'inbound.view', 'inbound.create', 'inbound.edit', 'inbound.audit', 'inbound.pay',
    'sret.view', 'sret.create', 'sret.audit',
    'pret.view', 'pret.create', 'pret.audit',
    'customer.view', 'customer.create', 'customer.edit',
    'supplier.view', 'supplier.create', 'supplier.edit',
    'material.view', 'material.create', 'material.edit',
    'warehouse.view',
    'inventory.view', 'inventory.log',
    'check.view', 'check.create', 'check.audit',
    'report.carryover', 'report.summary', 'report.profit',
    'ar.view', 'ap.view', 'payment.receive', 'payment.pay',
    'quote.view', 'quote.create', 'quote.edit', 'quote.export',
    'contract.view', 'contract.create', 'contract.edit', 'contract.sign', 'contract.export',
    'price.view', 'price.manage', 'replenish.view',
    'cost.view', 'log.view',
    // 主管：可代提申请，也可在授了财务权限时直接开票
    'invoice.view', 'invoice.apply', 'invoice.manage'
  ],
  admin: ALL_PERMISSIONS
};

/* ---------------- 初始化 ---------------- */
function seed() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0) return false;

  const ts = now();

  // 角色权限
  const insPerm = db.prepare('INSERT OR IGNORE INTO role_permissions(role, permission, enabled) VALUES (?,?,?)');
  for (const [role, perms] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    for (const p of ALL_PERMISSIONS) {
      insPerm.run(role, p, perms.includes(p) ? 1 : 0);
    }
  }

  // 默认超级管理员
  db.prepare('INSERT INTO users(username,password_hash,name,role,phone,status,created_at) VALUES (?,?,?,?,?,1,?)')
    .run('admin', hashPassword('admin123'), '超级管理员', 'admin', '', ts);

  // 默认仓库
  db.prepare('INSERT INTO warehouses(name,address,keeper,status,created_at) VALUES (?,?,?,1,?)')
    .run('主仓库', '', '', ts);

  // 系统设置
  const insSet = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)');
  insSet.run('company_name', '河南万楼商贸有限公司');
  insSet.run('company_address', '河南省郑州市高新区金玺总部港');
  insSet.run('company_phone', '');
  insSet.run('tax_no', '');
  insSet.run('sn_prefix_IN', 'RK');
  insSet.run('sn_prefix_OUT', 'CK');
  insSet.run('sn_prefix_SRET', 'TH');
  insSet.run('sn_prefix_PRET', 'CGTH');
  insSet.run('sn_prefix_CHECK', 'PD');
  insSet.run('min_waste', '10');
  insSet.run('need_approval', '1');
  insSet.run('tax_rate', '13');

  return true;
}

const seeded = seed();

/* ---------------- 结构迁移（可重复执行） ---------------- */
/** 给已有表补列：列不存在才加，反复跑没副作用 */
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

function migrate() {
  // 物料型号与规格分开保存；旧数据仍可由前端兼容显示为型号。
  ensureColumn('materials', 'model', "TEXT DEFAULT ''");
  // 仅标记用户是否已维护独立型号字段，不批量改写旧物料内容。
  ensureColumn('materials', 'model_edited', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('materials', 'created_by', 'INTEGER');

  // 可分割/可零售物料：采购单位之下的最小单位名称（mm / 卷 / 米 …）
  // base_width 复用为「1 个采购单位 = 多少个最小单位」：
  //   胶带母卷   unit=卷, sub_unit=mm, base_width=1200
  //   整箱电工胶带 unit=箱, sub_unit=卷, base_width=300
  //   接地线     unit=卷, sub_unit=米, base_width=50
  ensureColumn('materials', 'sub_unit', "TEXT DEFAULT ''");

  // 库存表增加散装数量字段，用于「整箱拆零」场景（如 50箱 + 250卷）
  // 对 sub_unit='卷' 的物料，sub_qty 记录散卷数；
  // 对 sub_unit='mm' 的胶带母卷，继续用 remaining_width，sub_qty 恒为 0
  ensureColumn('inventory', 'sub_qty', 'REAL DEFAULT 0');

  // 保存单据录入时的整单位/零单位数量，兼容旧单据的原数量口径。
  ensureColumn('doc_items', 'qty_whole', 'REAL');
  ensureColumn('doc_items', 'qty_sub', 'REAL');
  // 保存入库价按整单位还是最小单位录入，空值旧单据按原整单位口径解释。
  ensureColumn('doc_items', 'price_basis', "TEXT DEFAULT ''");
  // 退货明细精确关联原单行，避免同物料多批次时误用其他行价格。
  ensureColumn('doc_items', 'origin_item_id', 'INTEGER');

  // 供应商档案：对齐老系统的供应商导入模板（地区、手机、邮箱、账期、资信额度、级别）
  ensureColumn('suppliers', 'region', "TEXT DEFAULT ''");
  ensureColumn('suppliers', 'mobile', "TEXT DEFAULT ''");
  ensureColumn('suppliers', 'email', "TEXT DEFAULT ''");
  ensureColumn('suppliers', 'credit_days', 'REAL DEFAULT 0');
  ensureColumn('suppliers', 'credit_amount', 'REAL DEFAULT 0');
  ensureColumn('suppliers', 'level', "TEXT DEFAULT ''");

  // 员工工号用于业务单据识别，旧员工由管理员编辑补录。
  ensureColumn('users', 'employee_no', 'TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_employee_no
           ON users(employee_no COLLATE NOCASE)
           WHERE employee_no IS NOT NULL AND trim(employee_no) <> ''`);

  /* ---------- 2026-11 新增功能字段 ---------- */
  // 物料默认售价：报价单选物料时自动带出这个价，不用每次凭记忆填。
  // 与 cost 分开存，销售看不到成本也能看到售价。
  ensureColumn('materials', 'sale_price', 'REAL DEFAULT 0');

  // 客户管理：状态、意向度、来源、跟进进度、结果
  ensureColumn('customers', 'cust_status', "TEXT DEFAULT ''");   // 潜在/跟进中/已成交/已流失
  ensureColumn('customers', 'intent', "TEXT DEFAULT ''");        // 高/中/低
  ensureColumn('customers', 'source', "TEXT DEFAULT ''");        // 淘宝/拼多多/京东/抖音/转介绍/手动填写
  ensureColumn('customers', 'follow_stage', "TEXT DEFAULT ''");  // 初次接触/需求确认/已报价/谈判中/已成交
  ensureColumn('customers', 'result', "TEXT DEFAULT ''");        // 成交/未成交/待跟进
  ensureColumn('customers', 'last_follow_at', 'TEXT');
  ensureColumn('customers', 'next_follow_at', 'TEXT');

  // 客户档案上的开票资料：提开票申请时自动带出，改完可回写，不用每次重填
  ensureColumn('customers', 'invoice_title', "TEXT DEFAULT ''");
  ensureColumn('customers', 'invoice_tax_no', "TEXT DEFAULT ''");
  ensureColumn('customers', 'invoice_addr', "TEXT DEFAULT ''");
  ensureColumn('customers', 'invoice_phone', "TEXT DEFAULT ''");
  ensureColumn('customers', 'invoice_bank', "TEXT DEFAULT ''");
  ensureColumn('customers', 'invoice_account', "TEXT DEFAULT ''");

  // 出库单记录客户来源（淘宝、拼多多、京东、抖音、转介绍、手动填写）
  ensureColumn('docs', 'source', "TEXT DEFAULT ''");

  // 从老系统迁移过来的历史单据：只用于查询，不参与应收/应付计算
  // （老系统没有记录收款，硬算出来会得到「全部未收」的假数字）
  ensureColumn('docs', 'legacy', 'INTEGER NOT NULL DEFAULT 0');

  /* ---------- 含税 / 不含税 ---------- */
  // 老系统开单时要选「含税」还是「不含税」，再填税率，单子上显示的就是所填口径的金额。
  // 这里把口径落到单据上：
  //   tax_mode = 'incl' 单据单价/金额按含税录入，'excl' 按不含税录入
  //   total_amount 始终存**不含税**（成本、毛利、报表都按这个口径，不能混）
  //   total_tax 存税额，含税合计 = total_amount + total_tax
  ensureColumn('docs', 'tax_mode', "TEXT DEFAULT 'excl'");
  ensureColumn('docs', 'tax_rate', 'REAL DEFAULT 0');
  ensureColumn('docs', 'total_tax', 'REAL DEFAULT 0');
  // 行级：price 仍是不含税单价（历史报表口径），price_tax 存含税单价，
  // amount_tax 存该行税额，含税金额 = amount + amount_tax。
  ensureColumn('doc_items', 'tax_rate', 'REAL DEFAULT 0');
  ensureColumn('doc_items', 'price_tax', 'REAL DEFAULT 0');
  ensureColumn('doc_items', 'amount_tax', 'REAL DEFAULT 0');

  // 新权限补进角色权限表：老库不会重新 seed，缺行等于没有权限，
  // 这里只补「还不存在的行」，已经手工调整过的权限不会被覆盖。
  ensureRolePermissions();

  // 报价单/合同单号前缀（老库补默认值，已有值不动）
  const insSet = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)');
  insSet.run('sn_prefix_QUOTE', 'BJ');
  insSet.run('sn_prefix_CONTRACT', 'HT');
  insSet.run('quote_valid_days', '30');
  // 电子签章图片（base64 data URI）与盖章尺寸，没上传时为空、退回代码画的样式章
  insSet.run('seal_image', '');
  insSet.run('seal_size_mm', '40');

  // 公司地址：老库里是空的就补上默认地址，打印模板要用；已填过的不动
  db.prepare("UPDATE settings SET value=? WHERE key='company_address' AND (value IS NULL OR value='')")
    .run('河南省郑州市高新区金玺总部港');

  /* ---------- 2026-11 修正：胶带母卷的计量单位 ---------- */
  // 母卷按「卷」计（分切出去按 mm 算宽度），早期录入时写成了「支」。
  // 只改一次，之后由用户在物料档案里自行维护。
  if (!db.prepare("SELECT 1 FROM settings WHERE key='migr_roll_unit'").get()) {
    db.prepare("UPDATE materials SET unit='卷' WHERE type='master' AND sub_unit='mm' AND unit='支'").run();
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('migr_roll_unit','1')").run();
  }
}

/** 把 ALL_PERMISSIONS 中缺失的角色权限行按默认值补上（幂等） */
function ensureRolePermissions() {
  const ins = db.prepare('INSERT OR IGNORE INTO role_permissions(role,permission,enabled) VALUES (?,?,?)');
  for (const [role, perms] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    for (const p of ALL_PERMISSIONS) ins.run(role, p, perms.includes(p) ? 1 : 0);
  }
}
migrate();

module.exports = {
  db, now, today, hashPassword, verifyPassword,
  ALL_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS, DATA_DIR, DB_FILE, seeded
};
