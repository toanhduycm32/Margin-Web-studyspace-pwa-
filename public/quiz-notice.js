self.addEventListener("notificationclick",event=>{
  event.notification.close();
  const url=new URL(event.notification.data?.url||"/",self.location.origin);
  if(url.origin!==self.location.origin||url.pathname!=="/study"||url.searchParams.get("kind")!=="quiz")return;
  event.waitUntil((async()=>{
    const tabs=await self.clients.matchAll({type:"window",includeUncontrolled:true});
    const open=tabs.find(tab=>tab.url===url.href);
    return open?open.focus():self.clients.openWindow(url.href);
  })());
});
