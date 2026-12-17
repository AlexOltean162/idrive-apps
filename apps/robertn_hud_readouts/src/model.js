// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * What the HUD readouts show (src/draw.js draws it, src/hud.js puts it on
 * the HUD), from the car's signals (src/signals.js). No I/O: the tests drive
 * it with times of their own.
 *
 * Time gap and closing speed use independent colours. The time gap does
 * not require the selector to report D, S or M.
 *
 * Around BMW's own speed, speed limit and cruise control, which BMW draws:
 *  - comfort (every drive mode but Sport): the gear beside BMW's speed, and
 *    the car ahead whenever the radar has one, cruise control on or off: its
 *    distance and how fast the gap closes, amber from CLOSE_AMBER_KMH and red
 *    from CLOSE_RED_KMH;
 *  - Sport: a rev band, the gear big, rpm, g-forces, oil and coolant, and the
 *    car ahead in one line;
 *  - amber blind-spot icons in either mode.
 * During guidance the comfort row leaves room for the map.
 *
 *   const m = new HudModel();
 *   m.update(car, now);   // after each change of the car's signals
 *   m.view(aside)         // -> the view below; aside: only the blind spot
 */

/* closing on the car ahead this fast (km/h): amber, red */
const CLOSE_AMBER_KMH = 5;
const CLOSE_RED_KMH = 15;
/* slower than this either way the gap counts as steady */
const STEADY_KMH = 2;
/* The gap's rate: a straight line fitted to the radar's samples of the last RATE_WINDOW_MS (the gap comes in
 * 5 or 10 cm steps: one sample to the next says little), shown once RATE_MIN_MS of them and RATE_MIN_N samples
 * are in, then smoothed over RATE_TAU_MS. A sample more than JUMP_M from the line's last counts as another car
 * (the rate starts again). Samples only: the car's other signals changing don't count as a steady gap. */
const RATE_WINDOW_MS = 1600;
const RATE_MIN_MS = 500;
const RATE_MIN_N = 3;
const RATE_TAU_MS = 450;
const JUMP_M = 4;
/* After this much silence the old slope is dropped. The radar still reporting the same car (src/signals.js
 * drops it after 3 s with no sample) means its gap has not changed: the rate then reads steady (0 km/h) until
 * new samples give a slope again, so a radar that only sends on change doesn't blank the column. */
const QUIET_MS = 1500;
/* The car ahead stays exactly as last shown this long after the radar lost it, so a dropout of a split second
 * doesn't flick the row to dashes and back. After that the row shows dashes (no car). */
const AHEAD_HOLD_MS = 2000;
/* Headway is distance / own speed, not time-to-collision; require recent real samples: the radar's within
 * HEADWAY_MAX_AGE_MS, the speed's within SPEED_MAX_AGE_MS (it may only be sent when it changes). Shown from
 * HEADWAY_MIN_KMH, up to HEADWAY_MAX_S (further: the distance is the big number). */
const HEADWAY_MAX_AGE_MS = 3000;   /* as long as src/signals.js keeps a silent car */
const SPEED_MAX_AGE_MS = 5000;
const HEADWAY_MIN_KMH = 10;
const HEADWAY_MAX_S = 9.9;
/* the time gap's tone: yellow under AMBER_S, red under RED_S (as idrive7-cluster-info warns) */
const AMBER_S = 1.5;
const RED_S = 1.0;
/* the rev band: full at REV_MAX rpm, red from REV_RED of it */
const REV_MAX = 7000;
const REV_RED = 0.86;
/* oil below this (°C) is cold (amber); oil or coolant from these, hot (red) */
const OIL_COLD_C = 70;
const OIL_HOT_C = 135;
const COOLANT_HOT_C = 115;
/* the g-force circle's edge, in g */
const G_EDGE = 1.2;

const TONE = { white: 0, amber: 1, red: 2, dim: 3, green: 4, yellow: 5 };
const isNum = (v) => typeof v === 'number' && isFinite(v);

/* Decide the band before rounding. Keep 0.99 and 1.49 from displaying
 * the next band's threshold with the previous band's colour. */
function gapDisplay(seconds) {
    if (!isNum(seconds)) return { headway: '', seconds: null, tone: TONE.white };
    const tone = seconds < RED_S ? TONE.red : seconds < AMBER_S ? TONE.yellow : TONE.green;
    if (Math.round(seconds * 10) / 10 > HEADWAY_MAX_S) return { headway: '', seconds: null, tone };
    const ceiling = tone === TONE.red ? RED_S - 0.1 : tone === TONE.yellow ? AMBER_S - 0.1 : HEADWAY_MAX_S;
    const value = Math.max(0.1, Math.min(ceiling, seconds));
    return { headway: value.toFixed(1) + ' s', seconds, tone };
}

function closingTone(close) {
    return close >= CLOSE_RED_KMH ? TONE.red : close >= CLOSE_AMBER_KMH ? TONE.amber : TONE.white;
}

class HudModel {
    constructor() {
        this.car = null;
        this._id = undefined;   /* the car ahead's id the samples are of */
        this._samples = [];     /* [{ t, m }] the gap's, newest last */
        this._gapAt = null;     /* the car's gapAt of the last sample taken */
        this._rate = null;      /* smoothed m/s, positive: the gap grows */
        this._rateAt = 0;
        this._last = null;      /* { m, at } the car ahead as last seen */
        this._shown = null;     /* the car ahead's view as last shown live, repeated through a short dropout */
        this._lost = false;     /* the radar said "no car" since the last sample */
        this._steady = false;   /* a quiet radar with the car still there: the rate reads 0 until a new slope */
        this._now = 0;
    }

    update(car, now) {
        this.car = car;
        this._now = now;
        const m = car && isNum(car.gapM) ? car.gapM : null;
        if (m === null) {
            /* Keep the car's samples through a dropout: if the same car comes back within the hold, its rate
             * goes on rather than starting again (a gap of QUIET_MS or more still starts it again). */
            this._steady = false;
            this._lost = true;
            return;
        }
        const wasLost = this._lost;
        this._lost = false;
        this._last = { m: m, at: now };
        const id = car.aheadId;
        /* a new sample only when the radar sent one (gapAt), not when another signal changed */
        const at = isNum(car.gapAt) ? car.gapAt : now;
        if (id !== this._id) {
            this._id = id;
            this._samples = [{ t: at, m: m }];
            this._gapAt = at;
            this._rate = null;
            this._steady = false;
            return;
        }
        if (at === this._gapAt) return;
        this._gapAt = at;
        const prev = this._samples[this._samples.length - 1];
        if (prev && (at < prev.t || at - prev.t >= QUIET_MS || (Math.abs(m - prev.m) > JUMP_M && at - prev.t < 1000))) {
            /* another car cut in, or the radar took another; or it was quiet: the gap held, a new slope to come */
            const quiet = !wasLost && at >= prev.t && at - prev.t >= QUIET_MS && Math.abs(m - prev.m) <= JUMP_M;
            this._samples = [{ t: at, m: m }];
            this._rate = null;
            this._steady = quiet;
            return;
        }
        this._samples.push({ t: at, m: m });
        while (this._samples.length > 2 && at - this._samples[0].t > RATE_WINDOW_MS) this._samples.shift();
        const fit = this._fit();
        if (fit === null) return;
        this._steady = false;
        const dt = Math.max(1, now - this._rateAt);
        const k = this._rate === null ? 1 : 1 - Math.exp(-dt / RATE_TAU_MS);
        this._rate = this._rate === null ? fit : this._rate + k * (fit - this._rate);
        this._rateAt = now;
    }

    /* the samples' slope in m/s (least squares), null until there are enough */
    _fit() {
        const s = this._samples;
        if (s.length < RATE_MIN_N || s[s.length - 1].t - s[0].t < RATE_MIN_MS) return null;
        const t0 = s[0].t;
        let st = 0, sm = 0, stt = 0, stm = 0;
        s.forEach((p) => { const t = (p.t - t0) / 1000; st += t; sm += p.m; stt += t * t; stm += t * p.m; });
        const n = s.length, den = n * stt - st * st;
        return den > 1e-9 ? (n * stm - st * sm) / den : null;
    }

    /* km/h the gap closes at (negative: it grows), null until known */
    closingKmh() {
        const age = this._now - this._gapAt;
        if (age < 0) return null;
        /* quiet, the car still reported: its gap has not changed */
        if (age >= QUIET_MS) return this._rate !== null || this._steady ? 0 : null;
        if (this._rate === null) return this._steady ? 0 : null;
        return -this._rate * 3.6;
    }

    /* The car ahead: its distance, how fast it closes and the tones. Kept AHEAD_HOLD_MS after the radar lost
     * it. dir: 1 closing, -1 pulling away, 0 steady, null not known yet (the closing speed's arrow). */
    ahead() {
        const c = this.car;
        let m = c && isNum(c.gapM) ? c.gapM : null;
        let held = false;
        if (m === null) {
            /* lost: the row stays as it was last shown for AHEAD_HOLD_MS, then goes (dashes) */
            if (!this._shown || !this._last || this._now - this._last.at > AHEAD_HOLD_MS ||
                (c && (c.stage === 'P' || c.stage === 'R'))) {
                this._shown = null;
                return null;
            }
            return Object.assign({}, this._shown, { held: true });
        }
        const fresh = (at, ms) => isNum(at) && this._now >= at && this._now - at <= ms;
        const reversing = c && (c.stage === 'R' || c.stage === 'P' || c.gear === -1);
        const seconds = !held && c && !reversing &&
            isNum(c.speedKmh) && c.speedKmh >= HEADWAY_MIN_KMH && c.speedKmh <= 400 &&
            fresh(c.speedAt, SPEED_MAX_AGE_MS) && fresh(c.gapAt, HEADWAY_MAX_AGE_MS) && m >= 0 ? m * 3.6 / c.speedKmh : null;
        /* The closing speed does not need the time gap: with the car's speed not known it still warns.
         * Under HEADWAY_MIN_KMH (a fresh speed says so) only the distance shows. */
        const crawling = c && isNum(c.speedKmh) && fresh(c.speedAt, SPEED_MAX_AGE_MS) && c.speedKmh < HEADWAY_MIN_KMH;
        const close = held || reversing || crawling ? null : this.closingKmh();
        /* tone: the gap and the car's; relTone: the closing speed's, dim while the gap grows */
        let rel = '';
        let dir = null;
        let relTone = TONE.dim;
        if (close !== null) {
            const n = Math.round(Math.abs(close));
            if (close >= STEADY_KMH) {
                dir = 1;
                rel = n + ' km/h';
                relTone = closingTone(close);
            } else if (close <= -STEADY_KMH) {
                dir = -1;
                rel = n + ' km/h';
            } else {
                dir = 0;
                rel = '0 km/h';
            }
        }
        const text = m < 10 ? m.toFixed(1).replace(/\.0$/, '') + ' m' : Math.round(m) + ' m';
        this._shown = Object.assign(gapDisplay(seconds), { m, text, rel, dir, relTone, held });
        return Object.assign({}, this._shown);
    }

    /* P/R/N, or the explicitly reported D/S/M transmission stage with engaged gear. */
    gear(sport) {
        const c = this.car;
        if (!c) return '';
        if (c.stage === 'P' || c.stage === 'R' || c.stage === 'N') return c.stage;
        if (c.gear === -1) return 'R';
        const g = Number.isInteger(c.gear) && c.gear > 0 && c.gear <= 10 ? String(c.gear) : '';
        const drivingProgramme = (s) => ['D', 'S', 'M'].indexOf(s) >= 0 ? s : null;
        const display = isNum(c.displayAt) && this._now >= c.displayAt && this._now - c.displayAt <= 2500 &&
            ['S', 'M'].indexOf(c.displayStage) >= 0 ? c.displayStage : null;
        // The cluster programme is authoritative when explicitly reported.
        const programme = drivingProgramme(c.clusterProgram) || drivingProgramme(c.gearboxProgram) ||
            display || drivingProgramme(c.stage);
        if (programme) return programme + g;
        /* a forward gear in and nothing saying S or M: drive (the selector often says nothing in D) */
        return g ? 'D' + g : '';
    }

    view(aside, now) {
        if (isNum(now)) this._now = now;
        const c = this.car || {};
        const sport = c.mode === 'sport';
        const blind = { left: !!c.blindLeft, right: !!c.blindRight };
        if (aside) return { mode: 'aside', blind: blind };
        const v = { mode: sport ? 'sport' : 'comfort', blind: blind, gear: this.gear(sport), ahead: this.ahead() };
        if (!sport) return v;
        const rpm = isNum(c.rpm) ? Math.max(0, c.rpm) : null;
        v.rpm = rpm === null ? '' : String(Math.round(rpm / 10) * 10);
        v.rev = rpm === null ? 0 : Math.min(1, rpm / REV_MAX);
        v.revRed = REV_RED;
        const temp = (label, t, cold, hot) => (isNum(t)
            ? { text: label + ' ' + Math.round(t) + '°', tone: t >= hot ? TONE.red : cold !== null && t < cold ? TONE.amber : TONE.white }
            : { text: '', tone: TONE.white });
        v.oil = temp('OIL', c.oilC, OIL_COLD_C, OIL_HOT_C);
        v.coolant = temp('H2O', c.coolantC, null, COOLANT_HOT_C);
        const gx = isNum(c.gLat) ? c.gLat : 0, gy = isNum(c.gLong) ? c.gLong : 0;
        const known = isNum(c.gLat) || isNum(c.gLong);
        v.g = { x: Math.max(-1, Math.min(1, gx / G_EDGE)), y: Math.max(-1, Math.min(1, gy / G_EDGE)),
            text: known ? Math.hypot(gx, gy).toFixed(2) + ' g' : '', known: known };
        return v;
    }
}

module.exports = { HudModel, TONE, gapDisplay, closingTone, CLOSE_AMBER_KMH, CLOSE_RED_KMH, STEADY_KMH, REV_MAX, REV_RED, RATE_MIN_MS, AHEAD_HOLD_MS,
    HEADWAY_MIN_KMH, HEADWAY_MAX_S, AMBER_S, RED_S };
