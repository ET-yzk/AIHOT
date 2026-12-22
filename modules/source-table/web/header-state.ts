// 详情页折叠头部的滞回状态机：收起后滚动容器会变高，最大滚动距离减少；
// 只有超过动态阈值才收起，且仅在回到顶部附近才展开，避免夹紧后的 scrollTop 在阈值附近反复翻转。
export const HEADER_COLLAPSE_MIN = 56;
export const HEADER_EXPAND_AT = 8;
export const HEADER_COLLAPSE_BUFFER = 16;

export function nextCollapsedState(input: { collapsed: boolean; top: number; expandedHeight: number }): boolean {
  const { collapsed, top, expandedHeight } = input;
  if (collapsed) return top > HEADER_EXPAND_AT;
  const collapseAt = Math.max(HEADER_COLLAPSE_MIN, expandedHeight + HEADER_COLLAPSE_BUFFER);
  return top > collapseAt;
}
