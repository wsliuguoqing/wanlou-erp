'use strict';
/**
 * 万楼进销存系统 - 服务入口
 * 启动：node src/server/server.js（或 npm start，走 scripts/start-prod.js 带 WAL 自愈）
 * 默认端口 3000，可通过环境变量 PORT 修改；监听地址默认 0.0.0.0，可用 HOST 改（放 nginx 后面设 127.0.0.1）
 */
// node:sqlite 从 Node 22.5 起内置，版本低了连 require 都过不去，这里先给一句能照做的提示
const [NODE_MAJOR, NODE_MINOR] = process.versions.node.split('.').map(Number);
if (NODE_MAJOR < 22 || (NODE_MAJOR === 22 && NODE_MINOR < 5)) {
  console.error(`[启动失败] 需要 Node.js 22.5 或更高版本，当前是 ${process.versions.node}`);
  console.error('  到 https://nodejs.org 下载安装 LTS 版本后再启动（腾讯云部署见 docs/腾讯云部署指南.md）。');
  process.exit(1);
}
const os = require('node:os');
const { createServer } = require('./http-framework');
const { db, seeded, DB_FILE } = require('./db');

// 加载所有路由（顺序无关，注册即生效）
require('./routes/auth');
require('./routes/users');
require('./routes/base');
require('./routes/docs');
require('./routes/inventory-reports');
require('./routes/checks');
require('./routes/exports');
// 2026-11 新增：报价单、合同（含电子签章）、供应商价格表、补货计划
require('./routes/quotes');
require('./routes/contracts');
require('./routes/prices');
require('./routes/replenish');
require('./routes/invoices');   // 开票申请：销售提交、财务开票并上传发票原件
require('./routes/print');
// 筛选栏的输入提示（客户/供应商/物料/品牌/型号，按常用排序）
require('./routes/suggest');
// 登录页天气（公开接口，免登录）
require('./routes/weather');
// 登录页 AI 话术（公开接口，未配置模型时返回 source=local，前端用自带话术池）
require('./routes/ai');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const server = createServer();

// 端口被占用是最常见的启动失败：多半是系统已经在另一个窗口跑着，
// 直接把原始堆栈抛给用户看不懂，这里改成能照做的提示。
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('');
    console.error(`  [启动失败] 端口 ${PORT} 已经被占用`);
    console.error('  通常是系统已经在另一个窗口运行了（或者上次没关干净）。');
    console.error('  处理办法：');
    console.error(`   1) 直接打开浏览器用 http://localhost:${PORT}，说明服务已经在跑；`);
    console.error('   2) 想重启：先双击 停止系统.bat 结束旧进程，再双击 启动系统.bat；');
    console.error(`   3) 也可以换端口：set PORT=3001 然后运行启动脚本。`);
    console.error('');
    process.exit(1);
  }
  console.error('[启动失败]', err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const ips = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const it of ifaces[name] || []) {
      if (it.family === 'IPv4' && !it.internal) ips.push(it.address);
    }
  }

  console.log('');
  console.log('  ╔══════════════════════════════════════════════╗');
  console.log('  ║        万楼进销存系统  已启动                ║');
  console.log('  ╚══════════════════════════════════════════════╝');
  console.log('');
  console.log(`  本机访问   http://localhost:${PORT}`);
  ips.forEach(ip => console.log(`  局域网访问 http://${ip}:${PORT}`));
  console.log('');
  if (seeded) {
    console.log('  ── 首次启动，已初始化数据库 ──');
    console.log('  超级管理员账号：admin');
    console.log('  初始密码：      admin123');
    console.log('  请登录后立即修改密码');
    console.log('');
  }
  console.log(`  数据库文件 ${DB_FILE}`);
  console.log('  按 Ctrl+C 停止服务');
  console.log('');
});

process.on('uncaughtException', (err) => {
  console.error('[未捕获异常]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[未处理的 Promise 拒绝]', err);
});

// systemd / docker stop 发的是 SIGTERM：优雅关连接、把 WAL 合并回主库再退出，
// 免得下次启动带着残留 wal/shm（start-prod.js 有自愈，但能不留就不留）
let closing = false;
function shutdown(sig) {
  if (closing) return;
  closing = true;
  console.log(`\n  收到 ${sig}，正在停止服务…`);
  const done = () => {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch { /* 已关或库忙就算了 */ }
    process.exit(0);
  };
  server.close(done);
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  setTimeout(done, 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
