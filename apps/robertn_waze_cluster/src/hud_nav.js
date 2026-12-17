// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The HUD's own route guidance (src/hud_guidance.js): what
 * waze-on-cluster's status says of the next manoeuvre ("nav": its kind,
 * distance, road, the way out of the junction and its other roads where
 * the phone says them, a roundabout's exit and direction, the manoeuvre
 * after it) turned into what the arrow's shader draws (NAV_FS, BAR_FS).
 *
 *   const n = navOf(status)          // null while nothing guides
 *   arrowUniforms(n)                 // { u_kind, u_a, u_cw, u_r0, u_r1 }
 *   laneUniforms(n.lanes)            // { u_n, u_ang, u_meta } for LANES_FS (u_ang, u_meta vec4 arrays)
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
 *
 * The lanes, where the phone says them, are a row beside the arrow: each
 * lane's arrows (straight on, slight, normal and sharp either way, U-turns,
 * several to a lane), bright in the lanes the route prefers, softer in
 * those it can take, faint in the others, the arrow the route takes
 * brighter than the lane's others, dashed lane lines between them.
 */

/* the shader's kinds, in the order NAV_FS tests them */
const KINDS = ['straight', 'slight_left', 'left', 'sharp_left', 'slight_right', 'right', 'sharp_right', 'uturn', 'uturn_right',
    'keep_left', 'keep_right', 'exit_left', 'exit_right', 'roundabout', 'arrive', 'arrive_left', 'arrive_right', 'other', 'on_ramp', 'highway_change', 'ferry_enter', 'ferry_exit', 'ferry_change'];
/* the way out of a turn where the phone gives no angle, degrees clockwise from straight on */
const TURN_DEG = { straight: 0, slight_left: -40, left: -90, sharp_left: -140, slight_right: 40, right: 90, sharp_right: 140, other: 0 };
/* no road: an angle past any the shader draws */
const NONE = 99;
/* lanes drawn at most, and each lane's arrows */
const MAX_LANES = 12, MAX_LANE_ARROWS = 4;
/* no angle: past any a lane draws */
const NO_ANGLE = 999;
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
        lanes: lanesOf(n.lanes),
    };
}

/* the status's lanes ([{ s, a, h }], left to right), checked: [] when none or any is not a lane */
function lanesOf(l) {
    if (!Array.isArray(l) || !l.length || l.length > MAX_LANES) return [];
    const deg = (v) => Number.isFinite(v) && v >= -180 && v <= 180;
    const out = [];
    for (const x of l) {
        if (!x || typeof x !== 'object' || [0, 1, 2].indexOf(x.s) < 0 || !Array.isArray(x.a) ||
            x.a.length > MAX_LANE_ARROWS || !x.a.every(deg) ||
            (x.h !== undefined && (!deg(x.h) || !x.a.includes(x.h))) ||
            (x.s === 2 && !x.a.length)) return [];
        out.push({ s: x.s, a: x.a.slice(), h: x.h === undefined ? null : x.h });
    }
    return out;
}

/* Do not claim stock lane guidance without a usable phone recommendation.
 * Incomplete/unknown manoeuvres never get a guessed direction. */
function hasLaneGuidance(n) {
    return !!(n && n.lanes && n.lanes.some((l) => l.s >= 1 && l.a.length));
}
function needsLanes(n) {
    return !!(n && ['keep_left', 'keep_right', 'exit_left', 'exit_right', 'on_ramp', 'highway_change'].includes(n.kind));
}
/* An exit, fork or ramp the phone gives no lanes for is drawn as its arrow alone (waze-on-cluster's
 * hud_route_supported): with a phone's route BMW has no guidance of its own to fall back to. Lanes the phone
 * sends that are not consistent take the route's lease away in waze-on-cluster (nav_live 0). */
function canDraw(n) {
    return !!(n && n.kind !== 'other');
}
function roadLabel(n) {
    const labels = { on_ramp: 'Motorway entry', highway_change: 'Motorway interchange',
        ferry_enter: 'Board ferry', ferry_exit: 'Leave ferry', ferry_change: 'Change ferry' };
    return n.road || labels[n.kind] || '';
}

/* what LANES_FS draws: u_n lanes; per lane u_ang its angles (degrees, NO_ANGLE none), u_meta its status and
 * the angle taken (NO_ANGLE none) */
function laneUniforms(lanes) {
    const ang = [], meta = [];
    for (let i = 0; i < MAX_LANES; i++) {
        const l = lanes[i];
        for (let k = 0; k < 4; k++) ang.push(l && k < l.a.length ? l.a[k] : NO_ANGLE);
        meta.push(l ? l.s : 0, l && l.h !== null ? l.h : NO_ANGLE, 0, 0);
    }
    return { u_n: [lanes.length], u_ang: ang, u_meta: meta };
}

/* the way a turn leaves the junction: the phone's angle where it fits the kind, else the kind's own */
function turnAngle(n) {
    const own = TURN_DEG[n.kind];
    if (own === undefined) return 0;
    if (n.angle === null || (own === 0 && Math.abs(n.angle) > 10) || (own !== 0 && Math.abs(n.angle) < 10)) return own;
    /* a phone angle on the wrong side of the kind (a slight left drawn right) is not used */
    if (own < 0 && n.angle > 5) return own;
    if (own > 0 && n.angle < -5) return own;
    return n.angle;
}

/* the junction's other roads to draw grey: the phone's, else a likely layout for the kind */
function greyRoads(n, out) {
    const skip = (a) => Math.abs(norm(a - out)) < 18 || Math.abs(norm(a - 180)) < 18;
    let roads = n.roads.filter((a) => !skip(a));
    return roads.slice(0, 8);
}

/* what NAV_FS draws for a manoeuvre */
function arrowUniforms(n) {
    const kind = KINDS.indexOf(n.kind);
    let a = 0, roads = [];
    if (n.kind === 'roundabout') {
        a = n.exit;
        roads = n.roads.filter((r) => Math.abs(norm(r - a)) >= 18 && Math.abs(norm(r - 180)) >= 18);
    } else if (TURN_DEG[n.kind] !== undefined) {
        a = turnAngle(n);
        roads = greyRoads(n, a);
    }
    const r = roads.map(rad).concat(new Array(8).fill(NONE)).slice(0, 8);
    return { u_kind: [kind], u_a: [rad(a)], u_cw: [n.cw ? 1 : 0], u_r0: r.slice(0, 4), u_r1: r.slice(4, 8) };
}

/* the manoeuvre after this one as the small arrow draws it */
function thenNav(n) {
    return n && n.then ? { kind: n.then, dist: n.thenDist, road: '', exit: n.thenExit, cw: n.thenCw, angle: null, roads: [], lanes: [] } : null;
}

/* "250 m", "1.2 km", "0.3 mi", "500 ft", "200 yd" in metres; null for any other */
function metres(s) {
    const m = /^\s*([\d]+(?:[.,]\d+)?)\s*(m|km|mi|ft|yd)\s*$/.exec(String(s || ''));
    if (!m) return null;
    /* Match hud_gate.h. Whole small units may be grouped (1,000 ft).
     * Miles and kilometres use decimal marks, including 1,000 km. */
    const grouped = /^(m|ft|yd)$/.test(m[2]) && /^[1-9]\d{0,2}[.,]\d{3}$/.test(m[1]);
    const v = Number(grouped ? m[1].replace(/[.,]/, '') : m[1].replace(',', '.'));
    return v * { m: 1, km: 1000, mi: 1609.344, ft: 0.3048, yd: 0.9144 }[m[2]];
}

/* Quiet motorway HUD. Unknown distances remain visible, and incomplete
 * lane-critical instructions continue to use the factory fallback.
 * Keep a small exit hysteresis to avoid flicker at a rounded distance. */
function guidanceThreshold(n) {
    if (!n) return 0;
    if (needsLanes(n) || /^ferry_/.test(n.kind)) return 3000;
    return n.kind === 'straight' ? 800 : 1500;
}

function guidanceNear(n, wasNear) {
    if (!canDraw(n)) return false;
    const d = metres(n.dist);
    if (d === null || !Number.isFinite(d)) return true;
    const threshold = guidanceThreshold(n);
    return d <= threshold * (wasNear ? 1.15 : 1);
}

/* The distance updates frequently; it must not restart an animation. */
function manoeuvreKey(n) {
    return n ? JSON.stringify([n.kind, roadLabel(n), n.exit, !!n.cw]) : '';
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
    { kind: 'right', dist: 300, road: 'Main Street', roads: [-90, 0],
        lanes: [{ s: 0, a: [-90, 0] }, { s: 0, a: [0] }, { s: 2, a: [90], h: 90 }] },
    { kind: 'left', dist: 250, road: 'Sráid Mhór', roads: [0, 90],
        lanes: [{ s: 2, a: [-90], h: -90 }, { s: 1, a: [-90, 0], h: -90 }, { s: 0, a: [0, 90] }] },
    { kind: 'slight_left', dist: 600, road: 'N7', roads: [0] },
    { kind: 'sharp_right', dist: 150, road: 'Quay Road', roads: [-90, 0, 60] },
    { kind: 'slight_right', dist: 500, road: 'R445', roads: [0, -60] },
    { kind: 'sharp_left', dist: 120, road: 'Bóthar na Trá', roads: [0, 90] },
    { kind: 'straight', dist: 400, road: 'Dublin Road', roads: [-90, 90],
        lanes: [{ s: 0, a: [-90] }, { s: 2, a: [0], h: 0 }, { s: 1, a: [0, 90], h: 0 }, { s: 0, a: [90] }] },
    { kind: 'roundabout', dist: 350, road: 'Exit 2: Galway Road', exit: 0, cw: true, roads: [-90, 0, 90] },
    { kind: 'roundabout', dist: 300, road: 'Exit 1: Ring Road', exit: -90, cw: true, roads: [-90, 0, 135] },
    { kind: 'roundabout', dist: 250, road: 'Exit 3: Ennis Road', exit: 90, cw: true, roads: [-90, -30, 45, 90],
        lanes: [{ s: 0, a: [-90, 0] }, { s: 2, a: [90, 180], h: 90 }] },
    { kind: 'roundabout', dist: 200, road: 'Turn back', exit: 180, cw: true, roads: [-90, 0, 90] },
    { kind: 'keep_left', dist: 700, road: 'M50 North',
        lanes: [{ s: 2, a: [-20], h: -20 }, { s: 2, a: [-20, 0], h: -20 }, { s: 0, a: [0] }, { s: 0, a: [0, 20] }, { s: 0, a: [20] }] },
    { kind: 'keep_right', dist: 700, road: 'M1 Belfast' },
    { kind: 'exit_left', dist: 1200, road: 'Junction 9: Naas',
        lanes: [{ s: 2, a: [-45], h: -45 }, { s: 0, a: [0] }, { s: 0, a: [0] }] },
    { kind: 'exit_right', dist: 900, road: 'Exit 14' },
    { kind: 'uturn_right', dist: 120, road: 'Church Lane',
        lanes: [{ s: 0, a: [-90, 0] }, { s: 2, a: [0, 180], h: 180 }] },
    { kind: 'uturn', dist: 120, road: 'Church Lane' },
    { kind: 'arrive_left', dist: 80, road: 'Destination on the left' },
    { kind: 'arrive_right', dist: 80, road: 'Destination on the right' },
    { kind: 'arrive', dist: 40, road: 'Destination' },
    { kind: 'on_ramp', dist: 500, road: 'Motorway entry', lanes: [{ s: 2, a: [0], h: 0 }] },
    { kind: 'highway_change', dist: 600, road: 'Motorway interchange', lanes: [{ s: 1, a: [0] }, { s: 2, a: [45], h: 45 }] },
    { kind: 'ferry_enter', dist: 200, road: 'Board ferry' },
    { kind: 'ferry_exit', dist: 100, road: 'Leave ferry' },
    { kind: 'ferry_change', dist: 200, road: 'Change ferry' },
];
// Lead with the map-capable examples, then exercise the other icons.
const DEMOS = ['right', 'left', 'exit_left', 'roundabout', 'arrive'];
const FIRST = DEMOS.map((kind) => FAKE.findIndex((f) => f.kind === kind));
const ORDER = FIRST.concat(FAKE.map((f, i) => i).filter((i) => !FIRST.includes(i)));
function demoFrame(ms) {
    const t = Math.max(0, ms), phase = t % 6000;
    const kind = Math.floor(t / 6000) % ORDER.length;
    return { nav: fakeNav(ORDER[kind] * FAKE_MS + phase / 2), kind,
        map: kind < FIRST.length && phase >= 1200 && phase < 4200,
        progress: (phase - 1200) / 3000, quiet: phase >= 5000 };
}

const FAKE_MS = 3000;
function fakeNav(ms) {
    const i = Math.floor(ms / FAKE_MS) % FAKE.length, f = FAKE[i], next = FAKE[(i + 1) % FAKE.length];
    const left = Math.max(0, Math.round(f.dist * (1 - (ms % FAKE_MS) / FAKE_MS) / 10) * 10);
    const dist = left >= 1000 ? (left / 1000).toFixed(1) + ' km' : left + ' m';
    return {
        kind: f.kind, dist: dist, road: f.road, exit: f.exit || 0, cw: !!f.cw, angle: null, roads: f.roads || [],
        lanes: lanesOf(f.lanes),
        then: next.kind, thenExit: next.exit || 0, thenCw: !!next.cw, thenDist: next.dist + ' m',
    };
}

const PREC = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';

/* The arrow (see the header). Square, y up from the bottom; u_kind KINDS'
 * index, u_a the way out (radians clockwise from straight on), u_cw a
 * roundabout driven clockwise, u_r0 and u_r1 the other roads (NONE: none),
 * u_small the small arrow of the manoeuvre after, u_alpha its fade.
 * Drawn as the phone's own guidance draws them: one thick white stroke with
 * round ends and joins and a crisp head; a roundabout's ring, a fork's other
 * branch and the motorway an exit leaves are the only roads shown, faint. */
const NAV_FS = PREC + `varying vec2 v_uv;
uniform float u_time;
uniform float u_kind;
uniform float u_a;
uniform float u_cw;
uniform vec4 u_r0;
uniform vec4 u_r1;
uniform float u_small;
uniform float u_alpha;
const float PI = 3.14159265;
const float W = 0.12;      /* the way to go, half its width */
const float G = 0.045;      /* a road not taken */
vec2 dir(float a) { return vec2(sin(a), cos(a)); }
float seg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.00001), 0.0, 1.0);
    return length(pa - ba * h);
}
/* an arrowhead with its tip at t pointing along f: its signed distance */
float head(vec2 p, vec2 t, vec2 f) {
    vec2 r = vec2(f.y, -f.x);
    vec2 q = vec2(abs(dot(p - t, r)), dot(p - t, f));
    /* A solid head, its corners just rounded, wider than the stem it ends. */
    vec2 n = normalize(vec2(0.40, 0.34));
    return max(dot(q - vec2(0.0, -0.04), n), -(q.y + 0.40)) - 0.04;
}
float isk(float k) { return 1.0 - step(0.5, abs(u_kind - k)); }
/* a road from c out at angle a, when there is one */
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
/* Real roundabout spokes start at the outer ring, not its centre. */
float roundRoad(vec2 p, vec2 c, float a, float radius) {
    return a > 50.0 ? 9.0 : seg(p, c + dir(a) * radius, c + dir(a) * (radius + 0.42)) - G;
}
float roundRoads(vec2 p, vec2 c, float radius) {
    float d = 9.0;
    d = min(d, roundRoad(p, c, u_r0.x, radius)); d = min(d, roundRoad(p, c, u_r0.y, radius));
    d = min(d, roundRoad(p, c, u_r0.z, radius)); d = min(d, roundRoad(p, c, u_r0.w, radius));
    d = min(d, roundRoad(p, c, u_r1.x, radius)); d = min(d, roundRoad(p, c, u_r1.y, radius));
    d = min(d, roundRoad(p, c, u_r1.z, radius)); d = min(d, roundRoad(p, c, u_r1.w, radius));
    return d;
}
/* a destination pin at c, s its size, with its hole */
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
    vec2 base = vec2(0.0, -0.94);
    if (u_kind < 6.5) {
        /* straight on, the turns: in from the bottom, bent at the junction, out at u_a */
        vec2 f = dir(u_a);
        float turn = abs(u_a);
        /* a sharper turn bends lower, so its head stays in the square; a sharp one, its way out back down,
         * bends high and runs long, its head clear of the bend */
        float back = smoothstep(1.8, 2.4, turn);
        vec2 c = vec2(-0.30 * sin(u_a) * smoothstep(0.3, 1.6, turn), mix(mix(0.10, -0.24, smoothstep(0.5, 2.4, turn)), 0.30, back));
        float len = mix(mix(0.88, 0.62, smoothstep(0.3, 2.4, turn)), 1.12, back);
        vec2 t = c + f * len;
        vec2 b0 = vec2(c.x, -0.84);
        /* the bend rounded: an arc of radius R tangent to the way in (up) and the way out (f) */
        float k = min(0.30, 0.26 * tan(turn * 0.5));
        float R = k / max(tan(turn * 0.5), 0.001);
        float side = sign(sin(u_a));
        vec2 t1 = c - vec2(0.0, k), t2 = c + f * k;
        vec2 o = t1 + vec2(side * R, 0.0);
        vec2 v1 = t1 - o, v2 = t2 - o, q = p - o;
        float span = v1.x * v2.y - v1.y * v2.x;
        bool within = (v1.x * q.y - v1.y * q.x) * span >= 0.0 && (q.x * v2.y - q.y * v2.x) * span >= 0.0;
        float bend = within ? abs(length(q) - R) : 9.0;
        way = turn < 0.05 ? seg(p, vec2(0.0, -0.84), vec2(0.0, 0.56)) - W
            : min(min(seg(p, b0, t1), bend), seg(p, t2, t - f * 0.24)) - W;
        if (turn < 0.05) t = vec2(0.0, 0.86);
        /* Connect the stroke to the new open head; only real side roads. */
        vec2 ff = turn < 0.05 ? vec2(0.0, 1.0) : f;
        way = min(way, seg(p, t - ff * 0.34, t - ff * 0.30) - W);
        tipd = head(p, t, ff);
        grey = roads(p, c, 0.65);
    } else if (u_kind < 8.5) {
        /* a U-turn: up, round over the left (or the right), back down */
        float s = isk(8.0) > 0.5 ? 1.0 : -1.0;
        vec2 o = vec2(0.30 * s, 0.30);
        vec2 q = p - o;
        float arc = q.y >= 0.0 ? abs(length(q) - 0.30) : 9.0;
        vec2 t = vec2(0.60 * s, -0.60);
        way = min(min(seg(p, vec2(0.0, -0.94), vec2(0.0, 0.30)), arc), seg(p, vec2(0.60 * s, 0.30), t + vec2(0.0, 0.24))) - W;
        tipd = head(p, t, vec2(0.0, -1.0));
    } else if (u_kind < 10.5) {
        /* a fork: the branch to take white, the other faint */
        float s = isk(10.0) > 0.5 ? 1.0 : -1.0;
        vec2 c = vec2(0.0, -0.20);
        vec2 f = dir(0.46 * s), g = dir(-0.46 * s);
        vec2 t = c + f * 0.98;
        way = min(seg(p, base, c), seg(p, c, t - f * 0.24)) - W;
        tipd = head(p, t, f);
        grey = seg(p, c, c + g * 0.90) - G;
    } else if (u_kind < 12.5) {
        /* off a motorway: the motorway on, faint, the slip road out to the side */
        float s = isk(12.0) > 0.5 ? 1.0 : -1.0;
        vec2 split = vec2(-0.12 * s, -0.36);
        vec2 f = normalize(vec2(0.62 * s, 0.78));
        vec2 t = split + f * 1.02;
        way = min(seg(p, vec2(-0.12 * s, -0.94), split), seg(p, split, t - f * 0.24)) - W;
        tipd = head(p, t, f);
        grey = seg(p, split, vec2(-0.12 * s, 0.94)) - G;
    } else if (isk(13.0) > 0.5) {
        /* a roundabout: the ring faint, the way round it to the exit taken white */
        vec2 o = vec2(0.0, 0.04);
        float R = 0.34;
        vec2 q = p - o;
        float th = atan(q.x, q.y);
        float ring = abs(length(q) - R);
        float e = u_a;
        bool full = abs(abs(e) - PI) < 0.05;
        /* Separate the return arrow from the incoming stem on a roundabout U-turn. */
        if (full) e = u_cw > 0.5 ? 2.60 : -2.60;
        /* anticlockwise from the bottom the angle falls to the exit, clockwise it rises */
        float on = u_cw > 0.5 ? (th <= e ? 1.0 : 0.0) : (th >= e ? 1.0 : 0.0);
        vec2 f = dir(e);
        vec2 t = o + f * (R + 0.54);
        way = min(min(seg(p, base, o + vec2(0.0, -R)), on > 0.5 ? ring : 9.0), seg(p, o + f * R, t - f * 0.24)) - W;
        tipd = head(p, t, f);
        grey = min(ring - G * 0.75, roundRoads(p, o, R));
    } else if (isk(17.0) > 0.5) {
        /* Unknown is never rendered as an instruction. */
        way = length(p) - 0.12;
    } else if (isk(18.0) > 0.5 || isk(19.0) > 0.5) {
        /* Converging motorway branches: topology, not a lane or side instruction. */
        vec2 c = vec2(0.0, -0.05);
        grey = min(seg(p, vec2(-0.65, -0.85), c), seg(p, vec2(0.65, -0.85), c)) - G;
        way = seg(p, c, vec2(0.0, 0.82)) - W;
        tipd = head(p, vec2(0.0, 0.82), vec2(0.0, 1.0));
    } else if (u_kind > 19.5) {
        /* A ferry silhouette, with deck, cabin and waterline. */
        float hull = min(seg(p, vec2(-0.72, -0.12), vec2(-0.42, -0.48)),
            min(seg(p, vec2(-0.42, -0.48), vec2(0.42, -0.48)), seg(p, vec2(0.42, -0.48), vec2(0.72, -0.12))));
        hull = min(hull, seg(p, vec2(-0.72, -0.12), vec2(0.72, -0.12)));
        float cabin = min(seg(p, vec2(-0.30, -0.12), vec2(-0.30, 0.36)),
            min(seg(p, vec2(-0.30, 0.36), vec2(0.30, 0.36)), seg(p, vec2(0.30, 0.36), vec2(0.30, -0.12))));
        way = min(min(hull, cabin), seg(p, vec2(0.0, 0.36), vec2(0.0, 0.66))) - W;
        grey = seg(p, vec2(-0.78, -0.68), vec2(0.78, -0.68)) - G;
    } else {
        /* arrival: ahead, or off the road on one side */
        float s = isk(15.0) > 0.5 ? -1.0 : isk(16.0) > 0.5 ? 1.0 : 0.0;
        if (s == 0.0) {
            way = pin(p, vec2(0.0, 0.08), 1.2);
        } else {
            way = pin(p, vec2(0.46 * s, 0.14), 0.9);
            grey = seg(p, vec2(-0.12 * s, -0.94), vec2(-0.12 * s, 0.94)) - G;
        }
    }
    float d = min(way, tipd);
    float aa = mix(1.5 / 80.0, 1.5 / 24.0, u_small);
    float body = 1.0 - smoothstep(-aa, aa, d);
    float side = (1.0 - smoothstep(-aa, aa, grey)) * (1.0 - body) * 0.50;
    /* glacier blue, the stroke paler where it comes in (the bottom) than at its head; the other roads grey */
    float rise = mix(0.90, 1.0, smoothstep(-0.9, 0.4, p.y));
    float headIn = 1.0 - smoothstep(-aa, aa, tipd);
    vec3 accent = vec3(0.35, 0.92, 1.0);
    vec3 col = body > 0.0 ? accent : vec3(0.87, 0.91, 0.95);
    float a = max(body * max(rise, headIn) * mix(1.0, 0.95, u_small), side);
    gl_FragColor = vec4(col, a * u_alpha);
}`;

/* the countdown bar: a hairline track, filled to u_fill as a capsule; u_aspect the layer's width over its height */
const BAR_FS = PREC + `varying vec2 v_uv;
uniform float u_fill;
uniform float u_alpha;
uniform float u_aspect;
void main() {
    /* in half-heights: y -1..1 across, x 0..2*aspect along */
    float x = v_uv.x * u_aspect * 2.0, y = (v_uv.y - 0.5) * 2.0;
    float len = u_fill * u_aspect * 2.0;
    float track = 1.0 - smoothstep(0.55, 0.85, abs(y));
    float cap = length(vec2(x - clamp(x, 1.0, max(1.0, len - 1.0)), y)) - 0.95;
    float filled = (1.0 - smoothstep(-0.2, 0.2, cap)) * step(0.001, u_fill);
    /* glacier blue filled, the rest a grey track */
    vec3 col = mix(vec3(0.65, 0.72, 0.79), vec3(0.35, 0.92, 1.0), filled);
    gl_FragColor = vec4(col, max(filled, track * 0.75) * u_alpha);
}`;

/* The lanes (see the header): a row of up to MAX_LANES lanes, against the
 * layer's right edge (beside the arrow), each at most 0.6 of the row's
 * height wide. u_aspect the layer's width over its height. */
const LANES_FS = PREC + `varying vec2 v_uv;
uniform float u_aspect;
uniform float u_n;
uniform vec4 u_ang[12];
uniform vec4 u_meta[12];
uniform float u_alpha;
const float W = 0.11;
float seg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.00001), 0.0, 1.0);
    return length(pa - ba * h);
}
float head(vec2 p, vec2 t, vec2 f) {
    vec2 r = vec2(f.y, -f.x);
    vec2 q = vec2(abs(dot(p - t, r)), dot(p - t, f));
    vec2 n = normalize(vec2(0.3, 0.22));
    return max(dot(q, n), -(q.y + 0.3));
}
/* one arrow of a lane at angle a (degrees, the right positive): its distance */
float arrow(vec2 q, float a) {
    vec2 base = vec2(0.0, -0.85);
    if (abs(a) < 12.0) {
        vec2 t = vec2(0.0, 0.8);
        return min(seg(q, base, t - vec2(0.0, 0.18)) - W, head(q, t, vec2(0.0, 1.0)));
    }
    if (abs(a) >= 150.0) {
        /* a U-turn: up, over to that side, back down */
        float s = sign(a);
        vec2 o = vec2(0.22 * s, 0.25);
        vec2 r = q - o;
        float arc = r.y >= 0.0 ? abs(length(r) - 0.22) : 9.0;
        vec2 t = vec2(0.44 * s, -0.35);
        float body = min(min(seg(q, base, vec2(0.0, 0.25)), arc), seg(q, vec2(0.44 * s, 0.25), t + vec2(0.0, 0.18))) - W;
        return min(body, head(q, t, vec2(0.0, -1.0)));
    }
    /* a slight one bends higher and runs longer, a sharp one bends back */
    float rad = radians(a);
    vec2 f = vec2(sin(rad), cos(rad));
    bool slight = abs(a) < 60.0;
    vec2 bend = slight ? vec2(0.0, -0.2) : vec2(0.0, -0.05);
    vec2 t = bend + f * (slight ? 0.8 : 0.5);
    return min(min(seg(q, base, bend), seg(q, bend, t - f * 0.18)) - W, head(q, t, f));
}
void main() {
    vec2 p = vec2(v_uv.x * u_aspect, 1.0 - v_uv.y) * 2.0;
    float n = u_n;
    float cw = min(1.4, 2.0 * u_aspect / max(n, 1.0));
    float x0 = 2.0 * u_aspect - n * cw;
    float li = floor((p.x - x0) / cw);
    if (n < 0.5 || li < 0.0 || li >= n) { gl_FragColor = vec4(0.0); return; }
    vec4 ang = vec4(999.0);
    vec4 meta = vec4(0.0, 999.0, 0.0, 0.0);
    for (int i = 0; i < 12; i++) {
        if (float(i) == li) { ang = u_ang[i]; meta = u_meta[i]; }
    }
    /* the lane's own square, its arrows kept inside it (narrower lanes drawn smaller) */
    /* (a little smaller than the lane, clear of the underline under it) */
    vec2 q = vec2(p.x - x0 - (li + 0.5) * cw, p.y - 1.08) / (cw / 1.8);
    float aa = 2.4 / 48.0;
    float lit = 0.0, all = 0.0, dmin = 9.0;
    for (int k = 0; k < 4; k++) {
        float a = k == 0 ? ang.x : k == 1 ? ang.y : k == 2 ? ang.z : ang.w;
        if (a > 500.0) continue;
        float d = arrow(q, a);
        float c = 1.0 - smoothstep(-aa, aa, d);
        /* the way the route takes, where the phone says one; the lane's others dimmer */
        float w = meta.y > 500.0 || abs(a - meta.y) < 0.5 ? 1.0 : 0.45;
        lit = max(lit, c * w);
        all = max(all, c);
        dmin = min(dmin, d);
    }
    /* the lane lines between the lanes, dashed */
    float edge = abs(p.x - x0 - li * cw);
    float dash = step(0.45, fract(p.y * 2.5)) * (1.0 - smoothstep(0.03, 0.07, edge)) * step(0.5, li);
    /* the lanes to be in glacier blue, the others steel grey: no glow, the HUD blurs it */
    vec3 col = meta.x > 1.5 ? vec3(0.35, 0.92, 1.0) : vec3(0.87, 0.91, 0.95);
    float body = all * (meta.x > 1.5 ? 1.0 : meta.x > 0.5 ? 0.9 : 0.7) * mix(0.35, 1.0, lit / max(all, 0.001));
    /* Small underline makes the preferred lane recognisable without colour. */
    float preferred = step(1.5, meta.x) * (1.0 - smoothstep(0.06, 0.12, abs(p.y - 0.08))) *
        (1.0 - smoothstep(cw * 0.32, cw * 0.42, abs(p.x - x0 - (li + 0.5) * cw)));
    float alpha = max(max(body, preferred * 0.9), dash * 0.45);
    vec3 rgb = all > 0.0 || preferred > 0.0 ? col : vec3(0.75, 0.81, 0.88);
    gl_FragColor = vec4(rgb, alpha * u_alpha);
}`;

module.exports = { KINDS, NONE, BAR_M, MAX_LANES, NO_ANGLE, LANES_FS, hasLaneGuidance, needsLanes, canDraw, roadLabel, lanesOf, laneUniforms, navOf, arrowUniforms, thenNav, metres, guidanceThreshold, guidanceNear, manoeuvreKey, barFill, drawable, fit, fakeNav, demoFrame, FAKE, FAKE_MS, NAV_FS, BAR_FS };
