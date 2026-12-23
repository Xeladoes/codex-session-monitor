/* 只读定位前台 Codex 会话和权限按钮右侧的空白区。用法：const slots = locateAll(document)。
 * 返回视口 CSS px，适用于高 26px 的 fixed 精简栏。调用方在返回空数组时立即隐藏并清空旧绑定。
 * 一个 renderer 可能同时有主会话和 subagent 会话，每个输入框独立返回一个 slot。 */
const ROOT = '[data-codex-composer-root]';
const CONVERSATION = 'data-above-composer-conversation-id';
const ROW = 'data-app-action-sidebar-thread-';
const NAV = 'data-composer-navigation-target';
const BUTTON = 'button,[role="button"]';
const CONTROLS = `${BUTTON},a[href],input,select,textarea,summary,[tabindex],[contenteditable="true"],` +
  `[${NAV}],[aria-haspopup],[role="switch"],[role="checkbox"],[role="combobox"],[role="slider"],[role="tab"]`;
const INACTIVE = '[hidden],[inert],[aria-hidden="true"]';
const HALF_HEIGHT = 13;
const GAP = 6;

function uuid(value) {
  const id = value?.trim().replace(/^local:/, '');
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}

function visible(element, viewport, obstacle = false) {
  // aria-hidden 隐藏无障碍语义，opacity:0 也可能仍有点击区域。
  if (!obstacle && element.closest(INACTIVE)) return false;
  if (!element.checkVisibility({visibilityProperty: true, opacityProperty: !obstacle})) return false;
  const r = element.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 &&
    r.left < viewport.width && r.top < viewport.height;
}

function currentThread(document, composer, viewport, {allowConcurrent = false} = {}) {
  // 26.1111.71025 的 portal 有 empty:hidden。只判断其所属输入框的可见性。
  // 新建/云端可渲染无 ID 的 portal，不能用切换前遗留的 active 行补全。
  let id = null;
  for (const marker of composer.querySelectorAll(`[${CONVERSATION}],[data-above-composer-portal]`)) {
    if (marker.closest(ROOT) !== composer) continue;
    const candidate = uuid(marker.getAttribute(CONVERSATION));
    if (!candidate || (id && candidate !== id)) return null;
    id = candidate;
  }

  // 同一 renderer 可能同时显示主会话和 subagent。此时 portal ID 是每个输入框
  // 自己的可靠身份，不能再让主会话的 active 侧栏行否决 subagent。
  // 单输入框时保留旧的 active 行一致性校验，避免身份来源冲突时误绑旧任务。
  let active = null;
  const rows = allowConcurrent && id
    ? `[${ROW}id="${id}" i],[${ROW}id="local:${id}" i]`
    : `[${ROW}active="true"]` + (id ? `,[${ROW}id="${id}" i],[${ROW}id="local:${id}" i]` : '');
  for (const row of document.querySelectorAll(rows)) {
    // 非 active 行只用于排除同 ID 的远端主机，绝不作为当前会话来源。
    if (row.getAttribute(`${ROW}kind`) !== 'local' || row.getAttribute(`${ROW}host-id`) !== 'local') return null;
    if (row.getAttribute(`${ROW}active`) !== 'true') continue;
    const rowId = row.getAttribute(`${ROW}id`);
    const candidate = uuid(rowId);
    // 新版本地新会话的侧栏行使用 local:client-new-thread:<uuid>，
    // 它不是 portal 的会话 ID；portal 已提供可靠 ID 时只校验主机归属，不能把该别名误判为冲突。
    const clientNewThreadAlias = typeof rowId === 'string' &&
      /^local:client-new-thread:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(rowId);
    if (!candidate && id && clientNewThreadAlias) continue;
    if (!candidate || (id && candidate !== id) || active) return null;
    // 视口外的 active 可以否决矛盾的 ID，不能独自提供当前任务。
    if (!id && !visible(row, viewport)) return null;
    active = candidate;
  }
  return id ?? active;
}

function permissionButton(controls) {
  // 先在全部 leading controls 中确认权限语义，再判断可见性；隐藏/歧义时
  // 不能退化到别的按钮，否则监控条可能覆盖原有控件或绑错位置。
  const marked = controls.filter(el => el.getAttribute(NAV) === 'permissions');
  if (marked.length > 1) return {ambiguous: true, element: null};
  if (marked.length === 1) return {ambiguous: false, element: marked[0]};
  const texts = el => [el.innerText, el.getAttribute('aria-label'), el.getAttribute('title')]
    .map(text => text?.trim()).filter(Boolean);
  const candidates = controls.filter(el => el.matches(BUTTON) && texts(el).some(text =>
    /^(完全访问|完全存取|始终允许|full access|always allow|ask for approval|approve for me)$/i.test(text)));
  if (candidates.length > 1) return {ambiguous: true, element: null};
  if (candidates.length === 1) return {ambiguous: false, element: candidates[0]};
  // 存在权限相关但非标准文案时宁可不挂载，也不能把它误当成“添加文件”按钮。
  const permissionLike = controls.filter(el => el.matches(BUTTON) && texts(el).some(text =>
    /(访问|存取|允许|权限|access|approval|approve|allow)/i.test(text)));
  if (permissionLike.length) return {ambiguous: true, element: null};
  return {ambiguous: false, element: null};
}

function locateComposer(document, composer, viewport, options = {}) {
  if (composer.getAttribute('data-composer-placement') !== 'thread') return null;
  const threadId = currentThread(document, composer, viewport, options);
  if (!threadId) return null;

  const leading = [...composer.querySelectorAll('[data-composer-leading-controls]')]
    .find(el => {
      if (el.closest(ROOT) !== composer) return false;
      // 26.1212.42035 renders this official control row as `display: contents`,
      // so the container itself has a zero rect even though its native buttons
      // are visible. Accept that official container only when a visible control
      // is present; never fall back to an arbitrary composer ancestor.
      if (visible(el, viewport, true)) return true;
      return getComputedStyle(el).display === 'contents' &&
        [...el.querySelectorAll(BUTTON)].some(button =>
          button.closest(ROOT) === composer && visible(button, viewport, true));
    }) ?? null;
  if (!leading) return null;
  const controls = [...composer.querySelectorAll(CONTROLS)].filter(el =>
    el.closest(ROOT) === composer && visible(el, viewport, true));
  const leadingControls = controls.filter(el => leading.contains(el));
  const permissionResult = permissionButton(leadingControls);
  if (permissionResult.ambiguous) return null;
  const semanticPermission = permissionResult.element;
  if (semanticPermission && !visible(semanticPermission, viewport)) return null;
  const permission = semanticPermission;
  // 某些版本/权限状态不渲染“完全访问”按钮，但输入区底部仍有稳定的左侧控件。
  // 以“添加文件和更多”作为仅用于几何定位的锚点；调用方会把监控节点
  // 挂入同一个官方 leading-controls 容器，不改变任何原有控件的位置。
  const fallback = [...(leading.querySelectorAll(BUTTON) ?? [])]
    .filter(el => el.closest(ROOT) === composer && visible(el, viewport));
  const anchorElement = permission ??
    fallback.find(el => el.getAttribute(NAV) === 'add-context') ?? fallback[0] ?? null;
  if (!anchorElement) return null;
  const box = composer.getBoundingClientRect();
  const anchor = anchorElement.getBoundingClientRect();
  const centerY = (anchor.top + anchor.bottom) / 2;
  if (centerY - HALF_HEIGHT < Math.max(0, box.top) ||
      centerY + HALF_HEIGHT > Math.min(viewport.height, box.bottom)) return null;

  const left = Math.ceil(Math.max(anchor.right, box.left, 0) + GAP);
  let right = Math.min(box.right, viewport.width);
  for (const el of controls) {
    if (anchorElement.contains(el) || el.contains(anchorElement)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > anchor.right && r.top < centerY + HALF_HEIGHT && r.bottom > centerY - HALF_HEIGHT) {
      right = Math.min(right, r.left);
    }
  }
  const width = Math.floor(right - GAP - left);
  // 52px 是状态灯 + `— tok/s` 的最小可读宽度；再窄才隐藏整条。
  if (!(width >= 52) || !Number.isFinite(centerY)) return null;
  return {threadId, composer, leading, permission: anchorElement, left, centerY, width};
}

/** 只读返回当前 renderer 内所有可见的本地 thread 输入框。 */
export function locateAll(document, { requireFocus = true } = {}) {
  const view = document?.defaultView;
  if (!view || document.hidden || (requireFocus && !document.hasFocus()) || view.top !== view) return [];
  const viewport = {
    width: Math.min(view.innerWidth, document.documentElement.clientWidth || view.innerWidth),
    height: Math.min(view.innerHeight, document.documentElement.clientHeight || view.innerHeight),
  };
  const roots = [...document.querySelectorAll(ROOT)].filter(el => visible(el, viewport));
  const allowConcurrent = roots.length > 1;
  return roots
    .map(composer => locateComposer(document, composer, viewport, {allowConcurrent}))
    .filter(Boolean);
}

/** 兼容单输入框调用方；多输入框时返回文档顺序中的第一个有效 slot。 */
export function locate(document, options = {}) {
  return locateAll(document, options)[0] ?? null;
}
