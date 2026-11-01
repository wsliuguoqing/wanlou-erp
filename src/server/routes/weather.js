'use strict';
/**
 * 登录页天气：郑州高新区当日天气
 *
 * 数据源用 Open-Meteo（免密钥、免注册），失败退回 wttr.in；
 * 两家都取不到就返回 available:false，登录页显示「出门前看一眼窗外」，
 * 绝不影响登录本身。结果在内存缓存 20 分钟，登录页刷新不会反复打外部接口。
 *
 * 不引入任何 npm 包，只用 Node 18+ 自带的 fetch。
 */
const { route } = require('../http-framework');

const CITY = { name: '郑州', area: '高新区', lat: 34.7466, lon: 113.6254 };
const TTL = 20 * 60 * 1000;
let cache = { at: 0, data: null };

/* WMO 天气代码 → 中文 + 图标分组（前端按分组画图标） */
const WMO = [
  [[0], '晴', 'sun'],
  [[1, 2], '晴间多云', 'suncloud'],
  [[3], '阴天', 'cloud'],
  [[45, 48], '有雾', 'fog'],
  [[51, 53, 55, 56, 57], '毛毛雨', 'rain'],
  [[61, 63, 65, 66, 67], '下雨', 'rain'],
  [[80, 81, 82], '阵雨', 'rain'],
  [[71, 73, 75, 77, 85, 86], '下雪', 'snow'],
  [[95, 96, 99], '雷阵雨', 'thunder']
];

function wmoOf(code) {
  for (const row of WMO) if (row[0].includes(code)) return { text: row[1], icon: row[2] };
  return { text: '多云', icon: 'suncloud' };
}

/** 风力（km/h）换算成级，中国习惯说「几级风」 */
function beaufort(kmh) {
  const v = Number(kmh) || 0;
  const step = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
  let n = 0;
  while (n < step.length && v >= step[n]) n += 1;
  return n;
}

function dirName(deg) {
  const d = Number(deg);
  if (!Number.isFinite(d)) return '';
  return ['北风', '东北风', '东风', '东南风', '南风', '西南风', '西风', '西北风'][Math.round(d / 45) % 8];
}

async function fetchJson(url, ms = 6000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, {
      signal: ac.signal,
      headers: { 'User-Agent': 'wanlou-erp/1.0 (+local)' }
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

const num = v => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

async function fromOpenMeteo() {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${CITY.lat}&longitude=${CITY.lon}`
    + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m'
    + '&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=Asia%2FShanghai';
  const d = await fetchJson(url);
  const c = d.current || {};
  const code = Number(c.weather_code);
  if (!Number.isFinite(code)) throw new Error('无实时数据');
  const w = wmoOf(code);
  return {
    city: CITY.name, area: CITY.area,
    temp: num(c.temperature_2m), feels: num(c.apparent_temperature),
    humidity: num(c.relative_humidity_2m),
    wind: beaufort(c.wind_speed_10m), wind_dir: dirName(c.wind_direction_10m),
    text: w.text, icon: w.icon,
    tmax: num(d.daily?.temperature_2m_max?.[0]), tmin: num(d.daily?.temperature_2m_min?.[0]),
    source: 'open-meteo'
  };
}

async function fromWttr() {
  const d = await fetchJson('https://wttr.in/Zhengzhou?format=j1&lang=zh', 8000);
  const c = d.current_condition?.[0];
  if (!c) throw new Error('无实时数据');
  const desc = c.lang_zh?.[0]?.value || c.weatherDesc?.[0]?.value || '多云';
  const icon = /雷/.test(desc) ? 'thunder' : /雪/.test(desc) ? 'snow' : /雨/.test(desc) ? 'rain'
    : /雾|霾/.test(desc) ? 'fog' : /阴/.test(desc) ? 'cloud' : /云/.test(desc) ? 'suncloud' : 'sun';
  return {
    city: CITY.name, area: CITY.area,
    temp: num(c.temp_C), feels: num(c.FeelsLikeC), humidity: num(c.humidity),
    wind: beaufort(Number(c.windspeedKmph) / 1.852), wind_dir: '',
    text: desc, icon,
    tmax: num(d.weather?.[0]?.maxtempC), tmin: num(d.weather?.[0]?.mintempC),
    source: 'wttr.in'
  };
}

/** 一句能落地的话：先看天气，再看温度 */
function wxTip(d) {
  const byIcon = {
    rain: '有雨，送货记得把篷布盖严，路上慢一点。',
    snow: '有雪，路面滑，出门提前十分钟。',
    thunder: '有雷雨，户外作业先避一避再干。',
    fog: '有雾，开车把雾灯打开，跟车远一点。',
    sun: '天不错，跑客户的路上顺手。',
    suncloud: '云不重，适合出门拜访。',
    cloud: '天有点阴，跑单的劲头自己给。'
  };
  const tip = byIcon[d.icon] || byIcon.suncloud;
  const t = d.temp;
  if (t === null) return tip;
  if (t <= 3) return tip + ' 温度低，出门穿厚点，仓库地面可能结霜。';
  if (t <= 12) return tip + ' 有点凉，加件外套再出门。';
  if (t >= 32) return tip + ' 天热，车上备水，别中暑。';
  return tip;
}

route('GET', '/api/weather', async () => {
  if (cache.data && Date.now() - cache.at < TTL) return cache.data;

  let lastErr = null;
  for (const fn of [fromOpenMeteo, fromWttr]) {
    try {
      const d = await fn();
      if (d.temp === null) throw new Error('温度缺失');
      d.tip = wxTip(d);
      d.updated_at = new Date().toISOString();
      cache = { at: Date.now(), data: d };
      return d;
    } catch (e) {
      lastErr = e;
    }
  }
  // 取不到就明说，前端显示兜底文案；不缓存，下次刷新会重试
  console.warn('[天气] 获取失败：', lastErr && lastErr.message);
  return { available: false, city: CITY.name, area: CITY.area, tip: '天气暂时没取到，出门前看一眼窗外。' };
}, { public: true });
