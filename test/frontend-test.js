'use strict';
/**
 * 前端静态检查：不启动浏览器，直接加载前端脚本，验证
 * 1. 所有脚本能正常解析并注册页面
 * 2. 菜单里每个 key 都有对应的页面函数
 * 3. 每个页面在给定数据下能渲染出 HTML 而不抛错
 * 4. 销售员视角下不出现成本列
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const WEB = path.join(__dirname, '..', 'src', 'web');
// 浏览器里这些脚本共用一个全局作用域，login.js 也一起加载：
// 顶层同名 const 会让后加载的那个脚本整段解析失败（登录页曾因此左侧整块空白）
const FILES = ['core.js', 'login.js', 'pages-docs.js', 'pages-invoice.js', 'pages-base.js', 'pages-reports.js',
  'pages-trend.js', 'pages-quote.js', 'pages-contract.js', 'pages-price.js', 'pages-replenish.js', 'pages-admin.js'];

const fakeEl = () => ({
  innerHTML: '', value: '', textContent: '', style: {}, classList: { add() {}, remove() {}, toggle() {} },
  appendChild() {}, remove() {}, focus() {}, click() {}, addEventListener() {},
  querySelector: () => null, querySelectorAll: () => [], setAttribute() {}, getAttribute: () => null
});

const sandbox = {
  console,
  document: {
    getElementById: () => fakeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => fakeEl(),
    addEventListener() {},
    body: fakeEl()
  },
  window: { addEventListener() {}, scrollTo() {}, location: { href: '' } },
  localStorage: { getItem: () => '', setItem() {}, removeItem() {} },
  fetch: async () => ({ status: 200, json: async () => ({ ok: true, data: { list: [], stats: {}, warehouses: [] } }) }),
  setTimeout, clearTimeout, URL, URLSearchParams,
  Blob: class { constructor() {} }
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

let failed = 0;
const fail = (m) => { console.error('  ✗ ' + m); failed++; };
const pass = (m) => console.log('  ✓ ' + m);

const ALL_PERMS = [
  'outbound.view','outbound.create','outbound.edit','outbound.delete','outbound.audit','outbound.void','outbound.invoice',
  'inbound.view','inbound.create','inbound.edit','inbound.delete','inbound.audit','inbound.void','inbound.pay',
  'sret.view','sret.create','sret.audit','sret.void','pret.view','pret.create','pret.audit','pret.void',
  'customer.view','customer.create','customer.edit','customer.delete',
  'supplier.view','supplier.create','supplier.edit','supplier.delete',
  'material.view','material.create','material.edit','material.delete',
  'warehouse.view','warehouse.manage','inventory.view','inventory.log',
  'check.view','check.create','check.audit','check.void',
  'report.carryover','report.summary','report.profit','ar.view','ap.view',
  'payment.receive','payment.pay','cost.view','user.manage','log.view',
  'invoice.view','invoice.apply','invoice.manage',   // 开票申请/处理
  'setting.manage','backup.manage','migration.manage',
  'quote.view','quote.create','quote.edit','quote.delete','quote.export',
  'contract.view','contract.create','contract.edit','contract.sign','contract.export',
  'price.view','price.manage','replenish.view'
];

const EXPORTS = {
  'core.js': ['App', 'PAGES', 'MENU', 'ROLE_NAME', 'ICONS', 'Nav', 'Palette'],
  'pages-docs.js': ['DOC_CONF', 'DocState'],
  'pages-base.js': ['BaseState'],
  'pages-reports.js': ['RepState'],
  'pages-trend.js': ['TrendState'],
  'pages-quote.js': ['QuoteState'],
  'pages-contract.js': ['ContractState'],
  'pages-price.js': ['PriceState'],
  'pages-replenish.js': ['ReplenishState'],
  'pages-admin.js': ['AdminState']
};

console.log('\n========== 前端静态检查 ==========\n');

/* 加载脚本；core.js 之后注入身份 */
for (const f of FILES) {
  const code = fs.readFileSync(path.join(WEB, f), 'utf8');
  const epilogue = (EXPORTS[f] || []).map(n => `try{globalThis.${n}=${n};}catch(e){}`).join('\n');
  try {
    vm.runInContext(code + '\n;' + epilogue, sandbox, { filename: f });
    pass(`加载 ${f}`);
    if (f === 'core.js') {
      sandbox.App.token = 'test-token';
      sandbox.App.user = { id: 1, username: 'admin', name: '超级管理员', role: 'admin' };
      sandbox.App.perms = new Set(ALL_PERMS);
    }
  } catch (e) {
    fail(`加载 ${f} 失败：${e.message}`);
  }
}

const PAGES = sandbox.PAGES;
const MENU = sandbox.MENU;
if (!PAGES) { fail('PAGES 未定义'); process.exit(1); }

/* 菜单与页面一一对应 */
const menuKeys = [];
for (const g of MENU) for (const it of g.items) menuKeys.push(it.key);
console.log(`\n菜单 ${menuKeys.length} 项：${menuKeys.join(', ')}\n`);
for (const k of menuKeys) {
  if (typeof PAGES[k] !== 'function') fail(`菜单项 ${k} 没有页面函数`);
  else pass(`${k} 已注册`);
}

/* 逐个渲染 */
console.log('\n--- 渲染页面 ---\n');
for (const k of menuKeys) {
  if (typeof PAGES[k] !== 'function') continue;
  try {
    const html = PAGES[k]();
    if (typeof html !== 'string' || html.length < 20) fail(`${k} 渲染结果异常`);
    else pass(`${k} → ${html.length} 字符`);
  } catch (e) {
    fail(`${k} 渲染抛错：${e.message}`);
  }
}

/* 事件处理器引用的函数是否都真的定义了（函数名打错是前端最容易出的运行时错误） */
console.log('\n--- 事件处理器 ---\n');
{
  const SKIP = new Set(['event', 'this', 'return', 'if', 'typeof', 'void']);
  const seen = new Set();
  const missing = [];

  const check = (fn, where) => {
    if (SKIP.has(fn) || seen.has(fn)) return;
    seen.add(fn);
    let t = 'undefined';
    try { t = vm.runInContext('typeof ' + fn, sandbox); } catch { t = 'undefined'; }
    if (t !== 'function') missing.push(`${fn}（${where}）`);
  };

  // 1) 渲染出来的 HTML（初始页面）
  for (const k of menuKeys) {
    if (typeof PAGES[k] !== 'function') continue;
    let html;
    try { html = PAGES[k](); } catch { continue; }
    for (const m of String(html).matchAll(/\son[a-z]+="([A-Za-z_$][\w$]*)\(/g)) check(m[1], k + ' 页面');
  }
  // 2) 源码文本（弹窗、卡片等渲染时才拼出来的 HTML 也在里面）
  for (const f of FILES) {
    const code = fs.readFileSync(path.join(WEB, f), 'utf8');
    for (const m of code.matchAll(/\son[a-z]+="([A-Za-z_$][\w$]*)\(/g)) check(m[1], f);
  }

  if (missing.length) fail('以下事件处理器未定义：' + missing.join('、'));
  else pass(`${seen.size} 个事件处理器函数全部已定义`);
}

/* afterRender */
console.log('\n--- afterRender ---\n');
let withAfter = 0;
for (const k of menuKeys) if (PAGES[k] && typeof PAGES[k].afterRender === 'function') withAfter++;
if (!withAfter) fail('没有任何页面挂载 afterRender（page() 返回值可能有问题）');
else pass(`${withAfter} 个页面挂载了 afterRender`);

/* 销售员视角 */
console.log('\n--- 销售员视角 ---\n');
sandbox.App.user = { id: 9, username: 'sales1', name: '销售一号', role: 'sales' };
sandbox.App.perms = new Set(['outbound.view', 'outbound.create', 'customer.view', 'material.view', 'inventory.view', 'inventory.log', 'warehouse.view']);
for (const k of ['out', 'customers', 'inventory']) {
  try {
    const html = PAGES[k]();
    if (/<th[^>]*>成本/.test(html)) fail(`${k} 仍显示成本列`);
    else pass(`${k} 无成本列`);
  } catch (e) { fail(`${k} 渲染抛错：${e.message}`); }
}

/* 整壳渲染：模拟真实流程，验证 render() 能拼出完整页面 */
console.log('\n--- 整壳 render() ---\n');
let lastHtml = '';
const origGet = sandbox.document.getElementById;
sandbox.document.getElementById = (id) => {
  const el = fakeEl();
  const desc = Object.getOwnPropertyDescriptor(el, 'innerHTML');
  Object.defineProperty(el, 'innerHTML', {
    get() { return desc.get ? desc.get.call(el) : el._h || ''; },
    set(v) { el._h = v; if (id === 'app') lastHtml = v; }
  });
  return el;
};
sandbox.App.user = { id: 1, username: 'admin', name: '超级管理员', role: 'admin' };
sandbox.App.perms = new Set(ALL_PERMS);
try {
  vm.runInContext('App.route="dashboard"; render();', sandbox, { filename: 'render' });
  if (lastHtml.includes('万楼进销存') && lastHtml.includes('导航') === false && lastHtml.includes('class="nav"')) {
    pass(`render() 输出 ${lastHtml.length} 字符，含侧边栏与内容区`);
  } else if (lastHtml.length > 500) {
    pass(`render() 输出 ${lastHtml.length} 字符`);
  } else {
    fail('render() 输出过短：' + lastHtml.slice(0, 120));
  }
  if (!lastHtml.includes('undefined</')) pass('输出无明显的 undefined 拼接');
  else fail('输出中出现了 undefined');
} catch (e) {
  fail('render() 抛错：' + e.message);
}

/* 无权限路由回落 */
console.log('\n--- 无权限路由回落 ---\n');
sandbox.App.perms = new Set(['outbound.view']);
try {
  vm.runInContext('App.route="users"; render();', sandbox, { filename: 'render2' });
  const cur = vm.runInContext('App.route', sandbox);
  if (cur === 'dashboard') pass('无权限路由已回落到看板');
  else fail('无权限路由未回落，当前=' + cur);
} catch (e) { fail('回落测试抛错：' + e.message); }

sandbox.document.getElementById = origGet;

/* 弹窗结构：底部按钮必须真的在弹窗容器内
   （曾因模板多写一个 </div>，弹窗提前闭合，三个按钮跑到遮罩层上、显示在弹窗右上角） */
console.log('\n--- 弹窗结构 ---\n');
{
  const store = {};
  const elOf = (id) => {
    if (!store[id]) {
      store[id] = {
        id, innerHTML: '', value: '', textContent: '', disabled: false, style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        focus() {}, setSelectionRange() {}, addEventListener() {},
        appendChild() {}, removeChild() {}, remove() {},
        querySelector: () => null, querySelectorAll: () => [],
        getAttribute: () => null, setAttribute() {}
      };
    }
    return store[id];
  };
  const sb = {
    console,
    document: {
      getElementById: elOf,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => elOf('__t'),
      addEventListener() {},
      body: elOf('__body')
    },
    window: { addEventListener() {}, scrollTo() {}, location: { href: '' }, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    localStorage: { getItem: () => '', setItem() {}, removeItem() {} },
    fetch: async () => ({ status: 200, json: async () => ({ ok: true, data: {} }) }),
    setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams,
    Blob: class { constructor() {} }, location: { reload() {} }
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  try {
    for (const f of ['core.js', 'pages-quote.js']) {
      vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8'), sb, { filename: f });
    }
    vm.runInContext(`
      QuoteState.customers = [{ id: 1, name: '客户A' }];
      QuoteState.materials = [];
      QuoteState.editing = null;
      QuoteState.draft = { customer_id: 1, quote_date: '2026-01-01', valid_days: 30, discount: 0,
        remark: '', contact: '', phone: '', address: '', status: 'draft',
        items: [
          { material_id: 1, name: '胶带', model: '', spec: '', unit: '卷', qty: 1, price: '', remark: '',
            price_hint: { price: 88, source: '上次报价' } },
          { material_id: 2, name: '接头', model: '', spec: '', unit: '个', qty: 1, price: '', remark: '',
            price_hint: null }
        ] };
      renderQuoteForm();
    `, sb, { filename: 'renderQuoteForm' });

    const html = (store['modal-root'] && store['modal-root'].innerHTML) || '';
    if (!html.includes('dlg-foot')) {
      fail('报价单弹窗没有渲染出底部按钮区');
    } else {
      const open = (html.match(/<div\b/g) || []).length;
      const close = (html.match(/<\/div>/g) || []).length;
      if (open === close) pass(`报价单弹窗标签配对正确（${open} 开 / ${close} 闭）`);
      else fail(`报价单弹窗标签不配对：${open} 开 / ${close} 闭，按钮会跑到弹窗外`);

      const bodyAt = html.indexOf('class="dlg-body"');
      const footAt = html.indexOf('class="dlg-foot"');
      const saveAt = html.indexOf('存为草稿');
      if (footAt > bodyAt && saveAt > footAt) pass('取消/存为草稿/保存并发出 位于弹窗下方');
      else fail(`底部按钮位置异常：dlg-body=${bodyAt} dlg-foot=${footAt} 按钮=${saveAt}`);

      // 单价提示：提示写在输入框内的 placeholder 里，不占行高；输入框本身不预填
      if (html.includes('cell-price-hint')) {
        fail('单价提示仍堆在输入框下方，会把该行输入框顶得高低不齐');
      } else if (!html.includes('placeholder="上次报价 ¥88.00"')) {
        fail('单价输入框内没有 placeholder 提示「上次报价 ¥88.00」');
      } else if (!html.includes('value=""')) {
        fail('单价输入框被自动填值了，应留空等业务员手填');
      } else if (!html.includes('placeholder="无历史单价"')) {
        fail('没有历史价的物料应提示「无历史单价」');
      } else {
        pass('选物料后单价留空，提示语写在输入框内');
      }
    }
  } catch (e) {
    fail('渲染报价单弹窗抛错：' + e.message);
  }
}

/* 静态标签配对：模板里多写或漏写 </div> 就是上面那类错位的根源 */
console.log('\n--- 模板标签配对 ---\n');
{
  const bad = [];
  for (const f of FILES) {
    const src = fs.readFileSync(path.join(WEB, f), 'utf8');
    const o = (src.match(/<div\b/g) || []).length;
    const c = (src.match(/<\/div>/g) || []).length;
    if (o !== c) bad.push(`${f}（${o} 开 / ${c} 闭）`);
  }
  if (bad.length) fail('以下文件 div 标签不配对：' + bad.join('、'));
  else pass(`${FILES.length} 个页面文件 div 标签配对正确`);
}

/* 输入框与表单版式：这些规则一旦被改回去，筛选栏和弹窗就会重新被压扁、错位 */
console.log('\n--- 输入框版式 ---\n');
{
  const css = fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8');
  const has = (re, msg) => { if (re.test(css)) pass(msg); else fail(msg.replace('正确', '缺失')); };

  has(/input\[type=checkbox\][^{]*\{[^}]*width:auto/,
    '勾选框不会被 input{width:100%} 撑变形，正确');
  has(/\.bar>\*:not\(\.spacer\)\{flex:0 0 auto\}/,
    '筛选栏控件保持设定宽度、超出时换行，正确');
  has(/\.form-grid\{[^}]*auto-fill[^}]*minmax\(1[89]0px/,
    '表单栅格各行字段等宽，正确');
  has(/\.clip\{[^}]*text-overflow:ellipsis/,
    '长文本列用省略号收口，正确');

  // 备注类字段用多行文本框，单行 input 拉满整行很难看
  const noteFiles = { 'pages-docs.js': 'Draft.data.remark', 'pages-quote.js': 'QuoteState.draft.remark', 'pages-base.js': 'c-remark' };
  const bad = [];
  for (const [f, key] of Object.entries(noteFiles)) {
    const src = fs.readFileSync(path.join(WEB, f), 'utf8');
    const at = src.indexOf(key);
    const around = at < 0 ? '' : src.slice(Math.max(0, at - 400), at);
    if (!/textarea/.test(around)) bad.push(f);
  }
  if (bad.length) fail(`以下文件的备注字段还是单行输入框：${bad.join('、')}`);
  else pass('单据/报价单/客户备注都是多行文本框，正确');
}

/* 表格自适应：字号放大后十几个列的表会顶出容器，全靠 core.js 的 fitTable 兜住 */
console.log('\n--- 表格自适应 ---\n');
{
  const css = fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8');
  const core = fs.readFileSync(path.join(WEB, 'core.js'), 'utf8');
  const has = (cond, ok, msg) => { if (cond) pass(ok); else fail(msg); };

  has(/function fitTable\(/.test(core) && /function fitTables\(/.test(core),
    'core.js 有表格自适应（溢出时按比例收窄，不再横向滚动）',
    'core.js 缺少 fitTable/fitTables，长表格会重新顶出容器需要左右拖');
  has(/FIT_RIGID/.test(core) && /日期\|时间\|金额/.test(core),
    '日期/金额这类列不许截断，优先压缩单号、客户名等长文本',
    '缺少按列重要程度分级收缩，日期和金额会被截成 2026-1… / 10,33…');
  has(/new MutationObserver/.test(core),
    '用观察器捕捉异步渲染出来的表格，各页面不用各自调用',
    '没有 MutationObserver，列表数据回来后重画的表格量不到');
  has(/\.tw table\.has-fit th,\.tw table\.has-fit td\{overflow:hidden\}/.test(css) && /\.tw table\.has-fit td\.ell\{text-overflow:ellipsis\}/.test(css),
    '只在压缩过的表上裁切单元格，纯文字才显示省略号，全文进 title',
    '缺少单元格溢出裁剪，固定布局下文字会顶出格子');
  has(/toggle\('ell'/.test(core) && /\.tag,\.btn,img,svg/.test(core),
    '带标签/按钮的单元格不做省略号，按钮不会被「…」顶掉',
    '所有单元格都上省略号会把标签和按钮整块替换成「…」，按钮点不到');
  has(/table\.fit-tight th\{white-space:normal/.test(css),
    '列特别多时表头允许折两行，不被单行表头撑宽',
    '缺少 .fit-tight 折行规则，1024 宽的屏仍会横向溢出');
}

/* 开单弹窗：物料选择器叠在表单上，不再整层重建（否则点开/关闭会闪两下、还留空行） */
console.log('\n--- 开单弹窗交互 ---\n');
{
  const css = fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8');
  const core = fs.readFileSync(path.join(WEB, 'core.js'), 'utf8');
  const docs = fs.readFileSync(path.join(WEB, 'pages-docs.js'), 'utf8');
  const quote = fs.readFileSync(path.join(WEB, 'pages-quote.js'), 'utf8');
  const has = (cond, ok, msg) => { if (cond) pass(ok); else fail(msg); };

  has(/stack = false/.test(core) && /insertAdjacentHTML\('beforeend', html\)/.test(core),
    '物料选择器以叠加层打开，不销毁底下的开单表单',
    '选择器直接替换整层弹窗，打开/关闭时表单被销毁重建，看起来会闪两下');
  has(/\.mask\.is-stack\{/.test(css),
    '叠加层有独立的遮罩样式，能看出下面还压着一张表',
    '缺少 .mask.is-stack 样式，叠加层和普通弹窗分不出来');
  has(/function refreshDialogBody/.test(core) && /refreshDialogBody\('#modal-root \.dialog\.doc-form'/.test(docs),
    '增删明细行、选完物料只换弹窗正文，不重播入场动画',
    '每次重绘都重建整个弹窗，点一次物料回来会闪一次');
  has(/closeMaterialPicker[\s\S]{0,300}!it\.material_id/.test(docs),
    '关闭物料选择器时撤掉没选物料的空行，不留空行',
    '关掉选择器后会留下一个空白的明细行');
  has(/class="pick-cell"/.test(docs) && /\.items \.pick-cell\{[\s\S]{0,200}height:auto/.test(css),
    '物料选择按钮高度随内容走，文字不会顶出边框',
    '物料按钮用了固定高度的 .btn，两行文字会压出边框');
  has(/const colCount = \d+ \+ \(showCutCol/.test(docs) && /colspan="\$\{colCount\}"/.test(docs),
    '明细表 colspan 按实际列数算，不会多出一列没有表头的空列',
    'colspan 写死 8，入库单只有 5 列时会多出一列，把每列都挤窄');
  has(/<th style="width:96px">编号<\/th>\s*<th style="width:76px">品牌<\/th>\s*<th>物料<\/th>\s*<th style="width:150px">规格型号<\/th>/.test(docs),
    '开单明细列顺序是 编号 / 品牌 / 物料 / 规格型号',
    '明细表少了品牌列，或者编号没排在第一列');
  has(/\.qty-box>\.qty-unit\{flex:0 0 22px/.test(css) && /\.items th\.qty-th\{padding-right:33px\}/.test(css),
    '数量列表头给单位留了同样的宽度，数字和表头右端对齐',
    '数量列的数字被单位标签顶偏，和表头对不上');
  has(/closeQuotePicker/.test(quote) && /refreshDialogBody\('#modal-root \.dialog\.quote-form'/.test(quote),
    '报价单同样：选择器叠层打开、关闭撤空行、就地刷新',
    '报价单还在整层重建弹窗，同样会闪两下并残留空行');
  has(/else if \(typeof renderPage === 'function'\)[\s\S]{0,240}renderPage\(\)/.test(docs),
    '在首页看板审核单据后重画当前页，待办清单和金额同步刷新',
    'loadDocList 在非列表页什么都不刷新，看板审核后数字不变');

  const replenish = fs.readFileSync(path.join(WEB, 'pages-replenish.js'), 'utf8');
  has(/async function openMaterialCompare[\s\S]{0,900}stack: true/.test(replenish),
    '入库单里的「比价」也叠在表单上，关掉比价后填好的单据还在',
    '比价弹窗会销毁正在填写的入库单，关掉后内容全丢');
}

/* 明细表列对齐：表头有条件列时，每一行都必须渲染同样的单元格数，否则整列左移 */
console.log('\n--- 明细表列对齐 ---\n');
{
  const src = fs.readFileSync(path.join(WEB, 'pages-docs.js'), 'utf8');
  // 详情表：分切列的表头和单元格必须用同一个 hasCutCol 判断
  if (!/hasCutCol \? '<th>分切<\/th>'/.test(src)) fail('详情表分切列表头没有跟着 hasCutCol 走');
  else if (!/hasCutCol \? `?<td/.test(src)) fail('详情表分切单元格没有跟着 hasCutCol 走，整进整出的行会少一格');
  else if (!/it\.material_type !== 'master'/.test(src)) fail('详情表非母卷行没有补占位单元格');
  else pass('详情表分切列按整单是否有母卷决定，每行单元格数一致');

  // 审核弹窗同样只在出库类单据显示分切列
  if (!/const hasCutCol = key === 'out' \|\| key === 'sret'/.test(src)) fail('审核弹窗的分切列没有按单据类型判断');
  else pass('审核弹窗只对出库/销售退货显示分切列');
}

/* 侧栏：图标、搜索别名、指示器、切页方式（这几项坏了菜单就会退化成一条长列表） */
console.log('\n--- 侧栏结构 ---\n');
{
  // 前面「无权限路由回落」那段用受限权限重绘过，这里按超管权限重新拼一次侧栏
  sandbox.App.user = { id: 1, username: 'admin', name: '超级管理员', role: 'admin' };
  sandbox.App.perms = new Set(ALL_PERMS);
  const nav = vm.runInContext('navHTML()', sandbox, { filename: 'nav-html' });

  const ICONS = sandbox.ICONS || {};
  const missIco = [], missKw = [];
  for (const g of MENU) {
    for (const it of g.items) {
      if (!it.ico || !ICONS[it.ico]) missIco.push(it.key);
      if (!it.kw) missKw.push(it.key);
    }
  }
  if (missIco.length) fail('菜单项缺图标：' + missIco.join('、'));
  else pass(`${menuKeys.length} 项菜单都配了图标`);
  if (missKw.length) fail('菜单项缺搜索别名（拼音/口语叫法搜不到）：' + missKw.join('、'));
  else pass('菜单项都配了搜索别名，Ctrl+K 能按拼音首字母找');

  for (const t of ['nav-ind', 'nav-recent', 'nav-fade', 'nav-search', 'pal-mask']) {
    if (t === 'pal-mask') continue;   // 面板是点开才创建，外壳里没有
    if (lastHtml.includes(t)) pass(`外壳含 ${t}`);
    else fail(`外壳缺 ${t}`);
  }
  const noRender = menuKeys.filter(k => !nav.includes(`data-k="${k}"`));
  if (noRender.length) fail('菜单项没有渲染出来：' + noRender.join('、'));
  else pass('每一项菜单都带 data-k，指示器能定位');

  // 切页必须是局部渲染：整页重建会把侧栏滚动位置清零，点下方菜单就"跳回顶部"
  const coreSrc = fs.readFileSync(path.join(WEB, 'core.js'), 'utf8');
  if (!/function renderPage\(\)/.test(coreSrc) || !/el\.innerHTML = pageFn\(\)/.test(coreSrc)) {
    fail('renderPage() 缺失，切页会重建整个外壳');
  } else if (!/function go\(route\)[\s\S]{0,1200}?renderPage\(\)/.test(coreSrc)) {
    fail('go() 没有走 renderPage()，菜单滚动位置会丢');
  } else {
    pass('go() 只重绘内容区，侧栏滚动与展开状态不受影响');
  }
  if (/\.nav-group\{position:static\}/.test(fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8'))) {
    pass('.nav-group 不做定位，指示器按整列坐标算');
  } else {
    fail('.nav-group 若改成 position:relative，offsetTop 会变成组内偏移，指示器错位');
  }

  // 分组收起后，菜单项只是被 0fr 裁掉，offsetHeight 仍然有值。
  // 不判断「组是否展开」，指示器会画在看不见的项上，变成一块空的蓝条。
  const core = fs.readFileSync(path.join(WEB, 'core.js'), 'utf8');
  if (/is-open'\)\)/.test(core) && /groupClosed\(active\)/.test(core)) {
    pass('分组收起时隐藏选中底板，不会留下空蓝条');
  } else {
    fail('syncNav 要判断所在分组是否展开，否则收起分组后选中底板会悬空');
  }
  if (/groupOf\(App\.route\) === name\) return/.test(core)) {
    pass('当前页所在分组不允许收起，避免看不到自己在哪');
  } else {
    fail('当前页所在分组应禁止收起');
  }
}

/* 开票标记与看板联动：按钮点下去必须看得见变化，处理完事项看板要跟着变 */
console.log('\n--- 开票标记与看板联动 ---\n');
{
  const docs = fs.readFileSync(path.join(WEB, 'pages-docs.js'), 'utf8');
  const inv = fs.readFileSync(path.join(WEB, 'pages-invoice.js'), 'utf8');
  const rep = fs.readFileSync(path.join(WEB, 'pages-reports.js'), 'utf8');
  const has = (cond, ok, msg) => { if (cond) pass(ok); else fail(msg); };

  has(/function docDetailView\(key, d\)/.test(docs) && /openDialog\(docDetailView\(key, d\)\)/.test(docs),
    '单据详情拆成 docDetailView，开票标记改完能就地重画',
    '详情弹窗内容写死在 openDocDetail 里，标记改了没法刷新，只能关掉重开');
  has(/refreshDialogBody\('#modal-root \.dialog', view\.body, view\.footer\)/.test(docs),
    '标记/取消开票后只换弹窗正文，标签和按钮立刻跟着变',
    '点完不刷新弹窗，用户看到的状态还是旧的，像点了个没反应的按钮');
  has(/manualMark/.test(docs) && /ir\.status === 'issued'/.test(docs),
    '已走申请开完票的单据不再给「取消开票」，状态以申请为准',
    '两处状态并存：只改标记时标签仍按申请显示已开票，点了看着像没反应');
  has(/function refreshDashboardNow\(\)/.test(rep),
    '看板提供 refreshDashboardNow，别的页面处理完事项能立即重算',
    '没有即时刷新入口，开票完成后首页数字和待办都停在处理前');
  has(/refreshDashboardNow\(\);/.test(inv) && /dashAutoRefresh/.test(rep),
    '开票完成/驳回/撤回/申请后刷新看板，停在首页还会每 60 秒自刷',
    'invIssue 只刷角标不刷看板，首页待办要手动切页才消失');
}

console.log('\n========== 检查结束 ==========');console.log(failed ? `发现 ${failed} 个问题` : '全部通过');
console.log('');
process.exit(failed ? 1 : 0);