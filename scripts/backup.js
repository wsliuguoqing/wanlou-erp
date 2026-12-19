'use strict';
/**
 * 数据备份（给 cron / 腾讯云定时任务用）。
 *
 * 打出来的是单个 zip：wanlou.db + files/invoices/...（开票 PDF/XML 原件），
 * 对应页面「系统设置 → 立即下载备份」的内容，拿到新服务器解压到数据目录即可还原。
 *
 * 用法：
 *   node scripts/backup.js                        # 备份到 data/backups/，保留 14 份
 *   node scripts/backup.js /opt/wanlou/backups    # 指定输出目录
 *   node scripts/backup.js /opt/wanlou/backups 30 # 指定保留份数
 *
 * 环境变量：WL_DATA_DIR（默认 <项目根>/data）、BACKUP_KEEP（默认 14）
 *
 * 说明：
 *   - 库用 VACUUM INTO 导出一份「一致性快照」，服务正在跑也能安全备份，WAL 里没合并的数据也带上；
 *   - 导出后先做 integrity_check，不通过就不覆盖本次备份、直接报错退出（非 0，cron 能发现）。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.resolve(process.env.WL_DATA_DIR || path.join(ROOT, 'data'));
const DB_FILE = path.join(DATA_DIR, 'wanlou.db');
const OUT_DIR = path.resolve(process.argv[2] || path.join(DATA_DIR, 'backups'));
const KEEP = Math.max(1, Number(process.argv[3] || process.env.BACKUP_KEEP || 14));
const PREFIX = 'wanlou-backup-';

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function main() {
  if (!fs.existsSync(DB_FILE)) {
    console.error(`[备份失败] 找不到数据库 ${DB_FILE}`);
    process.exit(1);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // 1) 导出一致性快照到临时文件
  const tmp = path.join(os.tmpdir(), `wanlou-vacuum-${process.pid}-${Date.now()}.db`);
  try {
    const db = new DatabaseSync(DB_FILE);
    try {
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    } finally { db.close(); }

    const chk = new DatabaseSync(tmp, { readOnly: true });
    try {
      const r = chk.prepare('PRAGMA integrity_check').get();
      const verdict = r && Object.values(r)[0];
      if (verdict !== 'ok') throw new Error(`integrity_check 没通过：${verdict}`);
    } finally { chk.close(); }

    // 2) 打包：快照库 + 发票原件
    const { zipStore } = require(path.join(ROOT, 'src', 'server', 'xlsx.js'));
    const files = [{ name: 'wanlou.db', data: fs.readFileSync(tmp) }];
    const walk = (dir, prefix) => {
      if (!fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name);
        const rel = prefix + '/' + ent.name;
        if (ent.isDirectory()) walk(abs, rel);
        else files.push({ name: rel, data: fs.readFileSync(abs) });
      }
    };
    walk(path.join(DATA_DIR, 'files', 'invoices'), 'files/invoices');
    const buf = zipStore(files);

    const outFile = path.join(OUT_DIR, `${PREFIX}${stamp()}.zip`);
    fs.writeFileSync(outFile, buf);
    console.log(`备份完成 ${outFile}（${files.length} 个文件，${(buf.length / 1024 / 1024).toFixed(2)} MB）`);

    // 3) 只留最近 KEEP 份
    const olds = fs.readdirSync(OUT_DIR).filter((n) => n.startsWith(PREFIX) && n.endsWith('.zip')).sort();
    for (const n of olds.slice(0, Math.max(0, olds.length - KEEP))) {
      try { fs.unlinkSync(path.join(OUT_DIR, n)); } catch { /* 删不掉不影响本次备份 */ }
    }
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 临时文件清理失败无所谓 */ }
  }
}

main();
