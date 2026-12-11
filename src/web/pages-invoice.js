'use strict';
/**
 * 开票管理页：销售提交开票申请 → 财务开票、上传发票原件（PDF / XML / OFD）→ 完成
 *
 * 一行一条申请（一单一票），同一张出库单可以分多次申请，每次对应一张发票。
 * 金额整单开：申请时按单据的不含税 / 税额 / 价税合计自动带出，不允许改。
 */
const InvState = {
  data: null,
  filter: { status: '', q: '', from: '', to: '' },
  detail: null
};

const INV_STATUS_TEXT = { pending: '待开票', issued: '已开票', rejected: '已驳回', cancelled: '已撤回' };
const INV_TYPE_TEXT = { special: '增值税专用发票', normal: '增值税普通发票', electronic: '电子普通发票' };

function invTag(s) {
  const cls = { pending: 'wait', issued: 'ok', rejected: 'no', cancelled: 'mute' }[s] || 'mute';
  return `<span class="tag ${cls}">${INV_STATUS_TEXT[s] || s}</span>`;
}

function invNum(n) { return money(n); }

/* ---------------- 列表页 ---------------- */
page('invoices', () => {
  const d = InvState.data || { list: [], counts: {}, page: { total: 0 } };
  const c = d.counts || {};
  const f = InvState.filter;
  const opt = (v, label) => `<option value="${v}" ${f.status === v ? 'selected' : ''}>${label}${c[v] ? ` (${c[v]})` : ''}</option>`;

  const rows = (d.list || []).map(r => `<tr>
    <td class="mono" title="${esc(r.sn)}"><a onclick="openInvDetail(${r.id})"><span class="clip" style="max-width:150px">${esc(r.sn)}</span></a></td>
    <td class="mono" title="${esc(r.doc_sn)}"><span class="clip" style="max-width:150px">${esc(r.doc_sn)}</span></td>
    <td title="${esc(r.customer_name || '')}"><span class="clip" style="max-width:160px">${esc(r.customer_name || '—')}</span></td>
    <td class="r num"><b>${money(r.amount_total)}</b></td>
    <td>${esc(INV_TYPE_TEXT[r.invoice_type] || '')}</td>
    <td title="${esc(r.applicant_name || '')}">${esc(r.applicant_name || '—')}${Number(r.agent) === 1 ? ' <span class="tag mute">代提</span>' : ''}</td>
    <td class="num">${esc((r.applied_at || '').slice(0, 10))}</td>
    <td>${invTag(r.status)}${r.status !== 'pending' && r.fileCount ? ` <span class="tag info" title="已上传发票文件">${r.fileCount} 个文件</span>` : ''}</td>
    <td class="mono">${esc(r.invoice_no || '—')}</td>
    <td>
      <button class="btn sm" onclick="openInvDetail(${r.id})">${r.status === 'pending' && can('invoice.manage') ? '处理' : '查看'}</button>
    </td>
  </tr>`);

  return `
    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap">
      <div>
        <h1 class="pg">开票管理</h1>
        <p class="pg-sub">销售对已审核的出库单提开票申请，财务开好票后把 PDF / XML 传回对应单据。</p>
      </div>
      <div style="display:flex;gap:8px">
        ${can('invoice.apply') ? '<button class="btn primary" onclick="openInvApplyPick()">+ 新建开票申请</button>' : ''}
      </div>
    </div>

    <div class="bar">
      <select class="inp" style="width:150px" onchange="setInvStatus(this.value)">
        <option value="" ${f.status === '' ? 'selected' : ''}>全部状态 (${c.all || 0})</option>
        ${opt('pending', '待开票')}${opt('issued', '已开票')}${opt('rejected', '已驳回')}${opt('cancelled', '已撤回')}
      </select>
      <input class="inp" id="inv-q" style="width:240px" placeholder="申请单号 / 出库单号 / 客户 / 发票号"
        value="${esc(f.q)}" onkeydown="if(event.key==='Enter')applyInvFilter()">
      <input class="inp" id="inv-from" type="date" style="width:150px" value="${esc(f.from)}" title="申请开始日期">
      <span class="hint">至</span>
      <input class="inp" id="inv-to" type="date" style="width:150px" value="${esc(f.to)}" title="申请结束日期">
      <button class="btn primary" onclick="applyInvFilter()">查询</button>
      <button class="btn" onclick="resetInvFilter()">清空条件</button>
      <span class="spacer"></span>
      <span class="hint">共 <b>${d.page ? d.page.total : 0}</b> 张，合计 <b>¥${money(d.totalAmount)}</b></span>
      <button class="btn" onclick="loadInvList()">刷新</button>
    </div>

    ${tableWrap(
      [{ label: '申请单号' }, { label: '出库单号' }, { label: '客户' }, { label: '开票金额', r: true },
       { label: '发票类型' }, { label: '申请人' }, { label: '申请时间' }, { label: '状态' }, { label: '发票号' }, { label: '操作' }],
      rows, '还没有开票申请。销售在出库单详情里点「申请开票」就会出现在这里。')}
    ${d.page ? pagerBar('invoices', d.page, 'loadInvList', '张') : ''}
  `;
});

page('invoices').afterRender = () => loadInvList();

async function loadInvList() {
  const box = document.getElementById('page');
  if (!box) return;
  const pg = pgState('invoices');
  const f = InvState.filter;
  try {
    const d = await api(`/invoices?status=${encodeURIComponent(f.status)}&q=${encodeURIComponent(f.q)}`
      + `&from=${encodeURIComponent(f.from)}&to=${encodeURIComponent(f.to)}&page=${pg.page}&size=${pg.size}`);
    InvState.data = d;
    // 直接换页面内容：renderPage() 会再触发 afterRender → 又调回本函数，变成死循环
    const pageEl = document.getElementById('page');
    if (pageEl && App.route === 'invoices') {
      pageEl.innerHTML = PAGES.invoices();
      fitTables();
      watchTables();
    }
    refreshNavBadge();
  } catch (e) {
    toast(e.message, 'err');
  }
}

function setInvStatus(v) {
  InvState.filter.status = v;
  pgState('invoices').page = 1;
  loadInvList();
}

function applyInvFilter() {
  InvState.filter.q = (document.getElementById('inv-q') || {}).value || '';
  InvState.filter.from = (document.getElementById('inv-from') || {}).value || '';
  InvState.filter.to = (document.getElementById('inv-to') || {}).value || '';
  pgState('invoices').page = 1;
  loadInvList();
}

function resetInvFilter() {
  InvState.filter.status = '';
  InvState.filter.q = '';
  InvState.filter.from = '';
  InvState.filter.to = '';
  pgState('invoices').page = 1;
  loadInvList();
}

/* ---------------- 侧栏角标 ---------------- */
async function refreshNavBadge() {
  if (!App.user || !can('invoice.view')) return;
  try {
    const s = await api('/invoices/summary');
    // 财务/主管看「待开票」；销售看「已开票但还没点开看」
    const n = can('invoice.manage') ? s.pending : s.unread;
    const a = document.querySelector('.nav a[data-k="invoices"]');
    if (!a) return;
    let b = a.querySelector('.nav-badge');
    if (!n) { if (b) b.remove(); return; }
    if (!b) { b = document.createElement('em'); b.className = 'nav-badge'; a.appendChild(b); }
    b.textContent = n > 99 ? '99+' : String(n);
  } catch { /* 角标失败不影响页面 */ }
}

/* ---------------- 新建申请：先挑出库单 ---------------- */
async function openInvApplyPick(q = '') {
  let list = [];
  try {
    list = (await api(`/invoices/applicable-docs?q=${encodeURIComponent(q)}`)).list || [];
  } catch (e) { return toast(e.message, 'err'); }

  const rows = list.map(d => `<button class="todo" style="grid-template-columns:minmax(150px,1.2fr) minmax(120px,1.6fr) 96px 130px 62px"
      onclick="closeDialog();openInvApply(${d.id})">
      <b class="mono">${esc(d.sn)}</b>
      <span class="todo-p">${esc(d.customer_name || '—')}</span>
      <span class="todo-d num">${esc(d.doc_date || '')}</span>
      <span class="todo-a num">¥${money(d.amount_total)}</span>
      <span class="todo-go">开票 ›</span>
    </button>`).join('');

  openDialog({
    title: '选择要开票的出库单',
    size: 'lg',
    body: `
      <div class="hint" style="margin-bottom:12px">只列出「已审核、未开票、且没有正在处理的申请」的出库单，最近 30 张。</div>
      <div style="display:flex;gap:8px;margin-bottom:12px">
        <input class="inp" id="pick-q" style="flex:1" placeholder="按单号或客户筛选" value="${esc(q)}"
          onkeydown="if(event.key==='Enter')openInvApplyPick(this.value)">
        <button class="btn" onclick="openInvApplyPick(document.getElementById('pick-q').value)">筛选</button>
      </div>
      <div class="todo-list">${rows || '<div class="todo-none"><span class="todo-ok">✓</span>没有待开票的出库单了。</div>'}</div>`
  });
}

/* ---------------- 申请表单 ---------------- */
async function openInvApply(docId) {
  let d;
  // 要用类型化详情接口（/docs/out/:id），它才带 partner 对象（含客户的开票资料）；
  // 通用 /docs/:id 只返回 partner_name
  try { d = await api(`/docs/out/${docId}`); } catch (e) { return toast(e.message, 'err'); }
  const c = d.partner || {};
  const amountTotal = Number(d.total_amount || 0) + Number(d.total_tax || 0);
  const v = (x) => esc(x || '');

  openDialog({
    title: `申请开票 · ${d.sn}`,
    size: 'lg',
    body: `
      <div class="form-grid" style="margin-bottom:16px">
        <div><div class="hint">出库单</div><div class="mono">${esc(d.sn)}</div></div>
        <div><div class="hint">单据日期</div><div class="num">${esc(d.doc_date)}</div></div>
        <div><div class="hint">客户</div><div>${esc(c.name || '—')}</div></div>
        <div><div class="hint">开票金额（价税合计）</div><div class="num"><b>¥${money(amountTotal)}</b></div></div>
      </div>
      <div class="banner" style="margin-bottom:16px">
        整单开票：金额按单据自动带出，不能修改。开票资料默认取客户档案，改了只在本次申请生效。
      </div>
      ${Number(d.legacy) === 1 ? '<div class="banner warn" style="margin-bottom:16px">这是老系统迁移过来的历史单据：开票只会更新它的开票状态，不影响库存与应收。</div>' : ''}
      <div class="form-grid">
        <label><div class="hint">发票抬头 / 公司名称 <b style="color:var(--rust)">*</b></div>
          <input class="inp" id="ap-title" style="width:100%" value="${v(c.invoice_title || c.name)}"></label>
        <label><div class="hint">纳税人识别号（税号）</div>
          <input class="inp" id="ap-tax" style="width:100%" value="${v(c.invoice_tax_no)}"></label>
        <label><div class="hint">注册地址</div>
          <input class="inp" id="ap-addr" style="width:100%" value="${v(c.invoice_addr || c.address)}"></label>
        <label><div class="hint">注册电话</div>
          <input class="inp" id="ap-phone" style="width:100%" value="${v(c.invoice_phone || c.phone)}"></label>
        <label><div class="hint">开户银行</div>
          <input class="inp" id="ap-bank" style="width:100%" value="${v(c.invoice_bank)}"></label>
        <label><div class="hint">银行账号</div>
          <input class="inp" id="ap-account" style="width:100%" value="${v(c.invoice_account)}"></label>
        <label><div class="hint">发票类型</div>
          <select class="inp" id="ap-type" style="width:100%">
            <option value="special">增值税专用发票</option>
            <option value="normal">增值税普通发票</option>
            <option value="electronic">电子普通发票</option>
          </select></label>
        <label><div class="hint">税率</div>
          <input class="inp" id="ap-rate" style="width:100%" value="${Number(d.tax_rate) || 0}" readonly></label>
      </div>
      <label style="display:block;margin-top:12px"><div class="hint">备注（开票要求，如「不写明细，只写总额」）</div>
        <textarea class="inp" id="ap-remark" rows="2" style="width:100%"></textarea></label>`,
    footer: `<button class="btn" onclick="closeDialog()">取消</button>
      <button class="btn primary" onclick="saveInvApply(${docId})">提交开票申请</button>`
  });
}

async function saveInvApply(docId) {
  const val = id => (document.getElementById(id) || {}).value || '';
  const body = {
    doc_id: docId,
    title: val('ap-title'),
    tax_no: val('ap-tax'),
    reg_addr: val('ap-addr'),
    reg_phone: val('ap-phone'),
    bank_name: val('ap-bank'),
    bank_account: val('ap-account'),
    invoice_type: val('ap-type') || 'special',
    remark: val('ap-remark')
  };
  if (!body.title.trim()) return toast('请填写发票抬头', 'err');
  try {
    const r = await api('/invoices', 'POST', body);
    closeDialog();
    toast(`开票申请已提交：${r.sn}`, 'ok');
    refreshNavBadge();
    if (typeof refreshDashboardNow === 'function') refreshDashboardNow();
    if (App.route === 'invoices') loadInvList();
    if (App.route === 'out' && typeof loadDocList === 'function') loadDocList('out');
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------------- 详情 / 处理 ---------------- */
async function openInvDetail(id) {
  let d;
  try { d = await api(`/invoices/${id}`); } catch (e) { return toast(e.message, 'err'); }
  InvState.detail = d;
  const r = d.request;
  const doc = d.doc || {};
  const canManage = can('invoice.manage');
  const isPending = r.status === 'pending';

  const files = (r.files || []).map(f => `<div class="inv-file">
      <span class="inv-file-k">${esc((f.kind || '').toUpperCase())}</span>
      <a onclick="invFileOpen(${f.id}, true)">${esc(f.filename)}</a>
      <span class="hint">${invSize(f.size)} · ${esc((f.created_at || '').slice(0, 16))}</span>
      ${canManage ? `<button class="btn sm danger" onclick="invFileDel(${f.id}, ${r.id})">删除</button>` : ''}
    </div>`).join('');

  const items = (d.items || []).map(it => `<tr>
      <td class="mono">${esc(it.material_code || '—')}</td>
      <td>${esc(it.material_name || '')}${it.material_brand ? ` <span class="tag mute">${esc(it.material_brand)}</span>` : ''}</td>
      <td>${esc(it.material_model || it.material_spec || '')}</td>
      <td class="r num">${qty(it.qty)}</td>
      <td class="r num">${money(Number(it.price_tax) || Number(it.price) || 0)}</td>
      <td class="r num">${money((Number(it.amount) || 0) + (Number(it.amount_tax) || 0))}</td>
    </tr>`).join('');

  const infoRow = (label, val) => `<div><div class="hint">${label}</div><div>${val ? esc(val) : '<span class="hint">—</span>'}</div></div>`;

  const issueForm = (canManage && isPending) ? `
    <div class="sec" style="margin-top:22px">开票结果</div>
    <div class="form-grid">
      <label><div class="hint">发票号码 <b style="color:var(--rust)">*</b></div>
        <input class="inp" id="is-no" style="width:100%" placeholder="如 24312000000123456789"></label>
      <label><div class="hint">发票代码（纸质专票才填）</div>
        <input class="inp" id="is-code" style="width:100%"></label>
      <label><div class="hint">开票日期</div>
        <input class="inp" id="is-date" type="date" style="width:100%" value="${todayStrInv()}"></label>
      <label><div class="hint">实开金额（价税合计）</div>
        <input class="inp" id="is-amount" style="width:100%" value="${money(r.amount_total).replace(/,/g, '')}"></label>
    </div>
    <label style="display:flex;align-items:center;gap:8px;margin-top:10px;font-size:13px">
      <input type="checkbox" id="is-sync" checked>
      <span>把上面的开票资料回写到客户档案（下次申请自动带出）</span>
    </label>` : '';

  const rejectBox = (canManage && isPending) ? `
    <label style="display:block;margin-top:12px"><div class="hint">驳回原因（驳回时必填）</div>
      <input class="inp" id="is-reason" style="width:100%" placeholder="如：税号有误，请核对后重新提交"></label>` : '';

  let footer = `<button class="btn" onclick="closeDialog()">关闭</button>`;
  if (canManage && isPending) {
    footer += `<button class="btn danger" onclick="invReject(${r.id})">驳回</button>`;
    footer += `<button class="btn primary" onclick="invIssue(${r.id})">完成开票</button>`;
  } else if (isPending && (Number(r.applicant_id) === App.user.id || canManage)) {
    footer += `<button class="btn danger" onclick="invCancel(${r.id})">撤回申请</button>`;
  }

  openDialog({
    title: `开票申请 ${r.sn}`,
    size: 'lg',
    // 弹窗默认会把焦点丢给第一个输入框（文件框），正文会被自动滚到底；
    // 这是查看为主的弹窗，强制回到顶部
    onMount: (m) => setTimeout(() => { const b = m.querySelector('.dlg-body'); if (b) b.scrollTop = 0; }, 90),
    body: `
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:16px">
        ${invTag(r.status)}
        <span class="tag info">${esc(INV_TYPE_TEXT[r.invoice_type] || '')}</span>
        ${Number(r.agent) === 1 ? '<span class="tag mute">主管代提</span>' : ''}
        <span class="hint">申请：${esc(r.applicant_name || '')} · ${esc((r.applied_at || '').slice(0, 16))}</span>
        ${r.status === 'issued' ? `<span class="hint">处理：${esc(r.handler_name || '')} · ${esc((r.handled_at || '').slice(0, 16))}</span>` : ''}
      </div>
      ${r.status === 'rejected' && r.reject_reason ? `<div class="banner warn" style="margin-bottom:14px">驳回原因：${esc(r.reject_reason)}</div>` : ''}
      ${r.status === 'issued' ? `<div class="banner ok" style="margin-bottom:14px">已开票：发票号 <b>${esc(r.invoice_no)}</b>${r.invoice_code ? ` · 代码 ${esc(r.invoice_code)}` : ''} · ${esc(r.invoice_date)} · ¥${money(r.invoice_amount)}</div>` : ''}

      <div class="sec">出库单</div>
      <div class="form-grid">
        <div><div class="hint">单据号</div><div><a class="mono" onclick="closeDialog();openDocDetail('out',${doc.id})">${esc(r.doc_sn)}</a></div></div>
        <div><div class="hint">单据日期</div><div class="num">${esc(doc.doc_date || '')}</div></div>
        <div><div class="hint">客户</div><div>${esc(r.customer_name || '')}</div></div>
        <div><div class="hint">金额</div><div class="num">不含税 ¥${money(r.amount)} + 税额 ¥${money(r.amount_tax)} = <b>¥${money(r.amount_total)}</b></div></div>
      </div>

      <div class="sec" style="margin-top:18px">开票资料</div>
      <div class="form-grid">
        ${infoRow('发票抬头', r.title)}
        ${infoRow('纳税人识别号', r.tax_no)}
        ${infoRow('注册地址', r.reg_addr)}
        ${infoRow('注册电话', r.reg_phone)}
        ${infoRow('开户银行', r.bank_name)}
        ${infoRow('银行账号', r.bank_account)}
      </div>
      ${r.remark ? `<div class="hint" style="margin-top:10px">备注：${esc(r.remark)}</div>` : ''}

      <div class="sec" style="margin-top:20px">发票文件</div>
      ${files || '<div class="hint" style="padding:6px 0">还没有上传发票文件。</div>'}
      ${canManage && r.status !== 'cancelled' ? `
        <div style="margin-top:10px;display:flex;align-items:center;gap:10px">
          <input type="file" id="inv-file" multiple accept=".pdf,.xml,.ofd,.png,.jpg,.jpeg"
            onchange="invPickFiles(this, ${r.id})" style="font-size:13px">
          <span class="hint">支持 PDF / XML / OFD / 图片，单个不超过 10MB</span>
        </div>` : ''}

      ${issueForm}
      ${rejectBox}

      ${items ? `<div class="sec" style="margin-top:22px">单据明细（开票内容参考）</div>
        <table class="items"><thead><tr><th style="width:96px">编号</th><th>物料</th><th style="width:150px">规格型号</th>
          <th class="r">数量</th><th class="r">含税单价</th><th class="r">含税金额</th></tr></thead>
          <tbody>${items}</tbody></table>` : ''}
    `,
    footer
  });

  // 打开详情就算「已看到结果」：销售的红点和看板待办要跟着消失
  if (r.status === 'issued') {
    refreshNavBadge();
    if (typeof refreshDashboardNow === 'function') refreshDashboardNow();
  }
}

function invSize(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  return (v / 1024 / 1024).toFixed(2) + ' MB';
}

function todayStrInv() {
  const d = new Date(Date.now() + 8 * 3600e3);
  return d.toISOString().slice(0, 10);
}

/* 下载 / 预览发票文件（接口要带 token，不能直接开新窗口） */
async function invFileOpen(fid, inline) {
  try {
    const res = await fetch(`/api/invoices/files/${fid}${inline ? '?inline=1' : ''}`, {
      headers: App.token ? { Authorization: 'Bearer ' + App.token } : {}
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.message || '文件打不开');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    if (inline && /pdf|image/.test(blob.type)) {
      window.open(url, '_blank');
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = 'invoice';
      a.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (e) { toast(e.message, 'err'); }
}

async function invFileDel(fid, reqId) {
  if (!confirm('删除这个发票文件？')) return;
  try {
    await api(`/invoices/files/${fid}`, 'DELETE');
    toast('已删除', 'ok');
    openInvDetail(reqId);
  } catch (e) { toast(e.message, 'err'); }
}

/* 选择文件 → 逐个读成 base64 上传（沿用系统现有上传方式，不引 multipart） */
async function invPickFiles(input, reqId) {
  const files = Array.from(input.files || []);
  if (!files.length) return;
  input.value = '';
  let ok = 0;
  for (const f of files) {
    if (f.size > 10 * 1024 * 1024) { toast(`${f.name} 超过 10MB，已跳过`, 'err'); continue; }
    try {
      const data = await new Promise((resolve, reject) => {
        const rd = new FileReader();
        rd.onload = () => resolve(rd.result);
        rd.onerror = () => reject(new Error('读取文件失败'));
        rd.readAsDataURL(f);
      });
      await api(`/invoices/${reqId}/files`, 'POST', { filename: f.name, data });
      ok++;
    } catch (e) { toast(`${f.name}：${e.message}`, 'err'); }
  }
  if (ok) toast(`已上传 ${ok} 个文件`, 'ok');
  openInvDetail(reqId);
}

async function invIssue(id) {
  const val = k => (document.getElementById(k) || {}).value || '';
  const body = {
    invoice_no: val('is-no'),
    invoice_code: val('is-code'),
    invoice_date: val('is-date'),
    invoice_amount: val('is-amount'),
    sync_customer: !!(document.getElementById('is-sync') || {}).checked
  };
  if (!body.invoice_no.trim()) return toast('请填写发票号码', 'err');
  try {
    const r = await api(`/invoices/${id}/issue`, 'POST', body);
    closeDialog();
    toast(`开票完成：${r.doc_sn} 已标记为已开票`, 'ok');
    if (App.route === 'invoices') loadInvList();
    if (App.route === 'out' && typeof loadDocList === 'function') loadDocList('out');
    refreshNavBadge();
    if (typeof refreshDashboardNow === 'function') refreshDashboardNow();
  } catch (e) { toast(e.message, 'err'); }
}

async function invReject(id) {
  const reason = ((document.getElementById('is-reason') || {}).value || '').trim();
  if (!reason) return toast('请填写驳回原因', 'err');
  try {
    await api(`/invoices/${id}/reject`, 'POST', { reason });
    closeDialog();
    toast('已驳回', 'ok');
    if (App.route === 'invoices') loadInvList();
    refreshNavBadge();
    if (typeof refreshDashboardNow === 'function') refreshDashboardNow();
  } catch (e) { toast(e.message, 'err'); }
}

async function invCancel(id) {
  if (!confirm('撤回这张开票申请？')) return;
  try {
    await api(`/invoices/${id}/cancel`, 'POST');
    closeDialog();
    toast('已撤回', 'ok');
    if (App.route === 'invoices') loadInvList();
    refreshNavBadge();
    if (typeof refreshDashboardNow === 'function') refreshDashboardNow();
  } catch (e) { toast(e.message, 'err'); }
}
