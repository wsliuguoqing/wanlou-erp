'use strict';
/**
 * 第 6 步：切换。把验证通过的 build 库替换成线上库。
 *
 * 这是唯一有破坏性的步骤，所以设计成两道闸：
 *   1. 不加 --yes 只做体检，打印将要发生什么，不动任何文件
 *   2. 服务还在跑（端口有响应）就拒绝切换，除非再给 --force
 *
 * 用法：
 *   node scripts/migrate/06-switch.js           # 体检
 *   node scripts/migrate/06-switch.js --yes     # 真正切换（会先备份）
 *   node scripts/migrate/06-switch.js --yes --force   # 服务没停也强行切（不推荐）
 *
 * 回滚：把 data/backup/wanlou.before-migrate-<时间戳>.db 复制回 data/wanlou.db
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const LIVE = path.join(ROOT, 'data', 'wanlou.db');
const BUILD = path.join(ROOT, 'data', 'migrate', 'build', 'wanlou.db');
const BACKUP_DIR = path.join(ROOT, 'data', 'backup');
const PORT = Number(process.env.PORT) || 3000;

const DO = process.argv.includes('--yes');
const FORCE = process.argv.includes('--force');

const mb = (n) => (n / 1024 / 1024).toFixed(2) + ' MB';
const exists = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };

(async () => {
  console.log('\n========== 迁移切换检查 ==========\n');

  if (!exists(BUILD)) {
    console.error('✗ 找不到 build 库，先跑 04-import.js');
    process.exit(1);
  }
  console.log(`✓ 待切换库：${path.relative(ROOT, BUILD)}（${mb(exists(BUILD))}）`);

  if (!exists(LIVE)) {
    console.log('! 线上库不存在，这次相当于首次部署，无需备份');
  } else {
    console.log(`✓ 当前线上库：${path.relative(ROOT, LIVE)}（${mb(exists(LIVE))}）`);
  }

  // 服务是否还在跑：能连上就认为在用
  let running = false;
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1500) });
    running = r.ok || r.status < 500;
  } catch { running = false; }

  if (running) {
    console.log(`\n! 检测到 ${PORT} 端口有服务在运行`);
    console.log('  切换前请先停掉服务（双击「停止系统.bat」），否则会写入一半或读到旧数据');
    if (!FORCE) {
      console.log('\n已中止。停掉服务后重跑本命令。');
      process.exit(2);
    }
    console.log('  已给 --force，继续执行');
  } else {
    console.log('✓ 服务未运行，可以安全替换文件');
  }

  if (!DO) {
    console.log('\n（体检模式，未做任何修改）');
    console.log('确认无误后执行：node scripts/migrate/06-switch.js --yes');
    return;
  }

  /* ---------- 备份 ---------- */
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  let backup = '';
  if (exists(LIVE)) {
    backup = path.join(BACKUP_DIR, `wanlou.before-migrate-${stamp}.db`);
    fs.copyFileSync(LIVE, backup);
    console.log(`\n✓ 已备份线上库 → ${path.relative(ROOT, backup)}（${mb(fs.statSync(backup).size)}）`);
  }

  /* ---------- 替换 ---------- */
  // SQLite 的 -wal/-shm 必须一起清掉，否则新库会被旧 WAL 覆盖
  for (const suffix of ['-wal', '-shm']) {
    const f = LIVE + suffix;
    if (fs.existsSync(f)) { fs.unlinkSync(f); console.log(`  已清理 ${path.basename(f)}`); }
  }
  fs.copyFileSync(BUILD, LIVE);
  console.log(`✓ 已写入 ${path.relative(ROOT, LIVE)}（${mb(fs.statSync(LIVE).size)}）`);

  console.log('\n切换完成。启动服务：双击「启动系统.bat」');
  console.log('登录账号：沿用老系统的用户名，初始密码 123456（登录后请立即修改）');
  if (backup) console.log(`\n如需回滚：把 ${path.relative(ROOT, backup)} 复制回 data/wanlou.db`);
})().catch((e) => { console.error('切换失败：', e.message); process.exit(1); });
