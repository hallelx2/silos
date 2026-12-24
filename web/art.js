// Six patterns, one for each silo, drawn on a 100×100 tile. `currentColor` is the tile's own ink.
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("");
const star = (n, r1, r2) => range(n * 2, (i) => { const a = (Math.PI * i) / n, r = i % 2 ? r2 : r1; return `${i ? "L" : "M"}${(50 + r * Math.sin(a)).toFixed(2)} ${(50 - r * Math.cos(a)).toFixed(2)}`; }) + "z";
export const ART = {
  burst: `<path d="${star(16, 42, 23)}" fill="var(--violet)"/>`,
  lines: range(7, (i) => `<path d="M0 ${8 + i * 14}H100" stroke="currentColor" stroke-width="${3.4 - i * 0.45}"/>`),
  petals: `<g fill="var(--ink)">${[[0, 0], [50, 0], [0, 50], [50, 50]].map(([x, y]) => `<path d="M${x} ${y}A50 50 0 0 0 ${x + 50} ${y + 50}H${x}z"/>`).join("")}</g>`,
  bars: range(10, (i) => `<path d="M${4 + i * 10} 0V50" stroke="currentColor" stroke-width="${0.8 + i * 0.72}"/><path d="M${4 + i * 10} 50V100" stroke="#fff" stroke-width="${7.3 - i * 0.72}"/>`),
  facets: `<path d="M14 14H86V86H14zM50 14V86M14 50H86M14 50L50 14M50 50L86 14M14 86L50 50M50 86L86 50" fill="none" stroke="var(--mint)" stroke-width="1.8"/>`,
  chips: `<path d="M0 0H26L50 100H24z" fill="currentColor"/><path d="M76 0H100L74 100H50z" fill="var(--ink)"/><path d="M50 100L63 50 76 0H50L37 50z" fill="var(--mint)"/>`,
};
export const ICON = {
  home: '<path d="M4 8.500C4 7 5 6 6.500 6H17a2 2 0 0 1 2 2v1M4 8.500V18a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2H4.500M16.500 14.500h.01"/>',
  chart: '<path d="M4 4v16h16M9 16v-4M13 16V8M17 16v-6"/>',
  chat: '<path d="M20 11.500a7.500 7.500 0 0 1-11 6.600L4 19.500l1.400-4.600A7.500 7.500 0 1 1 20 11.500z"/>',
  people: '<circle cx="9" cy="8" r="3.500"/><path d="M3 20c0-3.500 2.700-5.500 6-5.500s6 2 6 5.500M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.900c1.900.8 3 2.600 3 5.100"/>',
  grid: '<path d="M4 4h6.500v6.500H4zM13.500 4H20v6.500h-6.500zM4 13.500h6.500V20H4zM13.500 13.500H20V20h-6.500z"/>',
  back: '<path d="M20 12H4M10 6l-6 6 6 6"/>',
  send: '<path d="M12 20V4M5 11l7-7 7 7"/>',
};
const svg = (box, inner, cls) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", box); s.setAttribute("aria-hidden", "true"); if (cls) { s.setAttribute("class", cls); s.setAttribute("preserveAspectRatio", "xMidYMid slice"); } s.innerHTML = inner; return s; };
export const art = (name) => svg("0 0 100 100", ART[name], "art");
export const icon = (name) => svg("0 0 24 24", ICON[name]);
