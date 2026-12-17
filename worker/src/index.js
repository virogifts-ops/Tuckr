/* Tuckr push worker: sends Web Push reminders even when the app is closed.
   KV key  u:<id>  =>  { sub, sched, fired, recent }
   Cron runs every minute and sends whatever is due in each user's own time zone. */

const enc = s => new TextEncoder().encode(s);
const concat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length } return o };
export const b64uEnc = bytes => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') };
export const b64uDec = str => { str = str.replace(/-/g, '+').replace(/_/g, '/'); while (str.length % 4) str += '='; return Uint8Array.from(atob(str), c => c.charCodeAt(0)) };

/* ---------- Web Push encryption (RFC 8291, aes128gcm) ---------- */
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
export async function encryptPayload(subscription, data, test) {
  const uaPub = b64uDec(subscription.keys.p256dh), auth = b64uDec(subscription.keys.auth);
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  let asPriv, asPub;
  if (test && test.asPrivJwk) {
    asPriv = await crypto.subtle.importKey('jwk', test.asPrivJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    asPub = test.asPub;
  } else {
    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    asPriv = kp.privateKey; asPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  }
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPriv, 256));
  const salt = (test && test.salt) || crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(auth, secret, concat(enc('WebPush: info\0'), uaPub, asPub), 32);
  const cek = await hkdf(salt, ikm, enc('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(data, new Uint8Array([2]))));
  return concat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([65]), asPub, ct);
}

/* ---------- VAPID (keys are generated once and kept in KV, so no secrets to paste) ---------- */
let vapidCache;
async function getVapid(env) {
  if (vapidCache) return vapidCache;
  let v = await env.TUCKR.get('vapid', 'json');
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    v = { priv: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64uEnc(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };
    await env.TUCKR.put('vapid', JSON.stringify(v));
  }
  return (vapidCache = v);
}
async function vapidAuth(env, endpoint) {
  const v = await getVapid(env);
  const head = b64uEnc(enc(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64uEnc(enc(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT || 'mailto:push@tuckr.app' })));
  const key = await crypto.subtle.importKey('jwk', v.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc(head + '.' + body)));
  return `vapid t=${head}.${body}.${b64uEnc(sig)}, k=${v.pub}`;
}
async function sendPush(env, sub, payload) {
  const body = await encryptPayload(sub, enc(JSON.stringify(payload)));
  const res = await fetch(sub.endpoint, { method: 'POST', body, headers: {
    Authorization: await vapidAuth(env, sub.endpoint), 'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream', TTL: '3600', Urgency: 'high' } });
  if (res.status >= 300) { let t = ''; try { t = (await res.text()).slice(0, 300) } catch (e) {} sendPush.lastBody = t }
  return res.status;
}

/* ---------- Message bank (kept in step with the app) ---------- */
export const MSG = {
  wind: [
    ['Wind-down o’clock 🌙', '{name}, let’s start easing off the screens.'],
    ['Psst… Tiggy here 🐨', '{mins} minutes to bedtime. Fancy getting cosy?'],
    ['Blanket weather', 'Teeth, lights, phone down. You’ve got this, {name}.'],
    ['Cosy mode: on?', 'Tiggy’s already in her dressing gown. Join her?'],
    ['Time to slow down', 'Bedtime is {mins} minutes away. Start the checklist.'],
    ['Hey {name} ✨', 'The day shift is over. Wind-down time.'],
    ['Tiny reminder', 'Future you will love you for sleeping on time.'],
    ['Wind-down incoming', 'Tiggy believes in you. Ready when you are.'],
    ['Screens down soon', 'Let’s make tonight an easy one.']
  ],
  windStreak: [
    ['Keep the {streak}-night streak alive 🔥', 'Wind-down starts now, {name}.'],
    ['{streak} nights in a row!', 'Don’t let tonight be the one that breaks it.'],
    ['Streak check 🔥', '{streak} nights and counting. Let’s protect it.']
  ],
  bed: [
    ['Lights out, {name}. 🌙', 'Phone down. Tiggy will see you in the morning.'],
    ['Bedtime!', 'This is the bit where you put the phone away.'],
    ['Sleepy time 😴', 'Tuck in, {name}. Tomorrow-you says thanks.'],
    ['Goodnight, almost', 'Last scroll was the last scroll. Phone down.'],
    ['Tiggy’s yawning 🥱', 'Bedtime is here. Join her?'],
    ['It’s time', 'No more “one more video”. Lights out.'],
    ['Night night, {name}', 'Set the alarm, phone face down, sweet dreams.']
  ],
  late: [
    ['Still up? 👀', 'It’s {time}. Tiggy is a little worried.'],
    ['Okay {name}…', 'Phone down. Right now. Tiggy is watching.'],
    ['Bedtime has been and gone', 'No drama. Just go to sleep now.'],
    ['Tiggy’s peeking 🫣', 'You’re past bedtime. One tap and you’re done.'],
    ['Psst, it’s {time}', 'The streak is on the line. Lights out?']
  ],
  morning: [
    ['Good morning, {name} ☀️', 'Did you put the phone down on time? Tell Tiggy.'],
    ['Rise and shine 🐨', 'Quick check-in and you keep your streak going.'],
    ['Morning!', 'How did last night go? One tap to check in.'],
    ['Tiggy’s up early', 'Come and tell her how you slept.']
  ],
  shower: [
    ['Shower time 🚿', 'Fresh start, {name}.'],
    ['Splash o’clock 💦', 'Tiggy says it’s shower time.'],
    ['Go get clean ✨', 'Hot water is waiting.'],
    ['Shower reminder', 'Quick one now and you’re done for the day.']
  ]
};
function pickMsg(kind, sched, state, hhmm) {
  const pool = MSG[kind].slice();
  if (kind === 'wind' && (sched.streak || 0) >= 2) pool.push(...MSG.windStreak);
  state.recent = state.recent || {};
  const last = state.recent[kind] || [];
  let ids = pool.map((_, i) => i).filter(i => !last.includes(pool[i][0]));
  if (!ids.length) ids = pool.map((_, i) => i);
  const [t, b] = pool[ids[Math.floor(Math.random() * ids.length)]];
  state.recent[kind] = [...last, t].slice(-Math.min(4, pool.length - 1));
  const fill = x => x.replace(/\{name\}/g, sched.name || 'legend').replace(/\{streak\}/g, sched.streak || 0)
    .replace(/\{mins\}/g, sched.lead || 30).replace(/\{time\}/g, hhmm);
  return { title: fill(t), body: fill(b), kind };
}

/* ---------- Schedule maths (same rules as the app, in the user's local wall-clock time) ---------- */
const DAY = 86400000, MIN = 60000;
const hm = s => { const [h, m] = String(s || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0) };
export function localNow(tz, now = new Date()) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(now).map(x => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  } catch (e) { return tz === 'Europe/London' ? now.getTime() : localNow('Europe/London', now) }
}
const dsOf = ms => new Date(ms).toISOString().slice(0, 10);
const bedMs = (ds, s) => { const b = hm(s.bed), w = hm(s.wake); let ms = Date.parse(ds + 'T00:00:00Z') + b * MIN; if (b <= w) ms += DAY; return ms };
const wakeMs = (ds, s) => { const bm = bedMs(ds, s); let wk = Math.floor(bm / DAY) * DAY + hm(s.wake) * MIN; if (wk <= bm) wk += DAY; return wk };
const nightOf = (nowN, s) => { const y = dsOf(nowN - DAY); return nowN < wakeMs(y, s) ? y : dsOf(nowN) };
export function dueJobs(s, nowN, fired) {
  const jobs = [], ds = nightOf(nowN, s), st = (s.nights || {})[ds];
  const asleep = ['sleeping', 'success', 'missed'].includes(st);
  if (s.on !== false && !asleep) {
    const bm = bedMs(ds, s);
    jobs.push([ds + 'w', bm - (s.lead || 30) * MIN, 'wind'], [ds + 'b', bm, 'bed'], [ds + 'l', bm + 15 * MIN, 'late']);
  }
  if (s.on !== false) for (const d of [dsOf(nowN - DAY), dsOf(nowN)]) if ((s.nights || {})[d] === 'sleeping') jobs.push([d + 'm', wakeMs(d, s), 'morning']);
  if (s.on !== false && s.showerOn !== false) jobs.push([dsOf(nowN) + 's', Date.parse(dsOf(nowN) + 'T00:00:00Z') + hm(s.shower || '08:00') * MIN, 'shower']);
  return jobs.filter(([k, t]) => nowN - t >= 0 && nowN - t < 15 * MIN && !fired[k]).map(([k, , kind]) => [k, kind]);
}

/* ---------- HTTP API + cron ---------- */
const ALLOWED = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...cors } });
const goodId = id => typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id);
const goodSub = s => { try { return s && s.keys && s.keys.p256dh && s.keys.auth && ALLOWED.test(new URL(s.endpoint).hostname) && new URL(s.endpoint).protocol === 'https:' } catch (e) { return false } };
const clean = s => ({
  tz: String(s.tz || 'Europe/London').slice(0, 64), bed: String(s.bed || '23:00').slice(0, 5), wake: String(s.wake || '07:00').slice(0, 5),
  lead: Math.min(120, Math.max(5, +s.lead || 30)), shower: String(s.shower || '08:00').slice(0, 5), showerOn: s.showerOn !== false,
  name: String(s.name || '').slice(0, 24), streak: Math.max(0, +s.streak || 0), on: s.on !== false,
  nights: Object.fromEntries(Object.entries(s.nights || {}).slice(-6).map(([k, v]) => [String(k).slice(0, 10), String(v).slice(0, 10)]))
});
async function api(req, env) {
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method === 'GET' && url.pathname === '/vapid') return json({ key: (await getVapid(env)).pub });
  if (req.method === 'GET') return new Response('tuckr-push ok', { headers: cors });
  let b; try { b = await req.json() } catch (e) { return json({ error: 'bad json' }, 400) }
  if (!goodId(b.id)) return json({ error: 'bad id' }, 400);
  const key = 'u:' + b.id;
  if (url.pathname === '/unsubscribe') { await env.TUCKR.delete(key); return json({ ok: true }) }
  if (url.pathname === '/sync') {
    if (!goodSub(b.sub)) return json({ error: 'bad subscription' }, 400);
    const old = (await env.TUCKR.get(key, 'json')) || {};
    await env.TUCKR.put(key, JSON.stringify({ sub: { endpoint: b.sub.endpoint, keys: { p256dh: b.sub.keys.p256dh, auth: b.sub.keys.auth } },
      sched: clean(b.sched || {}), fired: old.fired || {}, recent: old.recent || {} }), { expirationTtl: 90 * 86400 });
    return json({ ok: true });
  }
  if (url.pathname === '/test') {
    const u = await env.TUCKR.get(key, 'json'); if (!u) return json({ error: 'not subscribed' }, 404);
    const code = await sendPush(env, u.sub, { kind: 'test', title: 'Tuckr is connected 🐨', body: 'Tiggy can reach you now, even when the app is closed.' });
    return json({ ok: code < 300, status: code, detail: code < 300 ? '' : (sendPush.lastBody || ''), host: new URL(u.sub.endpoint).hostname });
  }
  return json({ error: 'not found' }, 404);
}
async function tick(env, name) {
  const u = await env.TUCKR.get(name, 'json'); if (!u || !u.sched) return;
  const nowN = localNow(u.sched.tz), jobs = dueJobs(u.sched, nowN, u.fired || {});
  if (!jobs.length) return;
  const d = new Date(nowN), hhmm = `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}`;
  u.fired = u.fired || {};
  let gone = false, changed = false;
  for (const [k, kind] of jobs) {
    let code = 0;
    try { code = await sendPush(env, u.sub, pickMsg(kind, u.sched, u, hhmm)); }
    catch (e) { console.error('Tuckr push failed', kind, String(e && e.message || e)); }
    if (code >= 200 && code < 300) {
      u.fired[k] = 1;
      changed = true;
      console.log('Tuckr push accepted', kind, code);
    } else if (code === 404 || code === 410) {
      gone = true;
      console.error('Tuckr push subscription expired', kind, code);
    } else {
      console.error('Tuckr push not accepted; will retry', kind, code, sendPush.lastBody || '');
    }
  }
  u.fired = Object.fromEntries(Object.keys(u.fired).sort().slice(-30).map(k => [k, 1]));
  if (gone) await env.TUCKR.delete(name);
  else await env.TUCKR.put(name, JSON.stringify(u), { expirationTtl: 90 * 86400 });
}
export default {
  fetch: (req, env) => api(req, env).catch(e => json({ error: String(e && e.message || e) }, 500)),
  async scheduled(_evt, env, ctx) {
    let cursor;
    do { const l = await env.TUCKR.list({ prefix: 'u:', cursor }); for (const k of l.keys) ctx.waitUntil(tick(env, k.name)); cursor = l.list_complete ? undefined : l.cursor } while (cursor);
  }
};
