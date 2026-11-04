'use strict';
/**
 * 第 1 步：登录老系统（SUM进销存），把登录态存下来给后续抓取脚本用。
 *
 * 登录有 4 位图片验证码，脚本没法自己认。所以做成「文件握手」：
 *   1. 脚本打开登录页、把验证码截图存到 data/migrate/captcha.png
 *   2. 终端打印 CAPTCHA_READY，然后轮询等 data/migrate/code.txt
 *   3. 人工（或 AI 读图）把识别结果写进 code.txt
 *   4. 脚本读走、删掉文件、填表提交
 * 验证码错就自动重截一张，最多试 3 次。
 *
 * 用法：
 *   node scripts/migrate/01-login.js
 *
 * 成功后写 data/migrate/session.json（cookies + 用户信息）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { launch, shotElement, waitForFile, wait } = require('./lib/cdp');

const ROOT = path.join(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'data', 'migrate');
const CAPTCHA = path.join(OUT_DIR, 'captcha.png');
const CODE_FILE = path.join(OUT_DIR, 'code.txt');
const SESSION = path.join(OUT_DIR, 'session.json');
const PROFILE = path.join(OUT_DIR, 'edge-profile');

/** 读 .env.migrate，不引第三方依赖 */
function readEnv() {
  const env = {};
  const file = path.join(ROOT, '.env.migrate');
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*)$/.exec(line);
      if (m) env[m[1]] = m[2].trim();
    }
  }
  return {
    base: process.env.OLD_BASE || env.OLD_BASE || 'https://psi.sumdz.cn',
    user: process.env.OLD_USER || env.OLD_USER || '',
    pass: process.env.OLD_PASS || env.OLD_PASS || ''
  };
}

const loggedIn = (c) => c.evalJs(`(() => {
  return location.pathname !== '/login' && !document.querySelector('#login-form');
})()`);

(async () => {
  const { base, user, pass } = readEnv();
  if (!user || !pass) throw new Error('.env.migrate 里缺 OLD_USER / OLD_PASS');

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const c = await launch({ port: 9610, profile: PROFILE, width: 1440, height: 900 });

  try {
    await c.send('Page.navigate', { url: base + '/' });
    await wait(1500);

    console.log('目标：', base);
    console.log('账号：', user);

    if (await loggedIn(c)) {
      console.log('已有登录态，跳过登录');
    } else {
      let ok = false;
      for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
        // 等验证码图真的画出来再截
        let ready = false;
        for (let i = 0; i < 40; i++) {
          ready = await c.evalJs(`(() => { const i = document.querySelector('#captcha'); return !!(i && i.naturalWidth); })()`);
          if (ready) break;
          await wait(250);
        }
        if (!ready) throw new Error('验证码图片没加载出来');

        await shotElement(c, '#captcha', CAPTCHA, 3);
        console.log(`\n第 ${attempt} 次尝试 | CAPTCHA_READY ${CAPTCHA}`);

        const code = await waitForFile(CODE_FILE, 180000);

        const filled = await c.evalJs(`(() => {
          const set = (sel, v) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            el.value = v;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
          };
          const a = set('#username', ${JSON.stringify(user)});
          const b = set('#password', ${JSON.stringify(pass)});
          const d = set('#vcode', ${JSON.stringify(code)});
          if (!(a && b && d)) return '字段缺失';
          document.querySelector('#login-form').requestSubmit();
          return 'submitted';
        })()`);
        if (filled !== 'submitted') throw new Error('填表失败：' + filled);

        await wait(2200);
        ok = await loggedIn(c);
        if (ok) console.log('登录成功');
        else {
          const msg = await c.evalJs(`(() => {
            const t = document.body.innerText || '';
            const m = t.match(/(验证码[^\\n]{0,30}|密码[^\\n]{0,20}|账号[^\\n]{0,20}(错误|不存在))/);
            return m ? m[0].trim() : '未知原因';
          })()`);
          console.log('登录失败：', msg);
        }
      }
      if (!ok) throw new Error('3 次都没登上，请确认账号密码，或验证码太难认');
    }

    const info = await c.evalJs(`(() => {
      const t = document.body.innerText || '';
      const name = (t.match(/刘国庆/) || [])[0] || '';
      return { title: document.title, url: location.href, name };
    })()`);
    const { cookies } = await c.send('Network.getAllCookies');
    fs.writeFileSync(SESSION, JSON.stringify({
      savedAt: new Date().toISOString(),
      base,
      user,
      info,
      cookies: cookies.map((k) => ({ name: k.name, value: k.value, domain: k.domain, path: k.path }))
    }, null, 2));

    console.log('\n登录态已保存：', path.relative(ROOT, SESSION), `（${cookies.length} 个 cookie）`);
    console.log('页面：', info.title, '|', info.url);
  } finally {
    c.close();
  }
})().catch((e) => { console.error('\n失败：', e.message); process.exit(1); });
