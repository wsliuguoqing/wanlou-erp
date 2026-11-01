'use strict';
/**
 * 通用 PDF 导出
 *
 * 前端把已经排好版的 A4 HTML 发过来，服务端交给本机浏览器渲染成 PDF 返回。
 * 之所以让前端传 HTML：打印模板（报价单、出库单）只有前端一份，
 * 后端再写一份必然会对不上，改一处忘一处。
 *
 * 安全：渲染前去掉 <script> 与 on* 事件属性，图片换成内嵌 base64，
 * 这样渲染出的页面是纯静态的，不会回连任何地址。
 */
const fs = require('node:fs');
const path = require('node:path');
const { route, bad } = require('../http-framework');
const { sendFile } = require('../biz-common');
const { htmlToPdf, hasBrowser } = require('../pdf');

const WEB_DIR = path.join(__dirname, '..', '..', 'web');
const PDF_MIME = 'application/pdf';
const MAX_HTML = 4 * 1024 * 1024;

const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp'
};

/** 把 src="/logo.png" 换成内嵌 base64：临时页面是本地文件，相对路径取不到站点资源 */
function inlineLocalImages(html) {
  return html.replace(/(<img\b[^>]*?\ssrc=")\/([^"?]+)(\?[^"]*)?(")/gi, (all, head, rel, query, tail) => {
    const file = path.join(WEB_DIR, rel);
    if (!file.startsWith(WEB_DIR)) return all;
    const mime = MIME_BY_EXT[path.extname(file).slice(1).toLowerCase()];
    if (!mime) return all;
    try {
      return head + 'data:' + mime + ';base64,' + fs.readFileSync(file).toString('base64') + tail;
    } catch {
      return all;
    }
  });
}

/** 去掉脚本和事件属性，只留静态排版 */
function sanitize(html) {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
    .replace(/javascript:/gi, '');
}

function safeName(name, fallback) {
  const s = String(name || '').replace(/[\\/:*?"<>|\r\n]/g, '').trim();
  return s || fallback;
}

route('POST', '/api/print/pdf', async (ctx) => {
  if (!hasBrowser()) {
    bad('本机没有找到 Edge 或 Chrome，暂时无法直接生成 PDF。请改用「打印」，在打印窗口的「目标打印机」里选「另存为 PDF」。');
  }
  const html = String(ctx.body.html || '');
  if (!html.trim()) bad('缺少要导出的内容');
  if (html.length > MAX_HTML) bad('内容过大，无法生成 PDF');

  const filename = safeName(ctx.body.filename, '导出.pdf');
  const buf = await htmlToPdf(inlineLocalImages(sanitize(html)));
  return sendFile(ctx, buf, filename.endsWith('.pdf') ? filename : filename + '.pdf', PDF_MIME);
});
