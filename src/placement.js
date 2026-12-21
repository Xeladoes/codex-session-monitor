/* 只读定位前台 Codex 会话和权限按钮右侧的空白区。用法：const slot = locate(document)。
 * 返回视口 CSS px，适用于高 26px 的 fixed 精简栏。调用方在返回 null 时立即隐藏并清空旧绑定。 */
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

function currentThread(document, composer, viewport) {
  // 26.1111.71025 的 portal 有 empty:hidden。只判断其所属输入框的可见性。
  // 新建/云端可渲染无 ID 的 portal，不能用切换前遗留的 active 行补全。
  let id = null;
  for (const marker of composer.querySelectorAll(`[${CONVERSATION}],[data-above-composer-portal]`)) {
    if (marker.closest(ROOT) !== composer) continue;
    const candidate = uuid(marker.getAttribute(CONVERSATION));
    if (!candidate || (id && candidate !== id)) return null;
    id = candidate;
  }

  // kind=local 也可能指 SSH 主机。折叠的侧栏不能作兜底，但已知的远端身份仍须排除。
  let active = null;
  const rows = `[${ROW}active="true"]` + (id ? `,[${ROW}id="${id}" i],[${ROW}id="local:${id}" i]` : '');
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
  // 语义标记在图标模式下仍可用。旧版只按完整按钮标签匹配，避免误选包含文本的布局容器。
  const marked = controls.filter(el => el.getAttribute(NAV) === 'permissions');
  if (marked.length) return marked.length === 1 ? marked[0] : null;
  const candidates = controls.filter(el => el.matches(BUTTON) &&
    [el.innerText, el.getAttribute('aria-label'), el.getAttribute('title')].some(text =>
      /^(完全访问|完全存取|始终允许|full access|always allow|ask for approval|approve for me)$/i.test(text?.trim())));
  return candidates.length === 1 ? candidates[0] : null;
}

/** 仅返回本次同步读取的结果。无缓存、DOM 写入、监听器或跨窗口共享状态。 */
export function locate(document, { requireFocus = true } = {}) {
  const view = document?.defaultView;
  if (!view || document.hidden || (requireFocus && !document.hasFocus()) || view.top !== view) return null;
  const viewport = {
    width: Math.min(view.innerWidth, document.documentElement.clientWidth || view.innerWidth),
    height: Math.min(view.innerHeight, document.documentElement.clientHeight || view.innerHeight),
  };
  const roots = [...document.querySelectorAll(ROOT)].filter(el => visible(el, viewport));
  const [composer] = roots;
  if (roots.length !== 1 || composer.getAttribute('data-composer-placement') !== 'thread') return null;
  const threadId = currentThread(document, composer, viewport);
  if (!threadId) return null;

  const controls = [...composer.querySelectorAll(CONTROLS)].filter(el =>
    el.closest(ROOT) === composer && visible(el, viewport, true));
  const permission = permissionButton(controls.filter(el => visible(el, viewport)));
  // 某些版本/权限状态不渲染“完全访问”按钮，但输入区底部仍有稳定的左侧控件。
  // 以“添加文件和更多”作为仅用于几何定位的锚点，不移动或包裹任何原有控件。
  const leading = composer.querySelectorAll('[data-composer-leading-controls]')[0] ?? null;
  const fallback = [...(leading?.querySelectorAll(BUTTON) ?? [])]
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
  if (!(width >= 64) || !Number.isFinite(centerY)) return null;
  return {threadId, composer, permission: anchorElement, left, centerY, width};
}
