// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The HUD readouts: what src/hud_model.js says, drawn on the HUD through
 * cluster-render (its `hud` target), beside what BMW draws there itself:
 * its speed, speed limit and cruise control in the left column (x 120-350,
 * y 150-380 of the 800x480 HUD, kept free) and its navigation arrows.
 *
 * Text layers draw from fonts baked at the sizes drawn (tools/hud_font.py),
 * sent once; the car ahead's symbol, the rev band, the g-force circle and
 * the blind spot's glow are small shaders. A change sends a string or a
 * uniform, at most UPDATE_MS apart (a blind-spot warning at once). With
 * nothing to show every layer is hidden and the HUD goes back to BMW alone.
 *
 * The HUD map's state and the route come from waze-on-cluster's status file
 * (world readable). While a route guides, the readouts stay and the next
 * manoeuvre is drawn above them (src/hud_nav.js): its arrow, the distance
 * to it with a bar that fills over the last 800 m, the road it leads to,
 * the manoeuvre after it, small, and the lanes (where the phone says them)
 * in a row left of the arrow, above BMW's column. The HUD's slot is ours
 * then, so BMW's own arrows and lane bar give way to ours. In Sport the
 * guidance takes the rev band's place, smaller: the lanes, the arrow, the
 * distance and its bar. While the
 * junction map is on the HUD, or a route guides that waze-on-cluster says
 * nothing of (an older one), only the glow stays (stepAside).
 *
 *   const r = new HudReadouts({ log, signals, render: () => new ClusterRender(...) });
 * Each element can be moved (src/hud_layout.js, the HUD layout page): the
 * layers go where the offsets say, moved at once when they change. The test
 * shows one view ('comfort' or 'sport') with made-up values (fakeCar), the
 * blind spot's glows too, whatever the car, the route or the switch says,
 * until it is ended or TEST_MAX_MS has passed.
 *
 *   r.setEnabled(true);   // starts; false hides everything and lets go of the HUD
 *   r.setOffsets(off);    // where each element goes
 *   r.setTest('sport');   // the test; null ends it
 *   r.state()             // 'off' | 'connecting' | 'waiting' | 'showing' | 'no-hud'
 */
const fs = require('fs');
const EventEmitter = require('events');
const { HudModel, TONE, REV_RED } = require('./hud_model.js');
const { normalize, place, fakeCar, groupParts } = require('./hud_layout.js');
const nav = require('./hud_nav.js');

const STATUS_FILE = '/run/waze-on-cluster/status.json';
const STATUS_POLL_MS = 250;
const STATUS_MAX_AGE_MS = 3000;
const STATUS_READ_GRACE_MS = 500;
const UPDATE_MS = 100;
/* the test ends by itself after this long, should the page be left open */
const TEST_MAX_MS = 10 * 60 * 1000;
/* the layout is drawn for this size and scaled to the HUD the hello names */
const BASE_W = 800, BASE_H = 480;

/* an element fades in and out over this long (ms); a colour change crossfades over COLOR_MS */
const FADE_MS = 240;
const COLOR_MS = 160;

const COLORS = {};
COLORS[TONE.white] = [1, 1, 1, 1];
COLORS[TONE.amber] = [1, 0.78, 0.20, 1];
COLORS[TONE.red] = [1, 0.40, 0.30, 1];
COLORS[TONE.dim] = [0.85, 0.88, 0.91, 1];
/* the route's glacier blue; the car ahead at a safe gap; the gear; a second line (the road) */
const ACCENT = 'accent', SAFE = 'safe', STEEL = 'steel', SUB = 'sub';
COLORS[ACCENT] = [0.35, 0.92, 1, 1];
COLORS[SAFE] = [0.50, 1, 0.72, 1];
COLORS[STEEL] = [0.93, 0.97, 1, 1];
COLORS[SUB] = [0.93, 0.96, 1, 1];

const PREC = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';
const BOX = 'float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; ' +
    'return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }\n';

/* The car ahead from behind, in outline: the cabin, the body with its lamps, the tyres, and two lines of
 * road under it. u_body the outline's colour, u_color the road's (the gap's tone). In a 40 x 33 layer. */
const CAR_FS = PREC + BOX + `
varying vec2 v_uv;
uniform vec4 u_color;
uniform vec4 u_body;
uniform float u_alpha;
float seg(vec2 p, vec2 a, vec2 b) {
    vec2 v = b - a;
    return length(p - a - v * clamp(dot(p - a, v) / max(dot(v, v), 0.001), 0.0, 1.0));
}
void main() {
    vec2 p = vec2(abs(v_uv.x - 0.5) * 40.0, v_uv.y * 33.0);
    float cabin = min(seg(p, vec2(0.0, 1.5), vec2(8.0, 1.5)), seg(p, vec2(8.0, 1.5), vec2(14.5, 9.5)));
    float body = abs(box(p - vec2(0.0, 15.0), vec2(18.0, 5.5), 3.0));
    float glass = seg(p, vec2(0.0, 9.5), vec2(13.0, 9.5));
    float lamp = seg(p, vec2(11.5, 14.5), vec2(15.0, 14.5));
    float tyre = seg(p, vec2(15.0, 20.5), vec2(15.0, 23.0));
    float car = min(min(cabin, body), min(min(glass, lamp), tyre)) - 1.15;
    float road = min(seg(p, vec2(0.0, 27.5), vec2(13.0, 27.5)), seg(p, vec2(0.0, 31.5), vec2(9.0, 31.5))) - 1.15;
    float c = 1.0 - smoothstep(-0.55, 0.55, car);
    float r = (1.0 - smoothstep(-0.55, 0.55, road)) * (1.0 - c);
    vec4 col = c * u_body + r * u_color;
    gl_FragColor = vec4(col.rgb / max(c + r, 0.001), max(c * u_body.a, r * u_color.a) * u_alpha);
}`;

/* A small schematic in the layout test only. No video, stream, route
 * request, map ownership flag or synthetic vehicle input. */
const DEMO_FS = PREC + BOX + `
varying vec2 v_uv;
uniform float u_alpha;
uniform float u_kind;
uniform float u_progress;
float lineDist(vec2 p, vec2 a, vec2 b) {
    vec2 d = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0));
}
void main() {
    vec2 p = (v_uv - 0.5) * vec2(288.0,124.0);
    float edge = 1.0 - smoothstep(-1.0, 0.0, box(p, vec2(144.0,62.0),10.0));
    vec2 q = p + vec2(0.0, 16.0 - 18.0*u_progress);
    float roads = min(abs(q.x), min(abs(q.y), abs(abs(q.x + q.y*0.42)-83.0)));
    float route = lineDist(q, vec2(0.0,84.0), vec2(0.0));
    if (u_kind < 2.5) {
        vec2 end = u_kind < 0.5 ? vec2(150.0,0.0) :
                   u_kind < 1.5 ? vec2(-150.0,0.0) : vec2(-90.0,-72.0);
        route = min(route, lineDist(q, vec2(0.0), end));
    } else if (u_kind < 3.5) {
        route = min(abs(length(q)-20.0),lineDist(q,vec2(0.0,84.0),vec2(0.0,20.0)));
        route = min(route,lineDist(q,vec2(0.0,-20.0),vec2(0.0,-80.0)));
        roads = max(roads,20.0-length(q));
    } else {
        route = min(route,abs(length(q)-8.0));
    }
    vec3 col = mix(vec3(0.025,0.06,0.09),vec3(0.28,0.40,0.46),1.0-smoothstep(2.0,3.0,roads));
    col = mix(col,vec3(0.20,0.86,1.0),1.0-smoothstep(4.0,5.0,route));
    vec2 v = p - vec2(0.0,35.0);
    float marker = max(abs(v.x) - (v.y+14.0)*0.46, v.y-6.0-abs(v.x)*0.4);
    col = mix(col,vec3(1.0),1.0-smoothstep(-0.5,0.5,marker));
    gl_FragColor = vec4(col,edge*u_alpha);
}`;

/* BMW's own line above its speed, carried on to the right: its left end over BMW's, solid, so the two read
 * as one line; its right end fades out. */
const GEAR_LINE_FS = PREC + `varying vec2 v_uv;
uniform float u_alpha;
void main() {
    gl_FragColor = vec4(1.0, 1.0, 1.0, u_alpha * (1.0 - smoothstep(0.92, 1.0, v_uv.x)));
}`;

/* the hairline between the time gap and the car ahead's distance and closing speed */
const GAP_RULE_FS = PREC + `varying vec2 v_uv;
uniform float u_alpha;
void main() {
    gl_FragColor = vec4(0.85, 0.91, 0.96, u_alpha);
}`;

/* the closing speed's sign: a chevron up (closing), down (pulling away), or two bars (steady); u_dir 1, -1, 0 */
const REL_FS = PREC + 'varying vec2 v_uv;\nuniform vec4 u_color;\nuniform float u_alpha;\nuniform float u_dir;\n' + `
float seg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
}
void main() {
    vec2 p = vec2(v_uv.x * 2.0 - 1.0, 1.0 - v_uv.y * 2.0);
    float d;
    if (abs(u_dir) < 0.5) {
        d = min(seg(p, vec2(-0.6, 0.28), vec2(0.6, 0.28)), seg(p, vec2(-0.6, -0.28), vec2(0.6, -0.28))) - 0.15;
    } else {
        float s = u_dir > 0.0 ? 1.0 : -1.0;
        vec2 q = vec2(p.x, p.y * s);
        d = min(seg(q, vec2(-0.62, -0.3), vec2(0.0, 0.34)), seg(q, vec2(0.0, 0.34), vec2(0.62, -0.3))) - 0.17;
    }
    float aa = 1.4 / 16.0;
    gl_FragColor = vec4(u_color.rgb, u_color.a * u_alpha * (1.0 - smoothstep(-aa, aa, d)));
}`;

/* the rev band: an arc of segments, lit to u_rev, red from u_red */
const REV_FS = PREC + 'varying vec2 v_uv;\nuniform float u_rev;\nuniform float u_red;\nuniform float u_alpha;\n' + `
void main() {
    float c = 2.0 * v_uv.x - 1.0;
    float d = abs(v_uv.y - (0.3 + 0.45 * c * c));
    float band = 1.0 - smoothstep(0.1, 0.14, d);
    float n = 36.0;
    float seg = smoothstep(0.0, 0.06, fract(v_uv.x * n)) * (1.0 - smoothstep(0.72, 0.78, fract(v_uv.x * n)));
    float at = (floor(v_uv.x * n) + 0.5) / n;
    vec3 col = at >= u_red ? vec3(1.0, 0.24, 0.18) : at >= u_red - 0.12 ? vec3(1.0, 0.66, 0.12) : vec3(1.0);
    float lit = at <= u_rev ? 1.0 : 0.14;
    gl_FragColor = vec4(col, band * seg * lit * u_alpha);
}`;

/* the g-force circle: rings at half and full scale, a cross, the dot at u_g (-1..1, y down) */
const G_FS = PREC + 'varying vec2 v_uv;\nuniform vec2 u_g;\nuniform float u_alpha;\n' + `
void main() {
    vec2 p = (v_uv - 0.5) * 2.0;
    float r = length(p);
    float outer = 1.0 - smoothstep(0.015, 0.035, abs(r - 0.92));
    float inner = 1.0 - smoothstep(0.01, 0.03, abs(r - 0.46));
    float xhair = (1.0 - smoothstep(0.008, 0.022, min(abs(p.x), abs(p.y)))) * step(r, 0.92);
    float grid = max(outer, max(inner * 0.6, xhair * 0.45));
    float spot = 1.0 - smoothstep(0.1, 0.14, length(p - u_g * 0.92));
    gl_FragColor = vec4(mix(vec3(0.8), vec3(1.0, 0.66, 0.12), spot), max(grid * 0.5, spot) * u_alpha);
}`;

/* Supplementary, steady side marker: a compact warning triangle and
 * exclamation rather than an ambiguous vertical divider or flashing glow.
 * It never changes BMW's own warning arbitration. */
const GLOW_FS = PREC + 'varying vec2 v_uv;\nuniform float u_side;\nuniform float u_alpha;\n' + BOX + `
float seg(vec2 p, vec2 a, vec2 b) {
    vec2 v = b - a;
    return length(p - a - v * clamp(dot(p - a, v) / max(dot(v, v), 0.001), 0.0, 1.0));
}
void main() {
    vec2 p = vec2((v_uv.x - 0.5) * 40.0, (v_uv.y - 0.5) * 44.0);
    p.x += u_side < 0.5 ? 2.0 : -2.0;
    vec2 a = vec2(0.0, -16.0), b = vec2(-15.0, 12.0), c = vec2(15.0, 12.0);
    float outline = min(seg(p, a, b), min(seg(p, b, c), seg(p, c, a))) - 1.8;
    float mark = min(box(p - vec2(0.0, -2.5), vec2(1.7, 5.2), 1.2), length(p - vec2(0.0, 6.0)) - 1.8);
    float d = min(outline, mark);
    gl_FragColor = vec4(1.0, 0.68, 0.12, (1.0 - smoothstep(-0.6, 0.6, d)) * u_alpha);
}`;

/* a layer that draws nothing: it holds the HUD's navigation lease (hud_nav_claim) while a route guides,
 * whether our arrow or the HUD map shows it */
const CLAIM_FS = PREC + 'varying vec2 v_uv;\nvoid main() { gl_FragColor = vec4(0.0); }';

/* Where each piece goes on the 800x480 HUD: x, y, w, h; a text by its baseline (base) and its font's line.
 * BMW draws its speed, speed limit and cruise control at x 120-350, y 150-380: the readouts keep out. */
/* what the driver sees of the 800x480 HUD */
const VISIBLE = { x0: 112, y0: 100, x1: 688, y1: 380 };
const LAYOUT = {
    /* comfort, one row under the line: the gear right of BMW's speed; the car ahead, its time gap (its unit
     * after it, smaller), a hairline, then its distance over its closing speed */
    gear: { font: 'gear', x: 360, base: 375, w: 70, align: 'left' },
    /* Raised to match the factory speed rail on the G-Series HUD. */
    gearLine: { x: 336, y: 329, w: 352, h: 3 },
    car: { x: 432, y: 347, w: 40, h: 33 },
    gap: { font: 'mid', x: 482, base: 373, w: 80, align: 'left' },
    /* after: drawn right after that text, by gap pixels, on its baseline (x and base only a starting guess) */
    gapUnit: { font: 'unit', after: 'gap', gap: 3, x: 536, base: 373, w: 24, align: 'left' },
    gapRule: { x: 580, y: 347, w: 2, h: 32 },
    gapM: { font: 'tiny', x: 592, base: 358, w: 96, align: 'left' },
    relIcon: { x: 592, y: 364, w: 9, h: 11 },
    rel: { font: 'tiny', x: 605, base: 375, w: 83, align: 'left' },
    /* Sport: the rev band across the top, the gear big in the middle, g at the right, the rest below */
    rev: { x: 150, y: 100, w: 500, h: 48 },
    big: { font: 'big', x: 372, base: 252, w: 174, align: 'center' },
    rpm: { font: 'small', x: 372, base: 284, w: 174, align: 'center' },
    /* clear of the right blind-spot glow (x 648) */
    g: { x: 544, y: 162, w: 100, h: 100 },
    gText: { font: 'small', x: 514, base: 290, w: 160, align: 'center' },
    sportGap: { font: 'small', x: 372, base: 311, w: 308, align: 'right' },
    temps: { font: 'small', x: 372, base: 356, w: 308, align: 'right' },
    /* the blind spot, at the visible HUD's left and right edges */
    glowL: { x: 112, y: 195, w: 40, h: 44 },
    glowR: { x: 648, y: 195, w: 40, h: 44 },
    /* a route's next manoeuvre across the top: the lanes, the arrow (both above BMW's column), the distance
     * (its unit after it in blue), the road under it and the bar that fills as the turn nears, the group
     * about the HUD's middle; in Sport
     * (sport:) smaller, where the rev band was */
    navArrow: { x: 352, y: 100, w: 64, h: 64, sport: { x: 362, y: 104, w: 44, h: 44 } },
    navDist: { font: 'dist', x: 424, base: 144, w: 160, align: 'left', sport: { x: 414, base: 142, w: 170 } },
    navUnit: { font: 'unit', after: 'navDist', gap: 5, x: 514, base: 144, w: 44, align: 'left' },
    navRoad: { font: 'road', x: 426, base: 172, w: 262, align: 'left' },
    navBar: { x: 426, y: 181, w: 190, h: 4 },
    /* the lanes against the arrow, a row above BMW's column */
    navLanes: { x: 150, y: 104, w: 190, h: 46 },
    navClaim: { x: 398, y: 238, w: 4, h: 4 },
};
/* the route's layers, and those of them Sport leaves out */
const NAV_PARTS = ['navArrow', 'navDist', 'navUnit', 'navRoad', 'navBar', 'navLanes'];
const NAV_NOT_SPORT = ['navRoad', 'navBar'];
/* the pieces each view shows */
const SHOWS = {
    comfort: ['gear', 'gearLine', 'car', 'gap', 'gapUnit', 'gapRule', 'gapM', 'relIcon', 'rel'],
    sport: ['gearLine', 'rev', 'big', 'rpm', 'g', 'gText', 'sportGap', 'temps'],
    aside: [],
};
/* layers shown or hidden at once: the lease's */
const NO_FADE = ['navClaim', 'navLanes', 'glowL', 'glowR'];
// Keep left-hand instructions above the factory speed/cruise column.
const SPLIT = {
    navArrow: { x: 150, y: 100, w: 48, h: 48 },
    navDist: { x: 210, base: 138, w: 146 },
    navRoad: { x: 352, base: 252, w: 288 },
    navLanes: { x: 408, y: 266 },
};
const MAP_REPLACED = ['navArrow', 'navDist', 'navUnit', 'navRoad', 'navBar'];

/* the baked fonts (src/hud_font_data.js) as Font tables, made once */
let fontsCache = null;
function bakedFonts(Font) {
    if (fontsCache) return fontsCache;
    const data = require('./hud_font_data.js');
    fontsCache = {};
    Object.keys(data).forEach((name) => {
        const f = data[name];
        fontsCache[name] = Font.fromGlyphs(f.line, f.glyphs.map((g) => {
            const w = g[1], h = g[2], packed = Buffer.from(g[6], 'base64'), px = Buffer.alloc(w * h);
            for (let i = 0; i < w * h; i++) {
                const nib = i % 2 === 0 ? packed[i >> 1] >> 4 : packed[i >> 1] & 15;
                px[i] = nib * 17;
            }
            return { code: g[0], w: w, h: h, left: g[3], top: g[4], advance: g[5], pixels: px };
        }));
        /* the baseline, pixels from the line's top: a text is placed by it */
        fontsCache[name].base = typeof f.base === 'number' ? f.base : Math.round(f.line * 0.78);
    });
    return fontsCache;
}

/* waze-on-cluster's status: is the HUD map on screen? */
/* "210 m" as { n: '210', unit: 'm' }; a string without a unit all number */
function splitUnit(s) {
    const m = /^\s*([\d.,]+)\s*(\S*)\s*$/.exec(String(s || ''));
    return m ? { n: m[1], unit: m[2] } : { n: String(s || ''), unit: '' };
}

function hudMapShown(st) {
    return !!(st && st.hud === 1 && st.hud_state === 'showing' && !st.hud_standby && !st.bmw_route);
}

/* Do the readouts step aside? Only while a route guides that the status says nothing of (a waze-on-cluster before
 * "nav"): BMW's guidance shows then, in the place the guidance takes, and there is nothing to draw in its place.
 * While the HUD map shows, it has the guidance's place (top right) and the readouts stay beside it. */
// New daemons bound each snapshot to the remaining lifetime of its hook
// evidence. Re-reading a dead daemon's last file never starts a fresh TTL.
function checkedStatus(st, age) {
    if (!st || st.nav_live !== 1) return st;
    const ttl = 'nav_ttl_ms' in st ? st.nav_ttl_ms : STATUS_MAX_AGE_MS;
    if (!Number.isInteger(ttl) || ttl <= 0 || ttl > STATUS_MAX_AGE_MS ||
        !Number.isFinite(age) || age < -1000 || age >= ttl)
        return { guiding: 1, nav_live: 0 };
    return st;
}

function quietRoute(st) {
    return !!(st && st.nav_live === 1 && st.nav_quiet === 1 && !st.bmw_route && !('nav' in st));
}

function stepAside(st) {
    if (quietRoute(st)) return false;
    if (!st) return false;
    if (st.nav && st.nav_live === 0) return true;
    if (st.bmw_route === 1) return true;
    const n = nav.navOf(st);
    if (st.guiding !== 1 && st.nav_live !== 1) return false;
    if (st.nav_live === 0 || (n && !nav.canDraw(n))) return true;
    return !n && !hudMapShown(st);
}

/* "panel:1920x720,hud:800x480" -> { w, h } of hud, or null */
function hudSize(targets) {
    const m = /(?:^|,)hud:(\d+)x(\d+)/.exec(String(targets || ''));
    return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

class HudReadouts extends EventEmitter {
    /* o: log, signals (HudSignals or alike: .car, 'change', start(), stop()), render () -> a ClusterRender,
     * text (cluster_render_text.js), readStatus (cb) -> reads the status file, now, layout (offsets) */
    constructor(o) {
        super();
        this._log = o.log || { info() {}, warn() {} };
        this._signals = o.signals;
        this._makeRender = o.render;
        this._text = o.text || require('./cluster_render_text.js');
        this._readStatus = o.readStatus || ((cb) => fs.stat(STATUS_FILE, (err, stat) => {
            if (err) return cb(null);
            const modified = stat.mtime.getTime();
            fs.readFile(STATUS_FILE, 'utf8', (readErr, s) => {
                let st = null;
                if (!readErr) {
                    try { st = JSON.parse(s); } catch (e) { st = null; }
                }
                const age = Date.now() - modified;
                cb(checkedStatus(st, age));
            });
        }));
        this._now = o.now || Date.now;
        /* o.fadeMs: how long an element fades in and out (0: shown and hidden at once) */
        this._fadeMs = typeof o.fadeMs === 'number' ? Math.max(0, o.fadeMs) : FADE_MS;
        this._fx = {};          /* name -> { from, to, t0, dur } the alpha it fades by, and its text's colour */
        this._hide = {};        /* name -> the timer that hides it once faded out */
        this._mapShown = false; /* the HUD map has the guidance's place */
        this._model = new HudModel();
        this._offsets = normalize(o.layout);
        this._test = null;      /* { view, t0, model, timer, end } */
        this._wanted = false;   /* the switch */
        this._enabled = false;  /* running: the switch or the test */
        this._cr = null;
        this._built = null;     /* the HUD size the layers were made for */
        this._layers = {};      /* name -> { ref, text (a Text), kind } */
        this._fontRefs = {};
        this._shown = {};       /* name -> visible as last sent */
        this._sent = {};        /* name -> last string, colour or uniform sent */
        this._at = {};          /* name -> 'x,y' each layer was made or last moved at */
        this._aside = false;
        this._nav = null;       /* the route's next manoeuvre (hud_nav.js navOf), null while none */
        this._navKey = '';
        this._navVisualKey = '';
        this._navNear = false;
        this._navHardHide = false;
        this._lastNavMap = false;
        this._navClaim = false;
        this._statusPending = false;
        this._lastStatusAt = null;
        this._claimSent = false;
        this._claimRenew = false;
        this._mode = 'comfort'; /* the view the nav layers are placed for */
        this._blindSeen = 0;
        this._dirty = false;
        this._timer = null;
        this._poll = null;
        this._state = 'off';
        this._onChange = (car) => this._carChanged(car);
    }

    state() {
        return this._state;
    }

    _setState(s) {
        if (s !== this._state) {
            this._state = s;
            this._log.info(`HUD readouts: ${s}`);
            this.emit('state', s);
        }
    }

    setEnabled(on) {
        this._wanted = !!on;
        this._apply();
    }

    _apply() {
        const on = this._wanted || !!this._test;
        if (on === this._enabled) return;
        this._enabled = on;
        if (on) this._start();
        else this._stop();
    }

    testView() {
        return this._test ? this._test.view : null;
    }

    /* view: 'comfort' or 'sport' shows that view with made-up values; null ends the test */
    setTest(view) {
        view = view === 'comfort' || view === 'sport' ? view : null;
        if ((this._test ? this._test.view : null) === view) return;
        if (this._test) {
            clearInterval(this._test.timer);
            clearTimeout(this._test.end);
        }
        if (view) {
            const test = this._test && this._test.model ? this._test : { model: new HudModel(), t0: this._now() };
            test.view = view;
            const tick = () => {
                test.model.update(fakeCar(this._now() - test.t0, test.view, this._now()), this._now());
                this._mark(false);
            };
            test.timer = setInterval(tick, UPDATE_MS);
            test.end = setTimeout(() => this.setTest(null), TEST_MAX_MS);
            if (test.timer.unref) test.timer.unref();
            if (test.end.unref) test.end.unref();
            this._test = test;
            this._log.info(`HUD readouts: test of ${view}`);
            this._apply();
            tick();
        } else {
            this._test = null;
            this._log.info('HUD readouts: test ended');
            this._apply();
            this._mark(true);
        }
        this.emit('test', view);
    }

    offsets() {
        return normalize(this._offsets);
    }

    /* where each element goes; the layers built move at once */
    setOffsets(offsets) {
        this._offsets = normalize(offsets);
        this._dirty = true;
        if (!this._cr || !this._built) return;
        Object.keys(this._layers).forEach((name) => {
            if (name !== 'testMap') this._place(name);
        });
    }

    /* the layout of a layer in the view shown (a nav layer's own in Sport) */
    _layoutOf(name) {
        const r = LAYOUT[name];
        if (this._split && SPLIT[name]) return Object.assign({}, r, SPLIT[name]);
        return this._mode === 'sport' && r.sport ? Object.assign({}, r, r.sport) : r;
    }

    /* a layer moved and sized where it goes now, if it is not there yet */
    _place(name) {
        const l = this._layers[name];
        if (!l || !l.ref) return;
        const rc = this._rect(name, this._layoutOf(name));
        const at = [rc.x, rc.y, rc.w, rc.h].join(',');
        if (this._at[name] === at) return;
        const was = (this._at[name] || '').split(',');
        this._at[name] = at;
        const o = { x: rc.x, y: rc.y };
        if (String(rc.w) !== was[2] || String(rc.h) !== was[3]) Object.assign(o, { w: rc.w, h: rc.h });
        this._cr.set(l.ref, o);
        if (name === 'navLanes' || name === 'navBar') this._uniform(name, 'u_aspect', [rc.w / rc.h]);
    }

    /* a layer's rect on the HUD built for: its layout, moved, scaled (a text's h its font's line, its y its
     * baseline less the font's) */
    /* a part where its layout and the offsets put it, before any limit */
    _moved(name, r) {
        const font = r.font ? bakedFonts(this._text.Font)[r.font] : null;
        const y = font && typeof r.base === 'number' ? r.base - font.base : r.y;
        const height = r.h || font.lineHeight;
        const at = place(name, { x: r.x, y: y, w: r.w, h: height }, this._offsets);
        return { y, height, at, w: at.w === undefined ? r.w : at.w, h: at.h === undefined ? height : at.h };
    }

    _rect(name, r) {
        const size = this._built;
        const sx = size.w / BASE_W, sy = size.h / BASE_H;
        if (r.after) return this._after(name, r, sx, sy);
        const { y, height, at } = this._moved(name, r);
        const limit = (v, min, max) => Math.max(min, Math.min(v, max));
        /* A group (the car ahead, the route guidance) moved past what the
         * driver sees stops there as a whole, its parts where they are to
         * each other, rather than each part piling up against the edge. */
        if (!/^glow/.test(name) && name !== 'navClaim' && this._offsets) {
            let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity;
            groupParts(name).forEach((p) => {
                if (/^glow/.test(p) || p === 'navClaim' || !LAYOUT[p]) return;
                const m = this._moved(p, this._layoutOf(p));
                top = Math.min(top, m.at.y); bottom = Math.max(bottom, m.at.y + m.h);
                left = Math.min(left, m.at.x); right = Math.max(right, m.at.x + m.w);
            });
            if (bottom > VISIBLE.y1) at.y -= Math.min(bottom - VISIBLE.y1, Math.max(0, top - VISIBLE.y0));
            else if (top < VISIBLE.y0) at.y += Math.min(VISIBLE.y0 - top, Math.max(0, VISIBLE.y1 - bottom));
            if (right > VISIBLE.x1) at.x -= Math.min(right - VISIBLE.x1, Math.max(0, left - VISIBLE.x0));
            else if (left < VISIBLE.x0) at.x += Math.min(VISIBLE.x0 - left, Math.max(0, VISIBLE.x1 - right));
        }
        const upper = this._split && (name === 'navArrow' || name === 'navDist');
        const underMap = this._split && (name === 'navRoad' || name === 'navLanes');
        const w = limit(at.w === undefined ? r.w : at.w, Math.min(8, r.w), upper ? (name === 'navDist' ? 244 : 288) : underMap ? 336 : BASE_W);
        const h = limit(at.h === undefined ? height : at.h, name === 'gearLine' ? 1 : Math.min(8, height), name === 'gearLine' ? 8 : upper ? 50 : underMap ? 101 : BASE_H);
        /* the left glow mirrors the right: a size change keeps its inner (right) edge */
        /* held inside the part of the HUD the driver sees (VISIBLE): a move or size
         * on the layout page never puts anything where it is cut off */
        let x = limit(name === 'glowL' ? at.x + r.w - w : at.x, VISIBLE.x0, Math.max(VISIBLE.x0, VISIBLE.x1 - w));
        let top = limit(at.y, VISIBLE.y0, Math.max(VISIBLE.y0, VISIBLE.y1 - h));
        if (upper) {
            top = limit(top, VISIBLE.y0, Math.max(VISIBLE.y0, 150 - h));
            x = limit(x, VISIBLE.x0, Math.max(VISIBLE.x0, (name === 'navDist' ? 356 : 400) - w));
        } else if (underMap) {
            // The real map can fill [400,688) × [100,228); keep labels below it.
            top = limit(top, 228, Math.max(228, LAYOUT.gearLine.y - h));
            x = limit(x, 352, Math.max(352, VISIBLE.x1 - w));
        }
        // Keep custom content clear of the factory speed column. Side
        // markers retain their paired edge placement.
        // Something laid out above the column (lanes, the rev band) stays
        // above it when moved or grown, rather than jumping right onto the
        // arrow; anything else moves right of it.
        if (name === 'glowL') x = Math.min(x, Math.max(0, 152 - w));
        /* the line joins BMW's: it starts over BMW's own, never further left */
        else if (name === 'gearLine') x = Math.max(x, 300);
        else if (top + h > 150 && top < 380 && x < 352) {
            /* (the split view's distance line is 51 high: its box starts a pixel above, its digits inside) */
            if (y + height <= 150 && h <= 150) top = 150 - h;
            else x = 352;
        }
        const rect = { x: Math.round(x * sx), y: Math.round(top * sy),
            w: Math.max(1, Math.round(Math.min(w, name === 'glowL' ? 152 - x : BASE_W - x) * sx)), h: Math.max(1, Math.round(h * sy)) };
        return rect;
    }

    /* a unit right after its number (r.after, the number's layer): on its baseline, r.gap pixels on, as the
     * number is now; sized as the number is */
    _after(name, r, sx, sy) {
        const fonts = bakedFonts(this._text.Font);
        const lead = this._rect(r.after, this._layoutOf(r.after));
        const lf = fonts[LAYOUT[r.after].font], uf = fonts[r.font];
        const k = lead.h / (lf.lineHeight * sy);
        const s = this._sent[r.after + ':s'] || '';
        const align = LAYOUT[r.after].align;
        const width = lf.measure(s, lead.h, 0).width;
        const left = align === 'right' ? lead.x + lead.w - width : align === 'center' ? lead.x + (lead.w - width) / 2 : lead.x;
        const base = lead.y + lf.base * k * sy;
        const w = Math.round(r.w * k * sx), h = Math.max(1, Math.round(uf.lineHeight * k * sy));
        const right = this._split && name === 'navUnit' ? 400 : VISIBLE.x1;
        const x = Math.min(Math.round(left + width + (s ? r.gap * k * sx : 0)), Math.round(right * sx) - w);
        return { x: Math.max(0, x), y: Math.round(base - uf.base * k * sy), w: Math.max(1, w), h: h };
    }

    _start() {
        this._signals.on('change', this._onChange);
        this._signals.start();
        this._disconnected = false;
        this._cr = this._makeRender();
        this._cr.on('ready', () => {
            this._disconnected = false;
            this._ready();
        });
        this._cr.on('disconnected', () => {
            // Update the client's replay cache. Only a new status poll can
            // renew the lease or restore a direction on the next renderer.
            this._disconnected = true;
            this._nav = null;
            this._navKey = '';
            this._navClaim = this._claimRenew = this._splitAvailable = false;
            this._mapShown = false;
            this._aside = true;
            this._draw();
        });
        this._cr.on('refused', (op, ref, reason) => this._log.info(`HUD readouts: ${op} refused: ${reason}`));
        this._cr.on('layer', (ref, state) => {
            if (state === 'shown') this._setState('showing');
        });
        this._cr.connect();
        this._setState('connecting');
        const renderer = this._cr;
        const poll = () => {
            if (this._statusPending || this._cr !== renderer) return;
            this._statusPending = true;
            this._readStatus((st) => {
            if (this._cr !== renderer) return;
            this._statusPending = false;
            if (this._disconnected) return;
            const now = this._now();
            /* A single read error is not a route change. Do not renew the
             * lease from missing data; the existing renderer expiry remains. */
            if (!st && this._lastStatusAt !== null && now - this._lastStatusAt <= STATUS_READ_GRACE_MS) return;
            if (st) this._lastStatusAt = now;
            const aside = stepAside(st);
            const n = nav.navOf(st);
            const map = hudMapShown(st);
            const key = n ? JSON.stringify(n) : '';
            /* live guidance has the HUD: BMW's own arrows and lane bar give way, whether our arrow or the map shows */
            const claim = quietRoute(st) || !!(st && st.nav_live === 1 && nav.canDraw(n) && !aside);
            // New daemons report the actual bounded video geometry. Older ones
            // only support the split with their default size and position.
            const split = map && ('hud_split_safe' in st ? st.hud_split_safe === 1 :
                st.hud_split === 1 && st.hud_x === 0 && st.hud_y === 0 && st.hud_width_pct === 0);
            const changed = split !== this._splitAvailable || aside !== this._aside || key !== this._navKey || claim !== this._navClaim || map !== this._mapShown;
            this._splitAvailable = split;
            this._aside = aside;
            this._mapShown = map;
            this._nav = n;
            this._navKey = key;
            this._navClaim = claim;
            this._claimRenew = claim;
            if (changed || claim) this._mark(true);
            });
        };
        poll();
        this._poll = setInterval(poll, STATUS_POLL_MS);
        this._timer = setInterval(() => { if (this._dirty || (this._model.car && this._model.car.speedKmh !== null && this._model.car.speedKmh !== undefined)) this._draw(); }, UPDATE_MS);
    }

    _stop() {
        this._signals.removeListener('change', this._onChange);
        this._signals.stop();
        clearInterval(this._poll);
        clearInterval(this._timer);
        this._poll = this._timer = null;
        if (this._test) {
            clearInterval(this._test.timer);
            clearTimeout(this._test.end);
            this._test = null;
        }
        Object.keys(this._hide).forEach((k) => clearTimeout(this._hide[k]));
        this._hide = {};
        this._fx = {};
        this._mapShown = this._splitAvailable = this._split = false;
        if (this._cr) this._cr.close();
        this._cr = null;
        this._built = null;
        this._layers = {};
        this._at = {};
        this._fontRefs = {};
        this._shown = {};
        this._sent = {};
        this._nav = null;
        this._navKey = '';
        this._navVisualKey = '';
        this._navNear = false;
        this._navHardHide = false;
        this._lastNavMap = false;
        this._aside = false;
        this._navClaim = this._claimSent = this._claimRenew = false;
        this._statusPending = false;
        this._lastStatusAt = null;
        this._blindSeen = 0;
        this._model = new HudModel();
        this._setState('off');
    }

    _carChanged(car) {
        /* the signals change their car in place: the blind spot as last seen, kept apart */
        const blind = (car.blindLeft ? 1 : 0) + (car.blindRight ? 2 : 0);
        const now = blind !== this._blindSeen;
        this._blindSeen = blind;
        this._model.update(car, this._now());
        this._mark(now);
    }

    /* now: draw at once (a blind-spot change), else at the next tick */
    _mark(now) {
        this._dirty = true;
        if (now) this._draw();
    }

    _ready() {
        const size = hudSize(this._cr.targets);
        if (!size) {
            this._setState('no-hud');
            return;
        }
        if (!this._built || this._built.w !== size.w || this._built.h !== size.h) this._build(size);
        this._setState('waiting');
        this._sent = {};
        this._dirty = true;
        this._draw();
    }

    /* every layer, hidden, for a HUD of size; the client makes them again after a reconnect */
    _build(size) {
        const cr = this._cr;
        Object.keys(this._layers).forEach((k) => {
            const l = this._layers[k];
            if (l.text) l.text.drop();
            else cr.drop(l.ref);
        });
        Object.keys(this._fontRefs).forEach((k) => cr.drop(this._fontRefs[k]));
        this._layers = {};
        this._at = {};
        this._fontRefs = {};
        this._shown = {};
        this._sent = {};
        this._built = size;
        this._claimSent = false;
        this._navVisualKey = '';
        this._navNear = false;
        this._lastNavMap = false;
        this._split = false;
        const fonts = this._fonts = bakedFonts(this._text.Font);
        const base = { target: 'hud', klass: 'overlay', visible: 0 };
        this._fx = {};
        Object.keys(this._hide).forEach((k) => clearTimeout(this._hide[k]));
        this._hide = {};
        Object.keys(LAYOUT).forEach((name) => {
            const r = LAYOUT[name];
            const rc = this._rect(name, this._layoutOf(name));
            const layerBase = Object.assign({}, base, MAP_REPLACED.indexOf(name) >= 0 ? { hud_nav_arrow: 1 } : {},
                /^glow/.test(name) ? { z: 100, yield: 1 } : {});
            this._at[name] = [rc.x, rc.y, rc.w, rc.h].join(',');
            /* faded out until shown */
            const a0 = this._fadeMs > 0 ? 0 : 1;
            this._fx[name] = { from: a0, to: a0, t0: 0, dur: 0, color: COLORS[TONE.white] };
            if (r.font) {
                const font = fonts[r.font];
                if (!this._fontRefs[r.font]) this._fontRefs[r.font] = font.asset(cr, 'hud');
                const text = new this._text.Text(cr, font, this._fontRefs[r.font], Object.assign({}, layerBase,
                    rc, { align: r.align, maxGlyphs: name === 'navRoad' ? 40 : 24, color: [1, 1, 1, a0] }));
                this._layers[name] = { ref: text.ref, text: text };
            } else {
                const src = { car: CAR_FS, gearLine: GEAR_LINE_FS, gapRule: GAP_RULE_FS, relIcon: REL_FS, rev: REV_FS, g: G_FS,
                    glowL: GLOW_FS, glowR: GLOW_FS, navArrow: nav.NAV_FS, navLanes: nav.LANES_FS, navBar: nav.BAR_FS,
                    navClaim: CLAIM_FS }[name];
                const opts = Object.assign({}, layerBase, rc, { fs: src });
                const ref = cr.effect(opts);
                this._layers[name] = { ref: ref };
                if (name !== 'navClaim') cr.uniform(ref, 'u_alpha', [a0]);
                if (name === 'navArrow') cr.uniform(ref, 'u_small', [0]);
                if (name === 'navLanes' || name === 'navBar') cr.uniform(ref, 'u_aspect', [rc.w / rc.h]);
                if (name === 'car' || name === 'relIcon') cr.uniform(ref, 'u_color', COLORS[TONE.white]);
                if (name === 'car') cr.uniform(ref, 'u_body', COLORS[TONE.white]);
                if (name === 'glowL' || name === 'glowR') cr.uniform(ref, 'u_side', [name === 'glowL' ? 0 : 1]);
                if (name === 'rev') cr.uniform(ref, 'u_red', [REV_RED]);
            }
        });
    }

    /* the alpha a layer is at now, mid-fade or not */
    _alphaNow(name) {
        const f = this._fx[name];
        if (!f) return 0;
        if (!f.dur) return f.to;
        const k = Math.max(0, Math.min(1, (this._now() - f.t0) / f.dur));
        return f.from + (f.to - f.from) * k;
    }

    /* what a layer draws with at alpha a: a text its colour, an effect u_alpha */
    _look(name, a) {
        const l = this._layers[name];
        const f = this._fx[name];
        if (l.text) {
            const c = f.color;
            return [c[0], c[1], c[2], c[3] * a];
        }
        return [a];
    }

    /* fades a layer to alpha `to` (and, a text, to its colour) from where it is now, over ms */
    _fadeTo(name, to, ms, fromLook) {
        const l = this._layers[name];
        const f = this._fx[name];
        if (!l || !l.ref || !f) return;
        const from = this._alphaNow(name);
        const start = fromLook || this._look(name, from);
        f.from = from;
        f.to = to;
        f.t0 = this._now();
        f.dur = ms;
        const end = this._look(name, to);
        const prop = l.text ? 'u_color' : 'u_alpha';
        /* a text's u_color is premultiplied (the service does that for color(), not for an animation) */
        const key = (c) => l.text ? [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]] : c;
        if (!ms || typeof this._cr.animate !== 'function') {
            if (l.anim && typeof this._cr.stop === 'function') this._cr.stop(l.ref, l.anim);
            l.anim = 0;
            f.dur = 0;
            if (l.text) l.text.color(end);
            else this._cr.uniform(l.ref, prop, end);
            return;
        }
        /* the client's own value is where it ends: a reconnect or a dropped animation lands there */
        if (l.text) l.text.color(end);
        else this._cr.uniform(l.ref, prop, end);
        l.anim = this._cr.animate(l.ref, { anim: l.anim, property: 'uniform', name: prop,
            keys: [[0].concat(key(start)), [Math.round(ms)].concat(key(end))], loop: 0,
            interp: this._cr.curves ? 'ease_in_out' : 'linear' });
    }

    _visible(name, on, instant) {
        const l = this._layers[name];
        if (!l || !l.ref) return;
        if (name === 'navClaim') {
            /* the lease: renewed with each status while live guidance shows, released at once when it goes */
            const claim = on && !this._test && this._navClaim;
            const renew = claim !== this._claimSent || (claim && this._claimRenew);
            if (this._shown[name] === claim && !renew) return;
            this._shown[name] = claim;
            this._claimSent = claim;
            this._claimRenew = false;
            this._cr.set(l.ref, { visible: claim ? 1 : 0, hud_nav_claim: claim ? 1 : 0 });
            return;
        }
        const fade = !instant && this._fadeMs > 0 && NO_FADE.indexOf(name) < 0 && typeof this._cr.animate === 'function';
        const f = this._fx[name];
        if (on) {
            if (this._hide[name]) {
                clearTimeout(this._hide[name]);
                delete this._hide[name];
            }
            if (this._shown[name] !== true) {
                this._shown[name] = true;
                this._cr.set(l.ref, { visible: 1 });
            }
            if (f && f.to !== 1) this._fadeTo(name, 1, fade ? this._fadeMs * (1 - this._alphaNow(name)) : 0);
            return;
        }
        // A stale/invalid route must disappear now, even during a prior fade.
        if (instant && this._hide[name]) {
            clearTimeout(this._hide[name]);
            delete this._hide[name];
        }
        if (instant && !on && this._shown[name] === true) {
            this._fadeTo(name, 0, 0);
            this._shown[name] = false;
            this._cr.set(l.ref, { visible: 0 });
            return;
        }
        if (this._shown[name] === false || this._hide[name]) return;
        if (this._shown[name] === undefined) {
            this._shown[name] = false;
            this._cr.set(l.ref, { visible: 0 });
            return;
        }
        const ms = fade ? this._fadeMs * this._alphaNow(name) : 0;
        if (f && f.to !== 0) this._fadeTo(name, 0, ms);
        const off = () => {
            delete this._hide[name];
            if (!this._cr || this._layers[name] !== l) return;
            this._shown[name] = false;
            this._cr.set(l.ref, { visible: 0 });
        };
        if (ms > 0) {
            this._hide[name] = setTimeout(off, ms + 40);
            if (this._hide[name].unref) this._hide[name].unref();
        } else {
            off();
        }
    }

    _string(name, s) {
        const l = this._layers[name];
        if (!l || !l.text || this._sent[name + ':s'] === s) return;
        this._sent[name + ':s'] = s;
        l.text.set(s);
    }

    _color(name, tone) {
        const l = this._layers[name];
        const key = name + ':c';
        if (!l || this._sent[key] === tone) return;
        this._sent[key] = tone;
        if (!l.text) {
            this._cr.uniform(l.ref, 'u_color', COLORS[tone]);
            return;
        }
        const f = this._fx[name];
        const was = this._look(name, this._alphaNow(name));
        f.color = COLORS[tone];
        /* a text shown crossfades to its new colour; one hidden or fading takes it with its fade */
        const fading = f.dur && this._now() - f.t0 < f.dur;
        this._fadeTo(name, f.to, this._fadeMs > 0 && this._shown[name] ? (fading ? Math.max(COLOR_MS, f.t0 + f.dur - this._now()) : COLOR_MS) : 0, was);
    }

    /* opts: the client's (type, for an array) */
    _uniform(name, uniform, v, opts) {
        const l = this._layers[name];
        const key = name + ':' + uniform;
        const s = v.map((x) => x.toFixed(3)).join(',');
        if (!l || this._sent[key] === s) return;
        this._sent[key] = s;
        if (opts) this._cr.uniform(l.ref, uniform, v, opts);
        else this._cr.uniform(l.ref, uniform, v);
    }

    /* the view as it stands, drawn: strings, colours, uniforms, then which layers show */
    _draw() {
        this._dirty = false;
        if (!this._cr || !this._built) return;
        const liveView = this._test ? this._test.model.view(false) : this._model.view(this._aside, this._now());
        /* During a supported live route, Sport uses the same lower vehicle
         * row as Comfort. The performance gauges remain for non-navigation. */
        const v = !this._test && liveView.mode === 'sport' && (this._navClaim || nav.canDraw(this._nav)) ?
            Object.assign({}, liveView, { mode: 'comfort' }) : liveView;
        const want = {};
        SHOWS[v.mode].forEach((n) => { want[n] = true; });
        const a = v.ahead;
        if (v.mode === 'comfort') {
            this._string('gear', v.gear);
            this._color('gear', STEEL);
            if (!v.gear) want.gear = false;
            if (a) {
                /* the time gap (else the distance) big, its unit after it; a safe gap green */
                const big = splitUnit(a.headway || a.text);
                const tone = a.tone === TONE.white ? SAFE : a.tone;
                this._string('gap', big.n);
                this._string('gapUnit', big.unit);
                this._place('gapUnit');
                this._color('gap', tone);
                this._color('gapUnit', tone);
                this._color('car', tone);
                this._uniform('car', 'u_body', COLORS[tone === SAFE ? TONE.white : tone]);
                /* stacked at the right: the distance (when the time gap is the big one), the closing speed */
                this._string('gapM', a.headway ? a.text : '');
                this._string('rel', a.rel);
                this._color('rel', a.relTone === TONE.white ? SUB : a.relTone);
                this._color('relIcon', a.relTone === TONE.white ? SUB : a.relTone);
                if (a.dir !== null) this._uniform('relIcon', 'u_dir', [a.dir]);
                if (!a.headway) want.gapM = false;
                if (!a.rel) want.rel = false;
                if (!a.rel || a.dir === null) want.relIcon = false;
                if (!big.unit) want.gapUnit = false;
                if (!want.gapM && !want.rel) want.gapRule = false;
            } else {
                want.car = want.gap = want.gapUnit = want.gapRule = want.gapM = want.rel = want.relIcon = false;
            }
        } else if (v.mode === 'sport') {
            this._uniform('rev', 'u_rev', [v.rev]);
            this._string('big', v.gear);
            this._string('rpm', v.rpm ? v.rpm + ' rpm' : '');
            this._uniform('g', 'u_g', [v.g.x, v.g.y]);
            this._string('gText', v.g.text);
            const sign = a && a.dir === 1 ? '+' : a && a.dir === -1 ? '−' : '';
            this._string('sportGap', a ? (a.headway ? a.headway + '   ' + a.text : a.text + (a.rel ? '   ' + sign + a.rel : '')) : '');
            this._color('sportGap', a ? a.tone : TONE.white);
            const temps = [v.oil.text, v.coolant.text].filter(Boolean).join('   ');
            this._string('temps', temps);
            /* the hotter of the two decides, a cold oil after that */
            const tone = v.oil.tone === TONE.red || v.coolant.tone === TONE.red ? TONE.red
                : v.oil.tone === TONE.amber ? TONE.amber : TONE.white;
            this._color('temps', tone);
            if (!v.gear) want.big = false;
            if (!v.rpm) { want.rpm = false; want.rev = false; }
            if (!v.g.known) { want.g = false; want.gText = false; }
            if (!a) want.sportGap = false;
            if (!temps) want.temps = false;
        }
        want.gearLine = !!(v.gear || a || this._navClaim) && v.mode !== 'aside';
        this._drawNav(v, want);
        want.glowL = v.blind.left;
        want.glowR = v.blind.right;
        Object.keys(LAYOUT).forEach((n) => this._visible(n, !!want[n],
            !want[n] && NAV_PARTS.indexOf(n) >= 0 && this._navHardHide));
        const any = Object.keys(want).some((n) => want[n]);
        if (!any) this._setState('waiting');
    }

    _demoMap(frame, allowed) {
        const name = 'testMap';
        const l = this._layers[name];
        if (!allowed) {
            if (l) {
                this._visible(name, false, true);
                this._cr.drop(l.ref);
                delete this._layers[name];
                delete this._fx[name];
                delete this._shown[name];
                delete this._sent['testMap:u_kind'];
                delete this._sent['testMap:u_progress'];
            }
            return;
        }
        if (frame.map && !l) {
            const ref = this._cr.effect({ target: 'hud', klass: 'overlay', visible: 0, yield: 1,
                x: 400, y: 100, w: 288, h: 124, fs: DEMO_FS });
            this._layers[name] = { ref };
            this._fx[name] = { from: 0, to: 0, dur: 0, t0: 0 };
            this._cr.uniform(ref, 'u_alpha', [0]);
        }
        if (frame.map) {
            this._uniform(name, 'u_kind', [frame.kind]);
            this._uniform(name, 'u_progress', [frame.progress]);
        }
        this._visible(name, frame.map);
    }

    /* the route's next manoeuvre, in the view v shows (the test's made up) */
    _drawNav(v, want) {
        const demo = this._test && v.mode === 'comfort' ? nav.demoFrame(this._now() - this._test.t0) : null;
        const canPreview = !!demo && !this._mapShown && !this._disconnected &&
            this._built.w === BASE_W && this._built.h === BASE_H;
        this._demoMap(demo, canPreview);
        const n = demo ? demo.nav : this._test ? nav.fakeNav(this._now() - this._test.t0) : v.mode === 'aside' || !nav.canDraw(this._nav) ? null : this._nav;
        /* the lease, while live guidance shows (our arrow or the HUD map) */
        want.navClaim = !this._test && v.mode !== 'aside' && this._navClaim;
        /* Quiet is a deliberate navigation state, not a relinquished lease.
         * The compositor still arbitrates the map and OEM safety content. */
        const key = nav.manoeuvreKey(n);
        const changed = key !== this._navVisualKey;
        const had = !!this._navVisualKey;
        const near = !!n && !(demo && demo.quiet) && (this._test || nav.guidanceNear(n, !changed && this._navNear));
        const mapGone = this._lastNavMap && !this._mapShown;
        this._lastNavMap = this._mapShown;
        this._navVisualKey = key;
        this._navNear = !!near;
        // Never fade an outdated turn into a different, distant instruction.
        this._navHardHide = !n || (!near && changed) || v.mode === 'aside';
        if (!near || (v.mode !== 'comfort' && v.mode !== 'sport')) return;
        const split = (canPreview && demo.map) || (!this._test && !!this._splitAvailable && this._built.w === BASE_W &&
            this._built.h === BASE_H);
        if (split !== this._split) {
            this._split = split;
            NAV_PARTS.forEach((p) => {
                const layer = this._layers[p];
                const before = this._at[p].split(',').map(Number);
                this._place(p);
                if (p === 'navLanes') return;
                this._cr.set(layer.ref, { hud_nav_arrow: split ? 0 : 1 });
                const after = this._at[p].split(',').map(Number);
                if (this._shown[p] && this._fadeMs && typeof this._cr.animate === 'function') {
                    layer.slide = this._cr.animate(layer.ref, { property: 'translate', anim: layer.slide,
                        keys: [[0, before[0] - after[0], before[1] - after[1], 0], [this._fadeMs, 0, 0, 0]],
                        interp: this._cr.curves ? 'ease_in_out' : 'linear' });
                }
            });
        }
        if (v.mode !== this._mode) {
            this._mode = v.mode;
            NAV_PARTS.forEach((p) => this._place(p));
        }
        const sport = v.mode === 'sport';
        const u = nav.arrowUniforms(n);
        Object.keys(u).forEach((k) => this._uniform('navArrow', k, u[k]));
        const dist = splitUnit(n.dist);
        this._string('navDist', nav.drawable(this._fonts.dist, dist.n));
        this._string('navUnit', nav.drawable(this._fonts.unit, dist.unit));
        this._place('navUnit');
        this._color('navUnit', ACCENT);
        const road = this._rect('navRoad', this._layoutOf('navRoad'));
        this._string('navRoad', nav.fit(this._fonts.road, nav.roadLabel(n), road.w * this._fonts.road.lineHeight / road.h));
        this._color('navRoad', SUB);
        const fill = nav.barFill(n.dist);
        if (fill !== null) this._uniform('navBar', 'u_fill', [fill]);
        if (nav.hasLaneGuidance(n)) {
            const lu = nav.laneUniforms(n.lanes);
            this._uniform('navLanes', 'u_ang', lu.u_ang, { type: 'vec4' });
            this._uniform('navLanes', 'u_meta', lu.u_meta, { type: 'vec4' });
            this._uniform('navLanes', 'u_n', lu.u_n);
        }
        NAV_PARTS.forEach((p) => { want[p] = !(sport && NAV_NOT_SPORT.indexOf(p) >= 0); });
        want.navLanes = nav.hasLaneGuidance(n);
        // Older daemons with unbounded custom placements retain exclusive map handoff.
        want.navDist = want.navDist && !!dist.n;
        want.navUnit = want.navUnit && !!dist.n && !!dist.unit;
        want.navRoad = want.navRoad && !!nav.roadLabel(n);
        /* the bar under the road, from BAR_M out; not with the HUD map beside it */
        want.navBar = want.navBar && want.navRoad && fill !== null && !split;
        /* Replace the instruction immediately, then ease the new arrow and
         * labels in. No stale turn, no distance-tick flickering, no delay to
         * lane/safety information. The compositor owns map visibility. */
        if ((changed && had) || mapGone) {
            MAP_REPLACED.forEach((name) => {
                if (!want[name] || !this._shown[name] || this._hide[name] ||
                    !this._fadeMs || typeof this._cr.animate !== 'function') return;
                this._fadeTo(name, 0.30, 0);
                this._fadeTo(name, 1, this._fadeMs);
            });
        }
        /* in Sport the guidance has the rev band's place */
        if (sport) want.rev = false;
    }
}

module.exports = { HudReadouts, checkedStatus, hudMapShown, stepAside, hudSize, LAYOUT, SHOWS, NAV_PARTS, NAV_NOT_SPORT, TEST_MAX_MS, CAR_FS, DEMO_FS, REL_FS,
    REV_FS, G_FS, GLOW_FS, CLAIM_FS, GAP_RULE_FS, STATUS_FILE, FADE_MS, COLORS, MAP_REPLACED, splitUnit, ACCENT, SAFE, STEEL, SUB };
