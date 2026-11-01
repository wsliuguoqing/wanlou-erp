'use strict';
/**
 * 登录页装饰内容的回归测试（不需要浏览器）
 * 跑：node test/login-page-test.js
 *
 * 覆盖：文案池不重复、问候语按时间切换、天气卡有数据/无数据两种渲染、
 * 左侧整块该有的元素都在、登录失败重渲染不会换文案。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const WEB = path.join(__dirname, '..', 'src', 'web');
const code = fs.readFileSync(path.join(WEB, 'login.js'), 'utf8');

let fail = 0;
const ok = (cond, msg) => {
  if (cond) { console.log('  ✓ ' + msg); return; }
  fail += 1;
  console.log('  ✗ ' + msg);
};

/** 造一个假的运行环境：只需要 esc / api / document */
function makeCtx(apiImpl) {
  const doc = { getElementById: () => null, querySelector: () => null };
  const ctx = {
    console,
    Date,
    Math,
    setInterval: () => 0,
    clearInterval: () => {},
    document: doc,
    // 与 core.js 里的 esc 保持一致的转义
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    api: apiImpl || (async () => ({ available: false }))
  };
  vm.createContext(ctx);
  vm.runInContext(code + '\n;globalThis.__x = { LOGIN_GREETINGS, LOGIN_TALKS, WX_ICONS, helloByHour, pickTalks, wxCardHtml, loginLeftHtml, LoginDecor };', ctx);
  return ctx.__x;
}

console.log('\n[1] 文案池');
const x = makeCtx();
ok(x.LOGIN_GREETINGS.length >= 12, `问候语 ${x.LOGIN_GREETINGS.length} 条（≥12）`);
ok(new Set(x.LOGIN_GREETINGS).size === x.LOGIN_GREETINGS.length, '问候语无重复');
ok(x.LOGIN_TALKS.length >= 20, `销售话术 ${x.LOGIN_TALKS.length} 条（≥20）`);
ok(new Set(x.LOGIN_TALKS.map(t => t.text)).size === x.LOGIN_TALKS.length, '话术无重复');
ok(x.LOGIN_TALKS.every(t => t.tag && t.text && t.text.length > 12), '每条话术都有标签和正文');

console.log('\n[2] 问候语按时段切换');
ok(x.helloByHour(6) === '早上好', '6 点 → 早上好');
ok(x.helloByHour(10) === '上午好', '10 点 → 上午好');
ok(x.helloByHour(12) === '中午好', '12 点 → 中午好');
ok(x.helloByHour(15) === '下午好', '15 点 → 下午好');
ok(x.helloByHour(20) === '晚上好', '20 点 → 晚上好');
ok(x.helloByHour(2) === '夜深了', '凌晨 2 点 → 夜深了');

console.log('\n[3] 话术抽取');
for (let i = 0; i < 50; i += 1) {
  const t = x.pickTalks(3);
  if (t.length !== 3 || new Set(t.map(v => v.text)).size !== 3) {
    ok(false, '抽 3 条互不重复');
    break;
  }
  if (i === 49) ok(true, '抽 3 条互不重复（连抽 50 次）');
}

console.log('\n[4] 天气卡');
const good = {
  available: true, city: '郑州', area: '高新区', temp: 14, feels: 10, humidity: 44,
  wind: 3, wind_dir: '西风', text: '晴间多云', icon: 'suncloud', tmax: 16, tmin: 11, tip: '云不重，适合出门拜访。'
};
const h1 = x.wxCardHtml(good);
ok(h1.includes('14') && h1.includes('°C'), '显示温度');
ok(h1.includes('晴间多云'), '显示天气文字');
ok(h1.includes('体感 10°') && h1.includes('湿度 44%') && h1.includes('11° ~ 16°'), '显示体感/湿度/温度区间');
ok(h1.includes('<svg'), '有内联天气图标');
ok(!/undefined|NaN/.test(h1), '没有 undefined / NaN');
const h2 = x.wxCardHtml({ available: false, city: '郑州', tip: '天气暂时没取到，出门前看一眼窗外。' });
ok(h2.includes('没取到') && !/undefined|NaN/.test(h2), '取不到天气时显示兜底文案');
ok(x.wxCardHtml(null).includes('窗外'), '天气对象为空也不报错');

console.log('\n[5] 左侧整块');
const left = x.loginLeftHtml();
ok(left.includes("lg-logo"), '有公司 logo');
ok(left.includes('河南万楼商贸有限公司'), '有公司全称');
ok(left.includes('id="lg-wx"'), '有天气卡容器');
ok(left.includes('id="lg-clock"'), '有时钟容器');
ok(left.includes('万楼的伙伴'), '有问候语');
ok(left.includes('AI 话术流'), '有滚动话术区');
  ok(left.includes('lg-flow'), '轮播容器存在');
  ok(left.includes('flow-item'), '有条目节点');
  ok(left.includes('lg-flow-dots'), '有切换圆点');
  ok(!left.includes('距月底结账'), '已去掉日期提醒那行');
  ok(!left.includes('系统能做的事'), '已去掉能力标签条');
  ok(!left.includes('金玺总部港'), '已去掉公司地址');
ok(left.includes('仅限本公司员工使用'), '有页脚说明');
ok(!/undefined|NaN/.test(left), '整块没有 undefined / NaN');

console.log('\n[6] 重渲染不换文案');
const g1 = x.loginLeftHtml();
const g2 = x.loginLeftHtml();
const warm = html => (html.match(/lg-warm">([^<]*)</) || [])[1];
const talk = html => (html.match(/lg-talk-main">([^<]*)</) || [])[1];
ok(warm(g1) === warm(g2) && talk(g1) === talk(g2), '登录失败重渲染时文案保持一致');
x.LoginDecor.reset();
const g3 = x.loginLeftHtml();
ok(typeof warm(g3) === 'string' && warm(g3).length > 0, '退出登录后重新抽取文案');

console.log(fail ? `\n✗ 失败 ${fail} 项\n` : '\n✓ 全部通过\n');
process.exit(fail ? 1 : 0);
