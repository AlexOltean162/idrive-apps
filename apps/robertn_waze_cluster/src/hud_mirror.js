// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The blind spot from the exterior mirrors' warning lamps: the body
 * controller's (BDC, 0x40) read-only status D347 (AUSSENSPIEGEL_HC2), read
 * over the head unit's own diagnostic transport (TASU). On the iDrive 7 cars
 * looked at so far no unit offers the lane change warning's SOME/IP services
 * to the head unit (src/hud_signals.js still listens to them first), while
 * the mirrors' lamps are always there: this is the same light the driver
 * sees in the mirror.
 *
 * The request is fixed, `22 D3 47` from 0xF2 to 0x40; nothing else is ever
 * sent (no session, no security access, no actuator). A positive reply is
 * `62 D3 47 LL RR`: 00 off, 01 steady, 02-04 blinking; 0D (display fault)
 * and FF (invalid) count as off. As worked out by Raslin777's HUD Blindspot
 * (github.com/Raslin777/mgu-private-apps, MIT) and the transport as
 * cauliflowermossgrape/idrive7-apps kit/runtime/diag.js uses it (MIT).
 *
 * Reads run only while the car drives (the caller says so: a gear in, or the
 * engine running): a diagnostic request to a car that is parking keeps its
 * body controller awake. One read at a time, POLL_MS apart, a value counting
 * for SAMPLE_MS; three refusals in a row pause the reads for PAUSE_MS.
 *
 *   const m = new MirrorLamps({ build, log, onChange: (l, r) => ... });
 *   m.start(); m.setActive(driving); ... m.stop();
 *   m.state()  // { left, right, fresh, reason }
 */

const IFACE = 'com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu';
const INSTANCE = 'SystemFunctionsInternalTasuInst1';
const BDC = 0x40, TESTER = 0xf2;
const POLL_MS = 300;
const REPLY_MS = 4000;
const BACKOFF_MS = 2000;
const SAMPLE_MS = 3000;
const PAUSE_MS = 30000;
const REFUSALS = 3;
const REFUSAL_NRC = [0x11, 0x12, 0x31, 0x33, 0x7e, 0x7f];
const RETRY_MS = 10000, RETRY_MAX_MS = 120000;
const AVAILABLE_MS = 30000;

/* a reply's bytes, whatever the binding hands over (Buffer, array, { data }) */
function bytes(v) {
    if (v && v.data !== undefined && !Buffer.isBuffer(v) && !Array.isArray(v)) return bytes(v.data);
    if (Buffer.isBuffer(v) || Array.isArray(v) || v instanceof Uint8Array) return Array.prototype.slice.call(v, 0, 512);
    if (typeof v === 'string' && /^[0-9a-f\s]+$/i.test(v) && v.replace(/\s/g, '').length % 2 === 0) {
        return v.replace(/\s/g, '').match(/../g).map((h) => parseInt(h, 16));
    }
    return [];
}

/* one mirror's status byte: lit or not */
const lit = (b) => b >= 1 && b <= 4;

/* the UDS reply in a TASU frame (a 9-byte header, the answering unit in [6]) -> its bytes, or null: not the BDC's */
function udsOf(raw) {
    if (raw.length >= 12 && raw[6] === BDC) return raw.slice(9);
    /* a binding that hands over the UDS reply alone */
    if (raw.length >= 3 && (raw[0] === 0x62 || raw[0] === 0x7f) && (raw[1] === 0xd3 || raw[1] === 0x22)) return raw;
    return null;
}

/* a D347 reply -> { left, right } (lamps lit), or null when it is not one */
function decodeD347(r) {
    if (!r || r.length < 5 || r[0] !== 0x62 || r[1] !== 0xd3 || r[2] !== 0x47) return null;
    return { left: lit(r[3]), right: lit(r[4]), raw: [r[3], r[4]] };
}

class MirrorLamps {
    /* o.build(iface, instance) -> Promise of a typed proxy; o.log; o.now; o.onChange(left, right) */
    constructor(o) {
        this._build = o.build;
        this._log = o.log || { info() {}, warn() {} };
        this._now = o.now || Date.now;
        this._onChange = o.onChange || (() => {});
        this._p = null;
        this._stopped = true;
        this._active = false;
        this._pending = null;   /* { at, timer } the read waiting for its reply */
        this._nextAt = 0;
        this._refusals = 0;
        this._pausedUntil = 0;
        this._sample = null;    /* { left, right, at } */
        this._shown = { left: false, right: false };
        this._reason = 'not started';
        this._timer = null;
        this._retry = null;
        this._logged = 0;
    }

    state() {
        const s = this._sample;
        const fresh = !!s && this._now() - s.at <= SAMPLE_MS;
        return { left: fresh && s.left, right: fresh && s.right, fresh: fresh, reason: this._reason };
    }

    start() {
        if (!this._stopped) return;
        this._stopped = false;
        /* a connection still under way from before the last stop is not ours any more */
        this._gen = (this._gen || 0) + 1;
        this._connect(RETRY_MS);
        this._timer = setInterval(() => this._tick(), 100);
        if (this._timer.unref) this._timer.unref();
    }

    stop() {
        this._stopped = true;
        this._gen = (this._gen || 0) + 1;
        clearInterval(this._timer);
        clearTimeout(this._retry);
        if (this._pending) clearTimeout(this._pending.timer);
        this._pending = null;
        const p = this._p;
        this._p = null;
        if (p && typeof p.shutdown === 'function') Promise.resolve().then(() => p.shutdown()).catch(() => {});
        this._set(false, false);
    }

    /* reads only while the car drives */
    setActive(on) {
        on = !!on;
        if (on === this._active) return;
        this._active = on;
        if (!on) {
            this._sample = null;
            if (this._pending) clearTimeout(this._pending.timer);
            this._pending = null;
            this._set(false, false);
        }
    }

    _connect(retryMs) {
        if (this._stopped) return;
        const gen = this._gen;
        const gone = () => this._stopped || gen !== this._gen;
        let p = null;
        Promise.resolve()
            .then(() => this._build(IFACE, INSTANCE))
            .then((x) => { if (!x) throw new Error('no proxy'); p = x; return p.init(); })
            .then(() => (typeof p.waitUntilAvailable === 'function' ? p.waitUntilAvailable(AVAILABLE_MS) : null))
            .then(() => {
                if (gone()) { if (p.shutdown) p.shutdown(); return; }
                const on = (v) => { if (!gone()) this._receive(v); };
                if (p.sendTasuResponse && typeof p.sendTasuResponse.subscribe === 'function') return Promise.resolve(p.sendTasuResponse.subscribe(on)).then(() => p);
                if (typeof p.subscribe === 'function') return Promise.resolve(p.subscribe({ name: 'sendTasuResponse', onReceive: on })).then(() => p);
                throw new Error('no sendTasuResponse');
            })
            .then((x) => {
                if (!x) return;
                if (gone()) { if (typeof x.shutdown === 'function') Promise.resolve().then(() => x.shutdown()).catch(() => {}); return; }
                this._p = x;
                this._reason = 'ready';
                this._log.info('HUD readouts: blind spot from the mirror lamps (BDC D347) ready');
            })
            .catch((e) => {
                if (p && typeof p.shutdown === 'function') Promise.resolve().then(() => p.shutdown()).catch(() => {});
                if (gone()) return;
                this._reason = 'diagnostic link unavailable';
                this._log.info(`HUD readouts: mirror lamps unavailable (${e && e.message}); again in ${Math.round(retryMs / 1000)} s`);
                this._retry = setTimeout(() => this._connect(Math.min(retryMs * 2, RETRY_MAX_MS)), retryMs);
            });
    }

    _set(left, right) {
        if (left === this._shown.left && right === this._shown.right) return;
        this._shown = { left: left, right: right };
        this._onChange(left, right);
    }

    _tick() {
        if (this._stopped) return;
        const now = this._now();
        /* a value too old goes */
        if (this._sample && now - this._sample.at > SAMPLE_MS) {
            this._sample = null;
            this._set(false, false);
        }
        if (!this._active || !this._p || this._pending || now < this._nextAt || now < this._pausedUntil) return;
        this._read(now);
    }

    _call(params) {
        const p = this._p;
        const m = p.sendTasuRequest;
        if (typeof m === 'function') return m.call(p, params);
        if (m && typeof m.call === 'function' && m.call !== Function.prototype.call) return m.call(params);
        if (m && typeof m.invoke === 'function') return m.invoke(params);
        if (typeof p.callMethod === 'function') return p.callMethod('sendTasuRequest', params, 5000);
        return Promise.reject(new Error('no sendTasuRequest'));
    }

    _read(now) {
        const pending = { at: now, timer: null };
        this._pending = pending;
        pending.timer = setTimeout(() => this._done(pending, null, 'no answer'), REPLY_MS);
        let sent;
        try {
            sent = this._call({ sourceAddress: TESTER, targetAddress: BDC, serviceID: 0x22, subroutineID: 0,
                udsDataLength: 2, udsData: Buffer.from([0xd3, 0x47]), deadlockTime: 0 });
        } catch (e) {
            sent = Promise.reject(e);
        }
        Promise.resolve(sent).then((r) => {
            const v = r && typeof r === 'object' ? r.TasuErrorEnum : r;
            if (v !== undefined && v !== null && ['NO_ERROR', 'REQUEST_PENDING', '0', '1'].indexOf(String(v)) < 0) {
                this._done(pending, null, 'refused by TASU: ' + v);
            }
        }, (e) => this._done(pending, null, 'TASU: ' + (e && e.message)));
    }

    _receive(v) {
        if (this._stopped || !this._active || !this._pending) return;
        const code = v && v.errorCode;
        if (code !== undefined && code !== null && code !== 0 && code !== '0' && code !== 'NO_ERROR') return;
        const raw = bytes(v && v.udsResponse !== undefined ? v.udsResponse : v);
        const r = udsOf(raw);
        if (!r) return;
        const d = decodeD347(r);
        /* another app's reply to the BDC: not ours */
        if (!d && !(r[0] === 0x7f && r[1] === 0x22)) return;
        if (r[0] === 0x7f && r[2] === 0x78) {
            /* "response pending": the BDC asks for more time */
            if (this._pending) {
                clearTimeout(this._pending.timer);
                const p = this._pending;
                p.timer = setTimeout(() => this._done(p, null, 'no answer after response pending'), REPLY_MS);
            }
            return;
        }
        this._done(this._pending, r, d ? '' : 'refused, NRC ' + r[2]);
    }

    _done(pending, reply, why) {
        if (!pending || this._pending !== pending) return;
        clearTimeout(pending.timer);
        this._pending = null;
        if (this._stopped || !this._active) return;
        const now = this._now();
        const d = decodeD347(reply);
        if (d) {
            this._sample = { left: d.left, right: d.right, at: now };
            this._refusals = 0;
            this._reason = 'reading';
            this._nextAt = now + POLL_MS;
            if (this._logged < 4 || d.left || d.right) {
                if (this._logged < 12) this._log.info(`HUD readouts: D347 ${d.raw.map((b) => b.toString(16)).join(' ')}`);
                this._logged++;
            }
            this._set(this._active && d.left, this._active && d.right);
            return;
        }
        if (!pending) return;
        this._reason = why;
        this._nextAt = now + BACKOFF_MS;
        if (reply && reply[0] === 0x7f && REFUSAL_NRC.indexOf(reply[2]) >= 0 && ++this._refusals >= REFUSALS) {
            this._pausedUntil = now + PAUSE_MS;
            this._refusals = REFUSALS - 1;
            this._reason += '; paused 30 s';
        }
        if (this._logged < 12) {
            this._logged++;
            this._log.info(`HUD readouts: D347 ${why}`);
        }
    }
}

module.exports = { MirrorLamps, decodeD347, udsOf, bytes, IFACE, INSTANCE, POLL_MS, SAMPLE_MS };
