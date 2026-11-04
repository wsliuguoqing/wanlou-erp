'use strict';
/**
 * 老系统（SUM进销存 psi.sumdz.cn）登录探测：只打开登录页，把验证码高清截下来。
 * 用来验证「能不能自动读验证码」这一环，不提交任何登录请求，不动老系统数据。
 *
 * 用法：
 *   node scripts/migrate/probe-captcha.js [输出.png]
 *
 * 输出：验证码 PNG（默认 data/migrate/captcha.png）+ 终端打印元素信息。
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9600 + (process.pid % 150);
const PROFILE = path.join(os.tmpdir(), 'wl-oldprobe-' + process.pid);
const OLD = process.env.OLD_BASE || 'https://psi.sumdz.cn';
const OUT = process.argv[2] || path.join('data', 'migrate', 'captcha.png');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdp() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const target = list.find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  };
  return {
    send: (method, params = {}) => new Promise((res, rej) => {
      const mid = ++id;
      pending.set(mid, { res, rej });
      ws.send(JSON.stringify({ id: mid, method, params }));
    }),
    close: () => ws.close(),
  };
}

(async () => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const proc = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--window-size=1280,900', 'about:blank'
  ], { stdio: 'ignore' });

  let c;
  try {
    for (let i = 0; i < 60; i++) {
      try { await fetch(`http://127.0.0.1:${PORT}/json/version`); break; } catch { await wait(250); }
    }
    c = await cdp();
    await c.send('Page.enable');
    await c.send('Runtime.enable');

    const evalJs = async (expr) => {
      const r = await c.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
      return r.result.value;
    };

    await c.send('Page.navigate', { url: OLD + '/' });
    await wait(1500);

    // 等验证码图片本身加载完（naturalWidth > 0 才是真的画出来了）
    let info = null;
    for (let i = 0; i < 40; i++) {
      info = await evalJs(`(() => {
        const img = document.querySelector('#captcha');
        if (!img || !img.naturalWidth) return null;
        const r = img.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height),
                 x: Math.round(r.x), y: Math.round(r.y),
                 nat: img.naturalWidth + 'x' + img.naturalHeight, src: img.getAttribute('src') };
      })()`);
      if (info) break;
      await wait(250);
    }
    if (!info) throw new Error('验证码图片没有加载出来，页面结构可能变了');

    console.log('登录页标题：', await evalJs('document.title'));
    console.log('验证码元素：', JSON.stringify(info));

    // 3 倍放大截图，看清笔画
    const shot = await c.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: info.x, y: info.y, width: info.w, height: info.h, scale: 3 }
    });
    fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
    console.log('已保存：', path.resolve(OUT), `(${fs.statSync(OUT).size} 字节)`);
  } finally {
    if (c) c.close();
    proc.kill();
  }
})().catch((e) => { console.error('失败：', e.message); process.exit(1); });
