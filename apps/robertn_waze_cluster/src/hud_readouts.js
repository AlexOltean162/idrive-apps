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
const { normalize, place, fakeCar } = require('./hud_layout.js');
const nav = require('./hud_nav.js');

const STATUS_FILE = '/run/waze-on-cluster/status.json';
const STATUS_POLL_MS = 1000;
const STATUS_MAX_AGE_MS = 3500;
const UPDATE_MS = 100;
/* the test ends by itself after this long, should the page be left open */
const TEST_MAX_MS = 10 * 60 * 1000;
/* the layout is drawn for this size and scaled to the HUD the hello names */
const BASE_W = 800, BASE_H = 480;

const COLORS = {};
COLORS[TONE.white] = [1, 1, 1, 1];
COLORS[TONE.amber] = [1, 0.72, 0.1, 1];
COLORS[TONE.red] = [1, 0.22, 0.16, 1];
COLORS[TONE.dim] = [0.62, 0.62, 0.62, 1];

const PREC = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';
const BOX = 'float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; ' +
    'return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }\n';

/* the car ahead from behind, outlined: its body, cabin, lights and wheels */
const CAR_FS = PREC + 'varying vec2 v_uv;\nuniform vec4 u_color;\n' + BOX + `
void main() {
    vec2 p = vec2((v_uv.x - 0.5) * 1.4, v_uv.y - 0.5);
    float body = box(p - vec2(0.0, 0.12), vec2(0.62, 0.2), 0.08);
    float cabin = box(p - vec2(0.0, -0.18), vec2(0.42, 0.16), 0.1);
    float outline = abs(min(body, cabin)) - 0.035;
    float wheels = min(box(p - vec2(-0.45, 0.39), vec2(0.1, 0.08), 0.03), box(p - vec2(0.45, 0.39), vec2(0.1, 0.08), 0.03));
    float lights = min(box(p - vec2(-0.43, 0.06), vec2(0.1, 0.04), 0.02), box(p - vec2(0.43, 0.06), vec2(0.1, 0.04), 0.02));
    float d = min(outline, min(wheels, lights));
    gl_FragColor = vec4(u_color.rgb, u_color.a * (1.0 - smoothstep(0.0, 0.025, d)));
}`;

/* the rev band: an arc of segments, lit to u_rev, red from u_red */
const REV_FS = PREC + 'varying vec2 v_uv;\nuniform float u_rev;\nuniform float u_red;\n' + `
void main() {
    float c = 2.0 * v_uv.x - 1.0;
    float d = abs(v_uv.y - (0.3 + 0.45 * c * c));
    float band = 1.0 - smoothstep(0.11, 0.15, d);
    float n = 36.0;
    float seg = step(fract(v_uv.x * n), 0.78);
    float at = (floor(v_uv.x * n) + 0.5) / n;
    vec3 col = at >= u_red ? vec3(1.0, 0.18, 0.12) : vec3(1.0);
    float lit = at <= u_rev ? 1.0 : 0.16;
    gl_FragColor = vec4(col, band * seg * lit);
}`;

/* the g-force circle: rings at half and full scale, a cross, the dot at u_g (-1..1, y down) */
const G_FS = PREC + 'varying vec2 v_uv;\nuniform vec2 u_g;\n' + `
void main() {
    vec2 p = (v_uv - 0.5) * 2.0;
    float r = length(p);
    float outer = 1.0 - smoothstep(0.015, 0.035, abs(r - 0.92));
    float inner = 1.0 - smoothstep(0.01, 0.03, abs(r - 0.46));
    float xhair = (1.0 - smoothstep(0.008, 0.022, min(abs(p.x), abs(p.y)))) * step(r, 0.92);
    float grid = max(outer, max(inner * 0.6, xhair * 0.45));
    float spot = 1.0 - smoothstep(0.1, 0.14, length(p - u_g * 0.92));
    gl_FragColor = vec4(mix(vec3(0.78), vec3(1.0, 0.72, 0.1), spot), max(grid * 0.55, spot));
}`;

/* the blind spot: red, strongest at the HUD's outer edge (u_side 0 left, 1 right), pulsing */
const GLOW_FS = PREC + 'varying vec2 v_uv;\nuniform float u_time;\nuniform float u_side;\n' + `
void main() {
    float edge = u_side < 0.5 ? v_uv.x : 1.0 - v_uv.x;
    float ends = smoothstep(0.0, 0.14, v_uv.y) * smoothstep(1.0, 0.86, v_uv.y);
    float pulse = 0.62 + 0.38 * sin(u_time * 7.0);
    gl_FragColor = vec4(1.0, 0.12, 0.08, exp(-edge * 3.2) * ends * pulse);
}`;

/* Where each piece goes on the 800x480 HUD: x, y, w, h (a text's h its font's line) */
const LAYOUT = {
    /* comfort: the gear right of BMW's speed, the car ahead at the right */
    gear: { font: 'mid', x: 360, y: 300, w: 96, align: 'left' },
    car: { x: 616, y: 222, w: 64, h: 46 },
    gap: { font: 'mid', x: 470, y: 270, w: 210, align: 'right' },
    rel: { font: 'small', x: 440, y: 320, w: 240, align: 'right' },
    /* Sport: the rev band across the top, the gear big in the middle, g at the right, the rest below */
    rev: { x: 150, y: 100, w: 500, h: 48 },
    big: { font: 'big', x: 372, y: 166, w: 132, align: 'center' },
    rpm: { font: 'small', x: 372, y: 272, w: 132, align: 'center' },
    g: { x: 552, y: 166, w: 108, h: 108 },
    gText: { font: 'small', x: 520, y: 278, w: 160, align: 'center' },
    sportGap: { font: 'small', x: 372, y: 312, w: 308, align: 'right' },
    temps: { font: 'small', x: 372, y: 342, w: 308, align: 'right' },
    /* the blind spot, at the visible HUD's left and right edges */
    glowL: { x: 112, y: 100, w: 56, h: 280 },
    glowR: { x: 632, y: 100, w: 56, h: 280 },
    /* a route's next manoeuvre, above the comfort view; in Sport (sport:) small, where the rev band was */
    navArrow: { x: 360, y: 100, w: 80, h: 80, sport: { x: 360, y: 100, w: 48, h: 48 } },
    navDist: { font: 'mid', x: 452, y: 100, w: 228, align: 'left', sport: { x: 416, y: 101, w: 160 } },
    navRoad: { font: 'road', x: 452, y: 146, w: 228, align: 'left' },
    navBar: { x: 452, y: 182, w: 228, h: 8, sport: { x: 580, y: 120, w: 100, h: 8 } },
    navThen: { x: 452, y: 193, w: 28, h: 28 },
    navThenDist: { font: 'small', x: 486, y: 193, w: 130, align: 'left' },
    /* the lanes, a row left of the arrow, above BMW's column */
    navLanes: { x: 150, y: 100, w: 200, h: 48 },
};
/* the route's layers, and those of them Sport leaves out */
const NAV_PARTS = ['navArrow', 'navDist', 'navRoad', 'navBar', 'navThen', 'navThenDist', 'navLanes'];
const NAV_NOT_SPORT = ['navRoad', 'navThen', 'navThenDist'];
/* the pieces each view shows */
const SHOWS = {
    comfort: ['gear', 'car', 'gap', 'rel'],
    sport: ['rev', 'big', 'rpm', 'g', 'gText', 'sportGap', 'temps'],
    aside: [],
};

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
    });
    return fontsCache;
}

/* waze-on-cluster's status: is the HUD map on screen? */
function hudMapShown(st) {
    return !!(st && st.hud === 1 && st.hud_state === 'showing' && !st.hud_standby && !st.bmw_route);
}

/* Do the readouts step aside? While the HUD map shows: the slot is the junction map's. And while a route guides
 * that the status says nothing of (a waze-on-cluster before "nav"): BMW's guidance (its arrow, lanes and exit
 * symbols) shows in the same slot the readouts take, and there is nothing to draw in its place. */
function stepAside(st) {
    const n = nav.navOf(st);
    return hudMapShown(st) || !!(st && (st.guiding === 1 || st.bmw_route === 1 || st.nav_live === 1) &&
        (!n || n.kind === 'other'));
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
            const age = Date.now() - stat.mtime.getTime();
            fs.readFile(STATUS_FILE, 'utf8', (readErr, s) => {
                let st = null;
                if (!readErr) {
                    try { st = JSON.parse(s); } catch (e) { st = null; }
                }
                // A stale live route must yield to factory guidance.
                if (st && st.nav_live === 1 && (age < -1000 || age > STATUS_MAX_AGE_MS))
                    return cb({ guiding: 1, nav_live: 0 });
                cb(st);
            });
        }));
        this._now = o.now || Date.now;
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
        this._navClaim = false;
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
                test.model.update(fakeCar(this._now() - test.t0, test.view), this._now());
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
        if (!this._cr || !this._built) return;
        Object.keys(this._layers).forEach((name) => {
            this._place(name);
        });
    }

    /* the layout of a layer in the view shown (a nav layer's own in Sport) */
    _layoutOf(name) {
        const r = LAYOUT[name];
        return this._mode === 'sport' && r.sport ? Object.assign({}, r, r.sport) : r;
    }

    /* a layer moved and sized where it goes now, if it is not there yet */
    _place(name) {
        const l = this._layers[name];
        if (!l || !l.ref) return;
        const r = this._layoutOf(name);
        const rc = this._rect(name, r, r.font ? this._fonts[r.font].lineHeight : 0);
        const at = [rc.x, rc.y, rc.w, rc.h].join(',');
        if (this._at[name] === at) return;
        const was = (this._at[name] || '').split(',');
        this._at[name] = at;
        const o = { x: rc.x, y: rc.y };
        if (String(rc.w) !== was[2] || String(rc.h) !== was[3]) Object.assign(o, { w: rc.w, h: rc.h });
        this._cr.set(l.ref, o);
    }

    /* a layer's rect on the HUD built for: its layout, moved, scaled (a text's h its font's line) */
    _rect(name, r, h) {
        const size = this._built;
        const sx = size.w / BASE_W, sy = size.h / BASE_H;
        const at = place(name, r, this._offsets);
        const rect = { x: Math.round(at.x * sx), y: Math.round(at.y * sy),
            w: Math.max(1, Math.round(r.w * sx)), h: Math.max(1, Math.round((h || r.h) * sy)) };
        return rect;
    }

    _start() {
        this._signals.on('change', this._onChange);
        this._signals.start();
        this._cr = this._makeRender();
        this._cr.on('ready', () => this._ready());
        this._cr.on('refused', (op, ref, reason) => this._log.info(`HUD readouts: ${op} refused: ${reason}`));
        this._cr.on('layer', (ref, state) => {
            if (state === 'shown') this._setState('showing');
        });
        this._cr.connect();
        this._setState('connecting');
        const poll = () => this._readStatus((st) => {
            if (!this._cr) return;
            const aside = stepAside(st);
            const n = nav.navOf(st);
            const key = n ? JSON.stringify(n) : '';
            const claim = !!(st && st.nav_live === 1 && n && n.kind !== 'other' && !aside);
            const changed = aside !== this._aside || key !== this._navKey || claim !== this._navClaim;
            this._aside = aside;
            this._nav = n;
            this._navKey = key;
            this._navClaim = claim;
            this._claimRenew = claim;
            if (changed || claim) this._mark(true);
        });
        poll();
        this._poll = setInterval(poll, STATUS_POLL_MS);
        this._timer = setInterval(() => { if (this._dirty) this._draw(); }, UPDATE_MS);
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
        this._aside = false;
        this._navClaim = this._claimSent = this._claimRenew = false;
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
        const fonts = this._fonts = bakedFonts(this._text.Font);
        const base = { target: 'hud', klass: 'overlay', visible: 0 };
        Object.keys(LAYOUT).forEach((name) => {
            const r = LAYOUT[name];
            const lr = this._layoutOf(name);
            const rc = this._rect(name, lr, r.font ? fonts[r.font].lineHeight : 0);
            this._at[name] = [rc.x, rc.y, rc.w, rc.h].join(',');
            if (r.font) {
                const font = fonts[r.font];
                if (!this._fontRefs[r.font]) this._fontRefs[r.font] = font.asset(cr, 'hud');
                const text = new this._text.Text(cr, font, this._fontRefs[r.font], Object.assign({}, base,
                    rc, { align: r.align, maxGlyphs: name === 'navRoad' ? 40 : 24, color: COLORS[TONE.white] }));
                this._layers[name] = { ref: text.ref, text: text };
            } else {
                const src = { car: CAR_FS, rev: REV_FS, g: G_FS, glowL: GLOW_FS, glowR: GLOW_FS,
                    navArrow: nav.NAV_FS, navThen: nav.NAV_FS, navBar: nav.BAR_FS, navLanes: nav.LANES_FS }[name];
                const opts = Object.assign({}, base, rc, { fs: src });
                if (name === 'glowL' || name === 'glowR' || name === 'navArrow') opts.time = true;
                const ref = cr.effect(opts);
                this._layers[name] = { ref: ref };
                if (name === 'navArrow' || name === 'navThen') cr.uniform(ref, 'u_small', [name === 'navThen' ? 1 : 0]);
                if (name === 'navLanes') cr.uniform(ref, 'u_aspect', [rc.w / rc.h]);
                if (name === 'glowL' || name === 'glowR') cr.uniform(ref, 'u_side', [name === 'glowL' ? 0 : 1]);
                if (name === 'rev') cr.uniform(ref, 'u_red', [REV_RED]);
            }
        });
    }

    _visible(name, on) {
        const l = this._layers[name];
        const arrow = name === 'navArrow';
        const claim = arrow && on && !this._test && this._navClaim;
        const renew = arrow && (claim !== this._claimSent || (claim && this._claimRenew));
        if (!l || !l.ref || (this._shown[name] === on && !renew)) return;
        this._shown[name] = on;
        const opts = { visible: on ? 1 : 0 };
        if (arrow) {
            opts.hud_nav_claim = claim ? 1 : 0;
            this._claimSent = claim;
            this._claimRenew = false;
        }
        this._cr.set(l.ref, opts);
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
        if (l.text) l.text.color(COLORS[tone]);
        else this._cr.uniform(l.ref, 'u_color', COLORS[tone]);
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
        const v = this._test ? this._test.model.view(false) : this._model.view(this._aside);
        const want = {};
        SHOWS[v.mode].forEach((n) => { want[n] = true; });
        const a = v.ahead;
        if (v.mode === 'comfort') {
            this._string('gear', v.gear);
            if (!v.gear) want.gear = false;
            if (a) {
                this._string('gap', a.text);
                this._color('gap', a.tone);
                this._color('car', a.tone);
                this._string('rel', a.rel);
                this._color('rel', a.relTone);
                if (!a.rel) want.rel = false;
            } else {
                want.car = want.gap = want.rel = false;
            }
        } else if (v.mode === 'sport') {
            this._uniform('rev', 'u_rev', [v.rev]);
            this._string('big', v.gear);
            this._string('rpm', v.rpm ? v.rpm + ' rpm' : '');
            this._uniform('g', 'u_g', [v.g.x, v.g.y]);
            this._string('gText', v.g.text);
            this._string('sportGap', a ? a.text + (a.rel ? '  ' + a.rel : '') : '');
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
        this._drawNav(v, want);
        want.glowL = v.blind.left;
        want.glowR = v.blind.right;
        Object.keys(LAYOUT).forEach((n) => this._visible(n, !!want[n]));
        const any = Object.keys(want).some((n) => want[n]);
        if (!any) this._setState('waiting');
    }

    /* the route's next manoeuvre, in the view v shows (the test's made up) */
    _drawNav(v, want) {
        const n = this._test ? nav.fakeNav(this._now() - this._test.t0) : v.mode === 'aside' ? null : this._nav;
        if (!n || (v.mode !== 'comfort' && v.mode !== 'sport')) return;
        if (v.mode !== this._mode) {
            this._mode = v.mode;
            NAV_PARTS.forEach((p) => this._place(p));
        }
        const sport = v.mode === 'sport';
        const u = nav.arrowUniforms(n);
        Object.keys(u).forEach((k) => this._uniform('navArrow', k, u[k]));
        this._string('navDist', nav.drawable(this._fonts.mid, n.dist));
        this._string('navRoad', nav.fit(this._fonts.road, n.road, LAYOUT.navRoad.w));
        const fill = nav.barFill(n.dist);
        if (fill !== null) this._uniform('navBar', 'u_fill', [fill]);
        const then = nav.thenNav(n);
        if (then) {
            const tu = nav.arrowUniforms(then);
            Object.keys(tu).forEach((k) => this._uniform('navThen', k, tu[k]));
            this._string('navThenDist', nav.drawable(this._fonts.small, n.thenDist));
        }
        if (n.lanes.length) {
            const lu = nav.laneUniforms(n.lanes);
            this._uniform('navLanes', 'u_ang', lu.u_ang, { type: 'vec4' });
            this._uniform('navLanes', 'u_meta', lu.u_meta, { type: 'vec4' });
            this._uniform('navLanes', 'u_n', lu.u_n);
        }
        NAV_PARTS.forEach((p) => { want[p] = !(sport && NAV_NOT_SPORT.indexOf(p) >= 0); });
        want.navLanes = n.lanes.length > 0;
        want.navDist = want.navDist && !!n.dist;
        want.navRoad = want.navRoad && !!n.road;
        want.navBar = fill !== null;
        want.navThen = want.navThen && !!then;
        want.navThenDist = want.navThenDist && !!then && !!n.thenDist;
        /* in Sport the guidance has the rev band's place */
        if (sport) want.rev = false;
    }
}

module.exports = { HudReadouts, hudMapShown, stepAside, hudSize, LAYOUT, SHOWS, NAV_PARTS, NAV_NOT_SPORT, TEST_MAX_MS, CAR_FS, REV_FS, G_FS, GLOW_FS, STATUS_FILE };
