// Невеликий лінійний графік на SVG: сітка, лінія, пунктир бажаної температури, підказка.
const NS = 'http://www.w3.org/2000/svg';
const PAD = { left: 38, right: 8, top: 10, bottom: 22 };

export function drawChart(box, { from, to, points }, { field, aim, unit, zero }) {
  box.replaceChildren();
  const width = box.clientWidth, height = box.clientHeight;
  if (!width || !points.length) return;
  const values = points.flatMap((p) => [p[field], aim ? p[aim] : null]).filter((v) => v !== null);
  let lo = zero ? 0 : Math.floor(Math.min(...values) - 0.5);
  let hi = zero ? Math.max(100, Math.max(...values) * 1.1) : Math.ceil(Math.max(...values) + 0.5);
  const step = niceStep((hi - lo) / 4);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;

  const x = (t) => PAD.left + ((t - from) / (to - from)) * (width - PAD.left - PAD.right);
  const y = (v) => PAD.top + ((hi - v) / (hi - lo)) * (height - PAD.top - PAD.bottom);
  const svg = add(box, 'svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Графік, дані є в таблиці нижче' });

  for (let v = lo; v <= hi + 1e-9; v += step) {
    add(svg, 'line', { class: 'grid', x1: PAD.left, x2: width - PAD.right, y1: y(v), y2: y(v) });
    add(svg, 'text', { x: PAD.left - 6, y: y(v) + 4, 'text-anchor': 'end' }, String(v));
  }
  for (const part of [0, 0.5, 1]) {
    add(svg, 'text', { x: x(from + (to - from) * part), y: height - 4, 'text-anchor': ['start', 'middle', 'end'][part * 2] },
      formatTime(from + (to - from) * part, to - from));
  }

  // Розриваємо лінію там, де пристрій був вимкнений і даних немає
  const maxGap = Math.max(30000, ((to - from) / 120) * 2.5);
  for (const run of split(points, field, maxGap)) {
    const line = run.map((p) => `${x(p.t).toFixed(1)},${y(p[field]).toFixed(1)}`).join('L');
    if (zero) add(svg, 'path', { class: 'area', d: `M${x(run[0].t)},${y(0)}L${line}L${x(run.at(-1).t)},${y(0)}Z` });
    add(svg, 'path', { class: 'main', d: `M${line}` });
  }
  if (aim) {
    for (const run of split(points, aim, maxGap)) {
      const d = run.map((p, i) => (i ? `H${x(p.t)}V${y(p[aim])}` : `M${x(p.t)},${y(p[aim])}`)).join('');
      add(svg, 'path', { class: 'aim', d });
    }
  }

  const cross = add(svg, 'line', { class: 'cross', y1: PAD.top, y2: height - PAD.bottom, visibility: 'hidden' });
  const dot = add(svg, 'circle', { class: 'dot', r: 5, visibility: 'hidden' });
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  box.append(tip);
  svg.addEventListener('pointermove', (e) => {
    const px = e.clientX - box.getBoundingClientRect().left;
    const p = points.reduce((a, b) => (Math.abs(x(b.t) - px) < Math.abs(x(a.t) - px) ? b : a));
    const cx = x(p.t);
    set(cross, { x1: cx, x2: cx, visibility: 'visible' });
    set(dot, { cx, cy: y(p[field]), visibility: 'visible' });
    tip.hidden = false;
    tip.textContent = `${formatTime(p.t, to - from)}\n${p[field].toLocaleString('uk-UA')} ${unit}` + (aim && p[aim] !== null ? `\nбажана ${p[aim]} ${unit}` : '');
    tip.style.left = `${cx > width / 2 ? cx - tip.offsetWidth - 10 : cx + 10}px`;
  });
  svg.addEventListener('pointerleave', () => {
    set(cross, { visibility: 'hidden' });
    set(dot, { visibility: 'hidden' });
    tip.hidden = true;
  });
}

export function formatTime(t, span) {
  const long = span > 24 * 3600 * 1000;
  return new Date(t).toLocaleString('uk-UA', {
    ...(long && { day: '2-digit', month: '2-digit' }), hour: '2-digit', minute: '2-digit',
    ...(span <= 600000 && { second: '2-digit' }),
  });
}

function split(points, field, maxGap) {
  const runs = [];
  let previous = null;
  for (const p of points) {
    if (p[field] === null) { previous = null; continue; }
    if (!previous || p.t - previous.t > maxGap) runs.push([]);
    runs.at(-1).push(p);
    previous = p;
  }
  return runs;
}

function niceStep(raw) {
  const power = 10 ** Math.floor(Math.log10(raw));
  return Math.max(1, [1, 2, 5, 10].find((n) => n * power >= raw) * power);
}

function set(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
}

function add(parent, name, attrs, text) {
  const el = document.createElementNS(NS, name);
  set(el, attrs);
  if (text) el.textContent = text;
  parent.append(el);
  return el;
}
