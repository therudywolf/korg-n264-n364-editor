import { useLayoutEffect, useRef } from 'react';

// Original, decorative wireframes. No waveform or audio data is read from the instrument.
const colors: Record<number, [string, string]> = {
  26401: ['#54ffca', '#2498fb'],
  26402: ['#d9b2ff', '#695bff'],
  26403: ['#ffd990', '#ff6f4a'],
  26404: ['#72e8ff', '#4372ff'],
  26405: ['#e4ff91', '#36c39c'],
  26406: ['#ffacc8', '#b565fa'],
  26407: ['#ffb69e', '#e64b68'],
  26408: ['#b8c5cb', '#7b8ac4'],
  36401: ['#f5bbff', '#7241ff'],
  36402: ['#defffe', '#4d91c0'],
  36403: ['#ffb7df', '#bf407f'],
  36404: ['#ffeb8c', '#ff614f'],
  36405: ['#b8c6ce', '#768098'],
};

function draw(canvas: HTMLCanvasElement, id: number, small: boolean) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  ctx.scale(scale, scale);
  const [light, deep] = colors[id] ?? colors[26401];
  ctx.fillStyle = '#0a1119';
  ctx.fillRect(0, 0, w, h);
  const glow = ctx.createRadialGradient(
    w * 0.78,
    h * 0.5,
    0,
    w * 0.78,
    h * 0.5,
    Math.max(h, w * 0.6),
  );
  glow.addColorStop(0, light + '28');
  glow.addColorStop(0.55, deep + '1b');
  glow.addColorStop(1, '#0c141c');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
  if (!small) {
    ctx.fillStyle = light + '34';
    for (let i = 12; i < w; i += 19) for (let j = 12; j < h; j += 19) ctx.fillRect(i, j, 1, 1);
  }

  const start = small ? -w * 0.3 : w * 0.27;
  const span = small ? w * 1.6 : w * 0.83;
  const strokes = small ? 21 : 76;
  const phase = (id - 26401) * 1.47;
  const ink = ctx.createLinearGradient(start, 0, start + span, 0);
  ink.addColorStop(0, deep);
  ink.addColorStop(0.48, deep);
  ink.addColorStop(0.72, light);
  ink.addColorStop(1, deep);
  ctx.strokeStyle = ink;
  const points = small ? 75 : 320;
  function bell(x: number) {
    return Math.exp(-x * x);
  }
  for (let i = 0; i < strokes; i++) {
    const t = i / (strokes - 1);
    ctx.beginPath();
    for (let j = 0; j <= points; j++) {
      const x = j / points;
      const ridge =
        0.42 * bell((x - 0.59 - 0.15 * t - 0.07 * Math.sin(phase)) / 0.128) +
        0.22 * bell((x - 0.34 + 0.1 * t) / 0.12) +
        0.14 * bell((x - 0.96 + 0.14 * t) / 0.1);
      const wave =
        (0.11 + 0.08 * Math.sin(phase * 0.4)) * Math.sin(x * 15 - 5 * t + phase) +
        0.069 * Math.cos(x * 23 + 4 * t + phase * 0.6) +
        0.06 * Math.sin(x * 8 - 2 * t);
      const y = 0.58 + t * 0.33 - ridge * (1 - 0.15 * t) + wave;
      ctx.lineTo(start + x * span, h * y);
    }
    ctx.lineWidth = small ? 0.7 : 0.95;
    ctx.globalAlpha = 0.27 + 0.64 * (1 - t) ** 1.25 + 0.07 * Math.sin(t * 30);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (!small) {
    const fog = ctx.createLinearGradient(0, 0, w, 0);
    fog.addColorStop(0, '#10181f');
    fog.addColorStop(0.27, '#10181ff7');
    fog.addColorStop(0.48, '#10181fc7');
    fog.addColorStop(0.73, '#10181f00');
    ctx.fillStyle = fog;
    ctx.fillRect(0, 0, w, h);
  }
}

export function Art({ id, small = false }: { id: number; small?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const paint = () => draw(canvas, id, small);
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [id, small]);
  return <canvas aria-hidden="true" ref={ref} className={small ? 'cover' : 'hero-art'} />;
}

const paths = {
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  library: 'M4 4v16 M9 4v16 M14 5l5 15',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  sliders:
    'M3 7h3m5 0h10M3 17h10m5 0h3 M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M6 18 18 6',
  check: 'M5 12l4.5 4.5L19 7',
  shield: 'M12 2l8.5 3.5v5c0 5-3 9-8.5 11.5C6.5 19.5 3.5 15.5 3.5 10.5v-5zM8 11.5l3 3 5-5',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.5',
  warn: 'M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v4m0 3v.2',
  eye: 'M2 12q10-16 20 0-10 16-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  file: 'M5 3h9l5 5v13H5z M14 3v6h5 M9 13h6m-6 4h4',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  channel: 'M3 10v4m4-8v12m5-15v18m5-13v8m4-6v4',
  power: 'M12 2v10 M6.2 5.3a9 9 0 1 0 11.6 0',
  trash: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7',
  refresh: 'M20 6v5h-5M4 18v-5h5M4 9a8 8 0 0 1 15-1l1 3m0 4a8 8 0 0 1-15 1l-1-3',
};
export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
