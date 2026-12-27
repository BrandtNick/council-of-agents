// Small helpers for building the page.

const setVars = (node, vars) =>
  Object.entries(vars).filter(([, value]) => value != null).forEach(([name, value]) => node.style.setProperty(name, value));

/** el("p.quiet", {title: "x", onclick: f, vars: {"--own": "red"}}, child, "text"). Skips null and false children. */
export const el = (spec, props, ...children) => {
  const [tag, ...classes] = spec.split(".");
  const node = document.createElement(tag);
  if (classes.length) node.className = classes.join(" ");
  Object.entries(props ?? {}).forEach(([key, value]) => {
    if (key === "vars") setVars(node, value);
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  });
  node.append(...children.flat().filter((child) => child != null && child !== false));
  return node;
};

export const svg = (tag, attributes, ...children) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
  node.append(...children);
  return node;
};

export const remember = (key, value) => {
  try { localStorage.setItem(key, value); } catch {} // storage can be blocked
};
export const remembered = (key) => {
  try { return localStorage.getItem(key); } catch { return null; }
};

export const FONTS = {
  sans: "system-ui, sans-serif",
  serif: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "DejaVu Serif", serif',
  mono: 'ui-monospace, "JetBrains Mono", "Cascadia Code", Menlo, "DejaVu Sans Mono", monospace',
};
export const applyTheme = (theme) => {
  const root = document.documentElement;
  ["--accent", "--base", "--voice"].forEach((name) => root.style.removeProperty(name));
  if (theme) setVars(root, { "--accent": theme.accent, "--base": theme.base, "--voice": FONTS[theme.font] });
};
