/* Tuckr service worker: lets reminders show on Android/desktop and opens the app when tapped */
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const kind=(e.notification.data&&e.notification.data.kind)||'';
  e.waitUntil((async()=>{
    const all=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const c of all){ if('focus' in c){ await c.focus(); c.postMessage({type:'tuckr-open',kind}); return; } }
    await self.clients.openWindow('./?open='+encodeURIComponent(kind));
  })());
});
