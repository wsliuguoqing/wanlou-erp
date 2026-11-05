/* 合同页面：由报价单生成、A4 预览打印、导出 Word、电子签章与签章权限申请 */
'use strict';

const ContractState = { list: [], page: null, stats: {}, requests: [], signPerm: null, quoteOptions: [] };

const CONTRACT_STATUS_TAG = {
  draft: ['mute', '草稿'], pending_sign: ['wait', '待签章'], signed: ['ok', '已签章'], void: ['mute', '已作废']
};
function contractStatusTag(s) {
  const [cls, txt] = CONTRACT_STATUS_TAG[s] || ['mute', s || ''];
  return `<span class="tag ${cls}">${txt}</span>`;
}

/* ==================== 列表页 ==================== */
page('contracts', () => {
  const f = filterState('contracts');
  const rows = (ContractState.list || []).map(c => `<tr>
    <td><a onclick="openContractDetail(${c.id})">${esc(c.sn)}</a></td>
    <td class="num">${esc(c.contract_date)}</td>
    <td>${esc(c.customer_name || '—')}</td>
    <td>${esc(c.salesperson_name || c.creator_name || '')}</td>
    <td class="r num"><b>${money(c.amount)}</b></td>
    <td>${contractStatusTag(c.status)}</td>
    <td>${c.sign_status === 'signed'
      ? `<span class="tag ok">已签章</span><br><small class="hint mono">${esc(c.sign_no || '')}</small>`
      : '<span class="tag mute">未签章</span>'}</td>
    <td>
      <button class="btn sm" onclick="openContractDetail(${c.id})">查看</button>
      <button class="btn sm" onclick="printContract(${c.id})">打印</button>
    </td>
  </tr>`);

  const perm = ContractState.signPerm;
  const canSign = can('contract.sign');
  const banner = !canSign
    ? `<div class="banner warn" style="display:flex;align-items:center;gap:12px">
         <div style="flex:1">你当前<b>没有电子签章权限</b>，可以起草合同，但签章需要超级管理员开通。
         ${perm?.pending ? '已提交申请，等待审批。' : ''}</div>
         ${perm?.pending ? '<span class="tag wait">申请审批中</span>'
           : `<button class="btn sm primary" onclick="applySignPermission()">申请电子签章权限</button>`}
       </div>`
    : `<div class="banner">你已具备电子签章权限，可以在合同详情里直接签章。</div>`;

  const reqCard = can('user.manage') && (ContractState.requests || []).some(r => r.status === 'pending')
    ? `<div class="card pad" style="margin-bottom:14px">
        <div class="sec">待审批的电子签章申请</div>
        ${ContractState.requests.filter(r => r.status === 'pending').map(r => `
          <div style="display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--line-2)">
            <div style="flex:1"><b>${esc(r.name || r.username)}</b>
              <span class="tag info" style="margin-left:6px">${esc(r.roleName || r.role)}</span>
              <div class="hint">${esc(r.reason || '未填写申请理由')} · ${esc(r.created_at)}</div></div>
            <button class="btn sm primary" onclick="handleSignRequest(${r.id},true)">同意开通</button>
            <button class="btn sm" onclick="handleSignRequest(${r.id},false)">拒绝</button>
          </div>`).join('')}
        <div class="hint" style="margin-top:8px">开通是按角色生效的：同意后该角色下所有账号都能签章。</div>
      </div>` : '';

  return `
    <h1 class="pg">合同</h1>
    <p class="pg-sub">合同由报价单自动生成，可预览、导出 Word、一键打印 A4；签章需单独授权${App.user.role === 'sales' ? '（只显示你负责的合同）' : ''}</p>
    ${banner}
    ${reqCard}
    <div class="stats">
      <div class="stat"><div class="stat-label">合同总数</div><div class="stat-val">${ContractState.stats.allCount || 0}<span class="stat-unit">份</span></div>
        <div class="stat-sub">合计 ${money(ContractState.totalAmount || 0)}</div></div>
      <div class="stat"><div class="stat-label">待签章</div><div class="stat-val ${ContractState.stats.pendingSign ? 'red' : ''}">${ContractState.stats.pendingSign || 0}<span class="stat-unit">份</span></div></div>
      <div class="stat"><div class="stat-label">电子签章权限</div><div class="stat-val" style="font-size:16px">${canSign ? '已开通' : '未开通'}</div>
        <div class="stat-sub">${canSign ? '可直接签章' : '需向超管申请'}</div></div>
    </div>
    <div class="bar">
      <input class="inp" style="width:200px" placeholder="合同号 / 客户 / 标题" value="${esc(f.keyword || '')}" id="ct-kw"
        onkeydown="if(event.key==='Enter')loadContracts(document.getElementById('ct-kw').value)">
      <select class="inp" style="width:130px" onchange="setFilter('contracts',{status:this.value});loadContracts()">
        <option value="">全部状态</option>
        ${Object.entries(CONTRACT_STATUS_TAG).map(([k, v]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${v[1]}</option>`).join('')}
      </select>
      <input class="inp" type="date" style="width:148px" value="${esc(f.from || '')}" onchange="setFilter('contracts',{from:this.value});loadContracts()">
      <span class="hint">至</span>
      <input class="inp" type="date" style="width:148px" value="${esc(f.to || '')}" onchange="setFilter('contracts',{to:this.value});loadContracts()">
      <button class="btn" onclick="loadContracts(document.getElementById('ct-kw').value)">查询</button>
      <div class="spacer"></div>
      ${can('contract.create') ? `<button class="btn primary" onclick="openContractFromQuote()">＋ 由报价单生成合同</button>` : ''}
    </div>
    ${tableWrap([
      { label: '合同号' }, { label: '签订日期' }, { label: '客户' }, { label: '销售' },
      { label: '金额', r: 1 }, { label: '状态' }, { label: '签章' }, { label: '操作' }
    ], rows, '还没有合同，可以从报价单一键生成')}
    ${pagerBar('contracts', ContractState.page, 'loadContracts', '份')}`;
});
page('contracts').afterRender = () => { loadContracts(); loadSignPerm(); };

async function loadContracts(kw) {
  if (kw !== undefined) setFilter('contracts', { keyword: kw });
  const f = filterState('contracts');
  try {
    const qs = new URLSearchParams({
      keyword: f.keyword || '', status: f.status || '', from: f.from || '', to: f.to || '',
      page: pgState('contracts').page, size: pgState('contracts').size
    });
    const d = await api('/contracts?' + qs);
    ContractState.list = d.list;
    ContractState.page = d.page;
    ContractState.stats = d.stats;
    ContractState.totalAmount = d.totalAmount;
    if (can('user.manage')) {
      try { ContractState.requests = (await api('/sign-requests')).list; } catch { ContractState.requests = []; }
    }
    if (App.route === 'contracts') document.getElementById('page').innerHTML = PAGES.contracts();
  } catch (e) { toast(e.message, 'err'); }
}

async function loadSignPerm() {
  try {
    ContractState.signPerm = await api('/contracts/sign-permission');
    if (App.route === 'contracts') document.getElementById('page').innerHTML = PAGES.contracts();
  } catch (e) { /* 权限查询失败不阻塞列表 */ }
}

function applySignPermission() {
  promptDialog({
    title: '申请电子签章权限',
    label: '申请理由（超管审批时会看到）',
    value: '需要给客户签署销售合同',
    multiline: true,
    onOk: async (reason) => {
      try {
        await api('/contracts/sign-permission', 'POST', { reason });
        toast('申请已提交，等待超级管理员审批', 'ok');
        loadSignPerm(); loadContracts();
      } catch (e) { toast(e.message, 'err'); }
    }
  });
}

async function handleSignRequest(id, approve) {
  confirmDialog(approve ? '同意后该角色下所有账号都能签章，确定开通？' : '确定拒绝这次申请？', async () => {
    try {
      await api(`/sign-requests/${id}/handle`, 'POST', { approve });
      toast(approve ? '已开通电子签章权限' : '已拒绝', 'ok');
      await loadMe();     // 自己可能是被授权的角色，刷新权限
      loadContracts(); loadSignPerm();
    } catch (e) { toast(e.message, 'err'); }
  }, approve ? '同意开通' : '确认拒绝');
}

/* ==================== 由报价单生成 ==================== */
async function openContractFromQuote() {
  try {
    const d = await api('/quotes?page=1&size=100&status=sent');
    const d2 = await api('/quotes?page=1&size=100&status=accepted');
    const d3 = await api('/quotes?page=1&size=100&status=draft');
    const all = [...d.list, ...d2.list, ...d3.list].filter(q => !q.contract_id);
    ContractState.quoteOptions = all;
    const rows = all.map(q => `<tr>
      <td class="mono">${esc(q.sn)}</td>
      <td class="num">${esc(q.quote_date)}</td>
      <td>${esc(q.customer_name || '')}</td>
      <td class="r num">${money(q.total_amount)}</td>
      <td>${quoteStatusTag(q.status)}</td>
      <td><button class="btn sm primary" onclick="createContractFromQuote(${q.id})">生成合同</button></td>
    </tr>`).join('');
    openDialog({
      title: '选择报价单生成合同',
      size: 'lg',
      body: `<p class="hint">合同会带入报价单的客户、明细、金额（含优惠）。已生成过合同的报价单不再出现在列表里。</p>
        <div class="tw" style="max-height:56vh;margin-top:10px">
          <table><thead><tr><th>报价单号</th><th>日期</th><th>客户</th><th class="r">金额</th><th>状态</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">没有可生成合同的报价单</td></tr>'}</tbody></table>
        </div>`,
      footer: `<button class="btn" onclick="closeDialog()">关闭</button>`
    });
  } catch (e) { toast(e.message, 'err'); }
}

async function createContractFromQuote(quoteId) {
  try {
    const d = await api('/contracts', 'POST', { quote_id: quoteId });
    closeDialog();
    toast('合同已生成', 'ok');
    loadContracts();
    openContractDetail(d.id);
  } catch (e) { toast(e.message, 'err'); }
}

/* ==================== 详情 ==================== */
async function openContractDetail(id) {
  try {
    const c = await api('/contracts/' + id);
    const rows = c.items.map((it, i) => `<tr>
      <td class="num" style="color:var(--faint)">${i + 1}</td>
      <td><b>${esc(it.name)}</b>${it.brand ? `<br><small class="hint">${esc(it.brand)}</small>` : ''}</td>
      <td>${esc([it.model, it.spec].filter(Boolean).join(' · '))}</td>
      <td class="r num">${qty(it.qty)}</td>
      <td>${esc(it.unit || '')}</td>
      <td class="r num">${money(it.price)}</td>
      <td class="r num"><b>${money(it.amount)}</b></td>
    </tr>`).join('');

    const actions = [];
    actions.push(`<button class="btn" onclick="previewContract(${c.id})">预览 A4</button>`);
    actions.push(`<button class="btn" onclick="printContract(${c.id})">打印 A4</button>`);
    if (can('contract.export')) {
      actions.push(`<button class="btn" onclick="downloadApi('/contracts/${c.id}/export','销售合同_${esc(c.sn)}.docx')">导出 Word</button>`);
    }
    if (can('contract.edit') && ['draft', 'pending_sign'].includes(c.status)) {
      actions.push(`<button class="btn" onclick="submitContractSign(${c.id})">提交签章</button>`);
    }
    if (can('contract.sign') && c.status !== 'signed' && c.status !== 'void') {
      actions.push(`<button class="btn primary" onclick="signContract(${c.id})">电子签章</button>`);
    }
    if (c.status !== 'void' && c.status !== 'signed' && can('contract.edit')) {
      actions.push(`<button class="btn danger" onclick="voidContract(${c.id})">作废</button>`);
    }

    openDialog({
      title: `合同 ${c.sn}`,
      size: 'lg',
      body: `
        <div style="display:flex;gap:10px;align-items:center;margin-bottom:14px">
          ${contractStatusTag(c.status)}
          ${c.sign_status === 'signed' ? '<span class="tag ok">已签章</span>' : '<span class="tag mute">未签章</span>'}
          ${c.quote ? `<span class="hint">来源报价单 ${esc(c.quote.sn)}</span>` : ''}
        </div>
        <div class="form-grid" style="margin-bottom:16px">
          <div><div class="hint">客户</div><div>${esc(c.customer_name || '—')}</div></div>
          <div><div class="hint">签订日期</div><div class="num">${esc(c.contract_date)}</div></div>
          <div><div class="hint">销售</div><div>${esc(c.salesperson_name || c.creator_name || '')}</div></div>
          <div><div class="hint">金额</div><div><b>${money(c.amount)}</b></div></div>
          ${c.sign_status === 'signed' ? `<div><div class="hint">签章编号</div><div class="mono">${esc(c.sign_no || '')}</div></div>
          <div><div class="hint">签章时间</div><div class="num">${esc(c.signed_at || '')}</div></div>` : ''}
        </div>
        <div class="hint" style="margin-bottom:8px">大写：${esc(c.amount_words || '')}</div>
        <table class="items">
          <thead><tr><th></th><th>货物名称</th><th>型号 / 规格</th><th class="r">数量</th><th>单位</th><th class="r">单价</th><th class="r">金额</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="7" class="empty">没有明细</td></tr>'}</tbody>
        </table>
        <div class="form-grid" style="margin-top:16px">
          <div><div class="hint">交货期</div><div>${c.delivery_days || 7} 个工作日</div></div>
          <div><div class="hint">付款方式</div><div>${esc(c.pay_terms || '')}</div></div>
        </div>
        <div class="hint" style="margin-top:10px">质保：${esc(c.warranty || '')}</div>
        ${c.remark ? `<div class="hint" style="margin-top:6px">备注：${esc(c.remark)}</div>` : ''}`,
      footer: `${actions.join('')}<button class="btn" onclick="closeDialog()">关闭</button>`
    });
  } catch (e) { toast(e.message, 'err'); }
}

/** 合同 A4 版式（预览与打印共用） */
function contractA4(c) {
  const company = c.company || {};
  const items = c.items.map((it, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td>${esc(it.name)}${it.brand ? `<br><small class="hint">${esc(it.brand)}</small>` : ''}</td>
    <td>${esc([it.model, it.spec].filter(Boolean).join(' · '))}</td>
    <td class="r">${qty(it.qty)}</td>
    <td class="c">${esc(it.unit || '')}</td>
    <td class="r">${money(it.price)}</td>
    <td class="r">${money(it.amount)}</td>
  </tr>`).join('');
  const signed = c.sign_status === 'signed';
  return `
    <h2 style="letter-spacing:8px">销 售 合 同</h2>
    <div class="meta"><span>合同编号：${esc(c.sn)}</span><span>签订日期：${esc(c.contract_date)}</span></div>
    <div class="meta"><span>签订地点：${esc(company.address || '郑州')}</span><span>${c.quote ? '（对应报价单 ' + esc(c.quote.sn) + '）' : ''}</span></div>
    <table class="info" style="margin-top:8px">
      <tr><td class="k">甲方（供方）</td><td colspan="3"><b>${esc(company.name || '河南万楼商贸有限公司')}</b></td></tr>
      <tr><td class="k">地址 / 电话</td><td colspan="3">${esc(company.address || '')} ${esc(company.phone || '')}</td></tr>
      <tr><td class="k">税号</td><td colspan="3">${esc(company.tax_no || '')}</td></tr>
      <tr><td class="k">乙方（需方）</td><td colspan="3"><b>${esc(c.customer_name || '')}</b></td></tr>
      <tr><td class="k">联系人 / 电话</td><td colspan="3">${esc(c.customer?.contact || '')} ${esc(c.customer?.phone || '')}</td></tr>
      <tr><td class="k">地址</td><td colspan="3">${esc(c.customer?.address || '')}</td></tr>
    </table>
    <div class="terms"><p>经甲乙双方友好协商，就乙方向甲方采购下列货物达成如下协议：</p></div>
    <table class="grid">
      <thead><tr><th style="width:38px">序号</th><th>货物名称</th><th style="width:120px">型号 / 规格</th>
        <th style="width:52px">数量</th><th style="width:46px">单位</th><th style="width:66px">单价</th>
        <th style="width:78px">金额</th></tr></thead>
      <tbody>${items}</tbody>
    </table>
    <div class="totals">
      <div>合计金额：<b>${money(c.amount)}</b></div>
      <div class="words">金额大写：${esc(c.amount_words || '')}</div>
    </div>
    <div class="terms">
      <p>一、质量标准：甲方提供的货物应符合国家相关标准及生产厂家出厂标准，随货提供合格证或质保资料。</p>
      <p>二、交货方式：甲方于合同生效后 ${c.delivery_days || 7} 个工作日内发货，运输方式及运费由双方另行约定。</p>
      <p>三、付款方式：${esc(c.pay_terms || '款到发货，货款结清后安排发货。')}</p>
      <p>四、验收：乙方收到货物后应及时验收，如有数量或质量问题，应在收货后 7 日内书面通知甲方。</p>
      <p>五、质量保证：${esc(c.warranty || '按生产厂家标准执行，质保期内非人为损坏免费更换。')}</p>
      <p>六、违约责任：任何一方违约，应赔偿对方因此造成的直接损失；争议协商不成，可向合同签订地人民法院起诉。</p>
      <p>七、其他：${esc(c.remark || '本合同一式两份，甲乙双方各执一份，自双方签字盖章之日起生效。')}</p>
    </div>
    <table class="sign-table">
      <tr>
        <td>甲方（盖章）：${signed ? sealHtml() : ''}</td>
        <td>乙方（盖章）：</td>
      </tr>
      <tr>
        <td>${signed
          ? `签章编号：${esc(c.sign_no || '')}<br>签署时间：${esc(c.signed_at || '')}<br>签署人：${esc(c.signed_by_name || '')}`
          : '经办人：' + esc(c.salesperson_name || '') + '<br>（尚未电子签章）'}</td>
        <td>经办人：<br>日期：</td>
      </tr>
    </table>`;
}

async function previewContract(id) {
  try {
    const c = await api('/contracts/' + id);
    previewA4(`合同 ${c.sn} 预览`, contractA4(c),
      can('contract.export') ? `<button class="btn" onclick="downloadApi('/contracts/${c.id}/export','销售合同_${esc(c.sn)}.docx')">导出 Word</button>` : '');
  } catch (e) { toast(e.message, 'err'); }
}

async function printContract(id) {
  try {
    const c = await api('/contracts/' + id);
    printHtml(contractA4(c), `合同 ${c.sn}`);
  } catch (e) { toast(e.message, 'err'); }
}

function submitContractSign(id) {
  confirmDialog('提交后合同进入「待签章」，等待有签章权限的人签章。确定提交？', async () => {
    try {
      await api(`/contracts/${id}/status`, 'POST', { status: 'pending_sign' });
      toast('已提交，等待签章', 'ok');
      closeDialog();
      loadContracts();
    } catch (e) { toast(e.message, 'err'); }
  }, '提交签章');
}

function signContract(id) {
  promptDialog({
    title: '电子签章',
    label: '签章说明（可留空，会记录在合同里）',
    value: '',
    multiline: true,
    onOk: async (note) => {
      try {
        const d = await api(`/contracts/${id}/sign`, 'POST', { note });
        toast(`签章完成，签章编号 ${d.sign_no}`, 'ok');
        closeDialog();
        loadContracts();
      } catch (e) { toast(e.message, 'err'); }
    }
  });
}

function voidContract(id) {
  confirmDialog('作废后合同不能再签章，确定作废？', async () => {
    try {
      await api(`/contracts/${id}/status`, 'POST', { status: 'void' });
      toast('已作废', 'ok');
      closeDialog();
      loadContracts();
    } catch (e) { toast(e.message, 'err'); }
  }, '确认作废');
}
