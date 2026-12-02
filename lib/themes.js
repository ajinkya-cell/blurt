// Colour themes. The CSS for each lives in app/globals.css under [data-theme="id"].
export const THEMES = [
  { id: "original", name: "Original", swatch: ["#ff3d5e", "#e6ff3d", "#e9e9ed"] },
  { id: "tomato", name: "Tomato & Sage", swatch: ["#e5533d", "#a8c3a0", "#ebe6da"] },
  { id: "coral", name: "Navy & Coral", swatch: ["#ff6b57", "#1f3a5f", "#eceae5"] },
  { id: "teal", name: "Teal & Sunflower", swatch: ["#0e8f7e", "#ffc94a", "#ede8de"] },
  { id: "violet", name: "Violet & Apricot", swatch: ["#6a4dff", "#ffb547", "#eae8f3"] },
];
export const DEFAULT_THEME = "original";

export const themeName = (id) => (THEMES.find((t) => t.id === id) || THEMES[0]).name;
export const nextTheme = (id) => THEMES[(THEMES.findIndex((t) => t.id === id) + 1) % THEMES.length].id;

export function isDark(appearance) {
  return appearance === "dark" || (appearance === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
}

// Paint theme + light/dark onto <html>. With `from` (a click event), a circle grows out of that point.
export function paint(theme, appearance, from) {
  const root = document.documentElement;
  const apply = () => {
    root.dataset.theme = THEMES.some((t) => t.id === theme) ? theme : DEFAULT_THEME;
    root.dataset.appearance = isDark(appearance) ? "dark" : "light";
  };
  const same = root.dataset.theme === theme && root.dataset.appearance === (isDark(appearance) ? "dark" : "light");
  if (!from || same || !document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return apply();
  root.style.setProperty("--vt-x", `${from.clientX}px`);
  root.style.setProperty("--vt-y", `${from.clientY}px`);
  document.startViewTransition(apply);
}
