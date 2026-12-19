// True only for a form field a person can see and reach. Saved answers are never filled into anything else, because a
// page can hide a field (a honeypot or a tracking field) and read whatever is put in it. It handles the common ways of
// hiding one; it cannot detect every trick (for example text the same colour as its background). Self-contained: the
// worker passes it to Playwright's evaluate, which serializes it.
export function visibleToUser(el) {
  if (el.type === 'hidden') return false;
  if (el.checkVisibility && !el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true})) return false;
  let opacity = 1;
  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden') return false;
    if (node.hidden || node.inert || node.getAttribute('aria-hidden') === 'true') return false;
    opacity *= Number(style.opacity);
    const faded = /opacity\(\s*([\d.]+)(%?)\s*\)/.exec(style.filter);
    if (faded) opacity *= Number(faded[1]) / (faded[2] ? 100 : 1);
    if (style.clip !== 'auto' && /rect\(\s*0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\s*\)/.test(style.clip)) return false;
  }
  if (opacity < 0.1) return false;
  // A field inside a closed <details> but outside its <summary> is not shown.
  const closed = el.closest('details:not([open])');
  if (closed && !el.closest('summary')) return false;
  const size = el.getBoundingClientRect();
  if (size.width <= 1 || size.height <= 1) return false;
  // Bring it into view (undone afterwards), then ask the browser what is on top at its centre. That catches fields
  // clipped by a parent, clipped with clip-path, covered by an overlay, or positioned beyond the window's edges.
  const [x0, y0] = [scrollX, scrollY];
  el.scrollIntoView({block: 'center', inline: 'center', behavior: 'instant'});
  try {
    const rect = el.getBoundingClientRect();
    const [x, y] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    const top = document.elementFromPoint(x, y);
    return !!top && (top === el || el.contains(top) || [...(el.labels || [])].some(label => label.contains(top)));
  } finally {scrollTo(x0, y0);}
}
