'use strict';
/**
 * 第 2 步：只读调研。登录态下来一遍老系统，摸清菜单结构和每个列表页的真实表头。
 *
 * 只做三件事：GET 页面、读 DOM、把 HTML 存下来。不点任何提交/删除/审核按钮。
 * 请求之间间隔 REQ_GAP 毫秒，避免给生产系统压力。
 *
 * 用法：
 *   node scripts/migrate/02-survey.js            # 抓菜单 + 全部列表页
 *   node scripts/migrate/02-survey.js menu       # 只抓菜单
 *
 * 产物：
 *   data/migrate/menu.json          菜单树（路径 + 名称）
 *   data/migrate/pages.json         每页的结构摘要（表头、行数、分页）
 *   data/migrate/raw/<slug>.html    原始 HTML 快照，出错可回溯
 */
const fs = require('node:fs');
const path = require('node:path');
const { launch, wait } = require('./lib/cdp');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'data', 'migrate');
const RAW = path.join(OUT, 'raw');
const SESSION = path.join(OUT, 'session.json');
const PROFILE = path.join(OUT, 'edge-profile');
const REQ_GAP = Number(process.env.REQ_GAP || 900);

/** 本次迁移要摸清的页面（路径取自 02-survey 抓到的真实菜单） */
const TARGETS = [
  ['/material/list', '物料管理'],
  ['/client/list', '客户管理'],
  ['/supplier/list', '供应商管理'],
  ['/stock/list', '仓库管理'],
  ['/material/unit/list', '物料单位'],
  ['/staff/list', '用户管理'],
  ['/role/list', '角色权限'],
  ['/department/list', '部门管理'],
  ['/storage/realtime/list', '库存查询（期初来源）'],
  ['/material/stock/list', '库存导入'],
  ['/storage/in/list', '入库单'],
  ['/storage/out/list', '出库单'],
];

const slug = (p) => p.replace(/^\//, '').replace(/[^\w]+/g, '_') || 'root';

(async () => {
  if (!fs.existsSync(SESSION)) throw new Error('还没有登录态，先跑 node scripts/migrate/01-login.js');
  const sess = JSON.parse(fs.readFileSync(SESSION, 'utf8'));
  fs.mkdirSync(RAW, { recursive: true });

  const c = await launch({ port: 9611, profile: PROFILE, width: 1600, height: 1000 });
  try {
    // 注入上次登录的 cookie（profile 里也有，双保险）
    for (const k of sess.cookies || []) {
      await c.send('Network.setCookie', { name: k.name, value: k.value, domain: k.domain, path: k.path || '/' });
    }

    await c.send('Page.navigate', { url: sess.base + '/' });
    await wait(1800);

    const ok = await c.evalJs(`(() => !document.querySelector('#login-form') && location.pathname !== '/login')()`);
    if (!ok) throw new Error('登录态失效了，重跑 01-login.js');

    // ---- 1. 菜单树 ----
    // 老系统的链接是绝对地址（https://psi.sumdz.cn/xxx），统一剥成路径再比对
    const menu = await c.evalJs(`(() => {
      const seen = new Map();
      const origin = location.origin;
      for (const a of [...document.querySelectorAll('a[href]')]) {
        let href = a.getAttribute('href') || '';
        if (!href || href.startsWith('#') || href.startsWith('javascript')) continue;
        if (href.startsWith(origin)) href = href.slice(origin.length) || '/';
        if (!href.startsWith('/')) continue;
        if (href === '/' || href.includes('logout') || href.startsWith('/?')) continue;
        const text = (a.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!text || text.length > 20) continue;
        const key = href.split('?')[0];
        if (!seen.has(key)) seen.set(key, text);
      }
      return [...seen].map(([href, text]) => ({ href, text }));
    })()`);

    fs.writeFileSync(path.join(OUT, 'menu.json'), JSON.stringify(menu, null, 2));
    console.log(`菜单：抓到 ${menu.length} 个链接\n`);
    for (const m of menu) console.log(`  ${m.href.padEnd(34)} ${m.text}`);

    if (process.argv[2] === 'menu') return;

    // ---- 2. 逐页摘要 ----
    const pages = [];
    console.log('\n逐页调研（间隔 ' + REQ_GAP + 'ms）');
    for (const [p, label] of TARGETS) {
      await c.send('Page.navigate', { url: sess.base + p });
      await wait(1500);

      const meta = await c.evalJs(`(() => {
        const tables = [...document.querySelectorAll('table')];
        const pick = tables.sort((a, b) => b.rows.length - a.rows.length)[0];
        const info = {
          effectiveUrl: location.href,
          title: document.title,
          h1: (document.querySelector('h1,h2,.page-title') || {}).textContent?.trim() || '',
          tableCount: tables.length
        };
        if (pick) {
          info.rows = pick.rows.length;
          info.headers = [...(pick.tHead ? pick.tHead.rows[pick.tHead.rows.length - 1].cells : [])]
            .map((th) => (th.textContent || '').replace(/\\s+/g, ' ').trim());
          info.firstRow = pick.rows[1] ? [...pick.rows[1].cells].map((td) => (td.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40)) : [];
        }
        const pager = document.querySelector('.pagination,[class*="paging"],[class*="page-link"]');
        info.pager = pager ? (pager.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120) : '';
        const bodyLen = (document.body.innerHTML || '').length;
        info.htmlKB = Math.round(bodyLen / 1024);
        return info;
      })()`);

      const file = path.join(RAW, slug(p) + '.html');
      const html = await c.evalJs('document.documentElement.outerHTML');
      fs.writeFileSync(file, html, 'utf8');

      pages.push({ path: p, label, ...meta });
      console.log(`\n${label} (${p}) → ${meta.effectiveUrl.replace(sess.base, '')}`);
      console.log(`  ${meta.rows || 0} 行 / ${(meta.headers || []).length} 列 / ${meta.htmlKB}KB`);
      if (meta.headers) console.log('  表头：' + meta.headers.join(' | '));
      if (meta.pager) console.log('  分页：' + meta.pager);

      await wait(REQ_GAP);
    }

    fs.writeFileSync(path.join(OUT, 'pages.json'), JSON.stringify(pages, null, 2));
    console.log('\n摘要已存：data/migrate/pages.json');
  } finally {
    c.close();
  }
})().catch((e) => { console.error('\n失败：', e.message); process.exit(1); });
