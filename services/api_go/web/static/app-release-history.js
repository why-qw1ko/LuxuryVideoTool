let adminReleaseHistoryData={items:[],total:0,page:1,pageSize:20};
let adminReleaseHistoryRequest=null,adminReleaseHistoryLoaded=false,adminReleaseHistorySelected=null;
let adminReleaseHistoryRetry={page:1,pageSize:20};
let adminReleaseHistoryView='list';

function adminReleaseHistoryVisible(){
  return adminOpen&&adminCurrentView==='release-history'&&session?.user?.role==='admin';
}

function adminReleaseHistoryStatus(message,failed=false){
  const node=$('#admin-release-history-status');
  node.textContent=message;
  node.classList.toggle('failed',failed);
}

function adminReleaseHistoryAPK(release){
  const path=release?.downloadUrl;
  return typeof path==='string'&&/^\/api\/v1\/app\/android\/releases\/[a-zA-Z0-9_-]+\/apk$/.test(path)?path:'';
}

function syncAdminReleaseHistoryControls(){
  const busy=!!adminReleaseHistoryRequest;
  $('#admin-view-release-history').setAttribute('aria-busy',String(busy));
  $('#admin-release-history-list').setAttribute('aria-busy',String(busy));
  $('#admin-release-history-refresh').disabled=busy;
  $('#admin-release-history-retry').disabled=busy;
  $('#admin-release-history-pager').inert=busy;
  for(const view of ['list','timeline']){
    const button=$(`#admin-release-history-view-${view}`);
    button.disabled=busy;
    button.setAttribute('aria-pressed',String(adminReleaseHistoryView===view));
    button.classList.toggle('is-active',adminReleaseHistoryView===view);
  }
  for(const button of document.querySelectorAll('[data-release-history-detail],[data-release-history-delete]'))button.disabled=busy;
}

function resetAdminReleaseHistory(){
  const request=adminReleaseHistoryRequest;
  adminReleaseHistoryRequest=null;
  if(request){clearTimeout(request.timer);request.controller.abort()}
  adminReleaseHistoryData={items:[],total:0,page:1,pageSize:20};
  adminReleaseHistoryRetry={page:1,pageSize:20};
  adminReleaseHistoryLoaded=false;
  adminReleaseHistorySelected=null;
  adminReleaseHistoryView='list';
  $('#admin-release-history-list').replaceChildren();
  $('#admin-release-history-list').classList.remove('is-timeline');
  $('#admin-release-history-detail').replaceChildren();
  $('#admin-release-history-pager').replaceChildren();
  delete $('#admin-release-history-pager').dataset.pagerRender;
  show('#admin-release-history-scroll',true);
  show('#admin-release-history-pager',true);
  show('#admin-release-history-detail',false);
  show('#admin-release-history-retry',false);
  adminReleaseHistoryStatus('');
  syncAdminReleaseHistoryControls();
}

function renderAdminReleaseHistory(){
  const {items,total,page,pageSize}=adminReleaseHistoryData;
  const timeline=adminReleaseHistoryView==='timeline';
  const cards=items.map(({id,release})=>{
    const apk=adminReleaseHistoryAPK(release);
    return `<${timeline?'li':'article'} class="release-history-card${timeline?' release-history-event':''}">
      ${timeline?`<time class="release-history-event-time" datetime="${esc(release.publishedAt)}">${esc(fmtDate(release.publishedAt))}</time>`:''}
      <div class="release-history-card-head"><h3>${esc(release.versionName)} <span class="meta">(${esc(release.versionCode)})</span></h3><span class="badge badge-muted">Android</span></div>
      <div class="release-history-meta"><span>${esc(releaseSize(release.size))}</span>${timeline?'':`<span>${esc(fmtDate(release.publishedAt))}</span>`}</div>
      <p class="${timeline?'release-notes release-history-timeline-notes':'release-history-summary'}">${esc(release.changelog||'暂无更新日志')}</p>
      <div class="release-history-actions"><button class="ghost" type="button" data-release-history-detail="${id}" aria-label="查看 ${esc(release.versionName)} 的发布详情">查看详情</button>${apk?`<a class="ghost" href="${esc(apk)}" download>${icon('download',14)} 下载 APK</a>`:''}<button class="ghost release-history-delete" type="button" data-release-history-delete="${id}" aria-label="删除 ${esc(release.versionName)} 的这条发布记录">删除记录</button></div>
    </${timeline?'li':'article'}>`;
  }).join('');
  $('#admin-release-history-list').classList.toggle('is-timeline',timeline);
  $('#admin-release-history-list').innerHTML=items.length?(timeline?`<ol class="release-history-timeline" aria-label="版本发布时间轴">${cards}</ol>`:cards):`<div class="release-history-empty">${icon('archive',36)}<h3>暂无发布记录</h3><p>发布安卓版本后，记录将显示在这里。</p></div>`;
  adminReleaseHistoryStatus(`共 ${total} 条发布记录`);
  renderPager($('#admin-release-history-pager'),page,Math.max(1,Math.ceil(total/pageSize)),next=>{
    if(!adminReleaseHistoryRequest)void loadAdminReleaseHistory(next,pageSize);
  },{label:'版本历史分页',pageSize,onPageSizeChange:size=>{
    if(!adminReleaseHistoryRequest)void loadAdminReleaseHistory(1,size);
  }});
  syncAdminReleaseHistoryControls();
}

function setAdminReleaseHistoryView(view){
  if(!adminReleaseHistoryVisible()||adminReleaseHistoryRequest||!['list','timeline'].includes(view))return;
  adminReleaseHistoryView=view;
  adminReleaseHistorySelected=null;
  show('#admin-release-history-detail',false);
  show('#admin-release-history-scroll',true);
  show('#admin-release-history-pager',true);
  renderAdminReleaseHistory();
  $('#admin-release-history-scroll').scrollTop=0;
}

async function loadAdminReleaseHistory(page=adminReleaseHistoryData.page,pageSize=adminReleaseHistoryData.pageSize){
  if(!adminReleaseHistoryVisible()||adminReleaseHistoryRequest)return;
  const request={epoch:sessionEpoch,controller:new AbortController(),timedOut:false};
  const current=()=>adminReleaseHistoryRequest===request&&request.epoch===sessionEpoch&&adminReleaseHistoryVisible();
  request.timer=setTimeout(()=>{request.timedOut=true;request.controller.abort()},30000);
  adminReleaseHistoryRequest=request;
  adminReleaseHistoryRetry={page,pageSize};
  adminReleaseHistorySelected=null;
  show('#admin-release-history-scroll',true);
  show('#admin-release-history-pager',true);
  show('#admin-release-history-detail',false);
  show('#admin-release-history-retry',false);
  if(!adminReleaseHistoryLoaded)$('#admin-release-history-list').innerHTML=skeletonRows(3);
  adminReleaseHistoryStatus('正在加载发布记录…');
  syncAdminReleaseHistoryControls();
  try{
    const data=await api(`${androidReleaseBase}/history?page=${page}&pageSize=${pageSize}`,{cache:'no-store',signal:request.controller.signal});
    if(!current())return;
    if(!Array.isArray(data.items)||!Number.isSafeInteger(data.total)||data.total<0||data.page!==page||data.pageSize!==pageSize||
      !data.items.every(item=>Number.isSafeInteger(item.id)&&item.id>0&&item.release&&typeof item.release.versionName==='string'&&typeof item.release.id==='string')){
      throw new Error('发布记录格式不正确，请重试。');
    }
    adminReleaseHistoryData={items:data.items,total:data.total,page:data.page,pageSize:data.pageSize};
    adminReleaseHistoryLoaded=true;
    renderAdminReleaseHistory();
    $('#admin-release-history-scroll').scrollTop=0;
  }catch(error){
    if(!current())return;
    if(!adminReleaseHistoryLoaded)$('#admin-release-history-list').innerHTML=`<div class="release-history-empty">${icon('alert-circle',32)}<h3>暂时无法加载</h3><p>请重试获取发布记录。</p></div>`;
    adminReleaseHistoryStatus(request.timedOut?'加载超时，请重试。':error.message||'加载失败，请重试。',true);
    show('#admin-release-history-retry',true);
  }finally{
    clearTimeout(request.timer);
    if(adminReleaseHistoryRequest===request){adminReleaseHistoryRequest=null;syncAdminReleaseHistoryControls()}
  }
}

function showAdminReleaseHistoryDetail(id){
  if(!adminReleaseHistoryVisible()||adminReleaseHistoryRequest)return;
  const entry=adminReleaseHistoryData.items.find(item=>item.id===id);
  if(!entry)return;
  const release=entry.release,apk=adminReleaseHistoryAPK(release);
  const mode=release.browserDownload?'浏览器下载':'应用内下载';
  const policyRows=[['强制更新',release.forceUpdate?'开启':'关闭'],['下载方式',mode],['更新推送',release.pushDisabled?'已取消':'正常推送'],
    ['应用内下载直链',release.inAppDownloadUrl||'使用上传的 APK'],['浏览器下载链接',release.browserDownloadUrl||'使用上传的 APK']];
  adminReleaseHistorySelected=id;
  $('#admin-release-history-detail').innerHTML=`<div class="release-history-detail-head"><button class="ghost" type="button" data-release-history-back>${icon('arrow-left',16)} 返回列表</button><div class="release-history-actions-inline">${apk?`<a class="ghost" href="${esc(apk)}" download>${icon('download',14)} 下载 APK</a>`:''}<button class="ghost release-history-delete" type="button" data-release-history-delete="${id}">删除记录</button></div></div>
    <div class="release-history-detail-grid">
      <section class="release-card"><h3 id="admin-release-history-detail-heading" tabindex="-1">${esc(release.versionName)} · 发布详情</h3>${releaseMetadataHTML(release)}<h4>更新日志</h4><div class="release-notes release-history-full-notes">${esc(release.changelog||'暂无更新日志')}</div></section>
      <section class="release-card"><h3>发布时策略</h3><dl class="release-metadata release-history-policy">${policyRows.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></section>
    </div>`;
  show('#admin-release-history-scroll',false);
  show('#admin-release-history-pager',false);
  show('#admin-release-history-detail',true);
  show('#admin-release-history-retry',false);
  adminReleaseHistoryStatus(`发布于 ${fmtDate(release.publishedAt)}`);
  $('#admin-release-history-detail-heading').focus({preventScroll:true});
}

function closeAdminReleaseHistoryDetail(){
  if(!adminReleaseHistoryVisible()||adminReleaseHistoryRequest)return;
  const id=adminReleaseHistorySelected;
  adminReleaseHistorySelected=null;
  show('#admin-release-history-detail',false);
  show('#admin-release-history-scroll',true);
  show('#admin-release-history-pager',true);
  adminReleaseHistoryStatus(`共 ${adminReleaseHistoryData.total} 条发布记录`);
  $('#admin-release-history-list').querySelector(`[data-release-history-detail="${id}"]`)?.focus({preventScroll:true});
}

async function deleteAdminReleaseHistory(id){
  if(!adminReleaseHistoryVisible()||adminReleaseHistoryRequest)return;
  const entry=adminReleaseHistoryData.items.find(item=>item.id===id);
  if(!entry)return;
  const request={epoch:sessionEpoch,controller:new AbortController(),timedOut:false};
  const current=()=>adminReleaseHistoryRequest===request&&request.epoch===sessionEpoch&&adminReleaseHistoryVisible();
  adminReleaseHistoryRequest=request;
  syncAdminReleaseHistoryControls();
  let reload=null;
  try{
    const accepted=await confirmDialog({title:'删除发布记录',message:`确认删除 ${entry.release.versionName}（${entry.release.versionCode}）在 ${fmtDate(entry.release.publishedAt)} 的这条发布记录及其归档更新内容？此操作不可撤销。仅删除记录，APK 文件仍保留，不释放安装包空间；当前线上版本、草稿和其他历史记录不受影响。`,confirmText:'删除记录',danger:true});
    if(!accepted||!current())return;
    request.timer=setTimeout(()=>{request.timedOut=true;request.controller.abort()},30000);
    adminReleaseHistoryStatus('正在删除发布记录…');
    await api(`${androidReleaseBase}/history/${id}`,{method:'DELETE',signal:request.controller.signal});
    if(!current())return;
    const {total,page,pageSize}=adminReleaseHistoryData;
    const nextTotal=Math.max(0,total-1),nextPage=Math.min(page,Math.max(1,Math.ceil(nextTotal/pageSize)));
    adminReleaseHistoryData={...adminReleaseHistoryData,items:adminReleaseHistoryData.items.filter(item=>item.id!==id),total:nextTotal,page:nextPage};
    adminReleaseHistorySelected=null;
    show('#admin-release-history-detail',false);
    show('#admin-release-history-scroll',true);
    show('#admin-release-history-pager',true);
    renderAdminReleaseHistory();
    reload={page:nextPage,pageSize};
  }catch(error){
    if(current())adminReleaseHistoryStatus(request.timedOut?'删除请求超时，请刷新核对记录是否已删除。':error.message||'删除失败，请重试。',true);
  }finally{
    clearTimeout(request.timer);
    if(adminReleaseHistoryRequest===request){adminReleaseHistoryRequest=null;syncAdminReleaseHistoryControls()}
  }
  if(reload&&request.epoch===sessionEpoch&&adminReleaseHistoryVisible()){
    await loadAdminReleaseHistory(reload.page,reload.pageSize);
    if(request.epoch===sessionEpoch&&adminReleaseHistoryVisible()&&!adminReleaseHistoryRequest&&$('#admin-release-history-retry').classList.contains('hidden'))adminReleaseHistoryStatus(`发布记录已删除，APK 已保留。共 ${adminReleaseHistoryData.total} 条发布记录`);
  }
}

function bindAdminReleaseHistory(){
  for(const view of ['list','timeline'])$(`#admin-release-history-view-${view}`).addEventListener('click',()=>setAdminReleaseHistoryView(view));
  $('#admin-release-history-refresh').addEventListener('click',()=>void loadAdminReleaseHistory());
  $('#admin-release-history-retry').addEventListener('click',()=>void loadAdminReleaseHistory(adminReleaseHistoryRetry.page,adminReleaseHistoryRetry.pageSize));
  $('#admin-release-history-list').addEventListener('click',event=>{
    const remove=event.target.closest('button[data-release-history-delete]');
    if(remove){void deleteAdminReleaseHistory(Number(remove.dataset.releaseHistoryDelete));return}
    const button=event.target.closest('button[data-release-history-detail]');
    if(button)showAdminReleaseHistoryDetail(Number(button.dataset.releaseHistoryDetail));
  });
  $('#admin-release-history-detail').addEventListener('click',event=>{
    const remove=event.target.closest('button[data-release-history-delete]');
    if(remove){void deleteAdminReleaseHistory(Number(remove.dataset.releaseHistoryDelete));return}
    if(event.target.closest('[data-release-history-back]'))closeAdminReleaseHistoryDetail();
  });
}
