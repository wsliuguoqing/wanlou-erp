'use strict';
/**
 * AI 营销话术接口
 *
 * 员工端（免登录，只读数据库，永不触发计费）：
 *   GET  /api/ai/daily        今天该显示的 10 条
 *
 * 超管端（需要 setting.manage，只有 admin 有）：
 *   POST /api/ai/generate     让模型生成 50 条（不入库，先给页面审核编辑）
 *   POST /api/ai/copies       确认后整批入库（只追加，不删老批次）
 *   GET  /api/ai/batches      批次列表 + 库里有几条
 *   POST /api/ai/test         设置页的「测试连接」
 */
const { route, bad } = require('../http-framework');
const ai = require('../ai');

const hits = new Map(); // ip -> { n, reset }
const RATE_MAX = 60;
const RATE_WINDOW = 60 * 1000;

function checkRate(ip) {
  const t = Date.now();
  let r = hits.get(ip);
  if (!r || r.reset <= t) { r = { n: 0, reset: t + RATE_WINDOW }; hits.set(ip, r); }
  r.n += 1;
  if (hits.size > 2000) {
    for (const [k, v] of hits) if (v.reset <= t) hits.delete(k);
  }
  return r.n <= RATE_MAX;
}

/**
 * GET /api/ai/daily —— 员工登录页每天那 10 条
 * 只读库，不发任何 AI 请求。库里没内容时返回空，前端用自带话术池。
 */
route('GET', '/api/ai/daily', async (ctx) => {
  if (!checkRate(ctx.ip || '')) return { items: [], source: 'local', throttled: true };
  const d = ai.daily();
  // 带上模型名给登录页显示「由 AI 生成」，不给地址和密钥
  return { ...d, model: d.source === 'ai' ? ai.config().model : '' };
}, { public: true });

/**
 * POST /api/ai/generate —— 超管点「请求 AI 生成」
 * body: { prompt? }  超管可以自己写这次的额外要求
 * 只返回结果，不写库；超管在页面上逐条编辑后点保存才落库。
 */
route('POST', '/api/ai/generate', async (ctx) => {
  ctx.need('setting.manage');
  const b = ctx.body || {};
  try {
    return await ai.generate({ prompt: b.prompt });
  } catch (e) {
    bad(ai.describeError(e));
  }
});

/**
 * POST /api/ai/copies —— 超管确认后保存
 * body: { items: [{kind,tag,text}] }
 * 只追加新批次，不删除任何老数据。
 */
route('POST', '/api/ai/copies', async (ctx) => {
  ctx.need('setting.manage');
  const b = ctx.body || {};
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) bad('没有可保存的内容');
  try {
    const r = ai.saveBatch(items, ctx.user?.username || '');
    return { ...r, ...ai.status() };
  } catch (e) {
    bad(e.message || '保存失败');
  }
});

/** GET /api/ai/batches —— 设置页显示「库里已有几批、共几条」 */
route('GET', '/api/ai/batches', async (ctx) => {
  ctx.need('setting.manage');
  return { batches: ai.batches(), ...ai.status(), perDay: ai.PER_DAY, batchSize: ai.BATCH_SIZE };
});

/**
 * POST /api/ai/test —— 设置页的「测试连接」
 *
 * body: { prompt, base?, key?, model? }
 *   带了 base/key/model 就用页面输入框里的值（还没保存也能测），
 *   没带就用库里已保存的。
 *
 * 通了返回 { reply, model, ms, usage }；
 * 不通就把「结论 + 服务商原始报错」拼成一段话抛出去，前端原样显示在回答框里。
 */
route('POST', '/api/ai/test', async (ctx) => {
  ctx.need('setting.manage');
  const b = ctx.body || {};
  try {
    return await ai.test({
      prompt: b.prompt,
      base: b.base,
      key: b.key,
      model: b.model
    });
  } catch (e) {
    // 用 400 带出可读信息；前端 api() 会把 message 取出来显示
    bad(ai.describeError(e));
  }
});
