'use strict';
/**
 * 老系统 HTTP 客户端：拿 01-login 存下的 cookie 直接请求，不再驱动浏览器。
 *
 * 为什么不用浏览器：入库单列表页 1.9MB，无头浏览器经常在渲染完成前就超时，
 * 拿到的是 chrome-error 页；而同样的页面用 HTTP 只要 6 秒，且能精确控制并发与重试。
 * 浏览器只在登录那一步用（要读验证码）。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const OUT = path.join(ROOT, 'data', 'migrate');
const SESSION = path.join(OUT, 'session.json');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function loadSession() {
  if (!fs.existsSync(SESSION)) throw new Error('还没有登录态，先跑 node scripts/migrate/01-login.js');
  const s = JSON.parse(fs.readFileSync(SESSION, 'utf8'));
  // 只要老系统域下的 cookie，别把 Bing/MSN 的一堆垃圾带过去
  const cookies = (s.cookies || []).filter((k) => /psi\.sumdz\.cn$/.test(k.domain));
  return { base: s.base, cookie: cookies.map((k) => `${k.name}=${k.value}`).join('; ') };
}

/**
 * @param {{gap?:number, retry?:number, timeout?:number}} opt
 */
function client(opt = {}) {
  const { base, cookie } = loadSession();
  const gap = opt.gap == null ? 200 : opt.gap;
  const retry = opt.retry == null ? 3 : opt.retry;
  const timeout = opt.timeout || 60000;
  let last = 0;

  async function get(pathOrUrl, extraHeaders = {}) {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : base + pathOrUrl;
    let lastErr;
    for (let attempt = 1; attempt <= retry; attempt++) {
      // 限速：两次请求之间至少隔 gap 毫秒，别给生产系统压力
      const since = Date.now() - last;
      if (since < gap) await wait(gap - since);
      last = Date.now();
      try {
        const r = await fetch(url, {
          headers: { Cookie: cookie, 'X-Requested-With': 'XMLHttpRequest', ...extraHeaders },
          signal: AbortSignal.timeout(timeout)
        });
        const text = await r.text();
        if (text.includes('id="login-form"') && !url.includes('/login')) {
          throw new Error('登录态失效（被重定向到登录页）');
        }
        return { status: r.status, text, url };
      } catch (e) {
        lastErr = e;
        if (attempt < retry) await wait(800 * attempt);
      }
    }
    throw lastErr;
  }

  async function getJson(pathOrUrl) {
    const r = await get(pathOrUrl);
    try { return JSON.parse(r.text); } catch { throw new Error('不是 JSON：' + r.text.slice(0, 120)); }
  }

  return { get, getJson, base };
}

/** 从列表页 HTML 里抠出单据 id（checkbox 的 value）与单号 */
function parseDocRows(html) {
  const rows = [...html.matchAll(/<tr[\s>][\s\S]*?<\/tr>/g)].map((m) => m[0]);
  const out = [];
  for (const tr of rows) {
    const idm = /value="(\d+)"\s+name="storage_select"/.exec(tr);
    if (!idm) continue;
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) =>
      m[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim());
    out.push({ id: idm[1], sn: cells[1] || '', cells });
  }
  return out;
}

module.exports = { client, loadSession, parseDocRows, wait };
