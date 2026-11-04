'use strict';
/**
 * 调试工具：在已登录的老系统里执行一段 JS，打印结果。
 * 用法：node scripts/migrate/lib/peek.js "<表达式>" [路径]
 */
const fs = require('node:fs');
const path = require('node:path');
const { launch, wait } = require('./cdp');

const ROOT = path.join(__dirname, '..', '..', '..');
const OUT = path.join(ROOT, 'data', 'migrate');
const sess = JSON.parse(fs.readFileSync(path.join(OUT, 'session.json'), 'utf8'));

(async () => {
  const expr = process.argv[2] || 'document.title';
  const target = process.argv[3] || '';
  const c = await launch({ port: 9612, profile: path.join(OUT, 'edge-profile'), width: 1600, height: 1000 });
  try {
    for (const k of sess.cookies || []) {
      await c.send('Network.setCookie', { name: k.name, value: k.value, domain: k.domain, path: k.path || '/' });
    }
    await c.send('Page.navigate', { url: sess.base + (target || '/') });
    await wait(2200);
    const r = await c.evalJs(`(async () => { ${expr} })()`);
    console.log(typeof r === 'string' ? r : JSON.stringify(r, null, 2));
  } finally { c.close(); }
})().catch((e) => { console.error('失败：', e.message); process.exit(1); });
