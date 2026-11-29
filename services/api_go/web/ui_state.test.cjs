const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'static/app.js'), 'utf8');
function section(start, end) {
  const first = source.indexOf(start), last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `Missing source section: ${start}`);
  return source.slice(first, last);
}
const listCode = section('async function loadJobs(', '// 通用分页条');
const adminListCode = section('const adminJobsSelected=', 'function adminJobOps(') +
  section('function syncAdminJobDetailActions(', 'function sendAdminJobOperation(');
const adminJobActionsCode = section("$('#admin-view-jobs').addEventListener", 'async function viewAdminJob(') +
  section('function sendAdminJobOperation(', '/* ---------- 管理后台：用户管理 ---------- */');
const usersCode = section('async function loadAdminUsers(){', 'function renderAdminUsers(');
const adminUserManagementCode = section('/* ---------- 管理后台：用户管理 ---------- */', '/* ---------- 渲染 ---------- */');
const captureCode = section('const adminUsagePermissionFields=', '/* ---------- 任务列表 ---------- */');
const providerCode = section('const asrProviderNames=', '/* ---------- 管理后台：使用设置 ---------- */');
const overviewCode = section('let adminStatsPending=null;', 'function chartColors(');
const allCapturePermissions = {allowInfo: true, allowDownload: true, allowTranscribe: true};
const selectionCode = section('function selectJob(', "$('#new-task-btn').addEventListener");
const sidebarCode = section('let sidebarLastFocus=null;', "$('#sidebar-toggle').innerHTML");
const pollCode = section('const ACTIVE_POLL_MS=', '/* ---------- 登录 / 退出 / 连接 ---------- */');
const adminNavigationCode = section('function openAdminConsole(', 'const ACTIVE_POLL_MS=');

function harness(code = listCode) {
  const nodes = new Map(), requests = [], rendered = [], notices = [], details = [];
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: '', checked: false, disabled: false, children: [], attributes: {}, listeners: {}, dataset: {},
      classList: {toggle() {}, add() {}, remove() {}, contains() { return false; }},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      setAttribute(name, value) { this.attributes[name] = value; },
      getAttribute(name) { return this.attributes[name]; },
      addEventListener(name, callback) { this.listeners[name] = callback; },
      focus() { this.focused = true; },
      reset() { this.resetCount = (this.resetCount || 0) + 1; },
      replaceChildren() { this.innerHTML = ''; },
      scrollIntoView() {},
    });
    return nodes.get(selector);
  }
  const context = vm.createContext({
    session: {user: {id: 'owner'}}, sessionEpoch: 1, poll: null,
    jobsPending: null, jobDetailPending: null, adminJobsPending: null, adminDetailPending: null,
    jobsLoadId: 0, jobDetailLoadId: 0, adminJobsLoadId: 0, adminUsersLoadId: 0,
    pollRequestedAt: {}, adminStatsHaveActive: false,
    jobsPage: 1, jobsPageSize: 20, jobsTotal: 0, jobsCache: [],
    adminJobsPage: 1, adminJobsPageSize: 20, adminJobsTotal: 0, adminJobsCache: [],
    adminUsers: [], lastAdminJobsSig: '', adminDetailLoadId: 0, adminDetailSig: '', adminMode: false,
    selectedId: null, currentJob: null, currentView: 'new', detailSig: '',
    taskMusic: {jobId: null}, adminOpen: false, videoPreviewURLs: new Map(), videoPreviewFailure: null,
    AbortController, URL, URLSearchParams, setTimeout, clearTimeout, $: node, innerWidth: 900, innerHeight: 640,
    archiveConfirmations: {clear() {}}, confirmDialog: async () => true,
    window: {addEventListener() {}},
    document: {
      hidden: false, listeners: {},
      querySelectorAll() { return []; },
      addEventListener(name, callback) { this.listeners[name] = callback; },
    },
    matchMedia() { return {matches: false}; },
    api(url, options) {
      return new Promise((resolve, reject) => requests.push({url, options, resolve, reject}));
    },
    renderList(jobs) { context.jobsCache = jobs; rendered.push(jobs); },
    renderAdminJobs(jobs) { rendered.push(jobs); },
    renderAdminUsers(users) { rendered.push(users); },
    renderPager() {}, skeletonRows() { return ''; },
    jobSignature(job) { return JSON.stringify(job); },
    jobIsActive(status) { return !['completed','failed','cancelled'].includes(status); },
    jobListSignature(job) { return JSON.stringify(job); },
    jobMediaExpiry(job) { return job?.mediaExpiresAt || null; },
    jobExpired() { return false; },
    jobHasExpiredPreview() { return false; },
    esc(value) { return String(value); },
    toast(message, type) { notices.push({message, type}); },
    enter(value) { context.sessionEpoch++; context.session = value; },
    showView(name) { context.currentView = name; },
    renderDetail() { if (context.currentJob) details.push(context.currentJob); },
    show() {}, stopTaskMusic() {}, syncDetailMedia() {}, setSidebar() {}, closePreview() {}, resetCDKView() {}, resetCapturePermissions() {}, resetProviderSettings() {},
    bindAdminApiCatalog() {}, resetAdminApiCatalog() {}, closeAdminUserSessions() {}, closeAdminUserMenu() {}, dismissActionDialog: null,
    asrProviderNames: {siliconflow: '硅基流动', aliyun: '阿里云', deepseek: 'DeepSeek'},
    refreshDailyUsage() {}, uuidv4() { return 'idempotency-key'; },
  });
  vm.runInContext(code, context);
  return {context, node, requests, rendered, notices, details};
}

function job(id) { return {id, status: 'queued', progress: 0}; }
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };

test('旧会话的续期结果不会覆盖新账号，也不会使用新账号重试旧请求', async () => {
  const h = harness(section('let refreshing=null;', '/* ---------- Toast'));
  const requests = [];
  h.context.session.accessToken = 'old';
  h.context.save = value => { h.context.session = value; };
  h.context.fetch = (url, options) => new Promise(resolve => requests.push({url, options, resolve}));
  const mutation = h.context.api('/api/v1/admin/cdks', {method: 'POST'});
  assert.equal(requests[0].options.headers.Authorization, 'Bearer old');
  requests[0].resolve({status: 401, json: async () => ({error: {code: 'AUTH_TOKEN_EXPIRED'}})});
  await new Promise(setImmediate);
  assert.equal(requests[1].url, '/api/v1/auth/refresh');
  const next = {accessToken: 'new', user: {id: 'new'}};
  h.context.enter(next);
  requests[1].resolve({ok: true, json: async () => ({accessToken: 'rotated-old'})});
  await assert.rejects(mutation, /登录已过期/);
  assert.equal(h.context.session, next);
  assert.equal(requests.length, 2);
});

test('续期发现会话失效或 Cookie 已切换账号时，不重试原账号请求', async () => {
  for(const replacement of [null,{accessToken:'different',user:{id:'another-account'}}]){
    const h=harness(section('let refreshing=null;', '/* ---------- Toast'));
    const urls=[];
    h.context.fetch=async url=>{
      urls.push(url);
      if(url==='/api/v1/auth/refresh')return {ok:!!replacement,json:async()=>replacement};
      return {status:401,json:async()=>({error:{code:'AUTH_TOKEN_EXPIRED'}})};
    };
    await assert.rejects(h.context.api('/api/v1/admin/cdks',{method:'POST'}),/登录已过期/);
    assert.equal(h.context.session,replacement);
    assert.deepEqual(urls,['/api/v1/admin/cdks','/api/v1/auth/refresh']);
  }
});

test('前台只请求列表摘要，点击后单独取详情并忽略以前的任务响应', async () => {
  const h = harness(selectionCode + listCode);
  const list = h.context.loadJobs();
  assert.equal(new URLSearchParams(h.requests[0].url.split('?')[1]).get('view'), 'summary');
  h.requests[0].resolve({jobs: [job('first'), job('second')], total: 2});
  await list;
  assert.equal(h.details.length, 0);
  h.context.selectJob('first');
  h.context.selectJob('second');
  assert.deepEqual(h.requests.slice(1).map(request => request.url), ['/api/v1/jobs/first', '/api/v1/jobs/second']);
  const detail = {...job('second'), result: {files: [{id: 'media'}]}};
  h.requests[2].resolve({job: detail});
  h.requests[1].resolve({job: job('first')});
  await tick();
  assert.deepEqual(h.details, [detail]);
});

test('活跃任务五秒刷新，结态降频，标签隐藏暂停且返回立即同步', async () => {
  const h = harness(pollCode + listCode);
  let now = 60_000, interval = null;
  h.context.Date = {now: () => now};
  h.context.clearInterval = () => { interval = null; };
  h.context.setInterval = (callback, ms) => { assert.equal(ms, 5000); interval = callback; return 1; };
  const initial = h.context.loadJobs();
  h.requests[0].resolve({jobs: [job('active')], total: 1});
  await initial;
  h.context.startJobPolling();
  now += 5000;
  interval();
  assert.equal(h.requests.length, 2);
  h.requests[1].resolve({jobs: [{...job('active'), status: 'completed'}], total: 1});
  await tick();
  now += 5000;
  interval();
  assert.equal(h.requests.length, 2);
  now += 25_000;
  interval();
  assert.equal(h.requests.length, 3);
  h.requests[2].resolve({jobs: [], total: 0});
  await tick();
  h.context.document.hidden = true;
  h.context.document.listeners.visibilitychange();
  assert.equal(interval, null);
  h.context.pollVisibleJobs(true);
  assert.equal(h.requests.length, 3);
  h.context.document.hidden = false;
  h.context.document.listeners.visibilitychange();
  assert.equal(typeof interval, 'function');
  assert.equal(h.requests.length, 4);
  h.requests[3].resolve({jobs: [], total: 0});
  await tick();
});

test('当前页结态详情只在摘要变化或签名过期时自动重新读取', async () => {
  const h = harness(pollCode + listCode + section('function previewExpiry(', '// 微信内置浏览器'));
  const summary = {...job('selected'), status: 'completed', updatedAt: 'original'};
  h.context.selectedId = summary.id;
  h.context.currentJob = {...summary, result: {files: [{previewUrl: 'media?expires=180'}]}};
  h.context.jobsCache = [summary];
  let now = 60_000;
  h.context.Date = {now: () => now};
  h.context.pollVisibleJobs();
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve({jobs: [summary], total: 1});
  await tick();
  assert.equal(h.requests.length, 1);

  now += 30_000;
  h.context.pollVisibleJobs();
  const changed = {...summary, updatedAt: 'changed'};
  h.requests[1].resolve({jobs: [changed], total: 1});
  await tick();
  assert.equal(h.requests[2].url, '/api/v1/jobs/selected');
  h.requests[2].resolve({job: {...h.context.currentJob, updatedAt: changed.updatedAt}});
  await tick();

  now = 180_000;
  h.context.detailSig = 'old rendered media';
  h.context.pollVisibleJobs();
  assert.equal(h.requests[4].url, '/api/v1/jobs/selected');
  h.requests[3].resolve({jobs: [changed], total: 1});
  h.requests[4].resolve({job: {...changed, result: {files: [{previewUrl: 'media?expires=360'}]}}});
  await tick();
  assert.equal(h.context.detailSig, '');
});

test('前台筛选请求乱序返回时，旧结果不会覆盖新筛选', async () => {
  const h = harness();
  const first = h.context.loadJobs();
  h.node('#query').value = '新的关键词';
  h.node('#status').value = 'completed';
  const second = h.context.loadJobs();
  h.requests[1].resolve({jobs: [job('new')], total: 1});
  await second;
  h.requests[0].resolve({jobs: [job('old')], total: 10});
  await first;
  assert.equal(h.rendered.length, 1);
  assert.equal(h.rendered[0][0].id, 'new');
  assert.equal(h.context.jobsTotal, 1);
});

test('退出或切换账号后，未完成的列表请求不会恢复旧界面', async () => {
  const h = harness();
  const pending = h.context.loadJobs();
  h.context.enter(null);
  h.requests[0].resolve({jobs: [job('previous-user')], total: 1});
  await pending;
  assert.equal(h.rendered.length, 0);
  assert.equal(h.context.jobsTotal, 0);
});

test('旧筛选请求失败不干扰新筛选，也不会误退出当前账号', async () => {
  const h = harness();
  const first = h.context.loadJobs();
  h.node('#status').value = 'failed';
  const second = h.context.loadJobs();
  h.requests[1].resolve({jobs: [job('current')], total: 1});
  await second;
  h.requests[0].reject(new Error('登录已过期'));
  await first;
  assert.equal(h.context.session.user.id, 'owner');
  assert.equal(h.notices.length, 0);
});

test('列表总数减少导致当前页越界时，自动请求最后一页', async () => {
  const h = harness();
  h.context.jobsPage = 3;
  const pending = h.context.loadJobs();
  h.requests[0].resolve({jobs: [], total: 2});
  await tick();
  assert.equal(h.context.jobsPage, 1);
  assert.equal(new URLSearchParams(h.requests[1].url.split('?')[1]).get('offset'), '0');
  h.requests[1].resolve({jobs: [job('remaining')], total: 2});
  await pending;
  assert.equal(h.rendered[0][0].id, 'remaining');
});

test('后台任务请求乱序返回时，保留最新筛选结果', async () => {
  const h = harness(adminListCode);
  const first = h.context.loadAdminJobs();
  assert.equal(new URLSearchParams(h.requests[0].url.split('?')[1]).get('view'), 'summary');
  h.context.session.user.role = 'admin';
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'jobs';
  h.node('#admin-jobs-user').value = 'user-2';
  h.node('#admin-jobs-user').listeners.change();
  assert.equal(new URLSearchParams(h.requests[1].url.split('?')[1]).get('userId'), 'user-2');
  h.requests[1].resolve({jobs: [job('new')], total: 1});
  await tick();
  h.requests[0].resolve({jobs: [job('old')], total: 8});
  await first;
  assert.equal(h.rendered.length, 1);
  assert.equal(h.rendered[0][0].id, 'new');
  assert.equal(h.context.adminJobsTotal, 1);
});

test('后台任务轮询保留滚动和勾选，调整每页条数回到第一页', async () => {
  const h = harness(adminListCode + adminJobActionsCode);
  const viewport = h.node('#admin-jobs-scroll'), all = h.node('#admin-jobs-select-all');
  let pagination;
  h.context.renderPager = (_el, page, pages, go, options) => { pagination = {page, pages, go, options}; };
  h.context.adminJobsPage = 2;
  const initial = h.context.loadAdminJobs();
  h.requests[0].resolve({jobs: [job('selected'), job('other')], total: 24});
  await initial;
  assert.equal(pagination.page, 2);
  assert.equal(pagination.pages, 2);
  all.checked = true;
  all.listeners.change({target: all});
  assert.equal(h.node('#admin-jobs-selected').textContent, '已选 2 项');
  viewport.scrollTop = 80;

  const poll = h.context.loadAdminJobs(true);
  h.requests[1].resolve({jobs: [{...job('selected'), progress: 40}, job('other')], total: 24});
  await poll;
  assert.equal(h.rendered.length, 1);
  assert.equal(viewport.scrollTop, 80);
  assert.equal(all.checked, true);

  pagination.options.onPageSizeChange(50);
  const query = new URL(h.requests[2].url, 'http://example.test').searchParams;
  assert.equal(query.get('limit'), '50');
  assert.equal(query.get('offset'), '0');
  assert.equal(viewport.scrollTop, 0);
  assert.equal(h.node('#admin-jobs-selected').textContent, '已选 0 项');
  h.requests[2].resolve({jobs: [job('selected'), job('other')], total: 24});
  await tick();
  assert.equal(pagination.page, 1);
  assert.equal(pagination.options.pageSize, 50);
  assert.equal(all.checked, false);
});

test('后台批量操作跳过不适用任务，搜索刷新后仍显示部分失败结果', async () => {
  const h = harness(adminListCode + adminJobActionsCode);
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'jobs';
  h.context.session.user.role = 'admin';
  const confirm = [];
  h.context.confirmDialog = async options => { confirm.push(options); return true; };
  let search;
  h.context.setTimeout = (callback, delay) => { assert.equal(delay, 250); search = callback; return 1; };
  h.context.clearTimeout = () => { search = null; };
  const eligible = [
    {...job('failed/one'), status: 'failed'},
    {...job('failed-two'), status: 'cancelled'},
  ];
  const list = h.context.loadAdminJobs();
  h.requests[0].resolve({jobs: [job('active'), ...eligible], total: 3});
  await list;

  const all = h.node('#admin-jobs-select-all');
  all.checked = true;
  all.listeners.change({target: all});
  assert.equal(h.node('#admin-jobs-selected').textContent, '已选 3 项');
  const batch = h.context.operateAdminJobsBatch('retry');
  await tick();
  assert.match(confirm[0].message, /1 个所选任务当前不支持重试/);
  assert.equal(h.requests[1].url, '/api/v1/admin/jobs/failed%2Fone/retry');
  h.requests[1].resolve({});
  await tick();
  assert.equal(h.requests[2].url, '/api/v1/admin/jobs/failed-two/retry');

  const keyword = h.node('#admin-jobs-q');
  keyword.value = '新筛选';
  keyword.listeners.input({isComposing: true});
  assert.equal(search, null);
  keyword.listeners.compositionend();
  assert.equal(typeof search, 'function');
  assert.equal(h.requests.length, 3);
  h.requests[2].reject(new Error('状态已变化'));
  await batch;

  search();
  assert.equal(new URLSearchParams(h.requests[3].url.split('?')[1]).get('q'), '新筛选');
  h.requests[3].resolve({jobs: [], total: 0});
  await tick();
  assert.equal(h.node('#admin-jobs-selected').textContent, '已选 0 项');
  assert.match(h.node('#admin-jobs-batch-status').textContent, /成功 1 个，失败 1 个，跳过 1 个.*状态已变化/);
});

test('详情页重试尚未完成时，返回列表也不能对同一任务批量操作', async () => {
  const h = harness(adminListCode + adminJobActionsCode +
    section('const personalJobMutations=', '// 签名预览地址带 expires'));
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'jobs';
  h.context.session.user.role = 'admin';
  const failed = {...job('task-1'), status: 'failed'};
  const list = h.context.loadAdminJobs();
  h.requests[0].resolve({jobs: [failed], total: 1});
  await list;
  const all = h.node('#admin-jobs-select-all');
  all.checked = true;
  all.listeners.change({target: all});

  h.context.adminMode = true;
  h.context.adminCurrentView = 'detail';
  h.context.currentJob = failed;
  const retry = h.context.operate(failed.id, 'retry');
  assert.equal(h.requests[1].url, '/api/v1/admin/jobs/task-1/retry');
  h.context.adminMode = false;
  h.context.adminCurrentView = 'jobs';
  assert.equal(all.disabled, true);
  await h.context.operateAdminJobsBatch('delete');
  assert.equal(h.requests.length, 2);

  h.requests[1].resolve({job: job(failed.id)});
  await tick();
  h.requests[2].resolve({jobs: [job(failed.id)], total: 1});
  await retry;
  assert.equal(all.disabled, false);
});

test('刷新后台用户选项后，保留当前用户筛选', async () => {
  const h = harness(usersCode), select = h.node('#admin-jobs-user');
  // 浏览器重建 select 的选项时会自动选中第一个选项。
  Object.defineProperty(select, 'innerHTML', {set() { this.value = ''; }});
  select.value = 'user-2';
  const pending = h.context.loadAdminUsers();
  h.requests[0].resolve({users: [{id: 'user-1', username: 'one'}, {id: 'user-2', username: 'two'}]});
  await pending;
  assert.equal(select.value, 'user-2');
});

test('删除与读取并发时，已删除的任务所有者从管理列表移除，筛选选项只出现一次', async () => {
  const h = harness(usersCode), select = h.node('#admin-jobs-user');
  const owner = {id: 'deleted-owner', username: 'historical', displayName: '同名账号'};
  const namesake = {id: 'other-deleted-owner', username: 'second', displayName: '同名账号'};
  const pending = h.context.loadAdminUsers();
  h.requests[0].resolve({users: [owner], deletedJobOwners: [owner, namesake]});
  await pending;
  assert.equal(h.context.adminUsers.length, 0);
  assert.equal(h.rendered[0].length, 0);
  assert.equal((select.innerHTML.match(/value="deleted-owner"/g) || []).length, 1);
  assert.match(select.innerHTML, /<optgroup label="已删除账号">/);
  assert.match(select.innerHTML, /同名账号（historical）/);
  assert.match(select.innerHTML, /同名账号（second）/);
});

test('已删除账号失去全部任务后，后台任务用清空后的用户筛选重新加载', async () => {
  const h = harness(usersCode), select = h.node('#admin-jobs-user');
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'jobs';
  select.value = 'deleted-owner';
  h.context.adminJobsPage = 3;
  let refreshed = 0;
  h.context.loadAdminJobs = () => { refreshed++; };

  const pending = h.context.loadAdminUsers();
  h.requests[0].resolve({users: [{id: 'current-owner', username: 'current'}], deletedJobOwners: []});
  await pending;
  assert.equal(select.value, '');
  assert.equal(h.context.adminJobsPage, 1);
  assert.equal(refreshed, 1);
});

test('用户列表的旧响应不会覆盖更新后的选项', async () => {
  const h = harness(usersCode);
  const first = h.context.loadAdminUsers(), second = h.context.loadAdminUsers();
  h.requests[1].resolve({users: [{id: 'new', username: 'new'}]});
  await second;
  h.requests[0].resolve({users: [{id: 'old', username: 'old'}]});
  await first;
  assert.equal(h.context.adminUsers[0].id, 'new');
  assert.equal(h.rendered.length, 1);
});

test('在搜索结果或后续页创建任务，立即展示新详情并重置筛选', async () => {
  const h = harness(selectionCode + captureCode + listCode);
  h.context.applyCapturePermissions(allCapturePermissions);
  h.context.jobsPage = 4;
  h.node('#query').value = '旧搜索';
  h.node('#status').value = 'completed';
  h.node('#share-text').value = '  https://www.douyin.com/video/123  ';
  const button = h.node('#submit-task');
  const pending = h.node('#capture-form').listeners.submit({preventDefault() {}, submitter: button});
  assert.equal(button.disabled, true);
  assert.equal(h.node('#share-text').value, '');
  assert.equal(JSON.parse(h.requests[0].options.body).shareText, 'https://www.douyin.com/video/123');
  h.requests[0].resolve({job: job('created')});
  await tick();
  assert.equal(h.context.selectedId, 'created');
  assert.equal(h.context.currentJob.id, 'created');
  assert.equal(h.details[0].id, 'created');
  assert.equal(h.context.currentView, 'detail');
  assert.equal(h.context.jobsPage, 1);
  assert.equal(h.node('#query').value, '');
  assert.equal(h.node('#status').value, '');
  const query = new URLSearchParams(h.requests[1].url.split('?')[1]);
  assert.equal(query.get('offset'), '0');
  assert.equal(query.get('q'), '');
  assert.equal(query.get('status'), '');
  h.requests[1].resolve({jobs: [job('created')], total: 1});
  await pending;
  assert.equal(button.disabled, false);
  assert.equal(button.attributes['aria-busy'], 'false');
});

test('空白分享内容不创建任务；无 submitter 的提交可正常使用主按钮', async () => {
  const h = harness(selectionCode + captureCode + listCode);
  h.context.applyCapturePermissions(allCapturePermissions);
  const submit = h.node('#capture-form').listeners.submit;
  h.node('#share-text').value = '   ';
  await submit({preventDefault() {}, submitter: null});
  assert.equal(h.requests.length, 0);
  assert.equal(h.node('#share-text').focused, true);
  h.node('#share-text').value = 'https://v.douyin.com/example';
  const pending = submit({preventDefault() {}, submitter: null});
  assert.equal(h.node('#submit-task').disabled, true);
  h.requests[0].reject(new Error('服务暂不可用'));
  await pending;
  assert.equal(h.node('#share-text').value, 'https://v.douyin.com/example');
  assert.equal(h.node('#submit-task').disabled, false);
  assert.equal(h.node('#capture-feedback').textContent, '服务暂不可用');
});

test('提交立即清空草稿，成功或失败均不覆盖等待期间的新输入', async () => {
  for (const fails of [false, true]) {
    const h = harness(captureCode);
    h.context.applyCapturePermissions(allCapturePermissions);
    h.context.selectJob = () => {};
    h.context.loadJobs = async () => {};
    const input = h.node('#share-text');
    input.value = '  https://v.douyin.com/first  ';
    const pending = h.node('#capture-form').listeners.submit({preventDefault() {}});
    assert.equal(input.value, '');
    input.value = 'https://v.douyin.com/next';
    input.listeners.input();
    if (fails) h.requests[0].reject(new Error('网络失败'));
    else h.requests[0].resolve({job: job('created')});
    await pending;
    assert.equal(input.value, 'https://v.douyin.com/next');
  }
});

test('失败仅恢复未编辑的原稿，用户主动清空、切换账号或受理后刷新失败都不回填', async () => {
  for (const scenario of ['untouched', 'edited-empty', 'session', 'accepted']) {
    const h = harness(captureCode);
    h.context.applyCapturePermissions(allCapturePermissions);
    h.context.selectJob = () => {};
    h.context.loadJobs = async () => { throw new Error('刷新列表失败'); };
    const input = h.node('#share-text'), original = '  https://v.douyin.com/first  ';
    input.value = original;
    const pending = h.node('#capture-form').listeners.submit({preventDefault() {}});
    if (scenario === 'edited-empty') input.listeners.input();
    if (scenario === 'session') h.context.enter({user: {id: 'next'}});
    if (scenario === 'accepted') h.requests[0].resolve({job: job('created')});
    else h.requests[0].reject(new Error('提交失败'));
    await pending;
    assert.equal(input.value, scenario === 'untouched' ? original : '');
  }
});

test('原链接独立展示完整地址并支持复制，拒绝非抖音及脚本地址', async () => {
  const code = section('function jobDetailHTML(', 'function renderDetail(');
  const h = harness(code);
  Object.assign(h.context, {
    actionLabels: {}, statusLabels: {}, statusTone: {},
    stripHashtags: title => title || '', fmtDate: () => '', fmtDuration: () => '',
    icon: name => name, previewUsable: () => false, taskMusicSource: () => ({}),
    fileExpired: () => false,
  });
  const inputUrl = 'https://www.douyin.com/video/123?x=1&y=2';
  const data = {...job('failed'), status: 'failed', inputUrl};
  let html = h.context.jobDetailHTML(data);
  assert.match(html, /原链接/);
  assert.ok(html.includes(inputUrl));
  assert.ok(html.includes(`data-copy-text="${inputUrl}"`));
  assert.doesNotMatch(html, /detail-media/);
  for (const canonicalUrl of ['javascript:alert(1)', 'https://douyin.com.evil.test/video/123', 'https://user:password@www.douyin.com/video/123']) {
    html = h.context.jobDetailHTML({...data, inputUrl: '', work: {canonicalUrl}});
    assert.doesNotMatch(html, /canonical-row|data-copy-text/);
  }
  const copied = [];
  vm.runInContext(section('async function copyText(', '/* ---------- 当前任务音乐 ---------- */'), h.context);
  h.context.writeClipboardText = async text => copied.push(text);
  const button = {dataset: {copyText: inputUrl}, closest: () => null, classList: {add() {}, remove() {}}};
  await h.context.copyText(button);
  assert.deepEqual(copied, [inputUrl]);
});

test('图文真实背景音和发布文案分段，旧任务仍明确标为仅发布文案', () => {
  const h = harness(section('function jobDetailHTML(', 'function renderDetail('));
  Object.assign(h.context, {
    actionLabels: {}, statusLabels: {}, statusTone: {}, stripHashtags: title => title || '',
    fmtDate: () => '', fmtDuration: () => '', icon: name => name,
    previewUsable: () => false, taskMusicSource: () => ({}), fileExpired: () => false,
  });
  const data = {...job('note'), status: 'completed', action: 'full',
    work: {type: 'note', description: '相同内容'},
    result: {normalizedText: '相同内容', asrProvider: 'siliconflow_sensevoice'}};
  let html = h.context.jobDetailHTML(data);
  assert.match(html, /发布文案/);
  assert.match(html, /背景音文案/);
  assert.equal(html.match(/class="result">相同内容/g)?.length, 2);
  assert.doesNotMatch(html, /未识别背景音/);
  delete data.result.asrProvider;
  html = h.context.jobDetailHTML(data);
  assert.match(html, /发布文案/);
  assert.match(html, /该历史任务仅保存发布文案，未识别背景音/);
  assert.doesNotMatch(html, /> 背景音文案/);
});

test('单任务取消在个人与管理员入口都先确认，拒绝或换账号不发请求', async () => {
  const code = adminListCode + adminJobActionsCode + section('const personalJobMutations=', '// 签名预览地址带 expires');
  for (const admin of [false, true]) {
    for (const scenario of ['decline', 'session']) {
      const h = harness(code);
      Object.assign(h.context, {adminMode: admin, adminOpen: admin, adminCurrentView: 'detail', currentJob: job('task-1')});
      h.context.session.user.role = 'admin';
      let confirm;
      const confirmations = [];
      h.context.confirmDialog = options => { confirmations.push(options); return new Promise(resolve => { confirm = resolve; }); };
      const pending = h.context.operate('task-1', 'cancel');
      assert.equal(confirmations[0].title, '取消任务');
      assert.equal(h.requests.length, 0);
      if (scenario === 'session') h.context.enter({user: {id: 'next', role: 'admin'}});
      confirm(scenario === 'session');
      await pending;
      assert.equal(h.requests.length, 0);
    }
  }
});

function selectCaptureMode(h, selected) {
  for (const mode of ['info', 'download', 'full']) h.node(`#capture-mode-${mode}`).checked = mode === selected;
  h.node(`#capture-mode-${selected}`).listeners.change();
}

test('仅解析提交时立即显示进度，失败结果到达后不等待列表刷新就提示', async () => {
  const h = harness(selectionCode + captureCode + listCode);
  h.context.applyCapturePermissions(allCapturePermissions);
  selectCaptureMode(h, 'info');
  h.node('#share-text').value = 'https://www.douyin.com/video/123';
  const pending = h.node('#capture-form').listeners.submit({preventDefault() {}});
  assert.equal(h.node('#capture-feedback').textContent, '正在读取作品信息…');
  assert.equal(JSON.parse(h.requests[0].options.body).action, 'info');
  const failed = {...job('failed-info'),status:'failed',error:{message:'读取作品信息超时，请稍后重试'}};
  h.requests[0].resolve({job:failed});
  await tick();
  assert.equal(h.node('#capture-feedback').textContent,'');
  assert.deepEqual(h.notices,[{type:'error',message:failed.error.message}]);
  assert.equal(h.details[0],failed);
  h.requests[1].resolve({jobs:[failed],total:1});
  await pending;
});

test('前台按任务权限隐藏停用选项，只提交当前允许的任务类型', async () => {
  const h = harness(captureCode), visible = new Map();
  h.context.show = (selector, on) => visible.set(selector, on);
  h.context.resetCapturePermissions();
  assert.equal(h.node('#submit-task').disabled, true);
  const info = h.node('#capture-mode-info'), download = h.node('#capture-mode-download'), transcribe = h.node('#capture-mode-full');
  h.context.applyCapturePermissions(allCapturePermissions);
  assert.equal(download.checked, true);
  selectCaptureMode(h, 'info');
  h.context.applyCapturePermissions(allCapturePermissions);
  assert.equal(h.context.captureAction(), 'info');
  h.context.applyCapturePermissions({...allCapturePermissions, allowInfo: false});
  assert.equal(visible.get('#capture-mode-info-wrap'), false);
  assert.equal(info.checked, false);
  assert.equal(h.context.captureAction(), 'download');

  h.context.applyCapturePermissions({...allCapturePermissions, allowDownload: false});
  assert.equal(visible.get('#capture-mode-download-wrap'), false);
  assert.equal(download.checked, false);
  assert.equal(info.checked, true);
  selectCaptureMode(h, 'full');
  assert.equal(h.context.captureAction(), 'full');

  h.context.applyCapturePermissions({allowInfo: true, allowDownload: false, allowTranscribe: false});
  assert.equal(visible.get('#capture-mode-full-wrap'), false);
  assert.equal(transcribe.checked, false);
  assert.equal(info.disabled, false);
  assert.equal(h.context.captureAction(), 'info');

  h.context.applyCapturePermissions({allowInfo: false, allowDownload: false, allowTranscribe: false});
  assert.equal(visible.get('#capture-options'), false);
  assert.equal(h.node('#submit-task').disabled, true);
  assert.match(h.node('#capture-action-hint').textContent, /关闭所有/);
  h.node('#share-text').value = 'https://www.douyin.com/video/123';
  await h.node('#capture-form').listeners.submit({preventDefault() {}});
  assert.equal(h.requests.length, 0);
});

test('任务权限读取失败可重试，较早的响应不会重新打开已关闭的选项', async () => {
  const h = harness(captureCode), visible = new Map();
  h.context.show = (selector, on) => visible.set(selector, on);
  h.context.resetCapturePermissions();
  const failing = h.context.refreshDailyUsage();
  h.requests[0].reject(new Error('网络错误'));
  await failing;
  assert.equal(visible.get('#capture-usage-retry'), true);
  assert.equal(h.node('#submit-task').disabled, true);

  const old = h.node('#capture-usage-retry').listeners.click();
  const recent = h.context.refreshDailyUsage();
  h.requests[2].resolve({usage: {used: 0, limit: 0, ...allCapturePermissions, allowInfo: false}});
  await recent;
  h.requests[1].resolve({usage: {used: 0, limit: 0, ...allCapturePermissions}});
  await old;
  assert.equal(visible.get('#capture-usage-retry'), false);
  assert.equal(visible.get('#capture-mode-info-wrap'), false);
  assert.equal(h.context.captureAction(), 'download');
});

test('转写服务选项遵循后台许可，提交仅携带当前可用的服务商', async () => {
  const h = harness(selectionCode + captureCode + listCode), visible = new Map();
  h.context.show = (selector, on) => visible.set(selector, on);
  const asr = {allowUserSelection: true, defaultProvider: 'siliconflow', providers: [{id: 'siliconflow'}, {id: 'deepseek'}]};
  const policy = {...allCapturePermissions, asr};
  h.context.applyCapturePermissions(policy);
  selectCaptureMode(h, 'full');
  assert.equal(visible.get('#capture-asr-provider-wrap'), true);
  const provider = h.node('#capture-asr-provider');
  assert.match(provider.innerHTML, /DeepSeek/);
  provider.value = 'deepseek';
  h.node('#share-text').value = 'https://www.douyin.com/video/123';
  const submit = h.node('#capture-form').listeners.submit({preventDefault() {}});
  assert.equal(JSON.parse(h.requests[0].options.body).options.asrProvider, 'deepseek');
  h.requests[0].resolve({});
  await tick();
  h.requests[1].resolve({jobs: [], total: 0});
  await submit;

  h.context.applyCapturePermissions({...policy, asr: {...asr, allowUserSelection: false}});
  assert.equal(visible.get('#capture-asr-provider-wrap'), false);
  assert.equal(provider.value, '');
  assert.match(h.node('#capture-asr-status').textContent, /硅基流动/);
  h.context.applyCapturePermissions({...policy, asr: {...asr, defaultProvider: ''}});
  assert.equal(visible.get('#capture-asr-provider-wrap'), true);
  assert.equal(h.node('#submit-task').disabled, true);
  assert.match(h.node('#capture-action-hint').textContent, /请选择转写服务商/);
  provider.value = 'deepseek';
  provider.listeners.change();
  assert.equal(h.node('#submit-task').disabled, false);
  h.context.applyCapturePermissions({...policy, allowDownload: false, allowInfo: false, asr: {...asr, defaultProvider: '', allowUserSelection: false}});
  assert.equal(visible.get('#capture-mode-full-wrap'), false);
  assert.equal(h.node('#submit-task').disabled, true);
  assert.match(h.node('#capture-action-hint').textContent, /没有可用的转写服务/);
});

test('服务商测试与清除使用各自接口，取消清除时不发送请求', async () => {
  const h = harness(providerCode);
  h.context.session.user.role = 'admin';
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'providers';
  const card = {dataset: {provider: 'deepseek'}, querySelector: name => h.node('deepseek ' + name)};
  const command = h.context.runProviderOperation;
  const probe = command('test', card, {method: 'POST'});
  assert.equal(h.requests[0].url, '/api/v1/admin/settings/providers/deepseek/test');
  assert.equal(h.node('#provider-fields').disabled, true);
  h.requests[0].resolve({durationMs: 350});
  await probe;
  assert.match(card.querySelector('[data-provider-result]').textContent, /350 ms/);
  h.context.confirmDialog = async () => false;
  await command('clear', card, {method: 'DELETE'});
  assert.equal(h.requests.length, 1);
  h.context.confirmDialog = async () => true;
  const clear = command('clear', card, {method: 'DELETE'});
  await tick();
  assert.equal(h.requests[1].url, '/api/v1/admin/settings/providers/deepseek/key');
  assert.equal(h.requests[1].options.method, 'DELETE');
  h.requests[1].resolve({providers: {items: [], effectiveDefaultProvider: ''}});
  await clear;
  assert.equal(card.querySelector('[data-provider-result]').textContent, 'API Key 已清除');
  assert.equal(h.node('#provider-fields').disabled, false);
});

test('概览按任务阶段聚合，失败入口打开任务管理并应用状态筛选', () => {
  const h = harness(overviewCode);
  h.context.renderStatCards({users: 8, activeUsers: 6, totalJobs: 10, todayJobs: 4,
    byStatus: {queued: 1, downloading: 2, transcribing: 1, retry_wait: 2, failed: 1, completed: 3}});
  assert.equal(h.node('#overview-processing').textContent, '3');
  assert.equal(h.node('#overview-retry-wait').textContent, '2');
  assert.match(h.node('#admin-stats-cards').innerHTML, /75%/);
  h.context.adminShowView = view => { h.context.adminCurrentView = view; };
  h.context.adminJobsPage = 3;
  h.node('#admin-view-dashboard').listeners.click({
    target: {closest: () => ({dataset: {overviewStatus: 'failed'}})},
  });
  assert.equal(h.context.adminCurrentView, 'jobs');
  assert.equal(h.context.adminJobsPage, 1);
  assert.equal(h.node('#admin-jobs-status').value, 'failed');
});

test('后台执行的任务切换到失败时，详情只通知一次', async () => {
  const h = harness(listCode);
  h.context.selectedId = 'job-id';
  h.context.currentJob = {...job('job-id'),status:'resolving'};
  const failed = {...job('job-id'),status:'failed',error:{message:'作品不存在或不可访问'}};
  for(let i=0;i<2;i++){
    const pending=h.context.loadJobDetail('job-id',true);
    h.requests[i].resolve({job:failed});
    await pending;
  }
  assert.deepEqual(h.notices,[{type:'error',message:failed.error.message}]);
});

test('手动重试后立即失败仍会显示失败原因', async () => {
  const h = harness(selectionCode + listCode + section('const personalJobMutations=', '// 签名预览地址'));
  const failed = {...job('job-id'),status:'failed',error:{message:'作品不存在或不可访问'}};
  h.context.selectedId=failed.id;
  h.context.currentJob=failed;
  const retry=h.context.operate(failed.id,'retry');
  h.requests[0].resolve({job:job(failed.id)});
  await tick();
  assert.equal(h.context.currentJob.status,'queued');
  h.requests[1].resolve({jobs:[],total:0});
  h.requests[2].resolve({job:failed});
  await retry;
  assert.equal(h.notices.at(-1).message,failed.error.message);
});

test('搜索按钮与搜索表单一致，跳回第一页后再请求', () => {
  const h = harness(section("$('#search-form').addEventListener", 'async function loadJobs('));
  h.context.loadJobs = () => { h.context.requestedPage = h.context.jobsPage; };
  h.context.jobsPage = 5;
  h.node('#refresh').listeners.click();
  assert.equal(h.context.requestedPage, 1);
});

test('桌面关闭抽屉时保留导航可访问性；手机关闭时禁止聚焦隐藏导航', () => {
  const h = harness();
  const media = {matches: false, addEventListener() {}};
  h.context.matchMedia = () => media;
  h.context.document.activeElement = null;
  h.context.document.contains = () => false;
  h.context.requestAnimationFrame = callback => callback();
  vm.runInContext(sidebarCode, h.context);
  h.context.setSidebar(false);
  assert.equal(h.node('.master-list').attributes['aria-hidden'], 'false');
  assert.equal(h.node('.master-list').inert, false);
  assert.equal(h.node('.admin-sidebar').inert, true);
  media.matches = true;
  h.context.setSidebar(false);
  assert.equal(h.node('.master-list').attributes['aria-hidden'], 'true');
  assert.equal(h.node('.master-list').inert, true);
});

test('管理员进入后台后，顶栏显示返回前台，修改密码由独立菜单打开', () => {
  const h = harness(pollCode);
  const visible = new Map();
  const nav = ['dashboard', 'usage', 'password'].map(name => Object.assign(h.node(name), {dataset: {adminView: name}}));
  h.context.document.querySelectorAll = () => nav;
  h.context.show = (selector, on) => visible.set(selector, on);
  h.context.session.user.role = 'admin';
  h.context.adminCurrentView = 'dashboard';
  h.context.loadAdminStats = () => {};
  h.context.requestAdminUsageSettings = () => { h.context.usageRequests = (h.context.usageRequests || 0) + 1; };
  h.context.selectJob = () => {};
  h.context.loadJobs = () => {};
  vm.runInContext(adminNavigationCode, h.context);

  h.node('#admin-console-btn').listeners.click();
  assert.equal(visible.get('#admin-console'), true);
  assert.equal(visible.get('#admin-back-front'), true);
  assert.equal(visible.get('#logout'), false);
  assert.equal(visible.get('#change-password'), false);

  h.node('password').listeners.click();
  assert.equal(visible.get('#admin-view-password'), true);
  assert.equal(visible.get('#admin-view-dashboard'), false);
  assert.equal(h.node('password').attributes['aria-current'], 'page');

  h.node('#admin-back-front').listeners.click();
  assert.equal(h.node('#admin-password-form').resetCount, 1);
  assert.equal(visible.get('#admin-console'), false);
  assert.equal(visible.get('#logout'), true);
  assert.equal(visible.get('#admin-back-front'), false);
  assert.equal(h.node('#admin-console-btn').focused, true);

  h.node('#settings-link').listeners.click();
  assert.equal(visible.get('#admin-view-usage'), true);
  assert.equal(visible.get('#admin-view-dashboard'), false);
  assert.equal(h.context.usageRequests, 1);
  assert.equal(h.node('#admin-usage-heading').focused, true);
  h.node('#admin-back-front').listeners.click();
  assert.equal(h.node('#settings-link').focused, true);
});


test('后台详情在现有轮询中刷新当前任务', () => {
  const h = harness(pollCode + adminListCode);
  h.context.archiveDownloads = {clear() {}};
  h.context.clearInterval = () => {};
  h.context.setInterval = callback => { h.context.pollTick = callback; return 1; };
  h.context.save = value => { h.context.session = value; };
  h.context.show = () => {};
  h.context.selectJob = () => {};
  h.context.loadJobs = () => {};
  h.context.viewAdminJob = (id, refresh) => { h.context.refreshCall = {id, refresh}; };
  h.context.enter({user: {id: 'admin', role: 'user', displayName: 'Admin'}});
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'detail';
  h.context.currentJob = job('task-1');
  h.context.pollTick();
  assert.equal(h.context.refreshCall.id, 'task-1');
  assert.equal(h.context.refreshCall.refresh, true);
});

test('后台详情刷新使用最新响应，状态不变时不重绘媒体', async () => {
  const h = harness(adminListCode +
    section('async function viewAdminJob(', 'function syncAdminJobDetailActions('));
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'detail';
  h.context.currentJob = job('task-1');
  h.context.jobDetailHTML = data => `${data.id}:${data.status}`;
  h.context.syncTaskMusicWithJob = () => {};
  h.context.updateTaskMusicUI = () => {};
  let renders = 0, html = '';
  Object.defineProperty(h.node('#admin-detail'), 'innerHTML', {set(value) { renders++; html = value; }});
  const old = h.context.viewAdminJob('task-1', true);
  const current = h.context.viewAdminJob('task-1', true);
  const completed = {...job('task-1'), status: 'completed'};
  h.requests[1].resolve({job: completed});
  await current;
  h.requests[0].resolve({job: {...job('task-1'), status: 'downloading'}});
  await old;
  assert.equal(h.context.currentJob.status, 'completed');
  assert.equal(html, 'task-1:completed');
  assert.equal(renders, 1);
  const unchanged = h.context.viewAdminJob('task-1', true);
  h.requests[2].resolve({job: completed});
  await unchanged;
  assert.equal(renders, 1);
});

test('离开后台详情后，尚未完成的刷新不会重新打开旧任务', async () => {
  const h = harness(adminListCode +
    section('async function viewAdminJob(', 'function syncAdminJobDetailActions('));
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'detail';
  h.context.currentJob = job('task-1');
  const pending = h.context.viewAdminJob('task-1', true);
  h.context.adminCurrentView = 'users';
  h.requests[0].resolve({job: {...job('task-1'), status: 'completed'}});
  await pending;
  assert.equal(h.context.currentJob.status, 'queued');
  assert.equal(h.context.adminCurrentView, 'users');
});

test('后台详情取消或重试后，立即刷新详情而非只更新隐藏列表', async () => {
  for (const operation of ['cancel', 'retry']) {
    const h = harness(adminListCode + adminJobActionsCode +
      section('const personalJobMutations=', '// 签名预览地址带 expires'));
    h.context.adminMode = true;
    h.context.adminOpen = true;
    h.context.adminCurrentView = 'detail';
    h.context.session.user.role = 'admin';
    h.context.currentJob = {...job('task-1'), status: operation === 'retry' ? 'failed' : 'queued'};
    h.context.viewAdminJob = async (id, refresh) => { h.context.refreshCall = {id, refresh}; };
    h.context.loadAdminJobs = () => { throw new Error('详情操作不应只刷新隐藏列表'); };
    const pending = h.context.operate('task-1', operation);
    await tick();
    assert.equal(h.requests[0].url, `/api/v1/admin/jobs/task-1/${operation}`);
    h.requests[0].resolve({job: {...job('task-1'), status: 'cancelled'}});
    await pending;
    assert.equal(h.context.refreshCall.id, 'task-1');
    assert.equal(h.context.refreshCall.refresh, true);
  }
});

function videoPreviewHarness() {
  const h = harness(section('function previewExpiry(', '// 微信内置浏览器') +
    section('const videoPreviewURLs=', 'function openGalleryPreview(') +
    section('async function openPreview(', "document.querySelectorAll('[data-preview-nav]').forEach(btn=>{"));
  const video = h.node('#preview-video');
  h.context.document.body = {classList: {add() {}, remove() {}}};
  h.node('#preview-image').removeAttribute = function(name) { delete this[name]; };
  Object.assign(video, {
    paused: true, playCount: 0, duration: 60,
    async play() { this.paused = false; this.playCount++; },
    pause() { this.paused = true; },
    load() { this.currentTime = 0; this.pause(); },
    removeAttribute(name) { delete this[name]; },
  });
  return {...h, video};
}

function signedVideo(signature, secondsUntilExpiry = 3600) {
  const expires = Math.floor(Date.now() / 1000) + secondsUntilExpiry;
  return `/api/v1/media-preview/file%2Fid?expires=${expires}&signature=${signature}`;
}

function videoJob(previewUrl) {
  return {job: {id: 'job/id', result: {files: [{id: 'file/id', previewUrl}]}}};
}

test('视频预览签名过期后，通过对应权限的任务详情更新签名并继续使用原生播放器', async () => {
  for (const inAdmin of [false, true]) {
    const h = videoPreviewHarness();
    h.context.adminMode = inAdmin;
    const fresh = signedVideo('fresh');
    const pending = h.context.openPreview('job/id', 'file/id', 'example.mp4', signedVideo('expired', -1));
    assert.equal(h.requests[0].url, `/api/v1/${inAdmin ? 'admin/' : ''}jobs/job%2Fid`);
    assert.equal(h.requests[0].options.cache, 'no-store');
    h.requests[0].resolve(videoJob(fresh));
    await pending;
    assert.equal(h.video.src, fresh);
    assert.equal(h.video.playCount, 1);
    assert.equal(h.notices.length, 0);
  }
});

test('重开同一视频复用未过期签名，轮询提供的新签名不会替换它', async () => {
  const h = videoPreviewHarness(), reused = signedVideo('reused');
  await h.context.openPreview('job/id', 'file/id', 'example.mp4', reused);
  h.context.closePreview();
  const latest = signedVideo('latest');
  h.context.currentJob = videoJob(latest).job;
  await h.context.openPreview('job/id', 'file/id', 'example.mp4', latest);
  assert.equal(h.video.src, reused);
  assert.equal(h.requests.length, 0);
});

test('播放中更新签名后恢复进度和暂停状态，重试失败时退出播放器', async () => {
  for (const paused of [false, true]) {
    const h = videoPreviewHarness();
    await h.context.openPreview('job/id', 'file/id', 'example.mp4', signedVideo('old'));
    h.video.onloadedmetadata();
    h.video.currentTime = 27;
    h.video.paused = paused;
    const retry = h.video.onerror();
    const fresh = signedVideo('fresh');
    h.requests[0].resolve(videoJob(fresh));
    await retry;
    h.video.onloadedmetadata();
    assert.equal(h.video.src, fresh);
    assert.equal(h.video.currentTime, 27);
    assert.equal(h.video.paused, paused);
    assert.equal(h.video.playCount, paused ? 1 : 2);
    await h.video.onerror();
    assert.equal(h.video.src, undefined);
    assert.equal(h.requests.length, 1);
    assert.equal(h.notices[0].type, 'error');
  }
});

test('刷新时服务端返回同一签名，播放器只重试一次', async () => {
  const h = videoPreviewHarness(), url = signedVideo('unchanged');
  await h.context.openPreview('job/id', 'file/id', 'example.mp4', url);
  const retry = h.video.onerror();
  h.requests[0].resolve(videoJob(url));
  await retry;
  assert.equal(h.video.src, url);
  await h.video.onerror();
  assert.equal(h.requests.length, 1);
  assert.equal(h.notices.length, 1);
});

test('已续签的视频自然过期后可再次续签，保留播放位置', async () => {
  const h = videoPreviewHarness();
  let now = Date.now();
  h.context.Date = {now: () => now};
  await h.context.openPreview('job/id', 'file/id', 'example.mp4', signedVideo('first'));
  const firstRetry = h.video.onerror();
  const secondUrl = signedVideo('second', 60);
  h.requests[0].resolve(videoJob(secondUrl));
  await firstRetry;
  h.video.onloadedmetadata();
  h.video.currentTime = 32;
  now += 60_000;
  const secondRetry = h.video.onerror();
  const thirdUrl = signedVideo('third');
  h.requests[1].resolve(videoJob(thirdUrl));
  await secondRetry;
  h.video.onloadedmetadata();
  assert.equal(h.video.src, thirdUrl);
  assert.equal(h.video.currentTime, 32);
  assert.equal(h.video.paused, false);
});

test('签名刷新期间切换预览，旧请求不会覆盖当前视频', async () => {
  const h = videoPreviewHarness();
  const pending = h.context.openPreview('job/id', 'file/id', 'old.mp4', signedVideo('expired', -1));
  const latest = signedVideo('latest');
  await h.context.openPreview('second-job', 'second-file', 'new.mp4', latest);
  h.requests[0].resolve(videoJob(signedVideo('stale-response')));
  await pending;
  assert.equal(h.video.src, latest);
  assert.equal(h.notices.length, 0);
});

test('详情在签名刷新时重绘，播放失败后仍在当前详情补充提示', async () => {
  const h = videoPreviewHarness();
  const modal = h.node('#preview-modal'), close = h.node('.modal-close'), detail = h.node('#detail');
  let notice = h.node('old-notice');
  detail.querySelector = () => ({dataset: {job: 'job/id'}, querySelector: () => notice});
  modal.querySelector = () => close;
  const trigger = h.node('button[aria-label="播放视频"]');
  trigger.isConnected = true;

  await h.context.openPreview('job/id', 'file/id', 'example.mp4', signedVideo('old'), trigger);
  assert.equal(close.focused, true);
  const retry = h.video.onerror();
  notice = h.node('new-notice');
  notice.dataset = {videoNotice: 'file/id'};
  const changed = [];
  notice.classList.toggle = (...args) => changed.push(args);
  h.requests[0].reject(new Error('无法读取任务'));
  await retry;
  assert.equal(trigger.focused, true);
  assert.deepEqual(changed, [['hidden', false]]);
  assert.equal(h.notices[0].type, 'error');
  await h.context.openPreview('job/id', 'file/id', 'example.mp4', signedVideo('new'), trigger);
  assert.deepEqual(changed, [['hidden', false], ['hidden', true]]);
});

test('续签发现内容已过期时更新提示，原有预览继续播放', async () => {
  const h = videoPreviewHarness();
  const expiry = '2000-01-01T00:00:00Z';
  h.context.jobExpired = job => job?.mediaExpiresAt === expiry;
  const original = {...videoJob().job, result: {text: '原有文案'}};
  h.context.currentJob = original;
  const pending = h.context.openPreview('job/id', 'file/id', 'example.mp4', signedVideo('expired', -1));
  const fresh = signedVideo('fresh');
  h.requests[0].resolve({job: {...videoJob(fresh).job, mediaExpiresAt: expiry}});
  await pending;
  assert.equal(h.details[0].mediaExpiresAt, expiry);
  assert.equal(h.details[0].result, original.result);
  assert.equal(h.video.src, fresh);
  assert.equal(h.notices.length, 0);
});


test('任务列表慢请求跨过 5 秒轮询后仍能渲染，完成后恢复下一轮请求', async () => {
  const h = harness(pollCode + listCode + adminListCode);
  h.context.archiveDownloads = {clear() {}};
  h.context.clearInterval = () => {};
  h.context.setInterval = (callback, delay) => {
    assert.equal(delay, 5000);
    h.context.pollTick = callback;
    return 1;
  };
  h.context.save = value => { h.context.session = value; };
  h.context.show = () => {};
  h.context.selectJob = () => {};
  h.context.enter({user: {id: 'owner', role: 'user', displayName: 'Owner'}});
  assert.equal(h.requests.length, 1);
  // 模拟第 5 秒的轮询，首个请求到第 6 秒才返回。
  h.context.pollTick();
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve({jobs: [job('slow-result')], total: 1});
  await tick();
  assert.equal(h.rendered.length, 1);
  assert.equal(h.rendered[0][0].id, 'slow-result');
  // 第 10 秒的新一轮能够继续更新，而不是永久跳过。
  h.context.pollTick();
  assert.equal(h.requests.length, 2);
  h.requests[1].resolve({jobs: [job('next-result')], total: 1});
  await tick();
  assert.equal(h.rendered[1][0].id, 'next-result');
});

test('后台列表慢请求跨过多次轮询不会失效，主动刷新可替代旧请求', async () => {
  const h = harness(adminListCode);
  const slow = h.context.loadAdminJobs();
  await h.context.loadAdminJobs(true);
  await h.context.loadAdminJobs(true);
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve({jobs: [job('slow-result')], total: 1});
  await slow;
  assert.equal(h.rendered[0][0].id, 'slow-result');
  const next = h.context.loadAdminJobs(true);
  const forced = h.context.loadAdminJobs();
  assert.equal(h.requests.length, 3);
  h.requests[2].resolve({jobs: [job('forced-result')], total: 1});
  await forced;
  h.requests[1].resolve({jobs: [job('outdated-result')], total: 1});
  await next;
  assert.equal(h.rendered.length, 2);
  assert.equal(h.rendered[1][0].id, 'forced-result');
});

test('前台慢请求期间切换筛选立即请求新结果，不受轮询去重阻挡', async () => {
  const h = harness();
  const slow = h.context.loadJobs();
  await h.context.loadJobs(true);
  h.node('#status').value = 'completed';
  const filtered = h.context.loadJobs();
  assert.equal(h.requests.length, 2);
  h.requests[1].resolve({jobs: [job('filtered')], total: 1});
  await filtered;
  h.requests[0].resolve({jobs: [job('outdated')], total: 1});
  await slow;
  assert.equal(h.rendered.length, 1);
  assert.equal(h.rendered[0][0].id, 'filtered');
});

test('后台任务过期后，桌面表格和移动卡片在原状态旁补充提示', async () => {
  const h = harness(adminListCode +
    section('function adminJobOps(', "$('#admin-view-jobs').addEventListener") +
    section('function esc(value)', 'function renderList('));
  Object.assign(h.context, {
    actionLabels: {full: '提取内容'}, statusLabels: {completed: '已完成'}, statusTone: {completed: 'success'},
    icon: name => name,
  });
  let now = Date.parse('2026-11-26T00:00:00Z');
  h.context.Date = class extends Date { static now() { return now; } };
  const job = {id: 'task', action: 'full', status: 'completed', createdAt: '2026-11-25T00:00:00Z',
    mediaExpiresAt: '2026-11-26T00:00:01Z'};
  const load = h.context.loadAdminJobs();
  h.requests[0].resolve({jobs: [job], total: 1});
  await load;
  assert.doesNotMatch(h.node('#admin-jobs-list').innerHTML, /服务器媒体已到期/);

  now += 1000;
  const poll = h.context.loadAdminJobs(true);
  h.requests[1].resolve({jobs: [job], total: 1});
  await poll;
  const html = h.node('#admin-jobs-list').innerHTML;
  assert.equal(html.match(/服务器媒体已到期/g)?.length, 2);
  assert.equal(html.match(/已完成/g)?.length, 2);
  assert.equal(html.match(/data-op="view"/g)?.length, 2);
});

test('后台详情慢请求不会被后续轮询饿死，取消重试后的强制刷新可替代旧请求', async () => {
  const h = harness(adminListCode +
    section('async function viewAdminJob(', 'function syncAdminJobDetailActions('));
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'detail';
  h.context.currentJob = job('task-1');
  h.context.jobDetailHTML = data => `${data.id}:${data.status}`;
  h.context.syncTaskMusicWithJob = () => {};
  h.context.updateTaskMusicUI = () => {};
  const slow = h.context.viewAdminJob('task-1', true, true);
  await h.context.viewAdminJob('task-1', true, true);
  await h.context.viewAdminJob('task-1', true, true);
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve({job: {...job('task-1'), status: 'downloading'}});
  await slow;
  assert.equal(h.context.currentJob.status, 'downloading');
  const next = h.context.viewAdminJob('task-1', true, true);
  const forced = h.context.viewAdminJob('task-1', true);
  assert.equal(h.requests.length, 3);
  h.requests[2].resolve({job: {...job('task-1'), status: 'cancelled'}});
  await forced;
  h.requests[1].resolve({job: {...job('task-1'), status: 'transcribing'}});
  await next;
  assert.equal(h.context.currentJob.status, 'cancelled');
});

test('图表颜色跟随当前 CSS 主题 token，状态与趋势保持统一', () => {
  const code = section('function chartColors(){', "window.addEventListener('resize',");
  const h = harness();
  h.context.document.documentElement = {};
  let theme = 'light';
  h.context.getComputedStyle = () => ({getPropertyValue: key => ` ${theme}:${key} `});
  const options = {};
  h.context.echarts = {init: element => ({setOption: value => { options[element.id] = value; }})};
  h.node('#chart-status').id = 'status';
  h.node('#chart-trend').id = 'trend';
  h.context.statusChart = null;
  h.context.trendChart = null;
  vm.runInContext(code, h.context);
  h.context.renderStatusChart({completed: 2, failed: 1});
  h.context.renderTrendChart([{day: '2026-11-22', count: 3}]);
  assert.equal(options.status.series[0].data[0].itemStyle.color, 'light:--success');
  assert.equal(options.status.series[0].data[1].itemStyle.color, 'light:--danger');
  assert.equal(options.status.series[0].itemStyle.borderColor, 'light:--card');
  assert.equal(options.trend.series[0].itemStyle.color, 'light:--primary');
  theme = 'dark';
  h.context.renderStatusChart({completed: 2});
  h.context.renderTrendChart([{day: '2026-11-22', count: 3}]);
  assert.equal(options.status.legend.textStyle.color, 'dark:--text-secondary');
  assert.equal(options.status.series[0].data[0].itemStyle.color, 'dark:--success');
  assert.equal(options.trend.xAxis.axisLine.lineStyle.color, 'dark:--border');
  assert.equal(options.trend.series[0].itemStyle.color, 'dark:--primary');
});

test('画廊只加载静态缩略图，原图和动图保留给点击预览', () => {
  const h = harness(section('function esc(value)', 'function renderList(') +
    section('function taskMusicSource(', 'function syncTaskMusicWithJob(') +
    section('function jobDetailHTML(', 'function renderDetail('));
  Object.assign(h.context, {
    actionLabels: {}, statusLabels: {}, statusTone: {},
    icon: name => name, previewUsable: Boolean, archiveDownloadHTML: () => '',
  });
  const images = [
    {url: 'https://cdn.example.test/raw.jpg'},
    {url: 'https://cdn.example.test/poster.jpg', animatedUrl: 'https://cdn.example.test/live.mp4'},
    {url: 'https://cdn.example.test/unsaved.jpg'},
  ];
  const files = [
    {id: 'photo', kind: 'image', name: 'image-01.jpg', previewUrl: '/preview/photo', thumbnailUrl: '/thumb/photo.webp'},
    {id: 'live', kind: 'animated', name: 'image-02.mp4', previewUrl: '/preview/live', thumbnailUrl: '/thumb/live.webp'},
  ];
  const data = {...job('note'), action: 'download', status: 'completed',
    work: {type: 'note', title: '图文', images}, result: {files}};
  const html = h.context.jobDetailHTML(data);

  assert.deepEqual([...html.matchAll(/<img src="([^"]+)"[^>]*loading="lazy"/g)].map(match => match[1]),
    ['/thumb/photo.webp', '/thumb/live.webp']);
  assert.doesNotMatch(html, /<video|src="https:\/\/cdn\.example\.test/);
  assert.match(html, /data-preview="\/preview\/photo"/);
  assert.match(html, /data-preview="\/preview\/live"/);
  assert.match(html, /data-preview="https:\/\/cdn\.example\.test\/unsaved\.jpg"/);
  assert.match(html, /<button[^>]+aria-label="播放动图 2"/);
  assert.match(html, /<button[^>]+aria-label="查看原图 3"/);
  assert.match(html, /href="\/api\/v1\/files\/live"/);

  const refreshed = {...data, result: {files: files.map(file => ({...file, thumbnailUrl: file.thumbnailUrl + '?new'}))}};
  const unavailable = {...data, result: {files: files.map(({thumbnailUrl, ...file}) => file)}};
  assert.equal(h.context.jobSignature(data), h.context.jobSignature(refreshed));
  assert.notEqual(h.context.jobSignature(data), h.context.jobSignature(unavailable));
  assert.doesNotMatch(h.context.jobDetailHTML(unavailable), /<img|<video/);

  const afterCleanup = h.context.jobDetailHTML({...data, mediaExpiresAt: '2000-01-01T00:00:00Z',
    result: {text: '原有图文配文', files: [{id: 'text', kind: 'result_text', name: 'result.txt'}]},
  });
  assert.match(afterCleanup, /服务器媒体已到期/);
  assert.match(afterCleanup, /原有图文配文/);
  assert.match(afterCleanup, /data-file="text"/);
  assert.match(afterCleanup, /class="note-gallery"/);
  assert.match(afterCleanup, /data-fallback="https:\/\/cdn\.example\.test\/live\.mp4"/);
});

test('视频解析使用同源签名封面，已下载视频优先使用本地缩略图', () => {
  const h = harness(section('function esc(value)', 'function renderList(') +
    section('function taskMusicSource(', 'function syncTaskMusicWithJob(') +
    section('function jobDetailHTML(', 'function renderDetail('));
  Object.assign(h.context, {
    actionLabels: {}, statusLabels: {}, statusTone: {},
    icon: name => name, previewUsable: Boolean,
  });
  const coverPreviewUrl = '/api/v1/job-cover/video?signature=preview';
  const coverUrl = 'https://p3.douyinpic.com/video.jpg';
  const thumbnailUrl = '/api/v1/media-preview/file/thumbnail?signature=thumbnail';
  const data = {...job('video'), action: 'info', status: 'completed',
    work: {type: 'video', title: '视频', coverPreviewUrl, coverUrl}, result: {files: []}};
  assert.ok(h.context.jobDetailHTML(data).includes(`class="detail-cover" src="${coverPreviewUrl}" data-cover-fallback="${coverUrl}"`));

  data.result.files.push({id: 'file', kind: 'video', name: 'video.mp4', thumbnailUrl});
  assert.ok(h.context.jobDetailHTML(data).includes(`class="detail-cover" src="${thumbnailUrl}" data-cover-fallback="${coverPreviewUrl}"`));
  assert.doesNotMatch(h.context.jobDetailHTML(data), /data-op="preview"/);
  data.action = 'download';
  const playable = h.context.jobDetailHTML(data);
  assert.match(playable, /<button[^>]+class="detail-cover-button"[^>]+data-fid="file"[^>]+aria-label="播放视频"><img[^>]+><span class="detail-cover-play">play/);
  assert.match(playable, /预览视频/);
  assert.match(playable, /class="detail-notice hidden" data-video-notice="file"/);
  h.context.videoPreviewFailure = {jobId: data.id, fileId: 'file'};
  assert.match(h.context.jobDetailHTML(data), /class="detail-notice" data-video-notice="file"/);

  data.mediaExpiresAt = '2000-01-01T00:00:00Z';
  data.result.text = '原有视频文案';
  const expired = h.context.jobDetailHTML(data);
  assert.match(expired, /服务器媒体已到期/);
  assert.match(expired, /detail-cover/);
  assert.match(expired, /data-op="preview"/);
  assert.match(expired, /data-file="file"/);
  assert.match(expired, /原有视频文案/);
  assert.match(expired, /删除/);
  assert.doesNotMatch(expired, /detail-cover-button|detail-cover-play/);

  const layoutClasses = new Set();
  const button = {
    classList: {contains: name => name === 'detail-cover-button'},
    parentElement: {classList: layoutClasses},
    remove() { this.removed = true; },
  };
  const image = {
    src: thumbnailUrl, parentElement: button, dataset: {coverFallback: coverPreviewUrl, coverSource: coverUrl},
  };
  h.context.retryVideoCover(image);
  assert.equal(image.src, coverPreviewUrl);
  h.context.retryVideoCover(image);
  assert.equal(image.src, coverUrl);
  h.context.retryVideoCover(image);
  assert.equal(button.removed, true);
  assert.equal(layoutClasses.has('no-cover'), true);
});

test('点开画廊时优先使用当前任务轮询得到的新签名', () => {
  const h = harness(section('function openGalleryPreview(', 'function moveGalleryPreview('));
  h.context.galleryPreview = {};
  h.context.previewUsable = Boolean;
  h.context.renderGalleryPreview = () => {};
  h.context.currentJob = {id: 'note', result: {files: [
    {id: 'live', previewUrl: '/new/video', thumbnailUrl: '/new/poster'},
  ]}};
  const item = {
    dataset: {fileId: 'live', preview: '/old/video', poster: '/old/poster', fallback: '/cdn/video'},
    closest(selector) {
      return selector === '[data-job]' ? {dataset: {job: 'note'}} : {querySelectorAll: () => [item]};
    },
  };
  h.context.openGalleryPreview(item);
  assert.equal(h.context.galleryPreview.items[0].src, '/new/video');
  assert.equal(h.context.galleryPreview.items[0].poster, '/new/poster');
  h.context.currentJob.id = 'other';
  h.context.openGalleryPreview(item);
  assert.equal(h.context.galleryPreview.items[0].src, '/old/video');
});


test('后台使用设置只保存任务额度和权限开关，保存期间阻止重复提交', async () => {
  const h = harness(captureCode);
  h.context.session.user.role = 'admin';
  h.context.adminOpen = true;
  const form = h.node('#admin-usage-form'), fields = h.node('#admin-usage-fields');
  const settings = {
    dailyTaskLimit: 10,
    allowInfo: true, allowDownload: false, allowTranscribe: true,
  };
  const inputs = Object.fromEntries(Object.keys(settings).map(name => [name, {
    value: '', checked: false, get valueAsNumber() { return Number(this.value); },
  }]));
  form.elements = {namedItem: name => inputs[name]};
  form.reportValidity = () => true;
  const load = h.context.requestAdminUsageSettings();
  assert.equal(fields.disabled, true);
  assert.equal(h.requests[0].url, '/api/v1/admin/settings/usage');
  h.requests[0].resolve({settings});
  await load;
  assert.equal(fields.disabled, false);
  assert.equal(inputs.dailyTaskLimit.value, '10');
  assert.equal(inputs.allowInfo.checked, true);
  assert.equal(inputs.allowDownload.checked, false);

  inputs.dailyTaskLimit.value = '0';
  inputs.allowDownload.checked = true;
  const event = {preventDefault() {}, currentTarget: form};
  const save = form.listeners.submit(event);
  form.listeners.submit(event);
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].options.method, 'PUT');
  const next = {...settings, dailyTaskLimit: 0, allowDownload: true};
  assert.deepEqual(JSON.parse(h.requests[1].options.body), next);
  h.requests[1].resolve({settings: next});
  await save;
  assert.equal(h.node('#admin-usage-status').textContent, '使用设置已保存');
  assert.equal(fields.disabled, false);
});

test('后台使用设置加载失败时保持禁用，非管理员不会提交修改', async () => {
  const h = harness(captureCode);
  h.context.session.user.role = 'admin';
  h.context.adminOpen = true;
  const pending = h.context.requestAdminUsageSettings();
  h.requests[0].reject(new Error('加载错误'));
  await pending;
  assert.equal(h.node('#admin-usage-fields').disabled, true);
  assert.equal(h.node('#admin-usage-refresh').disabled, false);
  assert.equal(h.node('#admin-usage-status').textContent, '加载错误');
  h.context.session.user.role = 'user';
  await h.context.requestAdminUsageSettings({dailyTaskLimit: 0});
  assert.equal(h.requests.length, 1);
});

test('单用户额度区分继承和不限，拒绝非法数值并阻止同一用户并发保存', async () => {
  const h = harness(section('const pendingUserTaskLimits=', 'async function showUserSessions('));
  h.context.session.user.role = 'admin';
  h.context.adminOpen = true;
  h.context.adminUsers = [{id: 'user/1', displayName: '一号用户', dailyTaskLimitOverride: 8}];
  let reloads = 0;
  h.context.loadAdminUsers = async () => { reloads++; };
  for (const [raw, value] of [['', null], ['0', 0], ['12', 12]]) {
    h.context.promptDialog = async opts => {
      assert.equal(opts.numberInput.value, 8);
      assert.equal(opts.numberInput.max, 100000);
      return raw;
    };
    const save = h.context.setUserDailyTaskLimit('user/1');
    await tick();
    await h.context.setUserDailyTaskLimit('user/1');
    assert.equal(h.requests.length, reloads + 1);
    const request = h.requests.at(-1);
    assert.equal(request.url, '/api/v1/admin/users/user%2F1/daily-task-limit');
    assert.equal(request.options.method, 'PUT');
    assert.deepEqual(JSON.parse(request.options.body), {dailyTaskLimit: value});
    request.resolve({});
    await save;
  }
  h.context.promptDialog = async () => '100001';
  await h.context.setUserDailyTaskLimit('user/1');
  h.context.promptDialog = async () => null;
  await h.context.setUserDailyTaskLimit('user/1');
  assert.equal(h.requests.length, 3);
  assert.equal(reloads, 3);
});

function userDeletionHarness() {
  const h = harness(adminUserManagementCode);
  const own = {id: 'owner', username: 'owner', role: 'admin', isActive: true};
  const user = {id: 'user/1', username: 'tester', displayName: '测试用户', role: 'user', isActive: true};
  const otherAdmin = {id: 'admin/2', username: 'backup', role: 'admin', isActive: false};
  const confirmations = [];
  h.context.session.user.role = 'admin';
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'users';
  h.context.adminUsers = [own, user, otherAdmin];
  h.context.fmtDate = () => '2026-11-26';
  h.context.confirmDialog = options => {
    confirmations.push(options);
    return h.confirmed;
  };
  h.context.innerWidth = 390;
  h.context.innerHeight = 820;
  const menu = h.node('#admin-user-menu');
  Object.assign(menu, {style: {}, offsetWidth: 144, offsetHeight: 104, firstElementChild: h.node('menu-item')});
  return {...h, own, user, otherAdmin, menu, confirmations, confirm(value) { h.confirmed = value; },
    openMenu(target) {
      const button = h.node(`menu-anchor-${target.id}`);
      button.isConnected = true;
      button.getBoundingClientRect = () => ({right: 350, top: 100, bottom: 132});
      h.context.toggleAdminUserMenu(target, button);
      return button;
    },
  };
}

test('桌面和移动端保留常用操作，更多菜单仅对其他账号提供删除', () => {
  const h = userDeletionHarness();
  h.context.renderAdminUsers(h.context.adminUsers);
  const html = h.node('#admin-users-list').innerHTML;
  for (const op of ['view-user-jobs', 'sessions', 'daily-task-limit', 'more-user']) {
    assert.equal((html.match(new RegExp(`data-op="${op}"`, 'g')) || []).length, 6);
  }
  assert.doesNotMatch(html, /data-op="(password|enable|disable|delete-user)"/);
  const ownButton = h.openMenu(h.own);
  assert.doesNotMatch(h.menu.innerHTML, /data-user-menu-op="delete-user"/);
  h.openMenu(h.user);
  assert.equal(ownButton.getAttribute('aria-expanded'), 'false');
  assert.match(h.menu.innerHTML, /data-user-menu-op="password"/);
  assert.match(h.menu.innerHTML, /data-user-menu-op="disable"/);
  assert.match(h.menu.innerHTML, /aria-label="删除账号 tester"/);
  h.openMenu(h.otherAdmin);
  assert.match(h.menu.innerHTML, /data-user-menu-op="enable"/);
  assert.match(h.menu.innerHTML, /aria-label="删除账号 backup"/);
});

test('用户筛选保留完整的任务用户选项，查看任务清空其他条件并跳回首页', () => {
  const h = userDeletionHarness();
  h.node('#admin-users-q').value = '  测试用户  ';
  h.node('#admin-users-role').value = 'user';
  h.node('#admin-users-active').value = 'active';
  h.context.updateAdminUsers(h.context.adminUsers,[]);
  assert.match(h.node('#admin-users-list').innerHTML, /tester/);
  assert.doesNotMatch(h.node('#admin-users-list').innerHTML, /backup/);
  assert.match(h.node('#admin-jobs-user').innerHTML, /backup/);
  h.node('#admin-jobs-q').value = '旧关键词';
  h.node('#admin-jobs-status').value = 'failed';
  h.context.adminJobsPage = 3;
  let view;
  h.context.adminShowView = name => { view = name; };
  h.context.viewAdminUserJobs(h.user.id);
  assert.equal(view, 'jobs');
  assert.equal(h.node('#admin-jobs-user').value, h.user.id);
  assert.equal(h.node('#admin-jobs-q').value, '');
  assert.equal(h.node('#admin-jobs-status').value, '');
  assert.equal(h.context.adminJobsPage, 1);
});

test('删除账号后关闭其会话并保留历史任务筛选，忽略旧的用户列表响应', async () => {
  const h = userDeletionHarness();
  h.confirm(true);
  const filter = h.node('#admin-jobs-user');
  filter.value = h.user.id;
  h.context.adminJobsPage = 3;
  h.context.lastStatsSig = 'old stats';
  h.context.lastAdminJobsSig = 'old jobs';
  h.context.adminStatsPending = {};
  h.context.adminJobsPending = {};
  const sessions = h.context.showUserSessions(h.user.id, h.user.username);
  const oldUsers = h.context.loadAdminUsers();

  const button = h.openMenu(h.user);
  const action = {dataset: {userMenuOp: 'delete-user'}};
  const deletion = h.menu.listeners.click({target: {closest() { return action; }}});
  await tick();
  await h.context.deleteAdminUser(h.user.id);
  assert.equal(h.confirmations.length, 1);
  assert.match(h.confirmations[0].message, /tester.*下线.*无法登录。历史任务会保留。/);
  assert.equal(h.requests[2].url, '/api/v1/admin/users/user%2F1');
  assert.equal(h.requests[2].options.method, 'DELETE');
  assert.equal(button.disabled, true);
  h.requests[2].resolve({});
  await deletion;
  assert.equal(h.requests[3].url, '/api/v1/admin/users?includeDeletedJobOwners=1');
  assert.equal(filter.value, h.user.id);
  assert.equal(h.context.adminJobsPage, 3);
  assert.equal(h.context.lastStatsSig, '');
  assert.equal(h.context.lastAdminJobsSig, '');
  assert.equal(h.context.adminStatsPending, null);
  assert.equal(h.context.adminJobsPending, null);
  assert.equal(h.node('#admin-user-sessions').innerHTML, '');
  assert.doesNotMatch(h.node('#admin-users-list').innerHTML, /tester/);

  h.requests[0].resolve({sessions: []});
  h.requests[1].resolve({users: [h.own, h.user, h.otherAdmin]});
  await Promise.all([sessions, oldUsers]);
  assert.equal(h.node('#admin-user-sessions').innerHTML, '');
  assert.doesNotMatch(h.node('#admin-users-list').innerHTML, /tester/);
  h.requests[3].resolve({users: [h.own, h.otherAdmin], deletedJobOwners: [{id: h.user.id, username: h.user.username, displayName: h.user.displayName}]});
  await tick();
  assert.match(filter.innerHTML, /<optgroup label="已删除账号"><option value="user\/1">测试用户（tester）<\/option>/);
  assert.equal(filter.value, h.user.id);
  assert.doesNotMatch(h.node('#admin-users-list').innerHTML, /tester/);
  assert.deepEqual(h.notices, [{message: '用户已删除', type: 'success'}]);
});

test('不删除当前账号、取消时不发请求、失败后显示服务端原因', async () => {
  const h = userDeletionHarness();
  h.confirm(false);
  await h.context.deleteAdminUser(h.own.id);
  assert.equal(h.confirmations.length, 0);
  await h.context.deleteAdminUser(h.otherAdmin.id);
  assert.equal(h.confirmations.length, 1);
  assert.equal(h.requests.length, 0);

  h.context.session.user.role = 'user';
  await h.context.deleteAdminUser(h.otherAdmin.id);
  assert.equal(h.confirmations.length, 1);
  h.context.session.user.role = 'admin';
  h.confirm(true);
  const button = {isConnected: true, setAttribute() {}};
  const deletion = h.context.deleteAdminUser(h.otherAdmin.id, button);
  await tick();
  h.requests[0].reject(new Error('不能删除最后一个有效管理员'));
  await deletion;
  assert.deepEqual(h.notices, [{message: '不能删除最后一个有效管理员', type: 'error'}]);
  assert.equal(button.disabled, false);
  assert.ok(h.context.adminUsers.some(user => user.id === h.otherAdmin.id));
});

function sessionFor(id) {
  return {id, device: {name: id}};
}

function clickSessionRevoke(panel, id) {
  return panel.listeners.click({target: {closest(selector) {
    return selector === 'button[data-session]' ? {dataset: {session: id}} : null;
  }}});
}

test('并行下线会话各自更新当前面板，迟到的刷新不恢复已下线会话', async () => {
  const h = userDeletionHarness();
  const panel = h.node('#admin-user-sessions');
  const opening = h.context.showUserSessions(h.user.id, h.user.username);
  h.requests[0].resolve({sessions: [sessionFor('first'), sessionFor('second')]});
  await opening;
  const first = clickSessionRevoke(panel, 'first');
  const second = clickSessionRevoke(panel, 'second');
  assert.equal(h.requests[1].url, '/api/v1/admin/sessions/first');
  assert.equal(h.requests[2].url, '/api/v1/admin/sessions/second');

  h.requests[1].resolve({});
  await first;
  h.requests[2].resolve({});
  await second;
  assert.equal(h.requests.length, 5);
  assert.equal(h.requests[3].url, h.requests[0].url);
  assert.equal(h.requests[4].url, h.requests[0].url);
  h.requests[4].resolve({sessions: []});
  await tick();
  h.requests[3].resolve({sessions: [sessionFor('second')]});
  await tick();
  assert.match(panel.innerHTML, /该用户当前没有活跃会话/);
  assert.doesNotMatch(panel.innerHTML, /data-session=/);
  assert.equal(h.notices.filter(notice => notice.message === '会话已下线').length, 2);
});

test('原面板的撤销完成后只刷新同账号的新面板，其他面板保持不变', async () => {
  for (const reopenSameUser of [true, false]) {
    const h = userDeletionHarness();
    const panel = h.node('#admin-user-sessions');
    const opening = h.context.showUserSessions(h.user.id, h.user.username);
    h.requests[0].resolve({sessions: [sessionFor('old-device')]});
    await opening;
    const revocation = clickSessionRevoke(panel, 'old-device');
    h.context.closeAdminUserSessions();
    const user = reopenSameUser ? h.user : h.otherAdmin;
    const reopening = h.context.showUserSessions(user.id, user.username);
    h.requests[2].resolve({sessions: [sessionFor(reopenSameUser ? 'old-device' : 'other-device')]});
    await reopening;

    h.requests[1].resolve({});
    await revocation;
    assert.equal(h.notices.length, 0);
    if (reopenSameUser) {
      assert.equal(h.requests.length, 4);
      assert.equal(h.requests[3].url, h.requests[0].url);
      h.requests[3].resolve({sessions: []});
      await tick();
      assert.doesNotMatch(panel.innerHTML, /old-device/);
    } else {
      assert.equal(h.requests.length, 3);
      assert.match(panel.innerHTML, /other-device/);
    }
  }
});

test('创建用户请求超时后恢复表单并重新核对用户列表', async () => {
  const h = harness(section("$('#admin-user-create').addEventListener", "$('#admin-users-q').addEventListener"));
  h.context.session.user.role = 'admin';
  h.context.adminOpen = true;
  h.context.adminCurrentView = 'users';

  const fields = h.node('fieldset'), error = h.node('.admin-user-create-error');
  const elements = {username: h.node('username'), displayName: h.node('displayName'), password: h.node('password'), role: h.node('role')};
  elements.username.value = 'tester';
  elements.password.value = '123456';
  elements.role.value = 'user';
  const form = h.node('user-create-form');
  form.elements = elements;
  form.querySelector = selector => selector === 'fieldset' ? fields : error;
  form.reportValidity = () => true;
  h.node('#admin-user-create-template').content = {firstElementChild: {cloneNode: () => form}};

  let dialog, timeout, refreshes = 0;
  h.context.openActionDialog = options => { dialog = options; };
  h.context.validNewPassword = () => true;
  h.context.setTimeout = (callback, delay) => {
    assert.equal(delay, 15000);
    timeout = callback;
    return 1;
  };
  h.context.clearTimeout = id => {
    assert.equal(id, 1);
    timeout = null;
  };
  h.context.loadAdminUsers = () => { refreshes++; };

  h.context.openAdminUserCreate();
  const submission = dialog.submit(dialog.collect());
  assert.equal(h.requests[0].url, '/api/v1/admin/users');
  assert.equal(h.requests[0].options.method, 'POST');
  assert.equal(fields.disabled, true);
  timeout();
  assert.equal(await submission, false);
  assert.equal(h.requests[0].options.signal.aborted, true);
  assert.equal(timeout, null);
  assert.equal(fields.disabled, false);
  assert.equal(elements.username.value, 'tester');
  assert.equal(elements.password.value, '123456');
  assert.match(error.textContent, /结果尚未确认.*在用户列表中核对/);
  assert.equal(refreshes, 1);

  h.requests[0].resolve({});
  await tick();
  assert.deepEqual(h.notices, []);
  assert.equal(refreshes, 1);
  const retry = dialog.submit(dialog.collect());
  h.requests[1].resolve({});
  assert.equal(await retry, true);
  assert.equal(timeout, null);
  assert.equal(refreshes, 2);
  assert.deepEqual(h.notices, [{message: '用户已创建', type: 'success'}]);
});

test('创建表单异步保存失败后保留输入，提交期间拒绝重复确认', async () => {
  const h = harness(section('let dismissActionDialog=null;', 'function confirmDialog('));
  const modal = h.node('#confirm-modal'), fields = h.node('#confirm-fields');
  const close = h.node('.modal-close'), ok = h.node('#confirm-ok'), cancel = h.node('#confirm-cancel');
  const input = h.node('username-input'), opener = h.node('#admin-user-create'), pending = [];
  opener.isConnected = true;
  h.context.document.activeElement = opener;
  h.context.document.body = {classList: h.node('body').classList};
  modal.querySelector = () => close;
  modal.querySelectorAll = () => [close];
  fields.appendChild = value => { fields.content = value; };
  fields.replaceChildren = () => { fields.content = null; };
  const form = {username: 'tester'};
  const result = h.context.openActionDialog({
    title: '创建用户', fields: form, initialFocus: input, collect: () => form,
    submit: value => new Promise(resolve => pending.push({value, resolve})),
  });
  const first = ok.onclick();
  await ok.onclick();
  cancel.onclick();
  assert.equal(pending.length, 1);
  assert.equal(close.disabled, true);
  assert.equal(fields.content, form);
  pending[0].resolve(false);
  await first;
  assert.equal(ok.disabled, false);
  assert.equal(input.focused, true);
  assert.equal(fields.content, form);
  const second = ok.onclick();
  pending[1].resolve(true);
  await second;
  assert.equal(await result, form);
  assert.equal(fields.content, null);
  assert.equal(opener.focused, true);
});


test('媒体到期时画廊统一标已到期，清理后仍保留到期提示和文案', () => {
  const h = harness(section('function esc(value)', 'function renderList(') +
    section('function taskMusicSource(', 'function syncTaskMusicWithJob(') +
    section('function jobDetailHTML(', 'function renderDetail('));
  Object.assign(h.context, {
    actionLabels: {}, statusLabels: {completed: '已完成'}, statusTone: {},
    icon: name => name, previewUsable: Boolean, archiveDownloadHTML: () => '打包下载',
  });
  let now = Date.parse('2026-11-27T08:00:00Z');
  h.context.Date = class extends Date { static now() { return now; } };
  const deadline = '2026-11-27T08:00:01Z';
  const data = {...job('expired-gallery'), action: 'download', status: 'completed', mediaExpiresAt: deadline,
    work: {type: 'note', title: '作品', musicUrl: 'https://cdn.example.test/music.mp3', images: [
      {url: 'https://cdn.example.test/image.jpg'},
      {url: 'https://cdn.example.test/poster.jpg', animatedUrl: 'https://cdn.example.test/animated.mp4'},
    ]}, result: {text: '保留的任务文案', files: [
      {id: 'image', kind: 'image', name: 'image-01.jpg', expiresAt: deadline, previewUrl: '/preview/image', thumbnailUrl: '/thumb/image'},
    ]},
  };
  const before = h.context.jobDetailHTML(data);
  const beforeSignature = h.context.jobSignature(data);
  assert.match(before, /动图 · 未保存/);
  assert.match(before, /data-file-id="image"/);
  assert.doesNotMatch(before, /已到期/);

  now += 1000;
  const expired = h.context.jobDetailHTML(data);
  assert.notEqual(h.context.jobSignature(data), beforeSignature);
  assert.match(expired, /服务器媒体已到期（[^<]+）/);
  assert.equal(expired.match(/ · 已到期/g)?.length, 2);
  assert.doesNotMatch(expired, /未保存|已保存 0|保留至|data-file-id="image"|href="\/api\/v1\/files\/image"|打包下载/);
  assert.match(expired, /data-preview="https:\/\/cdn\.example\.test\/image\.jpg"/);
  assert.match(expired, /播放音乐/);
  assert.match(expired, /保留的任务文案/);

  const cleaned = h.context.jobDetailHTML({...data, result: {...data.result, files: []}});
  assert.equal(cleaned.match(/ · 已到期/g)?.length, 2);
  assert.doesNotMatch(cleaned, /未保存|保留至/);
  assert.match(cleaned, /保留的任务文案/);

  const info = h.context.jobDetailHTML({...data, action: 'info', mediaExpiresAt: '', result: {files: []}});
  assert.doesNotMatch(info, /已到期|已保存 0/);
});


test('个人任务重复操作只发一次请求，旧账号的成功或失败不干扰新会话', async () => {
  const code=section('const personalJobMutations=', '// 签名预览地址');
  for(const fails of [false,true]){
    const h=harness(code);
    h.context.loadJobs=async()=>{};
    const first=h.context.operate('old-job','cancel');
    await h.context.operate('old-job','cancel');
    assert.equal(h.requests.length,1);
    h.context.enter({user:{id:'next-user'}});
    if(fails)h.requests[0].reject(new Error('原账号操作失败'));
    else h.requests[0].resolve({});
    await first;
    assert.equal(h.notices.length,0);
  }
});

test('个人任务确认和刷新期间切换账号均不会继续旧操作', async () => {
  const code=section('const personalJobMutations=', '// 签名预览地址');
  const confirmation=harness(code);
  let confirm;
  confirmation.context.confirmDialog=()=>new Promise(resolve=>{confirm=resolve;});
  const deleting=confirmation.context.operate('old-job','delete');
  confirmation.context.enter({user:{id:'next-user'}});
  confirm(true);
  await deleting;
  assert.equal(confirmation.requests.length,0);

  const refresh=harness(code);
  let finishRefresh;
  refresh.context.loadJobs=()=>new Promise(resolve=>{finishRefresh=resolve;});
  const cancelling=refresh.context.operate('old-job','cancel');
  await tick();
  refresh.requests[0].resolve({});
  await tick();
  refresh.context.enter({user:{id:'next-user'}});
  finishRefresh();
  await cancelling;
  assert.equal(refresh.notices.length,0);
});

test('用户启用禁用与重置密码阻止重复请求并隔离迟到结果', async () => {
  const code=section('const pendingUserAccountActions=', 'const pendingUserTaskLimits=');
  for(const operation of ['active','password']){
    for(const fails of [false,true]){
      const h=harness(code);
      h.context.adminOpen=true;h.context.adminCurrentView='users';
      h.context.session={user:{id:'admin',role:'admin'}};
      h.context.promptDialog=async()=> 'abc123';
      h.context.validNewPassword=()=>true;
      h.context.loadAdminUsers=async()=>{throw new Error('旧请求不应刷新新账号');};
      const run=()=>operation==='active'?h.context.setUserActive('target',true):h.context.resetUserPassword('target');
      const first=run();
      await tick();
      await run();
      assert.equal(h.requests.length,1);
      h.context.enter({user:{id:'next-admin',role:'admin'}});
      if(fails)h.requests[0].reject(new Error('旧操作失败'));
      else h.requests[0].resolve({});
      await first;
      assert.equal(h.notices.length,0);
    }
  }
});

test('用户操作确认期间切换账号不发送旧账号请求', async () => {
  const h=harness(section('const pendingUserAccountActions=', 'const pendingUserTaskLimits='));
  h.context.adminOpen=true;h.context.adminCurrentView='users';
  h.context.session={user:{id:'admin',role:'admin'}};
  let confirm;
  h.context.confirmDialog=()=>new Promise(resolve=>{confirm=resolve;});
  const disabling=h.context.setUserActive('target',false);
  h.context.enter({user:{id:'next-admin',role:'admin'}});
  confirm(true);
  await disabling;
  assert.equal(h.requests.length,0);
});

test('非签名文件下载在读取响应或文件内容期间切换账号均不再触发下载', async () => {
  const code=section('async function download(link){', 'async function writeClipboardText(');
  for(const stage of ['response','blob']){
    const h=harness(code),downloads=[];
    h.context.session.accessToken='old-token';
    h.context.previewUsable=()=>false;
    h.context.startNativeDownload=(url,name)=>downloads.push({url,name});
    h.context.URL={createObjectURL:()=>{throw new Error('不应为旧会话生成下载URL');}};
    let resolveResponse,resolveBlob;
    h.context.fetch=(_,options)=>{
      assert.equal(options.headers.Authorization,'Bearer old-token');
      return new Promise(resolve=>{resolveResponse=resolve;});
    };
    const downloading=h.context.download({href:'/api/v1/files/file',dataset:{name:'file.txt'}});
    const response={ok:true,blob:()=>new Promise(resolve=>{resolveBlob=resolve;})};
    if(stage==='blob'){
      resolveResponse(response);
      await tick();
    }
    h.context.enter({user:{id:'next-user'},accessToken:'new-token'});
    if(stage==='response')resolveResponse(response);
    else resolveBlob({});
    await downloading;
    assert.equal(downloads.length,0);
    assert.equal(h.notices.length,0);
  }
});


test('通用请求在网络或响应体无结果时按总时限结束，并释放计时器', async () => {
  for(const stage of ['network','body']){
    const h=harness(section('let refreshing=null;', '/* ---------- Toast'));
    let expire,networkOptions,cleared=false;
    h.context.setTimeout=(callback,ms)=>{assert.equal(ms,60000);expire=callback;return 7;};
    h.context.clearTimeout=id=>{assert.equal(id,7);cleared=true;};
    h.context.fetch=async(_,options)=>{
      networkOptions=options;
      if(stage==='network')return new Promise(()=>{});
      return {ok:true,json:()=>new Promise(()=>{})};
    };
    const pending=h.context.api('/api/v1/jobs');
    await tick();
    expire();
    await assert.rejects(pending,/请求超时/);
    assert.equal(networkOptions.signal.aborted,true);
    assert.equal(cleared,true);
  }
});

test('共享续期期间取消原请求立即结束，续期完成后不重试被取消的操作', async () => {
  const h=harness(section('let refreshing=null;', '/* ---------- Toast'));
  const calls=[];
  let finishRefresh;
  h.context.save=value=>{h.context.session=value;};
  h.context.fetch=async(url,options)=>{
    calls.push({url,options});
    if(url==='/api/v1/auth/refresh')return new Promise(resolve=>{finishRefresh=resolve;});
    return {status:401,json:async()=>({error:{code:'AUTH_TOKEN_EXPIRED'}})};
  };
  const caller=new AbortController();
  const mutation=h.context.api('/api/v1/admin/jobs/old',{method:'DELETE',signal:caller.signal});
  await new Promise(setImmediate);
  caller.abort();
  await assert.rejects(mutation,error=>error.name==='AbortError');
  finishRefresh({ok:true,json:async()=>({user:{id:'owner'},accessToken:'refreshed'})});
  await tick();
  assert.deepEqual(calls.map(call=>call.url),['/api/v1/admin/jobs/old','/api/v1/auth/refresh']);
});

test('已取消请求不会发送网络请求，正常完成会清理超时且续期最多重试一次', async () => {
  const h=harness(section('let refreshing=null;', '/* ---------- Toast'));
  const calls=[],timers=new Set();
  h.context.setTimeout=callback=>{timers.add(callback);return callback;};
  h.context.clearTimeout=id=>timers.delete(id);
  h.context.save=value=>{h.context.session=value;};
  h.context.fetch=async url=>{
    calls.push(url);
    if(url==='/api/v1/auth/refresh')return {ok:true,json:async()=>({user:{id:'owner'},accessToken:'refreshed'})};
    return calls.filter(call=>call==='/api/v1/jobs').length===1
      ?{status:401,json:async()=>({error:{code:'AUTH_TOKEN_EXPIRED'}})}
      :{ok:true,json:async()=>({jobs:[]})};
  };
  const caller=new AbortController();caller.abort();
  await assert.rejects(h.context.api('/cancelled',{signal:caller.signal}),error=>error.name==='AbortError');
  assert.equal(calls.length,0);
  assert.equal(timers.size,0);
  await h.context.api('/api/v1/jobs');
  assert.deepEqual(calls,['/api/v1/jobs','/api/v1/auth/refresh','/api/v1/jobs']);
  assert.equal(timers.size,0);
});


test('浏览器拒绝本地存储时仍可切换主题并使用稳定设备编号登录', () => {
  const code=section("const THEMES=['light','dark'];", 'const actionLabels=')+
    section('let webDeviceId=null;', 'function bindPasswordToggle(');
  const h=harness(code);
  let generated=0;
  h.context.uuidv4=()=>`device-${++generated}`;
  h.context.navigator={platform:'Browser'};
  assert.equal(vm.runInContext('theme',h.context),'light');
  assert.doesNotThrow(()=>h.context.writeLocalSetting('dc_theme','dark'));
  assert.equal(h.context.loginDevice().id,'device-1');
  assert.equal(h.context.loginDevice().id,'device-1');
  assert.equal(generated,1);
});

test('本地存储可用时沿用已保存的主题与设备编号', () => {
  const values=new Map([['dc_theme','dark'],['dc_device','existing-device']]);
  const code=section("const THEMES=['light','dark'];", 'const actionLabels=')+
    section('let webDeviceId=null;', 'function bindPasswordToggle(');
  const h=harness();
  h.context.localStorage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  h.context.navigator={platform:'Browser'};
  vm.runInContext(code,h.context);
  assert.equal(vm.runInContext('theme',h.context),'dark');
  assert.equal(h.context.loginDevice().id,'existing-device');
  h.context.writeLocalSetting('dc_theme','light');
  assert.equal(values.get('dc_theme'),'light');
});
