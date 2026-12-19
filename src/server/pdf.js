'use strict';
/**
 * HTML → PDF
 *
 * 不引第三方库：借用本机已安装的 Edge / Chrome 的「无头打印成 PDF」能力。
 * 好处是打印模板只有前端一份（pages-quote.js 里的 quoteA4、pages-docs.js 里的 outDocA4），
 * 导出的 PDF 和屏幕上预览、纸上打印出来的完全一样，中文字体由浏览器负责，不会缺字或乱码。
 *
 * 用法：htmlToPdf(完整 HTML 字符串) -> Promise<Buffer>
 * 找不到浏览器时抛出带操作建议的错误，前端会引导用户改用「打印 → 另存为 PDF」。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');

/** 常见安装位置；也可用环境变量 WL_BROWSER 指定 */
const CANDIDATES = [
  process.env.WL_BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
];

let cached = null; // undefined=还没找过；''=没找到；其它=路径

function findBrowser() {
  if (cached !== null) return cached;
  cached = '';
  for (const p of CANDIDATES) {
    if (!p) continue;
    try {
      if (fs.statSync(p).isFile()) { cached = p; break; }
    } catch { /* 下一个 */ }
  }
  return cached;
}

function hasBrowser() {
  return !!findBrowser();
}

/**
 * 等待 PDF 落盘
 * Edge/Chrome 的无头进程会把活儿交给子进程，父进程几十毫秒就退出了，
 * 直接读文件必然读到「不存在」，所以这里轮询到文件大小连续两次不变为止。
 */
function waitForPdf(pdfPath, maxMs) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    let lastSize = -1;
    let stable = 0;
    const tick = () => {
      let size = 0;
      try { size = fs.statSync(pdfPath).size; } catch { size = 0; }
      if (size > 200) {
        if (size === lastSize) stable++;
        else { stable = 0; lastSize = size; }
        if (stable >= 2) return resolve(size);
      }
      if (Date.now() - start > maxMs) return reject(new Error('等待 PDF 输出超时'));
      setTimeout(tick, 150);
    };
    tick();
  });
}

/**
 * 把 HTML 渲染成 PDF
 * 页面尺寸、页边距由 HTML 里的 @page 决定，所以 A4 竖版/横版不用在这里传参
 */
function htmlToPdf(html, opts = {}) {
  const timeout = opts.timeout || 30000;
  return new Promise((resolve, reject) => {
    const browser = findBrowser();
    if (!browser) {
      return reject(new Error('本机没有找到 Edge 或 Chrome，无法直接生成 PDF'));
    }
    let dir;
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wlpdf-'));
    } catch (e) {
      return reject(new Error('创建临时目录失败：' + e.message));
    }
    const htmlPath = path.join(dir, 'page.html');
    const pdfPath = path.join(dir, 'out.pdf');

    const cleanup = () => {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    };

    try {
      fs.writeFileSync(htmlPath, html, 'utf8');
    } catch (e) {
      cleanup();
      return reject(new Error('写入临时文件失败：' + e.message));
    }

    const args = [
      '--headless',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--no-pdf-header-footer',
      '--user-data-dir=' + path.join(dir, 'profile'),
      '--print-to-pdf=' + pdfPath
    ];
    // Linux 上以普通用户/服务账号跑时，Chrome 的沙箱常起不来（报 sandbox 相关错误）；
    // 这里渲染的是本系统自己生成的单据 HTML，关掉沙箱没有外部输入风险
    if (process.platform === 'linux') args.push('--no-sandbox');
    args.push(pathToFileURL(htmlPath).href);

    execFile(browser, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err) => {
      // 浏览器本身启动失败（路径失效、权限不足）就不必再等了
      if (err && (err.code === 'ENOENT' || err.code === 'EACCES')) {
        cleanup();
        return reject(new Error('浏览器无法启动：' + (err.message || err.code)));
      }
      waitForPdf(pdfPath, timeout)
        .then(() => {
          let buf = null;
          try { buf = fs.readFileSync(pdfPath); } catch (e) { cleanup(); return reject(new Error('读取 PDF 失败：' + e.message)); }
          cleanup();
          if (buf.length > 200 && buf.slice(0, 5).toString() === '%PDF-') return resolve(buf);
          return reject(new Error('PDF 输出不完整'));
        })
        .catch((e) => {
          cleanup();
          reject(new Error(e.message || 'PDF 生成失败'));
        });
    });
  });
}

module.exports = { htmlToPdf, hasBrowser, findBrowser };
