'use strict';
/**
 * 回归：登录滑块验证（2026-11 起替代图形验证码）
 *
 * 验证点：
 *   1. 取挑战接口返回一次性 id
 *   2. 不带滑块 token 登录被拒，并带 sliderFail 让前端打回滑块
 *   3. 没拖到底（进度不够）被拒
 *   4. 拖太快 / 轨迹点太少被拒
 *   5. 挑战只能用一次，重复提交报「已失效」
 *   6. 正常拖动 → 拿到 token → 能登录
 *   7. 滑块没过不消耗「密码输错 3 次锁 1 分钟」的次数
 *   8. 系统设置里关掉开关后，登录不再要求滑块
 *   9. 同一 IP 每分钟最多发 30 个挑战，第 31 个被限流
 *
 * 用法：node test/slider-test.js
 * 自己在临时数据目录起服务（端口 3997），跑完关掉，不碰 data/wanlou.db。
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = Number(process.env.TEST_PORT) || 3997;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-slider-'));

let token = '';
let failed = 0;
const ok = (cond, msg, extra) => {
  if (cond) console.log('  ✓ ' + msg);
  else { console.error('  ✗ ' + msg + (extra ? `　→ ${extra}` : '')); failed++; }
};

async function raw(p, method = 'GET', body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json() };
}
async function api(p, method = 'GET', body) {
  const r = await raw(p, method, body);
  if (!r.json.ok) throw new Error(r.json.message || '请求失败');
  return r.json.data;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 取挑战 */
async function challenge() {
  const d = await api('/api/auth/slider');
  if (!d || d.enabled === false) throw new Error('滑块验证被关掉了');
  return d.id;
}

/** 提交拖动结果 */
function submit(id, { progress = 1, duration = 420, points = 14 } = {}) {
  return raw('/api/auth/slider', 'POST', { id, progress, duration, points });
}

/** 完整走一遍：取挑战 → 等一会儿 → 提交，返回 token */
async function passSlider() {
  const id = await challenge();
  await sleep(380);
  const r = await submit(id);
  if (!r.json.ok) throw new Error('滑块验证失败：' + r.json.message);
  return r.json.data.token;
}

async function waitReady(ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/auth/me');
      if (res.status === 401) return true;
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  return false;
}

(async () => {
  console.log('\n========== 登录滑块验证回归 ==========\n');
  console.log('  临时数据目录：' + DATA_DIR);

  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), WL_DATA_DIR: DATA_DIR },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', d => { log += d.toString(); });
  child.stderr.on('data', d => { log += d.toString(); });
  const cleanup = () => {
    try { child.kill(); } catch {}
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch {}
  };

  try {
    if (!await waitReady()) {
      console.error('服务没起来：\n' + log);
      cleanup();
      process.exit(1);
    }
    ok(true, '测试服务已启动');

    /* ---------- 1. 取挑战 ---------- */
    console.log('\n--- 1. 取滑块挑战 ---\n');
    const d = await api('/api/auth/slider');
    ok(d.enabled === true, '接口返回 enabled=true');
    ok(typeof d.id === 'string' && d.id.length >= 16, `挑战 id=${String(d.id).slice(0, 8)}…`);
    ok(!('answer' in d) && !('target' in d), '响应里不带任何答案字段');

    /* ---------- 2. 不带 token 登录 ---------- */
    console.log('\n--- 2. 不带滑块 token 登录 ---\n');
    let r = await raw('/api/auth/login', 'POST', { username: 'admin', password: 'admin123' });
    ok(r.status === 400 && /滑块/.test(r.json.message), `被拒绝：${r.json.message}`);
    ok(r.json.sliderFail === true, '带 sliderFail 标记，前端会把滑块打回未验证');

    /* ---------- 3. 没拖到底 ---------- */
    console.log('\n--- 3. 没拖到底 ---\n');
    let id = await challenge();
    await sleep(380);
    r = await submit(id, { progress: 0.6 });
    ok(r.status === 400 && /拖到最右/.test(r.json.message), `被拒绝：${r.json.message}`);
    ok(r.json.sliderFail === true, '带 sliderFail 标记');

    /* ---------- 4. 拖太快 / 轨迹点太少 ---------- */
    console.log('\n--- 4. 拖太快、轨迹点太少 ---\n');
    id = await challenge();
    await sleep(380);
    r = await submit(id, { duration: 80 });
    ok(r.status === 400 && /太快/.test(r.json.message), `拖太快被拒：${r.json.message}`);

    id = await challenge();
    await sleep(380);
    r = await submit(id, { points: 3 });
    ok(r.status === 400 && /平稳/.test(r.json.message), `轨迹点太少被拒：${r.json.message}`);

    // 刚发挑战就提交：服务器侧间隔不够
    id = await challenge();
    r = await submit(id);
    ok(r.status === 400 && /手速/.test(r.json.message), `立刻提交被拒：${r.json.message}`);

    /* ---------- 5. 挑战一次性 ---------- */
    console.log('\n--- 5. 挑战只能用一次 ---\n');
    id = await challenge();
    await sleep(380);
    const good = await submit(id);
    ok(good.json.ok === true && !!good.json.data.token, '第一次提交通过，拿到 token');
    const again = await submit(id);
    ok(again.status === 400 && /失效/.test(again.json.message), `重复提交被拒：${again.json.message}`);

    /* ---------- 6. 正常登录 ---------- */
    console.log('\n--- 6. 带 token 登录 ---\n');
    r = await raw('/api/auth/login', 'POST', {
      username: 'admin', password: 'admin123', slider_token: good.json.data.token
    });
    ok(r.json.ok === true && !!r.json.data.token, '滑块 token 有效，登录成功');
    token = r.json.data.token;

    /* ---------- 7. 滑块没过不消耗密码失败次数 ---------- */
    console.log('\n--- 7. 滑块失败不影响密码锁定计数 ---\n');
    for (let i = 0; i < 4; i++) {
      const bad = await challenge();
      await sleep(360);
      await submit(bad, { progress: 0.5 }); // 故意没拖到底
      await raw('/api/auth/login', 'POST', { username: 'admin', password: 'admin123' });
    }
    const t2 = await passSlider();
    r = await raw('/api/auth/login', 'POST', { username: 'admin', password: 'admin123', slider_token: t2 });
    ok(r.json.ok === true, '连错 4 次滑块后，密码正确仍能登录（没被锁）');
    ok(r.status !== 429, '没有被误判成密码连错而锁定');
    token = r.json.data.token;

    /* ---------- 8. 关掉开关 ---------- */
    console.log('\n--- 8. 系统设置里关掉验证 ---\n');
    await api('/api/settings', 'PUT', { login_captcha: '0' });
    const off = await api('/api/auth/slider');
    ok(off.enabled === false, '取挑战接口返回 enabled=false');
    r = await raw('/api/auth/login', 'POST', { username: 'admin', password: 'admin123' });
    ok(r.json.ok === true, '关闭后不带滑块 token 也能登录');
    token = r.json.data.token;
    await api('/api/settings', 'PUT', { login_captcha: '1' });
    const on = await api('/api/auth/slider');
    ok(on.enabled === true, '重新打开后恢复要求滑块');

    /* ---------- 9. 限流 ---------- */
    console.log('\n--- 9. 同一 IP 每分钟发挑战上限 ---\n');
    let hit = 0;
    for (let i = 0; i < 40; i++) {
      const res = await raw('/api/auth/slider');
      if (res.status === 429) { hit = i + 1; break; }
    }
    ok(hit > 0, `第 ${hit} 次被限流`);
    if (hit) {
      const res = await raw('/api/auth/slider');
      ok(res.status === 429 && res.json.retryAfter > 0, `限流带 retryAfter=${res.json.retryAfter} 秒`);
    }

  } catch (e) {
    console.error('\n  ✗ 执行出错：' + e.message);
    failed++;
  } finally {
    console.log('\n========== 测试结束 ==========');
    console.log(failed ? `发现 ${failed} 个问题` : '全部通过');
    console.log('');
    cleanup();
    process.exit(failed ? 1 : 0);
  }
})();
