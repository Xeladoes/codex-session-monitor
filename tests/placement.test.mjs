/* 用最小 DOM 替身验证会话隔离和 CSS 像素几何，不需客户端或浏览器依赖。
 * 从项目根运行 node --test tests/placement.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import {locate, locateAll} from '../src/placement.js';

const A = '01234567-89ab-7cde-8000-000000000001';
const B = '01234567-89ab-7cde-8000-000000000002';
const ID = 'data-above-composer-conversation-id';
const NAV = 'data-composer-navigation-target';
const ROOT = {'data-codex-composer-root': '', 'data-composer-placement': 'thread'};
const ROW = 'data-app-action-sidebar-thread-';

function element(parent, attrs = {}, rect = [0, 0, 0, 0], tag = 'div') {
  const el = {
    attrs: {...attrs}, children: [], rect, innerText: '',
    getAttribute(name) { return this.attrs[name] ?? null; },
    matches(selector) {
      return selector.split(',').some(part => {
        const match = /^(\w*)\[([\w-]+)(?:="([^"]*)"( i)?)?\]$/.exec(part);
        if (!match) return part === tag;
        const [, type, key, value, insensitive] = match;
        if ((type && type !== tag) || !(key in this.attrs)) return false;
        return value === undefined || value === (insensitive ? this.attrs[key]?.toLowerCase() : this.attrs[key]);
      });
    },
    querySelectorAll(selector) {
      return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
    },
    closest(selector) { return this.matches(selector) ? this : parent?.closest(selector) ?? null; },
    contains(child) { return child === this || this.children.some(node => node.contains(child)); },
    checkVisibility() { return !this.invisible && (!parent || parent.checkVisibility()); },
    getBoundingClientRect() {
      const [left, top, width, height] = this.rect;
      return {left, top, width, height, right: left + width, bottom: top + height};
    },
  };
  parent?.children.push(el);
  return el;
}

function fixture() {
  const doc = element(null);
  doc.hasFocus = () => true;
  doc.defaultView = {innerWidth: 900, innerHeight: 600};
  doc.defaultView.top = doc.defaultView;
  doc.documentElement = {clientWidth: 900, clientHeight: 600};
  const root = element(doc, ROOT, [50, 400, 800, 180]);
  const marker = element(root, {[ID]: A, 'data-above-composer-portal': 'true'});
  marker.invisible = true;
  const leading = element(root, {'data-composer-leading-controls': 'true'}, [70, 520, 500, 40]);
  const permission = element(leading, {}, [80, 530, 100, 24], 'button');
  permission.innerText = '完全访问';
  const model = element(leading, {}, [550, 530, 80, 24], 'button');
  const row = (id = A) => element(doc, {
    [`${ROW}active`]: 'true', [`${ROW}kind`]: 'local', [`${ROW}host-id`]: 'local', [`${ROW}id`]: id,
  }, [5, 10, 120, 30]);
  return {doc, root, marker, leading, permission, model, row};
}

test('空隐藏 portal 可提供 ID，所选会话和外部 portal 不参与定位', () => {
  const {doc, root, leading, permission, row} = fixture();
  Object.assign(row(B).attrs, {[`${ROW}active`]: 'false', [`${ROW}selected`]: 'true'});
  element(doc, {[ID]: B});
  const before = JSON.stringify(root);
  assert.deepEqual(locate(doc), {threadId: A, composer: root, leading, permission, left: 186, centerY: 542, width: 358});
  assert.equal(JSON.stringify(root), before);
});

test('本地新会话侧栏别名不覆盖 portal 提供的当前 task ID', () => {
  const {doc, row} = fixture();
  row('local:client-new-thread:00000000-0000-4000-8000-000000000003');
  assert.equal(locate(doc).threadId, A);
});

test('A → B → A 切换中两个来源不一致时立刻隐藏', () => {
  const {doc, marker, row} = fixture();
  const active = row(`local:${A}`);
  assert.equal(locate(doc).threadId, A);
  marker.attrs[ID] = `local:${B.toUpperCase()}`;
  assert.equal(locate(doc), null);
  active.attrs[`${ROW}id`] = B;
  assert.equal(locate(doc).threadId, B);
  active.attrs[`${ROW}id`] = A;
  assert.equal(locate(doc), null);
  marker.attrs[ID] = A;
  assert.equal(locate(doc).threadId, A);
});

test('无 portal 的 thread 只允许唯一可见、本地主机的 active 行兜底', () => {
  const {doc, marker, row} = fixture();
  marker.attrs = {};
  assert.equal(locate(doc), null);
  const active = row(`local:${B}`);
  assert.equal(locate(doc).threadId, B);
  active.invisible = true;
  assert.equal(locate(doc), null);
  active.invisible = false;
  active.attrs[`${ROW}active`] = 'false';
  active.attrs[`${ROW}selected`] = 'true';
  assert.equal(locate(doc), null);
  active.attrs[`${ROW}active`] = 'true';
  row(B);
  assert.equal(locate(doc), null);
});

test('新建、云端、占位和畸形 ID 均不能借用旧 active 行', () => {
  const {doc, marker, row} = fixture();
  row();
  for (const id of ['', `client-new-thread:${A}`, `local:client-new-thread:${A}`, `remote:${A}`,
    `chatgpt:${A}`, 'new-conversation', `local:local:${A}`, `${A}/extra`, A.slice(1)]) {
    marker.attrs[ID] = id;
    assert.equal(locate(doc), null, id);
  }
  delete marker.attrs[ID];
  assert.equal(locate(doc), null);
});

test('远端或缺失本机证据的侧栏行不能兜底或覆盖校验', () => {
  for (const [key, value] of [['kind', 'remote'], ['kind', undefined], ['host-id', 'remote-ssh-discovered:host'],
    ['host-id', ''], ['host-id', undefined], ['id', `remote:${A}`], ['id', 'invalid']]) {
    const {doc, marker, row} = fixture();
    row().attrs[ROW + key] = value;
    assert.equal(locate(doc), null, key);
    marker.attrs = {};
    assert.equal(locate(doc), null, key);
  }
  const {doc, row} = fixture();
  const remote = row();
  remote.attrs[`${ROW}host-id`] = 'ssh';
  remote.invisible = true;
  assert.equal(locate(doc), null);
});

test('同一输入框允许多个一致的 ID，任一冲突均隐藏', () => {
  const {doc, root} = fixture();
  const other = element(root, {[ID]: `local:${A}`});
  assert.equal(locate(doc).threadId, A);
  other.attrs[ID] = B;
  assert.equal(locate(doc), null);
});

test('主会话和 subagent 输入框同时可定位，首页和后台窗口隐藏', () => {
  const {doc, root} = fixture();
  const other = element(doc, ROOT, [450, 400, 400, 180]);
  element(other, {[ID]: B});
  const otherLeading = element(other, {'data-composer-leading-controls': 'true'}, [470, 520, 350, 40]);
  const otherPermission = element(otherLeading, {}, [480, 530, 100, 24], 'button');
  otherPermission.innerText = '完全访问';
  assert.deepEqual(locateAll(doc).map(slot => slot.threadId), [A, B]);
  assert.equal(locate(doc).threadId, A);
  other.invisible = true;
  assert.deepEqual(locateAll(doc).map(slot => slot.threadId), [A]);
  assert.equal(locate(doc).threadId, A);
  for (const placement of ['home', 'panel', undefined]) {
    root.attrs['data-composer-placement'] = placement;
    assert.equal(locate(doc), null);
  }
  root.attrs['data-composer-placement'] = 'thread';
  doc.hasFocus = () => false;
  assert.equal(locate(doc), null);
  assert.equal(locate(doc, {requireFocus:false}).threadId, A);
  doc.hasFocus = () => true;
  doc.hidden = true;
  assert.equal(locate(doc), null);
  doc.hidden = false;
  doc.defaultView.top = {};
  assert.deepEqual(locateAll(doc), []);
});

test('subagent 的 portal ID 不被主会话 active 侧栏行否决', () => {
  const {doc, root} = fixture();
  const other = element(doc, ROOT, [450, 400, 400, 180]);
  element(other, {[ID]: B});
  const otherLeading = element(other, {'data-composer-leading-controls': 'true'}, [470, 520, 350, 40]);
  const otherPermission = element(otherLeading, {}, [480, 530, 100, 24], 'button');
  otherPermission.innerText = '完全访问';
  assert.deepEqual(locateAll(doc).map(slot => slot.threadId), [A, B]);
  assert.deepEqual(locateAll(doc).map(slot => slot.composer), [root, other]);
});

test('无完全访问按钮时锚定左侧添加控件，不改变原控件位置', () => {
  const {doc, root, leading, permission, model} = fixture();
  permission.invisible = true;
  const add = element(leading, {[NAV]: 'add-context'}, [80, 530, 28, 24], 'button');
  const found = locate(doc);
  assert.equal(found.permission, add);
  assert.equal(found.left, 114);
  assert.equal(found.centerY, 542);
  assert.equal(found.width, 430);
  assert.deepEqual(model.rect, [550, 530, 80, 24]);
});

test('图标模式使用权限语义标记，旧版支持中英文标签，拒绝模糊匹配及重复按钮', () => {
  const {doc, permission, model} = fixture();
  permission.innerText = '';
  permission.attrs[NAV] = 'permissions';
  assert.equal(locate(doc).permission, permission);
  model.attrs[NAV] = 'permissions';
  assert.equal(locate(doc), null);
  model.attrs = {};
  for (const attrs of [{'aria-label': ' Full access '}, {title: 'Always allow'}]) {
    permission.attrs = attrs;
    assert.equal(locate(doc).permission, permission);
  }
  permission.attrs = {};
  permission.innerText = 'Full access request';
  assert.equal(locate(doc), null);
  permission.innerText = 'FULL ACCESS';
  model.innerText = '完全访问';
  assert.equal(locate(doc), null);
});

test('按几何位置找最近控件，排除其他行和不可见控件，拒绝相交区域', () => {
  const {doc, root} = fixture();
  element(root, {}, [210, 450, 60, 26], 'button');
  element(root, {}, [240, 530, 30, 24], 'input').invisible = true;
  element(root, {role: 'combobox'}, [430, 520, 30, 30]);
  const link = element(root, {href: '#'}, [350.9, 554, 24, 24], 'a');
  assert.equal(locate(doc).width, 158);
  link.rect = [170, 539, 40, 20];
  assert.equal(locate(doc), null);
});

test('52px 可显示最小状态条，亚像素不足时隐藏，横向不越过窗口、滚动条或输入框', () => {
  const {doc, model, root, permission} = fixture();
  model.rect[0] = 244;
  assert.equal(locate(doc).width, 52);
  model.rect[0] = 243.99;
  assert.equal(locate(doc), null);
  model.invisible = true;
  root.rect[2] = 250;
  assert.equal(locate(doc).width, 108);
  doc.documentElement.clientWidth = 277;
  assert.equal(locate(doc).width, 85);
  doc.defaultView.innerWidth = 256;
  assert.equal(locate(doc).width, 64);
  permission.rect[0] += 0.01;
  assert.equal(locate(doc).width, 63);
});

test('26px 高的精简栏不能越出上下屏幕或输入框', () => {
  const {doc, permission, root} = fixture();
  doc.defaultView.innerHeight = 554;
  assert.equal(locate(doc), null);
  doc.defaultView.innerHeight = 555;
  assert.equal(locate(doc).centerY, 542);
  root.rect = [50, -30, 800, 180];
  permission.rect[1] = 0;
  assert.equal(locate(doc), null);
  permission.rect[1] = 1;
  assert.equal(locate(doc).centerY, 13);
  root.rect[1] = 1;
  assert.equal(locate(doc), null);
});

test('滚出视口的 active 仍能否决冲突，不能单独作兜底', () => {
  const {doc, marker, row} = fixture();
  const active = row(B);
  active.rect[1] = -150;
  assert.equal(locate(doc), null);
  marker.attrs[ID] = B;
  assert.equal(locate(doc).threadId, B);
  marker.attrs = {};
  assert.equal(locate(doc), null);
});

test('无障碍树隐藏的按钮仍占空间，不能覆盖其点击区域', () => {
  const {doc, root, permission} = fixture();
  element(root, {'aria-hidden': 'true'}, [300, 530, 30, 24], 'button');
  assert.equal(locate(doc).width, 108);
  permission.attrs.inert = '';
  assert.equal(locate(doc), null);
});

test('已有同 ID 的远端行即否决，其他会话的非 active 远端行不影响本机绑定', () => {
  const {doc, row} = fixture();
  const remote = row(`local:${A.toUpperCase()}`);
  remote.attrs[`${ROW}active`] = 'false';
  remote.attrs[`${ROW}host-id`] = 'remote-ssh-discovered:other';
  assert.equal(locate(doc), null);
  remote.attrs[`${ROW}id`] = B;
  assert.equal(locate(doc).threadId, A);
});
