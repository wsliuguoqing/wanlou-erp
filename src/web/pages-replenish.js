/* 补货计划：近 N 天动销物料、日均销量、建议补货量、建议供应商（价格最低） */
'use strict';

const ReplenishState = { data: null, days: 30 };

page('replenish', () => {
  const f = filterState('replenish');
  const d = ReplenishState.data || { list: [], stats: {}, page: null };
  const rows = (d.list || []).map(r => `<tr>
    <td>${esc(r.brand || '')}</td>
    <td title="${esc(r.name)}"><b>${esc(r.name)}</b><br><small class="hint mono">${esc(r.code)}</small></td>
    <td title="${esc([r.model, r.spec].filter(Boolean).join(' · '))}">${esc([r.model, r.spec].filter(Boolean).join(' · '))}</td>
    <td class="r num">${esc(r.stock_text)}</td>
    <td class="r num">${esc(r.sold_text)}<br><small class="hint">${r.doc_count} 单</small></td>
    <td class="r num">${r.daily_qty} ${esc(r.sale_unit)}/天</td>
    <td class="r num">${r.safety_stock || 0}</td>
    <td class="r num"><b style="color:${r.suggest_qty > 0 ? 'var(--rust)' : 'var(--muted)'}">${esc(r.suggest_text)}</b></td>
    <td>${r.best_supplier
      ? `${esc(r.best_supplier)}<br><small class="hint">${money(r.best_price)} / ${esc(r.unit)} · 交期 ${r.lead_days} 天</small>`
      : '<span class="tag mute">未维护价格</span>'}</td>
    <td class="r num">${r.turnover_days === null ? '—' : r.turnover_days + ' 天'}</td>
    <td class="num hint" title="${esc(r.last_sale_date || '')}">${esc(r.last_sale_date || '')}</td>
    <td class="acts" style="white-space:normal">
      <button class="btn sm" onclick="openMaterialCompare(${r.material_id})">比价</button>
      ${can('inbound.create') ? `<button class="btn sm" onclick="go('in')">去进货</button>` : ''}
    </td>
  </tr>`);

  return `
    <h1 class="pg">补货计划</h1>
    <p class="pg-sub">按最近 ${d.days || ReplenishState.days} 天的实际出库量算日均销量，结合库存与供应商交期给出补货建议；建议供应商取价格表里该物料的最低价</p>
    <div class="stats">
      <div class="stat"><div class="stat-label">有动销的物料</div><div class="stat-val">${d.stats?.movingCount || 0}<span class="stat-unit">种</span></div>
        <div class="stat-sub">统计区间 ${esc(d.startDate || '')} 起</div></div>
      <div class="stat"><div class="stat-label">需要补货</div><div class="stat-val ${d.stats?.needCount ? 'red' : ''}">${d.stats?.needCount || 0}<span class="stat-unit">种</span></div></div>
      <div class="stat"><div class="stat-label">未维护供应商价格</div><div class="stat-val ${d.stats?.noSupplier ? 'red' : ''}">${d.stats?.noSupplier || 0}<span class="stat-unit">种</span></div>
        <div class="stat-sub">去「供应商价格表」补录</div></div>
      ${can('price.view') ? `<div class="stat"><div class="stat-label">预估采购金额</div><div class="stat-val" style="font-size:18px">${money(d.stats?.estimateTotal || 0)}</div>
        <div class="stat-sub">按最低价 × 建议量</div></div>` : ''}
    </div>
    <div class="bar">
      <select class="inp" style="width:120px" onchange="setFilter('replenish',{days:this.value});loadReplenish(true)">
        ${[7, 15, 30, 60, 90].map(n => `<option value="${n}" ${String(f.days || 30) === String(n) ? 'selected' : ''}>近 ${n} 天</option>`).join('')}
      </select>
      <input class="inp" style="width:200px" placeholder="物料名称 / 编号 / 品牌" id="rp-kw" value="${esc(f.keyword || '')}"
        onkeydown="if(event.key==='Enter')loadReplenish(true)">
      <select class="inp" style="width:160px" onchange="setFilter('replenish',{supplier_id:this.value});loadReplenish(true)">
        <option value="">全部建议供应商</option>
        ${(d.suppliers || []).map(s => `<option value="${s.id}" ${String(f.supplier_id || '') === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
      </select>
      <select class="inp" style="width:150px" onchange="setFilter('replenish',{sort:this.value});loadReplenish(true)">
        <option value="suggest" ${f.sort === 'suggest' || !f.sort ? 'selected' : ''}>按建议量排序</option>
        <option value="daily" ${f.sort === 'daily' ? 'selected' : ''}>按日均销量排序</option>
        <option value="stock" ${f.sort === 'stock' ? 'selected' : ''}>按库存从少到多</option>
        <option value="turnover" ${f.sort === 'turnover' ? 'selected' : ''}>按周转天数排序</option>
        <option value="name" ${f.sort === 'name' ? 'selected' : ''}>按名称排序</option>
      </select>
      <label class="hint"><input type="checkbox" ${f.only_moving === '0' ? '' : 'checked'}
        onchange="setFilter('replenish',{only_moving:this.checked?'1':'0'});loadReplenish(true)"> 只看有动销的</label>
      <button class="btn" onclick="loadReplenish(true)">查询</button>
      <div class="spacer"></div>
      <button class="btn" onclick="downloadApi('/replenish/export?days=${f.days || 30}&keyword=' + encodeURIComponent(filterState('replenish').keyword || ''),'补货计划.xlsx')">导出 Excel</button>
    </div>
    ${tableWrap([
      { label: '品牌' }, { label: '物料' }, { label: '型号规格' }, { label: '当前库存', r: 1 }, { label: '近 N 天销量', r: 1 },
      { label: '日均销量', r: 1 }, { label: '安全库存', r: 1 }, { label: '建议补货', r: 1 },
      { label: '建议供应商' }, { label: '周转天数', r: 1 }, { label: '最近出库' }, { label: '操作' }
    ], rows, '所选期间没有动销物料')}
    ${pagerBar('replenish', d.page, 'loadReplenish', '种')}`;
});
page('replenish').afterRender = () => loadReplenish();

async function loadReplenish(reset) {
  if (reset) {
    const f = filterState('replenish');
    f.keyword = document.getElementById('rp-kw')?.value ?? f.keyword ?? '';
    pgState('replenish').page = 1;
  }
  const f = filterState('replenish');
  try {
    const qs = new URLSearchParams({
      days: f.days || 30, keyword: f.keyword || '', supplier_id: f.supplier_id || '',
      sort: f.sort || 'suggest', only_moving: f.only_moving || '1',
      page: pgState('replenish').page, size: pgState('replenish').size
    });
    ReplenishState.data = await api('/replenish?' + qs);
    if (App.route === 'replenish') document.getElementById('page').innerHTML = PAGES.replenish();
  } catch (e) { toast(e.message, 'err'); }
}

/** 从补货计划直接看某物料的供应商比价 */
async function openMaterialCompare(materialId) {
  try {
    const d = await api('/supplier-prices/compare?material_id=' + materialId);
    const it = d.items[0];
    if (!it) return toast('没有找到该物料', 'err');
    const rows = it.prices.map(p => `<tr style="${p.isLowest ? 'background:#f2faf7' : ''}">
      <td>${esc(p.supplier_name)}</td>
      <td class="r num"><b>${money(p.price)}</b>${p.isLowest ? ' <span class="tag ok">最低</span>' : ''}</td>
      <td class="r num">${p.min_qty || 1}</td>
      <td class="num">${p.lead_days || 0} 天</td>
      <td class="num">${esc(p.effective_date || '')}</td>
      <td class="hint">${esc(p.remark || '')}</td>
    </tr>`).join('');
    openDialog({
      title: `${it.name} 供应商比价`,
      size: 'lg',
      // 这个比价框是从入库单表单里点出来的，必须叠在表单上面：
      // 否则会把正在填的单子整个销毁，关掉比价后填的内容全没了
      stack: true,
      body: `${it.prices.length ? tableWrap([{ label: '供应商' }, { label: '单价', r: 1 }, { label: '起订量', r: 1 },
        { label: '交期' }, { label: '生效日期' }, { label: '备注' }], rows, '没有报价') : '<div class="empty">该物料还没有维护供应商价格</div>'}`,
      footer: `<button class="btn" onclick="closeDialog()">关闭</button>
        ${can('price.manage') ? `<button class="btn primary" onclick="closeDialog();go('prices')">去维护价格</button>` : ''}`
    });
  } catch (e) { toast(e.message, 'err'); }
}
