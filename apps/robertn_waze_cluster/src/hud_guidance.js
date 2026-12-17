// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The route's next manoeuvre on the HUD, through cluster-render (its `hud`
 * target), beside what BMW draws there itself: its speed, speed limit and
 * cruise control in the left column (x 120-350, y 150-380 of the 800x480
 * HUD, kept free). The gear, the car ahead and the blind spot are
 * robertn_hud_readouts' (an app of their own), drawn in the row
 * under BMW's speed line (y 329-382), which this module keeps clear.
 *
 * The route comes from waze-on-cluster's status file (world readable):
 * while a phone's route guides, its arrow, the distance to it with a bar
 * that fills over the last 800 m, the road it leads to, and the lanes
 * (where the phone says them) in a row left of the arrow, above BMW's
 * column; the distance and road settle just above the readouts. The HUD's navigation lease is ours then (hud_nav_claim), so BMW's
 * own arrows and lane bar give way: the arrow shows whenever the lease is
 * held, near or far (a far turn showing nothing while the lease hid BMW's
 * was the "icons disappear" bug). With the HUD map beside it (top right,
 * 336x152 from x 352) the arrow and distance move left of the map and the
 * road and lanes under it (SPLIT).
 *
 * The status says nothing of anything but the route: a route waze-on-cluster
 * cannot draw (stepAside), or none, only takes the guidance away.
 *
 * Fades are driven here (FADE_TICK_MS steps of a uniform or a text's
 * colour), not by the renderer's clock, which is not reliable on the
 * car.
 *
 *   const g = new HudGuidance({ log, render: () => new ClusterRender(...), layout });
 *   g.setEnabled(true);   // starts; false hides everything and lets go of the HUD
 *   g.setOffsets(off);    // where each element goes (src/hud_layout.js)
 *   g.setTest('comfort'); // made-up guidance for the layout page; null ends it
 *   g.state()             // 'off' | 'connecting' | 'waiting' | 'showing' | 'no-hud'
 */
const fs = require('fs');
const EventEmitter = require('events');
const { normalize, place, groupParts } = require('./hud_layout.js');
const nav = require('./hud_nav.js');

const STATUS_FILE = '/run/waze-on-cluster/status.json';
const STATUS_POLL_MS = 250;
/* waze-on-cluster holds a phone's turn this long between its updates (guidance_hook.h kGuidanceHoldMs) and says
 * how much of it is left in nav_ttl_ms */
const STATUS_MAX_AGE_MS = 20000;
const STATUS_READ_GRACE_MS = 500;
const UPDATE_MS = 100;
/* the test ends by itself after this long, should the page be left open */
const TEST_MAX_MS = 10 * 60 * 1000;
/* the layout is drawn for this size and scaled to the HUD the hello names */
const BASE_W = 800, BASE_H = 480;

/* an element fades in and out over this long (ms), in steps FADE_TICK_MS apart; a colour change over COLOR_MS */
const FADE_MS = 240;
const FADE_TICK_MS = 40;
const COLOR_MS = 160;

const COLORS = {};
const WHITE = 'white';
/* the route's glacier blue; a second line (the road) */
const ACCENT = 'accent', SUB = 'sub';
COLORS[WHITE] = [1, 1, 1, 1];
COLORS[ACCENT] = [0.35, 0.92, 1, 1];
COLORS[SUB] = [0.93, 0.96, 1, 1];

const PREC = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';
const BOX = 'float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; ' +
    'return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }\n';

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
    vec2 p = (v_uv - 0.5) * vec2(336.0,148.0);
    float edge = 1.0 - smoothstep(-1.0, 0.0, box(p, vec2(168.0,74.0),10.0));
    vec2 q = p + vec2(0.0, 16.0 - 18.0*u_progress);
    float roads = min(abs(q.x), min(abs(q.y), abs(abs(q.x + q.y*0.42)-83.0)));
    float route = lineDist(q, vec2(0.0,84.0), vec2(0.0));
    if (u_kind < 2.5) {
        vec2 end = u_kind < 0.5 ? vec2(170.0,0.0) :
                   u_kind < 1.5 ? vec2(-170.0,0.0) : vec2(-90.0,-72.0);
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

/* a layer that draws nothing: it holds the HUD's navigation lease (hud_nav_claim) while a route guides,
 * whether our arrow or the HUD map shows it */
const CLAIM_FS = PREC + 'varying vec2 v_uv;\nvoid main() { gl_FragColor = vec4(0.0); }';

/* what the driver sees of the 800x480 HUD */
const VISIBLE = { x0: 112, y0: 100, x1: 688, y1: 380 };
/* the HUD map's corner (waze-on-cluster hud_map_rect.h): from x 352 to the right edge, y 100 to MAP_BOTTOM */
const MAP_LEFT = 352, MAP_BOTTOM = 252;
/* robertn_hud_readouts' row under BMW's speed line: nothing of the route goes below this */
const READOUTS_TOP = 329;

/* Where each piece goes on the 800x480 HUD: x, y, w, h; a text by its baseline (base) and its font's line.
 * BMW draws its speed, speed limit and cruise control at x 120-350, y 150-380: the guidance keeps out.
 * Lanes stay above BMW's column; the arrow, distance, road and progress bar sit
 * together just above the readouts, to the right of BMW's column. */
const LAYOUT = {
    navArrow: { x: 352, y: 220, w: 64, h: 64 },
    navDist: { font: 'dist', x: 424, base: 264, w: 160, align: 'left' },
    /* after: drawn right after that text, by gap pixels, on its baseline (x and base only a starting guess) */
    navUnit: { font: 'unit', after: 'navDist', gap: 5, x: 514, base: 264, w: 44, align: 'left' },
    navRoad: { font: 'road', x: 426, base: 304, w: 262, align: 'left' },
    navBar: { x: 426, y: 315, w: 190, h: 4 },
    /* the lanes against the arrow, a row above BMW's column */
    navLanes: { x: 150, y: 104, w: 190, h: 46 },
    navClaim: { x: 398, y: 238, w: 4, h: 4 },
};
/* The smaller legacy HUD keeps its established layout. */
const LEGACY = {
    navArrow: { y: 100 }, navDist: { base: 144 }, navUnit: { base: 144 },
    navRoad: { base: 172 }, navBar: { y: 181 },
};
const NAV_PARTS = ['navArrow', 'navDist', 'navUnit', 'navRoad', 'navBar', 'navLanes'];
/* layers shown or hidden at once: the lease's, the lanes' */
const NO_FADE = ['navClaim', 'navLanes'];
/* With the HUD map beside it: the arrow and distance left of the map, above BMW's column; the road and the lanes
 * under the map, above the readouts' row. */
const SPLIT = {
    navArrow: { x: 150, y: 100, w: 48, h: 48 },
    navDist: { x: 210, base: 138, w: 140 },
    navRoad: { x: MAP_LEFT, base: 276, w: 336, align: 'center' },
    navLanes: { x: 408, y: 284, h: 42 },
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

/* "210 m" as { n: '210', unit: 'm' }; a string without a unit all number */
function splitUnit(s) {
    const m = /^\s*([\d.,]+)\s*(\S*)\s*$/.exec(String(s || ''));
    return m ? { n: m[1], unit: m[2] } : { n: String(s || ''), unit: '' };
}

/* waze-on-cluster's status: is the HUD map on screen? */
function hudMapShown(st) {
    return !!(st && st.hud === 1 && st.hud_state === 'showing' && !st.hud_standby && !st.bmw_route);
}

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

/* New renderer supplies the actual bounded quad, including saved size and offsets.
 * Older renderers get the original full-width viewport. Never trust an out-of-bounds rect. */
function mapViewport(st) {
    const x = st && st.hud_map_x, w = st && st.hud_map_w;
    return Number.isInteger(x) && Number.isInteger(w) && x >= MAP_LEFT && w > 0 &&
        x + w <= VISIBLE.x1 ? { x, w } : { x: MAP_LEFT, w: VISIBLE.x1 - MAP_LEFT };
}

function quietRoute(st) {
    return !!(st && st.nav_live === 1 && st.nav_quiet === 1 && !st.bmw_route && !('nav' in st));
}

/* Does the guidance step aside? While a route guides that the status says nothing of or that cannot be drawn,
 * or BMW's own route guides: BMW's guidance shows then. Only the guidance's own layers go: nothing else of
 * the HUD is this module's. */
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

class HudGuidance extends EventEmitter {
    /* o: log, render () -> a ClusterRender, text (cluster_render_text.js), readStatus (cb) -> reads the status
     * file, now, layout (offsets), fadeMs */
    constructor(o) {
        super();
        this._log = o.log || { info() {}, warn() {} };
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
        this._fx = {};          /* name -> { from, to, t0, dur, color, start, end } its fade, and its text's colour */
        this._fading = new Set();
        this._fadeTimer = null;
        this._hide = {};        /* name -> the timer that hides it once faded out */
        this._mapShown = false; /* the HUD map has the guidance's place */
        this._offsets = normalize(o.layout);
        this._test = null;      /* { view, t0, timer, end } */
        this._wanted = false;   /* the switch */
        this._enabled = false;  /* running: the switch or the test */
        this._cr = null;
        this._built = null;     /* the HUD size the layers were made for */
        this._layers = {};      /* name -> { ref, text (a Text) } */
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
        this._split = false;
        this._splitAvailable = false;
        this._mapViewport = mapViewport(null);
        this._dirty = false;
        this._timer = null;
        this._poll = null;
        this._state = 'off';
    }

    state() {
        return this._state;
    }

    _setState(s) {
        if (s !== this._state) {
            this._state = s;
            this._log.info(`HUD guidance: ${s}`);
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

    /* view: 'comfort' shows made-up guidance; null ends the test */
    setTest(view) {
        view = view ? 'comfort' : null;
        if ((this._test ? this._test.view : null) === view) return;
        if (this._test) {
            clearInterval(this._test.timer);
            clearTimeout(this._test.end);
        }
        if (view) {
            const test = this._test || { t0: this._now() };
            test.view = view;
            test.timer = setInterval(() => this._mark(false), UPDATE_MS);
            test.end = setTimeout(() => this.setTest(null), TEST_MAX_MS);
            if (test.timer.unref) test.timer.unref();
            if (test.end.unref) test.end.unref();
            this._test = test;
            this._log.info('HUD guidance: test');
            this._apply();
            this._mark(false);
        } else {
            this._test = null;
            this._log.info('HUD guidance: test ended');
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

    /* the layout of a layer as shown now (beside the HUD map: SPLIT's) */
    _layoutOf(name) {
        const r = LAYOUT[name];
        if (this._built && (this._built.w !== BASE_W || this._built.h !== BASE_H))
            return Object.assign({}, r, LEGACY[name]);
        if (!this._split || !SPLIT[name]) return r;
        const split = Object.assign({}, r, SPLIT[name]);
        if (name === 'navRoad' && !this._test) Object.assign(split, this._mapViewport);
        return split;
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

    /* a part where its layout and the offsets put it, before any limit */
    _moved(name, r) {
        const font = r.font ? bakedFonts(this._text.Font)[r.font] : null;
        const y = font && typeof r.base === 'number' ? r.base - font.base : r.y;
        const height = r.h || font.lineHeight;
        const at = place(name, { x: r.x, y: y, w: r.w, h: height }, this._offsets);
        return { y, height, at, w: at.w === undefined ? r.w : at.w, h: at.h === undefined ? height : at.h };
    }

    /* a layer's rect on the HUD built for: its layout, moved, scaled (a text's h its font's line, its y its
     * baseline less the font's) */
    _rect(name, r) {
        const size = this._built;
        const sx = size.w / BASE_W, sy = size.h / BASE_H;
        if (r.after) return this._after(name, r, sx, sy);
        const { y, height, at } = this._moved(name, r);
        const limit = (v, min, max) => Math.max(min, Math.min(v, max));
        /* The route guidance moved past what the driver sees stops there as a
         * whole, its parts where they are to each other, rather than each part
         * piling up against the edge. */
        if (name !== 'navClaim' && this._offsets) {
            let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity;
            groupParts(name).forEach((p) => {
                if (p === 'navClaim' || !LAYOUT[p]) return;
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
        const h = limit(at.h === undefined ? height : at.h, Math.min(8, height), upper ? 50 : underMap ? READOUTS_TOP - MAP_BOTTOM : BASE_H);
        /* held inside the part of the HUD the driver sees (VISIBLE), and above the readouts' row: a move or size
         * on the layout page never puts anything where it is cut off or over the readouts */
        let x = limit(at.x, VISIBLE.x0, Math.max(VISIBLE.x0, VISIBLE.x1 - w));
        let top = limit(at.y, VISIBLE.y0, Math.max(VISIBLE.y0, Math.min(VISIBLE.y1, READOUTS_TOP) - h));
        if (upper) {
            top = limit(top, VISIBLE.y0, Math.max(VISIBLE.y0, 150 - h));
            x = limit(x, VISIBLE.x0, Math.max(VISIBLE.x0, MAP_LEFT - w));
        } else if (underMap) {
            /* the map fills [MAP_LEFT, 688) x [100, MAP_BOTTOM): labels below it */
            top = limit(top, MAP_BOTTOM, Math.max(MAP_BOTTOM, READOUTS_TOP - h));
            x = limit(x, MAP_LEFT, Math.max(MAP_LEFT, VISIBLE.x1 - w));
        }
        /* Keep clear of the factory speed column. Something laid out above the column (the lanes) stays above it
         * when moved or grown, rather than jumping right onto the arrow; anything else moves right of it. */
        if (top + h > 150 && top < 380 && x < 352) {
            if (y + height <= 150 && h <= 150) top = 150 - h;
            else x = 352;
        }
        const rect = { x: Math.round(x * sx), y: Math.round(top * sy),
            w: Math.max(1, Math.round(Math.min(w, BASE_W - x) * sx)), h: Math.max(1, Math.round(h * sy)) };
        if (name === 'navDist' && this._sent['navDist:s']) {
            /* Fit both strings before placing the unit. Clamping only the unit
             * would push it back over the last digit of e.g. 1,000 ft. */
            const f = this._fonts.dist, unit = LAYOUT.navUnit;
            const width = f.measure(this._sent['navDist:s'], rect.h, 0).width;
            const extra = this._sent['navUnit:s'] ? (unit.w + unit.gap) * rect.h * sx / (f.lineHeight * sy) : 0;
            const room = Math.round((this._split ? MAP_LEFT : VISIBLE.x1) * sx) - rect.x;
            const scale = Math.min(1, rect.w / width, (room - 1) / (width + extra));
            const fitted = Math.max(1, Math.floor(rect.h * scale));
            rect.y += Math.round((rect.h - fitted) * f.base / f.lineHeight);
            rect.h = fitted;
        }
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
        const right = this._split && name === 'navUnit' ? MAP_LEFT : VISIBLE.x1;
        const x = Math.min(Math.round(left + width + (s ? r.gap * k * sx : 0)), Math.round(right * sx) - w);
        return { x: Math.max(0, x), y: Math.round(base - uf.base * k * sy), w: Math.max(1, w), h: h };
    }

    _start() {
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
        this._cr.on('refused', (op, ref, reason) => this._log.info(`HUD guidance: ${op} refused: ${reason}`));
        this._cr.on('quarantine', (reason) => {
            if (reason) this._log.warn(`HUD guidance: kept off the HUD until the next ignition cycle (${reason})`);
        });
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
                const viewport = mapViewport(st);
                const geometryChanged = viewport.x !== this._mapViewport.x || viewport.w !== this._mapViewport.w;
                this._mapViewport = viewport;
                const changed = geometryChanged || split !== this._splitAvailable || aside !== this._aside || key !== this._navKey ||
                    claim !== this._navClaim || map !== this._mapShown;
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
        this._timer = setInterval(() => { if (this._dirty) this._draw(); }, UPDATE_MS);
    }

    _stop() {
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
        this._stopFades();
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
        this._setState('off');
    }

    /* now: draw at once, else at the next tick */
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
        this._stopFades();
        Object.keys(this._hide).forEach((k) => clearTimeout(this._hide[k]));
        this._hide = {};
        Object.keys(LAYOUT).forEach((name) => {
            const r = LAYOUT[name];
            const rc = this._rect(name, this._layoutOf(name));
            const layerBase = Object.assign({}, base, MAP_REPLACED.indexOf(name) >= 0 ? { hud_nav_arrow: 1 } : {});
            this._at[name] = [rc.x, rc.y, rc.w, rc.h].join(',');
            /* faded out until shown */
            const a0 = this._fadeMs > 0 ? 0 : 1;
            this._fx[name] = { from: a0, to: a0, t0: 0, dur: 0, color: COLORS[WHITE] };
            if (r.font) {
                const font = fonts[r.font];
                if (!this._fontRefs[r.font]) this._fontRefs[r.font] = font.asset(cr, 'hud');
                const text = new this._text.Text(cr, font, this._fontRefs[r.font], Object.assign({}, layerBase,
                    rc, { align: r.align, maxGlyphs: name === 'navRoad' ? 40 : 24, color: [1, 1, 1, a0] }));
                this._layers[name] = { ref: text.ref, text: text };
            } else {
                const src = { navArrow: nav.NAV_FS, navLanes: nav.LANES_FS, navBar: nav.BAR_FS, navClaim: CLAIM_FS }[name];
                const ref = cr.effect(Object.assign({}, layerBase, rc, { fs: src }));
                this._layers[name] = { ref: ref };
                if (name !== 'navClaim') cr.uniform(ref, 'u_alpha', [a0]);
                if (name === 'navArrow') cr.uniform(ref, 'u_small', [0]);
                if (name === 'navLanes' || name === 'navBar') cr.uniform(ref, 'u_aspect', [rc.w / rc.h]);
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

    /* a look sent: a text's colour, an effect's u_alpha */
    _send(name, look) {
        const l = this._layers[name];
        if (!l || !this._cr) return;
        if (l.text) l.text.color(look);
        else this._cr.uniform(l.ref, 'u_alpha', look);
    }

    /* fades a layer to alpha `to` (and, a text, to its colour) from where it is now, over ms, in steps sent from
     * here every FADE_TICK_MS (an ease in and out) */
    _fadeTo(name, to, ms, fromLook) {
        const l = this._layers[name];
        const f = this._fx[name];
        if (!l || !l.ref || !f) return;
        const from = this._alphaNow(name);
        f.start = fromLook || this._look(name, from);
        f.from = from;
        f.to = to;
        f.t0 = this._now();
        f.dur = ms;
        f.end = this._look(name, to);
        if (!ms) {
            f.dur = 0;
            this._fading.delete(name);
            this._send(name, f.end);
            return;
        }
        this._send(name, f.start);
        this._fading.add(name);
        if (!this._fadeTimer) {
            this._fadeTimer = setInterval(() => this._fadeStep(), FADE_TICK_MS);
            if (this._fadeTimer.unref) this._fadeTimer.unref();
        }
    }

    _fadeStep() {
        const now = this._now();
        this._fading.forEach((name) => {
            const f = this._fx[name];
            if (!f || !this._layers[name]) {
                this._fading.delete(name);
                return;
            }
            const k = f.dur ? Math.max(0, Math.min(1, (now - f.t0) / f.dur)) : 1;
            const e = k < 0.5 ? 2 * k * k : 1 - 2 * (1 - k) * (1 - k);
            this._send(name, f.start.map((v, i) => v + (f.end[i] - v) * e));
            if (k >= 1) {
                f.dur = 0;
                this._fading.delete(name);
            }
        });
        if (!this._fading.size) this._stopFades();
    }

    _stopFades() {
        clearInterval(this._fadeTimer);
        this._fadeTimer = null;
        this._fading.clear();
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
        const fade = !instant && this._fadeMs > 0 && NO_FADE.indexOf(name) < 0;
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
        if (instant && this._shown[name] === true) {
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
        if (!l || !l.text || this._sent[key] === tone) return;
        this._sent[key] = tone;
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

    /* the route as it stands, drawn: strings, colours, uniforms, then which layers show */
    _draw() {
        this._dirty = false;
        if (!this._cr || !this._built) return;
        const want = {};
        this._drawNav(want);
        Object.keys(LAYOUT).forEach((n) => this._visible(n, !!want[n],
            !want[n] && NAV_PARTS.indexOf(n) >= 0 && this._navHardHide));
        if (!Object.keys(want).some((n) => want[n])) this._setState('waiting');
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
                x: MAP_LEFT, y: 100, w: 336, h: 148, fs: DEMO_FS });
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

    /* the route's next manoeuvre (the test's made up) */
    _drawNav(want) {
        const demo = this._test ? nav.demoFrame(this._now() - this._test.t0) : null;
        const canPreview = !!demo && !this._mapShown && !this._disconnected &&
            this._built.w === BASE_W && this._built.h === BASE_H;
        this._demoMap(demo, canPreview);
        const n = demo ? demo.nav : this._aside || !nav.canDraw(this._nav) ? null : this._nav;
        /* the lease, while live guidance shows (our arrow or the HUD map) */
        want.navClaim = !this._test && !this._aside && this._navClaim;
        const key = nav.manoeuvreKey(n);
        const changed = key !== this._navVisualKey;
        const had = !!this._navVisualKey;
        /* Shown whenever the lease is ours (it hides BMW's own arrow), however far the turn; without it (a route
         * waze-on-cluster stopped renewing) only near the turn. A quiet stretch (the phone's empty list) has no
         * manoeuvre to show. */
        const near = !!n && !(demo && demo.quiet) &&
            (!!this._test || this._navClaim || nav.guidanceNear(n, !changed && this._navNear));
        const mapGone = this._lastNavMap && !this._mapShown;
        this._lastNavMap = this._mapShown;
        this._navVisualKey = key;
        this._navNear = !!near;
        // Never fade an outdated turn into a different, distant instruction.
        this._navHardHide = !n || (!near && changed);
        if (!near) return;
        const split = (canPreview && demo.map) || (!this._test && !!this._splitAvailable && this._built.w === BASE_W &&
            this._built.h === BASE_H);
        const layoutChanged = split !== this._split;
        if (layoutChanged) {
            this._split = split;
            this._cr.textStyle(this._layers.navRoad.ref, { align: split ? 'center' : 'left' });
            NAV_PARTS.forEach((p) => {
                this._place(p);
                if (p !== 'navLanes') this._cr.set(this._layers[p].ref, { hud_nav_arrow: split ? 0 : 1 });
            });
        }
        const u = nav.arrowUniforms(n);
        Object.keys(u).forEach((k) => this._uniform('navArrow', k, u[k]));
        const dist = splitUnit(n.dist);
        this._string('navDist', nav.drawable(this._fonts.dist, dist.n));
        this._string('navUnit', nav.drawable(this._fonts.unit, dist.unit));
        this._place('navDist');
        this._place('navUnit');
        this._color('navUnit', ACCENT);
        this._place('navRoad');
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
        NAV_PARTS.forEach((p) => { want[p] = true; });
        want.navLanes = nav.hasLaneGuidance(n);
        want.navDist = !!dist.n;
        want.navUnit = !!dist.n && !!dist.unit;
        want.navRoad = !!nav.roadLabel(n);
        /* the bar under the road, from BAR_M out; not with the HUD map beside it */
        want.navBar = want.navRoad && fill !== null && !split;
        /* Replace the instruction immediately, then ease the new arrow and
         * labels in. No stale turn, no distance-tick flickering, no delay to
         * lane/safety information. The compositor owns map visibility. */
        if ((changed && had) || mapGone || layoutChanged) {
            MAP_REPLACED.forEach((name) => {
                if (!want[name] || !this._shown[name] || this._hide[name] || !this._fadeMs) return;
                this._fadeTo(name, 0.30, 0);
                this._fadeTo(name, 1, this._fadeMs);
            });
        }
    }
}

module.exports = { HudGuidance, checkedStatus, hudMapShown, stepAside, quietRoute, hudSize, LAYOUT, SPLIT, NAV_PARTS, TEST_MAX_MS,
    DEMO_FS, CLAIM_FS, STATUS_FILE, STATUS_MAX_AGE_MS, FADE_MS, FADE_TICK_MS, COLORS, MAP_REPLACED, MAP_LEFT, MAP_BOTTOM,
    READOUTS_TOP, splitUnit, ACCENT, SUB };
