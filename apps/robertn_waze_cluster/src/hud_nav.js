// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The HUD's own route guidance (src/hud_readouts.js): what
 * waze-on-cluster's status says of the next manoeuvre ("nav": its kind,
 * distance, road, the way out of the junction and its other roads where
 * the phone says them, a roundabout's exit and direction, the manoeuvre
 * after it) turned into what the arrow's shader draws (NAV_FS, BAR_FS).
 *
 *   const n = navOf(status)          // null while nothing guides
 *   arrowUniforms(n)                 // { u_kind, u_a, u_cw, u_r0, u_r1 }
 *   metres(n.dist)                   // 250, for the countdown bar
 *   fakeNav(ms)                      // the HUD layout test's: every variant in turn
 *
 * The arrow is drawn in its square from the bottom (where you come from)
 * to the way out, white with a soft glow and a sheen that runs over it, the
 * junction's other roads grey, so every manoeuvre the phone names has a
 * shape of its own: straight on, slight, normal and sharp turns either way
 * at the junction's real angle, U-turns over the left or the right, a
 * fork's two branches, a motorway exit off the side of the motorway, a
 * roundabout with its exits and the way round it (clockwise where traffic
 * keeps left, as in Ireland) up to the exit taken, and arrival, ahead or on
 * either side of the road.
 */

/* the shader's kinds, in the order NAV_FS tests them */
const KINDS = ['straight', 'slight_left', 'left', 'sharp_left', 'slight_right', 'right', 'sharp_right', 'uturn', 'uturn_right',
    'keep_left', 'keep_right', 'exit_left', 'exit_right', 'roundabout', 'arrive', 'arrive_left', 'arrive_right', 'other'];
/* the way out of a turn where the phone gives no angle, degrees clockwise from straight on */
const TURN_DEG = { straight: 0, slight_left: -40, left: -90, sharp_left: -140, slight_right: 40, right: 90, sharp_right: 140, other: 0 };
/* no road: an angle past any the shader draws */
const NONE = 99;
/* the countdown bar runs over the last this many metres */
const BAR_M = 800;

const rad = (d) => d * Math.PI / 180;
const norm = (d) => {
    let a = ((Number(d) % 360) + 360) % 360;
    if (a > 180) a -= 360;
    return a;
};

/* the status's manoeuvre, checked; null while none */
function navOf(st) {
    const n = st && st.nav;
    if (!n || typeof n !== 'object' || KINDS.indexOf(n.kind) < 0) return null;
    return {
        kind: n.kind, dist: typeof n.dist === 'string' ? n.dist : '', road: typeof n.road === 'string' ? n.road : '',
        exit: Number.isFinite(n.exit) ? norm(n.exit) : 0, cw: n.cw === 1,
        angle: Number.isFinite(n.angle) ? norm(n.angle) : null,
        roads: Array.isArray(n.roads) ? n.roads.filter(Number.isFinite).map(norm).slice(0, 8) : [],
        then: KINDS.indexOf(n.then) >= 0 ? n.then : null,
        thenExit: Number.isFinite(n.then_exit) ? norm(n.then_exit) : 0, thenCw: n.then_cw === 1,
        thenDist: typeof n.then_dist === 'string' ? n.then_dist : '',
    };
}

/* the way a turn leaves the junction: the phone's angle where it fits the kind, else the kind's own */
function turnAngle(n) {
    const own = TURN_DEG[n.kind];
    if (own === undefined) return 0;
    if (n.angle === null) return own;
    /* a phone angle on the wrong side of the kind (a slight left drawn right) is not used */
    if (own < 0 && n.angle > 5) return own;
    if (own > 0 && n.angle < -5) return own;
    return n.angle;
}

/* the junction's other roads to draw grey: the phone's, else a likely layout for the kind */
function greyRoads(n, out) {
    const skip = (a) => Math.abs(norm(a - out)) < 18 || Math.abs(norm(a - 180)) < 18;
    let roads = n.roads.filter((a) => !skip(a));
    if (!n.roads.length) {
        if (n.kind === 'straight') roads = [-90, 90];
        else if (/^(slight_|sharp_)?(left|right)$/.test(n.kind)) roads = [0];
    }
    return roads.slice(0, 8);
}

/* what NAV_FS draws for a manoeuvre */
function arrowUniforms(n) {
    const kind = KINDS.indexOf(n.kind);
    let a = 0, roads = [];
    if (n.kind === 'roundabout') {
        a = n.exit;
        roads = n.roads.filter((r) => Math.abs(norm(r - a)) >= 18 && Math.abs(norm(r - 180)) >= 18);
        if (!n.roads.length) roads = [-90, 0, 90].filter((r) => Math.abs(norm(r - a)) >= 18);
    } else if (TURN_DEG[n.kind] !== undefined) {
        a = turnAngle(n);
        roads = greyRoads(n, a);
    }
    const r = roads.map(rad).concat(new Array(8).fill(NONE)).slice(0, 8);
    return { u_kind: [kind], u_a: [rad(a)], u_cw: [n.cw ? 1 : 0], u_r0: r.slice(0, 4), u_r1: r.slice(4, 8) };
}

/* the manoeuvre after this one as the small arrow draws it */
function thenNav(n) {
    return n && n.then ? { kind: n.then, dist: n.thenDist, road: '', exit: n.thenExit, cw: n.thenCw, angle: null, roads: [] } : null;
}

/* "250 m", "1.2 km", "0.3 mi", "500 ft", "200 yd" in metres; null for any other */
function metres(s) {
    const m = /^\s*([\d]+(?:[.,]\d+)?)\s*(m|km|mi|ft|yd)\s*$/.exec(String(s || ''));
    if (!m) return null;
    const v = Number(m[1].replace(',', '.'));
    return v * { m: 1, km: 1000, mi: 1609.344, ft: 0.3048, yd: 0.9144 }[m[2]];
}

/* how full the countdown bar is (0 far, 1 there); null: no bar */
function barFill(dist) {
    const d = metres(dist);
    if (d === null || d > BAR_M) return null;
    return Math.max(0, Math.min(1, 1 - d / BAR_M));
}

/* text the font can draw: each character it lacks as its letter without accents, else left out */
function drawable(font, s) {
    return Array.from(String(s || '')).map((c) => {
        if (font.glyphs.has(c.codePointAt(0))) return c;
        const base = c.normalize('NFD').replace(/[̀-ͯ]/g, '');
        return Array.from(base).every((b) => font.glyphs.has(b.codePointAt(0))) ? base : '';
    }).join('');
}

/* s cut to w pixels of the font's line, ending in an ellipsis */
function fit(font, s, w) {
    let t = drawable(font, s).replace(/\s+/g, ' ').trim();
    const width = (x) => font.measure(x, font.lineHeight, 0).width;
    if (width(t) <= w) return t;
    const chars = Array.from(t);
    while (chars.length && width(chars.join('').trimEnd() + '…') > w) chars.pop();
    return chars.length ? chars.join('').trimEnd() + '…' : '';
}

/* the HUD layout test's guidance: every variant in turn, 3 s each, the distance counting down */
const FAKE = [
    { kind: 'right', dist: 300, road: 'Main Street', roads: [-90, 0] },
    { kind: 'left', dist: 250, road: 'Sráid Mhór', roads: [0, 90] },
    { kind: 'slight_left', dist: 600, road: 'N7', roads: [0] },
    { kind: 'sharp_right', dist: 150, road: 'Quay Road', roads: [-90, 0, 60] },
    { kind: 'slight_right', dist: 500, road: 'R445', roads: [0, -60] },
    { kind: 'sharp_left', dist: 120, road: 'Bóthar na Trá', roads: [0, 90] },
    { kind: 'straight', dist: 400, road: 'Dublin Road', roads: [-90, 90] },
    { kind: 'roundabout', dist: 350, road: 'Exit 2: Galway Road', exit: 0, cw: true, roads: [-90, 0, 90] },
    { kind: 'roundabout', dist: 300, road: 'Exit 1: Ring Road', exit: -90, cw: true, roads: [-90, 0, 135] },
    { kind: 'roundabout', dist: 250, road: 'Exit 3: Ennis Road', exit: 90, cw: true, roads: [-90, -30, 45, 90] },
    { kind: 'roundabout', dist: 200, road: 'Turn back', exit: 180, cw: true, roads: [-90, 0, 90] },
    { kind: 'keep_left', dist: 700, road: 'M50 North' },
    { kind: 'keep_right', dist: 700, road: 'M1 Belfast' },
    { kind: 'exit_left', dist: 1200, road: 'Junction 9: Naas' },
    { kind: 'exit_right', dist: 900, road: 'Exit 14' },
    { kind: 'uturn_right', dist: 120, road: 'Church Lane' },
    { kind: 'uturn', dist: 120, road: 'Church Lane' },
    { kind: 'arrive_left', dist: 80, road: 'Destination on the left' },
    { kind: 'arrive_right', dist: 80, road: 'Destination on the right' },
    { kind: 'arrive', dist: 40, road: 'Destination' },
];
const FAKE_MS = 3000;
function fakeNav(ms) {
    const i = Math.floor(ms / FAKE_MS) % FAKE.length, f = FAKE[i], next = FAKE[(i + 1) % FAKE.length];
    const left = Math.max(0, Math.round(f.dist * (1 - (ms % FAKE_MS) / FAKE_MS) / 10) * 10);
    const dist = left >= 1000 ? (left / 1000).toFixed(1) + ' km' : left + ' m';
    return {
        kind: f.kind, dist: dist, road: f.road, exit: f.exit || 0, cw: !!f.cw, angle: null, roads: f.roads || [],
        then: next.kind, thenExit: next.exit || 0, thenCw: !!next.cw, thenDist: next.dist + ' m',
    };
}

const PREC = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';

/* The arrow (see the header). Square, y up from the bottom; u_kind KINDS'
 * index, u_a the way out (radians clockwise from straight on), u_cw a
 * roundabout driven clockwise, u_r0 and u_r1 the other roads (NONE: none),
 * u_small the small arrow of the manoeuvre after (no glow, no sheen). */
const NAV_FS = PREC + `varying vec2 v_uv;
uniform float u_time;
uniform float u_kind;
uniform float u_a;
uniform float u_cw;
uniform vec4 u_r0;
uniform vec4 u_r1;
uniform float u_small;
const float PI = 3.14159265;
const float W = 0.085;     /* the way to go, half its width */
const float G = 0.055;     /* a road not taken */
vec2 dir(float a) { return vec2(sin(a), cos(a)); }
float seg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
}
/* an arrowhead at t pointing along f: its signed distance */
float head(vec2 p, vec2 t, vec2 f) {
    vec2 r = vec2(f.y, -f.x);
    vec2 q = vec2(abs(dot(p - t, r)), dot(p - t, f));
    vec2 n = normalize(vec2(0.30, 0.22));
    return max(dot(q, n), -(q.y + 0.30));
}
float isk(float k) { return 1.0 - step(0.5, abs(u_kind - k)); }
/* a grey road from c out at angle a, when there is one */
float road(vec2 p, vec2 c, float a, float len) {
    return a > 50.0 ? 9.0 : seg(p, c, c + dir(a) * len) - G;
}
float roads(vec2 p, vec2 c, float len) {
    float d = 9.0;
    d = min(d, road(p, c, u_r0.x, len)); d = min(d, road(p, c, u_r0.y, len));
    d = min(d, road(p, c, u_r0.z, len)); d = min(d, road(p, c, u_r0.w, len));
    d = min(d, road(p, c, u_r1.x, len)); d = min(d, road(p, c, u_r1.y, len));
    d = min(d, road(p, c, u_r1.z, len)); d = min(d, road(p, c, u_r1.w, len));
    return d;
}
/* a destination pin at c, s its size: the pin and its hole */
float pin(vec2 p, vec2 c, float s) {
    vec2 q = (p - c) / s;
    float ball = length(q - vec2(0.0, 0.32)) - 0.34;
    vec2 k = vec2(abs(q.x), q.y + 0.42);
    float tip = max(dot(k, normalize(vec2(0.86, -0.5))), -k.y);
    float body = min(ball, max(tip, q.y - 0.32));
    return max(body, -(length(q - vec2(0.0, 0.32)) - 0.13)) * s;
}
void main() {
    vec2 p = vec2(v_uv.x * 2.0 - 1.0, 1.0 - v_uv.y * 2.0);
    float way = 9.0, grey = 9.0, tipd = 9.0;
    vec2 c = vec2(0.0, -0.08);
    vec2 base = vec2(0.0, -0.98);
    if (u_kind < 6.5 || isk(17.0) > 0.5) {
        /* straight on, the turns: the way in, out at u_a, the arrowhead */
        vec2 f = dir(u_a);
        vec2 t = c + f * 0.80;
        way = min(seg(p, base, c), seg(p, c, t - f * 0.22)) - W;
        tipd = head(p, t, f);
        grey = roads(p, c, 0.80);
    } else if (u_kind < 8.5) {
        /* a U-turn: up, round over the left (or the right), back down */
        float s = isk(8.0) > 0.5 ? 1.0 : -1.0;
        vec2 o = vec2(0.36 * s, 0.22);
        vec2 q = p - o;
        float arc = q.y >= 0.0 ? abs(length(q) - 0.36) : 9.0;
        vec2 down = vec2(0.72 * s, 0.22);
        vec2 t = vec2(0.72 * s, -0.62);
        way = min(min(seg(p, vec2(0.0, -0.98), vec2(0.0, 0.22)), arc), seg(p, down, t + vec2(0.0, 0.22))) - W;
        tipd = head(p, t, vec2(0.0, -1.0));
    } else if (u_kind < 10.5) {
        /* a fork: the branch to take white, the other grey */
        float s = isk(10.0) > 0.5 ? 1.0 : -1.0;
        vec2 f = dir(0.42 * s), g = dir(-0.42 * s);
        vec2 t = c + f * 0.86;
        way = min(seg(p, base, c), seg(p, c, t - f * 0.22)) - W;
        tipd = head(p, t, f);
        grey = seg(p, c, c + g * 0.86) - G;
    } else if (u_kind < 12.5) {
        /* off a motorway: the motorway on grey, the slip road out to the side */
        float s = isk(12.0) > 0.5 ? 1.0 : -1.0;
        vec2 split = vec2(0.0, -0.30);
        vec2 f = normalize(vec2(0.62 * s, 0.78));
        vec2 t = split + f * 1.05;
        way = min(seg(p, base, split), seg(p, split, t - f * 0.22)) - W;
        tipd = head(p, t, f);
        grey = seg(p, split, vec2(0.0, 0.98)) - G * 1.25;
    } else if (isk(13.0) > 0.5) {
        /* a roundabout: the ring grey, its exits, the way round to the exit taken */
        vec2 o = vec2(0.0, 0.06);
        float R = 0.36;
        vec2 q = p - o;
        float th = atan(q.x, q.y);
        float ring = abs(length(q) - R);
        float e = u_a;
        bool full = abs(abs(e) - PI) < 0.05;
        /* anticlockwise from the bottom the angle falls to the exit, clockwise it rises */
        float on = u_cw > 0.5 ? (full || th <= e ? 1.0 : 0.0) : (full || th >= e ? 1.0 : 0.0);
        vec2 f = dir(e);
        vec2 t = o + f * (R + 0.52);
        way = min(min(seg(p, base, o + vec2(0.0, -R)), on > 0.5 ? ring : 9.0), seg(p, o + f * R, t - f * 0.22)) - W;
        tipd = head(p, t, f);
        grey = min(ring - G * 0.8, max(roads(p, o, R + 0.46), R - length(q)));
    } else {
        /* arrival: ahead, or off the road on one side */
        float s = isk(15.0) > 0.5 ? -1.0 : isk(16.0) > 0.5 ? 1.0 : 0.0;
        if (s == 0.0) {
            way = pin(p, vec2(0.0, 0.05), 1.15);
            float pulse = fract(u_time * 0.6);
            vec2 e = vec2(p.x, (p.y + 0.52) * 2.6);
            grey = abs(length(e) - (0.18 + 0.55 * pulse)) - 0.035 * (1.0 - pulse);
        } else {
            way = pin(p, vec2(0.48 * s, 0.10), 0.85);
            grey = seg(p, vec2(-0.05 * s, -0.98), vec2(-0.05 * s, 0.98)) - G * 1.3;
            grey = min(grey, seg(p, vec2(-0.05 * s, 0.10 - 0.36), vec2(0.38 * s, 0.10 - 0.36)) - 0.022);
        }
    }
    float d = min(way, tipd);
    float aa = mix(1.6 / 96.0, 1.6 / 30.0, u_small);
    float body = 1.0 - smoothstep(-aa, aa, d);
    float side = (1.0 - smoothstep(-aa, aa, grey)) * 0.5;
    /* white at the head, a cool white where you come from */
    vec3 col = mix(vec3(0.62, 0.84, 1.0), vec3(1.0), smoothstep(-0.9, 0.5, p.y));
    float big = 1.0 - u_small;
    float sheen = big * 0.55 * (1.0 - smoothstep(0.0, 0.16, abs(fract(u_time * 0.35) * 3.6 - 1.3 - (p.y + 0.35 * p.x))));
    col = mix(col, vec3(1.0), sheen);
    float glow = big * 0.42 * exp(-max(d, 0.0) * 18.0) * (1.0 - body);
    float a = max(body, max(side * (1.0 - body), glow));
    vec3 rgb = body > 0.0 ? col : side > glow ? vec3(0.7) : vec3(0.55, 0.8, 1.0);
    gl_FragColor = vec4(mix(rgb, col, body), a);
}`;

/* the countdown bar: a thin track, filled to u_fill, a bright end */
const BAR_FS = PREC + `varying vec2 v_uv;
uniform float u_fill;
void main() {
    vec2 p = vec2(v_uv.x, (v_uv.y - 0.5) * 2.0);
    float track = 1.0 - smoothstep(0.55, 0.85, abs(p.y));
    float filled = step(v_uv.x, u_fill);
    float endGlow = exp(-abs(v_uv.x - u_fill) * 60.0) * step(0.001, u_fill);
    vec3 col = mix(vec3(0.62, 0.84, 1.0), vec3(1.0), v_uv.x);
    float a = track * (filled > 0.5 ? 0.95 : 0.22) + endGlow * 0.6;
    gl_FragColor = vec4(filled > 0.5 ? col : vec3(0.75), min(a, 1.0));
}`;

module.exports = { KINDS, NONE, BAR_M, navOf, arrowUniforms, thenNav, metres, barFill, drawable, fit, fakeNav, FAKE, FAKE_MS, NAV_FS, BAR_FS };
