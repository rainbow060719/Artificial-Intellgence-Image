export const $ = (id) => document.getElementById(id);

/** hidden 属性与 .hidden 类必须同步，否则初始 class 会把元素永久压住。 */
export function setHidden(id, hidden) {
  const node = typeof id === 'string' ? $(id) : id;
  if (!node) return;
  node.hidden = hidden;
  node.classList.toggle('hidden', hidden);
}
