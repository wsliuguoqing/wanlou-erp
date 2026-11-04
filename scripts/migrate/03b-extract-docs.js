'use strict';
/**
 * 第 3b 步：抽取历史单据与应收（纯 HTTP，不驱动浏览器）。
 *
 * 老系统此刻还在被使用（抓取时入库单已经从 1228 涨到 1234），所以这一步设计成可增量：
 * 详情逐条缓存，重跑只补新的，不会重复抓。
 *
 * 用法：
 *   node scripts/migrate/03b-extract-docs.js list     # 只翻页拿单据 id 清单
 *   node scripts/migrate/03b-extract-docs.js detail   # 抓单据详情（慢，可断点续跑）
 *   node scripts/migrate/03b-extract-docs.js ar       # 抓应收报表
 *   node scripts/migrate/03b-extract-docs.js          # 全跑
 *
 * 产物：
 *   stage/docs-in.json / docs-out.json     单据 id + 列表页字段
 *   stage/doc-detail/<type>-<id>.json      单据详情（含明细行）
 *   stage/ar.json                          应收账款报表
 */
const fs = require('node:fs');
const path = require('node:path');
const { client, parseDocRows, wait } = require('./lib/old-http');

const ROOT = path.join(__dirname, '..', '..');
const STAGE = path.join(ROOT, 'data', 'migrate', 'stage');
const DDIR = path.join(STAGE, 'doc-detail');
const GAP = Number(process.env.REQ_GAP || 200);

const api = client({ gap: GAP });

/** 翻页抓一类单据的全部 id */
async function crawlList(kind, listPath) {
  const all = new Map();
  for (let page = 1; page <= 200; page++) {
    const q = page === 1 ? '' : `?page=${page}`;
    const { text } = await api.get(listPath + q);
    const rows = parseDocRows(text);
    if (!rows.length) break;
    const before = all.size;
    for (const r of rows) if (!all.has(r.id)) all.set(r.id, r);
    process.stdout.write(`  ${kind} 第 ${page} 页：本页 ${rows.length}，累计 ${all.size}\n`);
    if (rows.length < 100 || all.size === before) break;   // 不满一页或没有新增
  }
  return [...all.values()];
}

/** 抓应收报表：应收报表是列表页，直接用列表页的表格解析 */
async function crawlAr() {
  const { text } = await api.get('/storage/account/receive/list');
  const rows = [...text.matchAll(/<tr[\s>][\s\S]*?<\/tr>/g)].map((m) => m[0]);
  const out = [];
  for (const tr of rows) {
    const cells = [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((m) =>
      m[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim());
    if (cells.length >= 4) out.push(cells);
  }
  // 第一行是表头
  return { headers: out[0] || [], rows: out.slice(1) };
}

(async () => {
  const mode = process.argv[2] || 'all';
  fs.mkdirSync(STAGE, { recursive: true });
  fs.mkdirSync(DDIR, { recursive: true });

  /* ---------- 1. 单据清单 ---------- */
  if (mode === 'all' || mode === 'list') {
    console.log('\n===== 抓单据清单 =====');
    for (const [kind, p] of [['in', '/storage/in/list'], ['out', '/storage/out/list']]) {
      const rows = await crawlList(kind, p);
      fs.writeFileSync(path.join(STAGE, `docs-${kind}.json`),
        JSON.stringify({ path: p, count: rows.length, fetchedAt: new Date().toISOString(), rows }, null, 1));
      console.log(`  ${kind} 共 ${rows.length} 张\n`);
    }
  }

  /* ---------- 2. 应收报表 ---------- */
  if (mode === 'all' || mode === 'ar') {
    console.log('\n===== 抓应收报表 =====');
    const ar = await crawlAr();
    fs.writeFileSync(path.join(STAGE, 'ar.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), ...ar }, null, 1));
    console.log(`  表头：${ar.headers.join(' | ')}`);
    console.log(`  ${ar.rows.length} 行`);
    ar.rows.slice(0, 3).forEach((r) => console.log('   ' + r.join(' | ')));
  }

  /* ---------- 3. 单据详情 ---------- */
  if (mode === 'all' || mode === 'detail') {
    console.log('\n===== 抓单据详情（增量，可中断续跑）=====');
    // 入库单和出库单的详情是两个不同端点，用错会返回「该入库单不存在」
    const DETAIL_API = { in: '/storage/detail/', out: '/storage/out/detail/' };
    for (const kind of ['in', 'out']) {
      const file = path.join(STAGE, `docs-${kind}.json`);
      if (!fs.existsSync(file)) { console.log(`  跳过 ${kind}：没有清单`); continue; }
      const { rows } = JSON.parse(fs.readFileSync(file, 'utf8'));
      let done = 0, skip = 0, fail = 0;
      const t0 = Date.now();
      for (let i = 0; i < rows.length; i++) {
        const cache = path.join(DDIR, `${kind}-${rows[i].id}.json`);
        if (fs.existsSync(cache)) { skip++; continue; }
        try {
          const j = await api.getJson(DETAIL_API[kind] + rows[i].id);
          if (j.code === 1) { fs.writeFileSync(cache, JSON.stringify(j.data)); done++; }
          else { fail++; }
        } catch (e) {
          fail++;
          fs.writeFileSync(path.join(STAGE, '_detail-fail.log'), `${kind}\t${rows[i].id}\t${e.message}\n`, { flag: 'a' });
        }
        if ((i + 1) % 100 === 0) {
          const el = Math.round((Date.now() - t0) / 1000);
          const speed = (done / Math.max(el, 1)).toFixed(1);
          console.log(`  ${kind}: ${i + 1}/${rows.length} 新抓 ${done} 跳过 ${skip} 失败 ${fail} | ${el}s (${speed}/s)`);
        }
        if (fail > 30) { console.log('  失败过多，先停下检查'); break; }
      }
      console.log(`  ${kind} 完成：共 ${rows.length}，新抓 ${done}，已缓存 ${skip}，失败 ${fail}`);
    }
  }

  console.log('\n产物：data/migrate/stage/');
})().catch((e) => { console.error('\n失败：', e.message); process.exit(1); });
