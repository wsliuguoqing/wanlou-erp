'use strict';
/**
 * 第 3 步：抽取。把老系统的列表页 + 详情接口变成 JSON 落盘。
 *
 * 抽取层只做一件事：把页面上看到的东西原样存下来，不做任何字段转换。
 * 字段该怎么对应到新系统，交给 04-map 处理——这样映射错了好改，不用重新抓一遍。
 *
 * 用法：
 *   node scripts/migrate/03-extract.js list       # 只抓列表页（快，几秒）
 *   node scripts/migrate/03-extract.js detail     # 只抓详情（客户/供应商联系人和地址，慢）
 *   node scripts/migrate/03-extract.js            # 全抓
 *   REQ_GAP=150 node ...                          # 调整请求间隔
 *
 * 产物（data/migrate/stage/）：
 *   materials.json / clients.json / suppliers.json / stock.json / units.json / users.json
 *   client-detail/<id>.json   逐条缓存，重跑会跳过已抓到的
 */
const fs = require('node:fs');
const path = require('node:path');
const { launch, wait } = require('./lib/cdp');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'data', 'migrate');
const STAGE = path.join(OUT, 'stage');
const CDIR = path.join(STAGE, 'client-detail');
const SDIR = path.join(STAGE, 'supplier-detail');
const SESSION = path.join(OUT, 'session.json');
const PROFILE = path.join(OUT, 'edge-profile');
const REQ_GAP = Number(process.env.REQ_GAP || 220);

const LISTS = [
  ['materials', '/material/list'],
  ['clients', '/client/list'],
  ['suppliers', '/supplier/list'],
  ['stock', '/material/stock/list'],
  ['units', '/material/unit/list'],
  ['users', '/staff/list'],
  ['departments', '/department/list'],
  ['roles', '/role/list'],
];

/** 在页面里跑：把最大的那张表抓成 {headers, rows:[{id,cells}]} */
const TABLE_SNIP = `(() => {
  const tables = [...document.querySelectorAll('table')];
  const t = tables.sort((a, b) => b.rows.length - a.rows.length)[0];
  if (!t) return { headers: [], rows: [] };
  const headRow = t.tHead && t.tHead.rows.length ? t.tHead.rows[t.tHead.rows.length - 1] : null;
  const headers = headRow ? [...headRow.cells].map((c) => (c.textContent || '').replace(/\\s+/g, ' ').trim()) : [];
  const body = t.tBodies && t.tBodies[0] ? [...t.tBodies[0].rows] : [...t.rows].slice(1);
  const rows = body.map((tr) => {
    // 主键：优先 checkbox 的 value（客户/供应商是这样），否则从「修改/禁用/报警设置」链接的 id 里取
    const cb = tr.querySelector('input[type=checkbox]');
    // 没写 value 的 checkbox，浏览器会把 value 当成字符串 "on"，不能拿来当主键
    let id = cb && cb.value && cb.value !== 'on' ? cb.value : '';
    if (!id) {
      const a = tr.querySelector('a[id]');
      const m = a && /-(\\d+)$/.exec(a.id);
      if (m) id = m[1];
    }
    return {
      id,
      cells: [...tr.cells].map((c) => (c.textContent || '').replace(/\\s+/g, ' ').trim()),
      // 表格里显示不了的（图标、链接）也留一份，便于后面核对
      links: [...tr.querySelectorAll('a[id]')].map((a) => a.id)
    };
  });
  return { headers, rows };
})()`;

async function fetchJson(c, url) {
  return c.evalJs(`fetch(${JSON.stringify(url)}, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
    .then(async (r) => ({ ok: r.ok, status: r.status, body: await r.text() }))
    .then((r) => { try { r.json = JSON.parse(r.body); } catch { r.json = null; } return r; })`);
}

(async () => {
  const mode = process.argv[2] || 'all';
  if (!fs.existsSync(SESSION)) throw new Error('先跑 node scripts/migrate/01-login.js');
  const sess = JSON.parse(fs.readFileSync(SESSION, 'utf8'));
  fs.mkdirSync(STAGE, { recursive: true });
  fs.mkdirSync(CDIR, { recursive: true });
  fs.mkdirSync(SDIR, { recursive: true });

  const c = await launch({ port: 9613, profile: PROFILE, width: 1600, height: 1000 });
  try {
    for (const k of sess.cookies || []) {
      await c.send('Network.setCookie', { name: k.name, value: k.value, domain: k.domain, path: k.path || '/' });
    }

    // 必须先落在同源页面上，否则 fetch('/client/get/x') 这种相对路径无法解析
    await c.send('Page.navigate', { url: sess.base + '/' });
    await wait(1600);
    if (await c.evalJs(`(() => !!document.querySelector('#login-form'))()`)) {
      throw new Error('登录态失效了，重跑 01-login.js');
    }

    // ---------- 1. 列表页 ----------
    if (mode === 'all' || mode === 'list') {
      console.log('\n===== 抽取列表页 =====');
      for (const [name, p] of LISTS) {
        await c.send('Page.navigate', { url: sess.base + p });
        await wait(1400);
        const data = await c.evalJs(TABLE_SNIP);
        data.path = p;
        data.fetchedAt = new Date().toISOString();
        fs.writeFileSync(path.join(STAGE, name + '.json'), JSON.stringify(data, null, 1));
        console.log(`  ${name.padEnd(12)} ${String(data.rows.length).padStart(5)} 行  ${data.headers.filter(Boolean).join(' / ')}`);
        await wait(REQ_GAP);
      }
    }

    // ---------- 2. 详情（客户 / 供应商）----------
    if (mode === 'all' || mode === 'detail') {
      console.log('\n===== 抽取详情（只补联系人与地址）=====');
      for (const [name, list, dir, api] of [
        ['client', 'clients', CDIR, '/client/get/'],
        ['supplier', 'suppliers', SDIR, '/supplier/get/'],
      ]) {
        const rows = JSON.parse(fs.readFileSync(path.join(STAGE, list + '.json'), 'utf8')).rows;
        const ids = rows.map((r) => r.id).filter(Boolean);
        let done = 0, skip = 0, fail = 0;
        const t0 = Date.now();
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          const file = path.join(dir, id + '.json');
          if (fs.existsSync(file)) { skip++; continue; }
          const r = await fetchJson(c, api + id);
          if (r.json && r.json.code === 1) {
            fs.writeFileSync(file, JSON.stringify(r.json.data, null, 1));
            done++;
          } else {
            fail++;
            fs.writeFileSync(path.join(dir, '_fail.log'), `${id}\t${r.status}\t${r.body.slice(0, 80)}\n`, { flag: 'a' });
          }
          if ((i + 1) % 50 === 0) {
            const el = Math.round((Date.now() - t0) / 1000);
            process.stdout.write(`  ${name}: ${i + 1}/${ids.length}  新抓 ${done} 跳过 ${skip} 失败 ${fail}  用时 ${el}s\n`);
          }
          await wait(REQ_GAP);
        }
        console.log(`  ${name} 完成：共 ${ids.length}，新抓 ${done}，已缓存 ${skip}，失败 ${fail}`);
      }
    }

    console.log('\n产物目录：', path.relative(ROOT, STAGE));
  } finally {
    c.close();
  }
})().catch((e) => { console.error('\n失败：', e.message); process.exit(1); });
