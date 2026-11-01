/* 登录页左侧装饰内容：公司问候、当日天气、营销话术
 * 纯原生 JS，无第三方依赖（系统要能在断网的公司电脑上跑）。
 * 每次打开登录页 / 退出登录后重新进入，问候语和话术都会换一批。
 */
'use strict';

/* ---------------- 文案池 ---------------- */

/* 公司对员工说的话：不带销售指标，只说人话 */
const LOGIN_GREETINGS = [
  '先喝口水，再开电脑，今天不急这一分钟。',
  '你在仓库搬的每一箱货，客户都记着。今天也稳稳地来。',
  '天凉了，出门送货多加一件衣服。单子再急，也别亏着自己。',
  '公司这二十几号人，靠的就是彼此托一把。今天也一样。',
  '生意是一单一单谈出来的，身体是一天一天养出来的，都别耽误。',
  '昨天的单子已经过去了，今天从第一个电话重新算。',
  '累了就站一会儿，去门口晒晒太阳，回来再干。',
  '别嫌麻烦，把单据录清楚，年底对账时你会感谢今天的自己。',
  '客户催得急的时候，先深呼吸，再把话说慢一点。',
  '今天不管成几单，都记得给自己留口热饭。',
  '万楼能走到今天，是大家一起熬出来的。今天也辛苦你了。',
  '有搞不定的事就说一声，公司不是让你一个人扛的。',
  '路上开车慢一点。货晚到一小时客户能等，人不能出事。',
  '把小事做细，客户下次还找你。这就是我们最实在的本事。',
  '账上的数字是死的，跑单的人是活的，先照顾好自己。',
  '新的一单从一句「最近用胶还顺吗」开始，别急着报价格。'
];

/* 销售话术 / 营销提醒：每次登录随机抽 3 条，第一条大字展示 */
const LOGIN_TALKS = [
  { tag: '报价', text: '报价别只给一个单价，把整卷价、分切价、含运费价三档一起发，客户自己会挑中间那档。' },
  { tag: '跟进', text: '三天没回话的客户，别问「考虑得怎么样」，改发一句「这批货下周到，先给你留 20 箱」。' },
  { tag: '开场', text: '第一次上门，先聊车间用胶的麻烦事，别急着掏报价单。掏本子记，比掏单子有用。' },
  { tag: '议价', text: '客户压价时，先让付款方式不让单价：现款现结让两个点，比直接降价三个点划算。' },
  { tag: '复购', text: '老客户每月固定用量，提前一周问一句「这个月还是老规格吗」，比等他自己想起来强。' },
  { tag: '异议', text: '客户说「你们比别家贵」，别急着解释成本，先问一句「他家给你含运费和票吗」。' },
  { tag: '拜访', text: '去检测站拜访，带两卷样品比带名片有用。样品上写清型号和你的电话。' },
  { tag: '回款', text: '月底对账提前三天发过去。等到最后一天才催，客户的钱也已经被别人催走了。' },
  { tag: '报价', text: '母卷分切的单子，先确认客户的机器门幅。切错宽度退回来一趟，运费比利润还高。' },
  { tag: '跟进', text: '微信发完报价，紧接着打个电话：「单子发你了，有两处我说明一下」，接通率比等回复高。' },
  { tag: '开场', text: '新客户第一单别贪大，先小批量试。他用顺了，自己会加量。' },
  { tag: '复购', text: '出货时多问一句「还有别的要带的吗」，一句话常常能多带出一单辅料。' },
  { tag: '议价', text: '客户要账期，先给 15 天试一次，别一开口就 30 天。收不回来是自己垫钱。' },
  { tag: '异议', text: '客户说「再看看」，就给他一个具体的下次时间：「下周三我把新到的货样带过来」。' },
  { tag: '拜访', text: '进车间先看地上的废料。废料多，说明他的实际用量比嘴上说的大。' },
  { tag: '报价', text: '同规格不同品牌，把参数表并排放给他看，别只说「我们质量好」。' },
  { tag: '回款', text: '票据和货一起到。让客户等票，就是让客户等付款。' },
  { tag: '跟进', text: '客户的库存就是你的销售日历。估他快用完的时候出现，成交最省力。' },
  { tag: '开场', text: '打电话前先想好一句他能接住的话，别上来就是「我是万楼的」。' },
  { tag: '复购', text: '季度末给老客户发一次用量汇总：「这个季度你用了 12 卷」，下一单就好谈了。' },
  { tag: '议价', text: '降价一定要换东西：换现款、换量、换自提。白降的价永远收不回来。' },
  { tag: '异议', text: '客户说「先放一批试试」是好事，谈好试用数量和结算方式，别白送。' },
  { tag: '拜访', text: '出门前查一遍这客户上次买什么、多少钱，进门第一句就能接上。' },
  { tag: '回款', text: '欠款超过 60 天的客户，新单先款后货。别怕丢单，怕的是丢钱。' }
];

/* ---------------- 天气图标（内联 SVG，不引外部图标库） ---------------- */
const WX_ICONS = {
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.8v2.1M12 19.1v2.1M2.8 12h2.1M19.1 12h2.1M5.5 5.5l1.5 1.5M17 17l1.5 1.5M18.5 5.5L17 7M7 17l-1.5 1.5"/></svg>',
  suncloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8.2" cy="8.4" r="2.8"/><path d="M8.2 3.4v1.3M3.2 8.4h1.3M4.7 4.9l.9.9"/><path d="M9.6 17.6h8.1a2.6 2.6 0 0 0 .2-5.2 3.7 3.7 0 0 0-7.1-1 2.9 2.9 0 0 0-1.2 6.2Z"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6.8 18.4h10.4a3 3 0 0 0 .2-6 4.3 4.3 0 0 0-8.2-1.2 3.4 3.4 0 0 0-2.4 7.2Z"/></svg>',
  fog: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6.4 13.2h10.8a2.8 2.8 0 0 0 .2-5.6 4 4 0 0 0-7.7-1.1 3.2 3.2 0 0 0-3.3 6.7Z"/><path d="M4.6 16.6h13M6.8 19.6h10"/></svg>',
  rain: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6.8 13.6h10.4a2.9 2.9 0 0 0 .2-5.8 4.2 4.2 0 0 0-8-1.1 3.3 3.3 0 0 0-2.6 6.9Z"/><path d="M8.6 17l-1 2.6M12.4 17l-1 2.6M16.2 17l-1 2.6"/></svg>',
  snow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6.8 13.6h10.4a2.9 2.9 0 0 0 .2-5.8 4.2 4.2 0 0 0-8-1.1 3.3 3.3 0 0 0-2.6 6.9Z"/><path d="M8.8 17.4v2.4M7.7 18.6l2.2 0M12.4 17.4v2.4M11.3 18.6l2.2 0M16 17.4v2.4M14.9 18.6l2.2 0"/></svg>',
  thunder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6.8 12.8h10.4a2.9 2.9 0 0 0 .2-5.8 4.2 4.2 0 0 0-8-1.1 3.3 3.3 0 0 0-2.6 6.9Z"/><path d="M12.6 14.4l-2 3.4h2.4l-1.4 3.2 3.6-4.4h-2.4l1.2-2.2Z"/></svg>'
};

/* ---------------- 随机抽取 ---------------- */
const pickOne = arr => arr[Math.floor(Math.random() * arr.length)];

/** 从话术池里抽 3 条：优先不同场景（开场/报价/跟进…），避免三张都是「异议」 */
function pickTalks(n = 3) {
  const pool = LOGIN_TALKS.slice();
  const out = [];
  const usedTag = new Set();
  while (out.length < n && pool.length) {
    // 先只在没出现过的标签里随机取，取不到再从剩下的里随便拿
    const cands = pool.filter(t => !usedTag.has(t.tag));
    const list = cands.length ? cands : pool;
    const t = list[Math.floor(Math.random() * list.length)];
    pool.splice(pool.indexOf(t), 1);
    usedTag.add(t.tag);
    out.push(t);
  }
  return out;
}

/** 按时间打招呼 */
function helloByHour(h = new Date().getHours()) {
  if (h >= 5 && h < 9) return '早上好';
  if (h >= 9 && h < 11) return '上午好';
  if (h >= 11 && h < 13) return '中午好';
  if (h >= 13 && h < 18) return '下午好';
  if (h >= 18 && h < 23) return '晚上好';
  return '夜深了';
}

/* ---------------- 页面装饰状态 ----------------
 * 登录失败重渲染时不能换文案（否则用户会以为页面刷新了），
 * 所以这一批文案存在这里，只在打开页面 / 退出登录时重新抽。
 */
const LoginDecor = {
  ready: false,
  hello: '',
  greet: '',
  talks: [],
  weather: null,
  weatherAt: 0,
  clockTimer: null,

  reset() {
    this.ready = false;
    this.weather = null;
    this.weatherAt = 0;
  },

  ensure() {
    if (this.ready) return;
    this.ready = true;
    this.hello = helloByHour();
    this.greet = pickOne(LOGIN_GREETINGS);
    this.talks = pickTalks(3);
  }
};

/* ---------------- 天气卡片 ---------------- */
function wxCardHtml(w) {
  if (!w || w.available === false || w.temp === null || w.temp === undefined) {
    return `
      <div class="lg-wx-h">今日天气 · ${esc(w?.city || '郑州')}</div>
      <div class="lg-wx-fail">
        <span class="lg-wx-ico">${WX_ICONS.cloud}</span>
        <span>${esc(w?.tip || '天气暂时没取到，出门前看一眼窗外。')}</span>
      </div>`;
  }
  const meta = [];
  if (w.feels !== null && w.feels !== undefined) meta.push(`体感 ${w.feels}°`);
  if (w.humidity !== null && w.humidity !== undefined) meta.push(`湿度 ${w.humidity}%`);
  if (w.wind !== null && w.wind !== undefined) meta.push(`${w.wind_dir || ''}${w.wind} 级`);
  const range = (w.tmin !== null && w.tmax !== null && w.tmin !== undefined && w.tmax !== undefined)
    ? `${w.tmin}° ~ ${w.tmax}°` : '';
  return `
    <div class="lg-wx-h">今日天气 · ${esc(w.city || '郑州')}${w.area ? ' · ' + esc(w.area) : ''}</div>
    <div class="lg-wx-main">
      <span class="lg-wx-ico">${WX_ICONS[w.icon] || WX_ICONS.suncloud}</span>
      <div class="lg-wx-temp">${esc(w.temp)}<span>°C</span></div>
      <div class="lg-wx-desc">${esc(w.text || '')}${range ? `<small>${esc(range)}</small>` : ''}</div>
    </div>
    <div class="lg-wx-meta">${meta.map(m => `<span>${esc(m)}</span>`).join('')}</div>
    <div class="lg-wx-tip">${esc(w.tip || '')}</div>`;
}

/** 拉天气：成功后写进卡片；失败也不弹错，只显示兜底文案 */
async function loadLoginWeather(force) {
  const box = document.getElementById('lg-wx');
  if (!box) return;
  const fresh = LoginDecor.weather && Date.now() - LoginDecor.weatherAt < 20 * 60 * 1000;
  if (fresh && !force) { box.innerHTML = wxCardHtml(LoginDecor.weather); return; }

  box.innerHTML = `<div class="lg-wx-h">今日天气 · 郑州</div>
    <div class="lg-wx-fail"><span class="lg-wx-ico lg-wx-spin">${WX_ICONS.suncloud}</span><span>正在获取天气…</span></div>`;
  try {
    const d = await api('/weather');
    LoginDecor.weather = d;
    LoginDecor.weatherAt = Date.now();
    const el = document.getElementById('lg-wx');
    if (el) el.innerHTML = wxCardHtml(d);
  } catch (e) {
    const el = document.getElementById('lg-wx');
    if (el) el.innerHTML = wxCardHtml({ available: false, city: '郑州' });
  }
}

/* ---------------- 登录滑块验证 ----------------
 * 拖到右端松手 → 交给服务端核对（进度、耗时、轨迹点数）→ 拿到 token 才能登录。
 * 验证过一次后，密码输错重试不用再拖（token 10 分钟内有效）。
 */
const LoginSlider = {
  on: false,      // 系统是否开启验证
  id: '',         // 一次性挑战 id
  token: '',      // 通过后的凭证
  done: false,
  drag: false,
  x: 0,
  max: 1,
  t0: 0,
  points: 0,
  lastX: 0,

  reset() {
    this.id = '';
    this.token = '';
    this.done = false;
    this.drag = false;
    this.x = 0;
    this.points = 0;
  }
};

const SL_ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>';
const SL_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';

/** 画滑块当前状态：进度、文字、手柄图标 */
function paintSlider() {
  const box = document.getElementById('lg-slider');
  if (!box) return;
  const handle = document.getElementById('lg-sl-handle');
  const fill = document.getElementById('lg-sl-fill');
  const text = document.getElementById('lg-sl-text');
  if (!handle || !fill || !text) return;

  box.classList.toggle('is-done', LoginSlider.done);
  box.classList.toggle('is-drag', LoginSlider.drag);
  fill.style.width = (LoginSlider.done ? LoginSlider.max : LoginSlider.x) + 'px';
  handle.style.left = (LoginSlider.done ? LoginSlider.max : LoginSlider.x) + 'px';
  handle.innerHTML = LoginSlider.done ? SL_CHECK : SL_ARROW;
  text.style.opacity = LoginSlider.done ? '0' : (LoginSlider.x > 40 ? '0' : '1');
  text.textContent = LoginSlider.drag ? '松手完成验证' : '按住滑块，拖动到最右';
}

function bindSlider() {
  const box = document.getElementById('lg-slider');
  const handle = document.getElementById('lg-sl-handle');
  if (!box || !handle || LoginSlider.done) return;

  LoginSlider.max = Math.max(1, box.clientWidth - handle.offsetWidth);
  paintSlider();

  const start = (e) => {
    if (LoginSlider.done) return;
    LoginSlider.drag = true;
    LoginSlider.t0 = Date.now();
    LoginSlider.points = 1;
    LoginSlider.x = 0;
    LoginSlider.lastX = e.clientX;
    try { handle.setPointerCapture(e.pointerId); } catch { /* 老浏览器不支持就算了 */ }
    paintSlider();
    e.preventDefault();
  };

  const move = (e) => {
    if (!LoginSlider.drag) return;
    // 从起点算位移，避免点在手柄中间时位置跳一下
    const dx = e.clientX - LoginSlider.lastX;
    LoginSlider.lastX = e.clientX;
    if (Math.abs(dx) < 1) return;
    LoginSlider.points += 1;
    LoginSlider.x = Math.max(0, Math.min(LoginSlider.max, LoginSlider.x + dx));
    paintSlider();
  };

  const shake = () => {
    box.classList.add('shake');
    setTimeout(() => box.classList.remove('shake'), 320);
  };

  const end = async () => {
    if (!LoginSlider.drag) return;
    LoginSlider.drag = false;
    const progress = LoginSlider.x / LoginSlider.max;
    if (progress < 0.97) { // 没拖到底，弹回去并抖一下
      LoginSlider.x = 0;
      paintSlider();
      shake();
      return;
    }
    LoginSlider.x = LoginSlider.max;
    paintSlider();
    try {
      const d = await api('/auth/slider', 'POST', {
        id: LoginSlider.id,
        progress,
        duration: Date.now() - LoginSlider.t0,
        points: LoginSlider.points
      });
      LoginSlider.token = d.token || '';
      LoginSlider.done = !!LoginSlider.token;
      paintSlider();
    } catch (e) {
      LoginSlider.x = 0;
      paintSlider();
      shake();
      toast(e.message || '验证失败，请重新拖动');
      loadLoginSlider(true); // 挑战是一次性的，重新取一个
    }
  };

  handle.addEventListener('pointerdown', start);
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  // 手指/鼠标拖出滑块后仍要跟手
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
}

/** 取挑战；enabled=false 时整行隐藏（系统设置里关掉了） */
async function loadLoginSlider(force) {
  const box = document.getElementById('lg-slider');
  if (!box) return;
  const field = box.closest('.login-field');
  const sub = document.querySelector('.login-form-h > p');

  if (LoginSlider.done && LoginSlider.token && !force) { // 密码输错重渲染，不用再拖一次
    LoginSlider.on = true;
    if (field) field.style.display = '';
    if (sub) sub.textContent = '请输入账号和密码';
    LoginSlider.max = Math.max(1, box.clientWidth - 44);
    paintSlider();
    return;
  }

  try {
    const d = await api('/auth/slider');
    if (!d || d.enabled === false) {
      LoginSlider.on = false;
      if (field) field.style.display = 'none';
      if (sub) sub.textContent = '请输入账号和密码';
      return;
    }
    LoginSlider.on = true;
    LoginSlider.id = d.id;
    LoginSlider.done = false;
    LoginSlider.token = '';
    LoginSlider.x = 0;
    if (field) field.style.display = '';
    if (sub) sub.textContent = '请输入账号和密码，并拖动滑块完成验证';
    bindSlider();
  } catch (e) {
    if (sub) sub.textContent = '验证加载失败，点滑块重试';
    box.classList.add('is-err');
    box.onclick = () => { box.classList.remove('is-err'); loadLoginSlider(true); };
  }
}

/* ---------------- 话术轮播 ----------------
 * 一条一条出现：每条停留几秒，淡出上移、下一条淡入，
 * 底部有进度条和圆点，鼠标移上去暂停，点圆点可以直接跳。
 * 内容来源两级：优先服务端 AI（按我们的产品和销售模式现编），
 * 没配模型/调用失败就用自带的话术池。
 */
const FLOW_MS = 6500; // 每条停留时间

const LoginFlow = {
  items: [],
  i: 0,
  timer: null,
  paused: false,
  // 这批内容是 AI 生成还是系统内置，重渲染时要能恢复提示
  source: 'local',
  model: '',
  meta: null,

  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  },

  start() {
    this.stop();
    if (this.items.length < 2) return;
    this.timer = setInterval(() => {
      if (!document.getElementById('lg-flow')) { this.stop(); return; } // 已经离开登录页
      if (!this.paused) this.next();
    }, FLOW_MS);
  },

  next() {
    if (!this.items.length) return;
    this.i = (this.i + 1) % this.items.length;
    this.paint();
  },

  go(i) {
    this.i = Math.max(0, Math.min(this.items.length - 1, i));
    this.paint();
    this.start(); // 手动切换后重新计时
  },

  /** 只切换 class，动画交给 CSS，切起来才顺 */
  paint() {
    const box = document.getElementById('lg-flow');
    if (!box) return;
    const nodes = box.children;
    for (let k = 0; k < nodes.length; k += 1) {
      const on = k === this.i;
      nodes[k].classList.toggle('on', on);
      nodes[k].classList.toggle('out', k < this.i);
    }
    const bar = document.getElementById('lg-flow-bar');
    if (bar) { // 进度条重跑一遍
      bar.style.animation = 'none';
      void bar.offsetWidth;
      bar.style.animation = `lg-flow-bar ${FLOW_MS}ms linear`;
    }
    const idx = document.getElementById('lg-flow-idx');
    if (idx) idx.textContent = `${this.i + 1} / ${this.items.length}`;
    const dots = document.getElementById('lg-flow-dots');
    if (dots) {
      [...dots.children].forEach((d, k) => d.classList.toggle('on', k === this.i));
    }
  },

  set(items) {
    this.items = items.slice(0, 14);
    this.i = 0;
    const box = document.getElementById('lg-flow');
    if (!box) return;
    box.innerHTML = this.items.map(it => `<div class="flow-item ${it.kind === 'greet' ? 'is-greet' : ''}">
        <span class="flow-tag">${esc(it.tag || '提醒')}</span>
        <p class="flow-text">${esc(it.text)}</p>
      </div>`).join('');
    const dots = document.getElementById('lg-flow-dots');
    if (dots) {
      dots.innerHTML = this.items.map((_, k) =>
        `<i class="${k === 0 ? 'on' : ''}" onclick="LoginFlow.go(${k})"></i>`).join('');
    }
    this.paint();
    this.start();
  }
};

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 本地池：4 条问候 + 10 条话术，交错排开 */
function localStreamItems() {
  // 跟 AI 那批保持同样的量：一天 10 条，2 条问候 + 8 条话术
  const greets = shuffle(LOGIN_GREETINGS).slice(0, 2).map(t => ({ kind: 'greet', tag: '问候', text: t }));
  const tips = shuffle(LOGIN_TALKS).slice(0, 8).map(t => ({ kind: 'tip', tag: t.tag, text: t.text }));
  const out = [];
  let gi = 0;
  let ti = 0;
  while (gi < greets.length || ti < tips.length) {
    if (out.length % 5 === 0 && gi < greets.length) out.push(greets[gi++]);
    else if (ti < tips.length) out.push(tips[ti++]);
    else out.push(greets[gi++]);
  }
  return out;
}

/** 首屏先用本地内容填上，AI 回来再替换，不让用户看到空白 */
function flowSeedHtml() {
  return localStreamItems().map(it => `<div class="flow-item ${it.kind === 'greet' ? 'is-greet' : ''}">
      <span class="flow-tag">${esc(it.tag || '提醒')}</span>
      <p class="flow-text">${esc(it.text)}</p>
    </div>`).join('');
}

/** 鼠标移上去暂停，方便看完一条 */
function bindFlowPause() {
  const sec = document.querySelector('.lg-stream');
  const foot = document.getElementById('lg-flow-foot');
  if (!sec || !foot) return;
  sec.addEventListener('mouseenter', () => {
    LoginFlow.paused = true;
    foot.classList.add('is-paused');
  });
  sec.addEventListener('mouseleave', () => {
    LoginFlow.paused = false;
    foot.classList.remove('is-paused');
  });
}

/** 更新卡片上的「来源」标识：角标 + 底部那行说明 */
function paintAiSource(source, model, meta) {
  const isAI = source === 'ai';
  const tag = document.getElementById('lg-stream-src');
  if (tag) {
    tag.textContent = isAI ? 'AI 生成' : '本地话术';
    tag.classList.toggle('is-ai', isAI);
  }
  const note = document.getElementById('lg-ai-note');
  if (!note) return;
  if (!isAI) {
    note.textContent = '以上内容为系统内置话术';
    note.classList.remove('is-ai');
    return;
  }
  const who = model || 'DeepSeek';
  const m = meta || {};
  if (m.weekend) {
    note.textContent = `今天休息 · 以上是从 AI（${who}）话术库里随机挑的 10 条，仅供参考`;
  } else if (m.dayIndex >= 1 && m.dayIndex <= 5) {
    note.textContent = `以上内容由 AI（${who}）生成 · 本周第 ${m.dayIndex} 天这 10 条，仅供参考`;
  } else {
    note.textContent = `以上内容由 AI（${who}）根据我们的产品、行业和销售模式生成，仅供参考`;
  }
  note.classList.add('is-ai');
}

async function loadLoginStream() {
  const box = document.getElementById('lg-flow');
  if (!box) return;
  bindFlowPause();

  // 登录失败重渲染：沿用上一批内容，别重新洗牌让用户以为页面变了
  if (LoginFlow.items.length) {
    const keep = LoginFlow.i;
    const items = LoginFlow.items.slice();
    LoginFlow.items = [];
    LoginFlow.set(items);
    LoginFlow.go(Math.min(keep, items.length - 1));
    paintAiSource(LoginFlow.source, LoginFlow.model, LoginFlow.meta);
    return;
  }

  LoginFlow.set(localStreamItems()); // 先把本地的跑起来
  paintAiSource('local', '');
  try {
    // 只读库里的当天 10 条，员工端不会触发任何 AI 请求
    const d = await api('/ai/daily');
    if (!d || !Array.isArray(d.items) || d.items.length < 2) return;
    LoginFlow.source = d.source === 'ai' ? 'ai' : 'local';
    LoginFlow.model = d.model || '';
    LoginFlow.meta = { weekend: !!d.weekend, dayIndex: d.dayIndex || 0 };
    LoginFlow.set(d.items);
    paintAiSource(LoginFlow.source, LoginFlow.model, LoginFlow.meta);
  } catch { /* 拿不到就保持本地内容 */ }
}

/* ---------------- 顶部时钟 ---------------- */
const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function paintClock() {
  const el = document.getElementById('lg-clock');
  if (!el) { // 已经离开登录页，停掉定时器
    if (LoginDecor.clockTimer) { clearInterval(LoginDecor.clockTimer); LoginDecor.clockTimer = null; }
    return;
  }
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  el.innerHTML = `<b>${hh}:${mm}</b>
    <span>${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${WEEK_CN[d.getDay()]}</span>`;
}

function startClock() {
  paintClock();
  if (LoginDecor.clockTimer) return;
  LoginDecor.clockTimer = setInterval(paintClock, 1000 * 15);
}

/* ---------------- 左侧整块 ---------------- */
function loginLeftHtml() {
  LoginDecor.ensure();

  return `
    <div class="login-left">
      <div class="lg-bg" aria-hidden="true">
        <span class="lg-grid"></span>
        <span class="lg-orb o1"></span>
        <span class="lg-orb o2"></span>
      </div>

      <div class="lg-wrap">
        <header class="lg-top">
          <div class="lg-brand">
            <span class="lg-logo" role="img" aria-label="河南万楼商贸有限公司"></span>
            <span class="lg-brand-t">
              <b>河南万楼商贸有限公司</b>
              <small>进销存管理系统</small>
            </span>
          </div>
          <div class="lg-clock" id="lg-clock"></div>
        </header>

      <div class="lg-body">
        <div class="lg-hello">
          <div class="lg-hi">${esc(LoginDecor.hello)}，万楼的伙伴</div>
          <p class="lg-warm">${esc(LoginDecor.greet)}</p>
        </div>

        <div class="lg-panels">
          <section class="lg-card lg-wx" id="lg-wx">
            <div class="lg-wx-h">今日天气 · 郑州</div>
            <div class="lg-wx-fail"><span class="lg-wx-ico lg-wx-spin">${WX_ICONS.suncloud}</span><span>正在获取天气…</span></div>
          </section>

          <section class="lg-stream">
            <div class="lg-stream-h">
              <span class="lg-live"></span>AI 话术流
              <span class="lg-stream-src" id="lg-stream-src">本地</span>
            </div>
            <div class="lg-flow" id="lg-flow">${flowSeedHtml()}</div>
            <div class="lg-flow-foot" id="lg-flow-foot">
              <div class="lg-flow-bar"><i id="lg-flow-bar"></i></div>
              <div class="lg-flow-meta">
                <div class="lg-flow-dots" id="lg-flow-dots"></div>
                <span class="lg-flow-idx" id="lg-flow-idx">1 / 14</span>
              </div>
            </div>
            <div class="lg-ai-note" id="lg-ai-note">以上内容为系统内置话术</div>
          </section>
        </div>
      </div>

      <footer class="lg-foot">
        <span>内部系统，仅限本公司员工使用</span>
        <i></i>
        <span>© ${new Date().getFullYear()} 河南万楼商贸有限公司</span>
      </footer>
      </div>
    </div>`;
}
