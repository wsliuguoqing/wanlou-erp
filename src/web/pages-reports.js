/* 报表与系统管理页面：看板、待结转、汇总、利润、应收应付、员工、角色、日志、设置、我的账号 */
'use strict';

/* ==================== 首页看板 ==================== */
page('dashboard', () => {
  const showCost = can('cost.view');
  const note = {
    sales: '你只能看到自己负责的客户和单据，成本和利润对你不可见。',
    purchaser: '你负责采购与供应商，销售价格与利润对你不可见。',
    finance: '你可以查看全部单据和利润报表，并登记收付款。',
    manager: '你可以审核单据并查看全部经营数据。',
    admin: '你可以审核单据并查看全部经营数据。'
  }[App.user.role] || '';
  return `
    <div class="hero">
      <div class="hero-l">
        <div class="hero-eyebrow"><i></i>${dateCn()}</div>
        <h1>${greetCn()}，${esc(App.user.name)}</h1>
        <p class="hero-sub"><b>当前身份：${ROLE_NAME[App.user.role] || App.user.role}</b>${note ? ' — ' + note : ''}</p>
        <div class="hero-acts">
          ${can('outbound.create') ? '<button class="hero-btn solid" onclick="go(\'out\');setTimeout(()=>openDocForm(\'out\'),300)">开一张出库单</button>' : ''}
          ${can('inbound.create') ? '<button class="hero-btn" onclick="go(\'in\');setTimeout(()=>openDocForm(\'in\'),300)">开一张入库单</button>' : ''}
          <button class="hero-btn" onclick="go('inventory')">查库存</button>
          ${can('report.carryover') ? '<button class="hero-btn" onclick="go(\'carryover\')">看待结转利润</button>' : ''}
        </div>
      </div>
      <div class="hero-art"><img src="/logo-mark-white.png" alt=""></div>
    </div>

    <div class="stats">
      <div class="stat is-pending" onclick="viewPendingDocs()" style="cursor:pointer" title="点击查看待审核单据列表">
        <div class="stat-ico">${svg('clock')}</div>
        <div class="stat-label">待审核单据</div>
        <div class="stat-val" id="kpi-pending">—</div>
        <div class="stat-sub">需要你处理</div>
      </div>
      ${can('invoice.view') ? `<div class="stat is-pending" onclick="go('invoices')" style="cursor:pointer" title="点击进入开票管理">
        <div class="stat-ico">${svg('payment')}</div>
        <div class="stat-label">${can('invoice.manage') ? '待开票申请' : '开票结果'}</div>
        <div class="stat-val" id="kpi-invoice">—</div>
        <div class="stat-sub">${can('invoice.manage') ? '等你处理开票' : '已开好，待你查看'}</div>
      </div>` : ''}
      <div class="stat is-out">
        <div class="stat-ico">${svg('out')}</div>
        <div class="stat-label">本月出库金额</div>
        <div class="stat-val" id="kpi-out">—</div>
        <div class="stat-sub">已审核</div>
      </div>
      ${can('ar.view') ? `<div class="stat is-ar"><div class="stat-ico">${svg('cash')}</div>
        <div class="stat-label">应收账款余额</div><div class="stat-val" id="kpi-ar">—</div>
        <div class="stat-sub">客户未结清</div></div>` : ''}
      ${can('ap.view') ? `<div class="stat is-ap"><div class="stat-ico">${svg('wallet')}</div>
        <div class="stat-label">应付账款余额</div><div class="stat-val" id="kpi-ap">—</div>
        <div class="stat-sub">欠供应商</div></div>` : ''}
      ${showCost ? `<div class="stat is-profit"><div class="stat-ico">${svg('trend')}</div>
        <div class="stat-label">本月毛利</div><div class="stat-val green" id="kpi-profit">—</div>
        <div class="stat-sub">出库减去成本</div></div>` : ''}
    </div>

    <div class="dash-cols">
      <div class="card pad">
        <div class="sec">待你处理的事项</div>
        <div id="dash-todo" class="todo-list"><div class="empty" style="padding:26px">正在读取…</div></div>
      </div>

      <div class="card pad">
        <div class="sec">常用入口</div>
        <div class="quick-list">
          ${can('quote.view') ? `<button class="quick" onclick="go('quote')"><span class="quick-ico">${svg('quote')}</span><b>报价单</b><em>›</em></button>` : ''}
          ${can('contract.view') ? `<button class="quick" onclick="go('contract')"><span class="quick-ico">${svg('contract')}</span><b>合同签章</b><em>›</em></button>` : ''}
          ${can('payment.receive') || can('payment.pay') ? `<button class="quick" onclick="go('payments')"><span class="quick-ico">${svg('payment')}</span><b>收付款流水</b><em>›</em></button>` : ''}
          ${can('customer.view') ? `<button class="quick" onclick="go('customers')"><span class="quick-ico">${svg('customer')}</span><b>客户管理</b><em>›</em></button>` : ''}
          ${can('material.view') ? `<button class="quick" onclick="go('materials')"><span class="quick-ico">${svg('material')}</span><b>物料档案</b><em>›</em></button>` : ''}
          ${can('report.summary') ? `<button class="quick" onclick="go('summary')"><span class="quick-ico">${svg('summary')}</span><b>经营汇总</b><em>›</em></button>` : ''}
        </div>
      </div>
    </div>`;
});

page('dashboard').afterRender = async () => {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  try {
    const tasks = [];
    if (can('outbound.view')) tasks.push(api('/docs/out?status=pending&from=&to=').then(d => d.list).catch(() => []));
    else tasks.push(Promise.resolve([]));
    if (can('inbound.view')) tasks.push(api('/docs/in?status=pending&from=&to=').then(d => d.list).catch(() => []));
    else tasks.push(Promise.resolve([]));
    const [outAll, inAll] = await Promise.all(tasks);
    // 老系统迁来的历史单据是只读档案：状态字段可能还写着「待审核」，但新系统刻意不给审核入口
    // （审核要写库存流水，历史单据不能动库存）。把它们算进待办，就会变成一条点进去也没有
    // 审核按钮、永远处理不掉的僵尸任务，所以按 legacy 剔除后再计数。
    const onlyReal = arr => (arr || []).filter(d => Number(d.legacy) !== 1);
    const outPending = onlyReal(outAll);
    const inPending = onlyReal(inAll);
    set('kpi-pending', String(outPending.length + inPending.length));

    // 开票：财务看「待开票申请」，销售看「已开好还没点开的」，一起塞进同一张待办清单
    let invItems = [];
    if (can('invoice.view')) {
      try {
        const todo = await api('/invoices/todo');
        const sum = await api('/invoices/summary');
        set('kpi-invoice', String(can('invoice.manage') ? sum.pending : sum.unread));
        invItems = [
          ...(todo.pending || []).map(r => ({
            id: r.id, sn: r.sn, partner_name: r.customer_name, doc_date: (r.applied_at || '').slice(0, 10),
            total_amount: r.amount_total, _k: 'inv', _t: '开票', _tone: 'out'
          })),
          ...(todo.unread || []).map(r => ({
            id: r.id, sn: r.doc_sn, partner_name: r.customer_name, doc_date: (r.handled_at || '').slice(0, 10),
            total_amount: r.amount_total, _k: 'inv', _t: '已开票', _tone: 'in'
          }))
        ];
      } catch { /* 开票模块没权限或接口异常时不影响其它待办 */ }
    }

    renderDashTodo([...outPending.map(d => ({ ...d, _k: 'out', _t: '出库', _tone: 'out' })),
                    ...inPending.map(d => ({ ...d, _k: 'in', _t: '入库', _tone: 'in' })),
                    ...invItems]);

    if (can('outbound.view')) {
      const outs = await api(`/docs/out?from=${monthStart()}&to=${todayStr()}&status=approved`);
      set('kpi-out', '¥' + money(outs.totalAmount));
      if (can('cost.view')) {
        const rep = await api(`/reports/carryover?from=${monthStart()}&to=${todayStr()}`);
        set('kpi-profit', '¥' + money(rep.summary.profit));
      }
    }
    if (can('ar.view')) {
      const ar = await api('/reports/receivable');
      set('kpi-ar', '¥' + money(ar.total));
    }
    if (can('ap.view')) {
      const ap = await api('/reports/payable');
      set('kpi-ap', '¥' + money(ap.total));
    }
  } catch (e) { /* 看板容错，不打断 */ }
};

/* 看板的即时刷新：别处（开票完成、审核通过…）处理完事项后调一下，
   用户不用手动切页面才能看到数字和待办变 */
function refreshDashboardNow() {
  if (!App.user || App.route !== 'dashboard') return;
  const fn = PAGES.dashboard && PAGES.dashboard.afterRender;
  if (typeof fn !== 'function') return;
  Promise.resolve().then(() => fn()).catch(() => {});
}

/* 停在首页时每 60 秒自己重算一遍：别人刚提交的申请、别的窗口刚开的票也能浮出来 */
let DASH_TICK = null;
function dashAutoRefresh() {
  if (DASH_TICK) { clearInterval(DASH_TICK); DASH_TICK = null; }
  if (App.route !== 'dashboard') return;
  DASH_TICK = setInterval(() => {
    if (App.route !== 'dashboard') return;
    if (document.querySelector('.mask')) return;   // 正在弹窗里操作，别打断
    refreshDashboardNow();
  }, 60000);
}

/* afterRender 外面包一层：每次渲染重挂计时器，并避免并发重入 */
let DASH_BUSY = false;
const dashAfterRender = page('dashboard').afterRender;
page('dashboard').afterRender = function () {
  if (DASH_BUSY) return Promise.resolve();
  DASH_BUSY = true;
  return Promise.resolve(dashAfterRender.apply(this, arguments))
    .catch(() => {})
    .then(() => { DASH_BUSY = false; dashAutoRefresh(); });
};
/* 看板上的待办清单：点一行直接打开单据，不用先跳到列表再找 */
function renderDashTodo(list) {
  const box = document.getElementById('dash-todo');
  if (!box) return;
  if (!list.length) {
    box.innerHTML = '<div class="todo-none"><span class="todo-ok">✓</span>没有待办事项，手头的单都处理完了。</div>';
    return;
  }
  list.sort((a, b) => String(b.doc_date || '').localeCompare(String(a.doc_date || '')));
  box.innerHTML = list.slice(0, 6).map(d => `
    <button class="todo" onclick="${d._k === 'inv' ? `openInvDetail(${d.id})` : `openDocDetail('${d._k}', ${d.id})`}">
      <span class="todo-tag ${d._tone || d._k}">${d._t}</span>
      <b class="mono">${esc(d.sn)}</b>
      <span class="todo-p">${esc(d.partner_name || '')}</span>
      <span class="todo-d num">${esc(d.doc_date || '')}</span>
      <span class="todo-a num">¥${money(d.total_amount)}</span>
      <span class="todo-go">查看 ›</span>
    </button>`).join('')
    + (list.length > 6 ? `<div class="todo-more">还有 ${list.length - 6} 张，去单据列表看全部</div>` : '');
}

/* ==================== 待结转库存清单 ==================== */
const RepState = { carryover: null, summary: null, profit: null, receivable: null, payable: null };

page('carryover', () => {
  const d = RepState.carryover || { list: [], summary: {} };
  const rows = d.list.map(r => `<tr>
    <td class="mono">${esc(r.sn)}</td>
    <td class="num">${esc(r.doc_date)}</td>
    <td>${esc(r.customer_name || '')}</td>
    <td>${esc(r.salesperson_name || '')}</td>
    <td class="r num">${money(r.total_amount)}</td>
    <td class="r num">${money(r.total_cost)}</td>
    <td class="r num" style="color:var(--brand)"><b>${money(r.profit)}</b></td>
    <td class="r num">${r.margin}</td>
    <td>${r.invoice_status ? '<span class="tag ok">已开票</span>' : '<span class="tag mute">未开票</span>'}</td>
  </tr>`);
  const s = d.summary || {};
  return `
    <h1 class="pg">待结转库存清单</h1>
    <p class="pg-sub">已出库未结转的订单及其毛利，是看经营成果最常用的表</p>
    <div class="bar" style="flex-wrap:wrap">
      <input class="inp" type="date" style="width:148px" id="co-from" value="${esc(RepState.coFilter?.from || monthStart())}">
      <span class="hint">至</span>
      <input class="inp" type="date" style="width:148px" id="co-to" value="${esc(RepState.coFilter?.to || todayStr())}">
      <select class="inp" style="width:190px" id="co-cust" title="按客户筛选">
        <option value="">全部客户</option>
        ${(RepState.coCustomers || []).map(c => `<option value="${c.id}" ${String(RepState.coFilter?.customer_id) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select>
      <select class="inp" style="width:140px" id="co-sales" title="按销售员筛选">
        <option value="">全部销售员</option>
        ${(RepState.coSales || []).map(u => `<option value="${u.id}" ${String(RepState.coFilter?.salesperson_id) === String(u.id) ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
      </select>
      <select class="inp" style="width:120px" id="co-inv">
        <option value="" ${!RepState.coFilter?.invoice_status ? 'selected' : ''}>开票：全部</option>
        <option value="0" ${RepState.coFilter?.invoice_status === '0' ? 'selected' : ''}>未开票</option>
        <option value="1" ${RepState.coFilter?.invoice_status === '1' ? 'selected' : ''}>已开票</option>
      </select>
      <button class="btn primary" onclick="loadCarryover(true)">查询</button>
      <button class="btn" onclick="resetCarryover()">清空</button>
      <div class="spacer"></div>
      <button class="btn" onclick="exportCarryover()">导出 Excel</button>
    </div>
    <div class="stats">
      <div class="stat"><div class="stat-label">不含税销售额</div><div class="stat-val">${money(s.amount)}</div></div>
      <div class="stat"><div class="stat-label">成本合计</div><div class="stat-val">${money(s.cost)}</div></div>
      <div class="stat"><div class="stat-label">毛利</div><div class="stat-val green">${money(s.profit)}</div></div>
      <div class="stat"><div class="stat-label">毛利率</div><div class="stat-val green">${s.margin || '0.00%'}</div></div>
    </div>
    <div id="carryover-table">
    ${tableWrap([
      { label: '出库单号' }, { label: '日期' }, { label: '客户' }, { label: '销售员' },
      { label: '销售额', r: 1 }, { label: '成本', r: 1 }, { label: '毛利', r: 1 }, { label: '毛利率', r: 1 }, { label: '开票' }
    ], rows, '所选期间没有已审核的出库单')}
    </div>
    ${pagerBar('carryover', d.page, 'loadCarryover', '张')}`;
});
page('carryover').afterRender = () => loadCarryover();

/** 导出走接口取全量，不受当前页码限制 */
async function exportCarryover() {
  const qs = new URLSearchParams({ ...(RepState.coFilter || {}), all: '1' });
  try {
    const d = await api(`/reports/carryover?${qs}`);
    const head = ['出库单号', '日期', '客户', '销售员', '销售额', '成本', '毛利', '毛利率', '开票'];
    const lines = [head.map(v => `"${v}"`).join(',')];
    for (const r of d.list) {
      lines.push([r.sn, r.doc_date, r.customer_name || '', r.salesperson_name || '',
        r.total_amount, r.total_cost, r.profit, r.margin,
        r.invoice_status ? '已开票' : '未开票']
        .map(v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`).join(','));
    }
    const s = d.summary || {};
    lines.push(['合计', '', '', '', s.amount, s.cost, s.profit, s.margin, '']
      .map(v => `"${String(v == null ? '' : v)}"`).join(','));
    downloadCsv('待结转库存清单', lines);
  } catch (e) { toast(e.message, 'err'); }
}

function downloadCsv(filename, lines) {
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${filename}_${todayStr()}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('已导出，可用 Excel 打开', 'ok');
}

async function loadCarryover(reset) {
  if (reset) pgState('carryover').page = 1;
  // 首次进入时把客户和销售员选项load出来
  if (!RepState.coCustomers) {
    try {
      const cs = await api('/customers');
      RepState.coCustomers = (cs.list || []).map(c => ({ id: c.id, name: c.name }));
    } catch { RepState.coCustomers = []; }
  }
  if (!RepState.coSales) {
    try {
      const us = await api('/users');
      RepState.coSales = (us.list || [])
        .filter(u => ['sales', 'manager', 'admin'].includes(u.role))
        .map(u => ({ id: u.id, name: u.name }));
    } catch { RepState.coSales = []; }
  }

  const f = {
    from: document.getElementById('co-from')?.value || '',
    to: document.getElementById('co-to')?.value || '',
    customer_id: document.getElementById('co-cust')?.value || '',
    salesperson_id: document.getElementById('co-sales')?.value || '',
    invoice_status: document.getElementById('co-inv')?.value ?? ''
  };
  RepState.coFilter = f;

  const qs = new URLSearchParams(f);
  const pg = pgState('carryover');
  qs.set('page', pg.page);
  qs.set('size', pg.size);
  try {
    RepState.carryover = await api(`/reports/carryover?${qs}`);
    if (App.route === 'carryover') document.getElementById('page').innerHTML = PAGES.carryover();
  } catch (e) { toast(e.message, 'err'); }
}

function resetCarryover() {
  RepState.coFilter = { from: monthStart(), to: todayStr(), customer_id: '', salesperson_id: '', invoice_status: '' };
  if (App.route === 'carryover') document.getElementById('page').innerHTML = PAGES.carryover();
  loadCarryover(true);
}

/* ==================== 进销存汇总 ==================== */
page('summary', () => {
  const d = RepState.summary || { list: [], period: {} };
  const rows = d.list.map(r => `<tr>
    <td class="mono">${esc(r.code)}</td>
    <td>${esc(r.brand || '')}</td>
    <td>${esc(r.name)}</td>
    <td>${materialModelSpec(r)}</td>
    <td>${esc(r.unit)}</td>
    <td class="r num">${qty(r.opening)}</td>
    <td class="r num" style="color:var(--brand)">${qty(r.in_qty)}</td>
    <td class="r num" style="color:var(--amber)">${qty(r.out_qty)}</td>
    <td class="r num"><b>${qty(r.closing)}</b></td>
    <td class="r num">${money(r.opening_amount)}</td>
    <td class="r num">${money(r.closing_amount)}</td>
  </tr>`);
  return `
    <h1 class="pg">进销存汇总</h1>
    <p class="pg-sub">按物料统计期初、本期入库、本期出库、期末结存</p>
    <div class="bar">
      <input class="inp" type="date" style="width:150px" id="sm-from" value="${monthStart()}">
      <span class="hint">至</span>
      <input class="inp" type="date" style="width:150px" id="sm-to" value="${todayStr()}">
      <button class="btn" onclick="loadSummary()">查询</button>
      <div class="spacer"></div>
      <button class="btn" onclick="exportTable('summary-table','进销存汇总')">导出 Excel</button>
    </div>
    <div id="summary-table">
    ${tableWrap([
      { label: '编号' }, { label: '品牌' }, { label: '名称' }, { label: '型号规格' }, { label: '单位' },
      { label: '期初', r: 1 }, { label: '入库', r: 1 }, { label: '出库', r: 1 }, { label: '期末', r: 1 },
      { label: '期初金额', r: 1 }, { label: '期末金额', r: 1 }
    ], rows, '所选期间没有库存变动')}
    </div>`;
});
page('summary').afterRender = () => loadSummary();

async function loadSummary() {
  try {
    RepState.summary = await api(`/reports/summary?from=${document.getElementById('sm-from').value}&to=${document.getElementById('sm-to').value}`);
    if (App.route === 'summary') document.getElementById('page').innerHTML = PAGES.summary();
  } catch (e) { toast(e.message, 'err'); }
}

/* ==================== 利润分析 ==================== */
/* 利润分析已改为「经营分析」图表看板，见 pages-trend.js */



/* ==================== 应收 / 应付 ==================== */
page('receivable', () => {
  const d = RepState.receivable || { list: [], total: 0 };
  const rows = d.list.map(r => `<tr>
    <td>${esc(r.name)}</td>
    <td>${esc(r.contact || '')}</td>
    <td class="num">${esc(r.phone || '')}</td>
    <td class="r num" style="color:var(--amber)"><b>${money(r.balance)}</b></td>
    <td class="num">${esc(r.last_date || '')}</td>
  </tr>`);
  return `
    <h1 class="pg">应收账款</h1>
    <p class="pg-sub">出库金额减去已收款后的余额，按客户汇总</p>
    <div class="stats">
      <div class="stat"><div class="stat-label">应收总额</div><div class="stat-val">${money(d.total)}</div></div>
      <div class="stat"><div class="stat-label">欠款客户数</div><div class="stat-val">${d.list.length}</div></div>
    </div>
    <div class="bar">
      <div class="spacer"></div>
      <button class="btn" onclick="exportTable('ar-table','应收账款')">导出 Excel</button>
    </div>
    <div id="ar-table">
    ${tableWrap([{ label: '客户' }, { label: '联系人' }, { label: '电话' }, { label: '应收余额', r: 1 }, { label: '最近出库' }],
      rows, '没有应收账款，账都清了')}
    </div>`;
});
page('receivable').afterRender = () => loadReceivable();

async function loadReceivable() {
  try {
    RepState.receivable = await api('/reports/receivable');
    if (App.route === 'receivable') document.getElementById('page').innerHTML = PAGES.receivable();
  } catch (e) { toast(e.message, 'err'); }
}

page('payable', () => {
  const d = RepState.payable || { list: [], total: 0 };
  const rows = d.list.map(r => `<tr>
    <td>${esc(r.name)}</td>
    <td>${esc(r.contact || '')}</td>
    <td class="num">${esc(r.phone || '')}</td>
    <td class="r num" style="color:var(--amber)"><b>${money(r.balance)}</b></td>
    <td class="num">${esc(r.last_date || '')}</td>
  </tr>`);
  return `
    <h1 class="pg">应付账款</h1>
    <p class="pg-sub">入库金额减去已付款后的余额，按供应商汇总</p>
    <div class="stats">
      <div class="stat"><div class="stat-label">应付总额</div><div class="stat-val">${money(d.total)}</div></div>
      <div class="stat"><div class="stat-label">欠款供应商数</div><div class="stat-val">${d.list.length}</div></div>
    </div>
    <div class="bar">
      <div class="spacer"></div>
      <button class="btn" onclick="exportTable('ap-table','应付账款')">导出 Excel</button>
    </div>
    <div id="ap-table">
    ${tableWrap([{ label: '供应商' }, { label: '联系人' }, { label: '电话' }, { label: '应付余额', r: 1 }, { label: '最近入库' }],
      rows, '没有应付账款')}
    </div>`;
});
page('payable').afterRender = () => loadPayable();

async function loadPayable() {
  try {
    RepState.payable = await api('/reports/payable');
    if (App.route === 'payable') document.getElementById('page').innerHTML = PAGES.payable();
  } catch (e) { toast(e.message, 'err'); }
}

/* ==================== 收付款流水 ==================== */
/* 财务对账用：按日期、往来单位、方式、单号/备注筛，逐笔能看到核销到哪张单。
   收款挂客户、付款挂供应商，两张表主键会撞车，所以按类型切换数据源。 */
const PAY_METHODS = ['银行转账', '现金', '微信', '支付宝', '承兑汇票'];
const PAY_DOC_NAME = { OUT: '出库单', SRET: '销售退货', IN: '入库单', PRET: '采购退货' };

page('payments', () => {
  const st = RepState.payments || {};
  const type = filterState('payments').type || 'receive';
  const f = filterState('payments');
  const list = st.list || [];
  const isReceive = type === 'receive';
  const word = isReceive ? '收款' : '付款';
  const partnerWord = isReceive ? '客户' : '供应商';

  const rows = list.map(p => {
    const first = (p.docs || [])[0];
    const docText = !first ? '<span class="hint">未关联单据</span>'
      : `${esc(first.sn)}${p.docs.length > 1 ? ` <span class="tag">等 ${p.docs.length} 张</span>` : ''}`;
    return `<tr>
      <td class="num">${esc(p.pay_date)}</td>
      <td>${esc(p.partner_name || '')}</td>
      <td><span class="tag info">${esc(p.method || '')}</span></td>
      <td class="r num"><b>${money(p.amount)}</b></td>
      <td class="mono">${docText}</td>
      <td>${esc(p.operator || '')}</td>
      <td class="hint">${esc(p.remark || '')}</td>
      <td class="r"><button class="btn sm" onclick="openPayDetail(${p.id})">明细</button></td>
    </tr>`;
  });

  const tabBtn = (t, label) => {
    const perm = t === 'receive' ? 'payment.receive' : 'payment.pay';
    if (!can(perm)) return '';
    return `<button class="btn ${type === t ? 'primary' : ''}" onclick="switchPayType('${t}')">${label}</button>`;
  };

  return `
    <h1 class="pg">收付款流水</h1>
    <p class="pg-sub">每一笔${word}的登记记录，可追到核销的${isReceive ? '出库' : '入库'}单据</p>
    <div class="bar">
      ${tabBtn('receive', '收款')}${tabBtn('pay', '付款')}
      <span style="width:8px"></span>
      <input class="inp" type="date" style="width:150px" id="pay-from" value="${esc(f.from || monthStart())}">
      <span class="hint">至</span>
      <input class="inp" type="date" style="width:150px" id="pay-to" value="${esc(f.to || todayStr())}">
      <select class="inp" style="width:180px" id="pay-partner">
        <option value="">全部${partnerWord}</option>
        ${(RepState.payPartners || []).map(x => `<option value="${x.id}" ${String(f.partner_id) === String(x.id) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
      </select>
      <select class="inp" style="width:130px" id="pay-method-filter">
        <option value="">全部方式</option>
        ${PAY_METHODS.map(m => `<option ${f.method === m ? 'selected' : ''}>${m}</option>`).join('')}
      </select>
      <input class="inp" style="width:180px" id="pay-kw" value="${esc(f.keyword || '')}" placeholder="单号 / 备注 / 经办人">
      <button class="btn primary" onclick="loadPayments(true)">查询</button>
      <button class="btn" onclick="resetPayFilter()">重置</button>
    </div>
    <div class="stats">
      <div class="stat"><div class="stat-label">${word}合计</div><div class="stat-val">${money(st.sum || 0)}</div></div>
      <div class="stat"><div class="stat-label">笔数</div><div class="stat-val">${st.count || 0}</div></div>
      <div class="stat"><div class="stat-label">涉及${partnerWord}</div><div class="stat-val">${st.partners || 0}</div></div>
    </div>
    <div id="pay-table">
    ${tableWrap([
      { label: '日期' }, { label: partnerWord }, { label: '方式' }, { label: '金额', r: 1 },
      { label: '核销单据' }, { label: '经办人' }, { label: '备注' }, { label: '', r: 1 }
    ], rows, `所选条件下没有${word}记录`)}
    </div>
    <div class="bar">
      <div class="spacer"></div>
      <button class="btn" onclick="exportTable('pay-table','${word}流水')">导出 Excel</button>
    </div>
    ${pagerBar('payments', st.page, 'loadPayments')}`;
});
page('payments').afterRender = () => loadPayments();

/** 收款 / 付款切换：换数据源，往来单位下拉也要跟着换 */
function switchPayType(t) {
  setFilter('payments', { type: t, partner_id: '' });
  RepState.payPartners = null;
  loadPayments();
}

function resetPayFilter() {
  setFilter('payments', {
    from: monthStart(), to: todayStr(), partner_id: '', method: '', keyword: ''
  });
  loadPayments();
}

async function loadPayments(reset) {
  const f = filterState('payments');
  if (!f.type) f.type = 'receive';
  if (reset) {
    setFilter('payments', {
      from: document.getElementById('pay-from')?.value || '',
      to: document.getElementById('pay-to')?.value || '',
      partner_id: document.getElementById('pay-partner')?.value || '',
      method: document.getElementById('pay-method-filter')?.value || '',
      keyword: document.getElementById('pay-kw')?.value.trim() || ''
    });
  }
  const cur = filterState('payments');
  try {
    // 往来单位下拉：按当前类型取客户或供应商全量
    if (!RepState.payPartners) {
      const src = cur.type === 'pay' ? '/suppliers?all=1' : '/customers?all=1';
      RepState.payPartners = (await api(src)).list;
    }
    const q = new URLSearchParams({
      type: cur.type,
      from: cur.from || '', to: cur.to || '',
      partner_id: cur.partner_id || '', method: cur.method || '', keyword: cur.keyword || ''
    }).toString();
    const d = await api(`/payments?${q}&${pgQuery('payments')}`);
    RepState.payments = { ...d, type: cur.type };
    if (App.route === 'payments') document.getElementById('page').innerHTML = PAGES.payments();
  } catch (e) { toast(e.message, 'err'); }
}

/** 单笔明细：这笔钱核销到了哪张单、单据总额多少、还差多少 */
function openPayDetail(id) {
  const st = RepState.payments || {};
  const p = (st.list || []).find(x => x.id === id);
  if (!p) return;
  const word = p.type === 'pay' ? '付款' : '收款';
  const rows = (p.docs || []).map(d => {
    const rest = Math.max(0, (d.doc_total || 0) - (d.doc_paid || 0));
    return `<tr>
      <td class="mono">${esc(d.sn)}</td>
      <td>${esc(PAY_DOC_NAME[d.doc_type] || d.doc_type || '')}</td>
      <td class="num">${esc(d.doc_date)}</td>
      <td class="r num">${money(d.doc_total)}</td>
      <td class="r num"><b>${money(d.amount)}</b></td>
      <td class="r num" style="color:${rest > 0.01 ? 'var(--amber)' : ''}">${money(rest)}</td>
    </tr>`;
  });
  openDialog({
    title: `${word}明细 · ${p.partner_name || ''}`,
    size: 'lg',
    body: `
      <div class="hint" style="margin-bottom:10px;line-height:1.9">
        ${word}日期 ${esc(p.pay_date)}　金额 <b>${money(p.amount)}</b>　方式 ${esc(p.method || '—')}
        <br>经办人 ${esc(p.operator || '—')}　登记时间 ${esc(p.created_at || '—')}
        ${p.remark ? `<br>备注 ${esc(p.remark)}` : ''}
      </div>
      ${tableWrap([{ label: '单据号' }, { label: '类型' }, { label: '单据日期' },
        { label: '单据金额', r: 1 }, { label: '本次核销', r: 1 }, { label: '单据未结', r: 1 }],
        rows, '这笔款没有关联单据（可能是历史数据）')}`,
    footer: `<button class="btn" onclick="closeDialog()">关闭</button>`
  });
}

/* ==================== 表格导出 Excel（CSV） ==================== */
function exportTable(containerId, filename) {
  const table = document.querySelector(`#${containerId} table`);
  if (!table) return toast('没有可导出的数据', 'err');
  const rows = [...table.querySelectorAll('tr')].map(tr =>
    [...tr.querySelectorAll('th,td')].map(td => {
      let t = td.innerText.replace(/\s+/g, ' ').trim().replace(/"/g, '""');
      return `"${t}"`;
    }).join(',')
  );
  const csv = '﻿' + rows.join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${filename}_${todayStr()}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('已导出，可用 Excel 打开', 'ok');
}

/* ==================== 首页快捷跳转 ==================== */
function viewPendingDocs() {
  // 跳转到出库单或入库单的待审核列表
  if (can('outbound.view')) {
    // 有出库权限,跳转到出库单列表,并自动筛选pending状态
    if (!DocState.filter) DocState.filter = {};
    if (!DocState.filter.out) DocState.filter.out = { keyword: '', status: 'pending', from: monthStart(), to: todayStr() };
    else DocState.filter.out.status = 'pending';
    go('out');
  } else if (can('inbound.view')) {
    // 只有入库权限,跳转到入库单列表
    if (!DocState.filter) DocState.filter = {};
    if (!DocState.filter.in) DocState.filter.in = { keyword: '', status: 'pending', from: monthStart(), to: todayStr() };
    else DocState.filter.in.status = 'pending';
    go('in');
  } else {
    toast('你没有查看单据的权限', 'err');
  }
}
