/* Tuckr service worker: receives push reminders (even when the app is closed) and opens the app when tapped */
self.addEventListener('install',()=>self.skipWaiting());
const ART_CACHE='tuckr-art-v4';
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  const keys=await caches.keys();
  await Promise.all(keys.filter(k=>k.startsWith('tuckr-art-')&&k!==ART_CACHE).map(k=>caches.delete(k)));
  await self.clients.claim();
})()));
const asset=p=>new URL(p,self.registration.scope).href;
self.addEventListener('push',e=>{
  let d={};
  try{d=e.data.json()}catch(_){d={title:'Tuckr',body:e.data?e.data.text():''}}
  const kind=d.kind||'';
  const strong=kind==='bed'||kind==='late';
  const opts={body:d.body||'',icon:asset('apple-touch-icon.png'),badge:asset('favicon.png'),image:asset('art/tiggy-wave.png'),
    tag:d.tag||'tuckr-'+kind,renotify:true,requireInteraction:strong,vibrate:strong?[300,100,300,100,300]:[150,80,150],
    data:{kind,title:d.title,body:d.body}};
  e.waitUntil((async()=>{
    await self.registration.showNotification(d.title||'Tuckr',opts);
    try{if(self.navigator&&self.navigator.setAppBadge)await self.navigator.setAppBadge(1)}catch(_){}
    const cl=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    cl.forEach(c=>c.postMessage({type:'tuckr-push',kind,title:d.title,body:d.body}));
  })());
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const dt=e.notification.data||{};
  e.waitUntil((async()=>{
    const all=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const c of all){if('focus' in c){await c.focus();c.postMessage({type:'tuckr-open',kind:dt.kind,title:dt.title,body:dt.body});return}}
    const q=new URLSearchParams({open:dt.kind||'',t:dt.title||'',b:dt.body||''});
    await self.clients.openWindow('./?'+q);
  })());
});

// Cache character art after first load so it appears instantly next time.
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin||!/\/art\//.test(u.pathname))return;
  e.respondWith(caches.open(ART_CACHE).then(async c=>{
    const hit=await c.match(e.request);if(hit)return hit;
    const r=await fetch(e.request);if(r&&r.ok)c.put(e.request,r.clone());return r;
  }));
});
