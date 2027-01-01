/**
 * The headline of the home page as balloons: every letter is blown up from its own outline, in the green of the site.
 * Nothing is read back from a canvas, because browsers that guard against fingerprinting return noise there. The letters are
 * drawn once into an atlas, and the graphics card works out how high each of them swells.
 * The real headline stays in the page for everybody who cannot or does not want to see this.
 */
import { prefersReducedMotion } from './appPrefs';

const ATLAS_FONT = 190;
const CELL_TOP = 1.16;
const CELL_HEIGHT = 1.6;
const CELL_PAD = 0.16;
const TRACKING = 0.06;
const SPACE = 0.3;
const MAX_FONT = 80;
const HEADROOM = 130;
const HOLD_MS = 3400;
const STIFF = 150;
const DAMP = 13;
const REACH = 150;
/** How far apart the lines of the background are sampled. */
const LINE_STEP = 9;

const QUAD_VS = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv = p * .5 + .5; gl_Position = vec4(p, 0., 1.); }`;

// Poisson's equation inside the outline. The square root of twice its answer is the cross-section of a tube, so strokes come out round.
const SOLVE_FS = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D ink, before; uniform vec2 step_; uniform float cell;
void main(){
  float inside = smoothstep(.35, .65, texture(ink, uv).r);
  float sum = texture(before, uv + vec2(step_.x, 0.)).r + texture(before, uv - vec2(step_.x, 0.)).r
            + texture(before, uv + vec2(0., step_.y)).r + texture(before, uv - vec2(0., step_.y)).r;
  o = vec4(inside * (sum * .25 + cell * cell * .25), 0., 0., 1.);
}`;

const LETTER_VS = `#version 300 es
in vec2 p; out vec2 uv; out vec2 at;
uniform vec2 stage, center, size; uniform vec4 cell; uniform mat3 turn;
void main(){
  vec3 q = turn * vec3(p * size * .5, 0.);
  q.xy *= 1. / (1. - q.z / 700.);
  at = center + q.xy;
  uv = mix(cell.xy, cell.zw, p * .5 + .5);
  gl_Position = vec4(at / stage * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;

const LETTER_FS = `#version 300 es
precision highp float; in vec2 uv, at; out vec4 o;
uniform sampler2D ink, swell; uniform vec2 texel; uniform mat3 turn;
uniform float air, heat, look; uniform vec2 lamp;
uniform vec3 deep, base, glow, edge_, flat_;
void main(){
  vec2 m = texture(ink, uv).rg;
  float fill = smoothstep(.5 - fwidth(m.r), .5 + fwidth(m.r), m.r);
  float line = smoothstep(.5 - fwidth(m.g), .5 + fwidth(m.g), m.g);
  float h = texture(swell, uv).r;
  float hx = texture(swell, uv + vec2(texel.x, 0.)).r - texture(swell, uv - vec2(texel.x, 0.)).r;
  float hy = texture(swell, uv + vec2(0., texel.y)).r - texture(swell, uv - vec2(0., texel.y)).r;
  float z = sqrt(2. * max(h, 0.));
  vec3 n = turn * normalize(vec3(-hx * .5 * clamp(air, 0., 1.4), -hy * .5 * clamp(air, 0., 1.4), z + .9));
  n.y = -n.y;
  vec3 sun = normalize(vec3(-.45 + lamp.x * .5, .75 + lamp.y * .3, .75));
  float lit = dot(n, sun) * .5 + .5;
  vec3 c = mix(deep, base, smoothstep(.2, .85, lit));
  float shine = pow(max(0., dot(n, normalize(sun + vec3(0., 0., 1.)))), 26.);
  c = mix(c, glow, shine * .55 + heat * .12);
  c = mix(c, glow, smoothstep(.45, 1., 1. - n.z) * smoothstep(.1, -.7, n.y) * .3);
  if (look > .5 && look < 1.5) c = mix(edge_, c, fill);
  float puff = smoothstep(0., .55, air);
  float a = mix(fill, look > .5 && look < 1.5 ? line : fill, puff);
  o = vec4(mix(flat_, c, puff) * a, a);
}`;

const SHADOW_FS = `#version 300 es
precision highp float; in vec2 uv, at; out vec4 o; uniform sampler2D ink; uniform float air; uniform vec4 shade;
void main(){ float a = textureLod(ink, uv, 4.2).g * shade.a * clamp(air, 0., 1.); o = vec4(shade.rgb * a, a); }`;

// The lines of the background where they run over a letter.
const LINE_VS = `#version 300 es
in vec4 v; out vec2 w; uniform vec2 stage, off;
void main(){ w = v.zw; gl_Position = vec4((v.xy + off) / stage * vec2(2., -2.) + vec2(-1., 1.), 0., 1.); }`;
const LINE_FS = `#version 300 es
precision highp float; in vec2 w; out vec4 o; uniform vec3 tint; uniform float strong;
void main(){ float a = (1. - smoothstep(.6, 1., abs(w.x))) * min(w.y * strong, .85); o = vec4(tint * a, a); }`;

// A letter that pops falls apart into characters.
const BIT_VS = `#version 300 es
in vec4 v; in vec3 c; in vec2 g; out vec3 k; out float a; flat out vec3 t; uniform vec2 stage; uniform float scale;
void main(){ k = c; a = v.w; t = vec3(g.x, cos(g.y), sin(g.y)); gl_PointSize = v.z * scale; gl_Position = vec4(v.xy / stage * vec2(2., -2.) + vec2(-1., 1.), 0., 1.); }`;
const BIT_FS = `#version 300 es
precision highp float; in vec3 k; in float a; flat in vec3 t; out vec4 o; uniform sampler2D glyphs; uniform float many;
void main(){
  vec2 q = mat2(t.y, -t.z, t.z, t.y) * (gl_PointCoord - .5) * 1.3 + .5;
  if (any(lessThan(q, vec2(0.))) || any(greaterThan(q, vec2(1.)))) discard;
  float s = texture(glyphs, vec2((t.x + q.x) / many, q.y)).r * a;
  o = vec4(k * s, s);
}`;
const GLYPHS = '#$%&@*+=?!/<>{}[]01xX~^;:';

interface Cell { uv: [number, number, number, number]; width: number; advance: number }
interface Spring { at: number; to: number; v: number }
interface Letter {
  char: string;
  x: Spring; y: Spring; size: Spring; air: Spring; turn: Spring; tipX: Spring; tipY: Spring;
  seed: number;
  wait: number;
  leaving: number;
}
interface Bit { x: number; y: number; vx: number; vy: number; size: number; life: number; glyph: number; angle: number; spin: number; color: [number, number, number] }

const spring = (at: number, to = at): Spring => ({ at, to, v: 0 });
function pull(s: Spring, dt: number, stiff = STIFF, damp = DAMP) {
  s.v += ((s.to - s.at) * stiff - s.v * damp) * dt;
  s.at += s.v * dt;
}

const scratch = document.createElement('canvas').getContext('2d', { willReadFrequently: false });
function rgb(token: string): [number, number, number] {
  const hex = getComputedStyle(document.documentElement).getPropertyValue(token).trim().match(/^#([0-9a-f]{6})$/i)?.[1];
  if (!hex) return [0.3, 0.45, 0.2];
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
}

/** The words every phrase begins with stay on stage while the rest is exchanged. */
export function sharedStart(phrases: string[]): string {
  const words = phrases.map((phrase) => phrase.split(' '));
  let count = 0;
  while (words.every((list) => list.length > count + 1 && list[count] === words[0]![count])) count += 1;
  return words[0]!.slice(0, count).join(' ');
}

export function balloons(title: HTMLElement, phrases: string[], calm: () => boolean): (() => void) | null {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true });
  if (!gl || !scratch || !gl.getExtension('EXT_color_buffer_float')) return null;
  // Drawn by the processor it would take the page with it.
  const card = String(gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
  if (/swiftshader|llvmpipe|softpipe|basic render|software/i.test(card)) return null;
  const still = prefersReducedMotion();
  const family = getComputedStyle(title).fontFamily;

  const compile = (vs: string, fs: string) => {
    const program = gl.createProgram()!;
    for (const [type, text] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link');
    const found = new Map<string, WebGLUniformLocation | null>();
    return { program, at: (name: string) => { if (!found.has(name)) found.set(name, gl.getUniformLocation(program, name)); return found.get(name)!; } };
  };

  let solve: ReturnType<typeof compile>, body: typeof solve, shadow: typeof solve, strand: typeof solve, bit: typeof solve;
  try {
    solve = compile(QUAD_VS, SOLVE_FS);
    body = compile(LETTER_VS, LETTER_FS);
    shadow = compile(LETTER_VS, SHADOW_FS);
    strand = compile(LINE_VS, LINE_FS);
    bit = compile(BIT_VS, BIT_FS);
  } catch {
    return null;
  }

  const quad = gl.createBuffer();
  const strands = [0, 1].map(() => ({ buffer: gl.createBuffer(), count: 0 }));
  const bitBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const attribute = (program: WebGLProgram, name: string, buffer: WebGLBuffer | null, size: number, stride = 0, offset = 0) => {
    const at = gl.getAttribLocation(program, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset);
  };

  // ---- the atlas
  const cells = new Map<string, Cell>();
  const sheet = document.createElement('canvas');
  const pen = sheet.getContext('2d')!;
  const chars = [...new Set(phrases.join('').replace(/\s/g, ''))];
  const font = `700 ${ATLAS_FONT}px ${family}`;
  pen.font = font;
  const cellHeight = Math.ceil(ATLAS_FONT * CELL_HEIGHT);
  const pad = Math.ceil(ATLAS_FONT * CELL_PAD);
  let sheetX = 0;
  let sheetY = 0;
  const spots = chars.map((char) => {
    const advance = pen.measureText(char).width;
    const width = Math.ceil(advance) + pad * 2;
    if (sheetX + width > 2048) {
      sheetX = 0;
      sheetY += cellHeight;
    }
    const spot = { char, x: sheetX, y: sheetY, width, advance };
    sheetX += width;
    return spot;
  });
  sheet.width = 2048;
  sheet.height = sheetY + cellHeight;
  pen.font = font;
  pen.lineJoin = pen.lineCap = 'round';
  pen.globalCompositeOperation = 'lighter';
  pen.fillStyle = '#000';
  pen.fillRect(0, 0, sheet.width, sheet.height);
  for (const { char, x, y, width, advance } of spots) {
    // Red is the balloon, a little fatter than the letter. Green is the outline drawn around it.
    for (const [color, fat] of [['#f00', 0.035], ['#0f0', 0.075]] as const) {
      pen.fillStyle = pen.strokeStyle = color;
      pen.lineWidth = ATLAS_FONT * fat;
      // Fill and stroke would add up where they meet, so both are painted over each other at full strength: lighter stops at one.
      pen.fillText(char, x + pad, y + ATLAS_FONT * CELL_TOP);
      pen.strokeText(char, x + pad, y + ATLAS_FONT * CELL_TOP);
    }
    cells.set(char, { uv: [x / sheet.width, y / sheet.height, (x + width) / sheet.width, (y + cellHeight) / sheet.height], width: width / ATLAS_FONT, advance: advance / ATLAS_FONT });
  }

  const ink = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, ink);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const shards = document.createElement('canvas');
  const CELL = 48;
  shards.width = CELL * GLYPHS.length;
  shards.height = CELL;
  const nib = shards.getContext('2d')!;
  nib.fillStyle = '#000';
  nib.fillRect(0, 0, shards.width, CELL);
  nib.fillStyle = '#fff';
  nib.font = `500 ${CELL * 0.74}px "Commit Mono", monospace`;
  nib.textAlign = 'center';
  nib.textBaseline = 'middle';
  [...GLYPHS].forEach((glyph, i) => nib.fillText(glyph, (i + 0.5) * CELL, CELL * 0.53));
  const glyphs = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, glyphs);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, shards);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);

  // ---- how high it swells, from a coarse grid to a fine one
  const surface = (width: number, height: number) => {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, key, value);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, frame, width, height };
  };
  const fineWidth = sheet.width / 2;
  const fineHeight = Math.ceil(sheet.height / 2);
  let swell = surface(8, 8);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(solve.program);
  attribute(solve.program, 'p', quad, 2);
  gl.uniform1i(solve.at('ink'), 0);
  gl.uniform1i(solve.at('before'), 1);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, ink);
  gl.activeTexture(gl.TEXTURE1);
  for (let level = 4; level >= 0; level--) {
    const width = Math.max(8, fineWidth >> level);
    const height = Math.max(8, fineHeight >> level);
    const pair = [surface(width, height), surface(width, height)] as const;
    gl.viewport(0, 0, width, height);
    gl.uniform2f(solve.at('step_'), 1 / width, 1 / height);
    gl.uniform1f(solve.at('cell'), 2 ** level);
    let from = swell;
    for (let i = 0; i < 36; i++) {
      const to = pair[i % 2]!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
      gl.bindTexture(gl.TEXTURE_2D, from.texture);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      from = to;
    }
    gl.deleteTexture(swell.texture);
    const spare = pair[0] === from ? pair[1] : pair[0];
    gl.deleteTexture(spare.texture);
    gl.deleteFramebuffer(spare.frame);
    swell = from;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (gl.getError() !== gl.NO_ERROR) return null;

  // ---- the stage
  const start = sharedStart(phrases);
  let stageWidth = 0;
  let stageHeight = 0;
  let ratio = 1;
  let finest = 2;
  let size = MAX_FONT;
  let twoLines = false;
  let middle = 0;
  let originX = 0;
  let originY = 0;
  let current = 0;
  let letters: Letter[] = [];
  let bits: Bit[] = [];
  const look = Number(new URLSearchParams(location.search).get('look') ?? 0);
  type Tint = [number, number, number];
  const blend = (a: Tint, b: Tint, t: number) => a.map((v, i) => v + (b[i]! - v) * t) as Tint;
  let paint: Record<'deep' | 'base' | 'glow' | 'edge' | 'flat' | 'line', Tint> & { shade: [number, number, number, number]; over: number };

  function colors() {
    const dark = document.documentElement.classList.contains('dark');
    const [accent, strong, text, ground, weak] = ['--accent', '--accent-strong', '--text', '--bg', '--accent-weak'].map(rgb) as [Tint, Tint, Tint, Tint, Tint];
    const white: Tint = [1, 1, 1];
    const black: Tint = [0, 0, 0];
    const shade: [number, number, number, number] = dark ? [0, 0, 0, 0.45] : [0.12, 0.2, 0.06, 0.2];
    if (look === 1) paint = { deep: dark ? blend(weak, black, 0.35) : blend(weak, accent, 0.3), base: dark ? blend(weak, accent, 0.12) : blend(ground, white, 0.4), glow: dark ? blend(accent, white, 0.3) : white, edge: accent, flat: text, line: accent, shade, over: 1 };
    else if (look === 2) paint = { deep: dark ? blend(text, accent, 0.55) : black, base: dark ? text : blend(text, accent, 0.25), glow: dark ? white : blend(accent, ground, 0.45), edge: text, flat: text, line: dark ? blend(accent, black, 0.45) : blend(accent, ground, 0.35), shade, over: 2.2 };
    else paint = { deep: dark ? blend(accent, black, 0.5) : blend(strong, black, 0.25), base: dark ? blend(accent, white, 0.1) : blend(accent, ground, 0.1), glow: dark ? white : blend(accent, ground, 0.75), edge: text, flat: text, line: dark ? blend(accent, black, 0.6) : blend(accent, ground, 0.78), shade, over: dark ? 2.6 : 2.2 };
  }

  const widthOf = (text: string) => [...text].reduce((sum, char) => sum + (char === ' ' ? SPACE : cells.get(char)!.advance + TRACKING), -TRACKING);
  const rows = (phrase: string) => (twoLines && start ? [start, phrase.slice(start.length + 1)] : [phrase]);

  /** Where every letter of a phrase belongs, in the order they are read. */
  function places(phrase: string) {
    const lines = rows(phrase);
    const leading = size * 1.06;
    return lines.flatMap((line, row) => {
      let x = stageWidth / 2 - (widthOf(line) * size) / 2;
      const baseline = middle + size * 0.35 + (row - (lines.length - 1) / 2) * leading;
      const spots: { char: string; x: number; y: number }[] = [];
      for (const char of line) {
        if (char === ' ') {
          x += SPACE * size;
          continue;
        }
        const cell = cells.get(char)!;
        spots.push({ char, x: x + (cell.advance * size) / 2, y: baseline + (CELL_HEIGHT / 2 - CELL_TOP) * size });
        x += (cell.advance + TRACKING) * size;
      }
      return spots;
    });
  }

  function measure() {
    const box = title.getBoundingClientRect();
    stageWidth = document.documentElement.clientWidth;
    stageHeight = Math.ceil(box.height) + HEADROOM * 2;
    originX = -box.left;
    originY = -HEADROOM;
    middle = stageHeight / 2;
    ratio = Math.min(finest, window.devicePixelRatio || 1);
    canvas.width = Math.round(stageWidth * ratio);
    canvas.height = Math.round(stageHeight * ratio);
    canvas.style.cssText = `position:absolute;left:${originX}px;top:${originY}px;width:${stageWidth}px;height:${stageHeight}px;max-width:none;pointer-events:none`;
    twoLines = stageWidth < 640;
    const room = Math.min(stageWidth - 32, 1152);
    size = Math.min(MAX_FONT, room / Math.max(...phrases.flatMap((phrase) => rows(phrase).map((line) => widthOf(line)))), box.height / (twoLines ? 2.1 : 1.1));
  }

  const letter = (char: string, x: number, y: number, wait: number): Letter => ({
    char, x: spring(x), y: spring(y), size: spring(0, 1), air: spring(0, 1), turn: spring((Math.random() - 0.5) * 0.9, 0), tipX: spring(0), tipY: spring(0), seed: Math.random() * 6.28, wait, leaving: 0,
  });

  function settle() {
    const spots = places(phrases[current]!);
    const staying = letters.filter((l) => !l.leaving);
    staying.forEach((l, i) => {
      l.x.to = spots[i]!.x;
      l.y.to = spots[i]!.y;
    });
  }

  /** The balloons begin as the flat letters of the page, exactly where those are, and are blown up from there. */
  function open() {
    const spots = places(phrases[0]!);
    const box = canvas.getBoundingClientRect();
    const scale = parseFloat(getComputedStyle(title).fontSize) / size;
    const found: { x: number; y: number }[] = [];
    const walk = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const text = node.textContent ?? '';
      for (let i = 0; i < text.length; i++) {
        if (/\s/.test(text[i]!)) continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        found.push({ x: r.left + r.width / 2 - box.left, y: r.top + r.height / 2 - box.top });
      }
    }
    letters = spots.map((spot, i) => {
      const l = letter(spot.char, spot.x, spot.y, still ? 0 : i * 0.035);
      if (still) {
        l.size.at = l.air.at = 1;
        l.turn.at = 0;
      } else if (found.length === spots.length) {
        l.x.at = found[i]!.x;
        l.y.at = found[i]!.y;
        l.size.at = scale;
        l.turn.at = 0;
      }
      return l;
    });
  }

  function change() {
    const before = phrases[current]!;
    current = (current + 1) % phrases.length;
    const spots = places(phrases[current]!);
    const keep = start.replace(/\s/g, '').length;
    const staying = letters.filter((l) => !l.leaving);
    if (staying.length !== before.replace(/\s/g, '').length) return;
    staying.slice(keep).forEach((l, i) => {
      l.leaving = 0.001;
      l.wait = i * 0.025;
      l.x.v = (Math.random() - 0.5) * 260;
      l.turn.v = (Math.random() - 0.5) * 9;
    });
    const gone = letters.filter((l) => l.leaving);
    const fresh = spots.slice(keep).map((spot, i) => letter(spot.char, spot.x, spot.y + size * 0.5, 0.22 + i * 0.04));
    fresh.forEach((l, i) => { l.y.to = spots[keep + i]!.y; });
    letters = [...staying.slice(0, keep), ...fresh, ...gone];
    settle();
  }

  // ---- the hand
  const hand = { x: -1e4, y: -1e4, over: -1 };
  const lamp = { x: spring(0), y: spring(0) };

  function near(x: number, y: number) {
    return letters.findIndex((l) => !l.leaving && Math.abs(l.x.at - x) < cells.get(l.char)!.advance * size * 0.5 + 4 && Math.abs(l.y.to + size * 0.02 - y) < size * 0.5);
  }

  function onMove(event: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    hand.x = event.clientX - box.left;
    hand.y = event.clientY - box.top;
    lamp.x.to = Math.max(-1, Math.min(1, (hand.x / stageWidth) * 2 - 1));
    lamp.y.to = Math.max(-1, Math.min(1, -((event.clientY - box.top - middle) / 320)));
    const over = event.target instanceof Node && title.parentElement?.contains(event.target) ? near(hand.x, hand.y) : -1;
    if (over >= 0 && over !== hand.over && letters[over]) {
      letters[over].size.v += 2.4;
      letters[over].turn.v += (Math.random() - 0.5) * 7;
    }
    hand.over = over;
    title.style.cursor = over >= 0 ? 'pointer' : '';
  }

  function onLeave() {
    hand.x = hand.y = -1e4;
    hand.over = -1;
  }

  function onPress(event: PointerEvent) {
    onMove(event);
    const l = letters[hand.over];
    if (!l || l.air.at < 0.6) return;
    const tints = [rgb('--accent'), rgb('--accent-strong'), paint.edge, rgb('--control-line')];
    for (let i = 0; i < 30; i++) {
      const angle = Math.random() * 6.28;
      const speed = 120 + Math.random() * 360;
      bits.push({ x: l.x.at, y: l.y.at, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 120, size: 15 + Math.random() * 11, life: 1, glyph: Math.floor(Math.random() * GLYPHS.length), angle: (Math.random() - 0.5) * 1.2, spin: (Math.random() - 0.5) * 9, color: tints[i % tints.length]! });
    }
    for (const other of letters) {
      if (other === l || other.leaving) continue;
      const dx = other.x.at - l.x.at;
      const push = Math.max(0, 1 - Math.abs(dx) / 260);
      other.x.v += Math.sign(dx) * push * 420;
      other.turn.v += Math.sign(dx) * push * 7;
    }
    l.size.at = 0;
    l.size.v = 0;
    l.air.at = 0;
    l.air.v = 0;
    l.wait = 0.55;
    if (event.pointerType !== 'mouse') onLeave();
  }

  // ---- one frame
  const turnOf = (l: Letter, z: number): Float32Array => {
    const [cx, sx, cy, sy, cz, sz] = [Math.cos(l.tipX.at), Math.sin(l.tipX.at), Math.cos(l.tipY.at), Math.sin(l.tipY.at), Math.cos(z), Math.sin(z)];
    return new Float32Array([cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz, -cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz, sy, -sx * cy, cx * cy]);
  };
  let quiet = still ? 1 : 0;

  function drawLetters(list: { l: Letter; i: number }[], time: number, pass: typeof body, shade: boolean) {
    gl!.useProgram(pass.program);
    attribute(pass.program, 'p', quad, 2);
    gl!.uniform2f(pass.at('stage'), stageWidth, stageHeight);
    gl!.uniform1i(pass.at('ink'), 0);
    if (shade) gl!.uniform4f(pass.at('shade'), ...paint.shade);
    else {
      gl!.uniform1i(pass.at('swell'), 1);
      gl!.uniform2f(pass.at('texel'), 1 / swell.width, 1 / swell.height);
      gl!.uniform1f(pass.at('look'), look);
      gl!.uniform2f(pass.at('lamp'), lamp.x.at, lamp.y.at);
      gl!.uniform3f(pass.at('deep'), ...paint.deep);
      gl!.uniform3f(pass.at('base'), ...paint.base);
      gl!.uniform3f(pass.at('glow'), ...paint.glow);
      gl!.uniform3f(pass.at('edge_'), ...paint.edge);
      gl!.uniform3f(pass.at('flat_'), ...paint.flat);
    }
    for (const { l, i } of list) {
      if (l.size.at <= 0.01) continue;
      const cell = cells.get(l.char)!;
      const sway = (1 - quiet) * Math.min(1, Math.max(0, l.air.at));
      const bob = Math.sin(time * 1.5 + l.seed) * size * 0.032 * sway;
      const z = l.turn.at + Math.sin(time * 1.1 + l.seed * 1.7) * 0.035 * sway;
      const scale = size * l.size.at;
      gl!.uniform2f(pass.at('center'), l.x.at + (shade ? size * 0.03 : 0), l.y.at + bob + (shade ? size * 0.13 : 0));
      gl!.uniform2f(pass.at('size'), cell.width * scale, CELL_HEIGHT * scale);
      gl!.uniform4f(pass.at('cell'), ...cell.uv);
      gl!.uniformMatrix3fv(pass.at('turn'), false, turnOf(l, z));
      gl!.uniform1f(pass.at('air'), l.air.at);
      if (!shade) gl!.uniform1f(pass.at('heat'), i === hand.over ? 1 : Math.max(0, 1 - Math.hypot(l.x.at - hand.x, l.y.at - hand.y) / REACH) * 0.6);
      gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
    }
  }

  /** The very lines of the background, taken from the drawing behind the page, so that a line goes on over a letter where it left off beside it. */
  function takeLines() {
    const art = document.querySelector<SVGSVGElement>('.flow-bg__art');
    const sheetOf = [[], []] as number[][];
    if (art && getComputedStyle(art.parentElement!).display !== 'none') {
      const from = art.getBoundingClientRect();
      const box = canvas.getBoundingClientRect();
      const dx = from.left - box.left;
      const dy = from.top - box.top;
      const dim = parseFloat(getComputedStyle(art.parentElement!).opacity);
      [...art.querySelectorAll('path')].forEach((path, index) => {
        const reach = path.getBBox();
        if (reach.y + dy > stageHeight || reach.y + reach.height + dy < 0) return;
        const half = parseFloat(path.getAttribute('stroke-width')!) / 2 + 0.75;
        const alpha = parseFloat(path.getAttribute('stroke-opacity')!) * dim;
        const length = path.getTotalLength();
        const points: DOMPoint[] = [];
        for (let at = 0; at <= length; at += LINE_STEP) points.push(path.getPointAtLength(at));
        const list = sheetOf[index % 2]!;
        points.forEach((point, i) => {
          const a = points[Math.max(0, i - 1)]!;
          const b = points[Math.min(points.length - 1, i + 1)]!;
          const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          const nx = (-(b.y - a.y) / long) * half;
          const ny = ((b.x - a.x) / long) * half;
          const left = [point.x + dx - nx, point.y + dy - ny, -1, alpha];
          const right = [point.x + dx + nx, point.y + dy + ny, 1, alpha];
          // Repeated corners hide the jump from one line to the next.
          if (i === 0 && list.length) list.push(...list.slice(-4), ...left);
          list.push(...left, ...right);
        });
      });
    }
    sheetOf.forEach((list, i) => {
      gl!.bindBuffer(gl!.ARRAY_BUFFER, strands[i]!.buffer);
      gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array(list), gl!.STATIC_DRAW);
      strands[i]!.count = list.length / 4;
    });
  }

  /** Every other line passes in front of this letter, the rest behind it. It leaves paint only where the letter is. */
  function drawLines(l: Letter, i: number) {
    const set = strands[i % 2]!;
    if (!set.count || l.size.at < 0.05) return;
    const reach = size * l.size.at;
    gl!.enable(gl!.SCISSOR_TEST);
    gl!.scissor(Math.round((l.x.at - reach * 0.6) * ratio), Math.round((stageHeight - l.y.at - reach * 0.85) * ratio), Math.round(reach * 1.2 * ratio), Math.round(reach * 1.7 * ratio));
    gl!.blendFunc(gl!.DST_ALPHA, gl!.ONE_MINUS_SRC_ALPHA);
    gl!.useProgram(strand.program);
    attribute(strand.program, 'v', set.buffer, 4);
    gl!.uniform2f(strand.at('stage'), stageWidth, stageHeight);
    gl!.uniform2f(strand.at('off'), 1, 2.5);
    gl!.uniform3f(strand.at('tint'), ...blend(paint.deep, [0, 0, 0], 0.4));
    gl!.uniform1f(strand.at('strong'), 0.5);
    gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, set.count);
    gl!.uniform2f(strand.at('off'), 0, 0);
    gl!.uniform3f(strand.at('tint'), ...paint.line);
    gl!.uniform1f(strand.at('strong'), paint.over);
    gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, set.count);
    gl!.blendFunc(gl!.ONE, gl!.ONE_MINUS_SRC_ALPHA);
    gl!.disable(gl!.SCISSOR_TEST);
  }

  function drawBits() {
    if (!bits.length) return;
    gl!.useProgram(bit.program);
    const data = new Float32Array(bits.flatMap((b) => [b.x, b.y, b.size, Math.min(1, b.life * 2), ...b.color, b.glyph, b.angle]));
    gl!.bindBuffer(gl!.ARRAY_BUFFER, bitBuffer);
    gl!.bufferData(gl!.ARRAY_BUFFER, data, gl!.DYNAMIC_DRAW);
    attribute(bit.program, 'v', bitBuffer, 4, 36, 0);
    attribute(bit.program, 'c', bitBuffer, 3, 36, 16);
    attribute(bit.program, 'g', bitBuffer, 2, 36, 28);
    gl!.activeTexture(gl!.TEXTURE2);
    gl!.bindTexture(gl!.TEXTURE_2D, glyphs);
    gl!.uniform1i(bit.at('glyphs'), 2);
    gl!.uniform1f(bit.at('many'), GLYPHS.length);
    gl!.uniform2f(bit.at('stage'), stageWidth, stageHeight);
    gl!.uniform1f(bit.at('scale'), ratio);
    gl!.drawArrays(gl!.POINTS, 0, bits.length);
  }

  function draw(time: number) {
    gl!.viewport(0, 0, canvas.width, canvas.height);
    gl!.clearColor(0, 0, 0, 0);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.enable(gl!.BLEND);
    gl!.blendFunc(gl!.ONE, gl!.ONE_MINUS_SRC_ALPHA);
    gl!.activeTexture(gl!.TEXTURE1);
    gl!.bindTexture(gl!.TEXTURE_2D, swell.texture);
    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, ink);
    const all = letters.map((l, i) => ({ l, i }));
    drawLetters(all, time, shadow, true);
    for (const one of all) {
      drawLetters([one], time, body, false);
      drawLines(one.l, one.i);
    }
    drawBits();
  }

  function move(dt: number) {
    pull(lamp.x, dt, 60, 12);
    pull(lamp.y, dt, 60, 12);
    quiet += ((calm() ? 1 : 0) - quiet) * Math.min(1, dt * 3);
    for (const l of letters) {
      if (l.wait > 0) {
        l.wait -= dt;
        continue;
      }
      if (l.leaving) {
        // Let go of: it loses its air and shoots up, the way a balloon does.
        l.leaving += dt;
        l.y.v -= 1500 * dt;
        l.x.v += Math.sin(l.leaving * 26 + l.seed) * 1500 * dt;
        l.x.at += l.x.v * dt;
        l.y.at += l.y.v * dt;
        l.turn.at += l.turn.v * dt;
        l.size.at = Math.max(0, 1 - l.leaving * 1.9);
        continue;
      }
      const dx = l.x.at - hand.x;
      const dy = l.y.at - hand.y;
      const away = Math.hypot(dx, dy) || 1;
      const push = Math.max(0, 1 - away / REACH);
      l.x.v += (dx / away) * push * push * 1500 * dt;
      l.y.v += (dy / away) * push * push * 1500 * dt;
      l.tipY.to = (push > 0 ? (dx / REACH) * -0.9 * push : 0) + lamp.x.at * 0.22 * (1 - quiet);
      l.tipX.to = (push > 0 ? (dy / REACH) * 0.9 * push : 0) + lamp.y.at * 0.18 * (1 - quiet);
      for (const s of [l.x, l.y]) pull(s, dt);
      for (const s of [l.size, l.turn]) pull(s, dt, 190, 11);
      pull(l.air, dt, 90, 11);
      for (const s of [l.tipX, l.tipY]) pull(s, dt, 110, 14);
    }
    letters = letters.filter((l) => l.leaving < 0.55);
    for (const b of bits) {
      b.life -= dt * 1.05;
      b.angle += b.spin * dt;
      b.vy += 620 * dt;
      b.vx *= 1 - 1.6 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
    }
    bits = bits.filter((b) => b.life > 0);
  }

  colors();
  canvas.setAttribute('aria-hidden', 'true');
  title.insertAdjacentElement('beforeend', canvas);
  measure();
  open();
  title.dataset.balloons = 'on';
  takeLines();

  let frame = 0;
  let last = 0;
  let began = 0;
  let changed = 0;
  let seen = true;
  let slow = 0;

  /** A page that stutters is worse than a plain headline: first fewer pixels, then no balloons at all. */
  function keepsUp(took: number): boolean {
    slow = Math.max(0, slow + (took > 30 ? 1 : -0.5));
    if (slow < 40) return true;
    slow = 0;
    if (finest === 1) return false;
    finest = 1;
    measure();
    return true;
  }

  function tick(now: number) {
    if (last && !keepsUp(now - last)) return stop();
    frame = requestAnimationFrame(tick);
    if (!began) began = changed = now;
    const dt = Math.min(0.032, (now - (last || now)) / 1000);
    last = now;
    if (calm()) changed = now;
    else if (now - changed > HOLD_MS && phrases.length > 1) {
      changed = now;
      change();
    }
    move(dt / 2);
    move(dt / 2);
    draw((now - began) / 1000);
  }

  const run = () => {
    cancelAnimationFrame(frame);
    last = 0;
    if (still) draw(2);
    else if (seen && !document.hidden) frame = requestAnimationFrame(tick);
  };

  const sight = new IntersectionObserver(([entry]) => { seen = entry!.isIntersecting; run(); });
  sight.observe(title);
  const theme = new MutationObserver(() => { colors(); takeLines(); if (still) run(); });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  const art = document.querySelector('.flow-bg__art');
  const lines = new MutationObserver(() => { takeLines(); if (still) run(); });
  if (art) lines.observe(art, { childList: true });
  let wide = stageWidth;
  const resize = new ResizeObserver(() => {
    if (document.documentElement.clientWidth === wide && canvas.style.height === `${Math.ceil(title.getBoundingClientRect().height) + HEADROOM * 2}px`) return;
    wide = document.documentElement.clientWidth;
    measure();
    settle();
    takeLines();
    if (still) for (const l of letters) { l.x.at = l.x.to; l.y.at = l.y.to; }
    run();
  });
  resize.observe(document.documentElement);
  resize.observe(title);
  document.addEventListener('visibilitychange', run);
  if (!still) {
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    title.addEventListener('pointerdown', onPress);
  }

  const stop = () => {
    cancelAnimationFrame(frame);
    sight.disconnect();
    theme.disconnect();
    lines.disconnect();
    resize.disconnect();
    document.removeEventListener('visibilitychange', run);
    window.removeEventListener('pointermove', onMove);
    document.documentElement.removeEventListener('pointerleave', onLeave);
    title.removeEventListener('pointerdown', onPress);
    canvas.remove();
    delete title.dataset.balloons;
  };
  // Without its graphics card the page falls back to the headline it has had all along.
  canvas.addEventListener('webglcontextlost', () => stop());
  return stop;
}
