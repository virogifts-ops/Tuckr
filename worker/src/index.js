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

/* D1-backed queue. Keeps the existing Tuckr /sync contract. */
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization'};
const json=(o,status=200)=>new Response(JSON.stringify(o),{status,headers:{'Content-Type':'application/json',...cors}});
const ALLOWED=/(^|\.)fcm\.googleapis\.com$|(^|\.)push\.services\.mozilla\.com$|(^|\.)web\.push\.apple\.com$/i;
const goodId=id=>typeof id==='string'&&/^[A-Za-z0-9-]{8,64}$/.test(id);
const goodSub=s=>{try{return !!(s?.keys?.p256dh&&s?.keys?.auth&&new URL(s.endpoint).protocol==='https:'&&ALLOWED.test(new URL(s.endpoint).hostname))}catch{return false}};
const clean=s=>({tz:String(s.tz||'Europe/London'),bed:String(s.bed||'23:00').slice(0,5),wake:String(s.wake||'07:00').slice(0,5),lead:Math.min(120,Math.max(5,+s.lead||30)),shower:String(s.shower||'08:00').slice(0,5),showerOn:s.showerOn!==false,name:String(s.name||'').slice(0,24),streak:+s.streak||0,on:s.on!==false,nights:s.nights||{},nightCompletedAt:s.nightCompletedAt||{}});
function addDays(ds, days) { return dsOf(Date.parse(ds + 'T00:00:00Z') + days * DAY) }
function zonedParts(tz, instant) {
 const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone:tz, hourCycle:'h23', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit' }).formatToParts(instant).map(x=>[x.type,x.value]));
 return {year:+p.year,month:+p.month,day:+p.day,hour:+p.hour,minute:+p.minute,second:+p.second};
}
function wallTimeToUtc(ds, minutes, tz) {
 const target = Date.parse(ds + 'T00:00:00Z') + minutes * MIN;
 let guess = target;
 for (let i=0;i<4;i++) {
  const p = zonedParts(tz, new Date(guess));
  const represented = Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
  const next = target - (represented - guess);
  if (next === guess) break;
  guess = next;
 }
 return guess;
}
function makeEvents(s,now=Date.now()){
 const tz=s.tz||'Europe/London', today=dsOf(localNow(tz,new Date(now))),out=[],name=s.name||'there';
 const add=(id,kind,due,title,body)=>{if(due>now-15*MIN&&due<now+3*DAY)out.push({id,kind,due,title,body})};
 for(let i=-1;i<=2;i++){
  const d=addDays(today,i),b=hm(s.bed),w=hm(s.wake),bedDate=b<=w?addDays(d,1):d;
  const bed=wallTimeToUtc(bedDate,b,tz),status=(s.nights||{})[d],asleep=['sleeping','success'].includes(status);
  if(s.on&&!asleep){
   add(d+'w','wind',bed-s.lead*MIN,'Wind-down time 🌙',name+', let’s start easing off the screens.');
   add(d+'b','bed',bed,'Lights out 🌙','Phone down, '+name+'. Tiggy will see you in the morning.');
   add(d+'l','late',bed+15*MIN,'Still up? 🐨','Bedtime has been and gone, '+name+'. Time to put the phone down.');
  }
  if(s.on&&status==='sleeping'){
   const wakeDate=hm(s.wake)<=b?bedDate:addDays(bedDate,1);
   add(d+'m','morning',wallTimeToUtc(wakeDate,hm(s.wake),tz),'Good morning ☀️','Morning, '+name+'. Come and check in with Tiggy.');
  }
  if(s.on&&s.showerOn)add(d+'s','shower',wallTimeToUtc(d,hm(s.shower),tz),'Shower time 🚿','Fresh start, '+name+'. Tiggy says it’s shower time.');
 }
 return out;
}

/* ---------- Admin broadcast authentication ---------- */
const ADMIN_TOKEN_TTL=12*60*60;
const tokenBytes=async(secret,data)=>new Uint8Array(await crypto.subtle.sign('HMAC',await crypto.subtle.importKey('raw',enc(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']),enc(data)));
const constantTimeEqual=(a,b)=>{a=enc(String(a));b=enc(String(b));let d=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)d|=(a[i]||0)^(b[i]||0);return d===0};
async function makeAdminToken(secret){
 const payload=b64uEnc(enc(JSON.stringify({exp:Math.floor(Date.now()/1000)+ADMIN_TOKEN_TTL,scope:'broadcast'})));
 return payload+'.'+b64uEnc(await tokenBytes(secret,payload));
}
async function validAdmin(req,env){
 const secret=env.ADMIN_PASSWORD;if(!secret)return false;
 const value=(req.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'');
 const parts=value.split('.');if(parts.length!==2)return false;
 try{
  const payload=JSON.parse(new TextDecoder().decode(b64uDec(parts[0])));
  if(payload.scope!=='broadcast'||!Number.isFinite(payload.exp)||payload.exp<Math.floor(Date.now()/1000))return false;
  return constantTimeEqual(b64uEnc(await tokenBytes(secret,parts[0])),parts[1]);
 }catch{return false}
}

async function api(req,env){
 const url=new URL(req.url);if(req.method==='OPTIONS')return new Response(null,{headers:cors});
 if(url.pathname==='/admin/login'&&req.method==='POST'){
  if(!env.ADMIN_PASSWORD)return json({error:'Admin sign-in is not configured'},503);
  let input;try{input=await req.json()}catch{return json({error:'bad json'},400)}
  if(typeof input.password!=='string'||!constantTimeEqual(input.password,env.ADMIN_PASSWORD))return json({error:'Incorrect password'},401);
  return json({ok:true,token:await makeAdminToken(env.ADMIN_PASSWORD)});
 }
 if(url.pathname==='/admin/complete-tonight'&&req.method==='POST'){
  if(!await validAdmin(req,env))return json({error:'Admin session expired. Please sign in again.'},401);
  const rows=await env.DB.prepare('SELECT id,schedule_json FROM devices ORDER BY updated_at DESC').all();
  const devices=rows.results||[];let updated=0,already=0,failed=0;
  const completedAt=new Date().toISOString();
  for(let i=0;i<devices.length;i+=50){
   const batch=devices.slice(i,i+50),stmts=[];
   for(const d of batch){
    try{
     const s=clean(JSON.parse(d.schedule_json||'{}'));
     const ds=nightOf(localNow(s.tz,new Date()),s);
     if(s.nights[ds]==='sleeping'||s.nights[ds]==='success'){already++;continue}
     s.nights[ds]='sleeping';s.nightCompletedAt[ds]=completedAt;
     stmts.push(env.DB.prepare('UPDATE devices SET schedule_json=?,updated_at=? WHERE id=?').bind(JSON.stringify(s),Date.now(),d.id));
     stmts.push(env.DB.prepare('DELETE FROM events WHERE device_id=? AND event_id IN (?,?,?)').bind(d.id,ds+'w',ds+'b',ds+'l'));
     updated++;
    }catch{failed++}
   }
   if(stmts.length)await env.DB.batch(stmts);
  }
  return json({ok:failed===0,total:devices.length,updated,already,failed});
 }
 if(url.pathname==='/admin/stats'&&req.method==='GET'){
  if(!await validAdmin(req,env))return json({error:'Admin session expired. Please sign in again.'},401);
  const row=await env.DB.prepare('SELECT COUNT(*) AS devices FROM devices').first();
  return json({devices:Number(row?.devices||0)});
 }
 if(url.pathname==='/admin/broadcast'&&req.method==='POST'){
  if(!await validAdmin(req,env))return json({error:'Admin session expired. Please sign in again.'},401);
  let input;try{input=await req.json()}catch{return json({error:'bad json'},400)}
  const title=typeof input.title==='string'?input.title.trim().slice(0,80):'';
  const body=typeof input.body==='string'?input.body.trim().slice(0,240):'';
  if(!title||!body)return json({error:'Add both a title and message'},400);
  const rows=await env.DB.prepare('SELECT id,subscription_json FROM devices ORDER BY updated_at DESC').all();
  const devices=rows.results||[];let delivered=0,failed=0,stale=0;
  const tag='tuckr-broadcast-'+Date.now();
  for(let i=0;i<devices.length;i+=8){
   const batch=devices.slice(i,i+8);
   const results=await Promise.all(batch.map(async d=>{
    try{
     const sub=JSON.parse(d.subscription_json);
     if(!goodSub(sub))throw new Error('Invalid subscription');
     const status=await sendPush(env,sub,{kind:'broadcast',title,body,tag});
     if(status>=200&&status<300)return {id:d.id,ok:true};
     if(status===404||status===410)return {id:d.id,stale:true};
     return {id:d.id,ok:false};
    }catch{return {id:d.id,ok:false}}
   }));
   for(const r of results){
    if(r.ok)delivered++;
    else if(r.stale){stale++;await env.DB.batch([env.DB.prepare('DELETE FROM events WHERE device_id=?').bind(r.id),env.DB.prepare('DELETE FROM devices WHERE id=?').bind(r.id)])}
    else failed++;
   }
  }
  return json({ok:failed===0,total:devices.length,delivered,failed,stale});
 }
 if(req.method==='GET'&&url.pathname==='/vapid')return json({key:(await getVapid(env)).pub});
 if(req.method==='GET'&&url.pathname==='/health'){const d=await env.DB.prepare('SELECT COUNT(*) n FROM devices').first(),q=await env.DB.prepare("SELECT COUNT(*) n FROM events WHERE status='pending'").first();return json({ok:true,devices:d.n,queued:q.n})}
 if(req.method==='GET')return new Response('tuckr-push ok',{headers:cors});
 let b;try{b=await req.json()}catch{return json({error:'bad json'},400)}
 if(!goodId(b.id))return json({error:'bad id'},400);
 if(url.pathname==='/unsubscribe'){await env.DB.batch([env.DB.prepare('DELETE FROM events WHERE device_id=?').bind(b.id),env.DB.prepare('DELETE FROM devices WHERE id=?').bind(b.id)]);await env.TUCKR.delete('u:'+b.id);return json({ok:true})}
 if(url.pathname==='/sync'){
  if(!goodSub(b.sub))return json({error:'bad subscription'},400);
  const s=clean(b.sched||{}),sub={endpoint:b.sub.endpoint,keys:{p256dh:b.sub.keys.p256dh,auth:b.sub.keys.auth}};
  const subJson=JSON.stringify(sub),scheduleJson=JSON.stringify(s);
  const existing=await env.DB.prepare('SELECT subscription_json,schedule_json FROM devices WHERE id=?').bind(b.id).first();
  const isNew=!existing;
  if(existing){
   try{
    const prior=clean(JSON.parse(existing.schedule_json||'{}'));
    for(const [ds,status] of Object.entries(prior.nights||{})){
     if(status==='sleeping'&&(!s.nights[ds]||s.nights[ds]==='pending'))s.nights[ds]='sleeping';
    }
    for(const [ds,at] of Object.entries(prior.nightCompletedAt||{}))if(s.nights[ds]==='sleeping'&&!s.nightCompletedAt[ds])s.nightCompletedAt[ds]=at;
   }catch{}
  }
  const scheduleJsonMerged=JSON.stringify(s);
  const scheduleChanged=isNew||existing.schedule_json!==scheduleJsonMerged;
  const subscriptionChanged=isNew||existing.subscription_json!==subJson;
  if(subscriptionChanged||scheduleChanged){
   await env.DB.prepare('INSERT INTO devices(id,subscription_json,schedule_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET subscription_json=excluded.subscription_json,schedule_json=excluded.schedule_json,updated_at=excluded.updated_at').bind(b.id,subJson,scheduleJsonMerged,Date.now()).run();
  }
  if(scheduleChanged){
   const events=makeEvents(s),stmts=[];
   if(events.length){const marks=events.map(()=>'?').join(',');stmts.push(env.DB.prepare('DELETE FROM events WHERE device_id=? AND event_id NOT IN ('+marks+')').bind(b.id,...events.map(e=>e.id)))}
   else stmts.push(env.DB.prepare('DELETE FROM events WHERE device_id=?').bind(b.id));
   for(const e of events)stmts.push(env.DB.prepare("INSERT INTO events(device_id,event_id,title,body,kind,due_at,status,attempts,next_attempt_at) VALUES(?,?,?,?,?,?,'pending',0,?) ON CONFLICT(device_id,event_id) DO UPDATE SET title=excluded.title,body=excluded.body,kind=excluded.kind,status=CASE WHEN events.status IN ('sent','sending') THEN events.status WHEN events.title!=excluded.title OR events.body!=excluded.body OR events.due_at!=excluded.due_at THEN 'pending' ELSE events.status END,attempts=CASE WHEN events.status IN ('sent','sending') THEN events.attempts WHEN events.title!=excluded.title OR events.due_at!=excluded.due_at THEN 0 ELSE events.attempts END,next_attempt_at=CASE WHEN events.status IN ('sent','sending') THEN events.next_attempt_at WHEN events.title!=excluded.title OR events.due_at!=excluded.due_at THEN excluded.next_attempt_at ELSE events.next_attempt_at END").bind(b.id,e.id,e.title,e.body,e.kind,Math.round(e.due),Date.now()));
   await env.DB.batch(stmts);
  }
  const currentDs=nightOf(localNow(s.tz,new Date()),s);
  const adminNight=s.nights[currentDs]==='sleeping'?{nightDate:currentDs,completedAt:s.nightCompletedAt[currentDs]||new Date().toISOString()}:null;
  return json({ok:true,scheduled:scheduleChanged?makeEvents(s).length:0,unchanged:!scheduleChanged&&!subscriptionChanged,adminNight});
 }
 if(url.pathname==='/test'){const r=await env.DB.prepare('SELECT subscription_json FROM devices WHERE id=?').bind(b.id).first();if(!r)return json({error:'not subscribed'},404);const code=await sendPush(env,JSON.parse(r.subscription_json),{kind:'test',title:'Tuckr is connected 🐨',body:'Tiggy can reach you now, even when the app is closed.'});return json({ok:code>=200&&code<300,status:code,detail:code>=300?(sendPush.lastBody||''):''})}
 return json({error:'not found'},404);
}
async function tick(env,e){
 const now=Date.now(),claim=await env.DB.prepare("UPDATE events SET status='sending',next_attempt_at=? WHERE device_id=? AND event_id=? AND status='pending' AND next_attempt_at<=?").bind(now+120000,e.device_id,e.event_id,now).run();
 if(!claim.meta?.changes)return;
 try{
  const r=await env.DB.prepare('SELECT subscription_json FROM devices WHERE id=?').bind(e.device_id).first();if(!r)return;
  const code=await sendPush(env,JSON.parse(r.subscription_json),{kind:e.kind,title:e.title,body:e.body});
  if(code>=200&&code<300)await env.DB.prepare("UPDATE events SET status='sent' WHERE device_id=? AND event_id=?").bind(e.device_id,e.event_id).run();
  else if(code===404||code===410)await env.DB.batch([env.DB.prepare('DELETE FROM events WHERE device_id=?').bind(e.device_id),env.DB.prepare('DELETE FROM devices WHERE id=?').bind(e.device_id)]);
  else throw new Error('Push service returned HTTP '+code);
 }catch(err){const a=(e.attempts||0)+1;await env.DB.prepare("UPDATE events SET status='failed',attempts=?,next_attempt_at=? WHERE device_id=? AND event_id=? AND status='sending'").bind(a,now+86400000,e.device_id,e.event_id).run();console.error('Tuckr push delivery stopped to prevent duplicate retry',e.kind,a,String(err?.message||err))}
}
export default{
 fetch:(req,env)=>api(req,env).catch(e=>json({error:String(e?.message||e)},500)),
 async scheduled(evt,env){
  const now=Date.now();
  // Refill the rolling queue once daily. The every-minute trigger below is
  // reserved for delivery, so it never scans every user's schedule.
  if(evt.cron==='7 0 * * *'){
   const devices=await env.DB.prepare('SELECT id,schedule_json FROM devices').all();
   let inserts=[];
   for(const d of devices.results||[]){
    let schedule;try{schedule=JSON.parse(d.schedule_json||'{}')}catch{continue}
    for(const e of makeEvents(schedule,now)){
     inserts.push(env.DB.prepare("INSERT OR IGNORE INTO events(device_id,event_id,title,body,kind,due_at,status,attempts,next_attempt_at) VALUES(?,?,?,?,?,?,'pending',0,?)").bind(d.id,e.id,e.title,e.body,e.kind,Math.round(e.due),now));
    }
   }
   for(let i=0;i<inserts.length;i+=100)await env.DB.batch(inserts.slice(i,i+100));
   await env.DB.prepare("DELETE FROM events WHERE due_at<?").bind(now-15*MIN).run();
  }
  // This query and delivery claim still run every minute for timely reminders.
  const due=await env.DB.prepare("SELECT device_id,event_id,title,body,kind,attempts FROM events WHERE status='pending' AND due_at<=? AND due_at>? AND next_attempt_at<=? AND attempts<5 ORDER BY due_at LIMIT 100").bind(now,now-15*MIN,now).all();
  for(const e of due.results||[])await tick(env,e);
 }
};