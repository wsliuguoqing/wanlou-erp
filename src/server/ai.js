'use strict';
/**
 * AI 营销话术：超管在设置页让模型生成一批（50 条），审核编辑后入库，
 * 员工登录页每天从库里取 10 条轮播。
 *
 * 配置走系统设置（系统设置 → AI 话术）：
 *   ai_base   OpenAI 兼容的接口地址，DeepSeek 填 https://api.deepseek.com
 *   ai_key    密钥（只在服务端用，接口不会吐给前端）
 *   ai_model  模型名，DeepSeek 用 deepseek-flash（deepseek-chat 已于 2026-07 停用）
 *
 * 关键约束：
 *   - 只有超管点「请求 AI 生成」才会调模型（计费），员工端只读库，永不触发请求。
 *   - 一批 50 条 = 5 个工作日 × 每天 10 条；周末随机挑 10 条。
 *   - 入库只追加不删，老批次留着备查，也能在没新批次时继续循环用。
 *   - 库里没内容时，登录页回落到自带的 24 条话术 + 16 条问候语。
 */
const { db } = require('./db');

const TIMEOUT_MS = 12000;
const GEN_TIMEOUT_MS = 90000;          // 一次生成 50 条，给足时间
const BATCH_SIZE = 50;                 // 一批 50 条：5 个工作日 × 每天 10 条
const GREET_RATIO = 5;                 // 每 5 条里放 1 条问候，一天 10 条正好 2 问候 + 8 话术
const PER_DAY = 10;                    // 员工端每天看 10 条

const getSetting = key => {
  try { return db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value || ''; }
  catch { return ''; }
};

function config() {
  return {
    base: normalizeBase(getSetting('ai_base')),
    key: String(getSetting('ai_key')).trim(),
    model: String(getSetting('ai_model')).trim() || 'deepseek-flash'
  };
}

const enabled = () => {
  const c = config();
  return !!(c.base && c.key);
};

/** 从物料表里抓我们的产品，喂给模型当「学习材料」 */
function productBrief(limit = 40) {
  try {
    const rows = db.prepare(
      `SELECT name, model, brand, spec, unit, type FROM materials
       WHERE COALESCE(status,1)=1 ORDER BY id DESC LIMIT ?`
    ).all(limit);
    const seen = new Set();
    const out = [];
    for (const r of rows) {
      const key = `${r.name}|${r.model || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const bits = [r.name];
      if (r.model) bits.push(r.model);
      if (r.brand) bits.push(r.brand);
      if (r.spec) bits.push(r.spec);
      out.push(bits.join(' ') + (r.unit ? `（${r.unit}）` : ''));
    }
    return out;
  } catch {
    return [];
  }
}

const INDUSTRY = [
  '公司：河南万楼商贸有限公司，在郑州，做胶带和化工耗材的批发零售。',
  '主营：BOPP 封箱胶带、印字胶带、母卷（可按客户门幅分切）、3M 化工产品（硫化胶等）、检测站相关耗材。',
  '客户：工厂车间、经销商、快递网点、检测站。',
  '销售模式：电话开发 + 上门拜访 + 微信跟进；先小批量试用，用顺了再加量；报价常给整卷价、分切价、含运费价三档；账期一般 15 天，现款有优惠。',
  '行业特点：客户看的是「不断带、不残胶、宽度对得上机器」，价格敏感但更怕停线；母卷分切切错宽度退回来运费比利润高。'
].join('\n');

function buildPrompt(extra) {
  const products = productBrief();
  const ask = String(extra || '').trim();
  return [
    INDUSTRY,
    products.length ? `我们最近在卖的货（节选）：\n${products.map(p => '· ' + p).join('\n')}` : '',
    '',
    `请生成 ${BATCH_SIZE} 条中文短句：其中 ${Math.round(BATCH_SIZE / GREET_RATIO)} 条是「公司对员工的问候语」，其余 ${BATCH_SIZE - Math.round(BATCH_SIZE / GREET_RATIO)} 条是「销售话术/营销提醒」。`,
    ask ? `这次额外要求：${ask}` : '',
    '要求：',
    '1. 口语化，像老板或老销售在说话，不要空喊口号，不要「赋能/闭环/抓手」这类词；',
    '2. 每条意思都不一样，不要换个说法重复同一句；',
    '3. 问候语温暖、具体，可以提到仓库、送货、跑客户、吃饭喝水，不超过 32 字；',
    '4. 话术要能直接用，结合胶带/化工耗材的具体场景（分切门幅、残胶、账期、回款、复购），不超过 52 字；',
    '5. 每条给一个 2 字场景标签：问候 / 开场 / 报价 / 跟进 / 议价 / 异议 / 复购 / 回款 / 拜访；',
    '6. 只输出 JSON 数组，不要解释，不要代码块，格式：',
    '[{"kind":"greet","tag":"问候","text":"..."},{"kind":"tip","tag":"报价","text":"..."}]'
  ].filter(Boolean).join('\n');
}

/** 去掉模型偶尔加的 ```json ``` 包裹，再找第一个 [ ... ] */
function parseItems(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = s.indexOf('[');
  const b = s.lastIndexOf(']');
  if (a < 0 || b <= a) return [];
  let arr;
  try { arr = JSON.parse(s.slice(a, b + 1)); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const it of arr) {
    const text = String(it?.text || '').trim();
    if (!text) continue;
    const kind = it?.kind === 'greet' ? 'greet' : 'tip';
    const tag = String(it?.tag || (kind === 'greet' ? '问候' : '提醒')).trim().slice(0, 4);
    out.push({ kind, tag, text: text.slice(0, 80) });
    if (out.length >= BATCH_SIZE) break;
  }
  return out;
}

/**
 * 整理用户填的接口地址。
 * 常见填错：末尾带斜杠、把完整路径 /chat/completions 也粘进来，
 * 直接拼会变成 .../chat/completions/chat/completions，这里统一剥掉。
 */
function normalizeBase(raw) {
  return String(raw || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '');
}

/**
 * 调一次 OpenAI 兼容的 chat 接口。
 * 失败时抛出带 status / detail 的错误，方便上层说清楚到底哪一步不对。
 */
async function chat(cfg, messages, { temperature = 0.7, timeout = TIMEOUT_MS } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  const t0 = Date.now();
  try {
    const res = await fetch(cfg.base + '/chat/completions', {
      method: 'POST',
      signal: ac.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
      body: JSON.stringify({ model: cfg.model, temperature, messages })
    });

    const text = await res.text();
    if (!res.ok) {
      // 服务商一般会把原因放在 error.message 里，原样带出来比自己编有用
      let detail = text;
      try {
        const j = JSON.parse(text);
        detail = j?.error?.message || j?.message || text;
      } catch { /* 不是 JSON 就用原文 */ }
      const err = new Error('HTTP ' + res.status);
      err.status = res.status;
      err.detail = String(detail || '').slice(0, 400);
      throw err;
    }

    let j;
    try { j = JSON.parse(text); } catch {
      throw new Error('返回的不是 JSON，接口地址可能填错了');
    }
    const content = j?.choices?.[0]?.message?.content;
    if (!content) throw new Error('接口通了，但模型没有返回内容');
    return { content, usage: j.usage || null, ms: Date.now() - t0 };
  } catch (e) {
    if (e.name === 'AbortError') {
      const err = new Error(`请求超时（${Math.round(timeout / 1000)} 秒没有响应）`);
      err.timeout = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 把 HTTP 状态码翻译成一句人话，附在原始错误后面 */
function explainStatus(status) {
  if (status === 401 || status === 403) return '密钥无效或没有权限，检查密钥有没有复制完整、前后有没有多余空格';
  if (status === 402) return '账户余额不足，去开放平台充值后再试';
  if (status === 404) return '接口地址或模型名不对，DeepSeek 填 https://api.deepseek.com + deepseek-flash';
  if (status === 429) return '请求太频繁或额度用尽，等一会儿再试';
  if (status === 400) return '请求被拒绝，多半是模型名写错了';
  if (status >= 500) return '服务商那边出错了，过一会儿再试';
  return '';
}

/** 把异常整理成「结论 + 细节」两段，前端直接显示在回答框里 */
function describeError(e) {
  const parts = [];
  if (e.status) {
    const tip = explainStatus(e.status);
    parts.push(tip ? `${tip}（HTTP ${e.status}）` : `请求失败（HTTP ${e.status}）`);
    if (e.detail) parts.push(`服务商返回：${e.detail}`);
  } else if (e.timeout) {
    parts.push(e.message);
    parts.push('可能是网络不通、接口地址写错，或者服务商响应太慢。');
  } else if (/fetch failed|ENOTFOUND|ECONNREFUSED|getaddrinfo/i.test(e.message || '')) {
    parts.push('连不上接口地址：' + e.message);
    parts.push('检查地址是否写错、本机能不能上网、公司网络有没有拦外网。');
  } else {
    parts.push(e.message || '未知错误');
  }
  return parts.join('\n');
}

async function callModel(cfg, prompt, timeout = TIMEOUT_MS) {
  const { content } = await chat(cfg, [
    { role: 'system', content: '你是河南万楼商贸的销售助理，说话实在、口语化，只输出 JSON。' },
    { role: 'user', content: prompt }
  ], { temperature: 0.9, timeout });
  return content;
}

/**
 * 设置页的「测试连接」。
 * 传了 base/key/model 就用传的（页面还没保存也能测），没传就用库里已保存的。
 * 成功返回模型的真实回复，失败抛出带说明的错误。
 */
async function test({ prompt, base, key, model } = {}) {
  const saved = config();
  const cfg = {
    base: normalizeBase(base) || saved.base,
    key: String(key || '').trim() || saved.key,
    model: String(model || '').trim() || saved.model
  };
  if (!cfg.base) throw Object.assign(new Error('还没填接口地址'), { detail: 'DeepSeek 填 https://api.deepseek.com' });
  if (!cfg.key) throw Object.assign(new Error('还没填密钥'), { detail: '密钥是 sk- 开头那串' });

  const q = String(prompt || '').trim() || '用一句话说明你是哪个模型，再随便说一句今天适合做什么。';
  const r = await chat(cfg, [
    { role: 'system', content: '你是河南万楼商贸的销售助理，回答简短、口语化，不超过 80 字。' },
    { role: 'user', content: q }
  ], { temperature: 0.7, timeout: 30000 });

  return {
    reply: r.content,
    model: cfg.model,
    base: cfg.base,
    ms: r.ms,
    usage: r.usage
  };
}

/* ==================== 话术库：生成 / 入库 / 按天取用 ==================== */

/**
 * 交错排序。
 * 模型习惯把问候语全堆在前面，照原样存，员工周一只会看到 10 条问候。
 * 这里按「每 ratio 条插 1 条问候」重排，一天 10 条正好 2 问候 + 8 话术。
 * ratio 按实际条数算：50 条里 10 条问候就是每 5 条插 1 条。
 */
function interleave(items) {
  const greets = items.filter(i => i.kind === 'greet');
  const tips = items.filter(i => i.kind !== 'greet');
  if (!greets.length) return items.slice();
  if (!tips.length) return greets.slice();

  const ratio = Math.max(2, Math.round((greets.length + tips.length) / greets.length));
  const out = [];
  let gi = 0;
  let ti = 0;
  while (gi < greets.length || ti < tips.length) {
    if (out.length % ratio === 0 && gi < greets.length) out.push(greets[gi++]);
    else if (ti < tips.length) out.push(tips[ti++]);
    else out.push(greets[gi++]);
  }
  return out;
}

/**
 * 让模型生成一批（默认 50 条），**不入库**，先给超管在页面上审核编辑。
 * 只有超管点「保存此话术」才会落库。
 */
async function generate({ prompt } = {}) {
  if (!enabled()) {
    throw Object.assign(new Error('还没配置 AI 接口'), {
      detail: '先在下面填好接口地址、模型名和密钥，点「保存设置」，再回来生成。'
    });
  }
  const raw = await callModel(config(), buildPrompt(prompt), GEN_TIMEOUT_MS);
  const items = parseItems(raw);
  if (items.length < 10) {
    throw Object.assign(new Error('模型返回的内容太少'), {
      detail: `只解析出 ${items.length} 条，多半是没按 JSON 格式输出。再点一次生成试试。`
    });
  }
  const ordered = interleave(items);
  return {
    items: ordered.map((it, i) => ({ seq: i + 1, kind: it.kind, tag: it.tag, text: it.text })),
    model: config().model,
    count: ordered.length
  };
}

/**
 * 生成批次号：B20261101-211734537
 * 带毫秒是必须的：只精确到秒的话，同一秒内保存两次会撞号，
 * 两批数据被当成一批混在一起，条数和顺序都会乱。
 */
function makeBatchId(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  const base = `B${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${ms}`;
  // 万一同一毫秒撞上（批量导入之类），加后缀保证不混批
  const exists = db.prepare('SELECT 1 AS x FROM ai_copies WHERE batch_id=? LIMIT 1');
  let id = base;
  let n = 1;
  while (exists.get(id)) id = `${base}-${++n}`;
  return id;
}

/**
 * 保存一批话术。**只追加，不删老的** —— 每次保存都是新批次，
 * 老批次留着备查，新批次条数不够时还能顶上。
 */
function saveBatch(items, username) {
  const list = (items || [])
    .map(it => ({
      kind: it && it.kind === 'greet' ? 'greet' : 'tip',
      tag: String((it && it.tag) || '提醒').trim().slice(0, 4) || '提醒',
      text: String((it && it.text) || '').trim()
    }))
    .filter(it => it.text);
  if (!list.length) throw new Error('没有可保存的内容');

  const now = new Date();
  const batchId = makeBatchId(now);
  // 存本地时间字符串，设置页直接显示，不用再转时区
  const p2 = n => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} `
    + `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`;
  const ins = db.prepare(
    `INSERT INTO ai_copies(batch_id,seq,kind,tag,text,created_at,created_by) VALUES (?,?,?,?,?,?,?)`
  );

  db.exec('BEGIN');
  try {
    list.forEach((it, i) => {
      ins.run(batchId, i + 1, it.kind, it.tag, it.text.slice(0, 120), stamp, username || '');
    });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { batchId, count: list.length };
}

/** 用日期当种子的洗牌，保证同一天刷新看到的是同一组 */
function seedOf(d) {
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function seededPick(rows, n, seed) {
  const a = rows.slice();
  let s = seed || 1;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

/**
 * 员工登录页每天取 10 条。
 * 工作日：按「本周第几个工作日」取对应区间（周一 1-10、周二 11-20 …），
 *        一批 50 条正好覆盖 5 天；下周还没更新时自然从周一的区间重新开始，等于循环用。
 * 周末：从整批里按日期挑 10 条，同一天刷新不变。
 * 只读数据库，不发任何 AI 请求 —— 员工端不可能触发计费。
 */
function daily(date = new Date()) {
  const latest = db.prepare(
    `SELECT batch_id FROM ai_copies GROUP BY batch_id ORDER BY MAX(id) DESC LIMIT 1`
  ).get();
  if (!latest) {
    return { items: [], source: 'local', batchId: '', weekend: false, dayIndex: 0, perDay: PER_DAY };
  }

  const w = date.getDay();                 // 0=周日 6=周六
  const weekend = w === 0 || w === 6;
  let items;

  if (weekend) {
    const all = db.prepare(`SELECT kind,tag,text FROM ai_copies WHERE batch_id=? ORDER BY seq`).all(latest.batch_id);
    items = seededPick(all, PER_DAY, seedOf(date));
  } else {
    const from = (w - 1) * PER_DAY + 1;
    items = db.prepare(
      `SELECT kind,tag,text FROM ai_copies WHERE batch_id=? AND seq BETWEEN ? AND ? ORDER BY seq LIMIT ?`
    ).all(latest.batch_id, from, from + PER_DAY - 1, PER_DAY);
    // 这批被删得不够 10 条时，从整批随机补齐，别让页面只剩两三条
    if (items.length < PER_DAY) {
      const all = db.prepare(`SELECT kind,tag,text FROM ai_copies WHERE batch_id=? ORDER BY seq`).all(latest.batch_id);
      items = seededPick(all, PER_DAY, seedOf(date));
    }
  }

  return {
    items,
    source: 'ai',
    batchId: latest.batch_id,
    weekend,
    dayIndex: weekend ? 0 : w,
    perDay: PER_DAY
  };
}

/** 库里有哪些批次（设置页显示用） */
function batches() {
  return db.prepare(
    `SELECT batch_id AS batchId, COUNT(*) AS count, MIN(created_at) AS at, MAX(created_by) AS byUser
     FROM ai_copies GROUP BY batch_id ORDER BY MIN(id) DESC`
  ).all();
}

/** 本地兜底池用不到库，但仍然要知道 AI 配没配 */
function status() {
  const b = batches();
  return {
    enabled: enabled(),
    model: config().model,
    batches: b.length,
    total: b.reduce((s, x) => s + x.count, 0),
    latest: b[0] || null
  };
}

module.exports = {
  enabled, config, productBrief, test, describeError, normalizeBase,
  generate, saveBatch, daily, batches, status,
  BATCH_SIZE, PER_DAY
};
