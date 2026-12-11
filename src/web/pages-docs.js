/* 单据页面：出库、入库、销售退货、采购退货 */
'use strict';

const DOC_CONF = {
  out:  { type: 'OUT',  api: '/docs/out',  title: '出库单',      partnerApi: '/customers', partnerLabel: '客户',   partnerKey: 'customer', permNew: 'outbound.create', permEdit: 'outbound.edit', permVoid: 'outbound.void', permAudit: 'outbound.audit', needSales: true },
  in:   { type: 'IN',   api: '/docs/in',   title: '入库单',      partnerApi: '/suppliers', partnerLabel: '供应商', partnerKey: 'supplier', permNew: 'inbound.create',  permEdit: 'inbound.edit',  permVoid: 'inbound.void',  permAudit: 'inbound.audit',  needSales: false },
  sret: { type: 'SRET', api: '/docs/sret', title: '销售退货单',  partnerApi: '/customers', partnerLabel: '客户',   partnerKey: 'customer', permNew: 'sret.create',     permEdit: 'sret.create',   permVoid: 'sret.void',     permAudit: 'sret.audit',     needSales: true },
  pret: { type: 'PRET', api: '/docs/pret', title: '采购退货单',  partnerApi: '/suppliers', partnerLabel: '供应商', partnerKey: 'supplier', permNew: 'pret.create',     permEdit: 'pret.create',   permVoid: 'pret.void',     permAudit: 'pret.audit',     needSales: false }
};

// sel：勾选的单据 id；selAll：按当前筛选条件全选（不存 id，交给后端按条件查）
// selSig：上次渲染时的筛选条件快照，条件一变就清空勾选，避免看不见的旧勾选被一起导出
const DocState = { listData: {}, filter: {}, sel: {}, selAll: {}, selSig: {} };

/* 出库单客户来源选项 */
const DOC_SOURCES = ['淘宝', '拼多多', '京东', '抖音', '转介绍', '手动填写'];

// 默认不限日期，避免单据因日期填错而看不到；需要时再手动筛选
const DOC_FILTER_DEF = { keyword: '', status: '', from: '', to: '', supplier: '', contract: '', model: '', customer: '', product: '', brand: '', material_keyword: '', salesperson: '', source: '' };

/**
 * 取当前的筛选条件对象，并把缺失字段补成空串。
 * 必须每次渲染时现取：清空条件会把这套条件整个换成新对象，
 * 若在构建页面时就把 f 闭包住，清空后重画出来的还是旧值，筛选框看着像没清。
 */
function docFilter(key) {
  const cur = DocState.filter[key] || (DocState.filter[key] = {});
  for (const k of Object.keys(DOC_FILTER_DEF)) if (!(k in cur)) cur[k] = '';
  return cur;
}

/* ---------------- 列表页 ---------------- */
function makeDocListPage(key) {
  const conf = DOC_CONF[key];

  const p = () => {
    const f = docFilter(key);
    const d = DocState.listData[key] || { list: [] };
    const showCostCol = can('cost.view') && key !== 'in' && key !== 'pret';
    const showPayCol = key !== 'in' && key !== 'pret';
    const rows = (d.list || []).map(r => {
      const partner = r.partner_name || '—';
      const picked = DocState.selAll[key] || (DocState.sel[key] || new Set()).has(r.id);
      // 待审核行加淡黄底，已驳回加淡红底，便于一眼区分
      const rowBg = r.status === 'pending' ? 'background:#fdf8ec'
        : r.status === 'rejected' ? 'background:#fdf0ec'
        : r.status === 'draft' ? 'background:#f7f8f7' : '';
      return `<tr style="${rowBg}">
        <td class="c" style="width:34px"><input type="checkbox" data-doc-id="${r.id}"
          ${picked ? 'checked' : ''} onchange="toggleDocSel('${key}',${r.id},this.checked)"></td>        <td title="${esc(r.sn)}"><a onclick="openDocDetail('${key}',${r.id})"><span class="clip" style="max-width:165px">${esc(r.sn)}</span></a></td>
        <td class="num">${esc(r.doc_date)}</td>
        <td title="${esc(partner)}"><span class="clip" style="max-width:150px">${esc(partner)}</span></td>
        <td>${esc(key === 'out' ? (r.salesperson_name || r.creator_name || '') : (r.creator_name || ''))}</td>
        ${key === 'out' ? `<td>${r.source ? `<span class="tag info">${esc(r.source)}</span>` : '<span class="hint">—</span>'}</td>` : ''}
        <td class="mono">${esc(r.contract_sn || '—')}</td>
        <td class="r num"><b>${money(r.total_amount)}</b></td>
        ${showCostCol ? `<td class="r num">${money(r.total_cost)}</td>` : ''}
        ${showCostCol ? `<td class="r num" style="color:var(--brand)">${money((r.total_amount || 0) - (r.total_cost || 0))}</td>` : ''}
        <td>${statusTag(r.status)}${Number(r.legacy) === 1 ? ' <span class="tag mute" title="老系统迁移的历史单据，只读，不影响库存与应收">历史</span>' : ''}${key === 'out' ? invListTag(r) : ''}${r.return_status === 'full' ? ' <span class="tag no">已全退</span>' : r.return_status === 'partial' ? ' <span class="tag wait">部分退货</span>' : ''}</td>
        ${showPayCol ? `<td>${payTag(r.pay_status)}</td>` : ''}
        <td>
          <button class="btn sm" onclick="openDocDetail('${key}',${r.id})">查看</button>
          ${r.status === 'pending' && conf.permAudit && can(conf.permAudit) && Number(r.legacy) !== 1 ? `<button class="btn sm primary" onclick="openAudit('${key}',${r.id},'${esc(r.sn)}')">审核</button>` : ''}
          ${r.status === 'pending' && Number(r.legacy) === 1 ? `<span class="tag mute" style="display:block;margin-top:4px" title="老系统迁移的历史单据，只读归档，不参与新系统的审批流程，也不需要审核">无需审核</span>` : ''}
        </td>
      </tr>`;
    });
    const selCount = (DocState.sel[key] || new Set()).size;
    const selAll = !!DocState.selAll[key];
    const total = Number(d.page && d.page.total) || 0;
    return `
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap">
        <div>
          <h1 class="pg">${conf.title}</h1>
          <p class="pg-sub" style="margin-bottom:0">共 ${total || rows.length} 张，合计金额 <b>${money(d.totalAmount)}</b>${can('cost.view') ? '' : '（成本与利润仅管理员可见）'}</p>
        </div>
        <div style="display:flex;align-items:center;gap:10px;padding-top:4px">
          <span class="hint" id="sel-info-${key}">${selAll ? `已选全部 ${total} 张` : selCount ? `已选 ${selCount} 张` : '未勾选，按筛选条件全部导出'}</span>
          ${total > 0 && !selAll ? `<a style="cursor:pointer;color:var(--brand);font-size:13px" onclick="selectAllDocs('${key}')" title="按当前筛选条件导出全部单据">选中全部 ${total} 张</a>` : ''}
          ${selAll ? `<a style="cursor:pointer;color:var(--muted);font-size:13px" onclick="clearDocSel('${key}')">取消全选</a>` : ''}
          <button class="btn" id="sel-btn-${key}" onclick="openBatchExport('${key}')">批量下载${selCount && !selAll ? `（${selCount}）` : ''}</button>
        </div>
      </div>
      <div class="bar" style="flex-wrap:wrap">
        <input class="inp" style="width:180px" placeholder="单号 / 合同号" value="${esc(f.keyword)}"
          oninput="DocState.filter['${key}'].keyword=this.value" onkeydown="if(event.key==='Enter')loadDocList('${key}')">
        <select class="inp" style="width:140px" onchange="DocState.filter['${key}'].status=this.value;loadDocList('${key}')">
          <option value="">全部(不含作废)</option>
          <option value="draft" ${f.status === 'draft' ? 'selected' : ''}>草稿</option>
          <option value="pending" ${f.status === 'pending' ? 'selected' : ''}>待审核</option>
          <option value="approved" ${f.status === 'approved' ? 'selected' : ''}>已审核</option>
          <option value="rejected" ${f.status === 'rejected' ? 'selected' : ''}>已驳回</option>
          <option value="void" ${f.status === 'void' ? 'selected' : ''}>已作废</option>
        </select>
        <input class="inp" type="date" style="width:148px" value="${f.from}" title="开始日期，留空表示不限"
          onchange="DocState.filter['${key}'].from=this.value;loadDocList('${key}')">
        <span class="hint">至</span>
        <input class="inp" type="date" style="width:148px" value="${f.to}" title="结束日期，留空表示不限"
          onchange="DocState.filter['${key}'].to=this.value;loadDocList('${key}')">
        ${key === 'in' ? `
          <input class="inp sug" style="width:160px" placeholder="供应商名称" value="${esc(f.supplier)}"
            data-sug="supplier" data-key="in" data-field="supplier"
            onfocus="sugOpen(this)" onclick="sugOpen(this)" oninput="sugInput(this)"
            onkeydown="sugKey(event,this)" onblur="sugBlur(this)">
          <input class="inp" style="width:150px" placeholder="合同编号" value="${esc(f.contract)}" oninput="DocState.filter.in.contract=this.value" onkeydown="if(event.key==='Enter')loadDocList('in')">
          <input class="inp sug" style="width:150px" placeholder="物料型号" value="${esc(f.model)}"
            data-sug="model" data-key="in" data-field="model"
            onfocus="sugOpen(this)" onclick="sugOpen(this)" oninput="sugInput(this)"
            onkeydown="sugKey(event,this)" onblur="sugBlur(this)">` : ''}
        ${key === 'out' ? `
          <input class="inp sug" style="width:150px" placeholder="客户名称" value="${esc(f.customer)}"
            data-sug="customer" data-key="out" data-field="customer"
            onfocus="sugOpen(this)" onclick="sugOpen(this)" oninput="sugInput(this)"
            onkeydown="sugKey(event,this)" onblur="sugBlur(this)">
          <input class="inp sug" style="width:140px" placeholder="产品名称" value="${esc(f.product)}"
            data-sug="product" data-key="out" data-field="product"
            onfocus="sugOpen(this)" onclick="sugOpen(this)" oninput="sugInput(this)"
            onkeydown="sugKey(event,this)" onblur="sugBlur(this)">
          <input class="inp sug" style="width:120px" placeholder="品牌" value="${esc(f.brand)}"
            data-sug="brand" data-key="out" data-field="brand"
            onfocus="sugOpen(this)" onclick="sugOpen(this)" oninput="sugInput(this)"
            onkeydown="sugKey(event,this)" onblur="sugBlur(this)">
          <input class="inp sug" style="width:140px" placeholder="物料关键词" value="${esc(f.material_keyword)}"
            data-sug="material" data-key="out" data-field="material_keyword"
            onfocus="sugOpen(this)" onclick="sugOpen(this)" oninput="sugInput(this)"
            onkeydown="sugKey(event,this)" onblur="sugBlur(this)">
          <input class="inp sug" style="width:140px" placeholder="销售人员 / 工号" value="${esc(f.salesperson)}"
            data-sug="salesperson" data-key="out" data-field="salesperson"
            onfocus="sugOpen(this)" onclick="sugOpen(this)" oninput="sugInput(this)"
            onkeydown="sugKey(event,this)" onblur="sugBlur(this)">
          <input class="inp" style="width:150px" placeholder="销售合同编号" value="${esc(f.contract)}" oninput="DocState.filter.out.contract=this.value" onkeydown="if(event.key==='Enter')loadDocList('out')">
          <select class="inp" style="width:130px" onchange="DocState.filter.out.source=this.value;loadDocList('out')">
            <option value="">全部来源</option>
            ${DOC_SOURCES.map(s => `<option value="${s}" ${f.source === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>` : ''}
        <button class="btn" onclick="loadDocList('${key}')">查询</button>
        ${Object.values(f).some(Boolean) ? `<button class="btn" onclick="resetDocFilter('${key}')">清空条件</button>` : ''}
        <div class="spacer"></div>
        ${can(conf.permNew) ? `<button class="btn primary" onclick="openDocForm('${key}')">＋ 新建${conf.title}</button>` : ''}
      </div>
      ${tableWrap([
        { label: `<input type="checkbox" id="sel-all-${key}" title="全选本页" onclick="toggleDocSelAll('${key}',this.checked)">` },
        { label: conf.title + '号' }, { label: '日期' }, { label: conf.partnerLabel }, { label: key === 'out' ? '销售人员' : '制单人' },
        ...(key === 'out' ? [{ label: '客户来源' }] : []),
        { label: '合同号' }, { label: '金额', r: 1 },
        ...(can('cost.view') && key !== 'in' && key !== 'pret' ? [{ label: '成本', r: 1 }, { label: '毛利', r: 1 }] : []),
        { label: '状态' },
        ...(key !== 'in' && key !== 'pret' ? [{ label: '结算' }] : []),
        { label: '操作' }
      ], rows, '还没有单据，点右上角新建')}
      ${pagerBar('docs-' + key, d.page, () => loadDocList(key), '张')}`;
  };
  p.afterRender = () => loadDocList(key);
  return p;
}

function resetDocFilter(key) {
  // 原地把每个条件置空，不换新对象：页面里的输入框绑的是 DocState.filter[key] 上的字段，
  // 换对象会让旧引用（以及正在编辑的输入框）继续指向老条件，看起来像没清掉。
  const f = docFilter(key);
  for (const k of Object.keys(f)) f[k] = '';
  pgState('docs-' + key).page = 1;
  loadDocList(key);
}

/* ---------------- 勾选与批量下载 ----------------
 * 账期对账要一次处理一批单据，逐张点导出太慢：
 * 勾选若干张（可跨页）或按筛选条件全选，然后选「每单一份 ZIP」或「汇总成一张对账单」。 */
function docSelSet(key) {
  if (!DocState.sel[key]) DocState.sel[key] = new Set();
  return DocState.sel[key];
}

function toggleDocSel(key, id, on) {
  const s = docSelSet(key);
  if (on) s.add(Number(id)); else s.delete(Number(id));
  // 全选态下反勾一张就退回普通勾选，否则再导出仍按「全部」走，跟眼前看到的不符
  if (!on) DocState.selAll[key] = false;
  syncDocSelUI(key);
}

function toggleDocSelAll(key, on) {
  const d = DocState.listData[key] || { list: [] };
  const s = docSelSet(key);
  (d.list || []).forEach(r => { if (on) s.add(r.id); else s.delete(r.id); });
  if (!on) DocState.selAll[key] = false;
  syncDocSelUI(key);
}

function selectAllDocs(key) {
  DocState.selAll[key] = true;
  docSelSet(key).clear();
  repaintDocList(key);
}

function clearDocSel(key) {
  DocState.selAll[key] = false;
  docSelSet(key).clear();
  repaintDocList(key);
}

/** 数据已经在内存里，直接重画，不再请求接口 */
function repaintDocList(key) {
  const el = document.getElementById('page');
  if (el && typeof PAGES === 'object' && PAGES[key]) el.innerHTML = PAGES[key]();
  else loadDocList(key);
}

function syncDocSelUI(key) {
  const s = docSelSet(key);
  const all = !!DocState.selAll[key];
  const data = DocState.listData[key] || {};
  const pageList = data.list || [];
  const total = Number((data.page || {}).total) || 0;

  const info = document.getElementById('sel-info-' + key);
  if (info) info.textContent = all ? `已选全部 ${total} 张` : (s.size ? `已选 ${s.size} 张` : '未勾选，按筛选条件全部导出');

  const btn = document.getElementById('sel-btn-' + key);
  if (btn) btn.textContent = `批量下载${!all && s.size ? `（${s.size}）` : ''}`;

  // 表头全选框：本页全勾住就勾上，勾了一部分显示半选
  const head = document.getElementById('sel-all-' + key);
  if (head) {
    const onPage = pageList.filter(r => all || s.has(r.id)).length;
    head.checked = pageList.length > 0 && onPage === pageList.length;
    head.indeterminate = onPage > 0 && onPage < pageList.length;
  }

  // 每行的勾选框：点表头全选/取消全选只改了数据，行上的框得跟着勾/取消，
  // 否则右上角写着「已选 50 张」，下面一行都没勾，看着像没生效
  document.querySelectorAll('#page input[data-doc-id]').forEach(el => {
    const id = Number(el.getAttribute('data-doc-id'));
    el.checked = all || s.has(id);
  });
}

function openBatchExport(key) {
  const conf = DOC_CONF[key];
  const s = docSelSet(key);
  const all = !!DocState.selAll[key];
  const total = Number(((DocState.listData[key] || {}).page || {}).total) || 0;
  const scope = all || !s.size ? `当前筛选条件下的全部 ${total} 张` : `已勾选的 ${s.size} 张`;

  openDialog({
    title: `批量下载${conf.title}`,
    body: `
      <p class="hint" style="margin:0 0 14px">将导出 ${scope}，<b>只含已审核</b>的单据；草稿、待审核、已作废的不在里面。</p>
      <div style="display:grid;gap:10px">
        <div class="batch-opt" onclick="runBatchExport('${key}','split')">
          <b>每单一份文件（ZIP 包）</b>
          <span class="hint">每张单一个 Excel，格式与单独导出完全一致；包内另附「清单.xlsx」便于核对。</span>
        </div>
        <div class="batch-opt primary" onclick="runBatchExport('${key}','summary')">
          <b>汇总成一张对账单</b>
          <span class="hint">全部明细按日期排序合成一张表，含税与不含税两套金额并列，末尾带合计。</span>
        </div>
      </div>`,
    footer: `<button class="btn" onclick="closeDialog()">取消</button>`
  });
}

async function runBatchExport(key, mode) {
  const s = docSelSet(key);
  const all = !!DocState.selAll[key];
  const ids = all ? [] : [...s];
  // 没勾具体单据＝按当前筛选条件整批导出
  const filter = ids.length ? null : { ...docFilter(key) };

  const label = mode === 'summary' ? '对账单' : 'ZIP';
  toast(`正在生成${label}，单数多时要等几秒…`, 'ok');
  try {
    const res = await fetch('/api/export/docs/batch', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + App.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, mode, ids, filter })
    });
    // 404 基本只有一个原因：改了代码但服务还是旧进程，路由没注册上。
    // 直接说清楚怎么办，比抛「接口不存在」让人去猜强。
    if (res.status === 404) {
      throw new Error('服务端还是旧版本（没有批量下载接口），请关掉服务窗口后重新双击启动脚本，再试一次');
    }
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.message || '导出失败');
    }
    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') || '';
    let filename = mode === 'summary' ? '对账单.xlsx' : '单据.zip';
    const m = disposition.match(/filename\*=UTF-8''([^;]+)/i) || disposition.match(/filename="([^"]+)"/);
    if (m && m[1]) filename = decodeURIComponent(m[1]);

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
    closeDialog();
    toast('已开始下载：' + filename, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function loadDocList(key) {
  const conf = DOC_CONF[key];
  sugClose();          // 重画会把输入框换掉，提示面板得先收起，不然会飘在页面上
  const f = docFilter(key);
  // 筛选条件一变，之前勾的单可能已经不在眼前了，一并清掉，免得导出时带出看不见的单
  const sig = JSON.stringify(f);
  if (DocState.selSig[key] !== sig) {
    DocState.selSig[key] = sig;
    DocState.sel[key] = new Set();
    DocState.selAll[key] = false;
  }
  const qs = new URLSearchParams({
    ...f,
    page: pgState('docs-' + key).page, size: pgState('docs-' + key).size
  });
  try {
    DocState.listData[key] = await api(`${conf.api}?${qs}`);
    if (App.route === key) {
      const el = document.getElementById('page');
      if (el) el.innerHTML = PAGES[key]();
    } else if (typeof renderPage === 'function') {
      // 不在单据列表页（典型场景：在首页看板点开待审核单据并审核通过）：
      // 当前页也重画一遍，否则看板上的待办条数和金额还是审核前的，像没生效。
      renderPage();
    }
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------------- 新建/编辑单据 ---------------- */
const Draft = { data: null, materials: [], partners: [], warehouses: [], editing: null };

/* ---------------- 退货单：先查原单再退 ---------------- */
const RetDraft = { key: null, origin: null, items: [] };

function openReturnForm(key) {
  RetDraft.key = key;
  RetDraft.origin = null;
  RetDraft.items = [];
  const label = key === 'sret' ? '出库单' : '入库单';
  openDialog({
    title: key === 'sret' ? '新建销售退货单' : '新建采购退货单',
    size: 'lg',
    body: `
      <div class="field">
        <label>原${label}号 *</label>
        <div style="display:flex;gap:8px">
          <input class="inp mono" id="ret-sn" placeholder="输入或扫码原${label}号，回车查询"
            onkeydown="if(event.key==='Enter'){event.preventDefault();lookupOrigin()}">
          <button class="btn primary" onclick="lookupOrigin()">查询</button>
        </div>
      </div>
      <div class="hint" style="margin-top:8px">只有已审核的${label}可以退货。查到后在下面填写各行要退的数量，不填表示整行全退。</div>
      <div id="ret-body" style="margin-top:16px"></div>`,
    footer: `<button class="btn" onclick="closeDialog()">取消</button>
      <span id="ret-actions"></span>`
  });
  setTimeout(() => document.getElementById('ret-sn')?.focus(), 60);
}

async function lookupOrigin() {
  const sn = document.getElementById('ret-sn').value.trim();
  if (!sn) return toast('请输入单号', 'err');
  try {
    const d = await api('/docs/lookup/' + encodeURIComponent(sn));
    const want = RetDraft.key === 'sret' ? 'OUT' : 'IN';
    if (d.doc.type !== want) {
      return toast(`单号 ${sn} 是${d.doc.type === 'OUT' ? '出库单' : d.doc.type === 'IN' ? '入库单' : '其他单据'}，不能用于本类型退货`, 'err');
    }
    RetDraft.origin = d.doc;
    // 默认全退：数量预填为可退数量；含税原单按含税价展示
    const incl = d.doc.tax_mode === 'incl';
    RetDraft.items = d.items.map(it => ({
      ...it,
      price: incl ? (Number(it.price_tax) || Number(it.price) || 0) : it.price,
      ret_qty: it.returnable
    }));
    renderReturnBody();
  } catch (e) { toast(e.message, 'err'); }
}

function renderReturnBody() {
  const o = RetDraft.origin;
  const key = RetDraft.key;
  const canRet = RetDraft.items.some(it => it.returnable > 0);
  // 原单是含税单，退货也按含税价看，冲回金额才对得上客户账
  const taxIncl = o.tax_mode === 'incl';
  const originTotal = Number(o.total_amount) || 0;
  const originIncl = Math.round((originTotal + (Number(o.total_tax) || 0)) * 100) / 100;

  const rows = RetDraft.items.map((it, i) => {
    const isMaster = it.material_type === 'master';
    const isPackSplit = isSplitPack(it);
    const dec = isPackSplit ? (it.sub_unit === '米' ? 1 : 0) : isMaster ? 3 : 0;
    const step = isPackSplit ? (it.sub_unit === '米' ? 0.1 : 1) : isMaster ? 0.1 : 1;
    const unit = isPackSplit ? it.sub_unit : it.unit;
    const retAmount = returnAmount(it, key, it.ret_qty);
    const done = it.returnable <= 0;
    return `<tr style="${done ? 'opacity:.45' : ''}">
      <td class="num" style="color:var(--faint)">${i + 1}</td>
      <td><b>${esc(it.material_name)}</b><br><small class="hint">${esc(it.material_code)}${it.material_brand ? ' · ' + esc(it.material_brand) : ''}${materialModelSpec(it) ? ' · ' + materialModelSpec(it) : ''}</small>${materialMeasureHint(it) ? `<br><small class="hint">${esc(materialMeasureHint(it))}</small>` : ''}</td>
      <td class="r num">${formatItemQuantity(it, key === 'sret' ? 'out' : 'in')}</td>
      <td class="r num">${it.returned_qty > 0 ? `${qty(it.returned_qty)} ${esc(unit || '')}` : '—'}</td>
      <td class="r num"><b>${qty(it.returnable)} ${esc(unit || '')}</b></td>
      <td style="width:100px">
        ${done ? '<span class="hint">已退完</span>'
          : `<input class="num" type="number" min="0" max="${it.returnable}" step="${step}" value="${it.ret_qty || ''}"
               oninput="onlyPositive(this,${dec});setRetQty(${i},this.value)" onblur="clampRetQty(${i},this)">`}
      </td>
      <td class="r num">${formatItemPrice(it, key === 'sret' ? 'out' : 'pret')}</td>
      <td class="r num cell-ret-amt"><b>${money(retAmount)}</b></td>
    </tr>`;
  });

  const total = RetDraft.items.reduce((s, it) => s + returnAmount(it, key, it.ret_qty), 0);

  document.getElementById('ret-body').innerHTML = `
    <div class="banner" style="margin-bottom:12px">
      原单 <b class="mono">${esc(o.sn)}</b> · ${esc(o.doc_date)} · ${esc(o.partner_name)}
      · 仓库 ${esc(o.warehouse_name)} · 原金额 <b>${money(taxIncl ? originIncl : originTotal)}</b>${taxIncl ? '<span class="hint">（含税）</span>' : ''}
    </div>
    <table class="items">
      <thead><tr>
        <th style="width:34px"></th><th>物料</th>
        <th class="r">原数量</th><th class="r">已退</th><th class="r">可退</th>
        <th class="r">本次退</th><th class="r">${taxIncl ? '含税单价' : '单价'}</th><th class="r">退货金额</th>
      </tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table>
    <div class="totals-area" style="display:flex;justify-content:flex-end;gap:28px;padding:14px 4px 2px;border-top:1px solid var(--line-2);margin-top:8px">
      <div style="text-align:right"><div class="hint">退货金额合计</div><b class="num" id="ret-total" style="font-size:17px">${money(total)}</b></div>
    </div>
    <div class="field" style="margin-top:14px"><label>退货原因</label>
      <input class="inp" id="ret-remark" placeholder="如客户少要、规格不符、质量问题"></div>`;

  document.getElementById('ret-actions').innerHTML = canRet
    ? `<button class="btn" onclick="saveReturn(false)">存为草稿</button>
       <button class="btn primary" onclick="saveReturn(true)">提交审批</button>`
    : '<span class="hint">该单各行均已退完</span>';
}

function setRetQty(i, v) {
  RetDraft.items[i].ret_qty = Number(v) || 0;
  const total = RetDraft.items.reduce((s, it) => s + returnAmount(it, RetDraft.key, it.ret_qty), 0);
  const el = document.getElementById('ret-total');
  if (el) el.textContent = money(total);
  const row = document.querySelectorAll('#ret-body .items tbody tr')[i];
  const cell = row?.querySelector('.cell-ret-amt');
  if (cell) cell.innerHTML = `<b>${money(returnAmount(RetDraft.items[i], RetDraft.key, v))}</b>`;
}

function clampRetQty(i, el) {
  const it = RetDraft.items[i];
  let v = Number(el.value) || 0;
  if (v > it.returnable) {
    v = it.returnable;
    toast(`「${it.material_name}」最多只能退 ${qty(it.returnable)}`, 'err');
  }
  if (v < 0) v = 0;
  el.value = v || '';
  setRetQty(i, v);
}

async function saveReturn(submit) {
  const o = RetDraft.origin;
  if (!o) return toast('请先查询原单', 'err');
  const items = RetDraft.items
    .filter(it => (Number(it.ret_qty) || 0) > 0)
    .map(it => ({
      material_id: it.material_id, qty: Number(it.ret_qty),
      origin_item_id: it.id,
      ...(RetDraft.key === 'pret' && isSplitPack(it) ? { price_basis: it.price_basis || 'pack' } : {}),
      price: it.price, cut_width: it.cut_width || 0, batch_no: it.batch_no || ''
    }));
  if (!items.length) return toast('至少填写一行退货数量', 'err');

  const payload = {
    doc_date: todayStr(), partner_id: o.partner_id, warehouse_id: o.warehouse_id,
    contract_sn: o.contract_sn || '', salesperson_id: o.salesperson_id,
    origin_doc_id: o.id, source_doc_id: o.id,
    remark: (document.getElementById('ret-remark')?.value || '') + `（退 ${o.sn}）`,
    items, submit
  };
  try {
    await api(DOC_CONF[RetDraft.key].api, 'POST', payload);
    closeDialog();
    toast(submit ? '退货单已提交审批' : '已存为草稿', 'ok');
    loadDocList(RetDraft.key);
  } catch (e) { toast(e.message, 'err'); }
}

async function openDocForm(key, docId) {
  // 退货单走「先查原单」的流程
  if ((key === 'sret' || key === 'pret') && !docId) return openReturnForm(key);
  const conf = DOC_CONF[key];
  try {
    const [mats, partners, whs] = await Promise.all([
      api('/materials?all=1'),        // 物料下拉要全部，不能只拿一页
      api(conf.partnerApi + '?all=1'),
      api('/warehouses')
    ]);
    Draft.materials = mats.list;
    Draft.partners = partners.list;
    Draft.warehouses = whs.list;

    let doc = null;
    if (docId) doc = await api(`${conf.api}/${docId}`);

    Draft.editing = docId || null;
    // 老单据没有 tax_mode 字段时按不含税看，跟当时录入的口径一致
    const taxMode = doc ? (doc.tax_mode === 'incl' ? 'incl' : 'excl') : 'excl';
    const taxRate = doc ? Number(doc.tax_rate) || 0 : 13;
    Draft.data = doc ? {
      doc_date: doc.doc_date, partner_id: doc.partner_id, warehouse_id: doc.warehouse_id,
      contract_sn: doc.contract_sn || '', salesperson_id: doc.salesperson_id,
      invoice_status: doc.invoice_status, carrier: doc.carrier || '',
      receiver: doc.receiver || '', receiver_phone: doc.receiver_phone || '',
      receiver_addr: doc.receiver_addr || '', remark: doc.remark || '',
      source: doc.source || '',
      tax_mode: taxMode, tax_rate: taxRate,
      source_text: doc.source && !DOC_SOURCES.includes(doc.source) ? doc.source : '',
      items: doc.items.map(i => {
        const m = Draft.materials.find(x => x.id === i.material_id) || {};
        // 明细里 price 恒为不含税；含税单要用 price_tax 还原当时填的那个数
        const entryPrice = taxMode === 'incl' ? (Number(i.price_tax) || Number(i.price) || 0) : i.price;
        if (isSplitPack(m)) {
          const parts = i.qty_whole != null || i.qty_sub != null
            ? { whole: Number(i.qty_whole) || 0, loose: Number(i.qty_sub) || 0 }
            : key === 'in'
              ? { whole: Number(i.qty) || 0, loose: 0 }
              : splitQtyParts(i.qty, m);
          return {
            material_id: i.material_id,
            qty: itemQuantity({ qty_whole: parts.whole, qty_sub: parts.loose }, m),
            qty_whole: parts.whole, qty_sub: parts.loose, price: entryPrice,
            price_basis: key === 'in' ? (i.price_basis || 'pack') : '',
            cut_width: i.cut_width || 0, remark: i.remark || ''
          };
        }
        return {
          material_id: i.material_id, qty: i.qty, price: entryPrice,
          cut_width: i.cut_width || 0, remark: i.remark || ''
        };
      })
    } : {
      doc_date: todayStr(), partner_id: '', warehouse_id: Draft.warehouses[0]?.id || '',
      contract_sn: '', salesperson_id: App.user.id, invoice_status: 0,
      carrier: '', receiver: '', receiver_phone: '', receiver_addr: '', remark: '',
      source: '', source_text: '', tax_mode: 'incl', tax_rate: 13,
      items: []
    };

    await refreshDocMaterialStock(Draft.data.warehouse_id);
    renderDocForm(key);
  } catch (e) { toast(e.message, 'err'); }
}

function renderDocForm(key) {
  const conf = DOC_CONF[key];
  const d = Draft.data;
  const isOut = key === 'out' || key === 'sret';
  // 入库单的单价就是采购价，不显示成本与毛利
  const showCost = can('cost.view') && key !== 'in' && key !== 'pret';
  // 只有本单包含胶带母卷（sub_unit='mm'）时才显示分切宽度列
  const showCutCol = (key === 'out') && d.items.some(it => {
    const m = Draft.materials.find(x => x.id === Number(it.material_id));
    return m && m.type === 'master' && m.sub_unit === 'mm';
  });
  // 明细表列数：编号、品牌、物料、规格型号、数量、单价、金额、删除 8 列打底，
  // 分切宽度 1 列、成本 2 列按需加。空状态行和「添加物料」行的 colspan 必须跟着变。
  const colCount = 8 + (showCutCol ? 1 : 0) + (showCost ? 2 : 0);
  // 含税口径：老系统开单前先选含税/不含税再填税率，单面金额跟填的口径一致
  const taxMode = d.tax_mode === 'incl' ? 'incl' : 'excl';
  const taxRate = Number(d.tax_rate) || 0;
  const taxWord = taxMode === 'incl' ? '含税' : '不含税';

  const itemRows = d.items.map((it, i) => {
    const m = Draft.materials.find(x => x.id === Number(it.material_id)) || {};
    const isMaster = m.type === 'master';
    const isRollMaster = isMaster && m.sub_unit === 'mm';    // 胶带母卷
    const isPackSplit = isSplitPack(m);
    const amount = itemAmount(m, it, key);
    const costPrice = computeCostPrice(m, it, key);
    const costAmount = costPrice * itemQuantity(it, m);
    const needCut = isRollMaster && (key === 'out' || key === 'pret');
    const avail = stockOf(m);
    // 胶带母卷可录分切卷数；整进零出通过零单位数量录入精度，其余整进整出必须整数。
    const allowInboundFraction = key === 'in' && !isMaster;
    const qtyStep = allowInboundFraction ? 0.001 : isMaster ? 0.1 : 1;
    const qtyDec = allowInboundFraction || isMaster ? 3 : 0;
    const wholeQtyStep = key === 'in' ? 0.001 : 1;
    const wholeQtyDecimals = key === 'in' ? 3 : 0;
    const smallStep = m.sub_unit === '米' ? 0.1 : 1;
    const smallDecimals = m.sub_unit === '米' ? 1 : 0;
    const modelAndSpec = materialModelSpec(m);
    const measureHint = isPackSplit
      ? `换算：1 ${m.unit} = ${qty(m.base_width)} ${m.sub_unit}`
      : isRollMaster ? `母卷宽度：${qty(m.base_width)} mm` : '';
    const priceLabel = itemPriceLabel(m, it, key);
    // 单价提示只放在输入框内的 placeholder 里，不占额外高度，免得把输入框顶偏
    const pHint = priceHintText(it, key);
    const pTitle = pHint ? `${priceLabel}；提示：${pHint}，请手动填写` : priceLabel;
    const priceSuffix = isPackSplit ? priceLabel.split('/').slice(1).join('/') || m.unit : '';
    return `<tr data-row="${i}">
      <td class="code-cell" style="width:96px">${m.id ? `<span class="clip mono" style="max-width:86px" title="${esc(m.code)}">${esc(m.code)}</span>` : '<span class="hint">—</span>'}</td>
      <td class="brand-cell" style="width:76px">${m.id && m.brand ? `<span class="clip" style="max-width:66px" title="${esc(m.brand)}">${esc(m.brand)}</span>` : '<span class="hint">—</span>'}</td>
      <td style="min-width:170px">
        <button class="pick-cell" onclick="pickMaterial(${i},'${key}')">
          ${m.id ? `<span class="cell-pick"><b title="${esc(m.name)}">${esc(m.name)}</b>${measureHint ? `<small class="hint">${esc(measureHint)}</small>` : ''}</span>` : '<span class="hint">点击选择物料</span>'}
        </button>
        ${m.id && isOut ? `<div class="hint" style="margin-top:3px">本仓现存 ${esc(avail)}</div>` : ''}
        ${m.id && key === 'in' && can('price.view') ? `<button class="btn sm" style="margin-top:3px" onclick="openMaterialCompare(${m.id})">比价</button>` : ''}
      </td>
      <td class="spec-cell" style="width:150px">${m.id && modelAndSpec ? `<span class="clip" style="max-width:136px" title="${modelAndSpec}">${modelAndSpec}</span>` : '<span class="hint">—</span>'}</td>
      ${showCutCol ? (needCut
        ? `<td style="width:104px"><div style="display:flex;align-items:center;gap:5px"><input class="num" type="number" min="0" step="1" placeholder="宽度" value="${it.cut_width || ''}" style="min-width:56px"
            oninput="onlyPositive(this,0);setItem(${i},'cut_width',this.value,'${key}')" onblur="normalizeNum(this)" title="分切宽度，留空或 0 表示整${esc(m.unit || '卷')}出库"><span class="hint">mm</span></div></td>`
        : '<td style="width:104px" class="hint">—</td>') : ''}
      ${isPackSplit ? `<td style="min-width:210px"><div class="qty-split">
        <label class="qty-split-item" title="整${esc(m.unit)}数，按${esc(m.unit)}计"><input class="num" type="number" min="0" step="${wholeQtyStep}" value="${it.qty_whole ?? ''}" placeholder="整数量"
          oninput="onlyPositive(this,${wholeQtyDecimals});setItem(${i},'qty_whole',this.value,'${key}')" onblur="normalizeNum(this)"><span>${esc(m.unit)}</span></label>
        <label class="qty-split-item" title="拆零数量，按${esc(m.sub_unit)}计"><input class="num" type="number" min="0" step="${smallStep}" value="${it.qty_sub ?? ''}" placeholder="拆零数量"
          oninput="onlyPositive(this,${smallDecimals});setItem(${i},'qty_sub',this.value,'${key}')" onblur="normalizeNum(this)"><span>${esc(m.sub_unit)}</span></label>
        </div><div class="hint cell-qty-total">合计 ${qty(itemQuantity(it, m))} ${esc(m.sub_unit)}</div></td>`
        : `<td style="width:96px"><div class="qty-box"><input class="num" type="number" min="0" step="${qtyStep}" value="${it.qty || ''}"
          oninput="onlyPositive(this,${qtyDec});setItem(${i},'qty',this.value,'${key}')" onblur="normalizeNum(this)"><span class="qty-unit">${esc(m.unit || '')}</span></div></td>`}
      <td style="width:140px"><div class="cell-price-row">
        <input class="num ${it._priceWarn ? 'warn' : ''}${key === 'in' && can('price.view') ? ' cell-best' : ''}" type="number" min="0" step="0.01"
          value="${it.price ?? ''}" data-mid="${key === 'in' ? (m.id || '') : ''}"
          placeholder="${esc(pHint)}" title="${esc(pTitle)}"
          oninput="onlyPositive(this,2);setItem(${i},'price',this.value,'${key}')" onblur="normalizeNum(this)">
        ${priceSuffix ? `<span class="hint cell-price-unit">元/${esc(priceSuffix)}</span>` : ''}
      </div></td>
      <td class="r num cell-amount" style="width:100px">${money(amount)}</td>
      ${showCost ? `<td class="r num cell-cost-price" style="width:96px;color:var(--muted)">${formatCostWithUnit(costPrice, m)}</td>
      <td class="r num cell-cost-amount" style="width:96px;color:var(--muted)">${formatCost(costAmount)}</td>` : ''}
      <td style="width:40px"><button class="btn sm danger" onclick="removeItem(${i},'${key}')">×</button></td>
    </tr>`;
  }).join('');

  const totals = docTotals(key);
  const profit = totals.net - totals.cost;

  // 客户、供应商动辄上千条，原生下拉滚着找太慢：换成可搜索的组合框，
  // 点开展开全部，打字按名称/联系人/电话筛，选中仍只往 Draft 里写 partner_id。
  ssRegister('doc-partner', Draft.partners.map(p => ({
    id: p.id, label: p.name, sub: p.contact || p.phone || ''
  })), id => { Draft.data.partner_id = id; }, { word: conf.partnerLabel });

  const body = `
    <div class="form-grid" style="margin-bottom:18px">
      <div class="field"><label>${conf.title}日期 *</label>
        <input class="inp" type="date" value="${d.doc_date}" onchange="Draft.data.doc_date=this.value"></div>
      <div class="field"><label>${conf.partnerLabel} *</label>
        ${ssHtml('doc-partner', {
          value: d.partner_id,
          placeholder: `点击选择，或输入${conf.partnerLabel}名称搜索`
        })}</div>
      <div class="field"><label>仓库 *</label>
        <select class="inp" onchange="changeDocWarehouse(this.value,'${key}')">
          ${Draft.warehouses.map(w => `<option value="${w.id}" ${Number(d.warehouse_id) === w.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}
        </select></div>
      <div class="field"><label>合同号</label>
        <input class="inp" value="${esc(d.contract_sn)}" oninput="Draft.data.contract_sn=this.value"></div>
      <div class="field"><label>计价方式 *</label>
        <select class="inp" onchange="changeDocTaxMode(this.value,'${key}')">
          <option value="incl" ${taxMode === 'incl' ? 'selected' : ''}>含税（按含税价填写）</option>
          <option value="excl" ${taxMode === 'excl' ? 'selected' : ''}>不含税（按不含税价填写）</option>
        </select></div>
      <div class="field"><label>税率 %</label>
        <input class="inp num" type="number" min="0" max="100" step="0.01" value="${taxRate}"
          oninput="onlyPositive(this,2);changeDocTaxRate(this.value,'${key}')" onblur="normalizeNum(this)"></div>
      ${key === 'out' ? `<div class="field"><label>客户来源</label>
        <select class="inp" onchange="changeDocSource(this.value,'${key}')">
          <option value="">未填写</option>
          ${DOC_SOURCES.map(s => `<option value="${s}" ${d.source === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
        ${d.source === '手动填写' ? `<input class="inp" style="margin-top:6px" placeholder="填写实际来源，如 展会 / 老客户介绍"
          value="${esc(d.source_text || '')}" oninput="Draft.data.source_text=this.value">` : ''}
      </div>` : ''}
      ${conf.needSales && key === 'out' ? `<div class="field"><label>开票状态</label>
        <select class="inp" onchange="Draft.data.invoice_status=Number(this.value)">
          <option value="0" ${d.invoice_status === 0 ? 'selected' : ''}>未开票</option>
          <option value="1" ${d.invoice_status === 1 ? 'selected' : ''}>已开票</option>
          <option value="2" ${d.invoice_status === 2 ? 'selected' : ''}>随货开票</option>
        </select></div>` : ''}
      ${isOut ? `<div class="form-sep">收货信息</div>
      <div class="field"><label>承运人</label><input class="inp" value="${esc(d.carrier)}" placeholder="如 京东快递 / 客户自提" oninput="Draft.data.carrier=this.value"></div>
      <div class="field"><label>收货人</label><input class="inp" value="${esc(d.receiver)}" oninput="Draft.data.receiver=this.value"></div>
      <div class="field"><label>收货电话</label><input class="inp" value="${esc(d.receiver_phone)}"
        placeholder="手机或固话" oninput="onlyPhone(this);Draft.data.receiver_phone=this.value"></div>
      <div class="field"><label>收货地址</label><input class="inp" value="${esc(d.receiver_addr)}" oninput="Draft.data.receiver_addr=this.value"></div>` : ''}
    </div>

    <div class="sec">明细</div>
    <table class="items">
      <thead><tr>
        <th style="width:96px">编号</th>
        <th style="width:76px">品牌</th>
        <th>物料</th>
        <th style="width:150px">规格型号</th>
        ${showCutCol ? '<th class="r">分切宽度</th>' : ''}
        <th class="r qty-th">数量</th>
        <th class="r">${taxWord}单价</th>
        <th class="r">${taxWord}金额</th>
        ${showCost ? '<th class="r">成本单价</th><th class="r">成本金额</th>' : ''}
        <th></th>
      </tr></thead>
      <tbody>
        ${itemRows || `<tr><td colspan="${colCount}" class="empty" style="padding:26px">还没有明细，点下面的按钮添加</td></tr>`}
        <tr><td colspan="${colCount}" style="padding:8px 6px">
          <button class="btn sm" onclick="addItem('${key}')">＋ 添加物料</button>
          <span class="hint" style="margin-left:10px">
            ${key === 'out' ? '母卷填分切宽度，留空或填 0 表示整卷出库' : ''}
            ${key === 'pret' ? '退回供应商的母卷按整卷计算' : ''}
          </span>
        </td></tr>
      </tbody>
    </table>

    <div class="totals-area" style="display:flex;justify-content:flex-end;align-items:flex-end;gap:28px;padding:14px 4px 2px;border-top:1px solid var(--line-2);margin-top:8px">
      ${showCost ? `<div style="text-align:right"><div class="hint">成本合计（不含税）</div><b class="num tot-cost">${money(totals.cost)}</b></div>
      <div style="text-align:right"><div class="hint">毛利（不含税）</div><b class="num tot-profit" style="color:${profit >= 0 ? 'var(--brand)' : 'var(--rust)'}">${money(profit)}</b></div>` : ''}
      <div style="text-align:right"><div class="hint">不含税合计</div><b class="num tot-net" style="font-size:${taxMode === 'excl' && taxRate > 0 ? '17px' : '14px'}">${money(totals.net)}</b></div>
      <div style="text-align:right"><div class="hint tot-tax-label">税额（${taxRate}%）</div><b class="num tot-tax" style="color:var(--muted)">${money(totals.tax)}</b></div>
      <div style="text-align:right"><div class="hint">含税合计</div><b class="num tot-incl" style="font-size:${taxMode === 'incl' && taxRate > 0 ? '17px' : '14px'}">${money(totals.incl)}</b></div>
    </div>

    <div class="field" style="margin-top:16px"><label>备注</label>
      <textarea class="inp" rows="2" placeholder="如 送货要求、随货单据、特殊约定"
        oninput="Draft.data.remark=this.value">${esc(d.remark)}</textarea></div>
  `;

  const dlgTitle = (Draft.editing ? '编辑' : '新建') + conf.title;
  const dlgFoot = `<button class="btn" onclick="closeDialog()">取消</button>
      <button class="btn" onclick="saveDoc('${key}',false)">存为草稿</button>
      <button class="btn primary" onclick="saveDoc('${key}',true)">提交审批</button>`;
  // 表单已经开着时（加行、删行、选完物料、改仓库重算）只换正文，不重建整层。
  // 重建会重播入场动画，点一次物料选完回来就「闪一下」。
  if (!refreshDialogBody('#modal-root .dialog.doc-form', body)) {
    openDialog({ title: dlgTitle, size: 'lg', body, footer: dlgFoot, cls: 'doc-form' });
  }
  if (key === 'in') refreshInboundCompare();
}

/** 客户来源切换：选「手动填写」时展开输入框 */
function changeDocSource(value, key) {
  Draft.data.source = value;
  if (value !== '手动填写') Draft.data.source_text = '';
  renderDocForm(key);
}

/** 入库单比价：把每个物料的最低价供应商提示到单价框内（placeholder），不额外占行高 */
async function refreshInboundCompare() {
  const ids = [...new Set(Draft.data.items.map(i => Number(i.material_id)).filter(Boolean))];
  if (!ids.length) return;
  try {
    const d = await api('/supplier-prices/compare?material_ids=' + ids.join(','));
    document.querySelectorAll('input.cell-best').forEach(el => {
      const best = d.map[Number(el.dataset.mid)];
      if (best) {
        el.placeholder = `最低 ¥${money(best.price)}`;
        el.title = `供应商最低价 ¥${money(best.price)} · ${best.supplier_name}`;
      } else {
        el.placeholder = '未维护供应商价格';
      }
    });
  } catch { /* 没有价格权限或接口失败时静默 */ }
}

/** 物料可用库存的可读文本 */
function stockOf(m) {
  if (!m || !m.id) return '—';
  // 胶带母卷（按 mm 分切）
  if (m.type === 'master' && m.sub_unit === 'mm') {
    return `${m.roll_count || 0} ${m.unit || '卷'} / ${qty(m.open_width || 0)}mm`;
  }
  // 箱装母卷（按卷零售）
  if (m.type === 'master' && m.sub_unit && m.sub_unit !== 'mm') {
    let text = `${qty(m.stock_qty || 0)} ${m.unit}`;
    if (m.sub_qty > 0) text += ` + ${m.sub_qty} ${m.sub_unit}`;
    return text;
  }
  // 普通物料
  return `${qty(m.stock_qty || 0)} ${m.unit || ''}`;
}

async function refreshDocMaterialStock(warehouseId) {
  if (!warehouseId) return;
  const res = await api(`/materials?all=1&warehouse_id=${encodeURIComponent(warehouseId)}`);
  if (Number(Draft.data?.warehouse_id) === Number(warehouseId)) Draft.materials = res.list;
}

async function changeDocWarehouse(warehouseId, key) {
  Draft.data.warehouse_id = Number(warehouseId);
  try {
    await refreshDocMaterialStock(Draft.data.warehouse_id);
    renderDocForm(key);
  } catch (e) { toast(`读取所选仓库库存失败：${e.message}`, 'err'); }
}

function isSplitPack(m) {
  const type = m?.type || m?.material_type;
  return !!(m && type === 'master' && m.sub_unit && m.sub_unit !== 'mm');
}

function formatCost(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? money(n) : '—';
}

function formatCostWithUnit(value, m) {
  const formatted = formatCost(value);
  const unit = isSplitPack({ type: m?.type || m?.material_type, sub_unit: m?.sub_unit }) ? m.sub_unit : m?.unit;
  return formatted === '—' || !unit ? formatted : `${formatted} / ${esc(unit)}`;
}

function materialMeasureHint(m) {
  const type = m?.material_type || m?.type;
  if (type !== 'master') return '';
  if (m.sub_unit === 'mm') return `母卷宽度：${qty(m.base_width)} mm`;
  return m.sub_unit ? `换算：1 ${m.unit} = ${qty(m.base_width)} ${m.sub_unit}` : '';
}

function materialModelSpec(m) {
  if (!m) return '';
  const edited = m.model_edited ?? m.material_model_edited ?? 1;
  const model = edited ? (m.model || m.material_model || '') : (m.spec || m.material_spec || '');
  const spec = edited ? (m.spec || m.material_spec || '') : '';
  return [model, spec].filter(Boolean).map(esc).join(' · ');
}

/** 单据统一按零单位计算整进零出数量。 */
function itemQuantity(it, m) {
  if (isSplitPack(m) && (it.qty_whole !== undefined || it.qty_sub !== undefined)) {
    return (Number(it.qty_whole) || 0) * (Number(m.base_width) || 1) + (Number(it.qty_sub) || 0);
  }
  return Number(it.qty) || 0;
}

/* ---------- 含税 / 不含税 ---------- */
/** 单据当前的录入口径：含税单按含税价填，单面就显示含税金额 */
function docTaxMode() { return Draft.data && Draft.data.tax_mode === 'incl' ? 'incl' : 'excl'; }
function docTaxRate() { return Number(Draft.data && Draft.data.tax_rate) || 0; }
function taxFactor(rate) { return 1 + (Number(rate) || 0) / 100; }

/** 把录入金额拆成 不含税 / 税额 / 含税 三份。
 *  含税录入时用「含税 - 不含税」定义税额，保证两者相加正好等于客户看到的数。 */
function splitTax(amount, mode, rate) {
  const amt = Math.round((Number(amount) || 0) * 100) / 100;
  if (mode === 'incl' && rate > 0) {
    const net = Math.round(amt / taxFactor(rate) * 100) / 100;
    return { net, tax: Math.round((amt - net) * 100) / 100, incl: amt };
  }
  const tax = Math.round(amt * (Number(rate) || 0) / 100 * 100) / 100;
  return { net: amt, tax, incl: Math.round((amt + tax) * 100) / 100 };
}

function itemAmount(m, it, key) {
  const quantity = itemQuantity(it, m);
  if (isSplitPack(m) && (key === 'in' || key === 'pret')) {
    if ((key === 'in' && (it.price_basis ? it.price_basis === 'sub' : Number(it.qty_sub) > 0))
        || (key === 'pret' && it.price_basis === 'sub')) {
      return quantity * (Number(it.price) || 0);
    }
    return (quantity / (Number(m.base_width) || 1)) * (Number(it.price) || 0);
  }
  return quantity * (Number(it.price) || 0);
}

function itemPriceLabel(m, it, key) {
  const tax = docTaxMode() === 'incl' ? '含税' : '不含税';
  if (!isSplitPack(m)) return `${tax}${key === 'in' || key === 'pret' ? '进货单价' : '销售单价'}`;
  if (key === 'in') {
    const perSubUnit = it.price_basis ? it.price_basis === 'sub' : Number(it.qty_sub) > 0;
    return `${tax}采购单价/${perSubUnit ? m.sub_unit : m.unit}`;
  }
  if (key === 'pret') return `${tax}采购单价/${it.price_basis === 'sub' ? m.sub_unit : m.unit}`;
  return `${tax}销售单价/${m.sub_unit}`;
}

function splitQtyParts(total, m) {
  const perPack = Number(m.base_width) || 1;
  const whole = Math.floor((Number(total || 0) + 1e-8) / perPack);
  const scale = m.sub_unit === '米' ? 10 : 1000;
  const loose = Math.round(((Number(total || 0) - whole * perPack) + 1e-8) * scale) / scale;
  return { whole, loose };
}

function formatItemQuantity(it, key) {
  const m = {
    type: it.material_type,
    sub_unit: it.sub_unit,
    base_width: it.base_width,
    unit: it.unit
  };
  if (!isSplitPack(m)) return `${qty(it.qty)} ${esc(it.unit || '')}`;
  let parts;
  if (it.qty_whole != null || it.qty_sub != null) {
    parts = { whole: Number(it.qty_whole) || 0, loose: Number(it.qty_sub) || 0 };
  } else if (key === 'in') {
    // 升级前入库单 qty 记录整单位数量。
    return `${qty(it.qty)} ${esc(it.unit)}`;
  } else {
    parts = splitQtyParts(it.qty, m);
  }
  return `${qty(parts.whole)} ${esc(it.unit)} + ${qty(parts.loose)} ${esc(it.sub_unit)}`;
}

/**
 * A4 打印用的数量：表格里「单位」单独占一列，普通物料只写数字避免重复；
 * 整进零出的物料仍保留「1 卷 + 50 米」，否则看不出零头
 */
function printItemQuantity(it, key) {
  const m = { type: it.material_type, sub_unit: it.sub_unit, base_width: it.base_width, unit: it.unit };
  if (!isSplitPack(m)) return qty(it.qty);
  return formatItemQuantity(it, key);
}

function formatItemPrice(it, key) {  const isPurchase = key === 'in' || key === 'pret';
  const isPackSplit = isSplitPack({ type: it.material_type, sub_unit: it.sub_unit });
  const unit = isPackSplit
    ? ((key === 'in' || key === 'pret') && it.price_basis === 'sub'
      ? it.sub_unit
      : isPurchase ? it.unit : it.sub_unit)
    : it.unit;
  return `${money(it.price)} / ${esc(unit || '')}`;
}

function returnAmount(it, key, quantity) {
  const q = Number(quantity) || 0;
  if (key === 'pret' && isSplitPack(it)) {
    return it.price_basis === 'sub'
      ? q * (Number(it.price) || 0)
      : q / (Number(it.base_width) || 1) * (Number(it.price) || 0);
  }
  return q * (Number(it.price) || 0);
}

function computeCostPrice(m, it, key) {
  if (!m || !m.id) return 0;
  if (m.type === 'master' && key === 'out' && Number(it.cut_width) > 0) {
    const share = Number(it.cut_width) / (m.base_width || 1200);
    return (Number(m.cost) || 0) * share + (Number(m.cut_fee) || 0);
  }
  if (isSplitPack(m)) return Number(m.cost) || 0;
  return Number(m.cost) || 0;
}

function setItem(i, field, val, key) {
  const it = Draft.data.items[i];
  it[field] = Number(val);
  if (field === 'price') it._priceWarn = false;

  // 只更新当前行的金额和成本,不重建整个表单(避免焦点跳转)
  const m = Draft.materials.find(x => x.id === Number(it.material_id)) || {};
  if (key === 'in' && isSplitPack(m) && (field === 'qty_whole' || field === 'qty_sub')) {
    it.price_basis = Number(it.qty_sub) > 0 ? 'sub' : 'pack';
  }
  const quantity = itemQuantity(it, m);
  if (isSplitPack(m)) it.qty = quantity;
  const amount = itemAmount(m, it, key);
  const costPrice = computeCostPrice(m, it, key);
  const costAmount = costPrice * quantity;
  const showCost = can('cost.view');

  // 用 data-row 属性精确定位当前行,避免 nth-child 在行数变化时出错
  const row = document.querySelector(`.items tbody tr[data-row="${i}"]`);
  if (row) {
    const amountCell = row.querySelector('.cell-amount');
    const qtyTotalCell = row.querySelector('.cell-qty-total');
    const costPriceCell = row.querySelector('.cell-cost-price');
    const costAmountCell = row.querySelector('.cell-cost-amount');
    const priceInput = row.querySelector('input[title]');
    const priceUnitHint = row.querySelector('.cell-price-unit');
    const priceLabel = itemPriceLabel(m, it, key);
    if (amountCell) amountCell.textContent = money(amount);
    if (qtyTotalCell) qtyTotalCell.textContent = `合计 ${qty(quantity)} ${m.sub_unit}`;
    if (priceInput) priceInput.title = priceLabel;
    if (priceUnitHint) priceUnitHint.textContent = priceLabel;
    if (showCost && costPriceCell) costPriceCell.textContent = formatCostWithUnit(costPrice, m);
    if (showCost && costAmountCell) costAmountCell.textContent = formatCost(costAmount);
  }

  // 更新底部合计
  updateTotals(key);
}

/** 汇总：不含税合计 / 税额 / 含税合计 三个口径一次算清，成本与毛利固定按不含税 */
function docTotals(key) {
  const mode = docTaxMode();
  const rate = docTaxRate();
  const t = { net: 0, tax: 0, incl: 0, cost: 0 };
  for (const it of Draft.data.items) {
    const m = Draft.materials.find(x => x.id === Number(it.material_id)) || {};
    const s = splitTax(itemAmount(m, it, key), mode, rate);
    t.net += s.net; t.tax += s.tax; t.incl += s.incl;
    t.cost += computeCostPrice(m, it, key) * itemQuantity(it, m);
  }
  const r2 = v => Math.round(v * 100) / 100;
  return { net: r2(t.net), tax: r2(t.tax), incl: r2(t.incl), cost: r2(t.cost) };
}

/** 切换含税/不含税：单价跟着换算，价税合计保持不变。
 *  例：含税 113 切到不含税显示 100，客户要付的钱一分不变，只是换个看法。 */
function changeDocTaxMode(value, key) {
  const from = docTaxMode();
  const to = value === 'incl' ? 'incl' : 'excl';
  const rate = docTaxRate();
  if (from !== to && rate > 0) {
    const f = taxFactor(rate);
    for (const it of Draft.data.items) {
      const p = Number(it.price);
      if (!p) continue;
      it.price = Math.round((from === 'incl' ? p / f : p * f) * 100) / 100;
    }
  }
  Draft.data.tax_mode = to;
  renderDocForm(key);
}

function changeDocTaxRate(value, key) {
  Draft.data.tax_rate = Number(value) || 0;
  updateTotals(key);
}

function updateTotals(key) {
  const totals = docTotals(key);
  const profit = totals.net - totals.cost;
  const showCost = can('cost.view') && key !== 'in' && key !== 'pret';
  const mode = docTaxMode();
  const rate = docTaxRate();

  const sumArea = document.querySelector('.totals-area');
  if (!sumArea) return;

  const set = (sel, text) => {
    const el = sumArea.querySelector(sel);
    if (el) el.textContent = text;
  };
  if (showCost) {
    set('.tot-cost', money(totals.cost));
    set('.tot-profit', money(profit));
    const profitEl = sumArea.querySelector('.tot-profit');
    if (profitEl) profitEl.style.color = profit >= 0 ? 'var(--brand)' : 'var(--rust)';
  }
  set('.tot-net', money(totals.net));
  set('.tot-tax', money(totals.tax));
  set('.tot-incl', money(totals.incl));
  set('.tot-tax-label', `税额（${rate}%）`);
  // 当前口径的那一列放大，一眼看出单面主金额是含税还是不含税
  const netEl = sumArea.querySelector('.tot-net');
  const inclEl = sumArea.querySelector('.tot-incl');
  if (netEl) netEl.style.fontSize = mode === 'excl' && rate > 0 ? '17px' : '14px';
  if (inclEl) inclEl.style.fontSize = mode === 'incl' && rate > 0 ? '17px' : '14px';
}


function addItem(key) {
  // 上一行如果还没选物料就再点一次「添加物料」，先把那行空的撤掉，免得堆出空行
  const last = Draft.data.items[Draft.data.items.length - 1];
  if (last && !last.material_id) Draft.data.items.pop();
  const newIndex = Draft.data.items.length;
  Draft.data.items.push({ material_id: '', qty: 1, price: '', cut_width: 0, remark: '', price_hint: null });
  renderDocForm(key);
  // 直接弹出物料选择器
  setTimeout(() => pickMaterial(newIndex, key), 50);
}

function removeItem(i, key) {
  Draft.data.items.splice(i, 1);
  renderDocForm(key);
}

/* 物料选择器 */
function pickMaterial(index, key, forCheck) {
  const list = Draft.materials;
  Draft._pickIndex = index;
  openDialog({
    title: '选择物料',
    body: `
      <input class="inp" id="pk-kw" placeholder="输入名称、编号、规格、品牌或扫描条码" style="margin-bottom:12px"
        oninput="filterMaterialPicker('${key}',${index})">
      <div class="tw" style="max-height:50vh">
        <table><thead><tr><th>编号</th><th>品牌</th><th>名称</th><th>型号规格</th><th>类型</th><th class="r">所选仓库存</th><th class="r">参考价</th><th></th></tr></thead>
        <tbody id="pk-body">${materialRows(list, '', key, index)}</tbody></table>
      </div>`,
    size: 'lg',
    stack: true,          // 叠在开单表单上面：不销毁表单，关掉就回到原来的填写状态，不闪
    footer: `<button class="btn" onclick="closeMaterialPicker('${key}')">关闭</button>`,
    onMount: root => {
      const closeButton = root.querySelector('.dlg-head .x');
      if (closeButton) closeButton.onclick = () => closeMaterialPicker(key);
    }
  });
  setTimeout(() => document.getElementById('pk-kw')?.focus(), 60);
}

/** 关掉物料选择器：只收这一层。从「添加物料」进来的行如果没选物料，就把这行撤掉，不留空行 */
function closeMaterialPicker(key) {
  closeDialog();
  const i = Draft._pickIndex;
  Draft._pickIndex = null;
  const it = i == null ? null : Draft.data.items[i];
  if (it && !it.material_id) {
    Draft.data.items.splice(i, 1);
    renderDocForm(key);
  }
}

function materialRows(list, kw, key, index) {
  const k = kw.toLowerCase();
  const filtered = list.filter(m => !k || [m.name, m.code, m.model, m.spec, m.brand, m.barcode].join(' ').toLowerCase().includes(k));
  if (!filtered.length) return `<tr><td colspan="8" class="empty">没有匹配的物料</td></tr>`;
  return filtered.map(m => {
    // 三种口径分开：胶带母卷看卷数/宽度，箱装小卷看箱+散卷，普通物料看数量
    const stock = stockOf(m);
    const modelAndSpec = materialModelSpec(m);
    const measureHint = materialMeasureHint(m);
    const refPrice = m.cost ? (Number(m.cost) * 1.3).toFixed(2) : '';
    return `<tr onclick="applyMaterial(${index},${m.id},'${key}')" style="cursor:pointer">
      <td class="mono">${esc(m.code)}</td>
      <td>${esc(m.brand || '')}</td>
      <td>${esc(m.name)}</td>
      <td>${modelAndSpec}${measureHint ? `<br><small class="hint">${esc(measureHint)}</small>` : ''}</td>
      <td>${esc(m.typeName || '')}</td>
      <td class="r num">${esc(stock)}</td>
      <td class="r num" style="color:var(--faint)">${refPrice}</td>
      <td><button class="btn sm primary">选择</button></td>
    </tr>`;
  }).join('');
}

function filterMaterialPicker(key, index) {
  const kw = document.getElementById('pk-kw').value;
  document.getElementById('pk-body').innerHTML = materialRows(Draft.materials, kw, key, index);
}

async function applyMaterial(index, materialId, key) {
  const m = Draft.materials.find(x => x.id === materialId);
  const it = Draft.data.items[index];
  if (!m || !it) return;
  const changedMaterial = Number(it.material_id) !== Number(materialId);
  if (changedMaterial) {
    delete it.qty_whole;
    delete it.qty_sub;
    delete it.price_basis;
    it.qty = 1;
    it.price = '';            // 换物料后单价清空，必须本人手填
    it.price_hint = null;
  }
  it.material_id = materialId;
  if (isSplitPack(m) && it.qty_whole === undefined && it.qty_sub === undefined) {
    // 默认不预填整箱/整卷；只输入拆分数量时应只按零散货计数。
    it.qty_whole = '';
    it.qty_sub = '';
    it.qty = 0;
  }
  closeDialog();
  Draft._pickIndex = null;
  // 出库单给一条「上次成交价」提示，只显示在输入框下方，不往框里填值
  if (key === 'out' && changedMaterial) {
    try {
      const h = await api(`/docs/price-hint?type=OUT&material_id=${materialId}`);
      if (Number(h.price) > 0) it.price_hint = { price: Number(h.price), source: h.source || '' };
    } catch (e) { /* 提示拿不到不影响开单 */ }
  }
  renderDocForm(key);
}

/** 单价输入框内的灰色占位提示：只提示，不填值 */
function priceHintText(it, key) {
  if (key !== 'out') return '';
  const h = it.price_hint;
  if (!h) return it.material_id ? '无历史单价' : '';
  if (!(Number(h.price) > 0)) return '无历史单价';
  return `${h.source} ¥${money(h.price)}`;
}

async function saveDoc(key, submit) {
  const conf = DOC_CONF[key];
  const d = Draft.data;
  // 手输客户全名后直接点保存：点按钮时输入框才失焦，别让人卡在「请选择客户」上
  const pBox = document.querySelector(`.ss[data-key="doc-partner"]`);
  if (pBox) ssResolve(pBox);
  if (!d.partner_id) return toast('请选择' + conf.partnerLabel, 'err');
  if (!d.warehouse_id) return toast('请选择仓库', 'err');
  if (!d.items.length) return toast('至少添加一行明细', 'err');

  // 同一物料可能分成多行，先按物料合并本单需求，库存校验用合并后的量。
  // 数量为 0 的行不占库存，跳过，也不计入「N 行合计」的行数。
  const docNeed = new Map();
  for (const it of d.items) {
    if (!it.material_id) continue;
    const m = Draft.materials.find(x => x.id === Number(it.material_id)) || {};
    const q = itemQuantity(it, m);
    if (q <= 0) continue;
    const key = Number(it.material_id);
    let agg = docNeed.get(key);
    if (!agg) {
      agg = { rows: 0, qty: 0, cutWidth: 0, wholeQty: 0 };
      docNeed.set(key, agg);
    }
    const cw = Number(it.cut_width) || 0;
    agg.rows += 1;
    agg.qty += q;
    if (cw > 0) agg.cutWidth += cw * q;
    else agg.wholeQty += q;
  }
  const checkedMaterials = new Set();

  // 逐行校验：物料、数量、单价必填；整数限制；库存是否够
  for (let i = 0; i < d.items.length; i++) {
    const it = d.items[i];
    const no = i + 1;
    if (!it.material_id) return toast(`第 ${no} 行还没选物料`, 'err');
    const m = Draft.materials.find(x => x.id === Number(it.material_id)) || {};
    const q = itemQuantity(it, m);
    if (q <= 0) return toast(`第 ${no} 行「${m.name || ''}」数量必须大于 0`, 'err');
    if (isSplitPack(m)) {
      const whole = Number(it.qty_whole) || 0;
      const loose = Number(it.qty_sub) || 0;
      const step = m.sub_unit === '米' ? 0.1 : 1;
      if (whole < 0 || (key !== 'in' && !Number.isInteger(whole))) return toast(`「${m.name}」整单位数量必须是整数`, 'err');
      if (loose < 0 || Math.abs(loose / step - Math.round(loose / step)) > 1e-6) {
        return toast(`「${m.name}」${m.sub_unit}数量最小按 ${step} 递增`, 'err');
      }
    } else if (key !== 'in' && m.type !== 'master' && !Number.isInteger(q)) {
      return toast(`「${m.name}」为整进整出物料，数量必须是整数`, 'err');
    }
    if (m.type === 'master' && m.sub_unit === 'mm' && !Number.isInteger(q)) {
      return toast(`「${m.name}」整卷数或分切卷数必须是整数`, 'err');
    }
    if (!(Number(it.price) > 0)) {
      const hint = it.price_hint && Number(it.price_hint.price) > 0
        ? `（提示：${it.price_hint.source} ¥${money(it.price_hint.price)}）` : '';
      return toast(`第 ${no} 行「${m.name || ''}」单价必须手工填写${hint}`, 'err');
    }

    // 出库和采购退货要扣库存，提交前先核对（同一物料只报一次，用本单合计量）
    if ((key === 'out' || key === 'pret') && !checkedMaterials.has(Number(it.material_id))) {
      checkedMaterials.add(Number(it.material_id));
      const agg = docNeed.get(Number(it.material_id)) || { rows: 1, qty: q, cutWidth: 0, wholeQty: q };
      const rowNote = agg.rows > 1 ? `（本单 ${agg.rows} 行合计）` : '';

      // 胶带母卷（按 mm 分切）：比宽度或整卷数
      if (m.type === 'master' && m.sub_unit === 'mm') {
        const cw = Number(it.cut_width) || 0;
        if (cw > 0 && m.base_width && cw > m.base_width) {
          return toast(`「${m.name}」分切宽度 ${cw}mm 超过母卷宽度 ${m.base_width}mm`, 'err');
        }
        const wholeNeed = Math.round(agg.wholeQty);
        if (wholeNeed > (Number(m.roll_count) || 0)) {
          return toast(`「${m.name}」只有 ${m.roll_count || 0} ${m.unit || '卷'}，不够出 ${wholeNeed} ${m.unit || '卷'}${rowNote}`, 'err');
        }
        if (agg.cutWidth > 0) {
          // 本单先整卷出掉的部分不能再用来分切
          const availWidth = (Number(m.open_width) || 0) - wholeNeed * (Number(m.base_width) || 0);
          if (agg.cutWidth > availWidth + 1e-6) {
            return toast(`「${m.name}」可用宽度只有 ${qty(Math.max(0, availWidth))}mm，本单需要 ${qty(agg.cutWidth)}mm${rowNote}，库存不足`, 'err');
          }
        }
      }
      // 箱装小卷：数量按最小单位（卷）算，可用 = 箱数 × 每箱卷数 + 散卷
      else if (m.type === 'master' && m.sub_unit) {
        const perBox = Number(m.base_width) || 1;
        const availTotal = (Number(m.stock_qty) || 0) * perBox + (Number(m.sub_qty) || 0);
        if (agg.qty > availTotal + 1e-9) {
          return toast(`「${m.name}」可用 ${qty(m.stock_qty || 0)} ${m.unit || ''}`
            + ` + ${m.sub_qty || 0} ${m.sub_unit}（共 ${qty(availTotal)} ${m.sub_unit}），不够出 ${qty(agg.qty)} ${m.sub_unit}${rowNote}`, 'err');
        }
      }
      else if (agg.qty > (Number(m.stock_qty) || 0) + 1e-9) {
        return toast(`「${m.name}」库存只有 ${qty(m.stock_qty || 0)} ${m.unit || ''}，不够出 ${qty(agg.qty)}${rowNote}`, 'err');
      }
    }
  }

  if (submit && !can(conf.permNew) && !can(conf.permEdit)) return toast('没有提交权限', 'err');

  const payload = {
    doc_date: d.doc_date, partner_id: d.partner_id, warehouse_id: d.warehouse_id,
    contract_sn: d.contract_sn, salesperson_id: d.salesperson_id || App.user.id,
    invoice_status: d.invoice_status, carrier: d.carrier, receiver: d.receiver,
    receiver_phone: d.receiver_phone, receiver_addr: d.receiver_addr, remark: d.remark,
    // 含税/不含税是单据级设置，明细里的 price 就是按这个口径填的那个数
    tax_mode: d.tax_mode === 'incl' ? 'incl' : 'excl', tax_rate: Number(d.tax_rate) || 0,
    source: key === 'out' ? (d.source === '手动填写' ? (d.source_text || '手动填写') : (d.source || '')) : '',
    submit,
    items: d.items.map(i => {
      const m = Draft.materials.find(x => x.id === Number(i.material_id)) || {};
      return {
        material_id: i.material_id, qty: itemQuantity(i, m), price: i.price,
        ...(isSplitPack(m) ? {
          qty_whole: Number(i.qty_whole) || 0,
          qty_sub: Number(i.qty_sub) || 0,
          ...(key === 'in' ? { price_basis: i.price_basis || (Number(i.qty_sub) > 0 ? 'sub' : 'pack') } : {})
        } : {}),
        cut_width: i.cut_width || 0, remark: i.remark || ''
      };
    })
  };
  try {
    if (Draft.editing) {
      await api(`${conf.api}/${Draft.editing}`, 'PUT', payload);
    } else {
      await api(conf.api, 'POST', payload);
    }
    closeDialog();
    toast(submit ? '已提交，等待审核' : '已保存草稿', 'ok');
    loadDocList(key);
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------------- 单据详情 ---------------- */
/* ==================== 出库单 A4 打印 ==================== */
/** 出库单打印版式：抬头带公司 logo，表头每页重复、明细行不跨页断开 */
function outDocA4(d) {
  const co = d.company || {};
  const company = co.name || App.settings?.company_name || '河南万楼商贸有限公司';
  const addr = co.address || App.settings?.company_address || '';
  const tel = co.phone || App.settings?.company_phone || '';

  // 打印用单据实际录入口径的价和金额：含税单打含税价，跟客户手里的单子一致
  const printIncl = d.tax_mode === 'incl';
  const printPrice = it => (printIncl ? (Number(it.price_tax) || Number(it.price) || 0) : (Number(it.price) || 0));
  const printAmount = it => (printIncl
    ? (Number(it.amount) || 0) + (Number(it.amount_tax) || 0)
    : (Number(it.amount) || 0));
  const rows = d.items.map((it, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td>${esc(it.material_name)}${it.material_brand ? `<br><span style="font-size:8pt;color:#666">${esc(it.material_brand)}</span>` : ''}</td>
    <td class="mono">${esc(it.material_code || '')}</td>
    <td>${materialModelSpec(it)}</td>
    <td class="c">${esc(it.unit || '')}</td>
    <td class="r">${printItemQuantity(it, 'out')}</td>
    <td class="r">${money(printPrice(it))}</td>
    <td class="r">${money(printAmount(it))}</td>
    <td>${esc(it.remark || '')}</td>
  </tr>`).join('');

  // 收货信息优先用单据上填的，没填就退回客户档案里的
  const receiver = d.receiver || d.partner_contact || '';
  const rphone = d.receiver_phone || d.partner_phone || '';
  const raddr = d.receiver_addr || d.partner_address || '';

  return `
    <div class="head keep">
      <img src="${LOGO_SRC}" alt="">
      <div class="co">
        <b>${esc(company)}</b>
        <small>HENAN WANLOU TRADING CO., LTD.</small>
        <div class="addr">地址：${esc(addr)}${tel ? `　　电话：${esc(tel)}` : ''}</div>
      </div>
    </div>
    <h2 style="margin-top:8px">出 库 单</h2>
    <table class="parties">
      <tr>
        <td class="k">客户名称：</td><td class="line">${esc(d.partner_name || '')}</td>
        <td class="k">单据编号：</td><td class="line">${esc(d.sn)}</td>
      </tr>
      <tr>
        <td class="k">收 货 人：</td><td class="line">${esc(receiver)}</td>
        <td class="k">出库日期：</td><td class="line">${esc(d.doc_date)}</td>
      </tr>
      <tr>
        <td class="k">联系电话：</td><td class="line">${esc(rphone)}</td>
        <td class="k">出库仓库：</td><td class="line">${esc(d.warehouse_name || '')}</td>
      </tr>
      <tr>
        <td class="k">收货地址：</td><td colspan="3" class="line">${esc(raddr)}</td>
      </tr>
    </table>
    <table class="grid">
      <thead><tr><th style="width:38px">序号</th><th>产品名称</th><th style="width:78px">物料编号</th>
        <th style="width:112px">规格型号</th><th style="width:40px">单位</th><th style="width:62px">数量</th>
        <th style="width:62px">${printIncl ? '含税单价' : '单价'}</th><th style="width:76px">${printIncl ? '含税金额' : '金额'}</th><th style="width:84px">备注</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="totals keep">
      <div>合计金额：<b>${money(printIncl ? (Number(d.total_amount) || 0) + (Number(d.total_tax) || 0) : (d.total_amount || 0))}</b>
        ${Number(d.total_tax) > 0 ? `<span style="font-size:9pt;color:#666">（不含税 ${money(d.total_amount || 0)}，税额 ${money(d.total_tax)}）</span>` : ''}</div>
      <div class="words">金额大写：${esc(d.amount_words || '')}</div>
    </div>
    ${(d.remark || d.source) ? `<div class="notes keep">
      ${d.remark ? `<p>备注：${esc(d.remark)}</p>` : ''}
      ${d.source ? `<p>客户来源：${esc(d.source)}</p>` : ''}
    </div>` : ''}
    <table class="sign-table keep">
      <tr><td>制单：${esc(d.creator_name || '')}</td><td>审核：</td></tr>
      <tr><td>仓库发货：</td><td>收货人签字：</td></tr>
    </table>`;
}

async function previewOutDoc(id) {
  try {
    const d = await api('/docs/' + id);
    previewA4(`出库单 ${d.sn} 预览`, outDocA4(d),
      `<button class="btn" onclick="pdfOutDoc(${d.id})">导出 PDF</button>`);
  } catch (e) { toast(e.message, 'err'); }
}

async function printOutDoc(id) {
  try {
    const d = await api('/docs/' + id);
    printHtml(outDocA4(d), `出库单 ${d.sn}`);
  } catch (e) { toast(e.message, 'err'); }
}

/** 导出 PDF：与「预览出库单」同一份模板，发给客户/仓库看到的就是这个样子 */
async function pdfOutDoc(id) {
  try {
    const d = await api('/docs/' + id);
    await downloadPdf(outDocA4(d), `出库单_${d.sn}.pdf`);
  } catch (e) { toast(e.message, 'err'); }
}

async function openDocDetail(key, id) {
  const conf = DOC_CONF[key];
  try {
    const d = await api(`${conf.api}/${id}`);
    openDialog(docDetailView(key, d));
  } catch (e) { toast(e.message, 'err'); }
}

/** 详情弹窗的完整内容（标题 + 正文 + 按钮）。拆成纯函数，
 *  开票标记一改就能就地重画，不用关掉弹窗再重新打开。 */
function docDetailView(key, d) {
  const conf = DOC_CONF[key];
  // 入库单和采购退货单不显示成本与毛利
  const showCost = can('cost.view') && key !== 'in' && key !== 'pret';
  // 只有单里真的有母卷（可拆零）行时才显示分切列；每行都渲染单元格，
  // 否则整进整出的行会少一格，后面所有列都往左错位
  const hasCutCol = key === 'out' && d.items.some(it => it.material_type === 'master');
  // 单据按当时录入的口径显示：含税单看含税单价/含税金额，不含税单看未税金额
  const taxMode = d.tax_mode === 'incl' ? 'incl' : 'excl';
  const taxRate = Number(d.tax_rate) || 0;
  const taxWord = taxMode === 'incl' ? '含税' : '不含税';
  const linePrice = it => (taxMode === 'incl'
    ? (Number(it.price_tax) || Number(it.price) || 0)
    : (Number(it.price) || 0));
  const lineAmount = it => (taxMode === 'incl'
    ? (Number(it.amount) || 0) + (Number(it.amount_tax) || 0)
    : (Number(it.amount) || 0));
  const items = d.items.map(it => `<tr>
    <td class="mono">${esc(it.material_code || '')}</td>
    <td>${esc(it.material_brand || '—')}</td>
    <td>${esc(it.material_name)}</td>
    <td>${materialModelSpec(it) || '<span class="hint">—</span>'}</td>
    ${hasCutCol ? `<td class="num">${it.material_type !== 'master' ? '<span class="hint">—</span>'
      : it.cut_width ? it.cut_width + 'mm' : `整${esc(it.unit || '卷')}`}</td>` : ''}
    <td class="num">${formatItemQuantity(it, key)}</td>
    <td class="r num">${money(linePrice(it))} / ${esc(it.unit || '')}</td>
    <td class="r num"><b>${money(lineAmount(it))}</b></td>
    ${showCost ? `<td class="r num" style="color:var(--muted)">${formatCostWithUnit(it.cost_price, it)}</td>
    <td class="r num" style="color:var(--muted)">${formatCost(it.cost_amount)}</td>` : ''}
  </tr>`).join('');

  const totalAmount = d.total_amount || 0;      // 不含税合计（成本/毛利口径）
  const totalTax = Number(d.total_tax) || 0;
  const totalIncl = Math.round((totalAmount + totalTax) * 100) / 100;
  const totalCost = d.total_cost || 0;
  const profit = totalAmount - totalCost;

  const actions = [];
  // 导出按钮：所有单据都能导出 Excel
  actions.push(`<button class="btn" onclick="exportDoc('${key}',${d.id},'doc')">导出 Excel</button>`);
  if (key === 'out' || key === 'sret') {
    actions.push(`<button class="btn" onclick="exportDoc('${key}',${d.id},'delivery')">导出送货单</button>`);
  }
  // 出库单：A4 版式预览、打印、导出 PDF（抬头带公司 logo）
  if (key === 'out') {
    actions.push(`<button class="btn primary" onclick="pdfOutDoc(${d.id})">导出 PDF</button>`);
    actions.push(`<button class="btn" onclick="previewOutDoc(${d.id})">预览出库单</button>`);
    actions.push(`<button class="btn" onclick="printOutDoc(${d.id})">打印出库单</button>`);
  }

  // 老系统迁来的历史单据：只读档案，除导出/打印外不给任何流转按钮
  const legacy = Number(d.legacy) === 1;

  if (!legacy && (d.status === 'draft' || d.status === 'rejected')) {
    if (can(conf.permEdit)) actions.push(`<button class="btn" onclick="closeDialog();openDocForm('${key}',${d.id})">编辑</button>`);
    actions.push(`<button class="btn primary" onclick="submitDoc(${d.id},'${key}')">提交审批</button>`);
  }
  if (!legacy && d.status === 'pending' && can(conf.permAudit)) {
    actions.push(`<button class="btn" onclick="rejectDoc(${d.id},'${key}')">驳回</button>`);
    actions.push(`<button class="btn primary" onclick="approveDoc(${d.id},'${key}')">审核通过</button>`);
  }
  if (!legacy && d.status === 'approved') {
    if (['out', 'sret'].includes(key) && can('payment.receive')) actions.push(`<button class="btn" onclick="openPayment(${d.id},'${d.sn}',${totalIncl},${d.paid_amount || 0},'receive','${key}')">登记收款</button>`);
    if (['in', 'pret'].includes(key) && can('payment.pay')) actions.push(`<button class="btn" onclick="openPayment(${d.id},'${d.sn}',${totalIncl},${d.paid_amount || 0},'pay','${key}')">登记付款</button>`);
    if (can(conf.permVoid)) actions.push(`<button class="btn danger" onclick="voidDoc(${d.id},'${key}','${esc(d.sn)}')">作废</button>`);
  }

  // 开票入口独立成一块：历史迁移单据不给编辑/审批按钮，但补开发票是要的
  if (key === 'out' && d.status === 'approved') {
    const ir = d.invoice || null;
    const busy = ir && ir.status === 'pending';           // 已有一张申请在处理
    const done = (ir && ir.status === 'issued') || Number(d.invoice_status) === 1;
    if (can('invoice.apply') && !busy && !done) {
      actions.push(`<button class="btn primary" onclick="openInvApply(${d.id})">${ir && ir.status === 'rejected' ? '重新申请开票' : '申请开票'}</button>`);
    }
    if (ir) actions.push(`<button class="btn" onclick="openInvDetail(${ir.id})">查看开票</button>`);
    // 应急用：线下已开票、但没走申请流程时，财务/主管可以直接改标记。
    // 已经有正式申请开完票的单据不给这个按钮——那种情况以申请为准，
    // 否则只改标记、标签仍按申请显示「已开票」，点下去看着就是没反应。
    const manualMark = !(ir && ir.status === 'issued');
    if (manualMark && (can('invoice.manage') || can('outbound.invoice'))) {
      const marked = Number(d.invoice_status) === 1;
      actions.push(`<button class="btn" onclick="toggleInvoice(${d.id},${marked ? 1 : 0},'${key}')">${marked ? '取消开票' : '标记已开票'}</button>`);
    }
  }

  return {
    title: `${conf.title} ${d.sn}`,
    size: 'lg',
    body: `
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:16px">
        ${statusTag(d.status)}
        ${legacy ? '<span class="tag mute" title="老系统迁移的历史单据，只读，不影响库存与应收">历史单据</span>' : ''}
        ${key !== 'in' && key !== 'pret' ? payTag(d.pay_status) : ''}
        ${key === 'out' ? invDocTag(d) : ''}
      </div>
      ${legacy && d.status === 'pending' ? '<div class="hint" style="margin:-8px 0 14px">这张单在老系统里处于未审核状态，迁移时按只读历史档案保留，不进入新系统的审批流程，也无需处理。</div>' : ''}
      <div class="form-grid" style="margin-bottom:18px">
        <div><div class="hint">${conf.partnerLabel}</div><div>${esc(d.partner?.name || '—')}</div></div>
        <div><div class="hint">日期</div><div class="num">${esc(d.doc_date)}</div></div>
        <div><div class="hint">仓库</div><div>${esc(d.warehouse_name)}</div></div>
        <div><div class="hint">合同号</div><div class="mono">${esc(d.contract_sn || '—')}</div></div>
        ${key === 'out' && d.source ? `<div><div class="hint">客户来源</div><div>${esc(d.source)}</div></div>` : ''}
        <div><div class="hint">制单人</div><div>${esc(d.creator_name)}</div></div>
        ${d.auditor_name ? `<div><div class="hint">审核人</div><div>${esc(d.auditor_name)}</div></div>` : ''}
        ${d.carrier ? `<div><div class="hint">承运人</div><div>${esc(d.carrier)}</div></div>` : ''}
        ${d.receiver ? `<div><div class="hint">收货人</div><div>${esc(d.receiver)} ${esc(d.receiver_phone || '')}</div></div>` : ''}
      </div>
      ${d.receiver_addr ? `<div class="hint" style="margin-bottom:14px">收货地址：${esc(d.receiver_addr)}</div>` : ''}
      ${d.audit_reason ? `<div class="banner warn">驳回原因：${esc(d.audit_reason)}</div>` : ''}
      ${d.void_reason ? `<div class="banner warn">作废原因：${esc(d.void_reason)}</div>` : ''}

      <div class="sec">明细</div>
      <table class="items">
        <thead><tr><th style="width:96px">编号</th><th style="width:80px">品牌</th><th>物料</th><th style="width:150px">规格型号</th>
          ${hasCutCol ? '<th>分切</th>' : ''}
          <th class="r">数量</th><th class="r">${taxWord}单价</th><th class="r">${taxWord}金额</th>
          ${showCost ? '<th class="r">成本单价</th><th class="r">成本金额</th>' : ''}
        </tr></thead>
        <tbody>${items}</tbody>
      </table>

      <div style="display:flex;justify-content:flex-end;align-items:flex-end;gap:30px;padding-top:16px;margin-top:8px;border-top:1px solid var(--line-2)">
        ${showCost ? `<div><div class="hint">成本合计（不含税）</div><b class="num">${money(totalCost)}</b></div>
        <div><div class="hint">毛利 / 毛利率（不含税）</div><b class="num" style="color:${profit >= 0 ? 'var(--brand)' : 'var(--rust)'}">${money(profit)}
          <span style="font-size:12px;font-weight:400">${totalAmount > 0 ? ((profit / totalAmount) * 100).toFixed(2) + '%' : ''}</span></b></div>` : ''}
        <div><div class="hint">不含税合计</div><b class="num" style="font-size:${taxMode === 'excl' && taxRate > 0 ? '17px' : '14px'}">${money(totalAmount)}</b></div>
        <div><div class="hint">税额（${taxRate}%）</div><b class="num" style="color:var(--muted)">${money(totalTax)}</b></div>
        <div><div class="hint">含税合计</div><b class="num" style="font-size:${taxMode === 'incl' && taxRate > 0 ? '17px' : '14px'}">${money(totalIncl)}</b></div>
      </div>
      ${d.remark ? `<div class="hint" style="margin-top:12px">备注：${esc(d.remark)}</div>` : ''}
      ${!legacy && d.status === 'approved' && (key === 'out' || key === 'sret') ? `<div class="hint" style="margin-top:12px">已收付款 ${money(d.paid_amount)}，未结 ${money(totalIncl - (d.paid_amount || 0))}（按含税合计）</div>` : ''}
    `,
    footer: `${actions.join('')}<button class="btn" onclick="closeDialog()">关闭</button>`
  };
}

async function approveDoc(id, key) {
  const conf = DOC_CONF[key];
  try {
    await api(`/docs/${id}/approve`, 'POST');
    closeDialog();
    toast('审核通过，库存已更新', 'ok');
    loadDocList(key);
  } catch (e) { toast(e.message, 'err'); }
}

function rejectDoc(id, key) {
  promptDialog({
    title: '驳回单据', label: '驳回原因（必填）', multiline: true,
    onOk: async (reason) => {
      if (!reason) return toast('请填写驳回原因', 'err');
      try {
        await api(`/docs/${id}/reject`, 'POST', { reason });
        toast('已驳回', 'ok');
        loadDocList(key);
      } catch (e) { toast(e.message, 'err'); }
    }
  });
}

/* ---------------- 审核 ---------------- */
async function openAudit(key, id, sn) {
  const conf = DOC_CONF[key];
  try {
    const doc = await api(`${conf.api}/${id}`);
    // 出库类单据才需要看分切；入库/采购退货没有这个概念，别占一列空白
    const hasCutCol = key === 'out' || key === 'sret';
    const rows = (doc.items || []).map((it, i) => `<tr>
      <td class="num" style="color:var(--faint)">${i + 1}</td>
      <td><b>${esc(it.material_name || '')}</b><br><small class="hint">${esc(it.material_code || '')}${it.material_brand ? ' · ' + esc(it.material_brand) : ''}${materialModelSpec(it) ? ' · ' + materialModelSpec(it) : ''}</small>${materialMeasureHint(it) ? `<br><small class="hint">${esc(materialMeasureHint(it))}</small>` : ''}</td>
      <td class="r num">${formatItemQuantity(it, key)}</td>
      ${hasCutCol ? (it.cut_width ? `<td class="r num">${qty(it.cut_width)}mm</td>` : '<td class="hint">—</td>') : ''}
      <td class="r num">${money(it.price)}</td>
      <td class="r num"><b>${money(it.amount)}</b></td>
    </tr>`);

    openDialog({
      title: `审核 ${conf.title} ${sn}`,
      size: 'lg',
      body: `
        <div class="form-grid" style="margin-bottom:14px">
          <div class="field"><label>日期</label><div>${esc(doc.doc_date)}</div></div>
          <div class="field"><label>${conf.partnerLabel}</label><div>${esc(doc.partner?.name || '')}</div></div>
          <div class="field"><label>制单人</label><div>${esc(doc.creator_name || '')}</div></div>
          <div class="field"><label>金额</label><div><b>${money(doc.total_amount)}</b></div></div>
        </div>
        <table class="items">
          <thead><tr><th style="width:34px"></th><th>物料</th><th class="r">数量</th>${hasCutCol ? '<th class="r">分切</th>' : ''}<th class="r">单价</th><th class="r">金额</th></tr></thead>
          <tbody>${rows.join('') || `<tr><td colspan="${hasCutCol ? 6 : 5}" class="empty">没有明细</td></tr>`}</tbody>
        </table>
        ${doc.remark ? `<div class="hint" style="margin-top:10px">备注：${esc(doc.remark)}</div>` : ''}
        <div class="field" style="margin-top:16px">
          <label>审核意见（驳回时必填）</label>
          <input class="inp" id="audit-reason" placeholder="通过可不填；驳回请说明原因">
        </div>
        <div class="hint" style="margin-top:8px">通过后库存立即变动；驳回后退回制单人修改。</div>`,
      footer: `
        <button class="btn" onclick="closeDialog()">关闭</button>
        <button class="btn danger" onclick="doAudit(${id},'${key}','reject')">驳回</button>
        <button class="btn primary" onclick="doAudit(${id},'${key}','approve')">审核通过</button>`
    });
  } catch (e) { toast(e.message, 'err'); }
}

async function doAudit(id, key, action) {
  const reason = document.getElementById('audit-reason')?.value || '';
  if (action === 'reject' && !reason.trim()) return toast('驳回必须填写原因', 'err');
  try {
    await api(`/docs/${id}/${action}`, 'POST', { reason });
    closeDialog();
    toast(action === 'approve' ? '审核通过，库存已变动' : '已驳回', 'ok');
    loadDocList(key);
  } catch (e) { toast(e.message, 'err'); }
}

async function submitDoc(id, key) {
  const conf = DOC_CONF[key];
  try {
    await api(`/docs/${id}/submit`, 'POST');
    closeDialog();
    toast('已提交，等待审核', 'ok');
    loadDocList(key);
  } catch (e) { toast(e.message, 'err'); }
}

function voidDoc(id, key, sn) {
  promptDialog({
    title: '作废单据', label: `确认作废 ${sn}？库存将自动回滚。请填写作废原因`, multiline: true,
    onOk: async (reason) => {
      try {
        await api(`/docs/${id}/void`, 'POST', { reason });
        toast('已作废，库存已回滚', 'ok');
        loadDocList(key);
      } catch (e) { toast(e.message, 'err'); }
    }
  });
}

async function toggleInvoice(id, cur, key) {
  const next = Number(cur) === 1 ? 0 : 1;
  if (!next && !confirm('把这张单据改回「未开票」？\n只改单据上的开票标记，已上传的发票文件和申请记录都不会删。')) return;
  try {
    await api(`/docs/${id}/invoice`, 'POST', { invoice_status: next });
    toast(next ? '已标记为已开票' : '已取消开票标记', 'ok');
    // 就地重画详情弹窗：标签和按钮立刻跟着变
    let redrawn = false;
    try {
      const fresh = await api(`${DOC_CONF[key].api}/${id}`);
      const view = docDetailView(key, fresh);
      redrawn = refreshDialogBody('#modal-root .dialog', view.body, view.footer);
    } catch { /* 重画失败就走关窗兜底 */ }
    if (!redrawn) closeDialog();
    if (typeof loadDocList === 'function') loadDocList(key);
    if (typeof refreshNavBadge === 'function') refreshNavBadge();
  } catch (e) { toast(e.message, 'err'); }
}

/* 详情弹窗上的开票状态：优先按「最近一次申请」，没有再按单据上的开票标记 */
function invDocTag(d) {
  const ir = d && d.invoice;
  if (ir) {
    if (ir.status === 'pending') return '<span class="tag wait" title="已提交开票申请，等财务处理">待开票</span>';
    if (ir.status === 'issued') return '<span class="tag ok">已开票</span>';
    if (ir.status === 'rejected') return `<span class="tag no" title="${esc(ir.reject_reason || '')}">开票被驳回</span>`;
    if (ir.status === 'cancelled') return '<span class="tag mute">开票申请已撤回</span>';
  }
  if (Number(d.invoice_status) === 1) return '<span class="tag info">已开票</span>';
  if (Number(d.invoice_status) === 2) return '<span class="tag info">随货开票</span>';
  return '<span class="tag mute">未开票</span>';
}

/* 列表里的开票标签（只给出需要关注的三种状态，未申请就不占地方） */
function invListTag(r) {
  const s = r.inv_req;
  if (s === 'pending') return ' <span class="tag wait">待开票</span>';
  if (s === 'issued' || Number(r.invoice_status) === 1) return ' <span class="tag ok">已开票</span>';
  if (s === 'rejected') return ' <span class="tag no">开票驳回</span>';
  return '';
}

function openPayment(docId, sn, total, paid, type, key) {
  const remain = total - paid;
  openDialog({
    title: type === 'receive' ? '登记收款' : '登记付款',
    size: 'sm',
    body: `
      <div class="hint" style="margin-bottom:14px">单据 ${esc(sn)}，金额 ${money(total)}，已结 ${money(paid)}，未结 ${money(remain)}</div>
      <div class="field" style="margin-bottom:12px"><label>${type === 'receive' ? '收款' : '付款'}金额 *</label>
        <input class="inp num" id="pay-amt" type="number" step="0.01" value="${remain > 0 ? remain : ''}"></div>
      <div class="field" style="margin-bottom:12px"><label>日期</label>
        <input class="inp" id="pay-date" type="date" value="${todayStr()}"></div>
      <div class="field" style="margin-bottom:12px"><label>方式</label>
        <select class="inp" id="pay-method"><option>银行转账</option><option>现金</option><option>微信</option><option>支付宝</option><option>承兑汇票</option></select></div>
      <div class="field"><label>备注</label><input class="inp" id="pay-note"></div>`,
    footer: `<button class="btn" onclick="closeDialog()">取消</button>
      <button class="btn primary" onclick="submitPayment(${docId},'${key}')">确定</button>`
  });
}

async function submitPayment(docId, key) {
  const amount = Number(document.getElementById('pay-amt').value);
  if (!amount) return toast('请输入金额', 'err');
  try {
    await api(`/docs/${docId}/payment`, 'POST', {
      amount, pay_date: document.getElementById('pay-date').value,
      method: document.getElementById('pay-method').value,
      remark: document.getElementById('pay-note').value
    });
    closeDialog();
    toast('已登记', 'ok');
    loadDocList(key);
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------------- 导出单据 ---------------- */
/**
 * @param {string} key - out / in / sret / pret
 * @param {number} id - 单据 ID
 * @param {string} kind - 'doc'（正式单据）或 'delivery'（送货单，无金额）
 */
async function exportDoc(key, id, kind) {
  try {
    const url = `/api/export/docs/${key}/${id}?kind=${kind}`;
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + App.token } });
    if (!res.ok) throw new Error('导出失败');

    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') || '';
    let filename = `单据_${id}.xlsx`;
    const match = disposition.match(/filename[^;=\n]*=["']?([^"';\n]*)["']?/);
    if (match && match[1]) filename = decodeURIComponent(match[1]);

    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(objUrl);
    }, 100);
    toast(kind === 'delivery' ? '送货单已导出' : 'Excel 已导出', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

/* ---------------- 筛选栏输入提示 ----------------
 * 客户 1300+、物料近千条，靠记全名去手打太费劲：
 * 点一下输入框就把「常用」铺出来，打字就是按关键字筛，选中即查询。
 * 候选取自 /api/suggest，服务端按这个名字在单据里出现的次数排序（常用的靠前）。
 * 面板挂在 body 上做 fixed 定位：筛选栏是 flex-wrap，面板放输入框里面会被裁掉。
 */
const SUG = { el: null, items: [], idx: -1, timer: 0, seq: 0, hold: false };

function sugPanel() {
  let p = document.getElementById('sug-panel');
  if (p) return p;
  p = document.createElement('div');
  p.id = 'sug-panel';
  p.className = 'sug-panel';
  p.hidden = true;
  // 只有按在候选行上才拦默认行为：拦了输入框才不会失焦，click 才落得下去。
  // 按在面板右侧滚动条上必须放行，否则拖不动滚动条。
  p.addEventListener('mousedown', (e) => {
    if (e.target.closest && e.target.closest('.sug-item')) { e.preventDefault(); return; }
    // 按在右侧滚动条或空白上（准备拖滚动条）：记一下，失焦时先别收面板
    SUG.hold = true;
  });
  p.addEventListener('click', (e) => {
    const it = e.target.closest && e.target.closest('.sug-item');
    if (it) sugPick(Number(it.dataset.i));
  });
  document.body.appendChild(p);
  return p;
}

/** 输入框里的文字就是筛选值，实时写回 DocState（原来靠行内 oninput 拼的） */
function sugSetFilter(el) {
  const k = el.dataset.key;
  const f = el.dataset.field;
  if (k && f && DocState.filter[k]) DocState.filter[k][f] = el.value;
}

function sugOpen(el) {
  SUG.el = el;
  // 点开看「常用」，不拿框里已有的字去筛：已经选了某个客户还想换一个时，
  // 按旧值筛只剩它自己一条，得先清空才能看到别的，太别扭。
  sugFetch(el, 0, true);
}

function sugInput(el) {
  sugSetFilter(el);
  sugFetch(el, 160);   // 打字别每敲一下就发请求
}

/** 取候选：延迟合并 + 序号丢弃过期响应，避免慢请求把新结果盖回去
 *  listAll=true 表示忽略输入框内容，直接按常用排列 */
function sugFetch(el, delay, listAll) {
  clearTimeout(SUG.timer);
  SUG.el = el;
  const type = el.dataset.sug;
  if (!type) return;
  SUG.timer = setTimeout(async () => {
    const seq = ++SUG.seq;
    const q = listAll ? '' : el.value.trim();
    try {
      const d = await api(`/suggest?type=${encodeURIComponent(type)}&q=${encodeURIComponent(q)}&limit=20`);
      if (seq !== SUG.seq || SUG.el !== el) return;
      SUG.items = (d && d.list) || [];
      SUG.idx = SUG.items.length ? 0 : -1;
      sugShow(el, q);
    } catch {
      // 提示列表拿不到不影响手输后回车查询，静默即可
    }
  }, delay || 0);
}

function sugShow(el, q) {
  const panel = sugPanel();
  const rows = SUG.items.map((it, i) => `<div class="sug-item${i === SUG.idx ? ' on' : ''}" data-i="${i}">
      <span class="sug-label">${esc(it.value)}</span>${it.note ? `<span class="sug-note">${esc(it.note)}</span>` : ''}
    </div>`).join('');
  panel.innerHTML = (q ? '' : '<div class="sug-head">常用</div>')
    + (rows || '<div class="sug-none">没有匹配的候选，直接回车按关键字查询</div>');

  const r = el.getBoundingClientRect();
  const w = Math.max(r.width, 250);
  const below = window.innerHeight - r.bottom - 12;
  const above = r.top - 12;
  const up = below < 180 && above > below;   // 下面放不开就翻到上面
  panel.style.width = Math.min(w, window.innerWidth - 24) + 'px';
  panel.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 12)) + 'px';
  if (up) {
    panel.style.top = '';
    panel.style.bottom = (window.innerHeight - r.top + 4) + 'px';
    panel.style.maxHeight = Math.min(320, above) + 'px';
  } else {
    panel.style.bottom = '';
    panel.style.top = (r.bottom + 4) + 'px';
    panel.style.maxHeight = Math.min(320, below) + 'px';
  }
  panel.hidden = false;
  el.classList.add('sug-on');
}

function sugClose() {
  const p = document.getElementById('sug-panel');
  if (p) p.hidden = true;
  SUG.hold = false;
  if (SUG.el) SUG.el.classList.remove('sug-on');
  SUG.el = null;
}

function sugHighlight() {
  const p = document.getElementById('sug-panel');
  if (!p) return;
  Array.from(p.querySelectorAll('.sug-item')).forEach((el, i) => {
    el.classList.toggle('on', i === SUG.idx);
    if (i !== SUG.idx) return;
    // 别用 scrollIntoView：它会把外层页面一起滚，页面一滚面板就被收起了
    const top = el.offsetTop;
    const h = el.offsetHeight;
    if (top < p.scrollTop) p.scrollTop = Math.max(0, top - 4);
    else if (top + h > p.scrollTop + p.clientHeight) p.scrollTop = top + h - p.clientHeight + 4;
  });
}

/** 选中某项：填值 → 写筛选条件 → 从第一页重新查 */
function sugPick(i) {
  const it = SUG.items[i];
  const el = SUG.el;
  if (!it || !el) return;
  el.value = it.value;
  el.title = it.value;
  sugSetFilter(el);
  const key = el.dataset.key;
  sugClose();
  pgState('docs-' + key).page = 1;
  loadDocList(key);
}

function sugKey(e, el) {
  const p = document.getElementById('sug-panel');
  const open = !!(p && !p.hidden && SUG.el === el);
  if (e.key === 'Escape') { sugClose(); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!open) { sugOpen(el); e.preventDefault(); return; }
    if (!SUG.items.length) return;
    e.preventDefault();
    SUG.idx = e.key === 'ArrowDown'
      ? (SUG.idx + 1) % SUG.items.length
      : (SUG.idx - 1 + SUG.items.length) % SUG.items.length;
    sugHighlight();
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    // 面板开着且已有高亮项 → 选它；否则按关键字直接查
    if (open && SUG.idx >= 0 && SUG.items[SUG.idx]) sugPick(SUG.idx);
    else { sugClose(); loadDocList(el.dataset.key); }
  }
}

function sugBlur(el) {
  setTimeout(() => {
    if (SUG.el !== el) return;
    // 正在面板里拖滚动条 / 点滚动条也会让输入框失焦，这时不能收面板，
    // 不然一滚候选就消失（原来就是这个毛病）
    const p = document.getElementById('sug-panel');
    if (SUG.hold) { SUG.hold = false; return; }   // 只免一次：按住滚动条那一下
    if (p && !p.hidden && p.matches(':hover')) return;
    sugClose();
  }, 140);
}

/* 点空白处 / 滚动 / 缩放都收起，避免面板飘在别的位置 */
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('mousedown', (e) => {
    if (!SUG.el) return;
    const p = document.getElementById('sug-panel');
    if (p && p.contains(e.target)) return;
    if (e.target === SUG.el) return;
    sugClose();
  });
  // 面板自己的滚动（滚轮翻候选、拖边缘滚动条）不算「页面滚动」，
  // 原来一刀切地收面板，导致候选一滚就消失
  window.addEventListener('scroll', (e) => {
    if (!SUG.el) return;
    const p = document.getElementById('sug-panel');
    if (p && e.target && e.target.nodeType && p.contains(e.target)) return;
    sugClose();
  }, true);
  window.addEventListener('resize', () => { if (SUG.el) sugClose(); });
  // 松手就清掉 hold，别让下一次失焦也收不起来
  document.addEventListener('mouseup', () => { SUG.hold = false; }, true);
}

/* 注册页面 */
page('out', makeDocListPage('out'));
page('in', makeDocListPage('in'));
page('sret', makeDocListPage('sret'));
page('pret', makeDocListPage('pret'));
