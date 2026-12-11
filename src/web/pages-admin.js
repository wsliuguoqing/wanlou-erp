/* 系统管理页面：员工、角色权限、操作日志、系统设置、我的账号 */
'use strict';

const AdminState = { users: [], roles: null, logs: [], settings: {}, seal: { image: '', size_mm: 40 } };

/* ==================== 员工管理 ==================== */
page('users', () => {
  const rows = (AdminState.users || []).map(u => `<tr>
    <td class="mono">${esc(u.username)}</td>
    <td>${esc(u.name)}</td>
    <td class="mono">${esc(u.employee_no || '—')}</td>
    <td><span class="tag ${u.role === 'admin' ? 'no' : 'info'}">${ROLE_NAME[u.role] || u.role}</span></td>
    <td class="num">${esc(u.phone || '')}</td>
    <td>${u.status ? '<span class="tag ok">启用</span>' : '<span class="tag mute">停用</span>'}</td>
    <td class="num">${esc(u.last_login_at || '从未登录')}</td>
    <td>
      <button class="btn sm" onclick="editUser(${u.id})">编辑</button>
      <button class="btn sm" onclick="resetPwd(${u.id},'${esc(u.username)}')">重置密码</button>
      <button class="btn sm" onclick="toggleUser(${u.id},${u.status ? 0 : 1},'${esc(u.username)}')">${u.status ? '停用' : '启用'}</button>
      ${u.role !== 'admin' ? `<button class="btn sm danger" onclick="delUser(${u.id},'${esc(u.username)}')">删除</button>` : ''}
    </td>
  </tr>`);
  return `
    <h1 class="pg">员工管理</h1>
    <p class="pg-sub">只有超级管理员可以管理员工账号。新增员工时设定初始密码，员工登录后可自行修改。</p>
    <div class="bar">
      <input class="inp" style="width:200px" placeholder="搜索账号、姓名、工号、电话" id="u-kw" onkeydown="if(event.key==='Enter')loadUsers(this.value)">
      <select class="inp" style="width:140px" id="u-role" onchange="loadUsers(document.getElementById('u-kw').value)">
        <option value="">全部角色</option>
        ${Object.entries(ROLE_NAME).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
      </select>
      <button class="btn" onclick="loadUsers(document.getElementById('u-kw').value)">搜索</button>
      <div class="spacer"></div>
      <button class="btn primary" onclick="editUser()">＋ 新增员工</button>
    </div>
    ${tableWrap([{ label: '账号' }, { label: '姓名' }, { label: '工号' }, { label: '角色' }, { label: '电话' }, { label: '状态' }, { label: '最后登录' }, { label: '操作' }],
      rows, '还没有员工')}`;
});
page('users').afterRender = () => loadUsers();

async function loadUsers(kw = '') {
  const role = document.getElementById('u-role')?.value || '';
  try {
    const d = await api(`/users?keyword=${encodeURIComponent(kw)}&role=${role}`);
    AdminState.users = d.list;
    if (App.route === 'users') document.getElementById('page').innerHTML = PAGES.users();
  } catch (e) { toast(e.message, 'err'); }
}

function editUser(id) {
  const u = id ? AdminState.users.find(x => x.id === id) : {};
  openDialog({
    title: id ? '编辑员工' : '新增员工',
    body: `<div class="form-grid">
      <div class="field"><label>登录账号 *</label>
        <input class="inp" id="u-username" value="${esc(u.username || '')}" ${id ? 'readonly' : ''} placeholder="字母或数字，3-20位"></div>
      <div class="field"><label>姓名 *</label><input class="inp" id="u-name" value="${esc(u.name || '')}"></div>
      <div class="field"><label>员工工号 *</label><input class="inp" id="u-employee-no" value="${esc(u.employee_no || '')}" placeholder="用于生成出库单号"></div>
      <div class="field"><label>角色 *</label>
        <select class="inp" id="u-role-sel">
          ${Object.entries(ROLE_NAME).map(([k, v]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select></div>
      <div class="field"><label>手机号</label><input class="inp" id="u-phone" value="${esc(u.phone || '')}"
        placeholder="11 位手机号" maxlength="11" oninput="onlyMobile(this)"></div>
      ${!id ? `<div class="field"><label>初始密码 *</label><input class="inp" id="u-pwd" value="123456" placeholder="至少6位"></div>` : ''}
    </div>
    <div class="hint" style="margin-top:12px">角色决定这个账号能看什么、能做什么。可在「角色权限」页面调整各角色的具体权限。</div>`,
    footer: `<button class="btn" onclick="closeDialog()">取消</button>
      <button class="btn primary" onclick="saveUser(${id || 0})">保存</button>`
  });
}

async function saveUser(id) {
  const body = {
    name: document.getElementById('u-name').value.trim(),
    employee_no: document.getElementById('u-employee-no').value.trim(),
    role: document.getElementById('u-role-sel').value,
    phone: document.getElementById('u-phone').value
  };
  if (!id) {
    body.username = document.getElementById('u-username').value.trim();
    body.password = document.getElementById('u-pwd').value;
    if (!body.username) return toast('请填写登录账号', 'err');
    if (!body.password || body.password.length < 6) return toast('初始密码至少 6 位', 'err');
  }
  if (!body.name) return toast('请填写姓名', 'err');
  if (!body.employee_no) return toast('请填写员工工号', 'err');
  try {
    if (id) await api('/users/' + id, 'PUT', body);
    else await api('/users', 'POST', body);
    closeDialog(); toast('已保存', 'ok'); loadUsers();
  } catch (e) { toast(e.message, 'err'); }
}

function resetPwd(id, username) {
  promptDialog({
    title: `重置 ${username} 的密码`, label: '新密码（至少6位）', value: '123456',
    onOk: async (pwd) => {
      if (!pwd || pwd.length < 6) return toast('密码至少 6 位', 'err');
      try {
        await api(`/users/${id}/reset-password`, 'POST', { password: pwd });
        toast(`密码已重置为 ${pwd}`, 'ok');
      } catch (e) { toast(e.message, 'err'); }
    }
  });
}

async function toggleUser(id, status, username) {
  confirmDialog(`确定${status ? '启用' : '停用'}账号「${username}」？`, async () => {
    try { await api(`/users/${id}/status`, 'POST', { status }); toast('已更新', 'ok'); loadUsers(); }
    catch (e) { toast(e.message, 'err'); }
  });
}

function delUser(id, username) {
  confirmDialog(`确定删除账号「${username}」？有单据记录的账号无法删除，请改为停用。`, async () => {
    try { await api('/users/' + id, 'DELETE'); toast('已删除', 'ok'); loadUsers(); }
    catch (e) { toast(e.message, 'err'); }
  }, '确认删除');
}

/* ==================== 角色权限 ==================== */
const PERM_GROUP = {
  outbound: '出库单', inbound: '入库单', sret: '销售退货', pret: '采购退货',
  customer: '客户', supplier: '供应商', material: '物料', warehouse: '仓库',
  inventory: '库存', check: '盘点', report: '报表', ar: '应收', ap: '应付',
  payment: '收付款', cost: '成本利润', user: '员工', log: '日志',
  setting: '系统设置', backup: '备份', migration: '迁移'
};
const PERM_ACTION = {
  view: '查看', create: '新增', edit: '编辑', delete: '删除', audit: '审核',
  void: '作废', invoice: '开票', pay: '付款', manage: '管理', receive: '收款'
};

page('roles', () => {
  const roles = ['sales', 'purchaser', 'finance', 'manager', 'admin'];
  return `
    <h1 class="pg">角色权限</h1>
    <p class="pg-sub">勾选每个角色可以做什么。超级管理员拥有全部权限且不可修改。</p>
    <div class="bar">
      ${roles.map(r => `<button class="btn ${window._curRole === r ? 'primary' : ''}" onclick="window._curRole='${r}';loadRoleEditor('${r}')">${ROLE_NAME[r]}</button>`).join('')}
    </div>
    <div id="role-editor"><div class="empty">选择上方角色开始配置</div></div>`;
});
page('roles').afterRender = () => {
  if (!window._curRole) window._curRole = 'sales';
  loadRoleEditor(window._curRole);
};

async function loadRoleEditor(role) {
  try {
    const d = await api('/roles');
    const enabled = new Set(d.roles[role].permissions);
    const all = d.allPermissions;
    const grouped = {};
    for (const p of all) {
      const [mod, act] = p.split('.');
      grouped[mod] = grouped[mod] || [];
      grouped[mod].push({ perm: p, act });
    }
    const isAdmin = role === 'admin';
    const html = `
      <div class="card pad">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
          <b style="font-size:14px">${ROLE_NAME[role]}</b>
          ${isAdmin ? '<span class="tag no">超级管理员拥有全部权限</span>' : ''}
          <div class="spacer"></div>
          ${!isAdmin ? `<button class="btn sm" onclick="resetRole('${role}')">恢复默认</button>` : ''}
        </div>
        ${Object.entries(grouped).map(([mod, list]) => `
          <div style="margin-bottom:16px">
            <div class="hint" style="margin-bottom:6px;font-weight:600;color:var(--text)">${PERM_GROUP[mod] || mod}</div>
            <div class="perm-grid">
              ${list.map(({ perm, act }) => `
                <label class="perm-item ${isAdmin ? 'locked' : ''}">
                  <input type="checkbox" value="${perm}" ${enabled.has(perm) || isAdmin ? 'checked' : ''} ${isAdmin ? 'disabled' : ''}>
                  <span>${PERM_ACTION[act] || act}<small>${perm}</small></span>
                </label>`).join('')}
            </div>
          </div>`).join('')}
        ${!isAdmin ? `<div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px">
          <button class="btn primary" onclick="saveRole('${role}')">保存权限</button></div>` : ''}
      </div>`;
    const el = document.getElementById('role-editor');
    if (el) el.innerHTML = html;
  } catch (e) { toast(e.message, 'err'); }
}

async function saveRole(role) {
  const checks = [...document.querySelectorAll('#role-editor input[type=checkbox]:checked')];
  const permissions = checks.map(c => c.value);
  try {
    await api('/roles/' + role, 'PUT', { permissions });
    toast('权限已保存，相关用户下次操作立即生效', 'ok');
    App.perms = new Set((await api('/auth/me')).permissions);
    render();
  } catch (e) { toast(e.message, 'err'); }
}

async function resetRole(role) {
  confirmDialog(`确定把「${ROLE_NAME[role]}」的权限恢复为系统默认？`, async () => {
    try { await api(`/roles/${role}/reset`, 'POST'); toast('已恢复默认', 'ok'); loadRoleEditor(role); }
    catch (e) { toast(e.message, 'err'); }
  });
}

/* ==================== 操作日志 ==================== */
page('oplogs', () => {
  const f = filterState('oplogs');
  const rows = (AdminState.logs || []).map(l => `<tr>
    <td class="num">${esc(l.created_at)}</td>
    <td>${esc(l.username || '')}</td>
    <td><span class="tag info">${esc(l.action || '')}</span></td>
    <td>${esc(l.module || '')}</td>
    <td class="hint" style="white-space:normal;max-width:420px">${esc(l.detail || '')}</td>
    <td class="mono">${esc(l.ip || '')}</td>
  </tr>`);
  return `
    <h1 class="pg">操作日志</h1>
    <p class="pg-sub">记录谁在什么时间做了什么，出问题时用来追溯</p>
    <div class="bar">
      <input class="inp" style="width:220px" placeholder="搜索操作人、动作、内容" id="lg-kw" value="${esc(f.keyword || '')}"
        onkeydown="if(event.key==='Enter')loadOpLogs(true)">
      <button class="btn" onclick="loadOpLogs(true)">搜索</button>
    </div>
    ${tableWrap([{ label: '时间' }, { label: '操作人' }, { label: '动作' }, { label: '模块' }, { label: '详情' }, { label: 'IP' }],
      rows, '没有日志')}
    ${pagerBar('oplogs', AdminState.logPage, 'loadOpLogs')}`;
});
page('oplogs').afterRender = () => loadOpLogs();

async function loadOpLogs(reset) {
  if (reset) setFilter('oplogs', { keyword: document.getElementById('lg-kw')?.value || '' });
  const f = filterState('oplogs');
  try {
    const d = await api('/logs?keyword=' + encodeURIComponent(f.keyword || '') + '&' + pgQuery('oplogs'));
    AdminState.logs = d.list;
    AdminState.logPage = d.page;
    if (App.route === 'oplogs') document.getElementById('page').innerHTML = PAGES.oplogs();
  } catch (e) { toast(e.message, 'err'); }
}

/* ==================== 系统设置 ==================== */
page('settings', () => {
  const s = AdminState.settings || {};
  const seal = AdminState.seal || { image: '', size_mm: 40 };
  return `
    <h1 class="pg">系统设置</h1>
    <p class="pg-sub">公司信息会打印在单据上；单号前缀修改后只影响新单据</p>
    <div class="card pad" style="margin-bottom:16px">
      <div class="sec">公司信息</div>
      <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr))">
        <div class="field"><label>公司名称</label><input class="inp" id="st-company" value="${esc(s.company_name || '')}"></div>
        <div class="field"><label>联系电话</label><input class="inp" id="st-phone" value="${esc(s.company_phone || '')}"></div>
        <div class="field"><label>税号</label><input class="inp" id="st-tax" value="${esc(s.tax_no || '')}"></div>
        <div class="field" style="grid-column:1/-1"><label>公司地址</label><input class="inp" id="st-addr" value="${esc(s.company_address || '')}"></div>
      </div>
    </div>
    <div class="card pad" style="margin-bottom:16px">
      <div class="sec">单据编号前缀</div>
      <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">
        <div class="field"><label>入库单</label><input class="inp" id="st-p-in" value="${esc(s.sn_prefix_IN || 'RK')}"></div>
        <div class="field"><label>出库单</label><input class="inp" id="st-p-out" value="${esc(s.sn_prefix_OUT || 'CK')}"></div>
        <div class="field"><label>销售退货</label><input class="inp" id="st-p-sret" value="${esc(s.sn_prefix_SRET || 'TH')}"></div>
        <div class="field"><label>采购退货</label><input class="inp" id="st-p-pret" value="${esc(s.sn_prefix_PRET || 'CGTH')}"></div>
        <div class="field"><label>盘点单</label><input class="inp" id="st-p-check" value="${esc(s.sn_prefix_CHECK || 'PD')}"></div>
        <div class="field"><label>报价单</label><input class="inp" id="st-p-quote" value="${esc(s.sn_prefix_QUOTE || 'BJ')}"></div>
        <div class="field"><label>合同</label><input class="inp" id="st-p-contract" value="${esc(s.sn_prefix_CONTRACT || 'HT')}"></div>
      </div>
      <div class="hint" style="margin-top:10px">前缀改完只影响之后新建的单据，已经开出去的单号不会变。</div>
    </div>
    <div class="card pad" style="margin-bottom:16px">
      <div class="sec">AI 接口（DeepSeek）</div>
      <div class="form-grid">
        <div class="field" style="grid-column:span 2"><label>接口地址（OpenAI 兼容）</label>
          <input class="inp" id="st-ai-base" placeholder="https://api.deepseek.com" value="${esc(s.ai_base || '')}"></div>
        <div class="field"><label>模型名</label>
          <input class="inp" id="st-ai-model" placeholder="deepseek-flash" value="${esc(s.ai_model || '')}"></div>
        <div class="field"><label>密钥${s.ai_key_set === '1' ? '（已配置，留空表示不改）' : ''}</label>
          <input class="inp" id="st-ai-key" type="password" autocomplete="off"
            placeholder="${s.ai_key_set === '1' ? '已配置，留空则不修改' : '填服务商给的 API Key（sk- 开头）'}"></div>
      </div>
      <div class="hint" style="margin-top:10px">
        填好这三个值点「保存设置」即可。密钥只存在本机数据库里，接口不会返回给任何人，员工也读不到。
      </div>
      <div class="hint" style="margin-top:6px;color:var(--muted)">
        用 DeepSeek 就照这三个值填：地址 <b>https://api.deepseek.com</b>、模型 <b>deepseek-flash</b>、密钥 <b>sk-</b> 开头那串。
        模型名别填 deepseek-chat，那个 2026 年 7 月已经停用了。
      </div>

      <div class="ai-test">
        <div class="field">
          <label>测试连接 · 输入一句话</label>
          <div class="ai-test-row">
            <input class="inp" id="st-ai-q" placeholder="例如：客户嫌胶带贵，我怎么回？"
              onkeydown="if(event.key==='Enter')testAI()">
            <button class="btn primary" id="st-ai-btn" onclick="testAI()">测 试</button>
          </div>
        </div>
        <label class="ai-test-lb">模型回答</label>
        <textarea class="inp ai-test-out" id="st-ai-out" rows="4" readonly
          placeholder="点「测试」会用上面填的地址、模型、密钥真发一次请求，没保存也能测。"></textarea>
        <div class="hint" style="margin-top:6px">
          测试用的是上面三个框里当前的值，不用先保存。通了会显示模型的真实回复；不通会把原因（密钥无效 / 模型名不对 / 余额不足 / 连不上）写在回答框里。
        </div>
      </div>
    </div>

    <div class="card pad" style="margin-bottom:16px">
      <div class="sec">首页营销话术（员工登录页轮播）</div>
      <div class="ai-lib" id="st-ai-lib">正在读取…</div>

      <div class="field" style="margin-top:14px">
        <label>这次想让它写什么（可以留空，留空就按默认要求生成）</label>
        <textarea class="inp" id="st-ai-ask" rows="2"
          placeholder="例如：这周重点推母卷分切，多写几条跟门幅、切错退货有关的话术"></textarea>
      </div>
      <div class="ai-gen-row">
        <button class="btn primary" id="st-ai-gen" onclick="generateCopies()">请求 AI 生成 50 条</button>
        <span class="hint" id="st-ai-gen-tip">一批 50 条正好够 5 个工作日：每天 10 条，周末随机抽 10 条</span>
      </div>

      <div class="ai-edit" id="st-ai-edit" hidden>
        <div class="ai-edit-h">
          <b id="st-ai-count">0 条</b>
          <span class="hint">文字可以直接改，不要的点右边删除；改完点「保存此话术」才会入库</span>
        </div>
        <div class="ai-edit-list" id="st-ai-list"></div>
        <div class="ai-edit-foot">
          <button class="btn primary" onclick="saveCopies()">保存此话术</button>
          <button class="btn" onclick="clearCopies()">放弃这批</button>
          <span class="hint" id="st-ai-save-tip"></span>
        </div>
      </div>

      <div class="hint" style="margin-top:12px;color:var(--muted)">
        只有在这里点「请求 AI 生成」才会调模型花钱；员工登录页只读库里存好的话术，永远不会触发请求。
        保存是只追加不删除，老批次会一直留着，新批次没更新时员工端会继续循环用最新那批。
      </div>
    </div>
    <div class="card pad" style="margin-bottom:16px">
      <div class="sec">业务参数</div>
      <div class="form-grid">
        <div class="field"><label>料头阈值（mm）</label><input class="inp num" id="st-waste" type="number" value="${esc(s.min_waste || '10')}"></div>
        <div class="field"><label>报价单有效期（天）</label><input class="inp num" id="st-quote-days" type="number" min="1" value="${esc(s.quote_valid_days || '30')}"></div>
        <div class="field" style="grid-column:span 2"><label>是否启用审批流程</label>
          <select class="inp" id="st-approval">
            <option value="1" ${s.need_approval === '1' ? 'selected' : ''}>启用（单据需审核后才动库存）</option>
            <option value="0" ${s.need_approval !== '1' ? 'selected' : ''}>关闭（提交即生效）</option>
          </select></div>
        <div class="field" style="grid-column:span 2"><label>登录滑块验证</label>
          <select class="inp" id="st-captcha">
            <option value="1" ${s.login_captcha !== '0' ? 'selected' : ''}>开启（推荐，拖动滑块才能登录）</option>
            <option value="0" ${s.login_captcha === '0' ? 'selected' : ''}>关闭</option>
          </select></div>
      </div>
      <div class="hint" style="margin-top:10px">审批流程关闭后，单据提交即生效并立即改变库存，适合只有你一个人使用系统的场景。</div>
      <div class="hint">滑块验证关闭后，登录只靠「输错 3 次锁 1 分钟」防护；系统对公网开放时建议保持开启。</div>
    </div>
    <div class="card pad" style="margin-bottom:16px">
      <div class="sec">电子签章</div>
      <p class="hint" style="margin-bottom:12px">上传公司印章图片，合同签章后会把这张图盖在「甲方（盖章）」处。没上传时用系统自带的样式章（红圈 + 公司名）。</p>
      <div style="display:flex;gap:20px;align-items:flex-start;flex-wrap:wrap">
        <div id="st-seal-preview" style="width:150px;height:150px;border:1px dashed var(--line);border-radius:var(--r);display:flex;align-items:center;justify-content:center;background:#fbfcfb;flex:none">
          ${sealPreviewHtml(seal)}
        </div>
        <div style="flex:1;min-width:260px">
          <div class="form-grid">
            <div class="field"><label>印章直径（毫米）</label>
              <input class="inp num" id="st-seal-mm" type="number" min="20" max="60" value="${esc(seal.size_mm || 40)}"></div>
          </div>
          <div class="bar" style="margin-top:12px">
            <label class="btn" style="cursor:pointer;margin:0">
              选择印章图片
              <input type="file" id="st-seal-file" accept="image/png,image/jpeg" style="display:none" onchange="pickSealImage(this)">
            </label>
            <button class="btn" onclick="clearSealImage()">移除印章</button>
          </div>
          <div class="hint" style="margin-top:10px">支持 PNG / JPG，建议 300KB 以内，PNG 透明底效果最好（背景不透明会盖住合同文字）。选好后要点下方「保存设置」才生效。</div>
        </div>
      </div>
    </div>
    <div class="card pad">
      <div class="sec">数据备份</div>
      <p class="hint" style="margin-bottom:12px">建议每天下班前备份一次。备份是一个 ZIP 包：里面含完整数据库 <b>wanlou.db</b>，以及已上传的发票原件（files/invoices）。换电脑时把 wanlou.db 放回 data 目录、files 目录一并拷过去即可。</p>
      <button class="btn primary" onclick="downloadBackup()">立即下载备份</button>
    </div>
    <div class="bar" style="margin-top:16px;justify-content:flex-end">
      <button class="btn primary" onclick="saveSettings()">保存设置</button>
    </div>`;
});
// loadSettings 拿完数据会重渲染整个设置页，必须等它渲染完再读话术库，
// 否则 loadAiLib 写的是旧 DOM，新页面里又变回「正在读取…」
page('settings').afterRender = async () => {
  await loadSettings();
  loadAiLib();
};

async function loadSettings() {
  try {
    const d = await api('/settings');
    AdminState.settings = d.settings;
    try { AdminState.seal = await api('/settings/seal'); }
    catch { AdminState.seal = { image: '', size_mm: 40 }; }
    if (App.route === 'settings') document.getElementById('page').innerHTML = PAGES.settings();
  } catch (e) { toast(e.message, 'err'); }
}

/** 设置页里的印章预览：有图显示图，没图提示未上传 */
function sealPreviewHtml(seal) {
  const img = (seal && seal.image) || '';
  if (img) return `<img src="${img}" style="max-width:130px;max-height:130px;object-fit:contain" alt="印章预览">`;
  return '<span style="color:var(--faint);font-size:12px;text-align:center">未上传印章<br>合同将使用样式章</span>';
}

function pickSealImage(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  if (!/^image\/(png|jpeg)$/.test(f.type)) { input.value = ''; return toast('请选择 PNG 或 JPG 图片', 'err'); }
  if (f.size > 300 * 1024) {
    input.value = '';
    return toast(`图片 ${Math.round(f.size / 1024)}KB 太大了，请压缩到 300KB 以内`, 'err');
  }
  const reader = new FileReader();
  reader.onload = () => {
    AdminState.seal.image = String(reader.result);
    document.getElementById('st-seal-preview').innerHTML = sealPreviewHtml(AdminState.seal);
    toast('已选择，点「保存设置」后生效', 'ok');
  };
  reader.onerror = () => toast('读取图片失败，请换一张试试', 'err');
  reader.readAsDataURL(f);
}

function clearSealImage() {
  AdminState.seal.image = '';
  document.getElementById('st-seal-preview').innerHTML = sealPreviewHtml(AdminState.seal);
  const file = document.getElementById('st-seal-file');
  if (file) file.value = '';
  toast('已移除印章，点「保存设置」后生效');
}

/* ---------------- 首页营销话术：生成 → 编辑 → 保存 ---------------- */

// 这批生成出来还没入库的草稿，只在内存里，刷新就没了（故意的，避免误存）
const AiDraft = { items: [] };

/** 时间显示成「2026-11-01 21:19」；老数据是 ISO 的 UTC 串，先转成本地时间 */
function fmtAiTime(s) {
  const t = String(s || '');
  if (!t) return '';
  if (t.includes('T')) {
    const d = new Date(t);
    if (!isNaN(d.getTime())) {
      const p = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }
  }
  return t.replace('T', ' ').slice(0, 16);
}

function aiLibHtml(d) {
  const b = d && d.latest;
  if (!b) {
    return '<span class="ai-lib-warn">库里还没有话术</span>　员工登录页现在用系统自带的 24 条话术，点下面按钮生成一批。';
  }
  return `库里已有 <b>${d.batches}</b> 批、共 <b>${d.total}</b> 条　·　`
    + `最新一批 <b>${esc(b.batchId)}</b>（${b.count} 条，${esc(fmtAiTime(b.at))} 由 ${esc(b.byUser || '超管')} 保存）　·　`
    + `员工每天看 <b>${d.perDay}</b> 条`;
}

async function loadAiLib() {
  const box = document.getElementById('st-ai-lib');
  if (!box) return;
  try {
    const d = await api('/ai/batches');
    box.innerHTML = aiLibHtml(d);
  } catch (e) {
    box.textContent = '读取失败：' + e.message;
  }
}

function renderDraft() {
  const wrap = document.getElementById('st-ai-edit');
  const list = document.getElementById('st-ai-list');
  const cnt = document.getElementById('st-ai-count');
  if (!wrap || !list) return;
  if (!AiDraft.items.length) {
    wrap.hidden = true;
    list.innerHTML = '';
    return;
  }
  wrap.hidden = false;
  if (cnt) cnt.textContent = AiDraft.items.length + ' 条';
  list.innerHTML = AiDraft.items.map((it, i) => `
    <div class="ai-row${it.kind === 'greet' ? ' is-greet' : ''}">
      <span class="ai-row-no">${i + 1}</span>
      <span class="ai-row-tag">${esc(it.tag || '提醒')}</span>
      <textarea class="inp ai-row-tx" rows="2" data-i="${i}"
        oninput="AiDraft.items[${i}].text=this.value">${esc(it.text || '')}</textarea>
      <button class="btn sm danger" onclick="dropDraft(${i})">删除</button>
    </div>`).join('');
}

function dropDraft(i) {
  AiDraft.items.splice(i, 1);
  renderDraft();
}

function clearCopies() {
  AiDraft.items = [];
  renderDraft();
  const tip = document.getElementById('st-ai-gen-tip');
  if (tip) tip.textContent = '已放弃这批，没有入库。';
}

async function generateCopies() {
  const btn = document.getElementById('st-ai-gen');
  const tip = document.getElementById('st-ai-gen-tip');
  const ask = document.getElementById('st-ai-ask');
  if (!btn) return;

  btn.disabled = true;
  if (tip) tip.textContent = '正在请求模型生成 50 条，大概要 30～90 秒，别关页面…';
  try {
    const d = await api('/ai/generate', 'POST', { prompt: (ask && ask.value || '').trim() });
    AiDraft.items = (d.items || []).map(it => ({ kind: it.kind, tag: it.tag, text: it.text }));
    renderDraft();
    if (tip) tip.textContent = `生成好了，共 ${d.count} 条（${d.model}）。可以逐条改，改完点「保存此话术」才会入库。`;
  } catch (e) {
    if (tip) tip.textContent = '';
    toast(e.message || '生成失败', 'err');
  } finally {
    btn.disabled = false;
  }
}

async function saveCopies() {
  const tip = document.getElementById('st-ai-save-tip');
  const items = AiDraft.items.filter(it => String(it.text || '').trim());
  if (!items.length) { toast('没有可保存的内容', 'err'); return; }
  if (tip) tip.textContent = '正在保存…';
  try {
    const d = await api('/ai/copies', 'POST', { items });
    AiDraft.items = [];
    renderDraft();
    if (tip) tip.textContent = '';
    const gtip = document.getElementById('st-ai-gen-tip');
    if (gtip) gtip.textContent = `已入库 ${d.count} 条（批次 ${d.batchId}）。员工登录页明天开始用这批。`;
    toast(`已保存 ${d.count} 条`, 'ok');
    loadAiLib();
  } catch (e) {
    if (tip) tip.textContent = '';
    toast(e.message || '保存失败', 'err');
  }
}

/**
 * 设置页的 AI 测试：拿输入框里当前的地址/模型/密钥真发一次请求，
 * 结果（或错误原因）直接写进回答框，不用先保存。
 */
async function testAI() {
  const out = document.getElementById('st-ai-out');
  const btn = document.getElementById('st-ai-btn');
  const q = document.getElementById('st-ai-q');
  const base = document.getElementById('st-ai-base');
  const key = document.getElementById('st-ai-key');
  const model = document.getElementById('st-ai-model');
  if (!out || !btn || !base || !key || !model) {
    toast('页面还是旧版本，按 Ctrl+F5 刷新一下再试', 'err');
    return;
  }

  out.classList.remove('is-ok', 'is-err');
  out.value = '正在请求…';
  btn.disabled = true;
  try {
    const d = await api('/ai/test', 'POST', {
      prompt: (q && q.value || '').trim(),
      base: base.value.trim(),
      key: key.value.trim(),
      model: model.value.trim()
    });
    const u = d.usage || {};
    const meta = [d.model, d.ms + 'ms'];
    if (u.total_tokens) meta.push(u.total_tokens + ' tokens');
    out.value = String(d.reply || '').trim() + '\n\n—— ' + meta.join(' · ');
    out.classList.add('is-ok');
  } catch (e) {
    out.value = '不通\n' + (e.message || '未知错误');
    out.classList.add('is-err');
  } finally {
    btn.disabled = false;
  }
}

async function saveSettings() {
  // 按 id 取值：浏览器缓存了旧版页面时，某个输入框可能根本不存在，
  // 以前这里会直接抛错、整次保存静默失败（看着像点了没反应）。
  // 现在缺哪个就跳过哪个，其余照常保存。
  const val = id => {
    const el = document.getElementById(id);
    return el ? el.value : undefined;
  };
  const body = {
    company_name: val('st-company'),
    company_phone: val('st-phone'),
    tax_no: val('st-tax'),
    company_address: val('st-addr'),
    sn_prefix_IN: val('st-p-in'),
    sn_prefix_OUT: val('st-p-out'),
    sn_prefix_SRET: val('st-p-sret'),
    sn_prefix_PRET: val('st-p-pret'),
    sn_prefix_CHECK: val('st-p-check'),
    sn_prefix_QUOTE: val('st-p-quote'),
    sn_prefix_CONTRACT: val('st-p-contract'),
    min_waste: val('st-waste'),
    quote_valid_days: val('st-quote-days'),
    need_approval: val('st-approval'),
    login_captcha: val('st-captcha'),
    // 这三个要区分「框不存在」和「框是空的」：框存在但清空 = 用户想删掉配置；
    // 密钥清空后端会当成「不修改」，所以留空不会误删已配好的密钥。
    ai_base: val('st-ai-base') === undefined ? undefined : val('st-ai-base').trim(),
    ai_model: val('st-ai-model') === undefined ? undefined : val('st-ai-model').trim(),
    ai_key: val('st-ai-key') === undefined ? undefined : val('st-ai-key').trim(),
    seal_image: AdminState.seal.image || '',
    seal_size_mm: val('st-seal-mm')
  };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  try {
    await api('/settings', 'PUT', body);
    // 立刻同步到内存，合同预览/打印马上就能看到新印章，不用重新登录
    App.seal = { image: body.seal_image, size_mm: Number(body.seal_size_mm) || 40 };
    // AI 三个框清空会让用户以为没存上，保存成功后留一个提示
    const keyBox = document.getElementById('st-ai-key');
    if (keyBox && body.ai_key) keyBox.value = '';
    toast('设置已保存', 'ok');
  } catch (e) { toast(e.message, 'err'); }
}

function downloadBackup() {
  const a = document.createElement('a');
  a.href = '/api/backup/download?token=' + encodeURIComponent(App.token);
  a.click();
  toast('正在下载备份', 'ok');
}

/* ==================== 我的账号 ==================== */
page('me', () => `
  <h1 class="pg">我的账号</h1>
  <p class="pg-sub">${esc(App.user.name)} · ${ROLE_NAME[App.user.role] || ''}</p>
  <div class="card pad" style="max-width:520px;margin-bottom:16px">
    <div class="form-grid">
      <div class="field"><label>登录账号</label><div>${esc(App.user.username)}</div></div>
      <div class="field"><label>姓名</label><div>${esc(App.user.name)}</div></div>
      <div class="field"><label>角色</label><div>${ROLE_NAME[App.user.role] || ''}</div></div>
      <div class="field"><label>最后登录</label><div class="num">${esc(App.user.last_login_at || '—')}</div></div>
    </div>
  </div>
  <div class="card pad" style="max-width:520px">
    <div class="sec">修改密码</div>
    <div class="field" style="margin-bottom:12px"><label>当前密码</label><input class="inp" type="password" id="me-old"></div>
    <div class="field" style="margin-bottom:12px"><label>新密码</label><input class="inp" type="password" id="me-new" placeholder="至少6位"></div>
    <div class="field" style="margin-bottom:14px"><label>确认新密码</label><input class="inp" type="password" id="me-new2"></div>
    <button class="btn primary" onclick="changeMyPassword()">保存新密码</button>
  </div>`);

async function changeMyPassword() {
  const oldP = document.getElementById('me-old').value;
  const p1 = document.getElementById('me-new').value;
  const p2 = document.getElementById('me-new2').value;
  if (!oldP || !p1) return toast('请填写当前密码和新密码', 'err');
  if (p1 !== p2) return toast('两次输入的新密码不一致', 'err');
  if (p1.length < 6) return toast('新密码至少 6 位', 'err');
  try {
    await api('/auth/change-password', 'POST', { oldPassword: oldP, newPassword: p1 });
    toast('密码已修改', 'ok');
    document.getElementById('me-old').value = '';
    document.getElementById('me-new').value = '';
    document.getElementById('me-new2').value = '';
  } catch (e) { toast(e.message, 'err'); }
}
