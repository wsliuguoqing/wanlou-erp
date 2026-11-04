'use strict';
/**
 * 启动「迁移数据预览」服务。
 *
 * 为什么单独一个脚本：预览库和正式库是两套数据，最容易踩的坑是
 *   1) 忘了设 WL_DATA_DIR，结果打开的是正式库，还以为数据没迁过来；
 *   2) 上次进程被强杀，留下 wanlou.db-wal/-shm，SQLite 会以只读方式打开，
 *      报 "attempt to write a readonly database"，看起来像文件坏了。
 * 这里把两件事都做掉：默认指向 data/migrate/build，启动前自动处理残留 WAL。
 *
 * 用法：
 *   node scripts/start-preview.js                 # 默认 3100 端口
 *   PORT=3101 node scripts/start-preview.js       # 换端口
 *   WL_DATA_DIR=data/migrate/build node scripts/start-preview.js
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.resolve(ROOT, process.env.WL_DATA_DIR || path.join('data', 'migrate', 'build'));
const DB_FILE = path.join(DATA_DIR, 'wanlou.db');

if (!fs.existsSync(DB_FILE)) {
  console.error(`\n[错误] 找不到 ${path.relative(ROOT, DB_FILE)}`);
  console.error('  先跑一次导入：node scripts/migrate/04-import.js\n');
  process.exit(1);
}

/**
 * 上一次进程没正常退出时，-wal/-shm 会留在磁盘上。
 * 先老老实实打开做一次 checkpoint（能成功就说明数据是好的）；
 * 打不开（readonly / 文件锁）才把这俩残留删掉重来——预览库本来就是可重建的。
 */
function ensureWritable() {
  const wal = DB_FILE + '-wal';
  const shm = DB_FILE + '-shm';
  const tryOpen = () => {
    const db = new DatabaseSync(DB_FILE);
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.exec('CREATE TABLE IF NOT EXISTS _wtest(x)');
      db.exec('DROP TABLE _wtest');
    } finally {
      db.close();
    }
  };
  try {
    tryOpen();
    return 'ok';
  } catch (e) {
    if (!fs.existsSync(wal) && !fs.existsSync(shm)) throw e;
    for (const f of [wal, shm]) { try { fs.rmSync(f, { force: true }); } catch { /* 删不掉就继续，下面会再报 */ } }
    tryOpen();
    return 'wal-cleaned';
  }
}

try {
  const r = ensureWritable();
  if (r === 'wal-cleaned') console.log('  [提示] 清理了上次残留的 wal/shm，数据库恢复正常可写');
} catch (e) {
  console.error(`\n[错误] 数据库打不开：${e.message}`);
  console.error('  如果提示 readonly database，先确认没有别的进程在用这个库（预览服务/验证脚本）。\n');
  process.exit(1);
}

// 环境变量必须在 require server 之前设好：db.js 是加载时就按 WL_DATA_DIR 打开库的
process.env.WL_DATA_DIR = DATA_DIR;
process.env.PORT = process.env.PORT || '3100';

console.log(`  数据目录   ${path.relative(ROOT, DATA_DIR)}`);
require(path.join(ROOT, 'src', 'server', 'server.js'));
