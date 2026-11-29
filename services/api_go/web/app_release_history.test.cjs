const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'static/app-release-history.js'), 'utf8');
const release = {id: 'release-a', versionName: '1.1.4', versionCode: 5, size: 1048576,
  changelog: '第一行\n<script>更新内容</script>\n最后一行', publishedAt: '2026-11-29T05:31:39Z',
  downloadUrl: '/api/v1/app/android/releases/release-a/apk'};
const entry = {id: 8, release};
const previous = {id: 7, release: {...release, id: 'release-b', versionName: '1.1.3', versionCode: 4}};
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(data = {items: [entry, previous], total: 2, page: 1, pageSize: 20}) {
  const nodes = new Map(), requests = [], confirmations = [];
  function node(selector) {
    if (!nodes.has(selector)) {
      const classes = new Set();
      nodes.set(selector, {innerHTML: '', textContent: '', disabled: false, inert: false,
        attributes: {}, listeners: {}, dataset: {}, scrollTop: 0,
        classList: {
          toggle(name, enabled) { if (enabled ?? !classes.has(name)) classes.add(name); else classes.delete(name); },
          add(name) { classes.add(name); }, remove(name) { classes.delete(name); },
          contains(name) { return classes.has(name); },
        },
        setAttribute(name, value) { this.attributes[name] = value; },
        replaceChildren() { this.innerHTML = ''; },
        querySelector() { return null; },
        addEventListener(name, callback) { this.listeners[name] = callback; },
        focus() { this.focused = true; },
      });
    }
    return nodes.get(selector);
  }
  const context = vm.createContext({
    $: node, document: {querySelectorAll: () => []}, AbortController, setTimeout, clearTimeout,
    adminOpen: true, adminCurrentView: 'release-history', sessionEpoch: 1,
    session: {user: {id: 'admin-a', role: 'admin'}}, androidReleaseBase: '/api/v1/admin/app/android',
    initialHistory: data,
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
    icon: () => '<svg></svg>', fmtDate: String, releaseSize: size => `${size} B`,
    releaseMetadataHTML: () => '<dl></dl>', skeletonRows: () => '<div>加载中</div>',
    show(selector, visible) { node(selector).visible = visible; node(selector).classList.toggle('hidden', !visible); },
    renderPager(target, page, pages, change, options) { target.pager = {page, pages, change, options}; },
    confirmDialog(options) { confirmations.push(options); return context.confirmed; }, confirmed: true,
    api(url, options) { return new Promise((resolve, reject) => requests.push({url, options, resolve, reject})); },
  });
  vm.runInContext(source + '\nadminReleaseHistoryData=initialHistory;adminReleaseHistoryLoaded=true;', context);
  context.bindAdminReleaseHistory();
  context.renderAdminReleaseHistory();
  return {context, node, requests, confirmations};
}

test('列表与时间轴切换展示时间版本及完整日志，内容保持转义与分页', () => {
  const h = harness();
  assert.match(h.node('#admin-release-history-list').innerHTML, /release-history-summary/);
  h.context.setAdminReleaseHistoryView('timeline');
  const html = h.node('#admin-release-history-list').innerHTML;
  assert.match(html, /<ol class="release-history-timeline"/);
  assert.match(html, /<time[^>]+datetime="2026-11-29T05:31:39Z"/);
  assert.match(html, /1.1.4/);
  assert.match(html, /第一行\n&lt;script>更新内容&lt;\/script>\n最后一行/);
  assert.match(html, /release-history-timeline-notes/);
  assert.equal(h.node('#admin-release-history-view-timeline').attributes['aria-pressed'], 'true');
  assert.equal(h.node('#admin-release-history-pager').pager.pages, 1);
  assert.equal(h.requests.length, 0);
  h.context.setAdminReleaseHistoryView('list');
  assert.doesNotMatch(h.node('#admin-release-history-list').innerHTML, /<ol/);
});

test('取消历史删除不发送请求，确认明确记录与安装包的不同留存行为', async () => {
  const h = harness();
  h.context.confirmed = false;
  await h.context.deleteAdminReleaseHistory(entry.id);
  assert.equal(h.requests.length, 0);
  assert.match(h.confirmations[0].message, /APK 文件仍保留，不释放安装包空间/);
  assert.match(h.confirmations[0].message, /当前线上版本、草稿和其他历史记录不受影响/);
  assert.equal(h.node('#admin-release-history-refresh').disabled, false);
  assert.match(h.node('#admin-release-history-list').innerHTML, /1.1.4/);
});

test('删除最后一页唯一记录后退回有效页，详情退出并保留时间轴模式', async () => {
  const h = harness({items: [entry], total: 2, page: 2, pageSize: 1});
  h.context.setAdminReleaseHistoryView('timeline');
  h.context.showAdminReleaseHistoryDetail(entry.id);
  const deleting = h.context.deleteAdminReleaseHistory(entry.id);
  await tick();
  assert.equal(h.requests[0].url, '/api/v1/admin/app/android/history/8');
  assert.equal(h.requests[0].options.method, 'DELETE');
  h.requests[0].resolve({deleted: true});
  await tick();
  assert.equal(h.requests[1].url, '/api/v1/admin/app/android/history?page=1&pageSize=1');
  h.requests[1].resolve({items: [previous], total: 1, page: 1, pageSize: 1});
  await deleting;
  assert.equal(h.node('#admin-release-history-detail').visible, false);
  assert.match(h.node('#admin-release-history-list').innerHTML, /<ol/);
  assert.doesNotMatch(h.node('#admin-release-history-list').innerHTML, /data-release-history-delete="8"/);
  assert.match(h.node('#admin-release-history-status').textContent, /已删除，APK 已保留/);
});

test('删除失败保留当前记录并恢复操作按钮', async () => {
  const h = harness();
  const deleting = h.context.deleteAdminReleaseHistory(entry.id);
  await tick();
  h.requests[0].reject(new Error('服务器暂时不可用'));
  await deleting;
  assert.match(h.node('#admin-release-history-list').innerHTML, /data-release-history-delete="8"/);
  assert.match(h.node('#admin-release-history-status').textContent, /服务器暂时不可用/);
  assert.equal(h.node('#admin-release-history-refresh').disabled, false);
  assert.equal(h.requests.length, 1);
});

test('确认期间切换账号不会发送删除请求', async () => {
  const h = harness();
  let accept;
  h.context.confirmDialog = () => new Promise(resolve => { accept = resolve; });
  const deleting = h.context.deleteAdminReleaseHistory(entry.id);
  h.context.sessionEpoch++;
  h.context.resetAdminReleaseHistory();
  accept(true);
  await deleting;
  assert.equal(h.requests.length, 0);
  assert.equal(h.node('#admin-release-history-list').innerHTML, '');
});

test('离开历史页后迟到的删除响应不会重新加载或污染新页面', async () => {
  const h = harness();
  const deleting = h.context.deleteAdminReleaseHistory(entry.id);
  await tick();
  h.context.adminCurrentView = 'jobs';
  h.context.resetAdminReleaseHistory();
  assert.equal(h.requests[0].options.signal.aborted, true);
  h.requests[0].resolve({deleted: true});
  await deleting;
  assert.equal(h.requests.length, 1);
  assert.equal(h.node('#admin-release-history-list').innerHTML, '');
});

test('时间轴加载仍按页请求，刷新期间禁用展示切换', async () => {
  const h = harness();
  h.context.setAdminReleaseHistoryView('timeline');
  const loading = h.context.loadAdminReleaseHistory(2, 1);
  assert.equal(h.node('#admin-release-history-view-list').disabled, true);
  h.context.setAdminReleaseHistoryView('list');
  h.requests[0].resolve({items: [previous], total: 2, page: 2, pageSize: 1});
  await loading;
  assert.match(h.node('#admin-release-history-list').innerHTML, /<ol/);
  assert.equal(h.node('#admin-release-history-pager').pager.page, 2);
  assert.equal(h.node('#admin-release-history-view-list').disabled, false);
});
