'use strict';
/**
 * AI 话术接口回归测试
 *
 * 覆盖：超管生成 50 条 → 入库只追加 → 员工端按天取 10 条 → 周末随机 →
 *       权限（未登录不能生成）→ 测试连接的各种报错。
 *
 * 两个安全措施：
 *   1. 跑前备份 settings 里的 ai_*，跑完原样写回，不冲掉真密钥；
 *   2. 记录测试前 ai_copies 的最大 id，跑完删掉测试期间插入的行，不污染话术库。
 */
const http = require('node:http');
const { loginToken } = require('./login-helper');
const { db } = require('../src/server/db');

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const USER = 'admin';
const PASS = 'admin123';
const GEN_COUNT = 50;

const AI_KEYS = ['ai_base', 'ai_model', 'ai_key'];
const backup = AI_KEYS.map(key => {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return { key, value: row ? row.value : null };
});
const maxIdBefore = (db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM ai_copies').get() || { m: 0 }).m;

function cleanup() {
  const up = db.prepare(`INSERT INTO settings(key,value) VALUES (?,?)
                         ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
  const del = db.prepare('DELETE FROM settings WHERE key=?');
  for (const { key, value } of backup) {
    if (value === null) del.run(key);
    else up.run(key, value);
  }
  // 删掉本次测试写进去的话术，保留用户自己的批次
  try { db.prepare('DELETE FROM ai_copies WHERE id > ?').run(maxIdBefore); } catch { /* 表可能还不存在 */ }
}
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

let failed = 0;
const ok = (cond, msg, extra) => {
  if (cond) console.log('  ✓ ' + msg);
  else { failed++; console.log('  ✗ ' + msg + (extra ? '  →  ' + extra : '')); }
};

/** 假模型服务：只认 sk-good，话术请求返回 50 条 JSON */
function startMock() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', c => { raw += c; });
      req.on('end', () => {
        if (req.url !== '/v1/chat/completions') {
          res.writeHead(404); return res.end('{"error":{"message":"not found"}}');
        }
        if ((req.headers.authorization || '') !== 'Bearer sk-good') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          return res.end('{"error":{"message":"Authentication Fails, Your api key is invalid"}}');
        }
        // 生成话术要求 JSON 数组；测试连接只是普通问答
        const wantsJson = raw.includes('JSON');
        const items = [];
        if (wantsJson) {
          for (let i = 1; i <= GEN_COUNT; i++) {
            items.push(i % 5 === 0
              ? { kind: 'greet', tag: '问候', text: '问候语第 ' + i + ' 条' }
              : { kind: 'tip', tag: '报价', text: '话术第 ' + i + ' 条' });
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: wantsJson ? JSON.stringify(items) : '这是假模型返回的一句话。' } }],
          usage: { total_tokens: 42 }
        }));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

const api = async (path, { method = 'GET', token, body } = {}) => {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json() };
};

(async () => {
  const { srv, port } = await startMock();
  const MOCK = 'http://127.0.0.1:' + port + '/v1';

  console.log('\n【1】登录 + 保存 AI 配置');
  const token = await loginToken(BASE, USER, PASS);
  ok(!!token, '拿到登录 token');
  const save = await api('/api/settings', {
    method: 'PUT', token,
    body: { ai_base: MOCK, ai_model: 'mock-model', ai_key: 'sk-good' }
  });
  ok(save.json.ok, '设置保存成功');

  console.log('\n【2】测试连接');
  const t1 = await api('/api/ai/test', {
    method: 'POST', token, body: { prompt: '你好', base: MOCK, model: 'mock-model', key: 'sk-good' }
  });
  ok(t1.json.ok && /假模型/.test(t1.json.data.reply), '通了并返回模型原话');
  const t2 = await api('/api/ai/test', {
    method: 'POST', token, body: { prompt: '你好', base: MOCK, key: 'sk-bad' }
  });
  ok(t2.status === 400 && /密钥无效/.test(t2.json.message), '密钥错时回答框拿到「密钥无效」');

  console.log('\n【3】生成 50 条');
  const gen = await api('/api/ai/generate', { method: 'POST', token, body: { prompt: '多写点门幅的事' } });
  ok(gen.json.ok, '生成成功', JSON.stringify(gen.json).slice(0, 120));
  ok(gen.json.data.count === GEN_COUNT, `返回 ${GEN_COUNT} 条`, String(gen.json.data.count));
  const its = gen.json.data.items || [];
  ok(its.length === GEN_COUNT, '条数对得上');
  // 交错排序：前 5 条里必须有问候，不能全是问候
  const firstFive = its.slice(0, 5);
  ok(firstFive.some(x => x.kind === 'greet'), '每 5 条里插了 1 条问候');
  ok(firstFive.some(x => x.kind !== 'greet'), '前 5 条不是清一色问候');

  console.log('\n【4】保存入库（只追加）');
  const s1 = await api('/api/ai/copies', { method: 'POST', token, body: { items: its } });
  ok(s1.json.ok, '第一批保存成功');
  ok(s1.json.data.count === GEN_COUNT, `入库 ${GEN_COUNT} 条`);
  const batch1 = s1.json.data.batchId;
  ok(!!batch1, '拿到批次号 ' + batch1);

  const s2 = await api('/api/ai/copies', { method: 'POST', token, body: { items: its.slice(0, 10) } });
  ok(s2.json.ok, '第二批保存成功');
  const lib = await api('/api/ai/batches', { token });
  ok(lib.json.data.batches >= 2, '库里有 2 批以上（老的没被删）', String(lib.json.data.batches));
  ok(lib.json.data.total >= GEN_COUNT + 10, `总条数累加（${lib.json.data.total}）`);

  console.log('\n【5】员工端每天 10 条');
  const d1 = await api('/api/ai/daily');
  ok(d1.json.data.items.length === 10, '返回 10 条', String(d1.json.data.items.length));
  ok(d1.json.data.source === 'ai', 'source=ai');
  ok(d1.json.data.batchId === s2.json.data.batchId, '取的是最新一批');
  const d2 = await api('/api/ai/daily');
  ok(JSON.stringify(d1.json.data.items) === JSON.stringify(d2.json.data.items), '同一天刷新内容不变');

  console.log('\n【6】按工作日取不同区间（直接调模块，传日期）');
  const ai = require('../src/server/ai');
  const mon = ai.daily(new Date(2026, 10, 2)); // 周一
  const tue = ai.daily(new Date(2026, 10, 3)); // 周二
  const sat = ai.daily(new Date(2026, 10, 7)); // 周六
  ok(mon.dayIndex === 1 && mon.items.length === 10, '周一取第 1 组');
  ok(tue.dayIndex === 2 && tue.items.length === 10, '周二取第 2 组');
  ok(JSON.stringify(mon.items) !== JSON.stringify(tue.items), '周一和周二内容不同');
  ok(sat.weekend === true && sat.items.length === 10, '周末随机取 10 条');
  const sat2 = ai.daily(new Date(2026, 10, 7));
  ok(JSON.stringify(sat.items) === JSON.stringify(sat2.items), '周末同一天内容稳定');

  console.log('\n【7】权限：员工端拿不到生成接口');
  const noAuth = await api('/api/ai/generate', { method: 'POST', body: { prompt: 'x' } });
  ok(noAuth.status === 401 || noAuth.status === 403, '未登录不能生成', String(noAuth.status));
  const dailyNoAuth = await api('/api/ai/daily');
  ok(dailyNoAuth.json.ok, '员工端读话术不需要登录（登录页要用）');

  console.log('\n【8】库里没内容时回落本地');
  // 库里可能已经有超管存的真话术，这里先整体快照、清空、查完立刻写回，
  // 不能只删测试插入的那部分，否则「空库」这个场景根本测不到。
  const snapshot = db.prepare('SELECT * FROM ai_copies').all();
  let empty;
  try {
    db.prepare('DELETE FROM ai_copies').run();
    empty = await api('/api/ai/daily');
  } finally {
    if (snapshot.length) {
      const ins = db.prepare(
        'INSERT INTO ai_copies(id,batch_id,seq,kind,tag,text,created_at,created_by) VALUES (?,?,?,?,?,?,?,?)'
      );
      db.exec('BEGIN');
      try {
        for (const r of snapshot) {
          ins.run(r.id, r.batch_id, r.seq, r.kind, r.tag, r.text, r.created_at, r.created_by);
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        console.error('！话术库恢复失败，请检查：', e.message);
      }
    }
  }
  ok(empty.json.data.source === 'local' && empty.json.data.items.length === 0, '没数据时返回空，前端用自带话术');
  ok(snapshot.length === 0 || (await api('/api/ai/batches', { token })).json.data.total >= snapshot.length,
    '话术库已恢复原样');

  srv.close();
  cleanup();
  console.log('（已恢复原 AI 配置，并清掉测试写入的话术）');
  console.log(failed ? `\n✗ ${failed} 项失败\n` : '\n✓ 全部通过\n');
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error('测试异常：', e.message);
  cleanup();
  process.exit(1);
});
