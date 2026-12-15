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
 * The HUD map's state and whether a route guides come from waze-on-cluster's
 * status file (world readable): while either, only the glow stays, so BMW's
 * own guidance and the junction map have the HUD (stepAside).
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

const STATUS_FILE = '/run/waze-on-cluster/status.json';
const STATUS_POLL_MS = 1000;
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
};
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

/* Do the readouts step aside? While the HUD map shows, and while a route guides (the phone's or BMW's own): the
 * HUD's slot is then BMW's guidance's (its arrow, lanes and exit symbols), which the stock HMI shows in the same
 * slot the readouts take, and the junction map's. */
function stepAside(st) {
    return hudMapShown(st) || !!(st && (st.guiding === 1 || st.bmw_route === 1));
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
        this._readStatus = o.readStatus || ((cb) => fs.readFile(STATUS_FILE, 'utf8', (err, s) => {
            let st = null;
            if (!err) {
                try { st = JSON.parse(s); } catch (e) { st = null; }
            }
            cb(st);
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
            const r = this._rect(name, LAYOUT[name]);
            const l = this._layers[name];
            const at = r.x + ',' + r.y;
            if (!l.ref || this._at[name] === at) return;
            this._at[name] = at;
            this._cr.set(l.ref, { x: r.x, y: r.y });
        });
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
            const aside = stepAside(st);
            if (aside !== this._aside) {
                this._aside = aside;
                this._mark(true);
            }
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
        const fonts = bakedFonts(this._text.Font);
        const base = { target: 'hud', klass: 'overlay', visible: 0 };
        Object.keys(LAYOUT).forEach((name) => {
            const r = LAYOUT[name];
            const rc = this._rect(name, r, r.font ? fonts[r.font].lineHeight : 0);
            this._at[name] = rc.x + ',' + rc.y;
            if (r.font) {
                const font = fonts[r.font];
                if (!this._fontRefs[r.font]) this._fontRefs[r.font] = font.asset(cr, 'hud');
                const text = new this._text.Text(cr, font, this._fontRefs[r.font], Object.assign({}, base,
                    rc, { align: r.align, maxGlyphs: 24, color: COLORS[TONE.white] }));
                this._layers[name] = { ref: text.ref, text: text };
            } else {
                const src = { car: CAR_FS, rev: REV_FS, g: G_FS, glowL: GLOW_FS, glowR: GLOW_FS }[name];
                const opts = Object.assign({}, base, rc, { fs: src });
                if (name === 'glowL' || name === 'glowR') opts.time = true;
                const ref = cr.effect(opts);
                this._layers[name] = { ref: ref };
                if (name === 'glowL' || name === 'glowR') cr.uniform(ref, 'u_side', [name === 'glowL' ? 0 : 1]);
                if (name === 'rev') cr.uniform(ref, 'u_red', [REV_RED]);
            }
        });
    }

    _visible(name, on) {
        const l = this._layers[name];
        if (!l || !l.ref || this._shown[name] === on) return;
        this._shown[name] = on;
        this._cr.set(l.ref, { visible: on ? 1 : 0 });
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

    _uniform(name, uniform, v) {
        const l = this._layers[name];
        const key = name + ':' + uniform;
        const s = v.map((x) => x.toFixed(3)).join(',');
        if (!l || this._sent[key] === s) return;
        this._sent[key] = s;
        this._cr.uniform(l.ref, uniform, v);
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
        want.glowL = v.blind.left;
        want.glowR = v.blind.right;
        Object.keys(LAYOUT).forEach((n) => this._visible(n, !!want[n]));
        const any = Object.keys(want).some((n) => want[n]);
        if (!any) this._setState('waiting');
    }
}

module.exports = { HudReadouts, hudMapShown, stepAside, hudSize, LAYOUT, SHOWS, TEST_MAX_MS, CAR_FS, REV_FS, G_FS, GLOW_FS, STATUS_FILE };
