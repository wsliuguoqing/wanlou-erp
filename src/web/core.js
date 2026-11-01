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
    err.captchaFail = json.captchaFail; // 图形验证码不对，前端据此刷新图片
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
function openDialog({ title, body, footer, size = '', onMount }) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="mask">
      <div class="dialog ${size}">
        <div class="dlg-head">
          <h3>${esc(title)}</h3>
          <button class="x" onclick="closeDialog()">×</button>
        </div>
        <div class="dlg-body">${body}</div>
        ${footer ? `<div class="dlg-foot">${footer}</div>` : ''}
      </div>
    </div>`;
  if (onMount) onMount(root);
  const first = root.querySelector('input:not([type=hidden]),select,textarea');
  if (first) setTimeout(() => first.focus(), 40);
}
function closeDialog() { document.getElementById('modal-root').innerHTML = ''; }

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

/* ---------------- 页面切换 ---------------- */
function go(route) {
  App.route = route;
  render();
  window.scrollTo(0, 0);
}

/* ---------------- 渲染外壳 ---------------- */
const MENU = [
  { group: '工作台', items: [{ key: 'dashboard', label: '首页看板' }] },
  { group: '单据', items: [
    { key: 'out', label: '出库单', perm: 'outbound.view' },
    { key: 'in', label: '入库单', perm: 'inbound.view' },
    { key: 'sret', label: '销售退货', perm: 'sret.view' },
    { key: 'pret', label: '采购退货', perm: 'pret.view' },
    { key: 'quotes', label: '报价单', perm: 'quote.view' },
    { key: 'contracts', label: '合同', perm: 'contract.view' }
  ]},
  { group: '采购', items: [
    { key: 'prices', label: '供应商价格表', perm: 'price.view' },
    { key: 'replenish', label: '补货计划', perm: 'replenish.view' }
  ]},
  { group: '基础资料', items: [
    { key: 'customers', label: '客户管理', perm: 'customer.view' },
    { key: 'suppliers', label: '供应商管理', perm: 'supplier.view' },
    { key: 'materials', label: '物料管理', perm: 'material.view' },
    { key: 'warehouses', label: '仓库管理', perm: 'warehouse.view' }
  ]},
  { group: '库存', items: [
    { key: 'inventory', label: '库存查询', perm: 'inventory.view' },
    { key: 'logs', label: '库存流水', perm: 'inventory.log' },
    { key: 'checks', label: '库存盘点', perm: 'check.view' }
  ]},
  { group: '报表', items: [
    { key: 'carryover', label: '待结转库存', perm: 'report.carryover' },
    { key: 'summary', label: '进销存汇总', perm: 'report.summary' },
    { key: 'profit', label: '经营分析', perm: 'report.profit' },
    { key: 'receivable', label: '应收账款', perm: 'ar.view' },
    { key: 'payable', label: '应付账款', perm: 'ap.view' }
  ]},
  { group: '系统', items: [
    { key: 'users', label: '员工管理', perm: 'user.manage' },
    { key: 'roles', label: '角色权限', perm: 'user.manage' },
    { key: 'oplogs', label: '操作日志', perm: 'log.view' },
    { key: 'settings', label: '系统设置', perm: 'setting.manage' },
    { key: 'me', label: '我的账号' }
  ]}
];

const ROLE_NAME = { sales: '销售员', purchaser: '采购员', finance: '财务', manager: '主管', admin: '超级管理员' };

function render() {
  const root = document.getElementById('app');
  if (!App.user) { root.innerHTML = renderLogin(); loadCaptcha(); return; }

  // 当前路由若没有权限，回落到看板，避免渲染出空白页
  const allowed = new Set();
  for (const g of MENU) for (const i of g.items) if (!i.perm || can(i.perm)) allowed.add(i.key);
  if (!allowed.has(App.route)) App.route = 'dashboard';

  const navHtml = MENU.map(g => {
    const items = g.items.filter(i => !i.perm || can(i.perm));
    if (!items.length) return '';
    return `<div class="nav-g">${g.group}</div>` + items.map(i =>
      `<a class="${App.route === i.key ? 'on' : ''}" onclick="go('${i.key}')">${i.label}</a>`
    ).join('');
  }).join('');

  const pageFn = PAGES[App.route] || PAGES.dashboard;
  const title = findTitle(App.route);

  root.innerHTML = `
    <div class="app">
      <aside class="side">
        <div class="brand"><b>万楼进销存</b><small>河南万楼商贸有限公司</small></div>
        <nav class="nav">${navHtml}</nav>
        <div class="side-foot"><b>${esc(App.user.name)}</b>${ROLE_NAME[App.user.role] || App.user.role}</div>
      </aside>
      <div class="main">
        <div class="top">
          <div class="crumb">${title.crumb}</div>
          <div class="spacer"></div>
          <div class="who">${esc(App.user.name)} · ${ROLE_NAME[App.user.role] || ''}</div>
          <button class="btn sm" onclick="go('me')">我的账号</button>
          <button class="btn sm" onclick="logout()">退出</button>
        </div>
        <div class="content" id="page">${pageFn()}</div>
      </div>
    </div>`;
  if (pageFn.afterRender) pageFn.afterRender();
}

function findTitle(key) {
  for (const g of MENU) for (const i of g.items) if (i.key === key) return { crumb: `${g.group} / <b>${i.label}</b>` };
  return { crumb: '首页' };
}

/* ---------------- 登录 ---------------- */
/* 图形验证码：登录页每次渲染/刷新都重新取一张，服务端一次性校验 */
const Captcha = { id: '', off: false };

async function loadCaptcha() {
  const box = document.getElementById('lg-cap');
  if (!box) return;
  // 整个「图形验证码」这一行（含输入框）在关闭验证码时要一起藏起来
  const field = typeof box.closest === 'function' ? box.closest('.login-field') : null;
  const sub = document.querySelector('.login-right > p');
  const setSub = t => { if (sub) sub.textContent = t; };
  box.innerHTML = '<span class="login-cap-loading">加载中…</span>';
  try {
    const d = await api('/auth/captcha');
    if (!d || d.enabled === false) {
      Captcha.off = true;
      Captcha.id = '';
      if (field) field.style.display = 'none';
      setSub('请输入账号和密码');
      return;
    }
    Captcha.off = false;
    Captcha.id = d.id;
    if (field) field.style.display = '';
    setSub('请输入账号、密码和图形验证码');
    // 用 img 包一层：SVG 以图片方式渲染，不会执行任何脚本
    box.innerHTML = `<img alt="图形验证码" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(d.svg)}">`;
  } catch (e) {
    Captcha.id = '';
    box.innerHTML = '<span class="login-cap-loading">加载失败，点击重试</span>';
  }
}

/* 登录失败时把已填的账号密码回填，用户改一个字就能重试，不用重打 */
function renderLogin(err, username, password) {
  return `<div class="login">
    <div class="login-left">
      <div>
        <h1>让每一支胶带<br><span>都有账可查</span></h1>
        <p>入库、出库、母卷分切、库存流水、应收应付，全部在一套系统里跑通。销售看不到成本，财务看得到利润，谁能删数据由超级管理员说了算。</p>
      </div>
      <footer>河南万楼商贸有限公司 · 进销存系统</footer>
    </div>
    <div class="login-right">
      <h2>登录</h2>
      <p>请输入账号、密码和图形验证码</p>
      ${err ? `<div class="login-err">${esc(err)}</div>` : ''}
      <div class="login-field"><label>账号</label><input id="lg-u" autocomplete="username" value="${esc(username || '')}"></div>
      <div class="login-field"><label>密码</label><input id="lg-p" type="password" autocomplete="current-password"
        value="${esc(password || '')}"
        onkeydown="if(event.key==='Enter')doLogin()"></div>
      <div class="login-field"><label>图形验证码</label>
        <div class="login-cap">
          <input id="lg-c" autocomplete="off" maxlength="4" placeholder="输入右侧 4 位字符"
            onkeydown="if(event.key==='Enter')doLogin()">
          <div class="login-cap-img" id="lg-cap" onclick="loadCaptcha()" title="看不清？点击换一张"></div>
        </div>
      </div>
      <button class="login-btn" onclick="doLogin()">登 录</button>
      <div class="login-tip">
        首次使用请输入超级管理员账号 admin，密码 admin123，登录后请立即修改密码。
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
  const cEl = document.getElementById('lg-c');
  const c = cEl ? cEl.value.trim() : '';
  const rerender = msg => {
    document.getElementById('app').innerHTML = renderLogin(msg, u, p);
    loadCaptcha(); // 验证码是一次性的，换了页面就得换一张
    const pw = document.getElementById('lg-p');
    if (pw) { pw.focus(); pw.setSelectionRange(pw.value.length, pw.value.length); }
  };
  if (!u || !p) { rerender('请输入账号和密码'); return; }
  if (!Captcha.off && !c) { rerender('请输入图形验证码'); return; }
  try {
    const d = await api('/auth/login', 'POST', {
      username: u, password: p, captcha_id: Captcha.id, captcha_code: c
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
    // 验证码输错/过期：把光标放回验证码框，省得用户再去点
    if (e.captchaFail) {
      const el = document.getElementById('lg-c');
      if (el) { el.value = ''; el.focus(); }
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
