// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * What the HUD readouts show (src/hud_readouts.js draws it), from the car's
 * signals (src/hud_signals.js) and the HUD map's state. No I/O: the tests
 * drive it with times of their own.
 *
 * Around BMW's own speed, speed limit and cruise control, which BMW draws:
 *  - comfort (every drive mode but Sport): the gear beside BMW's speed, and
 *    the car ahead whenever the radar has one, cruise control on or off: its
 *    distance and how fast the gap closes, amber from CLOSE_AMBER_KMH and red
 *    from CLOSE_RED_KMH;
 *  - Sport: a rev band, the gear big, rpm, g-forces, oil and coolant, and the
 *    car ahead in one line;
 *  - the blind spot: a red glow on the side with a car there, in either.
 * While the HUD map shows (a junction) or a route guides (BMW's arrows have
 * the HUD), only the blind spot's glow stays.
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
/* the gap's rate: smoothed over about RATE_TAU_MS; a sample more than RATE_JUMP_KMH from the last counts as
 * another car (the rate starts again); none is shown until RATE_MIN_MS of samples */
const RATE_TAU_MS = 700;
const RATE_JUMP_KMH = 100;
const RATE_MIN_MS = 400;
/* the rev band: full at REV_MAX rpm, red from REV_RED of it */
const REV_MAX = 7000;
const REV_RED = 0.86;
/* oil below this (°C) is cold (amber); oil or coolant from these, hot (red) */
const OIL_COLD_C = 70;
const OIL_HOT_C = 135;
const COOLANT_HOT_C = 115;
/* the g-force circle's edge, in g */
const G_EDGE = 1.2;

const TONE = { white: 0, amber: 1, red: 2, dim: 3 };
const isNum = (v) => typeof v === 'number' && isFinite(v);

class HudModel {
    constructor() {
        this.car = null;
        this._gap = null;   /* { id, m, at } the last sample */
        this._rate = null;  /* smoothed m/s, positive: the gap grows */
        this._rateMs = 0;   /* how long the rate has had samples */
    }

    update(car, now) {
        this.car = car;
        const m = car && isNum(car.gapM) ? car.gapM : null;
        if (m === null) {
            this._gap = null;
            this._rate = null;
            this._rateMs = 0;
            return;
        }
        const id = car.aheadId;
        const last = this._gap;
        if (!last || last.id !== id) {
            this._gap = { id: id, m: m, at: now };
            this._rate = null;
            this._rateMs = 0;
            return;
        }
        const dt = now - last.at;
        if (dt <= 0) {
            this._gap = { id: id, m: m, at: last.at };
            return;
        }
        const rate = (m - last.m) / (dt / 1000);
        this._gap = { id: id, m: m, at: now };
        if (Math.abs(rate * 3.6) > RATE_JUMP_KMH) {
            /* another car cut in, or the radar took another */
            this._rate = null;
            this._rateMs = 0;
            return;
        }
        const k = this._rate === null ? 1 : 1 - Math.exp(-dt / RATE_TAU_MS);
        this._rate = this._rate === null ? rate : this._rate + k * (rate - this._rate);
        this._rateMs += dt;
    }

    /* km/h the gap closes at (negative: it grows), null until known */
    closingKmh() {
        return this._rate === null || this._rateMs < RATE_MIN_MS ? null : -this._rate * 3.6;
    }

    ahead() {
        const c = this.car;
        if (!c || !isNum(c.gapM)) return null;
        const close = this.closingKmh();
        /* tone: the gap and the car's; relTone: the closing speed's, dim while the gap grows */
        let rel = '';
        let tone = TONE.white;
        let relTone = TONE.white;
        if (close !== null) {
            const n = Math.round(Math.abs(close));
            if (close >= STEADY_KMH) {
                rel = '▲ ' + n + ' km/h';
                tone = close >= CLOSE_RED_KMH ? TONE.red : close >= CLOSE_AMBER_KMH ? TONE.amber : TONE.white;
                relTone = tone;
            } else if (close <= -STEADY_KMH) {
                rel = '▼ ' + n + ' km/h';
                relTone = TONE.dim;
            } else {
                rel = '=';
                relTone = TONE.dim;
            }
        }
        return { m: c.gapM, text: Math.round(c.gapM) + ' m', rel: rel, tone: tone, relTone: relTone };
    }

    /* the gear: P, R, N; D with its gear in comfort (D4), the gear alone in Sport */
    gear(sport) {
        const c = this.car;
        if (!c) return '';
        if (c.stage === 'P' || c.stage === 'R' || c.stage === 'N') return c.stage;
        if (c.gear === -1) return 'R';
        const g = isNum(c.gear) && c.gear > 0 ? String(c.gear) : '';
        if (sport) return g || (c.stage === 'D' ? 'D' : '');
        if (c.stage === 'D') return 'D' + g;
        return g;
    }

    view(aside) {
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
        v.coolant = temp('H₂O', c.coolantC, null, COOLANT_HOT_C);
        const gx = isNum(c.gLat) ? c.gLat : 0, gy = isNum(c.gLong) ? c.gLong : 0;
        const known = isNum(c.gLat) || isNum(c.gLong);
        v.g = { x: Math.max(-1, Math.min(1, gx / G_EDGE)), y: Math.max(-1, Math.min(1, gy / G_EDGE)),
            text: known ? Math.hypot(gx, gy).toFixed(2) + ' g' : '', known: known };
        return v;
    }
}

module.exports = { HudModel, TONE, CLOSE_AMBER_KMH, CLOSE_RED_KMH, STEADY_KMH, REV_MAX, REV_RED, RATE_MIN_MS };
