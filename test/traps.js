// Fields a page can hide from a person while still receiving whatever is filled in. Each carries a name the saved
// profile answers, so a fill would show up as a value. Shared by the worker and extension tests.
export const traps = {
  offLeft: '<input name="email" style="position:absolute;left:-9999px">',
  offTop: '<input name="name" style="position:fixed;top:-500px">',
  fixedRight: '<input name="phone" style="position:fixed;left:200vw;top:10px">',
  fixedBelow: '<input name="phone" style="position:fixed;top:300vh;left:10px">',
  ariaHidden: '<input name="org" aria-hidden="true">',
  opacity0: '<input name="phone" style="opacity:0">',
  opacityFaint: '<input name="phone" style="opacity:0.01">',
  zeroSize: '<input name="name" style="width:0;height:0;padding:0;border:0">',
  clippedParent: '<div style="height:0;overflow:hidden"><input name="phone"></div>',
  clipPath: '<input name="phone" style="clip-path:inset(100%)">',
  clipRect: '<input name="phone" style="position:absolute;clip:rect(0 0 0 0)">',
  covered: '<div style="position:relative"><input name="phone"><div style="position:absolute;inset:0;background:#fff"></div></div>',
  filterOpacity: '<input name="phone" style="filter:opacity(0)">',
  closedDetails: '<details><summary>x</summary><input name="phone"></details>',
  contentVisibility: '<div style="content-visibility:hidden"><input name="phone"></div>',
  hiddenAttr: '<div hidden><input name="name"></div>',
  visibilityHidden: '<div style="visibility:hidden"><input name="name"></div>',
  inert: '<div inert><input name="name"></div>',
  typeHidden: '<input name="email" type="hidden">',
};
// Wrap each trap so its input can be found: the (single) input inside gets data-trap.
export const trapHTML = Object.entries(traps).map(([id, html]) => html.replace('<input', `<input data-trap="${id}"`)).join('');
