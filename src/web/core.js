/* 核心工具：请求、状态、格式化、UI 组件 */
'use strict';

const App = {
  token: localStorage.getItem('wl_token') || '',
  user: null,
  perms: new Set(),
  settings: {},
  seal: { image: '', size_mm: 40 }, // 电子签章图片，登录后加载
  cache: {},
  route: 'dashboard'
};

/* ---------------- 请求 ---------------- */
async function api(path, method = 'GET', body) {
  const res = await fetch('/api' + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(App.token ? { Authorization: 'Bearer ' + App.token } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let json;
  try { json = await res.json(); } catch { throw new Error('服务器返回异常'); }
  if (res.status === 401) { logout(true); throw new Error('登录已过期，请重新登录'); }
  if (!json.ok) {
    const err = new Error(json.message || '操作失败');
    err.retryAfter = json.retryAfter;   // 登录输错太多被锁时的剩余秒数
    err.sliderFail = json.sliderFail;   // 滑块验证没过/过期，前端据此打回重拖
    throw err;
  }
  return json.data;
}

/* ---------------- 权限 ---------------- */
function can(p) { return App.perms.has(p); }
function need(p, msg) { if (!can(p)) { toast(msg || '没有该操作权限', 'err'); return false; } return true; }

/* ---------------- 格式化 ---------------- */
const money = n => (Number(n) || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = n => {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/\.?0+$/, '');
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const monthStart = () => todayStr().slice(0, 8) + '01';
/* 看板顶部用：2026 年 11 月 2 日 · 星期一 */
const WEEKDAY_CN = ['日', '一', '二', '三', '四', '五', '六'];
const dateCn = (d = new Date()) =>
  `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 · 星期${WEEKDAY_CN[d.getDay()]}`;
const greetCn = (d = new Date()) => {
  const h = d.getHours();
  if (h < 6) return '夜深了';
  if (h < 9) return '早上好';
  if (h < 12) return '上午好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
};

/* ---------------- 提示 ---------------- */
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  document.getElementById('toast-root').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 2200);
  setTimeout(() => el.remove(), 2600);
}

/* ---------------- 弹窗 ---------------- */
function openDialog({ title, body, footer, size = '', onMount, stack = false, cls = '' }) {
  const root = document.getElementById('modal-root');
  const html = `<div class="mask${stack ? ' is-stack' : ''}">
      <div class="dialog ${size} ${cls}">
        <div class="dlg-head">
          <h3>${esc(title)}</h3>
          <button class="x" onclick="closeDialog()">×</button>
        </div>
        <div class="dlg-body">${body}</div>
        ${footer ? `<div class="dlg-foot">${footer}</div>` : ''}
      </div>
    </div>`;
  // stack=true 是叠加层（如开单表单上的物料选择器）：压在上面，不动底下的表单，
  // 这样点开/关闭选择器时下面的表单不会被销毁重建，也就不会闪两下。
  // 注意叠加层必须用 insertAdjacentHTML——直接拼 innerHTML 会让浏览器重新解析整块 DOM，
  // 底下那层表单照样被重建、动画重播。
  if (!stack) root.innerHTML = html;
  else if (root.insertAdjacentHTML) root.insertAdjacentHTML('beforeend', html);
  else root.innerHTML += html;             // 静态测试的假 DOM 没有 insertAdjacentHTML
  const last = root.lastElementChild;
  const mask = last && last.classList && last.classList.contains('mask') ? last : root;
  if (onMount) onMount(mask);
  fitTables(mask);
  watchTables();
  const first = mask.querySelector ? mask.querySelector('input:not([type=hidden]),select,textarea') : null;
  if (first) setTimeout(() => first.focus(), 40);
  return mask;
}

/** 只关最上面那一层；叠加层关掉后，下面的表单原样还在 */
function closeDialog() {
  const root = document.getElementById('modal-root');
  const masks = root.querySelectorAll ? root.querySelectorAll('.mask') : [];
  if (masks.length > 1) { masks[masks.length - 1].remove(); return; }
  root.innerHTML = '';
}

/** 就地刷新弹窗正文：弹窗已经开着时只换 .dlg-body 的内容，不重建整层（不重播入场动画） */
function refreshDialogBody(selector, body, footer) {
  const dlg = document.querySelector(selector);
  if (!dlg) return false;
  const bodyEl = dlg.querySelector('.dlg-body');
  if (!bodyEl) return false;
  const st = bodyEl.scrollTop;
  bodyEl.innerHTML = body;
  bodyEl.scrollTop = st;
  if (footer != null) {
    const footEl = dlg.querySelector('.dlg-foot');
    if (footEl) footEl.innerHTML = footer;
  }
  fitTables(bodyEl);
  watchTables();
  return true;
}

/* ---------------- 输入格式限制 ---------------- */
/** 只允许数字、横线（固话/手机都适用） */
function onlyPhone(el) {
  el.value = el.value.replace(/[^\d-]/g, '').slice(0, 20);
}
/** 只允许 11 位纯数字（手机号） */
function onlyMobile(el) {
  el.value = el.value.replace(/\D/g, '').slice(0, 11);
}
/** 非负数字，可限定小数位 */
function onlyPositive(el, decimals = 3) {
  let v = el.value.replace(/[^\d.]/g, '');
  const parts = v.split('.');
  if (parts.length > 2) v = parts[0] + '.' + parts.slice(1).join('');
  if (decimals === 0) v = v.split('.')[0];
  else if (parts[1] !== undefined) v = parts[0] + '.' + parts[1].slice(0, decimals);
  el.value = v;
}
/** 失焦时把空值或负值归零 */
function normalizeNum(el, min = 0) {
  const n = Number(el.value);
  if (!el.value || isNaN(n) || n < min) el.value = min === 0 ? '' : String(min);
}

function confirmDialog(msg, onYes, yesText = '确定') {
  openDialog({
    title: '请确认',
    size: 'sm',
    body: `<div style="font-size:13.5px;line-height:1.8">${esc(msg)}</div>`,
    footer: `<button class="btn" onclick="closeDialog()">取消</button>
             <button class="btn primary" id="dlg-yes">${esc(yesText)}</button>`
  });
  document.getElementById('dlg-yes').onclick = () => { closeDialog(); onYes(); };
}

function promptDialog({ title, label, value = '', multiline = false, onOk }) {
  openDialog({
    title,
    size: 'sm',
    body: `<div class="field"><label>${esc(label)}</label>
      ${multiline
        ? `<textarea class="inp" id="pd-v" rows="3">${esc(value)}</textarea>`
        : `<input class="inp" id="pd-v" value="${esc(value)}">`}</div>`,
    footer: `<button class="btn" onclick="closeDialog()">取消</button>
             <button class="btn primary" id="pd-ok">确定</button>`
  });
  document.getElementById('pd-ok').onclick = () => {
    const v = document.getElementById('pd-v').value.trim();
    closeDialog();
    onOk(v);
  };
}

/* ---------------- 图标（线性 1.7 描边，与登录页风格一致） ---------------- */
const ICONS = {
  dot: '<circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/>',
  fold: '<path d="M17.5 6l-6 6 6 6"/><path d="M11 6l-6 6 6 6"/>',
  unfold: '<path d="M6.5 6l6 6-6 6"/><path d="M13 6l6 6-6 6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  logout: '<path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3"/><path d="M10 8l-4 4 4 4"/><path d="M6 12h9"/>',
  dashboard: '<rect x="3.2" y="3.2" width="7.2" height="7.2" rx="1.6"/><rect x="13.6" y="3.2" width="7.2" height="7.2" rx="1.6"/><rect x="3.2" y="13.6" width="7.2" height="7.2" rx="1.6"/><rect x="13.6" y="13.6" width="7.2" height="7.2" rx="1.6"/>',
  out: '<path d="M12 16.2V4"/><path d="M7.6 8.4L12 4l4.4 4.4"/><path d="M4 15v3.4A1.6 1.6 0 005.6 20h12.8a1.6 1.6 0 001.6-1.6V15"/>',
  in: '<path d="M12 4v12.2"/><path d="M7.6 11.8L12 16.2l4.4-4.4"/><path d="M4 15v3.4A1.6 1.6 0 005.6 20h12.8a1.6 1.6 0 001.6-1.6V15"/>',
  sret: '<path d="M4 10.4a8.2 8.2 0 1 1 2.7 7"/><path d="M3.6 4.8v5.6h5.6"/>',
  pret: '<path d="M20 10.4a8.2 8.2 0 1 0-2.7 7"/><path d="M20.4 4.8v5.6h-5.6"/>',
  quote: '<path d="M14 3.2H7.2A2 2 0 005.2 5.2v13.6a2 2 0 002 2h9.6a2 2 0 002-2V8z"/><path d="M14 3.2v4.8h4.8"/><path d="M9 13h6M9 16.6h4"/>',
  contract: '<path d="M12.2 20.4H5.4a2 2 0 01-2-2V5.2a2 2 0 012-2h8.2l3.4 3.4v4"/><path d="M16.6 8.2l4 4-6.4 6.4-3.4.8.8-3.4z"/>',
  price: '<path d="M20.4 11.6l-8.6 8.6a1.6 1.6 0 01-2.2 0L3.4 14V4.6a1.2 1.2 0 011.2-1.2H14l6.4 6.4a1.6 1.6 0 010 1.8z"/><circle cx="8.2" cy="8.2" r="1.4"/>',
  replenish: '<path d="M4.2 9.4a8 8 0 0113.2-4.6L20 7.2"/><path d="M20 4v4h-4"/><path d="M19.8 14.6a8 8 0 01-13.2 4.6L4 16.8"/><path d="M4 20v-4h4"/>',
  customer: '<circle cx="9" cy="8.2" r="3.3"/><path d="M3.4 20a5.6 5.6 0 0111.2 0"/><path d="M16 5.4a3.3 3.3 0 010 5.6"/><path d="M17.4 20a5.6 5.6 0 00-1.9-4.2"/>',
  supplier: '<path d="M3.2 6.4h9.2v9H3.2z"/><path d="M12.4 9.4h3.8l3.4 3.4v2.6h-7.2z"/><circle cx="7" cy="18" r="1.8"/><circle cx="17" cy="18" r="1.8"/>',
  material: '<path d="M12 3.2l7.6 4.2v9.2L12 20.8l-7.6-4.2V7.4z"/><path d="M4.4 7.4L12 11.6l7.6-4.2M12 11.6v9.2"/>',
  warehouse: '<path d="M4 20.4V9.2l8-5 8 5v11.2"/><path d="M8.4 20.4v-6h7.2v6"/>',
  inventory: '<path d="M4 7.6L12 3l8 4.6-8 4.6z"/><path d="M4 12l8 4.6 8-4.6"/><path d="M4 16.4L12 21l8-4.6"/>',
  logs: '<path d="M3.2 12h3.6L9.6 6l3.6 12 2.6-6h4.8"/>',
  check: '<rect x="5" y="4.2" width="14" height="16.6" rx="2"/><path d="M9 4.2V3h6v1.2"/><path d="M9 12.4l2.2 2.2 3.8-3.8"/>',
  carryover: '<path d="M4 7.4h16v13H4z"/><path d="M4 11.6h16"/><path d="M9 3.2v4.2M15 3.2v4.2"/>',
  summary: '<path d="M3.4 20.4h17.2"/><path d="M6.6 20.4V14M11 20.4V8.2M15.4 20.4v-6.6M19.8 20.4V4"/>',
  profit: '<path d="M3.4 17l5.8-5.8 3.6 3.6 7.4-7.4"/><path d="M14.8 7.4h5.4V12.8"/>',
  receivable: '<path d="M3.2 8.6h12.4a2 2 0 012 2v8.2H5.2a2 2 0 01-2-2z"/><path d="M3.2 8.6V6.4a2 2 0 012-2h9.4"/><circle cx="13.6" cy="13.8" r="1.3"/>',
  payable: '<rect x="3.2" y="6" width="17.6" height="12.8" rx="2"/><path d="M3.2 10.2h17.6"/><path d="M6.8 15h3.4"/>',
  payment: '<rect x="2.6" y="6.2" width="18.8" height="11.6" rx="2"/><circle cx="12" cy="12" r="2.4"/><path d="M6.2 12h.01M17.8 12h.01"/>',
  user: '<circle cx="12" cy="8.2" r="3.6"/><path d="M5.2 20a6.8 6.8 0 0113.6 0"/>',
  role: '<path d="M12 3.2l7 3v5.4c0 4.3-2.9 7.7-7 9.4-4.1-1.7-7-5.1-7-9.4V6.2z"/><path d="M9.4 11.8l1.9 1.9 3.5-3.5"/>',
  oplog: '<path d="M5.2 4h10.4l3.2 3.2V20H5.2z"/><path d="M8.4 9.2h7.2M8.4 13h7.2M8.4 16.8h4.4"/>',
  setting: '<circle cx="12" cy="12" r="3"/><path d="M19.2 14.6a1.6 1.6 0 00.3 1.8l.1.1a1.9 1.9 0 11-2.7 2.7l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5v.2a1.9 1.9 0 11-3.8 0v-.1a1.6 1.6 0 00-1-1.5 1.6 1.6 0 00-1.8.3l-.1.1a1.9 1.9 0 11-2.7-2.7l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H3.2a1.9 1.9 0 110-3.8h.1a1.6 1.6 0 001.5-1 1.6 1.6 0 00-.3-1.8l-.1-.1a1.9 1.9 0 112.7-2.7l.1.1a1.6 1.6 0 001.8.3h.1a1.6 1.6 0 001-1.5V3.2a1.9 1.9 0 113.8 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a1.9 1.9 0 112.7 2.7l-.1.1a1.6 1.6 0 00-.3 1.8v.1a1.6 1.6 0 001.5 1h.2a1.9 1.9 0 110 3.8h-.1a1.6 1.6 0 00-1.5 1z"/>',
  me: '<circle cx="12" cy="12" r="8.8"/><circle cx="12" cy="9.6" r="2.6"/><path d="M6.9 18.2a6 6 0 0110.2 0"/>',
  /* 看板指标卡用的小图标 */
  clock: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.4V12l3.2 1.8"/>',
  cash: '<path d="M3.2 8.2h13.4a2 2 0 012 2v6.6a2 2 0 01-2 2H5.2a2 2 0 01-2-2z"/><path d="M3.2 8.2V6.6a2 2 0 012-2h9"/><circle cx="13" cy="13.5" r="1.3"/>',
  wallet: '<rect x="3" y="6.4" width="18" height="12" rx="2.4"/><path d="M3 11h18"/><path d="M6.6 15h3.2"/>',
  trend: '<path d="M3.4 17l5.8-5.8 3.6 3.6 7.4-7.4"/><path d="M14.8 7.4h5.4V12.8"/>'
};

function svg(name, cls) {
  const body = ICONS[name] || ICONS.dot;
  return `<svg class="ico ${cls || ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/* ---------------- 菜单 ---------------- */
/* kw 是给人搜的别名：拼音首字母、口语叫法都放进去，搜索面板才找得到 */
const MENU = [
  { group: '工作台', items: [
    { key: 'dashboard', label: '首页看板', ico: 'dashboard', kw: 'shouye sy kb 首页 看板 概览 仪表盘 home' }
  ]},
  { group: '单据', items: [
    { key: 'out', label: '出库单', perm: 'outbound.view', ico: 'out', kw: 'chuku ck 发货 开单 销售单 送货' },
    { key: 'in', label: '入库单', perm: 'inbound.view', ico: 'in', kw: 'ruku rk 进货 采购单 收货 到货' },
    { key: 'sret', label: '销售退货', perm: 'sret.view', ico: 'sret', kw: 'xiaoshou tuihuo xs th 退库 退回' },
    { key: 'pret', label: '采购退货', perm: 'pret.view', ico: 'pret', kw: 'caigou tuihuo cg th 退供应商' },
    { key: 'invoices', label: '开票管理', perm: 'invoice.view', ico: 'payment', kw: 'kaipiao kp 发票 开票 税号 专票 普票' },
    { key: 'quotes', label: '报价单', perm: 'quote.view', ico: 'quote', kw: 'baojia bj 报价 询价' },
    { key: 'contracts', label: '合同', perm: 'contract.view', ico: 'contract', kw: 'hetong ht 签约 盖章' }
  ]},
  { group: '采购', items: [
    { key: 'prices', label: '供应商价格表', perm: 'price.view', ico: 'price', kw: 'jiage jg 比价 供应商价格' },
    { key: 'replenish', label: '补货计划', perm: 'replenish.view', ico: 'replenish', kw: 'buhuo bh 补货 缺货 备货' }
  ]},
  { group: '基础资料', items: [
    { key: 'customers', label: '客户管理', perm: 'customer.view', ico: 'customer', kw: 'kehu kh 客户 客户档案' },
    { key: 'suppliers', label: '供应商管理', perm: 'supplier.view', ico: 'supplier', kw: 'gongyingshang gys 供应商' },
    { key: 'materials', label: '物料管理', perm: 'material.view', ico: 'material', kw: 'wuliao wl 物料 商品 产品 胶带' },
    { key: 'warehouses', label: '仓库管理', perm: 'warehouse.view', ico: 'warehouse', kw: 'cangku ck 仓库 库房' }
  ]},
  { group: '库存', items: [
    { key: 'inventory', label: '库存查询', perm: 'inventory.view', ico: 'inventory', kw: 'kucun kc 库存 现存量 结存' },
    { key: 'logs', label: '库存流水', perm: 'inventory.log', ico: 'logs', kw: 'liushui ls 流水 出入库记录' },
    { key: 'checks', label: '库存盘点', perm: 'check.view', ico: 'check', kw: 'pandian pd 盘点 盘库' }
  ]},
  { group: '报表', items: [
    { key: 'carryover', label: '待结转库存', perm: 'report.carryover', ico: 'carryover', kw: 'daijiezhuan dz 结转 待结转' },
    { key: 'summary', label: '进销存汇总', perm: 'report.summary', ico: 'summary', kw: 'jinxiaocun jxc 汇总 报表' },
    { key: 'profit', label: '经营分析', perm: 'report.profit', ico: 'profit', kw: 'jingying fx 利润 毛利 趋势' },
    { key: 'receivable', label: '应收账款', perm: 'ar.view', ico: 'receivable', kw: 'yingshou ys 应收 欠款 对账' },
    { key: 'payable', label: '应付账款', perm: 'ap.view', ico: 'payable', kw: 'yingfu yf 应付 欠供应商' },
    { key: 'payments', label: '收付款流水', perm: 'payment.receive', ico: 'payment', kw: 'shoukuan fukuan sk fk 收款 付款 回款 对账' }
  ]},
  { group: '系统', items: [
    { key: 'users', label: '员工管理', perm: 'user.manage', ico: 'user', kw: 'yuangong yg 员工 账号 用户' },
    { key: 'roles', label: '角色权限', perm: 'user.manage', ico: 'role', kw: 'juese qx 角色 权限' },
    { key: 'oplogs', label: '操作日志', perm: 'log.view', ico: 'oplog', kw: 'caozuo rz 日志 记录' },
    { key: 'settings', label: '系统设置', perm: 'setting.manage', ico: 'setting', kw: 'shezhi sz 设置 参数 备份' },
    { key: 'me', label: '我的账号', ico: 'me', kw: 'wode zh 账号 密码 我的' }
  ]}
];

const ROLE_NAME = { sales: '销售员', purchaser: '采购员', finance: '财务', manager: '主管', admin: '超级管理员' };

/* 菜单项的先后顺序：搜索打分相同时按它排 */
const MENU_ORDER = new Map();
MENU.forEach((g, gi) => g.items.forEach((it, ii) => MENU_ORDER.set(it.key, gi * 100 + ii)));

function groupOf(key) {
  for (const g of MENU) if (g.items.some(i => i.key === key)) return g.group;
  return '';
}
function itemOf(key) {
  for (const g of MENU) for (const i of g.items) if (i.key === key) return i;
  return null;
}

/* ---------------- 侧栏状态 ---------------- */
/* 折叠状态、分组展开状态、最近访问都记在本地：
   换页不重建外壳，这几个状态也就不会丢 */
const NAV_KEY = 'wl_nav_pref_v1';
const RECENT_KEY = 'wl_recent_v1';
let navIndInit = false;

const Nav = {
  loaded: false,
  collapsed: false,
  open: {},
  recent: [],

  load() {
    if (this.loaded) return;
    this.loaded = true;
    let pref = {};
    try { pref = JSON.parse(localStorage.getItem(NAV_KEY) || '{}') || {}; } catch { pref = {}; }
    this.collapsed = !!pref.collapsed;
    this.open = (pref.open && typeof pref.open === 'object') ? pref.open : null;
    let rec = [];
    try { rec = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { rec = []; }
    this.recent = Array.isArray(rec) ? rec.slice(0, 4) : [];

    if (!this.open) {
      // 第一次打开：屏幕不高就只展开当前所在组，免得一进来就是一条长龙
      const short = typeof window !== 'undefined' && window.innerHeight && window.innerHeight < 820;
      this.open = {};
      for (const g of MENU) {
        this.open[g.group] = !short || g.group === groupOf(App.route) || g.group === '工作台';
      }
    }
    for (const g of MENU) if (typeof this.open[g.group] !== 'boolean') this.open[g.group] = true;
  },

  save() {
    try {
      localStorage.setItem(NAV_KEY, JSON.stringify({ collapsed: this.collapsed, open: this.open }));
    } catch { /* 隐私模式下写不进去，忽略 */ }
  },

  /* 最近访问：最多 4 条，去重，最新的排最前 */
  push(key) {
    const arr = this.recent.filter(k => k !== key);
    arr.unshift(key);
    this.recent = arr.slice(0, 4);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent)); } catch {}
    const box = document.getElementById('nav-recent');
    if (box) box.innerHTML = this.recentInner();
  },

  recentInner() {
    const items = [];
    for (const k of this.recent) {
      const it = itemOf(k);
      if (!it || (it.perm && !can(it.perm))) continue;
      items.push(it);
      if (items.length >= 4) break;
    }
    if (!items.length) return '';
    return `<div class="nav-recent">
      <div class="nav-recent-h">最近访问</div>
      <div class="nav-recent-l">${items.map(i =>
        `<button onclick="go('${i.key}')" title="${esc(i.label)}">${svg(i.ico || 'dot')}<span>${esc(i.label)}</span></button>`
      ).join('')}</div>
    </div>`;
  },

  toggle() {
    this.load();
    this.collapsed = !this.collapsed;
    const shell = document.getElementById('shell');
    if (shell) shell.classList.toggle('nav-mini', this.collapsed);
    // 按钮图标和提示跟着换：收起后是「展开」，否则用户找不到回来的路
    try {
      const btn = shell && shell.querySelector ? shell.querySelector('.brand-fold') : null;
      if (btn) {
        btn.innerHTML = svg(this.collapsed ? 'unfold' : 'fold');
        const tip = this.collapsed ? '展开菜单' : '收起菜单，给内容腾地方';
        btn.title = tip;
        if (btn.setAttribute) { btn.setAttribute('aria-label', this.collapsed ? '展开菜单' : '收起菜单'); }
      }
      const logo = shell && shell.querySelector ? shell.querySelector('.brand-logo') : null;
      if (logo && logo.setAttribute) {
        logo.title = this.collapsed ? '展开菜单' : '河南万楼商贸有限公司';
        if (this.collapsed) logo.setAttribute('onclick', 'navToggle()');
        else logo.removeAttribute('onclick');
      }
    } catch { /* 测试环境的假 DOM 没有这些方法，忽略 */ }
    this.save();
    setTimeout(syncNav, 280);   // 等宽度动画走完再量位置
  },

  group(btn) {
    const box = btn && btn.closest ? btn.closest('.nav-group') : null;
    if (!box) return;
    const name = box.getAttribute('data-g');
    const open = !box.classList.contains('is-open');
    // 当前页所在的组不许收起：收起来就看不到自己在哪一页了
    if (!open && groupOf(App.route) === name) return;
    box.classList.toggle('is-open', open);
    if (btn.setAttribute) btn.setAttribute('aria-expanded', String(open));
    this.open[name] = open;
    this.save();
    const ind = document.getElementById('nav-ind');
    if (!open && groupOf(App.route) === name && ind && ind.classList) ind.classList.remove('is-ready');
    else syncNav();
    setTimeout(syncNav, 280);
  },

  openDrawer() {
    const shell = document.getElementById('shell');
    if (shell) shell.classList.add('drawer');
    // 抽屉打开时锁住背后的页面，手指滑到底不会带动内容
    if (typeof document !== 'undefined' && document.body) document.body.style.overflow = 'hidden';
  },
  closeDrawer() {
    const shell = document.getElementById('shell');
    if (shell) shell.classList.remove('drawer');
    if (typeof document !== 'undefined' && document.body) document.body.style.overflow = '';
  },

  drawerOpen() {
    const shell = document.getElementById('shell');
    return !!(shell && shell.classList && shell.classList.contains('drawer'));
  }
};

/* 侧栏按钮的全局入口：onclick 里写 "Nav.xxx()" 前端检查脚本认不出，
   统一用这几个短函数名包一层 */
function navToggle() { Nav.toggle(); }
function navGroup(btn) { Nav.group(btn); }
function navDrawer() { Nav.openDrawer(); }
/* 菜单项是 <a> 但没 href，不给 tabindex 就键盘聚焦不到；
   聚焦后用回车/空格打开 */
function navKey(e, key) {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(key); }
}

/* ---------------- 侧栏 HTML ---------------- */
function navHTML() {
  Nav.load();
  const cur = App.route;
  const curGroup = groupOf(cur);
  if (curGroup) Nav.open[curGroup] = true;   // 当前所在组永远展开

  return MENU.map(g => {
    const items = g.items.filter(i => !i.perm || can(i.perm));
    if (!items.length) return '';
    const open = Nav.open[g.group] !== false;
    return `<div class="nav-group${open ? ' is-open' : ''}" data-g="${esc(g.group)}">
      <button class="nav-g" onclick="navGroup(this)" aria-expanded="${open}">
        <span>${esc(g.group)}</span>${items.length > 1 ? `<em>${items.length}</em>` : ''}
        <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10l4 4 4-4"/></svg>
      </button>
      <div class="nav-items"><div class="nav-items-in">${items.map(i =>
        `<a class="${cur === i.key ? 'on' : ''}" data-k="${i.key}" data-t="${esc(i.label)}" title="${esc(i.label)}"
           tabindex="0"${cur === i.key ? ' aria-current="page"' : ''}
           onclick="go('${i.key}')" onkeydown="navKey(event,'${i.key}')">${svg(i.ico || 'dot')}<span>${esc(i.label)}</span></a>`
      ).join('')}</div></div>
    </div>`;
  }).join('');
}

/* 同步选中态：滑块指示器滑到当前项，只有看不见时才滚动侧栏 */
function syncNav() {
  const nav = document.getElementById('nav');
  if (!nav) return;
  let active = null;
  const links = nav.querySelectorAll ? nav.querySelectorAll('a[data-k]') : [];
  for (const a of links) {
    const on = a.getAttribute('data-k') === App.route;
    if (a.classList) a.classList.toggle('on', on);
    if (on) active = a;
  }

  /* 所在分组被收起时，菜单项只是被 0fr 裁掉，offsetHeight 仍有值。
     不判断这一条，指示器就会画在一条看不见的项上，变成一块空的蓝条。 */
  const groupClosed = (el) => {
    const g = el.closest ? el.closest('.nav-group') : null;
    return !!(g && g.classList && !g.classList.contains('is-open'));
  };
  const shown = active && active.offsetParent !== null && active.offsetHeight > 0 && !groupClosed(active);

  const ind = document.getElementById('nav-ind');
  if (ind && ind.style) {
    if (shown) {
      const put = () => {
        ind.style.height = active.offsetHeight + 'px';
        ind.style.transform = 'translateY(' + active.offsetTop + 'px)';
        if (ind.classList) ind.classList.add('is-ready');
      };
      if (!navIndInit) {
        // 首帧先定位再开启过渡，否则会从顶部滑下来
        ind.style.transition = 'none';
        put();
        navIndInit = true;
        const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f) => setTimeout(f, 16);
        raf(() => { ind.style.transition = ''; });
      } else put();
    } else if (ind.classList) {
      ind.classList.remove('is-ready');
    }
  }

  const box = document.getElementById('nav-scroll');
  if (active && box && box.getBoundingClientRect && box.clientHeight) {
    const ar = active.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    const pad = 12;
    if (ar.top < br.top + pad) box.scrollTo({ top: box.scrollTop + ar.top - br.top - pad, behavior: 'smooth' });
    else if (ar.bottom > br.bottom - pad) box.scrollTo({ top: box.scrollTop + ar.bottom - br.bottom + pad, behavior: 'smooth' });
  }
  updateNavFade();
}

/* 菜单没到底时，底部压一层渐变，提示"下面还有"，滚到底就撤掉 */
function updateNavFade() {
  const box = document.getElementById('nav-scroll');
  const fade = document.getElementById('nav-fade');
  if (!box || !fade || !fade.classList) return;
  const more = box.scrollHeight - box.scrollTop - box.clientHeight > 6;
  fade.classList.toggle('on', more);
}

/* 顶栏右上角：名字和角色一样时只显示一次，别写成"超级管理员 · 超级管理员" */
function whoHtml() {
  const name = App.user.name || '';
  const role = ROLE_NAME[App.user.role] || App.user.role || '';
  if (!role || role === name) return esc(name);
  return `${esc(name)}<i>·</i>${esc(role)}`;
}

/* ---------------- 功能搜索面板（Ctrl/⌘ + K） ---------------- */
const Palette = {
  el: null,
  keys: [],
  idx: 0,
  prev: null,

  toggle() { this.el ? this.close() : this.show(); },

  show() {
    if (!App.user || this.el) return;
    Nav.load();
    this.prev = typeof document !== 'undefined' ? document.activeElement : null;
    const wrap = document.createElement('div');
    wrap.className = 'pal-mask';
    wrap.innerHTML = `<div class="pal" role="dialog" aria-modal="true" aria-label="搜索功能">
      <div class="pal-head">
        ${svg('search')}
        <input id="pal-q" type="text" autocomplete="off" spellcheck="false" placeholder="搜索功能：入库、客户、应收、对账…">
        <kbd>ESC</kbd>
      </div>
      <div class="pal-body" id="pal-body"></div>
      <div class="pal-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 打开</span>
        <span class="pal-count">Ctrl K 随时唤起</span>
      </div>
    </div>`;
    document.body.appendChild(wrap);
    this.el = wrap;
    const q = wrap.querySelector('#pal-q');
    if (q) {
      q.addEventListener('input', () => this.render(q.value));
      q.addEventListener('keydown', (e) => this.key(e));
    }
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) this.close(); });
    this.render('');
    setTimeout(() => { if (q) q.focus(); }, 20);
  },

  render(query) {
    if (!this.el) return;
    const body = this.el.querySelector('#pal-body');
    if (!body) return;
    const q = String(query || '').trim().toLowerCase();
    const secs = [];

    if (!q) {
      const rec = Nav.recent.map(k => itemOf(k)).filter(it => it && (!it.perm || can(it.perm))).slice(0, 3);
      if (rec.length) secs.push({ title: '最近访问', items: rec });
      const all = [];
      for (const g of MENU) for (const it of g.items) if (!it.perm || can(it.perm)) all.push(it);
      secs.push({ title: '全部功能', items: all });
    } else {
      const hit = [];
      for (const g of MENU) {
        for (const it of g.items) {
          if (it.perm && !can(it.perm)) continue;
          const label = it.label.toLowerCase();
          const kw = (it.kw || '').toLowerCase();
          let s = 0;
          if (label.startsWith(q)) s = 100;
          else if (label.includes(q)) s = 80;
          else if (kw.split(/\s+/).some(w => w && w.startsWith(q))) s = 60;
          else if ((label + ' ' + g.group + ' ' + kw).includes(q)) s = 30;
          if (s) hit.push({ it, s });
        }
      }
      hit.sort((a, b) => b.s - a.s || (MENU_ORDER.get(a.it.key) - MENU_ORDER.get(b.it.key)));
      secs.push({ title: hit.length ? '搜索结果' : '', items: hit.map(h => h.it) });
    }

    this.keys = [];
    let n = 0;
    const html = secs.map(sec => {
      if (!sec.items.length) return '';
      const rows = sec.items.map(it => {
        this.keys.push(it.key);
        const i = n++;
        return `<button class="pal-i${i === 0 ? ' sel' : ''}" data-i="${i}" onclick="palettePick('${it.key}')">
          ${svg(it.ico || 'dot')}<span class="pal-l">${mark(it.label, q)}</span>
          <span class="pal-g">${esc(groupOf(it.key))}</span>
        </button>`;
      }).join('');
      return (sec.title ? `<div class="pal-sec">${sec.title}</div>` : '') + rows;
    }).join('');

    body.innerHTML = this.keys.length ? html
      : `<div class="pal-empty">没有找到「${esc(String(query || '').trim())}」<br>试试「入库」「客户」「应收」，或拼音首字母 rk / kh / ys</div>`;
    this.idx = 0;
  },


  key(e) {
    if (e.key === 'Escape') { e.preventDefault(); this.close(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!this.keys.length) return;
      this.idx = (this.idx + (e.key === 'ArrowDown' ? 1 : -1) + this.keys.length) % this.keys.length;
      this.sel();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const k = this.keys[this.idx];
      if (k) this.pick(k);
    }
  },

  sel() {
    if (!this.el) return;
    const rows = this.el.querySelectorAll('.pal-i');
    rows.forEach((r, i) => r.classList.toggle('sel', i === this.idx));
    const cur = rows[this.idx];
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  },

  pick(key) { this.close(); go(key); },

  close() {
    if (!this.el) return;
    const el = this.el;
    this.el = null;
    el.remove();
    if (this.prev && this.prev.focus) this.prev.focus();
  }
};

/* 搜索词在名称里高亮：先转义再插 <b>，避免把用户输入当 HTML */
function mark(label, q) {
  const text = String(label || '');
  if (!q) return esc(text);
  const at = text.toLowerCase().indexOf(q);
  if (at < 0) return esc(text);
  return esc(text.slice(0, at)) + '<b>' + esc(text.slice(at, at + q.length)) + '</b>' + esc(text.slice(at + q.length));
}

function paletteShow() { Palette.show(); }
function palettePick(key) { Palette.pick(key); }

/* ---------------- 页面切换 ---------------- */
/**
 * 切页只换内容区，不重建外壳。
 * 原来是整页 innerHTML 重写，侧栏跟着重建、滚动位置归零，
 * 一点下方菜单，刚点的项就从视野里消失，看着像"又跳回首页"。
 */
function go(route) {
  if (!PAGES[route]) route = 'dashboard';
  App.route = route;
  Nav.load();

  // 从搜索面板跳到被收起的组：先展开这组，再定位
  const g = groupOf(route);
  if (g && Nav.open[g] === false) {
    Nav.open[g] = true;
    Nav.save();
    const nav = document.getElementById('nav');
    if (nav) {
      nav.innerHTML = '<i class="nav-ind" id="nav-ind"></i>' + navHTML();
      navIndInit = false;
    }
  }

  if (document.getElementById('page')) renderPage();
  else render();

  try { window.scrollTo(0, 0); } catch { /* 测试环境没有滚动条 */ }
  Nav.push(route);
  Nav.closeDrawer();
}

/* 只换内容，侧栏和顶栏保持不动 */
function renderPage() {
  const el = document.getElementById('page');
  if (!el) { render(); return; }
  const pageFn = PAGES[App.route] || PAGES.dashboard;
  if (el.classList) el.classList.remove('page-enter');
  void el.offsetWidth;      // 强制重排，让入场动画每次都能重放
  el.innerHTML = pageFn();
  if (el.classList) el.classList.add('page-enter');
  if (pageFn.afterRender) pageFn.afterRender();
  fitTables();
  watchTables();

  syncNav();
  // 开票角标（由 pages-invoice.js 提供，没加载时静默跳过）
  if (typeof refreshNavBadge === 'function') refreshNavBadge();
  const crumb = document.getElementById('crumb');
  if (crumb) crumb.innerHTML = findTitle(App.route).crumb;
  const t = findTitle(App.route).label;
  document.title = t + ' · 万楼进销存';
}

/* ---------------- 渲染外壳 ---------------- */
function render() {
  const root = document.getElementById('app');
  if (!App.user) {
    root.innerHTML = renderLogin();
    loadLoginSlider();
    // 左侧装饰：时钟 + 当日天气 + 话术流（天气/AI 失败都不影响登录）
    if (typeof startClock === 'function') startClock();
    if (typeof loadLoginWeather === 'function') loadLoginWeather();
    if (typeof loadLoginStream === 'function') loadLoginStream();
    return;
  }

  Nav.load();

  // 当前路由若没有权限，回落到看板，避免渲染出空白页
  const allowed = new Set();
  for (const grp of MENU) for (const i of grp.items) if (!i.perm || can(i.perm)) allowed.add(i.key);
  if (!allowed.has(App.route)) App.route = 'dashboard';

  const pageFn = PAGES[App.route] || PAGES.dashboard;
  const title = findTitle(App.route);
  const keepScroll = (document.getElementById('nav-scroll') || {}).scrollTop || 0;

  root.innerHTML = `
    <div class="app${Nav.collapsed ? ' nav-mini' : ''}" id="shell">
      <div class="nav-scrim" onclick="navDrawerClose()"></div>
      <aside class="side" id="side">
        <div class="brand">
          <span class="brand-logo" role="img" aria-label="河南万楼商贸有限公司"
                title="${Nav.collapsed ? '展开菜单' : '河南万楼商贸有限公司'}"
                ${Nav.collapsed ? 'onclick="navToggle()"' : ''}></span>
          <div class="brand-t"><b>万楼进销存</b><small>河南万楼商贸有限公司</small></div>
          <button class="brand-fold" onclick="navToggle()"
                  aria-label="${Nav.collapsed ? '展开菜单' : '收起菜单'}"
                  title="${Nav.collapsed ? '展开菜单' : '收起菜单，给内容腾地方'}">${svg(Nav.collapsed ? 'unfold' : 'fold')}</button>
          <button class="brand-x" onclick="navDrawerClose()" aria-label="收起菜单">×</button>
        </div>
        <button class="nav-search" onclick="paletteShow()" title="搜索功能（Ctrl + K）">
          ${svg('search')}<span>搜索功能</span><kbd>Ctrl K</kbd>
        </button>
        <div class="nav-wrap">
          <div class="nav-scroll" id="nav-scroll">
          <div id="nav-recent">${Nav.recentInner()}</div>
            <nav class="nav" id="nav"><i class="nav-ind" id="nav-ind"></i>${navHTML()}</nav>
          </div>
          <div class="nav-fade" id="nav-fade"></div>
        </div>
        <div class="side-foot">
          <span class="avatar">${esc((App.user.name || '?').slice(0, 1))}</span>
          <div class="side-me" onclick="go('me')" title="我的账号">
            <b>${esc(App.user.name)}</b>
            <small>${ROLE_NAME[App.user.role] || App.user.role}</small>
          </div>
          <button class="foot-btn" onclick="logout()" title="退出登录">${svg('logout')}</button>
        </div>
      </aside>
      <div class="main">
        <div class="top">
          <button class="top-menu" onclick="navDrawer()" title="打开菜单">${svg('menu')}</button>
          <div class="crumb" id="crumb">${title.crumb}</div>
          <div class="spacer"></div>
          <button class="top-search" onclick="paletteShow()" title="搜索功能（Ctrl + K）">
            ${svg('search')}<span>搜索</span><kbd>Ctrl K</kbd>
          </button>
          <div class="who">${whoHtml()}</div>
          <button class="btn sm" onclick="logout()">退出</button>
        </div>
        <div class="content page-enter" id="page">${pageFn()}</div>
      </div>
    </div>`;

  if (pageFn.afterRender) pageFn.afterRender();

  // 重建外壳时把侧栏滚动位置还回去（改权限之类的操作会走到这里）
  const box = document.getElementById('nav-scroll');
  if (box && keepScroll) box.scrollTop = keepScroll;
  if (box && box.addEventListener) box.addEventListener('scroll', updateNavFade, { passive: true });
  navIndInit = false;
  syncNav();
  fitTables();
  watchTables();
  document.title = title.label + ' · 万楼进销存';
}

function navDrawerClose() { Nav.closeDrawer(); }

function findTitle(key) {
  for (const g of MENU) {
    for (const i of g.items) {
      if (i.key === key) {
        return { label: i.label, crumb: `${esc(g.group)}<i>/</i><b>${esc(i.label)}</b>` };
      }
    }
  }
  return { label: '首页看板', crumb: '<b>首页看板</b>' };
}

/* ---------------- 登录 ---------------- */
/* 滑块验证的状态在 login.js 的 LoginSlider 里 */

/* 登录失败时把已填的账号密码回填，用户改一个字就能重试，不用重打 */
function renderLogin(err, username, password) {
  // 左侧的问候、天气、话术由 login.js 提供，重渲染时保持同一批文案
  const left = typeof loginLeftHtml === 'function' ? loginLeftHtml() : '<div class="login-left"></div>';
  return `<div class="login">
    ${left}
    <div class="login-right">
      <div class="login-form-h">
        <h2>登录</h2>
        <p>请输入账号和密码，并拖动滑块完成验证</p>
      </div>
      ${err ? `<div class="login-err">${esc(err)}</div>` : ''}
      <div class="login-field"><label>账号</label><input id="lg-u" autocomplete="username" value="${esc(username || '')}"></div>
      <div class="login-field"><label>密码</label><input id="lg-p" type="password" autocomplete="current-password"
        value="${esc(password || '')}"
        onkeydown="if(event.key==='Enter')doLogin()"></div>
      <div class="login-field"><label>安全验证</label>
        <div class="lg-slider" id="lg-slider">
          <div class="lg-slider-fill" id="lg-sl-fill"></div>
          <span class="lg-slider-text" id="lg-sl-text">按住滑块，拖动到最右</span>
          <div class="lg-slider-handle" id="lg-sl-handle"></div>
        </div>
      </div>
      <button class="login-btn" onclick="doLogin()">登 录</button>
      <div class="login-help">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.8v.2"/></svg>
        <span>忘记密码找公司管理员重置；账号停用、权限不对也找管理员。</span>
      </div>
    </div>
  </div>`;
}

/* 登录锁定倒计时：输错 3 次后按钮变灰，按秒数倒计时，到点自动恢复 */
let loginLockTimer = null;

function startLoginLock(sec) {
  if (loginLockTimer) { clearInterval(loginLockTimer); loginLockTimer = null; }
  let left = Math.max(1, Math.round(Number(sec) || 60));
  const paint = () => {
    const btn = document.querySelector('.login-btn');
    const errEl = document.querySelector('.login-err');
    if (left > 0) {
      if (btn) { btn.disabled = true; btn.textContent = `请等待 ${left} 秒`; }
      if (errEl) errEl.textContent = `密码连续输错 3 次，请 ${left} 秒后再试`;
      left -= 1;
      return;
    }
    clearInterval(loginLockTimer); loginLockTimer = null;
    if (btn) { btn.disabled = false; btn.textContent = '登 录'; }
    if (errEl) errEl.textContent = '现在可以重新登录了';
  };
  paint();
  loginLockTimer = setInterval(paint, 1000);
}

async function doLogin() {
  if (loginLockTimer) return; // 倒计时没走完，点了也不发请求
  const u = document.getElementById('lg-u').value.trim();
  const p = document.getElementById('lg-p').value;
  const sl = typeof LoginSlider !== 'undefined' ? LoginSlider : null;
  const rerender = msg => {
    document.getElementById('app').innerHTML = renderLogin(msg, u, p);
    loadLoginSlider(); // 已验证过就不用再拖一次
    if (typeof startClock === 'function') startClock();
    if (typeof loadLoginWeather === 'function') loadLoginWeather(); // 有缓存，不会重复请求
    if (typeof loadLoginStream === 'function') loadLoginStream();
    const pw = document.getElementById('lg-p');
    if (pw) { pw.focus(); pw.setSelectionRange(pw.value.length, pw.value.length); }
  };
  if (!u || !p) { rerender('请输入账号和密码'); return; }
  if (sl && sl.on && !sl.done) { rerender('请先把滑块拖到最右完成验证'); return; }
  try {
    const d = await api('/auth/login', 'POST', {
      username: u, password: p, slider_token: sl ? sl.token : ''
    });
    if (loginLockTimer) { clearInterval(loginLockTimer); loginLockTimer = null; }
    App.token = d.token;
    App.user = d.user;
    localStorage.setItem('wl_token', d.token);
    await loadMe();
    go('dashboard');
  } catch (e) {
    rerender(e.message);
    if (e.retryAfter) startLoginLock(e.retryAfter);
    // 滑块验证没过/过期：打回未验证状态，重新拖
    if (e.sliderFail && sl) {
      sl.reset();
      loadLoginSlider(true);
    }
  }
}

async function loadMe() {
  const d = await api('/auth/me');
  App.user = d.user;
  App.perms = new Set(d.permissions);
  // 公司信息用于报价单、合同打印抬头
  try { App.settings = (await api('/settings')).settings || {}; } catch { App.settings = App.settings || {}; }
  await loadSeal();
}

/** 电子签章图片单独拉一次：没上传时就是空串，几乎不耗时 */
async function loadSeal() {
  try { App.seal = await api('/settings/seal'); }
  catch { App.seal = { image: '', size_mm: 40 }; }
}

/**
 * 合同上的盖章内容
 * 上传了公司印章图片就盖真图；没上传时退回代码画的样式章（红圈 + 文字），
 * 这样老合同和没配置印章的环境表现不变
 */
function sealHtml() {
  const seal = App.seal || {};
  const mm = Number(seal.size_mm) || 40;
  if (seal.image) {
    return `<img class="seal-img" src="${seal.image}" style="width:${mm}mm;height:${mm}mm" alt="电子签章">`;
  }
  return '<span class="seal"><b>河南万楼商贸</b>电子签章</span>';
}

async function logout(silent) {
  try { if (!silent) await api('/auth/logout', 'POST'); } catch {}
  App.token = ''; App.user = null; App.perms = new Set();
  localStorage.removeItem('wl_token');
  // 退出时把浮层收拾干净，别让搜索面板或手机抽屉压在登录页上
  if (typeof Palette !== 'undefined') Palette.close();
  if (typeof Nav !== 'undefined') Nav.closeDrawer();
  // 下次进登录页换一批问候语和话术，滑块也要重新拖
  if (typeof LoginDecor !== 'undefined') LoginDecor.reset();
  if (typeof LoginSlider !== 'undefined') LoginSlider.reset();
  render();
}

/* ---------------- 通用页面辅助 ---------------- */
const PAGES = {};

/* 注册页面。传函数则注册并返回它（支持 page('x').afterRender = ...）；
   不传函数则只取已注册的页面，不会覆盖。 */
function page(name, fn) {
  if (typeof fn === 'function') { PAGES[name] = fn; return fn; }
  return PAGES[name];
}

function tableWrap(headers, rows, emptyText = '暂无数据') {
  if (!rows.length) return `<div class="card"><div class="empty">${emptyText}</div></div>`;
  return `<div class="tw"><table>
    <thead><tr>${headers.map(h => `<th class="${h.r ? 'r' : ''}">${h.label}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody>
  </table></div>`;
}

/* ---------------- 表格自适应 ---------------- */
/* 字号放大后，十几个列的列表在 1366 宽的屏上会顶出容器，要往右拖才看得到「操作」列。
   渲染完量一次：放得下就保持内容自然宽度；放不下就收窄。
   收窄不是一刀切等比：日期、金额这类截了就废的列不许动，优先压单号、客户名这类
   可以省略的长文本（悬停有 title 看全文），实在不够再动中等列，最后才轮到它们。
   打印预览按 A4 纸宽排版，不参与收窄。 */
const FIT_SKIP = '.a4-preview,.a4,.no-fit';   // A4 打印预览、导出模板不压
const FIT_RIGID = /日期|时间|金额|数量|单价|成本|毛利|余额|合计|税率|折扣|状态/;   // 0 档：截了就没法用
const FIT_MID = /结算|操作|备注|来源|单位|仓库|方式|类型|品牌/;                     // 1 档：宁可窄一点
const FIT_ID = /单据号|单号|编号|编码|发票号/;      // 单号类：认单据全靠它，得留够宽度
const FIT_NAME = /名称$|品名$|^(客户|供应商|物料|商品|产品)$/;   // 主体名称：认人认货全靠它
const FIT_SPEC = /型号|规格/;        // 型号规格：认货的第二把钥匙，不能压成一串省略号
const FIT_MIN = 58;      // 普通列最窄像素
const FIT_MIN_MID = 76;  // 中等列最窄
const FIT_MIN_ID = 112;  // 单号列最窄，窄了就成了 CKADMIN-I，认不出是哪张单
const FIT_MIN_NAME = 92; // 名称列最窄，至少要看出是哪家客户、哪个物料
const FIT_MIN_SPEC = 118; // 型号规格最窄，DTLQ-95 / 150# 这类型号要能一眼看完
const FIT_MIN_ACT = 92;  // 操作列塞了两个按钮时的最窄宽度
const FIT_TIER0_COMPACT = 84;   // 退让一档时，日期/金额这类列允许压到这里
const FIT_HARD = 50;     // 最后兜底：所有列都退到这一步，宁可截断也不要横向滚动

/** 列的重要程度：0 不许截，1 少截一点，2 优先压缩 */
function fitTier(th) {
  if (th.classList.contains('r')) return 0;          // 右对齐的都是数字
  const t = (th.textContent || '').trim();
  if (FIT_RIGID.test(t)) return 0;
  if (FIT_ID.test(t) || FIT_NAME.test(t) || FIT_MID.test(t) || FIT_SPEC.test(t)) return 1;
  return 2;
}

/** 这一列至少要留多宽 */
function fitBase(th, tier, nat) {
  const t = (th.textContent || '').trim();
  // 勾选列表头只有一个复选框，按普通列留 58px 纯属浪费，会把单号、客户名挤到认不出
  if (!t && th.querySelector && th.querySelector('input[type=checkbox]')) return 34;
  if (tier === 0) return nat;
  if (FIT_ID.test(t)) return FIT_MIN_ID;
  if (FIT_SPEC.test(t)) return FIT_MIN_SPEC;
  if (FIT_NAME.test(t)) return FIT_MIN_NAME;
  return tier === 1 ? FIT_MIN_MID : FIT_MIN;
}

function fitTable(t) {
  const host = t.parentElement;
  if (!host || !host.clientWidth) return;
  if (t.closest && t.closest(FIT_SKIP)) return;

  const cs = getComputedStyle(host);
  const av = Math.floor(host.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
  if (av < 160) return;                       // 容器太窄（抽屉、手机端），交给横向滚动

  // 同宽、同数据量过一遍就够，避免观察器反复触发重复测量
  const rows = t.tBodies && t.tBodies[0] ? t.tBodies[0].rows.length : 0;
  const sig = av + ':' + rows + ':' + (t.textContent || '').length;
  if (t.dataset && t.dataset.fitSig === sig) return;

  // 先还原自然布局再量，保证反复调用结果一致
  const oldCg = t.querySelector('colgroup.fit');
  if (oldCg) oldCg.remove();
  t.style.tableLayout = '';
  t.style.width = '';
  if (t.classList) { t.classList.remove('fit-tight'); t.classList.remove('has-fit'); }

  const head = t.tHead && t.tHead.rows.length ? t.tHead.rows[t.tHead.rows.length - 1] : null;
  if (!head) return;
  const ths = [...head.cells];
  if (ths.length < 3) return;                                     // 三列以内怎么都放得下
  if (ths.some(th => th.colSpan > 1 || th.rowSpan > 1)) return;   // 表头有合并，列对不上

  const total = Math.ceil(t.getBoundingClientRect().width);
  if (total <= av + 1) { if (t.dataset) t.dataset.fitSig = sig; return; }   // 本来就放得下

  const nat = ths.map(th => Math.round(th.getBoundingClientRect().width));
  const tiers = ths.map(fitTier);
  /* 最窄宽度不低于表头文字本身，否则表头会被截成「客户…」。
     注意不能用 th.scrollWidth：自动布局下表头宽度就等于列宽，量不出「文字本来多宽」 */
  const range = document.createRange();
  const headW = ths.map(th => {
    try {
      range.selectNodeContents(th);
      return Math.ceil(range.getBoundingClientRect().width) + 26;   // + 左右内边距
    } catch { return 0; }
  });
  // 一格里挤了两个按钮的操作列，得留出按钮的宽度，不然点都点不到
  const bodyRows = t.tBodies && t.tBodies[0] ? [...t.tBodies[0].rows] : [];
  const multiBtn = ths.map((th, i) => bodyRows.some(r => r.cells[i] && r.cells[i].querySelectorAll('.btn').length > 1));

  /* 三级退让，能保住多少是多少：先按档位正常收；不行把各档下限再降一档继续按档位收；
     还不行才让表头折行、所有列一起等比缩（宁可截断也不横向滚动）。 */
  const sumOf = (arr) => arr.reduce((a, b) => a + b, 0);
  const presetNormal = ths.map((th, i) => Math.min(nat[i],
    Math.max(fitBase(th, tiers[i], nat[i]), headW[i], multiBtn[i] ? FIT_MIN_ACT : 0)));
  const presetTight = ths.map((th, i) => {
    const tier = tiers[i];
    const base = tier === 0 ? Math.min(nat[i], FIT_TIER0_COMPACT)
      : tier === 1 ? FIT_MIN_MID - 4 : FIT_HARD;
    // 表头允许折两行，就不用为单行表头占那么宽
    return Math.min(nat[i], Math.max(base, Math.ceil(headW[i] / 2) + 6, multiBtn[i] ? FIT_MIN_ACT - 8 : 0));
  });
  const presetHard = ths.map((th, i) => {
    const name = (th.textContent || '').trim();
    // 兜底也不亏待认人认货的列，宽度从数字列里匀
    const base = multiBtn[i] ? FIT_MIN_ACT - 8
      : FIT_ID.test(name) ? 92
        : FIT_NAME.test(name) ? 76
          : FIT_HARD;
    return Math.min(nat[i], Math.max(base, Math.ceil(headW[i] / 2) + 6));
  });

  let floors = presetNormal, tight = false;
  if (sumOf(floors) >= av) {
    floors = presetTight; tight = true;
    if (sumOf(floors) >= av) {
      floors = presetHard;
      if (sumOf(floors) >= av) {          // 实在太窄（手机），交给 .tw 横滚
        if (t.dataset) t.dataset.fitSig = sig;
        return;
      }
    }
  }

  // 让出宽度：把 idx 这些列按各自余量比例往回收，收到最窄为止
  const widths = nat.slice();
  const sumW = () => widths.reduce((a, b) => a + b, 0);
  const giveBack = (idx) => {
    const need = sumW() - av;
    if (need <= 0) return;
    const slack = idx.map(i => Math.max(0, widths[i] - floors[i]));
    const totalSlack = slack.reduce((a, b) => a + b, 0);
    if (!totalSlack) return;
    const take = Math.min(need, totalSlack);
    idx.forEach((i, k) => {
      widths[i] = Math.max(floors[i], widths[i] - Math.round((slack[k] * take) / totalSlack));
    });
  };
  if (floors === presetHard) {
    giveBack(widths.map((_, i) => i));          // 兜底档：不分档，所有列一起按比例缩，宽列多让
  } else {
    // 先压 2 档，不够再压 1 档，最后才动不许截的列
    for (const tier of [2, 1, 0]) giveBack(tiers.map((v, i) => (v === tier ? i : -1)).filter(i => i >= 0));
  }
  // 取整误差落到最宽那列，保证刚好填满、不超出
  const diff = av - sumW();
  if (diff > 0) {
    const wide = widths.indexOf(Math.max(...widths));
    widths[wide] += diff;
  } else if (diff < 0) {
    const wide = widths.indexOf(Math.max(...widths));
    widths[wide] = Math.max(floors[wide], widths[wide] + diff);
  }

  const cg = document.createElement('colgroup');
  cg.className = 'fit';
  widths.forEach(w => {
    const col = document.createElement('col');
    col.style.width = w + 'px';
    cg.appendChild(col);
  });
  t.insertBefore(cg, t.firstChild);
  t.style.tableLayout = 'fixed';
  t.style.width = '100%';
  if (t.classList) t.classList.add('has-fit');
  if (tight) {
    t.classList.add('fit-tight');
    // 一格两个按钮的，允许竖着排，别横着被裁掉一半点不到
    [...t.querySelectorAll('td')].forEach(c => {
      if (c.querySelectorAll('.btn').length > 1 && c.classList) c.classList.add('acts');
    });
  }

  // 收窄后看不全的单元格补 title，悬停可看全文
  [...t.querySelectorAll('td')].forEach(c => {
    if (c.querySelector('input,select,textarea,button')) return;
    const clipped = c.scrollWidth > c.clientWidth + 1;
    // 真溢出的纯文字才给省略号：带标签、按钮的硬裁，不然整块内容会被「…」顶掉
    const atomic = c.querySelector('.tag,.btn,img,svg,canvas');
    if (c.classList) c.classList.toggle('ell', !atomic && clipped);
    if (clipped && !c.title) {
      c.title = (c.textContent || '').replace(/\s+/g, ' ').trim();
      c.dataset.fitTip = '1';
    } else if (!clipped && c.dataset && c.dataset.fitTip) {
      c.removeAttribute('title');
      delete c.dataset.fitTip;
    }
  });
  if (t.dataset) t.dataset.fitSig = sig;
}

function fitTables(root) {
  if (typeof getComputedStyle !== 'function') return;   // 静态测试的假 DOM 里没有布局
  const scope = root || document;
  if (!scope.querySelectorAll) return;
  scope.querySelectorAll('table').forEach(t => {
    try { fitTable(t); } catch { /* 单个表格出问题不影响其它 */ }
  });
}

/* 列表数据是异步回来再重画 innerHTML 的，用观察器兜住，不用每个页面各自记着调用 */
let fitTimer = 0;
function fitTablesSoon() {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => fitTables(), 80);
}
function watchTables() {
  if (watchTables.done) return;
  if (typeof MutationObserver !== 'function' || !document.body) return;
  watchTables.done = true;
  new MutationObserver(fitTablesSoon).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', fitTablesSoon);
}

/* ---------------- 分页 ---------------- */
/* 每个列表各自记住页码、每页条数和筛选条件：翻页不丢筛选，改筛选回到第 1 页 */
const Pager = {};
const Filters = {};

function pgState(key, size = 50) {
  if (!Pager[key]) Pager[key] = { page: 1, size };
  return Pager[key];
}
function filterState(key) {
  if (!Filters[key]) Filters[key] = {};
  return Filters[key];
}
/** 改筛选条件：记下来并回到第 1 页 */
function setFilter(key, patch) {
  Object.assign(filterState(key), patch);
  pgState(key).page = 1;
}
/** 拼到接口地址后面的分页参数 */
function pgQuery(key) {
  const s = pgState(key);
  return `page=${s.page}&size=${s.size}`;
}
/** 分页按钮要把 loader 拼进 onclick 字符串，函数没法直接塞，
 *  这里登记成短名字，点按钮时再取回来调用。 */
const Loaders = {};
let loaderSeq = 0;
function loaderRef(loader) {
  if (typeof loader !== 'function') return loader;
  const id = 'ld' + (++loaderSeq);
  Loaders[id] = loader;
  return id;
}
function callLoader(loader) {
  if (typeof loader === 'function') return loader();
  if (typeof loader === 'string') {
    if (Loaders[loader]) return Loaders[loader]();
    const fn = window[loader];
    if (typeof fn === 'function') return fn();
  }
}
function pgGo(key, loader, page) {
  const s = pgState(key);
  const p = Math.floor(Number(page));
  s.page = Number.isFinite(p) && p >= 1 ? p : 1;
  callLoader(loader);
}
function pgSize(key, loader, el) {
  const s = pgState(key);
  let n = Math.floor(Number(el.value));
  if (!Number.isFinite(n) || n < 1) n = 50;
  if (n > 500) n = 500;
  el.value = n;
  s.size = n; s.page = 1;
  callLoader(loader);
}
/** 分页条：首页/上一页/下一页/末页 + 跳页 + 每页条数 */
function pagerBar(key, meta, loader, unit = '条') {
  if (!meta || !meta.total) return '';
  const ref = loaderRef(loader);
  const btn = (label, page, off) =>
    `<button class="btn sm" ${off ? 'disabled' : ''} onclick="pgGo('${key}','${ref}',${page})">${label}</button>`;
  return `<div class="pager">
    <span class="hint">共 ${meta.total} ${unit}，第 <b>${meta.page}</b> / ${meta.pages} 页</span>
    ${btn('首页', 1, meta.page <= 1)}${btn('上一页', meta.page - 1, meta.page <= 1)}
    ${btn('下一页', meta.page + 1, meta.page >= meta.pages)}${btn('末页', meta.pages, meta.page >= meta.pages)}
    <span class="spacer"></span>
    <span class="hint">跳到</span>
    <input class="inp num pg-jump" type="number" min="1" max="${meta.pages}" value="${meta.page}"
      onchange="pgGo('${key}','${ref}',this.value)">
    <span class="hint">页，每页</span>
    <input class="inp num pg-size" type="number" min="1" max="500" value="${meta.size}"
      onchange="pgSize('${key}','${ref}',this)">
    <span class="hint">条</span>
  </div>`;
}

function statusTag(s) {
  const map = {
    draft: ['mute', '草稿'], pending: ['wait', '待审核'], approved: ['ok', '已审核'],
    rejected: ['no', '已驳回'], void: ['mute', '已作废']
  };
  const [cls, txt] = map[s] || ['mute', s];
  return `<span class="tag ${cls}">${txt}</span>`;
}

function payTag(s) {
  if (s === 'paid') return '<span class="tag ok">已结清</span>';
  if (s === 'partial') return '<span class="tag wait">部分结清</span>';
  return '<span class="tag mute">未结清</span>';
}

/* ---------------- 下载接口返回的文件 ---------------- */
/** 带登录态的下载：path 以 / 开头，例如 /quotes/12/export */
async function downloadApi(path, fallbackName = 'download.xlsx') {
  try {
    const res = await fetch('/api' + path, {
      headers: App.token ? { Authorization: 'Bearer ' + App.token } : {}
    });
    if (res.status === 401) { logout(true); throw new Error('登录已过期，请重新登录'); }
    if (!res.ok) {
      let msg = '下载失败';
      try { msg = (await res.json()).message || msg; } catch { /* 非 JSON */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const cd = res.headers.get('Content-Disposition') || '';
    const name = decodeURIComponent((cd.match(/filename\*=UTF-8''([^;]+)/i) || [])[1] || '') || fallbackName;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 200);
    return true;
  } catch (e) { toast(e.message, 'err'); return false; }
}

/* ---------------- 导出 PDF ---------------- */
/**
 * 把 A4 排好版的 HTML 交给服务端渲染成 PDF 下载
 * 版式与「预览 / 打印」完全一致（同一份模板），发给客户不会被改格式
 * @param {string} bodyHtml A4 内容（不含 <style>，样式由服务端套用）
 * @param {string} filename 下载文件名，例如 报价单_BJ20261101001.pdf
 */
async function downloadPdf(bodyHtml, filename = '导出.pdf') {
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">
<title>${esc(filename)}</title><style>${A4_CSS}</style></head><body>${a4Wrap(bodyHtml)}</body></html>`;
  toast('正在生成 PDF，请稍等…');
  try {
    const res = await fetch('/api/print/pdf', {
      method: 'POST',
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        App.token ? { Authorization: 'Bearer ' + App.token } : {}
      ),
      body: JSON.stringify({ html, filename })
    });
    if (res.status === 401) { logout(true); throw new Error('登录已过期，请重新登录'); }
    if (!res.ok) {
      let msg = 'PDF 生成失败';
      try { msg = (await res.json()).message || msg; } catch { /* 非 JSON */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename.endsWith('.pdf') ? filename : filename + '.pdf';
    a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 200);
    toast('PDF 已生成，可在下载文件夹查看', 'ok');
    return true;
  } catch (e) {
    toast(e.message + '，可改用「打印」后另存为 PDF', 'err');
    return false;
  }
}

/* ---------------- A4 打印 ---------------- */
/** 报价单 / 合同 / 单据的 A4 样式，预览和打印共用 */
const A4_CSS = `
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { font-family: "Songti SC", "SimSun", 宋体, serif; font-size: 12px; color: #111; margin: 0; background: #fff; }
  .a4 { width: 186mm; margin: 0 auto; padding: 4mm 0; }
  .a4 h1 { font-size: 17px; text-align: center; margin: 0 0 2px; letter-spacing: 1px; }
  .a4 h2 { font-size: 20px; text-align: center; margin: 0 0 10px; letter-spacing: 6px; font-weight: 700; }
  .a4 .sub { text-align: center; color: #555; font-size: 11px; margin-bottom: 10px; }
  .a4 .meta { display: flex; justify-content: space-between; font-size: 11.5px; margin: 6px 0; }
  .a4 .info { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  .a4 .info td { border: none; padding: 2px 0; font-size: 11.5px; vertical-align: top; }
  .a4 .info td.k { width: 92px; color: #333; white-space: nowrap; }
  .a4 table.grid { width: 100%; border-collapse: collapse; margin-top: 4px; }
  .a4 table.grid th, .a4 table.grid td { border: 1px solid #444; padding: 4px 6px; font-size: 11px; }
  .a4 table.grid th { background: #f1f3f2; font-weight: 600; text-align: center; }
  .a4 table.grid td.c { text-align: center; }
  .a4 table.grid td.r { text-align: right; }
  .a4 .totals { margin-top: 6px; text-align: right; font-size: 12px; line-height: 1.9; }
  .a4 .totals b { font-size: 13px; }
  .a4 .words { text-align: left; font-size: 11.5px; margin-top: 2px; }
  .a4 .terms { margin-top: 10px; font-size: 11px; line-height: 1.85; color: #222; }
  .a4 .terms p { margin: 0 0 2px; }
  .a4 .sign { margin-top: 22px; display: flex; justify-content: space-between; font-size: 11.5px; }
  .a4 .sign div { width: 46%; line-height: 2; }
  .a4 .seal { display: inline-block; border: 1.5px solid #c0392b; color: #c0392b; border-radius: 50%;
    width: 96px; height: 96px; text-align: center; font-size: 10px; line-height: 1.25; padding-top: 20px;
    transform: rotate(-12deg); margin: 6px 0 0 10px; vertical-align: middle; }
  .a4 .seal b { display: block; font-size: 11px; letter-spacing: 1px; }
  /* 上传的真实印章图片：尺寸由系统设置决定，淡一点更像盖上去的 */
  .a4 .seal-img { vertical-align: middle; margin: 4px 0 0 10px; opacity: .9; object-fit: contain; }
  .a4 .muted { color: #666; }
  .a4 table.sign-table { width: 100%; border-collapse: collapse; margin-top: 26px; }
  .a4 table.sign-table td { border: none; padding: 4px 0; font-size: 11.5px; width: 50%; vertical-align: bottom; }

  /* 抬头（logo + 公司名），报价单/出库单共用 */
  .a4 .head { display: flex; align-items: center; gap: 10px; padding-bottom: 6px; }
  .a4 .head img { width: 20mm; height: 20mm; object-fit: contain; flex: none; }
  .a4 .head .co { line-height: 1.3; }
  .a4 .head .co b { display: block; font-size: 15px; letter-spacing: 1.5px; }
  .a4 .head .co small { display: block; font-size: 8.5px; letter-spacing: .4px; color: #666; }
  .a4 .head .co .addr { font-size: 9.5px; color: #555; margin-top: 2px; }

  /* 左右分栏的收发件信息（对齐原报价单模板） */
  .a4 table.parties { width: 100%; border-collapse: collapse; margin: 4px 0 8px; }
  .a4 table.parties td { border: none; padding: 2.5px 0; font-size: 11.5px; vertical-align: top; }
  .a4 table.parties td.k { width: 74px; color: #333; white-space: nowrap; }
  .a4 table.parties td.line { border-bottom: 1px dotted #999; }

  /* 打印分页控制：表头每页重复，单行不被拦腰截断，落款不跨页 */
  .a4 table.grid thead { display: table-header-group; }
  .a4 table.grid tr { page-break-inside: avoid; break-inside: avoid; }
  .a4 table.grid td { word-break: break-word; }
  .a4 .keep { page-break-inside: avoid; break-inside: avoid; }
  .a4 .notes { margin-top: 8px; font-size: 11px; line-height: 1.8; color: #222; }
  .a4 .notes p { margin: 0; }
`;

/** 公司 logo：预览时用相对路径，打印时自动转成绝对地址 */
const LOGO_SRC = '/logo.png';

/** 把一段 HTML 直接打印（用隐藏 iframe，不弹新窗口，避免被拦截） */
/** 统一套上 .a4 容器：A4_CSS 的规则全部挂在这个类下面，漏了就会错版 */
const A4_OPEN = '<div class="a4">';
const A4_CLOSE = '</div>';
function a4Wrap(bodyHtml) {
  const s = String(bodyHtml || '').trim();
  return s.startsWith(A4_OPEN) ? s : A4_OPEN + s + A4_CLOSE;
}

function printHtml(bodyHtml, title) {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('style', 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;');
  iframe.title = title || '打印';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow.document;
  // 打印 iframe 是 about:blank，没有站点根，图片相对路径加载不到，统一换成绝对地址
  const origin = (typeof location !== 'undefined' && location.origin) ? location.origin : '';
  const html = a4Wrap(String(bodyHtml).replace(/src="\/([^"]*)"/g, (m, p) => `src="${origin}/${p}"`));
  doc.open();
  doc.write(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>${esc(title || '打印')}</title>
    <style>${A4_CSS}</style></head><body>${html}</body></html>`);
  doc.close();
  let fired = false;
  const fire = () => {
    if (fired) return;
    fired = true;
    try { iframe.contentWindow.focus(); iframe.contentWindow.print(); } catch (e) { toast('浏览器阻止了打印，请用预览窗口的打印按钮', 'err'); }
  };
  // 等 logo 图片加载完再唤起打印，否则抬头可能打出空白
  const waitThenPrint = () => {
    let imgs = [];
    try { imgs = Array.from(iframe.contentWindow.document.images || []); } catch { imgs = []; }
    const pending = imgs.filter(im => !im.complete);
    if (!pending.length) { fire(); return; }
    let left = pending.length;
    const done = () => { if (--left <= 0) setTimeout(fire, 80); };
    pending.forEach(im => {
      im.addEventListener('load', done, { once: true });
      im.addEventListener('error', done, { once: true });
    });
    setTimeout(fire, 3000); // 图片实在加载不出来也要能打
  };
  setTimeout(waitThenPrint, 150);
  setTimeout(() => iframe.remove(), 60000);
}

/** 在弹窗里预览 A4 内容（缩放显示，不打印） */
function previewA4(title, bodyHtml, extraFooter = '') {
  openDialog({
    title,
    size: 'lg',
    body: `<div class="a4-preview"><style>${A4_CSS}</style><div class="a4">${bodyHtml}</div></div>`,
    footer: `<button class="btn" onclick="closeDialog()">关闭</button>${extraFooter}
      <button class="btn primary" onclick="printHtml(document.querySelector('.a4-preview .a4').outerHTML, '${esc(title)}')">打印 A4</button>`
  });
}

/* ---------------- 全局快捷键 ---------------- */
/* Ctrl/⌘ + K 唤起功能搜索；Esc 依次关掉搜索面板、抽屉、弹窗 */
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('keydown', (e) => {
    if (App.user && (e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
      e.preventDefault();
      Palette.toggle();
      return;
    }
    if (e.key === 'Escape') {
      // 由内到外关：搜索面板 → 手机抽屉 → 弹窗
      if (Palette.el) { e.preventDefault(); Palette.close(); return; }
      if (Nav.drawerOpen()) { e.preventDefault(); Nav.closeDrawer(); return; }
      closeDialog();
    }
  });
}

/* 转回电脑屏幕时把抽屉收掉，否则页面还锁着滚动 */
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('resize', () => {
    if (window.innerWidth > 900) Nav.closeDrawer();
  });
}

/* ==================== 可搜索下拉（客户 / 供应商） ==================== */
/* 客户 1300+、供应商 300+，原生 select 靠滚动找一个名字太费劲。
   这里换成「输入即过滤 + 点击选择」的组合框：点一下展开全部，打字就筛，
   上下键 + 回车也能选，选中后把 id 写进隐藏域，业务代码照旧读 id。

   用法（渲染表单前注册一次，再在模板里占位）：
     ssRegister('doc-partner', [{ id, label, sub }], id => { Draft.data.partner_id = id; });
     ssHtml('doc-partner', { value: d.partner_id, placeholder: '输入客户名称搜索' })

   选项数据存在 SS_STORE 而不是塞进 DOM 属性：上千条序列化进 HTML 会把页面撑大几倍。 */
const SS_STORE = {};
const SS_MAX = 60;   // 面板一次最多渲染 60 条，够翻的了，再多反而卡

function ssRegister(key, items, onPick, opts = {}) {
  SS_STORE[key] = {
    items: (items || []).map(x => ({
      id: x.id,
      label: String(x.label ?? x.name ?? ''),
      sub: String(x.sub || '')
    })).filter(x => x.label),
    onPick,
    word: opts.word || '名称'     // 空结果提示里的名词：客户 / 供应商 / 物料
  };
}

/** 渲染组合框占位 HTML；value 命中选项时直接显示名称 */
function ssHtml(key, opts = {}) {
  const st = SS_STORE[key] || { items: [] };
  const val = opts.value ?? '';
  const hit = st.items.find(x => String(x.id) === String(val));
  return `<div class="ss" data-key="${key}"${opts.boxStyle ? ` style="${opts.boxStyle}"` : ''}>
    <input class="inp ss-input" type="text" autocomplete="off" spellcheck="false"
      placeholder="${esc(opts.placeholder || '点击选择，或输入关键字搜索')}"
      value="${esc(hit ? hit.label : '')}"${hit ? ` title="${esc(hit.label)}"` : ''}
      ${opts.inputStyle ? `style="${opts.inputStyle}"` : ''}
      onfocus="ssOpen(this)" onclick="ssOpen(this)" oninput="ssFilter(this)"
      onkeydown="ssKey(event,this)" onblur="ssBlur(this)">
    <input type="hidden" class="ss-value"${opts.valueId ? ` id="${esc(opts.valueId)}"` : ''} value="${esc(hit ? val : '')}">
    <div class="ss-panel" hidden></div>
  </div>`;
}

function ssBox(el) {
  return el && el.closest ? el.closest('.ss') : null;
}

/** 展开面板：已经选好客户时展示全部，正在手输时才按关键字筛 */
function ssOpen(input) {
  const box = ssBox(input);
  if (!box) return;
  ssCloseAll();
  const hid = box.querySelector('.ss-value');
  ssFill(box, hid && hid.value ? '' : input.value);
  box.classList.add('on');
  const panel = box.querySelector('.ss-panel');
  if (panel) panel.hidden = false;
  ssFit(box, input);
}

/** 面板高度按「输入框到弹窗可见底部」的剩余空间收缩，
    否则贴着底部的字段展开会被 .dlg-body 裁掉一半，只能看到三四条 */
function ssFit(box, input) {
  const panel = box && box.querySelector('.ss-panel');
  if (!panel || !input || !input.getBoundingClientRect) return;
  const scroller = box.closest('.dlg-body') || box.closest('.mask') || null;
  const ir = input.getBoundingClientRect();
  const bottom = scroller && scroller.getBoundingClientRect
    ? scroller.getBoundingClientRect().bottom
    : window.innerHeight;
  const space = bottom - ir.bottom - 16;
  panel.style.maxHeight = Math.max(150, Math.min(264, space)) + 'px';
}

function ssClose(box) {
  if (!box) return;
  box.classList.remove('on');
  const panel = box.querySelector('.ss-panel');
  if (panel) panel.hidden = true;
}

function ssCloseAll() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  document.querySelectorAll('.ss.on').forEach(b => ssClose(b));
}

/** 把过滤后的选项画进面板 */
function ssFill(box, keyword) {
  const st = SS_STORE[box.dataset.key] || { items: [] };
  const panel = box.querySelector('.ss-panel');
  if (!panel) return;
  const q = String(keyword || '').trim().toLowerCase();
  const hit = st.items.filter(it =>
    !q || it.label.toLowerCase().includes(q) || (it.sub && it.sub.toLowerCase().includes(q)));
  const cut = hit.slice(0, SS_MAX);
  const rows = cut.map((it, i) => `<div class="ss-item${i === 0 ? ' on' : ''}" data-id="${esc(it.id)}"
      onmousedown="ssItemDown(event,this)" onclick="ssItem(this)">
      <span class="ss-label">${esc(it.label)}</span>${it.sub ? `<span class="ss-sub">${esc(it.sub)}</span>` : ''}
    </div>`).join('');
  const more = hit.length > SS_MAX
    ? `<div class="ss-more">还有 ${hit.length - SS_MAX} 条，继续输入会缩小范围</div>` : '';
  panel.innerHTML = rows
    ? rows + more
    : `<div class="ss-none">没有匹配的${esc(st.word || '项')}，换个关键字试试</div>`;
}

/* 按下鼠标时别让输入框失焦，否则 blur 先把面板关掉，click 就落空了 */
function ssItemDown(e) { e.preventDefault(); }

function ssItem(el) {
  const box = ssBox(el);
  if (box) ssPick(box, el.dataset.id);
}

/** 选中某一项：写隐藏值、填显示名、回调业务 */
function ssPick(box, id) {
  const st = SS_STORE[box.dataset.key] || { items: [] };
  const it = st.items.find(x => String(x.id) === String(id));
  const input = box.querySelector('.ss-input');
  const hid = box.querySelector('.ss-value');
  if (hid) hid.value = it ? String(it.id) : '';
  if (input) {
    input.value = it ? it.label : '';
    // 输入框放不下整个客户名（列宽 190px），悬停能看全
    input.title = it ? it.label : '';
  }
  ssClose(box);
  if (st.onPick) st.onPick(it ? Number(it.id) : '', it || null);
}

/** 输入即过滤；手输同时把已选 id 清掉，避免「名字改了但还挂在老客户上」 */
function ssFilter(input) {
  const box = ssBox(input);
  if (!box) return;
  const hid = box.querySelector('.ss-value');
  const had = hid && hid.value;
  if (hid) hid.value = '';
  if (had) {
    const st = SS_STORE[box.dataset.key];
    if (st && st.onPick) st.onPick('', null);   // 告诉业务层：现在没选中任何客户
  }
  ssFill(box, input.value);
  box.classList.add('on');
  const panel = box.querySelector('.ss-panel');
  if (panel) panel.hidden = false;
  ssFit(box, input);
}

function ssKey(e, input) {
  const box = ssBox(input);
  if (!box) return;
  const panel = box.querySelector('.ss-panel');
  const open = panel && !panel.hidden;
  if (e.key === 'Escape') { ssClose(box); return; }
  if (!open) {
    // 面板收着时按回车：打全了名字就直接认，否则展开让人挑
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!ssResolve(box)) ssOpen(input);
      return;
    }
    if (e.key === 'ArrowDown') { ssOpen(input); e.preventDefault(); }
    return;
  }
  const items = Array.from(panel.querySelectorAll('.ss-item'));
  if (!items.length) return;
  let idx = items.findIndex(x => x.classList.contains('on'));
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    idx = e.key === 'ArrowDown'
      ? (idx + 1) % items.length
      : (idx - 1 + items.length) % items.length;
    items.forEach((x, i) => x.classList.toggle('on', i === idx));
    if (items[idx].scrollIntoView) items[idx].scrollIntoView({ block: 'nearest' });
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    (items[idx] || items[0]).click();
  }
}

/** 离开输入框：没有明确选中时，尽量按名字兜回一个（手打全名也算选中） */
function ssBlur(input) {
  const box = ssBox(input);
  if (!box) return;
  setTimeout(() => {
    if (!box.classList.contains('on')) return;
    ssClose(box);
    ssResolve(box);
  }, 130);
}

/** 按输入框里的文字兜底认一个：完全同名优先，其次唯一包含；
    有多个候选就不猜——宁可空着让人重选，也别把单挂错客户 */
function ssResolve(box) {
  const st = SS_STORE[box.dataset.key] || { items: [] };
  const input = box.querySelector('.ss-input');
  const hid = box.querySelector('.ss-value');
  const v = (input ? input.value : '').trim();
  if (!v) { if (hid) hid.value = ''; return false; }
  if (hid && hid.value) return true;
  const exact = st.items.filter(x => x.label === v);
  const cand = exact.length ? exact : st.items.filter(x => x.label.includes(v));
  if (cand.length !== 1) return false;
  ssPick(box, cand[0].id);
  return true;
}

/* 点空白处收起展开的面板 */
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('click', (e) => {
    document.querySelectorAll('.ss.on').forEach(box => {
      if (!box.contains(e.target)) ssClose(box);
    });
  });
}
