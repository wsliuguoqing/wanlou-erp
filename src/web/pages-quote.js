/* 报价单页面：列表、每日统计、开单、模板导入、预览打印、导出、转合同 */
'use strict';

const QuoteState = {
  list: [], page: null, stats: {}, daily: null,
  materials: [], customers: [], draft: null, editing: null, imp: null
};

const QUOTE_STATUS_TAG = {
  draft: ['mute', '草稿'], sent: ['info', '已发出'], accepted: ['ok', '已成交'], void: ['mute', '已作废']
};
function quoteStatusTag(s) {
  const [cls, txt] = QUOTE_STATUS_TAG[s] || ['mute', s || ''];
  return `<span class="tag ${cls}">${txt}</span>`;
}

/* ==================== 列表页 ==================== */
page('quotes', () => {
  const f = filterState('quotes');
  const d = QuoteState;
  const rows = (d.list || []).map(q => `<tr>
    <td><a onclick="openQuoteDetail(${q.id})">${esc(q.sn)}</a></td>
    <td class="num">${esc(q.quote_date)}</td>
    <td>${esc(q.customer_name || '—')}</td>
    <td>${esc(q.salesperson_name || q.creator_name || '')}</td>
    <td class="r num"><b>${money(q.total_amount)}</b></td>
    <td class="num">${q.valid_days || 30} 天</td>
    <td>${quoteStatusTag(q.status)}</td>
    <td>
      <button class="btn sm" onclick="openQuoteDetail(${q.id})">查看</button>
      <button class="btn sm" onclick="printQuote(${q.id})">打印</button>
    </td>
  </tr>`);

  const stats = d.stats || {};
  return `
    <h1 class="pg">报价单</h1>
    <p class="pg-sub">销售可直接给客户报价：选物料后单价框内会提示该物料上次报价，单价由业务员手工填写，可预览、打印、导出，也可用模板批量导入${App.user.role === 'sales' ? '（只显示你开的报价单）' : ''}</p>
    <div class="stats">
      <div class="stat"><div class="stat-label">今日报价单</div><div class="stat-val">${stats.todayCount || 0}<span class="stat-unit">张</span></div>
        <div class="stat-sub">金额 ${money(stats.todayAmount || 0)}</div></div>
      <div class="stat"><div class="stat-label">本月报价单</div><div class="stat-val">${stats.monthCount || 0}<span class="stat-unit">张</span></div>
        <div class="stat-sub">金额 ${money(stats.monthAmount || 0)}</div></div>
      <div class="stat"><div class="stat-label">当前筛选结果</div><div class="stat-val">${stats.allCount || 0}<span class="stat-unit">张</span></div>
        <div class="stat-sub">合计 ${money(d.totalAmount || 0)}</div></div>
      <div class="stat"><div class="stat-label">近 30 天日均</div><div class="stat-val">${d.daily ? d.daily.avg : 0}<span class="stat-unit">张/天</span></div>
        <div class="stat-sub">近 30 天共 ${d.daily ? d.daily.total : 0} 张</div></div>
    </div>
    ${quoteChart(d.daily)}
    <div class="bar" style="margin-top:14px">
      <input class="inp" style="width:190px" placeholder="单号 / 客户 / 联系人" value="${esc(f.keyword || '')}" id="q-kw"
        onkeydown="if(event.key==='Enter')loadQuotes(document.getElementById('q-kw').value)">
      <select class="inp" style="width:130px" id="q-status" onchange="setFilter('quotes',{status:this.value});loadQuotes()">
        <option value="">全部状态</option>
        ${Object.entries(QUOTE_STATUS_TAG).map(([k, v]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${v[1]}</option>`).join('')}
      </select>
      <input class="inp" type="date" style="width:148px" id="q-from" value="${esc(f.from || '')}" onchange="setFilter('quotes',{from:this.value});loadQuotes()">
      <span class="hint">至</span>
      <input class="inp" type="date" style="width:148px" id="q-to" value="${esc(f.to || '')}" onchange="setFilter('quotes',{to:this.value});loadQuotes()">
      <button class="btn" onclick="loadQuotes(document.getElementById('q-kw').value)">查询</button>
      <div class="spacer"></div>
      ${can('quote.create') ? `<button class="btn" onclick="downloadApi('/quotes/template','报价单导入模板.xlsx')">下载模板</button>
      <button class="btn" onclick="openQuoteImport()">模板导入</button>` : ''}
      ${can('quote.create') ? `<button class="btn primary" onclick="openQuoteForm()">＋ 新建报价单</button>` : ''}
    </div>
    ${tableWrap([
      { label: '报价单号' }, { label: '日期' }, { label: '客户' }, { label: '销售' },
      { label: '金额', r: 1 }, { label: '有效期' }, { label: '状态' }, { label: '操作' }
    ], rows, '还没有报价单，点右上角新建')}
    ${pagerBar('quotes', d.page, 'loadQuotes', '张')}`;
});
page('quotes').afterRender = () => { loadQuotes(); loadQuoteDaily(); };

async function loadQuotes(kw) {
  if (kw !== undefined) setFilter('quotes', { keyword: kw });
  const f = filterState('quotes');
  try {
    const qs = new URLSearchParams({
      keyword: f.keyword || '', status: f.status || '', from: f.from || '', to: f.to || '',
      page: pgState('quotes').page, size: pgState('quotes').size
    });
    const d = await api('/quotes?' + qs);
    QuoteState.list = d.list;
    QuoteState.page = d.page;
    QuoteState.stats = d.stats;
    QuoteState.totalAmount = d.totalAmount;
    if (App.route === 'quotes') document.getElementById('page').innerHTML = PAGES.quotes();
  } catch (e) { toast(e.message, 'err'); }
}

async function loadQuoteDaily() {
  try {
    QuoteState.daily = await api('/quotes/stats?days=30');
    if (App.route === 'quotes') document.getElementById('page').innerHTML = PAGES.quotes();
  } catch (e) { /* 统计失败不影响列表 */ }
}

/** 近 30 天报价数量柱状图（纯 div，不用图表库） */
function quoteChart(daily) {
  if (!daily || !daily.list || !daily.list.length) return '';
  const max = Math.max(1, daily.maxCount || 1);
  const cols = daily.list.map(r => {
    const h = r.count > 0 ? Math.max(6, Math.round((r.count / max) * 62)) : 2;
    return `<div class="qcol" title="${r.date}：${r.count} 张，${money(r.amount)}">
      <div class="qbar ${r.count ? '' : 'zero'}" style="height:${h}px">${r.count ? `<span>${r.count}</span>` : ''}</div>
      <em>${r.date.slice(5)}</em>
    </div>`;
  }).join('');
  return `<div class="card pad" style="margin-bottom:4px">
    <div class="sec">近 30 天每日报价单数量</div>
    <div class="qchart">${cols}</div>
  </div>`;
}

/* ==================== 开单 ==================== */
async function openQuoteForm(id) {
  try {
    if (!QuoteState.materials.length) QuoteState.materials = (await api('/materials?all=1')).list;
    QuoteState.customers = (await api('/customers?all=1')).list;
    const q = id ? await api('/quotes/' + id) : null;
    QuoteState.editing = id || null;
    QuoteState.draft = q ? {
      customer_id: q.customer_id, quote_date: q.quote_date, valid_days: q.valid_days || 30,
      discount: q.discount || 0, remark: q.remark || '', contact: q.contact || '',
      phone: q.phone || '', address: q.address || '', status: q.status,
      items: q.items.map(it => ({
        material_id: it.material_id, name: it.name, model: it.model, spec: it.spec,
        unit: it.unit, qty: it.qty, price: it.price, remark: it.remark || '', price_hint: null
      }))
    } : {
      customer_id: '', quote_date: todayStr(), valid_days: Number(App.settings?.quote_valid_days || 30),
      discount: 0, remark: '', contact: '', phone: '', address: '', status: 'draft', items: []
    };
    renderQuoteForm();
  } catch (e) { toast(e.message, 'err'); }
}

function renderQuoteForm() {
  const d = QuoteState.draft;
  const editable = !QuoteState.editing || ['draft', 'sent'].includes(d.status);
  const itemRows = d.items.map((it, i) => `<tr data-qrow="${i}">
    <td style="width:290px">
      <button class="pick-cell" onclick="pickQuoteMaterial(${i})">
        ${it.material_id
          ? `<span class="cell-pick"><b title="${esc(it.name)}">${esc(it.name)}</b><small>${esc(it.brand || '')}${it.brand ? ' · ' : ''}${esc([it.model, it.spec].filter(Boolean).join(' · '))} · ${esc(it.unit || '')}</small></span>`
          : '<span class="hint">点击搜索物料</span>'}
      </button>
    </td>
    <td style="width:104px"><div style="display:flex;align-items:center;gap:4px">
      <input class="num" type="number" min="0" step="0.001" value="${it.qty ?? ''}"
        oninput="onlyPositive(this,3);setQuoteItem(${i},'qty',this.value)" onblur="normalizeNum(this)"></div></td>
    <td style="width:64px" class="hint c">${esc(it.unit || '')}</td>
    <td style="width:150px">
      <input class="num" type="number" min="0" step="0.01" value="${it.price ?? ''}"
        placeholder="${esc(quotePriceHint(it))}" title="${esc(quotePriceHint(it, true))}"
        oninput="onlyPositive(this,2);setQuoteItem(${i},'price',this.value)" onblur="normalizeNum(this)">
    </td>
    <td class="r num cell-q-amount" style="width:100px">${money((Number(it.qty) || 0) * (Number(it.price) || 0))}</td>
    <td style="width:150px"><input class="text" value="${esc(it.remark || '')}" placeholder="备注"
      oninput="setQuoteItem(${i},'remark',this.value,true)"></td>
    <td style="width:38px"><button class="btn sm danger" onclick="removeQuoteItem(${i})">×</button></td>
  </tr>`).join('');

  const sum = d.items.reduce((s, it) => s + (Number(it.qty) || 0) * (Number(it.price) || 0), 0);
  const total = sum - (Number(d.discount) || 0);

  // 客户上千条，报价单也换成可搜索下拉；选中后照旧触发 changeQuoteCustomer 带出联系人。
  // 清空（id 为空）只改数据不重渲染——打字过程中重绘会把输入框刷掉、光标丢失。
  ssRegister('quote-customer', QuoteState.customers.map(c => ({
    id: c.id, label: c.name, sub: c.contact || c.phone || ''
  })), id => {
    if (id) changeQuoteCustomer(id);
    else QuoteState.draft.customer_id = '';
  }, { word: '客户' });

  const body = `
    <div class="form-grid" style="margin-bottom:16px">
      <div class="field"><label>报价日期 *</label>
        <input class="inp" type="date" value="${d.quote_date}" onchange="QuoteState.draft.quote_date=this.value"></div>
      <div class="field"><label>客户 *</label>
        ${ssHtml('quote-customer', {
          value: d.customer_id,
          placeholder: '点击选择，或输入客户名称搜索'
        })}</div>
      <div class="field"><label>有效期（天）</label>
        <input class="inp num" type="number" min="1" value="${d.valid_days || 30}"
          oninput="onlyPositive(this,0);QuoteState.draft.valid_days=Number(this.value)||30"></div>
      <div class="field"><label>联系人</label>
        <input class="inp" value="${esc(d.contact || '')}" oninput="QuoteState.draft.contact=this.value"></div>
      <div class="field"><label>电话</label>
        <input class="inp" value="${esc(d.phone || '')}" oninput="onlyPhone(this);QuoteState.draft.phone=this.value"></div>
      <div class="field"><label>地址</label>
        <input class="inp" value="${esc(d.address || '')}" oninput="QuoteState.draft.address=this.value"></div>
    </div>
    <div class="sec">报价明细</div>
    <table class="items">
      <thead><tr><th>物料</th><th class="r">数量</th><th class="c">单位</th><th class="r">单价</th><th class="r">金额</th><th>备注</th><th></th></tr></thead>
      <tbody>
        ${itemRows || `<tr><td colspan="7" class="empty" style="padding:24px">还没有明细，点下面的按钮添加物料</td></tr>`}
        <tr><td colspan="7" style="padding:8px 6px">
          <button class="btn sm" onclick="addQuoteItem()">＋ 添加物料</button>
          <span class="hint" style="margin-left:10px">选物料后单价框内会提示上次报价，单价需手工填写</span>
        </td></tr>
      </tbody>
    </table>
    <div class="totals-area" style="display:flex;justify-content:flex-end;align-items:flex-end;gap:26px;padding:14px 4px 2px;border-top:1px solid var(--line-2);margin-top:8px">
      <div><div class="hint">优惠金额</div>
        <input class="inp num" style="width:110px;text-align:right" type="number" min="0" step="0.01" value="${d.discount || ''}"
          oninput="onlyPositive(this,2);QuoteState.draft.discount=Number(this.value)||0;refreshQuoteTotals()"></div>
      <div style="text-align:right"><div class="hint">明细合计</div><b class="num" id="q-sum">${money(sum)}</b></div>
      <div style="text-align:right"><div class="hint">应收合计</div><b class="num" id="q-total" style="font-size:17px">${money(total)}</b></div>
    </div>
    <div class="field" style="margin-top:14px"><label>备注 / 报价说明</label>
      <textarea class="inp" rows="2" placeholder="如：含税含运费，有效期 30 天"
        oninput="QuoteState.draft.remark=this.value">${esc(d.remark || '')}</textarea></div>`;

  const dlgTitle = QuoteState.editing ? '编辑报价单' : '新建报价单';
  const dlgFoot = `<button class="btn" onclick="closeDialog()">取消</button>
      ${editable ? `<button class="btn" onclick="saveQuoteForm(false)">存为草稿</button>
      <button class="btn primary" onclick="saveQuoteForm(true)">保存并发出</button>` : '<span class="hint">该报价单已不能修改</span>'}`;
  // 弹窗已经开着（加行、选物料、改客户重算）就只换正文，不重建整层，避免闪动
  if (!refreshDialogBody('#modal-root .dialog.quote-form', body, dlgFoot)) {
    openDialog({ title: dlgTitle, size: 'lg', body, footer: dlgFoot, cls: 'quote-form' });
  }
}

function changeQuoteCustomer(id) {
  const c = QuoteState.customers.find(x => x.id === Number(id));
  const d = QuoteState.draft;
  d.customer_id = Number(id) || '';
  if (c) {
    d.contact = c.contact || '';
    d.phone = c.phone || '';
    d.address = c.address || '';
  }
  renderQuoteForm();
}

function setQuoteItem(i, field, val, isText) {
  const it = QuoteState.draft.items[i];
  if (!it) return;
  it[field] = isText ? val : Number(val) || 0;
  if (field === 'qty' || field === 'price') {
    const row = document.querySelector(`.items tbody tr[data-qrow="${i}"]`);
    const cell = row?.querySelector('.cell-q-amount');
    if (cell) cell.textContent = money((Number(it.qty) || 0) * (Number(it.price) || 0));
    refreshQuoteTotals();
  }
}

function refreshQuoteTotals() {
  const d = QuoteState.draft;
  const sum = d.items.reduce((s, it) => s + (Number(it.qty) || 0) * (Number(it.price) || 0), 0);
  const el1 = document.getElementById('q-sum');
  const el2 = document.getElementById('q-total');
  if (el1) el1.textContent = money(sum);
  if (el2) el2.textContent = money(sum - (Number(d.discount) || 0));
}

function addQuoteItem() {
  // 上一行还没选物料就又点「添加物料」，先把那行空的撤掉，别堆出空行
  const last = QuoteState.draft.items[QuoteState.draft.items.length - 1];
  if (last && !last.material_id) QuoteState.draft.items.pop();
  QuoteState.draft.items.push({ material_id: '', name: '', unit: '', qty: 1, price: '', remark: '', price_hint: null });
  renderQuoteForm();
  setTimeout(() => pickQuoteMaterial(QuoteState.draft.items.length - 1), 60);
}

function removeQuoteItem(i) {
  QuoteState.draft.items.splice(i, 1);
  renderQuoteForm();
}

/* ---------- 物料选择器 ---------- */
function pickQuoteMaterial(index) {
  QuoteState._pickIndex = index;
  openDialog({
    title: '搜索物料',
    size: 'lg',
    stack: true,          // 叠在报价单上：不销毁表单，关掉就回到原来的填写状态，不闪
    body: `<input class="inp" id="pq-kw" placeholder="输入名称、编号、型号、品牌，或扫条码" style="margin-bottom:10px"
        oninput="filterQuoteMaterials(${index})">
      <div class="tw" style="max-height:52vh">
        <table><thead><tr><th>编号</th><th>品牌</th><th>名称</th><th>型号规格</th><th>单位</th><th class="r">默认售价</th><th></th></tr></thead>
        <tbody id="pq-body">${quoteMaterialRows(QuoteState.materials, '', index)}</tbody></table>
      </div>`,
    footer: `<button class="btn" onclick="closeQuotePicker()">返回报价单</button>`,
    onMount: root => {
      const closeButton = root.querySelector('.dlg-head .x');
      if (closeButton) closeButton.onclick = () => closeQuotePicker();
    }
  });
  setTimeout(() => document.getElementById('pq-kw')?.focus(), 60);
}

/** 关掉物料选择器：只收这一层。刚加的空白行如果没选物料就撤掉，不留空行 */
function closeQuotePicker() {
  closeDialog();
  const i = QuoteState._pickIndex;
  QuoteState._pickIndex = null;
  const it = i == null ? null : QuoteState.draft.items[i];
  if (it && !it.material_id) {
    QuoteState.draft.items.splice(i, 1);
    renderQuoteForm();
  }
}

function quoteMaterialRows(list, kw, index) {
  const k = String(kw || '').toLowerCase();
  const filtered = list.filter(m => !k || [m.name, m.code, m.model, m.spec, m.brand, m.barcode].join(' ').toLowerCase().includes(k));
  if (!filtered.length) return '<tr><td colspan="7" class="empty">没有匹配的物料</td></tr>';
  return filtered.map(m => `<tr onclick="applyQuoteMaterial(${index},${m.id})" style="cursor:pointer">
    <td class="mono">${esc(m.code)}</td>
    <td>${esc(m.brand || '')}</td>
    <td>${esc(m.name)}</td>
    <td>${materialModelSpec(m)}</td>
    <td>${esc(m.unit || '')}</td>
    <td class="r num">${Number(m.sale_price) > 0 ? money(m.sale_price) : '<span class="hint">未维护</span>'}</td>
    <td><button class="btn sm primary">选择</button></td>
  </tr>`).join('');
}

function filterQuoteMaterials(index) {
  const kw = document.getElementById('pq-kw')?.value || '';
  const body = document.getElementById('pq-body');
  if (body) body.innerHTML = quoteMaterialRows(QuoteState.materials, kw, index);
}

async function applyQuoteMaterial(index, materialId) {
  const m = QuoteState.materials.find(x => x.id === Number(materialId));
  const it = QuoteState.draft.items[index];
  if (!m || !it) return;
  const changed = Number(it.material_id) !== m.id;
  try {
    const d = await api('/quotes/price-hint?material_id=' + materialId);
    it.material_id = m.id;
    it.name = m.name;
    it.brand = m.brand || '';
    it.model = m.model_edited ? (m.model || '') : (m.spec || '');
    it.spec = m.model_edited ? (m.spec || '') : '';
    it.unit = m.unit;
    if (changed) it.price = '';           // 换物料后单价清空，等业务员自己填
    it.price_hint = Number(d.price) > 0 ? { price: Number(d.price), source: d.source || '' } : null;
    if (!(Number(it.qty) > 0)) it.qty = 1;
    closeDialog();
    QuoteState._pickIndex = null;
    renderQuoteForm();
  } catch (e) { toast(e.message, 'err'); }
}

/** 单价输入框内的灰色占位提示：只提示，不填值。full=true 时带「请手动填写」用于悬停说明 */
function quotePriceHint(it, full) {
  const h = it.price_hint;
  if (!h) return it.material_id ? '无历史单价' : '';
  if (!(Number(h.price) > 0)) return '无历史单价';
  const base = `${h.source} ¥${money(h.price)}`;
  return full ? `${base}，请手动填写` : base;
}

/* ---------- 保存 ---------- */
async function saveQuoteForm(send) {
  const d = QuoteState.draft;
  // 手输客户全名后直接点保存：先兜一次，别因为没点中选项就被拦
  const cBox = document.querySelector('.ss[data-key="quote-customer"]');
  if (cBox) ssResolve(cBox);
  if (!d.customer_id) return toast('请选择客户', 'err');
  const items = d.items.filter(it => it.material_id);
  if (!items.length) return toast('至少添加一行物料', 'err');
  for (const it of items) {
    if (!(Number(it.qty) > 0)) return toast(`「${it.name}」数量必须大于 0`, 'err');
    if (!(Number(it.price) > 0)) {
      const h = it.price_hint && Number(it.price_hint.price) > 0
        ? `（提示：${it.price_hint.source} ¥${money(it.price_hint.price)}）` : '';
      return toast(`「${it.name}」单价必须手工填写${h}`, 'err');
    }
  }
  const body = {
    customer_id: d.customer_id, quote_date: d.quote_date, valid_days: d.valid_days,
    discount: d.discount || 0, remark: d.remark, contact: d.contact, phone: d.phone, address: d.address,
    status: send ? 'sent' : (d.status === 'sent' ? 'sent' : 'draft'),
    items: items.map(it => ({ material_id: it.material_id, qty: it.qty, price: it.price, remark: it.remark || '' }))
  };
  try {
    if (QuoteState.editing) await api('/quotes/' + QuoteState.editing, 'PUT', body);
    else await api('/quotes', 'POST', body);
    closeDialog();
    toast(send ? '报价单已保存并标记为已发出' : '报价单已存为草稿', 'ok');
    loadQuotes(); loadQuoteDaily();
  } catch (e) { toast(e.message, 'err'); }
}

/* ==================== 详情 / 预览 / 打印 ==================== */
async function openQuoteDetail(id) {
  try {
    const q = await api('/quotes/' + id);
    const rows = q.items.map((it, i) => `<tr>
      <td class="num" style="color:var(--faint)">${i + 1}</td>
      <td><b>${esc(it.name)}</b>${it.brand ? `<br><small class="hint">${esc(it.brand)}</small>` : ''}${it.remark ? `<br><small class="hint">${esc(it.remark)}</small>` : ''}</td>
      <td>${esc([it.model, it.spec].filter(Boolean).join(' · '))}</td>
      <td class="r num">${qty(it.qty)}</td>
      <td>${esc(it.unit || '')}</td>
      <td class="r num">${money(it.price)}</td>
      <td class="r num"><b>${money(it.amount)}</b></td>
    </tr>`).join('');

    const actions = [];
    if (can('quote.edit') && ['draft', 'sent'].includes(q.status)) {
      actions.push(`<button class="btn" onclick="closeDialog();openQuoteForm(${q.id})">编辑</button>`);
    }
    if (can('quote.export')) {
      actions.push(`<button class="btn primary" onclick="pdfQuote(${q.id})">导出 PDF</button>`);
      actions.push(`<button class="btn" onclick="downloadApi('/quotes/${q.id}/export','报价单_${esc(q.sn)}.xlsx')">导出 Excel</button>`);
    }
    actions.push(`<button class="btn" onclick="previewQuote(${q.id})">预览 A4</button>`);
    actions.push(`<button class="btn" onclick="printQuote(${q.id})">打印 A4</button>`);
    if (q.status === 'sent' && can('quote.edit')) {
      actions.push(`<button class="btn" onclick="setQuoteStatus(${q.id},'accepted')">标记已成交</button>`);
    }
    if (can('contract.create') && !q.contract) {
      actions.push(`<button class="btn primary" onclick="quoteToContract(${q.id})">生成合同</button>`);
    }
    if (q.contract) {
      actions.push(`<button class="btn" onclick="closeDialog();openContractDetail(${q.contract.id})">查看合同 ${esc(q.contract.sn)}</button>`);
    }
    if (q.status !== 'void' && can('quote.delete')) {
      actions.push(`<button class="btn danger" onclick="voidQuote(${q.id})">作废</button>`);
    }

    openDialog({
      title: `报价单 ${q.sn}`,
      size: 'lg',
      body: `
        <div style="display:flex;gap:10px;align-items:center;margin-bottom:14px">
          ${quoteStatusTag(q.status)}
          <span class="hint">${esc(q.quote_date)} · 有效期 ${q.valid_days || 30} 天</span>
        </div>
        <div class="form-grid" style="margin-bottom:16px">
          <div><div class="hint">客户</div><div>${esc(q.customer_name || '—')}</div></div>
          <div><div class="hint">联系人</div><div>${esc(q.contact || '—')} ${esc(q.phone || '')}</div></div>
          <div><div class="hint">报价人</div><div>${esc(q.salesperson_name || q.creator_name || '')}</div></div>
          <div><div class="hint">金额</div><div><b>${money(q.total_amount)}</b></div></div>
        </div>
        ${q.address ? `<div class="hint" style="margin-bottom:10px">地址：${esc(q.address)}</div>` : ''}
        <table class="items">
          <thead><tr><th></th><th>物料</th><th>型号 / 规格</th><th class="r">数量</th><th>单位</th><th class="r">单价</th><th class="r">金额</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="7" class="empty">没有明细</td></tr>'}</tbody>
        </table>
        <div style="display:flex;justify-content:flex-end;gap:26px;padding-top:14px;border-top:1px solid var(--line-2);margin-top:8px">
          ${Number(q.discount) > 0 ? `<div><div class="hint">优惠</div><b class="num">-${money(q.discount)}</b></div>` : ''}
          <div><div class="hint">应收合计</div><b class="num" style="font-size:17px">${money(q.total_amount)}</b></div>
        </div>
        <div class="hint" style="margin-top:6px">大写：${esc(q.amount_words || '')}</div>
        ${q.remark ? `<div class="hint" style="margin-top:8px">备注：${esc(q.remark)}</div>` : ''}`,
      footer: `${actions.join('')}<button class="btn" onclick="closeDialog()">关闭</button>`
    });
  } catch (e) { toast(e.message, 'err'); }
}

/** 报价单 A4 版式（预览与打印共用） */
function quoteA4(q) {
  const co = q.company || {};
  const company = co.name || App.settings?.company_name || '河南万楼商贸有限公司';
  const addr = co.address || App.settings?.company_address || '河南省郑州市高新区金玺总部港';
  // 发件人取这张报价单的业务员；他没填电话时退回公司总机
  const seller = q.salesperson_name || q.creator_name || '';
  const sellerPhone = q.salesperson_phone || q.creator_phone || co.phone || App.settings?.company_phone || '';

  const items = q.items.map((it, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td>${esc(it.name)}${it.brand ? `<br><small class="hint">${esc(it.brand)}</small>` : ''}</td>
    <td>${esc([it.model, it.spec].filter(Boolean).join(' · '))}</td>
    <td class="c">${esc(it.unit || '')}</td>
    <td class="r">${qty(it.qty)}</td>
    <td class="r">${money(it.price)}</td>
    <td class="r">${money(it.amount)}</td>
    <td>${esc(it.remark || '')}</td>
  </tr>`).join('');
  const sum = q.items.reduce((s, it) => s + (Number(it.amount) || 0), 0);

  return `
    <h1>${esc(company)}</h1>
    <h2>报 价 单</h2>
    <table class="parties">
      <tr>
        <td class="k">收件单位：</td><td class="line">${esc(q.customer_name || '')}</td>
        <td class="k">发件单位：</td><td class="line">${esc(company)}</td>
      </tr>
      <tr>
        <td class="k">收 件 人：</td><td class="line">${esc(q.contact || '')}</td>
        <td class="k">发 件 人：</td><td class="line">${esc(seller)}</td>
      </tr>
      <tr>
        <td class="k">电　　话：</td><td class="line">${esc(q.phone || '')}</td>
        <td class="k">电　　话：</td><td class="line">${esc(sellerPhone)}</td>
      </tr>
      <tr>
        <td class="k">日　　期：</td><td class="line">${esc(q.quote_date)}</td>
        <td class="k">报价单号：</td><td class="line">${esc(q.sn)}</td>
      </tr>
    </table>
    <table class="grid">
      <thead><tr><th style="width:38px">序号</th><th>产品名称</th><th style="width:112px">型号及规格</th>
        <th style="width:40px">单位</th><th style="width:48px">数量</th>
        <th style="width:68px">单价（RMB）</th><th style="width:80px">合价（RMB）</th><th style="width:84px">备注</th></tr></thead>
      <tbody>${items}</tbody>
    </table>
    <div class="totals keep">
      <div>明细合计：<b>${money(sum)}</b></div>
      ${Number(q.discount) > 0 ? `<div>优惠：-${money(q.discount)}</div>` : ''}
      <div>应收合计：<b>${money(q.total_amount)}</b></div>
      <div class="words">金额大写：${esc(q.amount_words || '')}</div>
    </div>
    <div class="notes keep">
      <p>报价有效期：${q.valid_days || 30} 天（自报价之日起算）</p>
      <p>交货周期：</p>
      <p>3M 一系列产品都有，需要其它的型号请来电咨询</p>
      <p>祝：合作愉快！</p>
      <p>地址：${esc(addr)}</p>
      <p>备注：以上价格只供参考，超过一周请重新询价${q.remark ? `；${esc(q.remark)}` : ''}</p>
    </div>
    <table class="sign-table keep">
      <tr><td>报价人签字：${esc(seller)}</td><td>客户确认（签字盖章）：</td></tr>
      <tr><td>日期：${esc(q.quote_date)}</td><td>日期：</td></tr>
    </table>`;
}

async function previewQuote(id) {
  try {
    const q = await api('/quotes/' + id);
    previewA4(`报价单 ${q.sn} 预览`, quoteA4(q),
      `<button class="btn" onclick="pdfQuote(${q.id})">导出 PDF</button>
       <button class="btn" onclick="downloadApi('/quotes/${q.id}/export','报价单_${esc(q.sn)}.xlsx')">导出 Excel</button>`);
  } catch (e) { toast(e.message, 'err'); }
}

/** 导出 PDF：直接用预览那份模板，发给客户看到的就是这个样子 */
async function pdfQuote(id) {
  try {
    const q = await api('/quotes/' + id);
    await downloadPdf(quoteA4(q), `报价单_${q.sn}.pdf`);
  } catch (e) { toast(e.message, 'err'); }
}

async function printQuote(id) {
  try {
    const q = await api('/quotes/' + id);
    printHtml(quoteA4(q), `报价单 ${q.sn}`);
  } catch (e) { toast(e.message, 'err'); }
}

async function setQuoteStatus(id, status) {
  try {
    await api(`/quotes/${id}/status`, 'POST', { status });
    toast('状态已更新', 'ok');
    closeDialog();
    loadQuotes();
  } catch (e) { toast(e.message, 'err'); }
}

function voidQuote(id) {
  confirmDialog('作废后该报价单不再计入统计，且不能修改。确定作废？', async () => {
    try {
      await api(`/quotes/${id}/status`, 'POST', { status: 'void' });
      toast('已作废', 'ok');
      closeDialog();
      loadQuotes(); loadQuoteDaily();
    } catch (e) { toast(e.message, 'err'); }
  }, '确认作废');
}

async function quoteToContract(id) {
  try {
    const d = await api('/contracts', 'POST', { quote_id: id });
    closeDialog();
    toast('合同已生成，可在「合同」里查看和签章', 'ok');
    go('contracts');
    setTimeout(() => openContractDetail(d.id), 300);
  } catch (e) { toast(e.message, 'err'); }
}

/* ==================== 模板导入 ==================== */
async function openQuoteImport() {
  QuoteState.imp = { filename: '', content: '', preview: null };
  if (!QuoteState.customers.length) {
    try { QuoteState.customers = (await api('/customers?all=1')).list; } catch (e) { /* 离线时留空，下面会提示 */ }
  }
  // 隐藏域挂 id="qi-customer"，检查文件时仍按原方式取 id
  ssRegister('quote-import-customer', QuoteState.customers.map(c => ({
    id: c.id, label: c.name, sub: c.contact || c.phone || ''
  })), null, { word: '客户' });
  openDialog({
    title: '用 Excel 模板导入报价明细',
    size: 'lg',
    body: `<p class="hint">先下载模板，把要报的物料填进去（物料编号或名称填一个即可，单价留空自动带出默认售价），再选择文件检查。</p>
      <div class="form-grid" style="margin:12px 0">
        <div class="field"><label>报价客户 *</label>
          ${ssHtml('quote-import-customer', {
            placeholder: '点击选择，或输入客户名称搜索',
            valueId: 'qi-customer'
          })}</div>
        <div class="field"><label>报价日期</label><input class="inp" type="date" id="qi-date" value="${todayStr()}"></div>
        <div class="field"><label>选择文件（.xlsx / .csv）</label>
          <input class="inp" type="file" id="qi-file" accept=".xlsx,.csv" onchange="readQuoteImportFile(this)"></div>
      </div>
      <div id="qi-preview"></div>`,
    footer: `<button class="btn" onclick="closeDialog()">取消</button>
      <button class="btn" onclick="downloadApi('/quotes/template','报价单导入模板.xlsx')">下载模板</button>
      <button class="btn" id="qi-check" disabled onclick="checkQuoteImport()">检查文件</button>`
  });
}

function readQuoteImportFile(input) {
  const file = input.files?.[0];
  const btn = document.getElementById('qi-check');
  const box = document.getElementById('qi-preview');
  if (!file) return;
  if (file.size > 15 * 1024 * 1024) {
    QuoteState.imp.content = '';
    if (btn) btn.disabled = true;
    if (box) box.innerHTML = '<div class="banner warn">文件超过 15MB，请拆分后导入</div>';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    QuoteState.imp.filename = file.name;
    QuoteState.imp.content = String(reader.result || '').split(',')[1] || '';
    QuoteState.imp.preview = null;
    if (btn) btn.disabled = !QuoteState.imp.content;
    if (box) box.innerHTML = `<div class="banner">已选择 ${esc(file.name)}（${(file.size / 1024).toFixed(1)} KB），点「检查文件」查看匹配结果。</div>`;
  };
  reader.onerror = () => { if (box) box.innerHTML = '<div class="banner warn">读取文件失败，请重新选择</div>'; };
  reader.readAsDataURL(file);
}

async function checkQuoteImport() {
  const imp = QuoteState.imp;
  if (!imp?.content) return toast('请先选择文件', 'err');
  const box = document.getElementById('qi-preview');
  if (box) box.innerHTML = '<div class="hint">正在检查文件…</div>';
  try {
    const d = await api('/quotes/import', 'POST', { filename: imp.filename, content: imp.content, dryRun: true });
    imp.preview = d;
    if (d.errors?.length) {
      if (box) box.innerHTML = `<div class="banner warn">有 ${d.errors.length} 处需要先处理：</div>
        <ul style="max-height:200px;overflow:auto;font-size:12px">${d.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>`;
      return;
    }
    const rows = d.rows.map((r, i) => `<tr>
      <td class="num" style="color:var(--faint)">${i + 1}</td>
      <td>${esc(r.name)}</td>
      <td>${esc(r.model || '')}</td>
      <td class="r num">${qty(r.qty)}</td>
      <td>${esc(r.unit || '')}</td>
      <td class="r num">${money(r.price)}</td>
      <td class="hint">${esc(r.priceSource || '')}</td>
      <td class="r num">${money(r.amount)}</td>
    </tr>`).join('');
    if (box) box.innerHTML = `<div class="banner">匹配到 ${d.rows.length} 行，合计 <b>${money(d.total)}</b>。确认后生成报价单。</div>
      <div class="tw" style="max-height:44vh"><table>
        <thead><tr><th></th><th>物料</th><th>型号 / 规格</th><th class="r">数量</th><th>单位</th><th class="r">单价</th><th>价格来源</th><th class="r">金额</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`;
    const footer = document.querySelector('#modal-root .dlg-foot');
    if (footer) footer.innerHTML = `<button class="btn" onclick="closeDialog()">取消</button>
      <button class="btn" onclick="downloadApi('/quotes/template','报价单导入模板.xlsx')">下载模板</button>
      <button class="btn" onclick="checkQuoteImport()">重新检查</button>
      <button class="btn primary" onclick="confirmQuoteImport()">确认导入 ${d.rows.length} 行</button>`;
  } catch (e) {
    if (box) box.innerHTML = `<div class="banner warn">检查失败：${esc(e.message)}</div>`;
  }
}

async function confirmQuoteImport() {
  const imp = QuoteState.imp;
  // 手输客户全名后直接点确认：先兜一次再校验
  const cBox = document.querySelector('.ss[data-key="quote-import-customer"]');
  if (cBox) ssResolve(cBox);
  const customerId = Number(document.getElementById('qi-customer')?.value || 0);
  if (!customerId) return toast('请先选择报价客户', 'err');
  if (!imp?.preview || imp.preview.errors?.length) return toast('请先检查文件', 'err');
  try {
    const d = await api('/quotes/import', 'POST', {
      filename: imp.filename, content: imp.content, dryRun: false,
      customer_id: customerId, quote_date: document.getElementById('qi-date')?.value || todayStr()
    });
    closeDialog();
    toast(`已生成报价单 ${d.sn}，共 ${d.imported} 行`, 'ok');
    loadQuotes(); loadQuoteDaily();
  } catch (e) { toast(e.message, 'err'); }
}
