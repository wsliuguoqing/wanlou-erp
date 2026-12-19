'use strict';
/**
 * 正式环境启动脚本（本地 Windows 双击启动、腾讯云 Linux 的 systemd 都用它）。
 *
 * 和 scripts/start-preview.js 的区别：预览库坏了可以重建，正式库不行。
 *   - 启动前先做一次「可写探测」：能 checkpoint、能建删临时表，才算正常；
 *   - 万一是上次没正常退出留下的 wal/shm 导致降级只读：
 *     先把 db + wal + shm 原样留档到 data/wal-recover-时间戳/，再在留档副本上把 WAL
 *     合并进主库，合并成功才把干净的主库放回去。原来的文件一份不删（除了已被合并的 wal/shm）。
 *   - 回收失败就停下并打印处理办法，绝不带着只读库硬启动。
 *
 * 环境变量：
 *   PORT        监听端口，默认 3000
 *   HOST        监听地址，默认 0.0.0.0（放 nginx 后面建议设 127.0.0.1）
 *   WL_DATA_DIR 数据目录，默认 <项目根>/data
 *
 * 用法：
 *   node scripts/start-prod.js
 *   PORT=3001 WL_DATA_DIR=/opt/wanlou/data node scripts/start-prod.js
 */
// 版本不够时先给一句人话：node:sqlite 从 Node 22.5 起才内置
const [MAJOR, MINOR] = process.versions.node.split('.').map(Number);
if (MAJOR < 22 || (MAJOR === 22 && MINOR < 5)) {
  console.error('[启动失败] 需要 Node.js 22.5 或更高版本，当前是 ' + process.versions.node);
  console.error('  到 https://nodejs.org 下载安装 LTS 版本后再启动。');
  process.exit(1);
}
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.resolve(process.env.WL_DATA_DIR || path.join(ROOT, 'data'));
const DB_FILE = path.join(DATA_DIR, 'wanlou.db');

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 打开 + 合并 WAL + 试写一张临时表；任何一步失败都算不可写 */
function probe(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec('CREATE TABLE IF NOT EXISTS _wtest(x)');
    db.exec('DROP TABLE _wtest');
  } finally {
    db.close();
  }
}

/** 返回 'new' | 'ok' | 'recovered'；回收不了就抛错，原库保持不动 */
function ensureWritable() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) return 'new';
  try {
    probe(DB_FILE);
    return 'ok';
  } catch (first) {
    const wal = DB_FILE + '-wal';
    const shm = DB_FILE + '-shm';
    if (!fs.existsSync(wal) && !fs.existsSync(shm)) throw first;

    const bakDir = path.join(DATA_DIR, 'wal-recover-' + stamp());
    fs.mkdirSync(bakDir, { recursive: true });
    for (const f of ['wanlou.db', 'wanlou.db-wal', 'wanlou.db-shm']) {
      const src = path.join(DATA_DIR, f);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(bakDir, f));
    }
    try {
      // 在留档目录里合并 WAL：成功了说明数据是好的，只是原目录里 wal/shm 状态不对
      probe(path.join(bakDir, 'wanlou.db'));
    } catch (second) {
      const e = new Error(`数据库不可写，且自动回收失败：${second.message}`);
      e.recoverDir = bakDir;
      throw e;
    }
    fs.copyFileSync(path.join(bakDir, 'wanlou.db'), DB_FILE);
    for (const f of [wal, shm]) { try { fs.rmSync(f, { force: true }); } catch { /* 删不掉就留着，主库已经是合并后的了 */ } }
    return 'recovered:' + path.basename(bakDir);
  }
}

let state;
try {
  state = ensureWritable();
} catch (e) {
  console.error('\n[启动失败] ' + e.message);
  if (e.recoverDir) console.error('  现场留档：' + e.recoverDir);
  console.error('  把上面这个目录整个拷走，然后按 docs/腾讯云部署指南.md 的「启动不了」一节处理。\n');
  process.exit(1);
}

if (state === 'recovered' || String(state).startsWith('recovered:')) {
  console.log(`  [提示] 清理了上次残留的 wal/shm，数据已合并；原文件留档在 ${String(state).split(':')[1]}`);
}

// 必须在 require server 之前设好：db.js 加载时就按 WL_DATA_DIR 打开库
process.env.WL_DATA_DIR = DATA_DIR;
process.env.PORT = process.env.PORT || '3000';

console.log(`  数据目录   ${DATA_DIR}`);
require(path.join(ROOT, 'src', 'server', 'server.js'));
