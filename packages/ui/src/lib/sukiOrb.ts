import { isHex, luminance, rgbOf } from "./color";

type Point = [number, number, number];
type Position = { x: number; y: number };
type Particle = Position & { vx: number; vy: number };
type Group = {
  points: Point[];
  phase: Float32Array;
  frequency: Float32Array;
  sensitivity: Float32Array;
  spring: Float32Array;
};

/** Preserve the seeded sphere and the order of the random draws at every icon size. */
function buildModel() {
  let seed = 47;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const unit = (): Point => {
    const y = random() * 2 - 1, angle = random() * Math.PI * 2, radius = Math.sqrt(1 - y * y);
    return [radius * Math.cos(angle), y, radius * Math.sin(angle)];
  };
  const group = (points: Point[]): Group => ({
    points,
    phase: Float32Array.from(points, () => random() * Math.PI * 2),
    frequency: Float32Array.from(points, () => 0.6 + random() * 1.6),
    sensitivity: Float32Array.from(points, () => 0.3 + random() * 1.4),
    spring: Float32Array.from(points, () => 0.025 + random() * 0.06),
  });
  const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const centres = Array.from({ length: 18 }, unit);
  const shell: Point[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < 2600; i++) {
    const y = 1 - ((i + 0.5) / 2600) * 2, r = Math.sqrt(1 - y * y);
    const p: Point = [r * Math.cos(i * goldenAngle), y, r * Math.sin(i * goldenAngle)];
    if (centres.some((c) => dot(c, p) > 0.94) || random() < 0.05) shell.push(p);
  }

  const nodes = Array.from({ length: 70 }, unit);
  const links: [number, number][] = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (dot(nodes[i]!, nodes[j]!) > 0.85) links.push([i, j]);
    }
  }
  const gaussian = () => Math.sqrt(-2 * Math.log(random() + 1e-9)) * Math.cos(2 * Math.PI * random()) * 0.45;
  const core = Array.from({ length: 320 }, (): Point => [gaussian(), gaussian(), gaussian()]);
  return { shell: group(shell), nodes: group(nodes), links, spikes: group(Array.from({ length: 46 }, unit)), core: group(core) };
}

// Only the immutable geometry is shared. Every spring belongs to the hovered icon.
const model = buildModel();
export function createWarp() {
  const offsets = (group: Group) => group.points.map((): Particle => ({ x: 0, y: 0, vx: 0, vy: 0 }));
  return {
    pointer: null as Position | null, last: null as Position | null,
    shell: offsets(model.shell), nodes: offsets(model.nodes), spikes: offsets(model.spikes), core: offsets(model.core),
  };
}
export type Warp = ReturnType<typeof createWarp>;

/** Preserve the chosen highlight in the core. Lift just the shell toward the
 * theme's ink when the highlight would otherwise disappear on the background. */
export function orbPalette(accent: string, background: string, ink: string) {
  let shell = accent;
  if (isHex(accent) && isHex(background) && isHex(ink)) {
    const a = luminance(accent) + 0.05, b = luminance(background) + 0.05;
    const contrast = Math.max(a / b, b / a);
    if (contrast < 3) {
      const mix = (3 - contrast) * 0.29;
      const rgb = rgbOf(ink)!;
      shell = "#" + rgbOf(accent)!.map((v, i) => Math.round(v + (rgb[i]! - v) * mix).toString(16).padStart(2, "0")).join("");
    }
  }
  return { shell, core: accent };
}

export function paintOrb(ctx: CanvasRenderingContext2D, palette: ReturnType<typeof orbPalette>, time: number, reduced: boolean, warp?: Warp) {
  const size = ctx.canvas.width;
  const centre = size / 2, scale = 0.56 * size / 44, radius = scale * 25, dot = scale * 0.75;
  const motion = reduced ? 0 : time;
  const ca = Math.cos(motion * 0.3), sa = Math.sin(motion * 0.3), cb = Math.cos(0.38), sb = Math.sin(0.38);
  const breath = reduced ? 0.5 : 0.5 - 0.5 * Math.cos(time * 1.1);
  const spread = 0.16 + 0.5 * breath;
  const pointer = warp?.pointer;
  const cap = radius * 0.15;
  const clamp = (n: number) => Math.max(-cap, Math.min(cap, n));
  const dx = pointer && warp?.last ? clamp(pointer.x - warp.last.x) : 0;
  const dy = pointer && warp?.last ? clamp(pointer.y - warp.last.y) : 0;
  if (warp) warp.last = warp.pointer;

  let x = 0, y = 0, z = 0, near = 0;
  function project([px, py, pz]: Point, distance: number) {
    const depth = -px * sa + pz * ca;
    z = py * sb + depth * cb;
    const f = radius * distance;
    x = centre + (px * ca + pz * sa) * f * (1 + z * 0.12);
    y = centre + (py * cb - depth * sb) * f * (1 + z * 0.12);
  }
  function displace(group: Group, i: number, p: Particle) {
    near = 0;
    if (pointer) {
      const rx = x + p.x - pointer.x, ry = y + p.y - pointer.y;
      const distance = Math.sqrt(rx * rx + ry * ry) + 1e-3;
      near = Math.max(0, 1 - distance / (radius * 0.7));
      const force = near * near * group.sensitivity[i]! * (0.55 + 0.45 * (0.5 + 0.5 * z));
      p.vx += ((rx / distance) * radius * 0.03 + dx * 0.3) * force;
      p.vy += ((ry / distance) * radius * 0.03 + dy * 0.3) * force;
    }
    p.vx = (p.vx - p.x * group.spring[i]!) * 0.88;
    p.vy = (p.vy - p.y * group.spring[i]!) * 0.88;
    p.x += p.vx;
    p.y += p.vy;
    x += p.x;
    y += p.y;
  }
  function line(ax: number, ay: number, bx: number, by: number) {
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }
  function glow(color: string, extent: number, opacity: number, halo = false) {
    const rgb = rgbOf(color)!.join(",");
    const gradient = ctx.createRadialGradient(centre, centre, 0, centre, centre, radius * extent);
    gradient.addColorStop(0, `rgba(${rgb},${opacity})`);
    if (halo) gradient.addColorStop(0.7, `rgba(${rgb},0.04)`);
    gradient.addColorStop(1, `rgba(${rgb},0)`);
    ctx.globalAlpha = 1;
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const { shell, nodes, links, spikes, core } = model;
  const phase = (group: Group, i: number) => motion * group.frequency[i]! + group.phase[i]!;
  ctx.clearRect(0, 0, size, size);
  ctx.globalCompositeOperation = "lighter";
  glow(palette.shell, 1.3, 0.1, true);
  ctx.fillStyle = ctx.strokeStyle = palette.shell;
  for (let i = 0; i < shell.points.length; i++) {
    const w = phase(shell, i);
    project(shell.points[i]!, 1 + 0.014 * Math.sin(w));
    if (warp) displace(shell, i, warp.shell[i]!);
    ctx.globalAlpha = Math.min(1, (0.16 + 0.6 * (0.5 + 0.5 * z)) * (0.7 + 0.3 * Math.sin(w * 1.7)) + 0.45 * near);
    ctx.fillRect(x - dot / 2, y - dot / 2, dot, dot);
  }

  const xy = new Float32Array(nodes.points.length * 3);
  for (let i = 0; i < nodes.points.length; i++) {
    project(nodes.points[i]!, 1.005 + 0.012 * Math.sin(phase(nodes, i)));
    if (warp) displace(nodes, i, warp.nodes[i]!);
    xy[i * 3] = x;
    xy[i * 3 + 1] = y;
    xy[i * 3 + 2] = z;
  }
  ctx.lineWidth = scale * 0.5;
  for (const [i, j] of links) {
    ctx.globalAlpha = 0.08 + 0.42 * (1 + (xy[i * 3 + 2]! + xy[j * 3 + 2]!) / 2) / 2;
    line(xy[i * 3]!, xy[i * 3 + 1]!, xy[j * 3]!, xy[j * 3 + 1]!);
  }
  for (let i = 0; i < nodes.points.length; i++) {
    ctx.globalAlpha = 0.2 + 0.7 * (0.5 + 0.5 * xy[i * 3 + 2]!);
    ctx.fillRect(xy[i * 3]! - dot, xy[i * 3 + 1]! - dot, dot * 2, dot * 2);
  }
  for (let i = 0; i < spikes.points.length; i++) {
    const p = spikes.points[i]!;
    project(p, 1.08 + 0.04 * Math.sin(phase(spikes, i)));
    const bx = x, by = y;
    project(p, 1.04);
    const ax = x, ay = y;
    if (warp) displace(spikes, i, warp.spikes[i]!);
    ctx.globalAlpha = 0.1 + 0.6 * (1 - Math.abs(z));
    line(x, y, bx + (x - ax), by + (y - ay));
  }

  glow(palette.core, spread + 0.12, 0.55 * (1 - breath) + 0.12);
  ctx.fillStyle = palette.core;
  for (let i = 0; i < core.points.length; i++) {
    project(core.points[i]!, spread * (1 + 0.14 * Math.sin(phase(core, i))));
    if (warp) displace(core, i, warp.core[i]!);
    ctx.globalAlpha = Math.min(1, 0.95 - 0.55 * breath + 0.3 * near);
    ctx.fillRect(x - dot / 2, y - dot / 2, dot, dot);
  }
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
}
