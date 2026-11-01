'use strict';
/**
 * 登录滑块验证（替代原来的图形验证码）
 *
 * 为什么换：4 位点阵字母要眯着眼看，还经常看错重来；滑块不用打字，一次就过。
 *
 * 流程（两个接口，都免登录）：
 *   1) GET  /api/auth/slider  → 发一个一次性挑战 id（5 分钟有效）
 *   2) POST /api/auth/slider  → 前端把拖动结果交上来，服务端核对后发一个验证 token（10 分钟有效）
 *   3) POST /api/auth/login   → 带上 slider_token，服务端确认 token 有效才继续校验密码
 *
 * 服务端核对什么：
 *   - 挑战 id 存在、没过期、只能用一次
 *   - 拖动进度 ≥ 97%（必须真的拖到右端）
 *   - 拖动耗时 350ms ～ 2 分钟（太快是脚本，太慢是挂着不管）
 *   - 轨迹采样点 ≥ 8 个（一次性跳到终点只有 1～2 个点）
 *   - 从发挑战到提交的服务器耗时 ≥ 300ms（服务端时钟，客户端改不了）
 *
 * 说明：这是「防手滑 + 挡掉最简单的脚本」，不是专业风控。
 * 真正的防暴力破解还是靠 routes/auth.js 里「输错 3 次锁 1 分钟」。
 */
const crypto = require('node:crypto');
const { HttpError } = require('./http-framework');
const { db } = require('./db');

const CHALLENGE_TTL = 5 * 60 * 1000;   // 挑战 5 分钟
const TOKEN_TTL = 10 * 60 * 1000;      // 通过后的 token 10 分钟
const MIN_PROGRESS = 0.97;             // 拖到 97% 以上算到底
const MIN_DURATION = 350;              // 毫秒
const MAX_DURATION = 120 * 1000;
const MIN_POINTS = 8;                  // 轨迹采样点
const MIN_SERVER_GAP = 300;            // 服务器侧至少过了这么久

const RATE_MAX = 30;                   // 每 IP 每分钟最多发 30 个挑战
const RATE_WINDOW = 60 * 1000;

const challenges = new Map(); // id -> { at, ip }
const tokens = new Map();     // token -> exp
const hits = new Map();       // ip -> { n, reset }

/** 开关沿用系统设置里的 login_captcha（设置页那一项已改叫「登录滑块验证」） */
function enabled() {
  try {
    const v = db.prepare("SELECT value FROM settings WHERE key='login_captcha'").get()?.value;
    if (v == null || v === '') return true;
    return !['off', '0', 'false', 'no'].includes(String(v).trim().toLowerCase());
  } catch {
    return true;
  }
}

function checkRate(ip) {
  const t = Date.now();
  let r = hits.get(ip);
  if (!r || r.reset <= t) { r = { n: 0, reset: t + RATE_WINDOW }; hits.set(ip, r); }
  r.n += 1;
  if (r.n > RATE_MAX) {
    const left = Math.max(1, Math.ceil((r.reset - t) / 1000));
    throw new HttpError(429, `验证请求过于频繁，请 ${left} 秒后再试`, { retryAfter: left });
  }
  if (hits.size > 2000) {
    for (const [k, v] of hits) if (v.reset <= t) hits.delete(k);
  }
}

function purge() {
  const t = Date.now();
  for (const [k, v] of challenges) if (v.at + CHALLENGE_TTL <= t) challenges.delete(k);
  for (const [k, exp] of tokens) if (exp <= t) tokens.delete(k);
  if (challenges.size > 3000) {
    for (const k of [...challenges.keys()].slice(0, challenges.size - 3000)) challenges.delete(k);
  }
  if (tokens.size > 3000) {
    for (const k of [...tokens.keys()].slice(0, tokens.size - 3000)) tokens.delete(k);
  }
}

/** 发一个挑战，前端拿 id 去渲染滑块 */
function issue(ip) {
  checkRate(ip || '');
  purge();
  const id = crypto.randomBytes(12).toString('hex');
  challenges.set(id, { at: Date.now(), ip: ip || '' });
  return id;
}

const fail = (msg) => { throw new HttpError(400, msg, { sliderFail: true }); };

/** 核对拖动结果，通过就发 token */
function verify({ id, progress, duration, points }) {
  const key = String(id || '').trim();
  const rec = challenges.get(key);
  if (!rec) fail('验证已失效，请重新拖动滑块');
  challenges.delete(key); // 一次性

  if (Date.now() - rec.at < MIN_SERVER_GAP) fail('手速太快了，请重新拖动滑块');

  const p = Number(progress);
  const d = Number(duration);
  const n = Number(points);
  if (!Number.isFinite(p) || p < MIN_PROGRESS) fail('请把滑块拖到最右边');
  if (!Number.isFinite(d) || d < MIN_DURATION) fail('拖动太快，请重新拖动滑块');
  if (d > MAX_DURATION) fail('拖动超时，请重新拖动滑块');
  if (!Number.isFinite(n) || n < MIN_POINTS) fail('请按住滑块平稳拖到右端');

  const token = crypto.randomBytes(18).toString('hex');
  tokens.set(token, Date.now() + TOKEN_TTL);
  return token;
}

/** 登录时核对 token；不通过就抛错，前端据此把滑块打回未验证状态 */
function checkToken(token) {
  const key = String(token || '').trim();
  const exp = tokens.get(key);
  if (!exp) fail('请先拖动滑块完成验证');
  if (exp <= Date.now()) { tokens.delete(key); fail('验证已过期，请重新拖动滑块'); }
  return true;
}

module.exports = { enabled, issue, verify, checkToken, MIN_PROGRESS };
