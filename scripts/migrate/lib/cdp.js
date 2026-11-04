'use strict';
/**
 * 迁移脚本共用的 CDP 小封装：起一个独立 Edge 无头实例，暴露 send/evalJs。
 * 不复用项目里其它临时脚本，迁移工具要单独能跑、能留档。
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 启动浏览器并连上调试通道。
 * @param {{port:number, profile?:string, width?:number, height?:number}} opt
 */
async function launch(opt = {}) {
  const PORT = opt.port || 9600 + (process.pid % 150);
  const PROFILE = opt.profile || path.join(os.tmpdir(), 'wl-mig-' + process.pid);
  fs.mkdirSync(PROFILE, { recursive: true });

  const proc = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    `--window-size=${opt.width || 1440},${opt.height || 900}`, 'about:blank'
  ], { stdio: 'ignore' });

  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { await fetch(`http://127.0.0.1:${PORT}/json/version`); ready = true; break; } catch { await wait(250); }
  }
  if (!ready) { proc.kill(); throw new Error('Edge 调试端口没起来，可能是端口被占或上一个实例还锁着 profile'); }

  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const target = list.find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP 连接失败')); });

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

  const send = (method, params = {}) => new Promise((res, rej) => {
    const mid = ++id;
    pending.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });

  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    }
    return r.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');

  return {
    send, evalJs, port: PORT,
    close() { try { ws.close(); } catch {} try { proc.kill(); } catch {} }
  };
}

/** 把元素区域截图存成 PNG（scale 放大，便于看清验证码） */
async function shotElement(c, selector, outFile, scale = 3) {
  const rect = await c.evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width) return null;
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  })()`);
  if (!rect) throw new Error(`找不到元素：${selector}`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const shot = await c.send('Page.captureScreenshot', {
    format: 'png',
    clip: { ...rect, scale }
  });
  fs.writeFileSync(outFile, Buffer.from(shot.data, 'base64'));
  return outFile;
}

/** 轮询等待一个文件出现并读到非空内容，读到后删掉，避免下次误用 */
async function waitForFile(file, timeoutMs = 180000, intervalMs = 400) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const s = fs.readFileSync(file, 'utf8').trim();
      if (s) { fs.unlinkSync(file); return s; }
    } catch {}
    await wait(intervalMs);
  }
  throw new Error(`等待 ${file} 超时（${Math.round(timeoutMs / 1000)}s）`);
}

module.exports = { launch, shotElement, waitForFile, wait, EDGE };
