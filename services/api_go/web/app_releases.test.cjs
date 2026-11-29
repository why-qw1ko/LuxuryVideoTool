const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'static/app-releases.js'), 'utf8');
const release = {id: 'release-1', versionCode: 2, versionName: '1.1', packageName: 'com.buleng.luxuryvideo',
  sha256: 'a'.repeat(64), size: 1024 * 1024, changelog: '修复播放问题', forceUpdate: false,
  downloadUrl: '/api/v1/app/android/releases/release-1/apk', publishedAt: '2026-11-27T08:00:00Z'};
const draft = {...release, id: 'draft-2', versionCode: 3, versionName: '1.2', publishedAt: ''};
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(data = {draft, release}) {
  const nodes = new Map(), requests = [], confirmations = [], uploads = [];
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: '', textContent: '', innerHTML: '', checked: false, disabled: false, files: [], attributes: {}, listeners: {},
      classList: {toggle() {}},
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener(name, callback) { this.listeners[name] = callback; },
    });
    return nodes.get(selector);
  }
  class TestXHR {
    constructor() { this.upload = {}; this.headers = {}; uploads.push(this); }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send(body) { this.body = body; }
    abort() { this.aborted = true; this.onabort?.(); }
    respond(status, data) { this.status = status; this.responseText = JSON.stringify(data); this.onload(); }
  }
  class TestFormData {
    constructor() { this.values = []; }
    append(name, value) { this.values.push([name, value]); }
  }
  const context = vm.createContext({
    $: node, adminOpen: true, adminCurrentView: 'releases', sessionEpoch: 1,
    session: {accessToken: 'token-1', user: {id: 'admin-1', role: 'admin'}},
    AbortController, URL, setTimeout, clearTimeout, XMLHttpRequest: TestXHR, FormData: TestFormData,
    document: {createElement: tagName => ({tagName, className: '', innerHTML: ''})},
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
    fmtDate: String, show(selector, visible) { node(selector).visible = visible; },
    confirmDialog(options) { confirmations.push(options); return context.confirmed; },
    confirmed: true,
    async refreshSession() { context.session.accessToken = 'token-2'; return true; },
    api(url, options) { return new Promise((resolve, reject) => requests.push({url, options, resolve, reject})); },
  });
  vm.runInContext(source, context);
  context.bindAdminReleases();
  context.renderAdminReleases(data);
  return {
    context, node, requests, confirmations, uploads,
    edit(notes) {
      node('#admin-release-changelog').value = notes;
      node('#admin-release-changelog').listeners.input();
    },
    selectFile(file) { node('#admin-release-apk').files = [file]; node('#admin-release-apk').listeners.change(); },
  };
}

test('后台发版入口与独立资源连接，版本身份只读且文案安全转义', () => {
  const html = fs.readFileSync(path.join(__dirname, 'static/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, 'static/app.js'), 'utf8');
  assert.match(html, /data-admin-view="releases"/);
  assert.match(html, /src="\/app-releases\.js" defer/);
  assert.match(html, /href="\/css\/app-releases\.css"/);
  assert.match(app, /name==='releases'.*loadAdminReleases/);
  assert.doesNotMatch(html, /<input[^>]+name="version(?:Code|Name)"/);
  assert.doesNotMatch(html, /admin-release-force|发布后要求旧版本更新/);
  for (const id of ['admin-release-policy', 'admin-release-browser', 'admin-release-browser-url', 'admin-release-in-app-url', 'admin-release-push-disabled']) assert.match(html, new RegExp(`id="${id}"`));
  const h = harness({draft: {...draft, versionName: '<img src=x>'}, release});
  assert.match(h.node('#admin-release-draft').innerHTML, /&lt;img src=x>/);
  assert.equal(h.node('#admin-release-download').attributes.href, release.downloadUrl);
  h.context.renderAdminReleases({draft, release: {...release, downloadUrl: 'https://other.example/app.apk'}});
  assert.equal(h.node('#admin-release-download').attributes.href, undefined);
});

test('修改草稿后必须先保存，保存携带所编辑的包身份且请求去重', async () => {
  const h = harness();
  h.edit('新的更新说明', true);
  assert.equal(h.node('#admin-release-publish').disabled, true);
  await h.context.publishAdminRelease();
  assert.equal(h.requests.length, 0);
  const saving = h.context.saveAdminReleaseDraft();
  await h.context.saveAdminReleaseDraft();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].url, '/api/v1/admin/app/android/release');
  assert.deepEqual(JSON.parse(h.requests[0].options.body), {
    draftId: draft.id, versionCode: 3, versionName: '1.2', changelog: '新的更新说明',
  });
  h.requests[0].resolve({draft: {...draft, changelog: '新的更新说明', forceUpdate: true}, release});
  await saving;
  assert.equal(h.node('#admin-release-publish').disabled, false);
  assert.equal(h.node('#admin-release-draft-fields').disabled, false);
});

test('发布确认发送审核过的草稿与线上快照，重复点击不会重复发布', async () => {
  const h = harness({draft: {...draft, forceUpdate: true}, release});
  const publishing = h.context.publishAdminRelease();
  await tick();
  await h.context.publishAdminRelease();
  assert.equal(h.confirmations.length, 1);
  assert.equal(h.confirmations[0].danger, false);
  assert.match(h.confirmations[0].message, /沿用下列线上更新策略/);
  assert.match(h.confirmations[0].fields.innerHTML, /修复播放问题/);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].url, '/api/v1/admin/app/android/publish');
  assert.deepEqual(JSON.parse(h.requests[0].options.body), {draftId: draft.id, expected: {draft: {...draft, forceUpdate: true}, release}});
  h.requests[0].resolve({draft, release: {...draft, publishedAt: '2026-11-27T09:00:00Z'}});
  await publishing;
  assert.match(h.node('#admin-release-status').textContent, /已发布/);
});

test('确认期间离开页面或切换账号，不会继续发布或重用新账号权限', async () => {
  for (const change of ['page', 'session']) {
    const h = harness();
    let confirm;
    h.context.confirmDialog = () => new Promise(resolve => { confirm = resolve; });
    const publishing = h.context.publishAdminRelease();
    if (change === 'page') h.context.adminCurrentView = 'jobs';
    else { h.context.sessionEpoch++; h.context.session = {user: {id: 'admin-2', role: 'admin'}}; }
    h.context.resetAdminReleases();
    confirm(true);
    await publishing;
    assert.equal(h.requests.length, 0);
  }
});

test('发布确认展示实际下载策略、链接及转义后的完整更新内容', async () => {
  const savedDraft = {...draft, changelog: '第一行\n<script>危险内容</script>\n最后一行'};
  const savedRelease = {...release, forceUpdate: true, browserDownload: true, pushDisabled: true,
    inAppDownloadUrl: 'https://cdn.example/new.apk', browserDownloadUrl: 'https://downloads.example/new.apk'};
  const h = harness({draft: savedDraft, release: savedRelease});
  h.context.confirmed = false;
  await h.context.publishAdminRelease();
  const confirmation = h.confirmations[0];
  assert.equal(confirmation.danger, false);
  assert.match(confirmation.message, /客户端下次检查时获取/);
  assert.match(confirmation.fields.innerHTML, /仅浏览器下载/);
  assert.match(confirmation.fields.innerHTML, /取消推送期间不生效/);
  assert.match(confirmation.fields.innerHTML, /https:\/\/cdn.example\/new.apk/);
  assert.match(confirmation.fields.innerHTML, /https:\/\/downloads.example\/new.apk/);
  assert.match(confirmation.fields.innerHTML, /第一行\n&lt;script>危险内容&lt;\/script>\n最后一行/);
  assert.equal(h.requests.length, 0);
});

test('首次发布传递空线上快照，发布冲突保留已确认的编辑供重新加载', async () => {
  const h = harness({draft, release: null});
  const publishing = h.context.publishAdminRelease();
  await tick();
  assert.deepEqual(JSON.parse(h.requests[0].options.body), {draftId: draft.id, expected: {draft, release: null}});
  h.requests[0].reject(new Error('版本已被其他操作修改，请重新加载后操作'));
  await publishing;
  assert.match(h.node('#admin-release-status').textContent, /重新加载/);
  assert.match(h.node('#admin-release-draft').innerHTML, /1.2/);
  assert.equal(h.node('#admin-release-publish').disabled, false);
});

test('旧页面响应取消后不能覆盖新页面或已退出账号的状态', async () => {
  const h = harness();
  const loading = h.context.loadAdminReleases();
  h.context.resetAdminReleases();
  h.context.sessionEpoch++;
  assert.equal(h.requests[0].options.signal.aborted, true);
  h.requests[0].resolve({draft, release});
  await loading;
  assert.match(h.node('#admin-release-published').innerHTML, /尚未发布/);
  assert.equal(h.node('#admin-release-policy-fields').disabled, true);
});

test('当前强制策略独立保存，不丢同一草稿尚未保存的编辑', async () => {
  const h = harness();
  h.edit('未保存说明', true);
  h.node('#admin-release-policy').checked = true;
  const saving = h.context.saveAdminReleasePolicy();
  await tick();
  assert.equal(h.confirmations.length, 1);
  assert.deepEqual(JSON.parse(h.requests[0].options.body), {releaseId: release.id, forceUpdate: true, browserDownload: false, browserDownloadUrl: '', inAppDownloadUrl: '', pushDisabled: false});
  h.requests[0].resolve({draft, release: {...release, forceUpdate: true}});
  await saving;
  assert.equal(h.node('#admin-release-changelog').value, '未保存说明');
  assert.equal(h.node('#admin-release-publish').disabled, true);
  assert.equal(h.node('#admin-release-policy').checked, true);
  assert.equal(h.node('#admin-release-policy-label').textContent, '当前已开启强制更新');
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
});

test('线上强制开关显示待保存状态，改回原值不提交也不允许重复保存', () => {
  const h = harness();
  assert.equal(h.node('#admin-release-policy-label').textContent, '当前未开启强制更新');
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
  h.node('#admin-release-policy').checked = true;
  h.node('#admin-release-policy').listeners.change();
  assert.equal(h.node('#admin-release-policy-label').textContent, '开启强制更新（待保存）');
  assert.equal(h.node('#admin-release-policy-save').disabled, false);
  assert.equal(h.requests.length, 0);
  h.node('#admin-release-policy').checked = false;
  h.node('#admin-release-policy').listeners.change();
  assert.equal(h.node('#admin-release-policy-label').textContent, '当前未开启强制更新');
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
  h.context.renderAdminReleases({draft, release: {...release, forceUpdate: true}});
  h.node('#admin-release-policy').checked = false;
  h.node('#admin-release-policy').listeners.change();
  assert.equal(h.node('#admin-release-policy-label').textContent, '关闭强制更新（待保存）');
  assert.equal(h.node('#admin-release-policy-save').disabled, false);
});

test('开关保存失败恢复最后确认的线上状态并保留草稿编辑', async () => {
  for (const originalForce of [false, true]) {
    const h = harness({draft, release: {...release, forceUpdate: originalForce}});
    h.edit('保留未保存说明', true);
    h.node('#admin-release-policy').checked = !originalForce;
    h.node('#admin-release-policy').listeners.change();
    const saving = h.context.saveAdminReleasePolicy();
    await tick();
    assert.equal(h.node('#admin-release-policy-save').disabled, true);
    h.requests[0].reject(new Error('策略保存失败，请重新加载'));
    await saving;
    assert.equal(h.node('#admin-release-policy').checked, originalForce);
    assert.equal(h.node('#admin-release-policy-label').textContent, originalForce ? '当前已开启强制更新' : '当前未开启强制更新');
    assert.equal(h.node('#admin-release-policy-save').disabled, true);
    assert.equal(h.node('#admin-release-changelog').value, '保留未保存说明');
      assert.match(h.node('#admin-release-status').textContent, /策略保存失败/);
  }
});

test('旧页面策略请求失败不能回滚新页面的开关', async () => {
  const h = harness();
  h.node('#admin-release-policy').checked = true;
  const saving = h.context.saveAdminReleasePolicy();
  await tick();
  h.context.resetAdminReleases();
  h.context.sessionEpoch++;
  h.context.renderAdminReleases({draft, release: {...release, id: 'new-release', forceUpdate: true}});
  h.requests[0].reject(new Error('旧页面请求取消'));
  await saving;
  assert.equal(h.node('#admin-release-policy').checked, true);
  assert.equal(h.node('#admin-release-policy-label').textContent, '当前已开启强制更新');
  assert.equal(h.node('#admin-release-status').textContent, '');
});

test('另一管理员替换草稿时不会把旧包的未保存说明套到新包', async () => {
  const h = harness();
  h.edit('旧包未保存说明', true);
  h.node('#admin-release-policy').checked = true;
  const saving = h.context.saveAdminReleasePolicy();
  await tick();
  h.requests[0].resolve({draft: {...draft, id: 'other-draft', changelog: '新包说明'}, release: {...release, forceUpdate: true}});
  await saving;
  assert.equal(h.node('#admin-release-changelog').value, '新包说明');
  assert.equal(h.node('#admin-release-publish').disabled, false);
});

test('关闭强制更新无需重复确认，取消开启不会调用政策接口', async () => {
  const h = harness({draft, release: {...release, forceUpdate: true}});
  h.node('#admin-release-policy').checked = false;
  const disabling = h.context.saveAdminReleasePolicy();
  assert.equal(h.confirmations.length, 0);
  h.requests[0].resolve({draft, release});
  await disabling;
  assert.equal(h.node('#admin-release-policy').checked, false);
  assert.equal(h.node('#admin-release-policy-label').textContent, '当前未开启强制更新');
  h.context.confirmed = false;
  h.node('#admin-release-policy').checked = true;
  await h.context.saveAdminReleasePolicy();
  assert.equal(h.requests.length, 1);
  assert.equal(h.node('#admin-release-policy').checked, false);
  assert.equal(h.node('#admin-release-policy-label').textContent, '当前未开启强制更新');
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
});

test('APK 使用 multipart 上传及真实进度，不添加 JSON Content-Type', async () => {
  const h = harness({draft: null, release});
  const file = {name: 'app-release.apk', size: 1024};
  h.selectFile(file);
  const upload = h.context.uploadAdminRelease();
  assert.equal(h.uploads.length, 1);
  const xhr = h.uploads[0];
  assert.equal(xhr.url, '/api/v1/admin/app/android/apk');
  assert.deepEqual(xhr.headers, {Authorization: 'Bearer token-1'});
  assert.deepEqual(xhr.body.values, [['apk', file]]);
  xhr.upload.onprogress({lengthComputable: true, loaded: 512, total: 1024});
  assert.equal(h.node('#admin-release-progress').value, 50);
  xhr.respond(200, {draft, release});
  await upload;
  assert.equal(h.node('#admin-release-progress').value, 100);
  assert.match(h.node('#admin-release-status').textContent, /APK 已上传/);
});

test('上传校验拒绝超限或非 APK，现有草稿被替换前可以取消', async () => {
  const h = harness();
  for (const file of [{name: 'app.zip', size: 10}, {name: 'big.apk', size: 256 * 1024 * 1024 + 1}]) {
    h.selectFile(file);
    await h.context.uploadAdminRelease();
  }
  assert.equal(h.uploads.length, 0);
  h.context.confirmed = false;
  h.selectFile({name: 'app.apk', size: 1024});
  await h.context.uploadAdminRelease();
  assert.equal(h.confirmations.length, 1);
  assert.equal(h.uploads.length, 0);
});

test('上传遇到401仅同会话续期重试，账号变化后不重传旧文件', async () => {
  for (const changed of [false, true]) {
    const h = harness({draft: null, release});
    h.selectFile({name: 'app.apk', size: 1024});
    h.context.refreshSession = async () => {
      if (changed) { h.context.sessionEpoch++; h.context.resetAdminReleases(); }
      else h.context.session.accessToken = 'token-2';
      return true;
    };
    const uploading = h.context.uploadAdminRelease();
    h.uploads[0].respond(401, {error: {code: 'AUTH_TOKEN_EXPIRED'}});
    await tick();
    if (!changed) {
      assert.equal(h.uploads.length, 2);
      assert.equal(h.uploads[1].headers.Authorization, 'Bearer token-2');
      h.uploads[1].respond(200, {draft, release});
    } else assert.equal(h.uploads.length, 1);
    await uploading;
  }
});

test('上传中离开取消请求，失败或草稿冲突保留编辑供重试', async () => {
  const h = harness({draft: null, release});
  h.selectFile({name: 'app.apk', size: 1024});
  const uploading = h.context.uploadAdminRelease();
  h.context.resetAdminReleases();
  await uploading;
  assert.equal(h.uploads[0].aborted, true);
  h.context.renderAdminReleases({draft, release});
  h.edit('需要保留的编辑');
  const saving = h.context.saveAdminReleaseDraft();
  h.requests[0].reject(new Error('草稿已被替换，请重新加载'));
  await saving;
  assert.equal(h.node('#admin-release-changelog').value, '需要保留的编辑');
  assert.equal(h.node('#admin-release-publish').disabled, true);
  assert.match(h.node('#admin-release-status').textContent, /重新加载/);
});


test('旧发布响应缺少新策略字段时保持应用内下载、空链接和正常推送', () => {
  const h = harness();
  assert.equal(h.node('#admin-release-browser').checked, false);
  assert.equal(h.node('#admin-release-browser-url').value, '');
  assert.equal(h.node('#admin-release-push-disabled').checked, false);
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
  assert.match(h.node('#admin-release-browser-label').textContent, /应用内下载/);
  assert.match(h.node('#admin-release-push-label').textContent, /正常推送/);
});

test('三项开关与浏览器链接统一保存，取消推送优先且保留草稿编辑', async () => {
  const h = harness();
  h.edit('保留草稿说明');
  h.node('#admin-release-policy').checked = true;
  h.node('#admin-release-browser').checked = true;
  h.node('#admin-release-browser-url').value = '  https://downloads.example/app.apk?v=3  ';
  h.node('#admin-release-push-disabled').checked = true;
  h.node('#admin-release-browser-url').listeners.input();
  assert.equal(h.node('#admin-release-policy-save').disabled, false);
  assert.match(h.node('#admin-release-browser-label').textContent, /待保存/);
  assert.match(h.node('#admin-release-push-label').textContent, /待保存/);
  const saving = h.context.saveAdminReleasePolicy();
  assert.equal(h.confirmations.length, 0);
  const policy = {forceUpdate: true, browserDownload: true, browserDownloadUrl: 'https://downloads.example/app.apk?v=3', inAppDownloadUrl: '', pushDisabled: true};
  assert.deepEqual(JSON.parse(h.requests[0].options.body), {releaseId: release.id, ...policy});
  h.requests[0].resolve({draft, release: {...release, ...policy}});
  await saving;
  assert.equal(h.node('#admin-release-browser').checked, true);
  assert.equal(h.node('#admin-release-browser-url').value, policy.browserDownloadUrl);
  assert.equal(h.node('#admin-release-push-disabled').checked, true);
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
  assert.equal(h.node('#admin-release-changelog').value, '保留草稿说明');
  assert.equal(h.node('#admin-release-publish').disabled, true);
  assert.match(h.node('#admin-release-status').textContent, /取消更新推送/);
  assert.equal(h.node('#admin-release-download').attributes.href, release.downloadUrl);
});

test('只修改浏览器链接也可保存，失败恢复所有已保存策略', async () => {
  const saved = {...release, browserDownload: true, browserDownloadUrl: 'https://old.example/app.apk', pushDisabled: true};
  const h = harness({draft, release: saved});
  h.node('#admin-release-browser-url').value = 'https://new.example/app.apk';
  h.node('#admin-release-browser-url').listeners.input();
  assert.equal(h.node('#admin-release-policy-save').disabled, false);
  h.node('#admin-release-browser').checked = false;
  h.node('#admin-release-push-disabled').checked = false;
  const saving = h.context.saveAdminReleasePolicy();
  h.requests[0].reject(new Error('链接保存失败'));
  await saving;
  assert.equal(h.node('#admin-release-browser').checked, true);
  assert.equal(h.node('#admin-release-browser-url').value, saved.browserDownloadUrl);
  assert.equal(h.node('#admin-release-push-disabled').checked, true);
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
});

test('清空浏览器链接可恢复使用原 APK，空白不构成策略变化', async () => {
  const h = harness({draft, release: {...release, browserDownloadUrl: 'https://old.example/app.apk'}});
  h.node('#admin-release-browser-url').value = '   ';
  h.node('#admin-release-browser-url').listeners.input();
  const saving = h.context.saveAdminReleasePolicy();
  assert.equal(JSON.parse(h.requests[0].options.body).browserDownloadUrl, '');
  h.requests[0].resolve({draft, release});
  await saving;
  h.node('#admin-release-browser-url').value = '   ';
  h.node('#admin-release-browser-url').listeners.input();
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
});

test('浏览器链接拒绝非HTTP(S)、缺主机、凭据、控制字符及超长输入', async () => {
  for (const value of ['javascript:alert(1)', '//example.com/app.apk', 'file:///tmp/app.apk', 'https://',
    'https://user:password@example.com/app.apk', 'https://example.com/a b.apk', 'https://example.com/a\nb.apk',
    'https://example.com/\\app.apk', 'https://example.com/' + 'a'.repeat(2048)]) {
    const h = harness();
    h.node('#admin-release-browser-url').value = value;
    await h.context.saveAdminReleasePolicy();
    assert.equal(h.requests.length, 0, value);
    assert.equal(h.confirmations.length, 0, value);
    assert.match(h.node('#admin-release-status').textContent, /有效 HTTP\(S\)/);
  }
});

test('取消开启强制策略会恢复全部编辑，恢复已取消的强制推送需要确认', async () => {
  const h = harness({draft, release: {...release, forceUpdate: true, pushDisabled: true}});
  h.node('#admin-release-push-disabled').checked = false;
  h.node('#admin-release-browser').checked = true;
  h.node('#admin-release-browser-url').value = 'https://downloads.example/app.apk';
  h.context.confirmed = false;
  await h.context.saveAdminReleasePolicy();
  assert.equal(h.confirmations.length, 1);
  assert.equal(h.requests.length, 0);
  assert.equal(h.node('#admin-release-policy').checked, true);
  assert.equal(h.node('#admin-release-push-disabled').checked, true);
  assert.equal(h.node('#admin-release-browser').checked, false);
  assert.equal(h.node('#admin-release-browser-url').value, '');
});

test('发布继承线上策略，遗留草稿强制字段不影响发布确认', async () => {
  for (const pushDisabled of [false, true]) {
    const h = harness({draft: {...draft, forceUpdate: false}, release: {...release, forceUpdate: true, pushDisabled}});
    const publishing = h.context.publishAdminRelease();
    await tick();
    assert.equal(h.confirmations[0].danger, !pushDisabled);
    assert.match(h.confirmations[0].fields.innerHTML, pushDisabled ? /取消推送期间不生效/ : /开启，仅约束低版本客户端/);
    h.requests[0].resolve({draft, release: {...draft, forceUpdate: true, pushDisabled}});
    await publishing;
  }
});

test('保存草稿不会提交或覆盖线上策略，未保存策略需先保存再发布', async () => {
  const h = harness();
  h.edit('新说明');
  h.node('#admin-release-browser').checked = true;
  h.node('#admin-release-browser-url').value = 'https://downloads.example/app.apk';
  h.node('#admin-release-browser').listeners.change();
  const saving = h.context.saveAdminReleaseDraft();
  const body = JSON.parse(h.requests[0].options.body);
  assert.equal(Object.hasOwn(body, 'forceUpdate'), false);
  assert.equal(Object.hasOwn(body, 'browserDownload'), false);
  assert.equal(Object.hasOwn(body, 'browserDownloadUrl'), false);
  h.requests[0].resolve({draft: {...draft, changelog: '新说明'}, release});
  await saving;
  assert.equal(h.node('#admin-release-browser').checked, true);
  assert.equal(h.node('#admin-release-browser-url').value, 'https://downloads.example/app.apk');
  assert.equal(h.node('#admin-release-policy-save').disabled, false);
  assert.equal(h.node('#admin-release-publish').disabled, true);
  await h.context.publishAdminRelease();
  assert.equal(h.requests.length, 1);
  assert.match(h.node('#admin-release-status').textContent, /请先保存当前更新策略/);
});

test('旧策略成功响应不能覆盖新页面的三个开关和浏览器链接', async () => {
  const h = harness();
  h.node('#admin-release-browser').checked = true;
  const saving = h.context.saveAdminReleasePolicy();
  h.context.resetAdminReleases();
  h.context.sessionEpoch++;
  const next = {...release, id: 'release-new', forceUpdate: true, browserDownload: false,
    browserDownloadUrl: 'https://new.example/app.apk', pushDisabled: true};
  h.context.renderAdminReleases({draft, release: next});
  h.requests[0].resolve({draft, release: {...release, browserDownload: true}});
  await saving;
  assert.equal(h.node('#admin-release-policy').checked, true);
  assert.equal(h.node('#admin-release-browser').checked, false);
  assert.equal(h.node('#admin-release-browser-url').value, next.browserDownloadUrl);
  assert.equal(h.node('#admin-release-push-disabled').checked, true);
});


test('保存草稿遇到线上版本已变化，不把旧版的未保存策略套给新版本', async () => {
  const h = harness();
  h.edit('草稿说明');
  h.node('#admin-release-browser').checked = true;
  h.node('#admin-release-browser-url').value = 'https://old-policy.example/app.apk';
  const saving = h.context.saveAdminReleaseDraft();
  const next = {...release, id: 'release-new', browserDownloadUrl: 'https://new-policy.example/app.apk', pushDisabled: true};
  h.requests[0].resolve({draft, release: next});
  await saving;
  assert.equal(h.node('#admin-release-browser').checked, false);
  assert.equal(h.node('#admin-release-browser-url').value, next.browserDownloadUrl);
  assert.equal(h.node('#admin-release-push-disabled').checked, true);
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
});


test('旧包缺少应用内直链时留空，当前和草稿均展示上传 APK 大小', () => {
  const h = harness();
  assert.equal(h.node('#admin-release-in-app-url').value, '');
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
  assert.match(h.node('#admin-release-published').innerHTML, /1\.0 MB/);
  assert.match(h.node('#admin-release-draft').innerHTML, /1\.0 MB/);
});

test('应用内下载直链可独立保存并修剪两端空白，清空后恢复上传包地址', async () => {
  const h = harness();
  const directURL = 'https://cdn.example/app.apk?v=3';
  h.node('#admin-release-in-app-url').value = `  ${directURL}  `;
  h.node('#admin-release-in-app-url').listeners.input();
  assert.equal(h.node('#admin-release-policy-save').disabled, false);
  const saving = h.context.saveAdminReleasePolicy();
  assert.equal(h.confirmations.length, 0);
  assert.deepEqual(JSON.parse(h.requests[0].options.body), {releaseId: release.id, forceUpdate: false,
    browserDownload: false, browserDownloadUrl: '', inAppDownloadUrl: directURL, pushDisabled: false});
  h.requests[0].resolve({draft, release: {...release, inAppDownloadUrl: directURL}});
  await saving;
  assert.equal(h.node('#admin-release-in-app-url').value, directURL);
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
  assert.equal(h.node('#admin-release-download').attributes.href, release.downloadUrl);
  h.node('#admin-release-in-app-url').value = '';
  const clearing = h.context.saveAdminReleasePolicy();
  assert.equal(JSON.parse(h.requests[1].options.body).inAppDownloadUrl, '');
  h.requests[1].resolve({draft, release});
  await clearing;
  assert.equal(h.node('#admin-release-in-app-url').value, '');
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
});

test('应用内直链保存失败恢复已保存地址并保留草稿编辑', async () => {
  const directURL = 'https://cdn.example/original.apk';
  const h = harness({draft, release: {...release, inAppDownloadUrl: directURL}});
  h.edit('保留草稿说明');
  h.node('#admin-release-in-app-url').value = 'https://cdn.example/replacement.apk';
  const saving = h.context.saveAdminReleasePolicy();
  h.requests[0].reject(new Error('直链保存失败'));
  await saving;
  assert.equal(h.node('#admin-release-in-app-url').value, directURL);
  assert.equal(h.node('#admin-release-changelog').value, '保留草稿说明');
  assert.equal(h.node('#admin-release-policy-save').disabled, true);
});

test('应用内直链与浏览器链接采用相同校验，拒绝无效链接且不发请求', async () => {
  for (const value of ['javascript:alert(1)', '//example.com/app.apk', 'file:///tmp/app.apk', 'https://',
    'https://user:password@example.com/app.apk', 'https://example.com/a b.apk', 'https://example.com/a\nb.apk',
    'https://example.com/\\app.apk', 'https://example.com/' + 'a'.repeat(2048)]) {
    const h = harness();
    h.node('#admin-release-in-app-url').value = value;
    await h.context.saveAdminReleasePolicy();
    assert.equal(h.requests.length, 0, value);
    assert.equal(h.confirmations.length, 0, value);
    assert.match(h.node('#admin-release-status').textContent, /应用内下载直链.*有效 HTTP\(S\)/);
  }
  const h = harness();
  assert.equal(h.context.validAdminReleaseBrowserURL('http://cdn.example/app.apk'), true);
  assert.equal(h.context.validAdminReleaseBrowserURL('https://cdn.example/app.apk?version=3'), true);
});

test('保存草稿保留同版本的应用内直链编辑，新线上版本不会套用旧地址', async () => {
  for (const changed of [false, true]) {
    const h = harness();
    h.edit('新说明');
    h.node('#admin-release-in-app-url').value = 'https://edited.example/app.apk';
    const saving = h.context.saveAdminReleaseDraft();
    const next = changed ? {...release, id: 'release-new', inAppDownloadUrl: 'https://new.example/app.apk'} : release;
    h.requests[0].resolve({draft, release: next});
    await saving;
    assert.equal(h.node('#admin-release-in-app-url').value, changed ? next.inAppDownloadUrl : 'https://edited.example/app.apk');
    assert.equal(h.node('#admin-release-policy-save').disabled, changed);
  }
});

test('旧应用内直链响应不能覆盖新页面地址，取消开启强制更新恢复已保存直链', async () => {
  const h = harness({draft, release: {...release, inAppDownloadUrl: 'https://saved.example/app.apk'}});
  h.node('#admin-release-in-app-url').value = 'https://edited.example/app.apk';
  const saving = h.context.saveAdminReleasePolicy();
  h.context.resetAdminReleases();
  h.context.sessionEpoch++;
  h.context.renderAdminReleases({draft, release: {...release, id: 'release-new', inAppDownloadUrl: 'https://new.example/app.apk'}});
  h.requests[0].resolve({draft, release: {...release, inAppDownloadUrl: 'https://edited.example/app.apk'}});
  await saving;
  assert.equal(h.node('#admin-release-in-app-url').value, 'https://new.example/app.apk');
  h.node('#admin-release-in-app-url').value = 'https://cancelled.example/app.apk';
  h.node('#admin-release-policy').checked = true;
  h.context.confirmed = false;
  await h.context.saveAdminReleasePolicy();
  assert.equal(h.node('#admin-release-in-app-url').value, 'https://new.example/app.apk');
  assert.equal(h.requests.length, 1);
});


test('两个下载链接拒绝Java URI不接受的原始字符，允许正确百分号编码', async () => {
  for (const selector of ['#admin-release-in-app-url', '#admin-release-browser-url']) {
    for (const code of [60, 62, 34, 123, 125, 124, 92, 94, 96]) {
      const h = harness();
      const value = `https://cdn.example/app${String.fromCharCode(code)}1.apk`;
      h.node(selector).value = value;
      await h.context.saveAdminReleasePolicy();
      assert.equal(h.requests.length, 0, value);
      assert.match(h.node('#admin-release-status').textContent, /有效 HTTP\(S\)/);
    }
  }
  const h = harness();
  for (const value of ['https://cdn.example/app%7B1%7D.apk', 'https://cdn.example/app.apk?filter=%7B%22v%22%3A1%7D',
    'https://[::1]/app.apk']) assert.equal(h.context.validAdminReleaseBrowserURL(value), true, value);
});

test('上传APK保留同线上版本的未保存策略，线上版本变更时采用新版本策略', async () => {
  for (const changed of [false, true]) {
    const h = harness({draft: null, release});
    h.node('#admin-release-policy').checked = true;
    h.node('#admin-release-browser').checked = true;
    h.node('#admin-release-push-disabled').checked = true;
    h.node('#admin-release-in-app-url').value = 'https://edited.example/direct.apk';
    h.node('#admin-release-browser-url').value = 'https://edited.example/browser';
    h.selectFile({name: 'app.apk', size: 1024});
    const uploading = h.context.uploadAdminRelease();
    const next = changed ? {...release, id: 'release-new', inAppDownloadUrl: 'https://new.example/direct.apk',
      browserDownloadUrl: 'https://new.example/browser'} : release;
    h.uploads[0].respond(200, {draft, release: next});
    await uploading;
    assert.equal(h.node('#admin-release-policy').checked, !changed);
    assert.equal(h.node('#admin-release-browser').checked, !changed);
    assert.equal(h.node('#admin-release-push-disabled').checked, !changed);
    assert.equal(h.node('#admin-release-in-app-url').value, changed ? next.inAppDownloadUrl : 'https://edited.example/direct.apk');
    assert.equal(h.node('#admin-release-browser-url').value, changed ? next.browserDownloadUrl : 'https://edited.example/browser');
    assert.equal(h.node('#admin-release-policy-save').disabled, changed);
    assert.equal(h.node('#admin-release-publish').disabled, !changed);
    if (!changed) assert.match(h.node('#admin-release-status').textContent, /请保存更新日志和当前策略后发布/);
  }
});
