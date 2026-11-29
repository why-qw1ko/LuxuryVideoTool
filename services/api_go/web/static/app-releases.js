const androidReleaseBase='/api/v1/admin/app/android';
const androidReleaseMaxBytes=256*1024*1024;
let adminReleaseData={draft:null,release:null},adminReleaseOperation=null,adminReleaseDirty=false;

function adminReleasesVisible(){
  return adminOpen&&adminCurrentView==='releases'&&session?.user?.role==='admin';
}

function adminReleaseStatus(message,failed=false){
  const status=$('#admin-release-status');
  status.textContent=message;
  status.classList.toggle('failed',failed);
}

function adminReleasePolicyValues(release){
  return {forceUpdate:!!release?.forceUpdate,browserDownload:!!release?.browserDownload,
    browserDownloadUrl:release?.browserDownloadUrl||'',inAppDownloadUrl:release?.inAppDownloadUrl||'',pushDisabled:!!release?.pushDisabled};
}

function readAdminReleasePolicy(){
  return {forceUpdate:$('#admin-release-policy').checked,browserDownload:$('#admin-release-browser').checked,
    browserDownloadUrl:$('#admin-release-browser-url').value.trim(),inAppDownloadUrl:$('#admin-release-in-app-url').value.trim(),pushDisabled:$('#admin-release-push-disabled').checked};
}

function adminReleasePolicyChanged(){
  if(!adminReleaseData.release)return false;
  const saved=adminReleasePolicyValues(adminReleaseData.release),edited=readAdminReleasePolicy();
  return Object.keys(saved).some(key=>saved[key]!==edited[key]);
}

function setAdminReleasePolicyFields(policy){
  $('#admin-release-policy').checked=policy.forceUpdate;
  $('#admin-release-browser').checked=policy.browserDownload;
  $('#admin-release-browser-url').value=policy.browserDownloadUrl;
  $('#admin-release-in-app-url').value=policy.inAppDownloadUrl;
  $('#admin-release-push-disabled').checked=policy.pushDisabled;
}

function validAdminReleaseBrowserURL(value){
  if(!value)return true;
  if(value.length>2048||/[\u0000-\u0020\u007f<>"{}|\\^\u0060]/.test(value)||!/^https?:\/\//i.test(value))return false;
  try{
    const url=new URL(value);
    return !!url.hostname&&!url.username&&!url.password&&(url.protocol==='https:'||url.protocol==='http:');
  }catch{return false}
}

function syncAdminReleaseControls(){
  const busy=!!adminReleaseOperation;
  const published=adminReleaseData.release,forceUpdate=$('#admin-release-policy').checked;
  const policyChanged=adminReleasePolicyChanged(),forceChanged=!!published&&forceUpdate!==!!published.forceUpdate;
  const policy=readAdminReleasePolicy();
  $('#admin-view-releases').setAttribute('aria-busy',String(busy));
  $('#admin-release-refresh').disabled=busy;
  $('#admin-release-apk').disabled=busy;
  $('#admin-release-upload').disabled=busy||!$('#admin-release-apk').files?.length;
  $('#admin-release-draft-fields').disabled=busy||!adminReleaseData.draft;
  $('#admin-release-publish').disabled=busy||!adminReleaseData.draft||adminReleaseDirty||policyChanged;
  $('#admin-release-policy-fields').disabled=busy||!adminReleaseData.release;
  $('#admin-release-policy-save').disabled=busy||!policyChanged;
  $('#admin-release-policy-label').textContent=!published?'尚未发布安卓版本':forceChanged?`${forceUpdate?'开启':'关闭'}强制更新（待保存）`:published.forceUpdate?'当前已开启强制更新':'当前未开启强制更新';
  $('#admin-release-browser-label').textContent=!published?'尚未发布安卓版本':`${policy.browserDownload?'仅浏览器下载':'应用内下载，可转浏览器'}${policy.browserDownload!==!!published.browserDownload?'（待保存）':''}`;
  $('#admin-release-push-label').textContent=!published?'尚未发布安卓版本':`${policy.pushDisabled?'已取消更新推送':'正常推送更新'}${policy.pushDisabled!==!!published.pushDisabled?'（待保存）':''}`;
}

function restoreAdminReleasePolicy(){
  setAdminReleasePolicyFields(adminReleasePolicyValues(adminReleaseData.release));
  syncAdminReleaseControls();
}

function releaseSize(bytes){
  return `${(Number(bytes||0)/1024/1024).toFixed(1)} MB`;
}

function releaseMetadataHTML(release){
  if(!release)return '<p class="meta">暂无版本</p>';
  return `<dl class="release-metadata"><div><dt>版本</dt><dd>${esc(release.versionName)} <span class="meta">（${esc(release.versionCode)}）</span></dd></div><div><dt>包名</dt><dd>${esc(release.packageName)}</dd></div><div><dt>安装包</dt><dd>${esc(releaseSize(release.size))}</dd></div><div><dt>SHA-256</dt><dd class="release-hash">${esc(release.sha256)}</dd></div>${release.publishedAt?`<div><dt>发布时间</dt><dd>${esc(fmtDate(release.publishedAt))}</dd></div>`:''}</dl>`;
}

function renderAdminReleases(data){
  if(!data||!Object.hasOwn(data,'draft')||!Object.hasOwn(data,'release'))throw new Error('版本信息格式不正确，请重新加载');
  adminReleaseData={draft:data.draft,release:data.release};
  adminReleaseDirty=false;
  const draft=data.draft,published=data.release;
  $('#admin-release-published').innerHTML=published?releaseMetadataHTML(published):'<p class="meta">尚未发布安卓版本。</p>';
  $('#admin-release-published-notes').textContent=published?.changelog||'';
  setAdminReleasePolicyFields(adminReleasePolicyValues(published));
  const download=$('#admin-release-download');
  const path=published?.downloadUrl||'';
  const downloadable=/^\/api\/v1\/app\/android\/releases\/[a-zA-Z0-9_-]+\/apk$/.test(path);
  download.classList.toggle('hidden',!downloadable);
  if(downloadable)download.setAttribute('href',path);else download.removeAttribute('href');
  $('#admin-release-draft').innerHTML=draft?releaseMetadataHTML(draft):'<p class="meta">上传 APK 后生成草稿，版本号和包名自动读取。</p>';
  $('#admin-release-changelog').value=draft?.changelog||'';
  syncAdminReleaseControls();
}

function resetAdminReleases(){
  const operation=adminReleaseOperation;
  adminReleaseOperation=null;
  if(operation){clearTimeout(operation.timer);operation.controller.abort();operation.xhr?.abort()}
  adminReleaseData={draft:null,release:null};
  adminReleaseDirty=false;
  $('#admin-release-apk').value='';
  $('#admin-release-progress').value=0;
  show('#admin-release-upload-progress',false);
  renderAdminReleases(adminReleaseData);
  adminReleaseStatus('');
}

async function runAdminReleaseOperation(message,work,upload=false){
  if(!adminReleasesVisible()||adminReleaseOperation)return;
  const operation={epoch:sessionEpoch,controller:new AbortController(),xhr:null,timedOut:false};
  const current=()=>adminReleaseOperation===operation&&operation.epoch===sessionEpoch&&adminReleasesVisible();
  operation.current=current;
  operation.timer=setTimeout(()=>{
    operation.timedOut=true;
    operation.controller.abort();operation.xhr?.abort();
  },upload?600000:30000);
  adminReleaseOperation=operation;
  syncAdminReleaseControls();
  adminReleaseStatus(message);
  try{await work(operation)}catch(error){
    if(current())adminReleaseStatus(operation.timedOut?'请求超时，请重试或重新加载。':error.message||'操作失败，请重试。',true);
  }finally{
    clearTimeout(operation.timer);
    if(adminReleaseOperation===operation){
      adminReleaseOperation=null;
      if(adminReleasesVisible())syncAdminReleaseControls();
    }
  }
}

async function loadAdminReleases(){
  return runAdminReleaseOperation('正在加载版本信息…',async operation=>{
    const data=await api(`${androidReleaseBase}/release`,{cache:'no-store',signal:operation.controller.signal});
    if(!operation.current())return;
    renderAdminReleases(data);
    adminReleaseStatus('版本信息已更新。');
  });
}

function uploadAndroidAPKRequest(file,operation){
  return new Promise((resolve,reject)=>{
    if(!operation.current()){reject(new Error('操作已取消'));return}
    const xhr=new XMLHttpRequest();
    operation.xhr=xhr;
    xhr.open('POST',`${androidReleaseBase}/apk`);
    xhr.timeout=600000;
    if(session?.accessToken)xhr.setRequestHeader('Authorization',`Bearer ${session.accessToken}`);
    xhr.upload.onprogress=event=>{
      if(!operation.current())return;
      if(event.lengthComputable){
        const percent=Math.min(100,Math.round(event.loaded/event.total*100));
        $('#admin-release-progress').value=percent;
        $('#admin-release-progress-text').textContent=percent===100?'上传完成，正在校验 APK…':`正在上传 ${percent}%`;
      }
    };
    xhr.onload=()=>{
      let body;
      try{body=JSON.parse(xhr.responseText)}catch{reject(new Error('服务器未返回有效版本信息'));return}
      resolve({status:xhr.status,body});
    };
    xhr.onerror=()=>reject(new Error('上传失败，请检查网络后重试。'));
    xhr.ontimeout=()=>reject(new Error('上传超时，请重试。'));
    xhr.onabort=()=>reject(new Error('上传已取消。'));
    const form=new FormData();
    form.append('apk',file);
    xhr.send(form);
  });
}

async function uploadAdminRelease(){
  const file=$('#admin-release-apk').files?.[0];
  if(!file||!adminReleasesVisible()||adminReleaseOperation)return;
  if(!/\.apk$/i.test(file.name)||file.size<=0||file.size>androidReleaseMaxBytes){
    adminReleaseStatus('请选择不超过 256 MB 的 APK 文件。',true);return;
  }
  const pendingPolicy=readAdminReleasePolicy(),keepPolicy=adminReleasePolicyChanged(),policyReleaseID=adminReleaseData.release?.id;
  return runAdminReleaseOperation('正在上传 APK…',async operation=>{
    if(adminReleaseData.draft){
      const accepted=await confirmDialog({title:'替换待发布草稿',message:'上传新 APK 将替换当前草稿及其更新说明。确认继续？',confirmText:'上传并替换',danger:false});
      if(!accepted||!operation.current()){if(operation.current())adminReleaseStatus('已取消上传。');return}
    }
    show('#admin-release-upload-progress',true);
    $('#admin-release-progress').value=0;
    $('#admin-release-progress-text').textContent='正在上传 0%';
    let response=await uploadAndroidAPKRequest(file,operation);
    if(!operation.current())return;
    if(response.status===401){
      if(!await refreshSession()||!operation.current())return;
      response=await uploadAndroidAPKRequest(file,operation);
    }
    if(!operation.current())return;
    if(response.status<200||response.status>=300)throw new Error(response.body.error?.message||`上传失败 (${response.status})`);
    renderAdminReleases(response.body);
    const restoredPolicy=keepPolicy&&response.body.release?.id===policyReleaseID;
    if(restoredPolicy){setAdminReleasePolicyFields(pendingPolicy);syncAdminReleaseControls()}
    $('#admin-release-apk').value='';
    $('#admin-release-progress').value=100;
    $('#admin-release-progress-text').textContent='APK 校验完成';
    adminReleaseStatus(restoredPolicy?'APK 已上传，请保存更新日志和当前策略后发布。':'APK 已上传，填写更新日志后发布。');
  },true);
}

async function saveAdminReleaseDraft(){
  const draft=adminReleaseData.draft;
  if(!draft||!adminReleaseDirty)return;
  const notes=$('#admin-release-changelog').value;
  if(notes.length>10000){adminReleaseStatus('更新说明不能超过 10000 个字符。',true);return}
  const pendingPolicy=readAdminReleasePolicy(),keepPolicy=adminReleasePolicyChanged(),policyReleaseID=adminReleaseData.release?.id;
  const body={draftId:draft.id,versionCode:draft.versionCode,versionName:draft.versionName,changelog:notes};
  return runAdminReleaseOperation('正在保存草稿…',async operation=>{
    const data=await api(`${androidReleaseBase}/release`,{method:'PUT',body:JSON.stringify(body),signal:operation.controller.signal});
    if(!operation.current())return;
    renderAdminReleases(data);
    const restoredPolicy=keepPolicy&&data.release?.id===policyReleaseID;
    if(restoredPolicy){setAdminReleasePolicyFields(pendingPolicy);syncAdminReleaseControls()}
    adminReleaseStatus(restoredPolicy?'草稿已保存，请先保存当前更新策略再发布。':'草稿已保存，可以发布。');
  });
}

async function publishAdminRelease(){
  const draft=adminReleaseData.draft;
  if(!draft||adminReleaseDirty)return;
  if(adminReleasePolicyChanged()){adminReleaseStatus('请先保存当前更新策略再发布。',true);return}
  const policy=adminReleasePolicyValues(adminReleaseData.release);
  const expected={draft:{...draft},release:adminReleaseData.release?{...adminReleaseData.release}:null};
  const fields=document.createElement('div');
  fields.className='release-publish-confirmation';
  const policyRows=[['版本',`${draft.versionName}（${draft.versionCode}）`],['安装包',releaseSize(draft.size)],
    ['强制更新',policy.forceUpdate?(policy.pushDisabled?'开启，取消推送期间不生效':'开启，仅约束低版本客户端'):'关闭，允许取消更新'],
    ['下载方式',policy.browserDownload?'仅浏览器下载':'应用内下载，可转浏览器'],
    ['更新推送',policy.pushDisabled?'已取消，自动检查不弹窗':'开启，客户端下次检查时提示'],
    ['应用内直链',policy.inAppDownloadUrl||'使用本次上传的 APK'],['浏览器链接',policy.browserDownloadUrl||'使用本次上传的 APK']];
  fields.innerHTML=`<dl class="release-metadata">${policyRows.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl><h4>本次更新内容</h4><div class="release-notes">${esc(draft.changelog||'暂无更新日志')}</div>${policy.inAppDownloadUrl||policy.browserDownloadUrl?'<p class="meta">请确认自定义下载链接提供的是本次发布的安装包。</p>':''}`;
  return runAdminReleaseOperation('等待确认发布…',async operation=>{
    clearTimeout(operation.timer);
    const accepted=await confirmDialog({title:'发布安卓版本',message:'确认发布以下已保存内容？发布会沿用下列线上更新策略，并保存完整发布记录；客户端下次检查时获取。',fields,confirmText:'确认发布',danger:policy.forceUpdate&&!policy.pushDisabled});
    if(!accepted||!operation.current()){
      if(operation.current())adminReleaseStatus('已取消发布。');return;
    }
    operation.timer=setTimeout(()=>{operation.timedOut=true;operation.controller.abort()},30000);
    adminReleaseStatus('正在发布版本…');
    const data=await api(`${androidReleaseBase}/publish`,{method:'POST',body:JSON.stringify({draftId:draft.id,expected}),signal:operation.controller.signal});
    if(!operation.current())return;
    renderAdminReleases(data);
    adminReleaseStatus('安卓版本已发布，记录已归档。');
  });
}

async function saveAdminReleasePolicy(){
  const release=adminReleaseData.release,policy=readAdminReleasePolicy();
  if(!release||!adminReleasePolicyChanged())return;
  for(const [label,value] of [['应用内下载直链',policy.inAppDownloadUrl],['浏览器下载链接',policy.browserDownloadUrl]]){
    if(!validAdminReleaseBrowserURL(value)){adminReleaseStatus(`${label}须为不超过 2048 个字符的有效 HTTP(S) 下载链接，链接中不能包含账号、密码或空白字符。`,true);return}
  }
  return runAdminReleaseOperation('正在更新发布策略…',async operation=>{
    try{
      if(policy.forceUpdate&&!policy.pushDisabled&&(!release.forceUpdate||release.pushDisabled)){
        const accepted=await confirmDialog({title:'开启强制更新',message:`开启后，用户须更新至 ${release.versionName} 才能继续使用。`,confirmText:'开启',danger:true});
        if(!accepted||!operation.current()){
          if(operation.current()){restoreAdminReleasePolicy();adminReleaseStatus('已取消修改发布策略。')}return;
        }
      }
      const data=await api(`${androidReleaseBase}/policy`,{method:'PUT',body:JSON.stringify({releaseId:release.id,...policy}),signal:operation.controller.signal});
      if(!operation.current())return;
      // 修改现行策略时保留尚未保存的草稿编辑。
      const dirty=adminReleaseDirty,draftId=adminReleaseData.draft?.id,notes=$('#admin-release-changelog').value;
      renderAdminReleases(data);
      if(dirty&&data.draft?.id===draftId){adminReleaseDirty=true;$('#admin-release-changelog').value=notes}
      adminReleaseStatus(data.release?.pushDisabled?'当前更新策略已保存，已取消更新推送。':'当前更新策略已保存，客户端下次检查时生效。');
    }catch(error){
      if(operation.current())restoreAdminReleasePolicy();
      throw error;
    }
  });
}

function bindAdminReleases(){
  $('#admin-release-refresh').addEventListener('click',async()=>{
    if(adminReleaseOperation||!adminReleasesVisible())return;
    const epoch=sessionEpoch;
    if((adminReleaseDirty||adminReleasePolicyChanged())&&!(await confirmDialog({title:'重新加载版本信息',message:'重新加载会放弃尚未保存的更新说明和更新策略。',confirmText:'重新加载',danger:false})))return;
    if(epoch===sessionEpoch&&adminReleasesVisible())void loadAdminReleases();
  });
  $('#admin-release-apk').addEventListener('change',syncAdminReleaseControls);
  $('#admin-release-upload-form').addEventListener('submit',event=>{event.preventDefault();void uploadAdminRelease()});
  $('#admin-release-draft-form').addEventListener('submit',event=>{event.preventDefault();void saveAdminReleaseDraft()});
  $('#admin-release-publish').addEventListener('click',()=>void publishAdminRelease());
  $('#admin-release-policy-form').addEventListener('submit',event=>{event.preventDefault();void saveAdminReleasePolicy()});
  for(const selector of ['#admin-release-policy','#admin-release-browser','#admin-release-push-disabled'])$(selector).addEventListener('change',syncAdminReleaseControls);
  for(const selector of ['#admin-release-browser-url','#admin-release-in-app-url'])$(selector).addEventListener('input',syncAdminReleaseControls);
  const edit=()=>{
    if(!adminReleaseData.draft||adminReleaseOperation)return;
    adminReleaseDirty=true;
    syncAdminReleaseControls();
    adminReleaseStatus('草稿有未保存的修改，请先保存再发布。');
  };
  $('#admin-release-changelog').addEventListener('input',edit);
}
