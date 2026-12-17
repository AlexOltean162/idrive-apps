// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The readouts on the HUD: the gear, the car ahead (time gap, speed
 * difference, distance), Sport's gauges and the blind spot, each an image
 * layer of cluster-render's (src/cluster_render_client.js), drawn on the CPU
 * (src/draw.js) the way Redline draws its HUD: no shaders, so nothing of
 * this app's can keep the KOMBI's renderer busy.
 *
 * When it maps (as Redline and idrive_hud_widgets do): the HUD's layers go up
 * only with the ignition on (VehicleCondition 7, or 10 driving); during 8
 * (drive readiness starting) nothing new is made, as the cluster and HUD
 * restart then and a layer mapped into that counts against the app
 * (cluster-render's loss guard); at 5 or less, or 12 (switching off), every
 * layer goes. A car that says nothing of its condition gets the readouts
 * NO_CONDITION_MS after the start. A quarantine from cluster-render keeps
 * them off until the next ignition cycle; a layer refused is made again
 * RETRY_MS later.
 *
 * Sharing the HUD: this is a standing app (src/hud_claim.js, Redline's): it
 * says it is there and on in /dev/shm/mgu-hud/<id>.standing and gives way
 * (its layers go) while another app (Redline) holds the HUD. Sport's gauges
 * use the HUD's top, where robertn_waze_cluster's turn arrow and HUD map
 * are: while its status (/run/waze-on-cluster/status.json) says a route
 * guides or the HUD map shows, Sport shows the comfort row instead.
 *
 * The start check: the first time the readouts show in an ignition cycle (or after being switched on), with
 * the car standing, every element lights for CHECK_MS, both blind-spot icons and the car-ahead row included,
 * as the cluster lights its warning lamps at the start. It ends early if the car moves off.
 *
 * Animation is done here, not by the renderer (its clock did not run on the
 * cars tried): every TICK_MS a layer's opacity steps towards shown or gone
 * over FADE_MS (the blind spot's marker at once: a warning is not eased in). A picture is drawn again
 * only when what it shows changes, and only its changed rows are sent.
 *
 *   const hud = new Hud({ log, signals, render: () => new ClusterRender(id), id, layout, sport });
 *   hud.setEnabled(true);  hud.setLayout(layout);  hud.setSport(false);
 *   hud.setTest('comfort' | 'sport' | null);   // made-up values, for the layout page
 *   hud.state()   // { shown, reason } for the settings page
 */
const EventEmitter = require('events');
const fs = require('fs');
const { HudModel, TONE, gapDisplay, closingTone } = require('./model.js');
const { ELEMENTS, HUD_W, HUD_H, picture } = require('./draw.js');
const { changedRows, rowsOf } = require('./raster.js');
const layout = require('./layout.js');

const TICK_MS = 50;
const FADE_MS = 240;
const NO_CONDITION_MS = 30000;
const RETRY_MS = 5000;
const CLAIM_MS = 1000;
const STATUS_MS = 500;
const STATUS_FILE = '/run/waze-on-cluster/status.json';
/* a status older than this says nothing (its daemon gone) */
const STATUS_STALE_MS = 10000;
const TEST_MAX_MS = 5 * 60000;
/* opacity steps smaller than this are not sent */
const OPACITY_STEP = 0.04;
/* the start check: this long, only from a standstill (below CHECK_MAX_KMH, or no speed yet) */
const CHECK_MS = 2000;
const CHECK_MAX_KMH = 3;
const isNum = (v) => typeof v === 'number' && isFinite(v);

/* The car's condition -> 'show' (7, 10), 'hold' (8: keep what is up, make nothing), 'off' (parked, 12), or
 * 'unknown' (not said yet). */
function conditionGate(c) {
    if (c === null || c === undefined) return 'unknown';
    if (c === 7 || c === 10) return 'show';
    if (c === 8) return 'hold';
    return 'off';
}

/* "panel:1920x720,hud:800x480" -> { w, h } of the HUD, or the 800x480 the layout is drawn for */
function hudSize(targets) {
    const m = /(?:^|,)\s*hud:(\d+)x(\d+)/.exec(String(targets || ''));
    return m ? { w: Number(m[1]), h: Number(m[2]) } : { w: HUD_W, h: HUD_H };
}

/* Does robertn_waze_cluster's guidance or HUD map use the HUD's top? (its status file, and how old it is) */
function topBusy(st, ageMs) {
    if (!st || typeof st !== 'object' || !(ageMs >= -1000 && ageMs < STATUS_STALE_MS)) return false;
    const mapShown = st.hud === 1 && st.hud_state === 'showing' && !st.hud_standby;
    return mapShown || st.guiding === 1 || st.nav_live === 1 || st.bmw_route === 1;
}

function readStatusFile() {
    try {
        const at = fs.statSync(STATUS_FILE).mtimeMs;
        return { st: JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')), at: at };
    } catch (e) {
        return null;
    }
}

/* made-up values for the layout page: the gap closing and opening over 8 s, so every tone shows */
function testView(mode, now) {
    const phase = (now % 8000) / 8000;
    const s = 0.6 + 2.2 * (0.5 + 0.5 * Math.cos(phase * 2 * Math.PI));
    const kmh = 90;
    const m = s * kmh / 3.6;
    const closing = Math.sin(phase * 2 * Math.PI) * 12;
    const n = Math.round(Math.abs(closing));
    const dir = closing >= 2 ? 1 : closing <= -2 ? -1 : 0;
    const ahead = Object.assign(gapDisplay(s), { m, text: Math.round(m) + ' m',
        rel: n + ' km/h', dir, relTone: dir === 1 ? closingTone(closing) : TONE.dim, held: false });
    const v = { mode: mode, gear: mode === 'sport' ? 'S4' : 'D4', ahead: ahead,
        blind: { left: phase < 0.5, right: phase >= 0.5 } };
    if (mode === 'sport') {
        const rpm = 2500 + 4200 * (0.5 + 0.5 * Math.sin(phase * 4 * Math.PI));
        Object.assign(v, { rpm: String(Math.round(rpm / 10) * 10), rev: rpm / 7000, revRed: 0.86,
            oil: { text: 'OIL 104°', tone: TONE.white }, coolant: { text: 'H2O 92°', tone: TONE.white },
            g: { x: Math.sin(phase * 2 * Math.PI) * 0.6, y: Math.cos(phase * 2 * Math.PI) * 0.3, text: '0.42 g', known: true } });
    }
    return v;
}

/* the start check's view: the readouts as they are, with both blind-spot icons lit and the car-ahead row lit */
function checkView(v) {
    return Object.assign({}, v, { check: true, blind: { left: true, right: true } });
}

class Hud extends EventEmitter {
    /* o: log, signals (src/signals.js or alike: .car, 'change', start(), stop()), render () -> a ClusterRender,
     * id (the claim's), claim ({ others(id), standing(id, on) }; src/hud_claim.js HudClaim), readStatus (-> { st, at }
     * or null), now, layout (src/layout.js), sport (Sport's gauges in Sport), tick (false: the tests call _tick),
     * check (false: no start check) */
    constructor(o) {
        super();
        this._log = o.log || { info() {}, warn() {} };
        this._signals = o.signals;
        this._makeRender = o.render;
        this._id = o.id || 'robertn_hud_readouts';
        this._claim = o.claim || null;
        this._readStatus = o.readStatus || readStatusFile;
        this._now = o.now || Date.now;
        this._autoTick = o.tick !== false;
        this._layout = layout.normalize(o.layout);
        this._sport = o.sport !== false;
        this._model = new HudModel();
        this._enabled = false;
        this._cr = null;
        this._timer = null;
        this._startedAt = 0;
        this._layers = {};       /* element -> { ref, opacity, sent, key, img, retryAt } */
        this._retry = {};        /* element -> when it may be made again after a refusal */
        this._quarantine = '';
        this._paused = false;    /* the HUD target disabled (the driver turned the HUD off) */
        this._others = [];
        this._claimAt = -Infinity;
        this._statusAt = -Infinity;
        this._top = false;
        this._test = null;
        this._testUntil = 0;
        this._size = { w: HUD_W, h: HUD_H };
        this._reason = 'off';
        this._held = false;      /* layers are up (for the condition 8 hold) */
        this._checkOn = o.check !== false;
        this._checkDue = false;  /* the start check is still to come in this ignition cycle */
        this._checkUntil = 0;
        this._onChange = () => this._model.update(this._signals.car, this._now());
    }

    setEnabled(on) {
        on = !!on;
        if (on === this._enabled) return;
        this._enabled = on;
        if (this._claim) this._claim.standing(this._id, on);
        if (on) {
            this._startedAt = this._now();
            this._checkDue = true;
            this._signals.on('change', this._onChange);
            this._signals.start();
            if (this._autoTick) {
                this._timer = setInterval(() => this._tick(), TICK_MS);
                if (this._timer.unref) this._timer.unref();
            }
            this._log.info('HUD readouts: on');
        } else {
            clearInterval(this._timer);
            this._timer = null;
            this._signals.removeListener('change', this._onChange);
            this._signals.stop();
            this._dropAll();
            if (this._cr) this._cr.close();
            this._cr = null;
            this._quarantine = '';
            this._reason = 'off';
            this._log.info('HUD readouts: off');
            this.emit('state');
        }
    }

    setLayout(l) {
        this._layout = layout.normalize(l);
        Object.keys(this._layers).forEach((name) => {
            const L = this._layers[name];
            if (this._cr && L.ref) this._cr.set(L.ref, this._rect(name));
        });
    }

    setSport(on) { this._sport = !!on; }

    /* the layout page's test: made-up values in mode ('comfort' or 'sport') until null or TEST_MAX_MS */
    setTest(mode) {
        this._test = mode === 'comfort' || mode === 'sport' ? mode : null;
        this._testUntil = this._test ? this._now() + TEST_MAX_MS : 0;
    }

    state() { return { shown: this._reason === 'shown', reason: this._reason }; }

    /* the element's place on this HUD: its rect moved and sized as the driver set it, scaled to the HUD's size */
    _rect(name) {
        /* Place the pair from the right side, so the two are always level, lit together or alone. By default
         * they sit under the HUD map's height (src/draw.js); only a pair the driver moved up into the map's
         * corner is put back under it while the map or a route has the top. */
        const anchor = name === 'blindL' ? 'blindR' : name;
        const r = layout.place(anchor, ELEMENTS[anchor].rect, this._layout);
        if (anchor === 'blindR' && this._top && r.x + r.w > 352 && r.y < 252 && r.y + r.h > 100) {
            // The default lane strip ends at x 598. The readouts start at y 328.
            const scale = Math.min(1, (328 - 284) / r.h);
            r.w = Math.round(r.w * scale);
            r.h = Math.round(r.h * scale);
            r.x = Math.max(598, Math.min(r.x, 688 - r.w));
            r.y = 284;
        }
        if (name === 'blindL') r.x = HUD_W - r.x - r.w;
        const sx = this._size.w / HUD_W, sy = this._size.h / HUD_H;
        return { x: Math.round(r.x * sx), y: Math.round(r.y * sy), w: Math.max(1, Math.round(r.w * sx)), h: Math.max(1, Math.round(r.h * sy)) };
    }

    _connect() {
        if (this._cr) return;
        const cr = this._makeRender();
        this._cr = cr;
        cr.on('ready', () => {
            const size = hudSize(cr.targets);
            if (size.w !== this._size.w || size.h !== this._size.h) {
                this._size = size;
                this._log.info(`HUD readouts: HUD ${size.w}x${size.h}`);
                this.setLayout(this._layout);
            }
        });
        cr.on('quarantine', (reason) => {
            /* '' : the connection that told it is gone; a car that says when its ignition cycles lifts it then */
            if (!reason) {
                if (conditionGate(this._signals.car.condition) === 'unknown') this._quarantine = '';
                return;
            }
            this._quarantine = reason;
            this._log.warn(`HUD readouts: kept off the HUD until the next ignition cycle (${reason})`);
            this._dropAll();
        });
        cr.on('layer', (ref, state, reason) => {
            if (state !== 'error') return;
            const name = Object.keys(this._layers).find((n) => this._layers[n].ref === ref);
            if (!name) return;
            this._log.warn(`HUD readouts: ${name} refused by the renderer: ${reason || 'error'}`);
            this._drop(name);
            this._retry[name] = this._now() + RETRY_MS;
        });
        cr.on('target', (name, state, holder, reason, guideDisabled, disabled) => {
            if (cr !== this._cr || name !== 'hud') return;
            const paused = !!disabled || state === 'unavailable';
            if (paused !== this._paused) {
                this._paused = paused;
                this._log.info(`HUD readouts: the HUD ${paused ? 'is off' : 'is back'} (${state}${reason ? ', ' + reason : ''})`);
            }
        });
        cr.on('refused', (op, ref, reason) => {
            const name = Object.keys(this._layers).find((n) => this._layers[n].ref === ref);
            this._log.warn(`HUD readouts: ${op} ${name || ref} refused: ${reason}`);
            if (name && (op === 'layer' || op === 'image' || op === 'add')) {
                this._drop(name);
                this._retry[name] = this._now() + RETRY_MS;
            }
        });
        cr.connect();
    }

    /* why nothing shows, or 'shown' */
    _why(now) {
        if (!this._enabled) return 'off';
        if (this._quarantine) return 'quarantined';
        const gate = conditionGate(this._signals.car.condition);
        if (gate === 'off') return 'car off';
        if (gate === 'hold' && !this._held) return 'car starting';
        if (gate === 'unknown' && now - this._startedAt < NO_CONDITION_MS) return 'waiting for the car';
        if (this._others.length) return 'given way';
        if (this._paused) return 'HUD off';
        return 'shown';
    }

    _tick() {
        const now = this._now();
        const car = this._signals.car;
        /* a new ignition cycle lifts a quarantine */
        if (conditionGate(car.condition) === 'off') {
            this._quarantine = '';
            this._checkDue = true;
            this._checkUntil = 0;
        }
        if (this._claim && now - this._claimAt >= CLAIM_MS) {
            this._claimAt = now;
            const others = this._claim.others(this._id);
            if (others.join() !== this._others.join()) {
                this._log.info(others.length ? `HUD readouts: giving way to ${others.join(', ')}` : 'HUD readouts: the HUD is back');
            }
            this._others = others;
            this._claim.standing(this._id, true);
        }
        if (now - this._statusAt >= STATUS_MS) {
            this._statusAt = now;
            const s = this._readStatus();
            const busy = !!s && topBusy(s.st, now - s.at);
            if (busy !== this._top) {
                this._top = busy;
                ['blindL', 'blindR'].forEach((name) => {
                    const marker = this._layers[name];
                    if (marker && this._cr) this._cr.set(marker.ref, this._rect(name));
                });
            }
        }
        if (this._test && now > this._testUntil) this._test = null;
        const why = this._why(now);
        if (why !== this._reason) {
            this._log.info(`HUD readouts: ${why} (condition ${car.condition === null ? 'not known' : car.condition})`);
            this._reason = why;
            this.emit('state');
        }
        const show = why === 'shown';
        const moving = isNum(car.speedKmh) && car.speedKmh >= CHECK_MAX_KMH;
        if (show && this._checkDue) {
            this._checkDue = false;
            if (this._checkOn && !moving) {
                this._checkUntil = now + CHECK_MS;
                this._log.info('HUD readouts: start check');
            }
        }
        if (moving || !show) this._checkUntil = 0;
        /* An unavailable target can only report recovery while connected.
         * Reopen after ignition or re-enabling, but wait for the target before drawing. */
        if (show || why === 'HUD off') this._connect();
        else if (why === 'car off' && this._cr && !Object.keys(this._layers).length) {
            this._cr.close();
            this._cr = null;
        }
        let v;
        if (this._test) v = testView(this._test, now);
        else {
            v = this._model.view(false, now);
            if (v.mode === 'sport' && (!this._sport || this._top)) v.mode = 'comfort';
            if (now < this._checkUntil) v = checkView(v);
        }
        /* drive readiness starting: what is up stays, nothing new is made */
        const make = show && conditionGate(car.condition) !== 'hold';
        this._held = false;
        Object.keys(ELEMENTS).forEach((name) => this._step(name, v, show, make, now));
        this._held = Object.keys(this._layers).length > 0;
    }

    /* one element's layer: made, drawn, faded, dropped */
    _step(name, v, show, make, now) {
        const e = ELEMENTS[name];
        let L = this._layers[name];
        const key = e.shows.indexOf(v.mode) >= 0 ? e.key(v) : '';
        const want = show && !!this._cr && key !== '' && !(this._retry[name] > now);
        if (!L) {
            if (!want || !make) return;
            const r = this._rect(name);
            const ref = this._cr.image({ target: 'hud', klass: 'overlay', x: r.x, y: r.y, w: r.w, h: r.h,
                iw: e.rect.w, ih: e.rect.h, sampling: 'bilinear', opacity: 0, fps: 20 });
            if (!ref) {
                this._retry[name] = now + RETRY_MS;
                return;
            }
            L = this._layers[name] = { ref: ref, opacity: 0, sent: 0, key: null, img: null };
        }
        if (want && key !== L.key) {
            const img = picture(name, v);
            if (!L.img) this._cr.pixels(L.ref, null, img.data);
            else {
                const band = changedRows(img.data, L.img, img.w);
                if (band) this._cr.pixels(L.ref, [{ x: 0, y: band.y, w: img.w, h: band.h }], rowsOf(img.data, img.w, band.y, band.h));
            }
            L.img = img.data;
            L.key = key;
        }
        const step = name === 'blindL' || name === 'blindR' ? 1 : TICK_MS / FADE_MS;
        L.opacity = want ? Math.min(1, L.opacity + step) : Math.max(0, L.opacity - step);
        const shown = L.opacity;
        if (Math.abs(shown - L.sent) >= OPACITY_STEP || (shown !== L.sent && (shown === 0 || shown === 1))) {
            L.sent = shown;
            this._cr.set(L.ref, { opacity: Math.round(shown * 100) / 100 });
        }
        if (!want && L.opacity <= 0) this._drop(name);
    }

    _drop(name) {
        const L = this._layers[name];
        if (!L) return;
        if (this._cr) this._cr.drop(L.ref);
        delete this._layers[name];
    }

    _dropAll() {
        Object.keys(this._layers).forEach((name) => this._drop(name));
        this._held = false;
    }
}

module.exports = { Hud, conditionGate, hudSize, topBusy, testView, checkView, CHECK_MS, CHECK_MAX_KMH, TICK_MS, FADE_MS, NO_CONDITION_MS, RETRY_MS, STATUS_FILE };
