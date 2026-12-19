// True only for a form field a person can see and reach. Saved answers are never filled into anything else, because a
// page can hide a field (a honeypot or a tracking field) and read whatever is put in it. Self-contained: the worker
// passes it to Playwright's evaluate, which serializes it.
export function visibleToUser(el) {
  if (el.type === 'hidden') return false;
  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return false;
    if (node.hidden || node.inert || node.getAttribute('aria-hidden') === 'true') return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 1 || rect.height <= 1) return false;
  // Off-screen to the left or above the page, where no scrolling reaches.
  return rect.right + scrollX > 0 && rect.bottom + scrollY > 0;
}
