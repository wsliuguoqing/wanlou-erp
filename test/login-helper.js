'use strict';
/**
 * 测试/脚本共用的「带滑块验证的登录」
 *
 * 登录接口要求先过滑块验证（2026-11 起替代图形验证码）。
 * 脚本没法真的拖鼠标，这里把流程包一层：
 *   取挑战 → 等一会儿 → 报一个「拖到底、耗时正常、轨迹点够多」的结果 → 拿 token → 登录
 *
 * 服务端会核对：进度 ≥97%、耗时 ≥350ms、轨迹点 ≥8、发挑战到提交 ≥300ms。
 * 所以这里的 wait 至少要 350ms，别调太小，否则会被判成脚本。
 */
const path = require('node:path');

const DRAG_MS = 420;      // 假装拖了 420ms
const DRAG_POINTS = 14;   // 轨迹采样点

/** 取一个滑块挑战，返回 { id }；系统关掉验证时返回 null */
async function fetchSlider(base) {
  const res = await fetch(base + '/api/auth/slider');
  const j = await res.json();
  if (!j.ok) throw new Error('取滑块挑战失败：' + (j.message || '未知错误'));
  if (!j.data || j.data.enabled === false) return null;
  return { id: j.data.id };
}

/** 模拟一次拖动，返回 token；系统关掉验证时返回 '' */
async function passSlider(base, challenge, opts = {}) {
  if (!challenge) return '';
  await new Promise(r => setTimeout(r, opts.dragMs || DRAG_MS));
  const res = await fetch(base + '/api/auth/slider', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: challenge.id,
      progress: opts.progress === undefined ? 1 : opts.progress,
      duration: opts.duration === undefined ? DRAG_MS : opts.duration,
      points: opts.points === undefined ? DRAG_POINTS : opts.points
    })
  });
  const j = await res.json();
  if (!j.ok) throw new Error('滑块验证失败：' + j.message);
  return j.data.token;
}

/**
 * 登录并返回接口原始响应 { status, json }
 * opts.slider 可以传 { progress, duration, points } 来构造「拖得不对」的情况；
 * opts.sliderToken 可以直接指定 token（传 '' 表示不带）。
 */
async function loginRaw(base, username, password, opts = {}) {
  const body = { username, password };
  if (opts.sliderToken !== undefined) {
    body.slider_token = opts.sliderToken;
  } else {
    const challenge = await fetchSlider(base);
    if (challenge) body.slider_token = await passSlider(base, challenge, opts.slider || {});
  }
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json() };
}

/** 登录成功返回 token，失败直接抛错（给不需要测失败分支的脚本用） */
async function loginToken(base, username, password) {
  const r = await loginRaw(base, username, password);
  if (!r.json.ok) throw new Error('登录失败：' + r.json.message);
  return r.json.data.token;
}

/**
 * 直接给完整的登录地址，自己推出滑块接口地址。
 * 老脚本各自拼 URL 的方式不一样（有的带 /api 前缀、有的不带），用这个最省事。
 *
 * 注意：滑块地址是「站点根 + /api/auth/slider」，所以要取登录地址的 origin，
 * 不能简单去掉结尾的 /login——那样得到的是 http://host/api/auth，
 * 再拼一次 /api/auth/slider 就变成 .../api/auth/api/auth/slider（404），
 * 滑块 token 拿不到，登录必然报「请先拖动滑块完成验证」。trend-test 就是这么断的。
 */
async function loginAt(loginUrl, username, password) {
  const base = new URL(loginUrl).origin;
  const body = { username, password };
  try {
    const challenge = await fetchSlider(base);
    if (challenge) body.slider_token = await passSlider(base, challenge);
  } catch { /* 取不到就按「已关闭」处理，让登录接口自己报错 */ }

  const res = await fetch(loginUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const json = await res.json();
  if (!json.ok) throw new Error('登录失败：' + json.message);
  return json.data.token;
}

module.exports = { fetchSlider, passSlider, loginRaw, loginToken, loginAt, DRAG_MS };
