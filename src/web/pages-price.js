/* 供应商物料价格表：价格维护、改价历史、按物料比价、模板导入导出 */
'use strict';

const PriceState = { tab: 'list', list: [], page: null, stats: {}, suppliers: [], materials: [], compare: [], imp: null, editing: null };

page('prices', () => {
  const f = filterState('prices');
  const tabs = `<div class="bar" style="margin-bottom:12px">
    <button class="btn ${PriceState.tab === 'list' ? 'primary' : ''}" onclick="switchPriceTab('list')">价格明细</button>
    <button class="btn ${PriceState.tab === 'compare' ? 'primary' : ''}" onclick="switchPriceTab('compare')">按物料比价</button>
  </div>`;

  if (PriceState.tab === 'compare') {
    const cmp = PriceState.compare || [];
    const blocks = cmp.map(it => {
      const rows = it.prices.map(p => `<tr style="${p.isLowest ? 'background:#f2faf7' : ''}">
        <td>${esc(p.supplier_name)}</td>
        <td class="r num"><b>${money(p.price)}</b>${p.isLowest ? ' <span class="tag ok">最低</span>' : ''}</td>
        <td class="r num">${p.min_qty || 1}</td>
        <td class="num">${p.lead_days || 0} 天</td>
        <td class="num">${esc(p.effective_date || '')}</td>
        <td class="num">${esc(p.updated_at || '')}</td>
        <td class="hint">${esc(p.remark || '')}</td>
      </tr>`).join('');
      return `<div class="card pad" style="margin-bottom:12px">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
          ${it.brand ? `<span class="tag">${esc(it.brand)}</span>` : ''}
          <b>${esc(it.name)}</b>
          <span class="hint mono">${esc(it.code)}</span>
          <span class="hint">${esc([it.model, it.spec].filter(Boolean).join(' · '))}</span>
          <div class="spacer"></div>
          ${it.lowest
            ? `<span class="hint">建议渠道：<b style="color:var(--brand)">${esc(it.lowest.supplier_name)}</b> ${money(it.lowest.price)} / ${esc(it.unit || '')}</span>`
            : '<span class="hint">暂无报价</span>'}
        </div>
        ${it.prices.length ? `<table class="items">
          <thead><tr><th>供应商</th><th class="r">单价</th><th class="r">起订量</th><th>交期</th><th>生效日期</th><th>更新时间</th><th>备注</th></tr></thead>
          <tbody>${rows}</tbody></table>` : '<div class="hint">该物料还没有维护供应商价格</div>'}
      </div>`;
    }).join('');
    return `
      <h1 class="pg">供应商价格表 · 比价</h1>
      <p class="pg-sub">输入物料名称 / 编号 / 型号，列出各供应商报价，最低价排在最前</p>
      ${tabs}
      <div class="bar">
        <input class="inp" style="width:280px" placeholder="搜索物料，例如 冷缩终端 / M0001 / 10kV" id="pc-kw"
          value="${esc(f.compare_kw || '')}" onkeydown="if(event.key==='Enter')loadCompare(document.getElementById('pc-kw').value)">
        <button class="btn primary" onclick="loadCompare(document.getElementById('pc-kw').value)">比价</button>
        <span class="hint">留空则显示最近维护过价格的物料</span>
      </div>
      ${blocks || '<div class="card"><div class="empty">没有比价结果，换个关键词试试</div></div>'}`;
  }

  const rows = (PriceState.list || []).map(p => `<tr>
    <td>${esc(p.brand || '')}</td>
    <td>${esc(p.material_name || '')}<br><small class="hint mono">${esc(p.material_code || '')}</small></td>
    <td>${materialModelSpec(p)}</td>
    <td>${esc(p.supplier_name || '')}</td>
    <td class="r num"><b>${money(p.price)}</b>${p.isLowest ? ' <span class="tag ok">最低</span>' : ''}</td>
    <td class="r num">${p.min_qty || 1} ${esc(p.unit || '')}</td>
    <td class="num">${p.lead_days || 0} 天</td>
    <td class="num">${esc(p.effective_date || '')}</td>
    <td class="num hint">${esc(p.updated_at || '')}</td>
    <td>
      ${can('price.manage') ? `<button class="btn sm" onclick="editPrice(${p.id})">改价</button>` : ''}
      <button class="btn sm" onclick="openPriceHistory(${p.id})">历史</button>
      ${can('price.manage') ? `<button class="btn sm danger" onclick="delPrice(${p.id})">删除</button>` : ''}
    </td>
  </tr>`);

  return `
    <h1 class="pg">供应商物料价格表</h1>
    <p class="pg-sub">同一供应商同一物料保留一条当前价，改价自动留痕；进货时按这里的最低价推荐渠道</p>
    ${tabs}
    <div class="stats">
      <div class="stat"><div class="stat-label">价格记录</div><div class="stat-val">${PriceState.stats.count || 0}<span class="stat-unit">条</span></div></div>
      <div class="stat"><div class="stat-label">已维护供应商</div><div class="stat-val">${PriceState.stats.supplierCount || 0}<span class="stat-unit">家</span></div></div>
      <div class="stat"><div class="stat-label">已维护物料</div><div class="stat-val">${PriceState.stats.materialCount || 0}<span class="stat-unit">种</span></div></div>
    </div>
    <div class="bar">
      <input class="inp" style="width:220px" placeholder="物料 / 供应商 / 编号" value="${esc(f.keyword || '')}" id="pr-kw"
        onkeydown="if(event.key==='Enter')loadPrices(document.getElementById('pr-kw').value)">
      <select class="inp" style="width:170px" onchange="setFilter('prices',{supplier_id:this.value});loadPrices()">
        <option value="">全部供应商</option>
        ${(PriceState.suppliers || []).map(s => `<option value="${s.id}" ${String(f.supplier_id || '') === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
      </select>
      <button class="btn" onclick="loadPrices(document.getElementById('pr-kw').value)">查询</button>
      <div class="spacer"></div>
      <button class="btn" onclick="downloadApi('/supplier-prices/export','供应商物料价格表.xlsx')">导出 Excel</button>
      ${can('price.manage') ? `<button class="btn" onclick="downloadApi('/supplier-prices/template','供应商物料价格表模板.xlsx')">下载模板</button>
      <button class="btn" onclick="openPriceImport()">批量导入</button>
      <button class="btn primary" onclick="editPrice()">＋ 新增价格</button>` : ''}
    </div>
    ${tableWrap([
      { label: '品牌' }, { label: '物料' }, { label: '型号规格' }, { label: '供应商' }, { label: '单价', r: 1 },
      { label: '起订量', r: 1 }, { label: '交期' }, { label: '生效日期' }, { label: '更新时间' }, { label: '操作' }
    ], rows, '还没有维护价格，点右上角新增')}
    ${pagerBar('prices', PriceState.page, 'loadPrices', '条')}`;
});
page('prices').afterRender = () => { loadPrices(); };

function switchPriceTab(tab) {
  PriceState.tab = tab;
  if (App.route === 'prices') document.getElementById('page').innerHTML = PAGES.prices();
  if (tab === 'compare' && !(PriceState.compare || []).length) loadCompare('');
}

async function loadPrices(kw) {
  if (kw !== undefined) setFilter('prices', { keyword: kw });
  const f = filterState('prices');
  try {
    const qs = new URLSearchParams({
      keyword: f.keyword || '', supplier_id: f.supplier_id || '',
      page: pgState('prices').page, size: pgState('prices').size
    });
    const d = await api('/supplier-prices?' + qs);
    PriceState.list = d.list;
    PriceState.page = d.page;
    PriceState.stats = d.stats;
    PriceState.suppliers = d.suppliers;
    if (App.route === 'prices') document.getElementById('page').innerHTML = PAGES.prices();
  } catch (e) { toast(e.message, 'err'); }
}

async function loadCompare(kw) {
  if (kw !== undefined) setFilter('prices', { compare_kw: kw });
  try {
    const f = filterState('prices');
    const d = await api('/supplier-prices/compare?keyword=' + encodeURIComponent(f.compare_kw || ''));
    PriceState.compare = d.items;
    if (App.route === 'prices') document.getElementById('page').innerHTML = PAGES.prices();
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------- 新增 / 改价 ---------- */
async function editPrice(id) {
  try {
    if (!PriceState.materials.length) PriceState.materials = (await api('/materials?all=1')).list;
    if (!PriceState.suppliers.length) PriceState.suppliers = (await api('/suppliers?all=1')).list;
    const p = id ? (PriceState.list || []).find(x => x.id === id) : {};
    PriceState.editing = id || null;
    // 供应商 300+、物料 900+，两个长列表都换成可搜索下拉；名字和编号都能搜到
    ssRegister('price-supplier', PriceState.suppliers.map(s => ({
      id: s.id, label: s.name, sub: s.contact || s.phone || ''
    })), null, { word: '供应商' });
    ssRegister('price-material', PriceState.materials.map(m => ({
      id: m.id, label: m.name, sub: m.code || ''
    })), null, { word: '物料' });
    openDialog({
      title: id ? '修改供应商价格' : '新增供应商价格',
      body: `<div class="form-grid">
        <div class="field"><label>供应商 *</label>
          ${ssHtml('price-supplier', {
            value: p.supplier_id, valueId: 'sp-supplier',
            placeholder: '点击选择，或输入供应商名称搜索'
          })}</div>
        <div class="field"><label>物料 *</label>
          ${ssHtml('price-material', {
            value: p.material_id, valueId: 'sp-material',
            placeholder: '输入名称或编号搜索'
          })}</div>
        <div class="field"><label>单价（元）*</label>
          <input class="inp num" id="sp-price" type="number" min="0" step="0.0001" value="${p.price ?? ''}"
            oninput="onlyPositive(this,4)"></div>
        <div class="field"><label>最小起订量</label>
          <input class="inp num" id="sp-min" type="number" min="1" step="1" value="${p.min_qty ?? 1}"
            oninput="onlyPositive(this,0)"></div>
        <div class="field"><label>交期（天）</label>
          <input class="inp num" id="sp-lead" type="number" min="0" step="1" value="${p.lead_days ?? 0}"
            oninput="onlyPositive(this,0)"></div>
        <div class="field"><label>生效日期</label>
          <input class="inp" id="sp-date" type="date" value="${esc(p.effective_date || todayStr())}"></div>
        <div class="field" style="grid-column:1/-1"><label>备注</label>
          <input class="inp" id="sp-remark" value="${esc(p.remark || '')}" placeholder="如：含税含运、批量优惠条件"></div>
      </div>
      <div class="hint" style="margin-top:12px">同一供应商同一物料只保留一条价格，再次录入等于改价，系统会自动记一条历史。</div>`,
      footer: `<button class="btn" onclick="closeDialog()">取消</button>
        <button class="btn primary" onclick="savePrice(${id || 0})">保存</button>`
    });
  } catch (e) { toast(e.message, 'err'); }
}

async function savePrice(id) {
  // 手输名称后直接点保存：先按名字兜一次，避免因为没点中选项而白填
  const sBox = document.querySelector('.ss[data-key="price-supplier"]');
  const mBox = document.querySelector('.ss[data-key="price-material"]');
  if (sBox) ssResolve(sBox);
  if (mBox) ssResolve(mBox);
  const body = {
    supplier_id: Number(document.getElementById('sp-supplier').value) || '',
    material_id: Number(document.getElementById('sp-material').value) || '',
    price: document.getElementById('sp-price').value,
    min_qty: document.getElementById('sp-min').value,
    lead_days: document.getElementById('sp-lead').value,
    effective_date: document.getElementById('sp-date').value,
    remark: document.getElementById('sp-remark').value
  };
  if (!body.supplier_id) return toast('请选择供应商', 'err');
  if (!body.material_id) return toast('请选择物料', 'err');
  if (!(Number(body.price) > 0)) return toast('请填写有效单价', 'err');
  try {
    if (id) await api('/supplier-prices/' + id, 'PUT', body);
    else await api('/supplier-prices', 'POST', body);
    closeDialog();
    toast('已保存', 'ok');
    loadPrices();
    if (PriceState.tab === 'compare') loadCompare();
  } catch (e) { toast(e.message, 'err'); }
}

function delPrice(id) {
  confirmDialog('确定删除这条供应商价格？删除后比价和补货建议里不再出现该报价。', async () => {
    try {
      await api('/supplier-prices/' + id, 'DELETE');
      toast('已删除', 'ok');
      loadPrices();
    } catch (e) { toast(e.message, 'err'); }
  }, '确认删除');
}

async function openPriceHistory(priceId) {
  try {
    const d = await api('/supplier-prices/history?price_id=' + priceId);
    const rows = d.list.map(l => `<tr>
      <td class="num">${esc(l.changed_at || '')}</td>
      <td>${esc(l.supplier_name || '')}</td>
      <td>${esc(l.material_name || '')}</td>
      <td class="r num">${l.old_price === null ? '—' : money(l.old_price)}</td>
      <td class="r num"><b>${money(l.new_price)}</b></td>
      <td class="hint">${esc(l.user_name || '')} ${esc(l.remark || '')}</td>
    </tr>`).join('');
    openDialog({
      title: '改价历史',
      size: 'lg',
      body: tableWrap([{ label: '时间' }, { label: '供应商' }, { label: '物料' }, { label: '原价', r: 1 },
        { label: '新价', r: 1 }, { label: '操作人 / 备注' }], rows, '没有改价记录'),
      footer: `<button class="btn" onclick="closeDialog()">关闭</button>`
    });
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------- 批量导入 ---------- */
function openPriceImport() {
  PriceState.imp = { filename: '', content: '', preview: null };
  openDialog({
    title: '批量导入供应商物料价格表',
    size: 'lg',
    body: `<p class="hint">先下载模板，按「供应商名称 / 物料编号或名称 / 单价」填好，再选择文件检查。同一供应商同一物料会直接改价，并留下历史。</p>
      <div class="field" style="margin-top:12px"><label>选择文件（.xlsx / .csv）</label>
        <input class="inp" type="file" id="pi-file" accept=".xlsx,.csv" onchange="readPriceImportFile(this)"></div>
      <div id="pi-preview" style="margin-top:12px"></div>`,
    footer: `<button class="btn" onclick="closeDialog()">取消</button>
      <button class="btn" onclick="downloadApi('/supplier-prices/template','供应商物料价格表模板.xlsx')">下载模板</button>
      <button class="btn" id="pi-check" disabled onclick="checkPriceImport()">检查文件</button>`
  });
}

function readPriceImportFile(input) {
  const file = input.files?.[0];
  const btn = document.getElementById('pi-check');
  const box = document.getElementById('pi-preview');
  if (!file) return;
  if (file.size > 15 * 1024 * 1024) {
    PriceState.imp.content = '';
    if (btn) btn.disabled = true;
    if (box) box.innerHTML = '<div class="banner warn">文件超过 15MB，请拆分后导入</div>';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    PriceState.imp.filename = file.name;
    PriceState.imp.content = String(reader.result || '').split(',')[1] || '';
    PriceState.imp.preview = null;
    if (btn) btn.disabled = !PriceState.imp.content;
    if (box) box.innerHTML = `<div class="banner">已选择 ${esc(file.name)}（${(file.size / 1024).toFixed(1)} KB），点「检查文件」预览。</div>`;
  };
  reader.onerror = () => { if (box) box.innerHTML = '<div class="banner warn">读取文件失败</div>'; };
  reader.readAsDataURL(file);
}

async function checkPriceImport() {
  const imp = PriceState.imp;
  if (!imp?.content) return toast('请先选择文件', 'err');
  const box = document.getElementById('pi-preview');
  if (box) box.innerHTML = '<div class="hint">正在检查…</div>';
  try {
    const d = await api('/supplier-prices/import', 'POST', { filename: imp.filename, content: imp.content, dryRun: true });
    imp.preview = d;
    if (d.errors?.length) {
      if (box) box.innerHTML = `<div class="banner warn">有 ${d.errors.length} 处需要处理：</div>
        <ul style="max-height:200px;overflow:auto;font-size:12px">${d.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>`;
      return;
    }
    const rows = d.rows.map((r, i) => `<tr>
      <td class="num" style="color:var(--faint)">${i + 1}</td>
      <td>${esc(r.supplier_name)}</td>
      <td>${esc(r.material_name)}</td>
      <td class="r num">${r.old_price === null ? '<span class="hint">新增</span>' : money(r.old_price)}</td>
      <td class="r num"><b>${money(r.price)}</b></td>
      <td class="num">${r.lead_days || 0} 天</td>
    </tr>`).join('');
    if (box) box.innerHTML = `<div class="banner">共 ${d.rows.length} 行：新增 ${d.added} 条，改价 ${d.updated} 条。</div>
      <div class="tw" style="max-height:42vh"><table>
        <thead><tr><th></th><th>供应商</th><th>物料</th><th class="r">原价</th><th class="r">新价</th><th>交期</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`;
    const footer = document.querySelector('#modal-root .dlg-foot');
    if (footer) footer.innerHTML = `<button class="btn" onclick="closeDialog()">取消</button>
      <button class="btn" onclick="downloadApi('/supplier-prices/template','供应商物料价格表模板.xlsx')">下载模板</button>
      <button class="btn" onclick="checkPriceImport()">重新检查</button>
      <button class="btn primary" onclick="confirmPriceImport()">确认导入 ${d.rows.length} 行</button>`;
  } catch (e) {
    if (box) box.innerHTML = `<div class="banner warn">检查失败：${esc(e.message)}</div>`;
  }
}

async function confirmPriceImport() {
  const imp = PriceState.imp;
  if (!imp?.preview || imp.preview.errors?.length) return toast('请先检查文件', 'err');
  try {
    const d = await api('/supplier-prices/import', 'POST', { filename: imp.filename, content: imp.content, dryRun: false });
    closeDialog();
    toast(`导入完成：新增 ${d.added} 条，改价 ${d.updated} 条`, 'ok');
    loadPrices();
  } catch (e) { toast(e.message, 'err'); }
}
