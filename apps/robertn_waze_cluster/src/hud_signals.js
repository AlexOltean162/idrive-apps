// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The car's signals the HUD readouts show (src/hud_readouts.js), over
 * SOME/IP typed proxies (oap-sdk someipBuilders), each interface in
 * package/manifest.json with "*": a head unit without one installs the app
 * without it (mgu-store's deploy takes it out), and its readout stays empty.
 *
 * Scaling, enums and field names are those other iDrive 7 apps read on cars
 * (cauliflowermossgrape/idrive7-apps kit/runtime/car.js, james10424/
 * idrive7-custom shared/car, MIT); the blind-spot warning's are from apps not
 * yet seen working on a car (Raslin777/mgu-private-apps HUD-Blindspot,
 * eroobeeroo/idrive7-cluster-info dap.js): its decoder takes names or wire
 * numbers and counts anything but "no warning" as a car there.
 *
 *   const s = new HudSignals({ build: someipBuilders.buildTypedProxy, log });
 *   s.on('change', (car) => ...);   // car: the latest values (below), each null until known
 *   s.start(); ... s.stop();
 *
 * car = { rpm, oilC, coolantC, gLong, gLat, stage ('P'|'R'|'N'|'D'), gear (1-10),
 *         mode ('sport'|'comfort'|'eco'), gapM (metres to the car ahead, null: none),
 *         aheadId (the car ahead's object id, changes with another car), gapAt (ms),
 *         blindLeft, blindRight (booleans), blindAt (ms of the last warning sample) }
 */
const EventEmitter = require('events');

const G = 9.80665;
const SCALE = {
    rpm: { factor: 0.25, offset: 0, invalid: 65535 },
    accel: { factor: 0.002, offset: -65, invalid: 65535 },
    temp: { factor: 1, offset: -48, invalid: 255 },
};
/* DataFrontVehicle: 4093..4095 "no object / not available"; its object id 253..255 "no object" */
const AHEAD_NONE_MIN = 4093;
const AHEAD_ID_NONE_MIN = 253;
/* GapVehicleDrivingAhead's gap: 253 and up, nothing measured */
const GAP2_NONE_MIN = 253;
/* metres a count: DataFrontVehicle's gap, GapVehicleDrivingAhead's (as idrive7-custom calibrated them on a G20) */
const GAP_FRONT_M = 0.05;
const GAP2_M = 0.1;
/* an event-only warning (the assisted driving view's) counts this long */
const BLIND_EVENT_MS = 2000;
/* a proxy that failed to set up is tried again after this, doubling up to RETRY_MAX_MS */
const RETRY_MS = 5000;
const RETRY_MAX_MS = 120000;
/* how long a proxy's service is waited for before it is set up again */
const AVAILABLE_MS = 30000;
/* the first RAW_LOGS different messages of these go to the log as they came, to check their scaling on a car */
const RAW_LOGGED = ['DataFrontVehicle', 'GapVehicleDrivingAhead', 'lateralCollisionAvoidanceQualifiers',
    'assistedDrivingViewLcaInput', 'statusFESVehicleDynamicSwitchHMI', 'statusGearboxDrive', 'DataPowerTrain2'];
const RAW_LOGS = 8;

const isNum = (v) => typeof v === 'number' && isFinite(v);

function scaled(kind, raw) {
    const c = SCALE[kind];
    if (!isNum(raw) || raw === c.invalid) return null;
    return raw * c.factor + c.offset;
}

/* statusActualGearDrive: names (G1 .. G10, R, N_OR_P) or wire numbers (G1 = 3 ... G10 = 12, R = 1, N_OR_P = 2) */
function gearOf(x) {
    if (isNum(x)) return x >= 3 && x <= 12 ? x - 2 : x === 1 ? -1 : x === 2 ? 0 : null;
    const m = /^G(\d+)$/.exec(String(x));
    if (m) return Number(m[1]);
    return x === 'R' ? -1 : x === 'N_OR_P' ? 0 : null;
}

/* statusActualStageDrive: names or wire numbers (P = 1, R = 2, N = 3, D = 4) */
const STAGES = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
const stageOf = (x) => STAGES[x] || null;

/* DataPowerTrain2.statusGearSelectionDrive (N = 1, R = 2, P = 3, NP = 4, _1 = 5 ... _9 = 13) -> { stage, gear } */
function selectionOf(x) {
    const n = isNum(x) ? x : { N: 1, R: 2, P: 3, NP: 4 }[x] || (/^_\d$/.test(String(x)) ? 4 + Number(String(x).slice(1)) : undefined);
    if (n === 1) return { stage: 'N', gear: 0 };
    if (n === 2) return { stage: 'R', gear: -1 };
    if (n === 3) return { stage: 'P', gear: 0 };
    if (n === 4) return { stage: null, gear: 0 };
    if (n >= 5 && n <= 13) return { stage: 'D', gear: n - 4 };
    return null;
}

/* FES actualValueModeDrivingExperience: 1-3 Sport (and Sport+), 4-6 and 10 Comfort, 7-9 Eco Pro; or its name */
function driveModeOf(raw) {
    let mode = raw;
    if (typeof mode === 'string' && /^\d+$/.test(mode.trim())) mode = Number(mode.trim());
    if (isNum(mode)) {
        if (mode >= 1 && mode <= 3) return 'sport';
        if (mode >= 7 && mode <= 9) return 'eco';
        if ((mode >= 4 && mode <= 6) || mode === 10) return 'comfort';
        return null;
    }
    if (typeof mode !== 'string') return null;
    const name = mode.trim().toUpperCase();
    if (name.indexOf('SPORT') === 0) return 'sport';
    if (name.indexOf('ECO') === 0) return 'eco';
    if (name.indexOf('COMFORT') === 0 || name.indexOf('ADAPTIVE') === 0) return 'comfort';
    return null;
}

/* a lane change warning side: a number above 0, or a name with WARNING that is not NO_... */
function warnOn(v) {
    if (isNum(v)) return v > 0;
    return typeof v === 'string' && /WARNING/.test(v) && !/^NO_/.test(v);
}

/* the lane change warning's struct, as the field or the view's event carries it -> { left, right } or null */
function laneChangeOf(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const data = msg.lateralCollisionAvoidanceQualifiers || msg.assistedDrivingViewLcaInput || msg;
    const sides = data.statusLaneChangeWarning;
    if (!sides || typeof sides !== 'object') return null;
    return { left: warnOn(sides.statusLaneChangeWarningLeft), right: warnOn(sides.statusLaneChangeWarningRight) };
}

/* DataFrontVehicle -> { id, gapM } (id null: no car ahead) */
function frontVehicleOf(msg) {
    if (!msg) return null;
    const id = msg.frontVehicleObjectID;
    if (!isNum(id) || id >= AHEAD_ID_NONE_MIN) return { id: null, gapM: null };
    const gap = msg.frontVehicleGapX;
    return { id: id, gapM: isNum(gap) && gap < AHEAD_NONE_MIN ? gap * GAP_FRONT_M : null };
}

/* GapVehicleDrivingAhead -> metres, null when nothing is measured */
function gapAheadOf(msg) {
    const gap = msg && msg.gapVehicleDrivingAhead;
    return isNum(gap) && gap < GAP2_NONE_MIN ? gap * GAP2_M : null;
}

class HudSignals extends EventEmitter {
    /* o.build(iface, instance) -> Promise of a typed proxy; o.log; o.now */
    constructor(o) {
        super();
        this._build = o.build;
        this._log = o.log || { info() {}, warn() {} };
        this._now = o.now || Date.now;
        this.car = { rpm: null, oilC: null, coolantC: null, gLong: null, gLat: null, stage: null, gear: null,
            mode: null, gapM: null, aheadId: null, gapAt: 0, blindLeft: false, blindRight: false, blindAt: 0 };
        this._front = null;     /* DataFrontVehicle's, while it has a car */
        this._blindField = false;   /* the field (state) has given a warning; the event's expire */
        this._proxies = [];
        this._timers = [];
        this._stopped = true;
        this._expire = null;
        this._raw = {};     /* member -> the messages logged */
    }

    _logRaw(member, v) {
        if (RAW_LOGGED.indexOf(member) < 0) return;
        const seen = this._raw[member] || (this._raw[member] = []);
        if (seen.length >= RAW_LOGS) return;
        let text;
        try { text = JSON.stringify(v); } catch (e) { return; }
        if (seen.indexOf(text) >= 0) return;
        seen.push(text);
        this._log.info(`HUD readouts: ${member} ${text && text.length > 300 ? text.slice(0, 300) + '…' : text}`);
    }

    /* [iface, instance, { member: handler }] */
    watches() {
        const set = (k, v) => { if (v !== null && v !== undefined) this.car[k] = v; };
        return [
            ['de.bmw.infotainment.vehicle.CDS', '1', {
                statusEngineSpeed2: (v) => set('rpm', scaled('rpm', v && v.actualValueRPMEngineCrankshaft)),
                statusEngineTemperature: (v) => {
                    set('coolantC', scaled('temp', v && v.temperatureEngineDrive));
                    set('oilC', scaled('temp', v && v.temperatureEngineOilDrive));
                },
            }],
            ['de.bmw.infotainment.vehicle.CDS2', '1', {
                statusLongitudinalAccelerationMassCenter: (v) => {
                    const a = scaled('accel', v && v.longitudinalAccelerationCentreOfGravity);
                    set('gLong', a === null ? null : a / G);
                },
                statusLateralAccelerationMassCenter: (v) => {
                    const a = scaled('accel', v && v.lateralAccelerationCentreOfGravity);
                    set('gLat', a === null ? null : a / G);
                },
            }],
            ['de.bmw.infrastructure.VehicleInformation', '1', {
                statusGearboxDrive: (v) => {
                    set('stage', stageOf(v && v.statusActualStageDrive));
                    set('gear', gearOf(v && v.statusActualGearDrive));
                },
                DataPowerTrain2: (v) => {
                    const sel = selectionOf(v && v.statusGearSelectionDrive);
                    if (sel) { set('stage', sel.stage); set('gear', sel.gear); }
                },
            }],
            ['de.bmw.infotainment.drivingexcitement.FES', '1', {
                statusFESVehicleDynamicSwitchHMI: (v) => set('mode', driveModeOf(v && v.actualValueModeDrivingExperience)),
            }],
            ['de.bmw.dass.GapVehicleAhead', '1', {
                DataFrontVehicle: (v) => {
                    const f = frontVehicleOf(v);
                    if (!f) return;
                    this._front = f.id === null ? null : f;
                    if (this._front) this._ahead(f.id, f.gapM);
                    else this._ahead(null, null);
                },
                GapVehicleDrivingAhead: (v) => {
                    /* DataFrontVehicle's gap first, while it has one */
                    if (this._front && this._front.gapM !== null) return;
                    const m = gapAheadOf(v);
                    this._ahead(m === null ? null : (this.car.aheadId === null ? 0 : this.car.aheadId), m);
                },
            }],
            ['de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance', '1', {
                lateralCollisionAvoidanceQualifiers: (v) => this._blind(laneChangeOf(v), true),
            }],
            ['de.bmw.dass.driverassistanceapplications.AssistedDrivingViewLateralCollisionAvoidance', '1', {
                assistedDrivingViewLcaInput: (v) => this._blind(laneChangeOf(v), false),
            }],
        ];
    }

    _ahead(id, gapM) {
        this.car.aheadId = gapM === null ? null : id;
        this.car.gapM = gapM;
        this.car.gapAt = this._now();
    }

    _blind(lc, field) {
        if (!lc) return;
        /* the field is state: once it has spoken, the event's samples are second */
        if (!field && this._blindField) return;
        if (field) this._blindField = true;
        this.car.blindLeft = lc.left;
        this.car.blindRight = lc.right;
        this.car.blindAt = field ? Infinity : this._now();
    }

    start() {
        if (!this._stopped) return;
        this._stopped = false;
        this.watches().forEach((w) => this._watch(w[0], w[1], w[2], RETRY_MS));
        /* an event's warning goes when its samples stop */
        this._expire = setInterval(() => {
            const c = this.car;
            if ((c.blindLeft || c.blindRight) && c.blindAt !== Infinity && this._now() - c.blindAt > BLIND_EVENT_MS) {
                c.blindLeft = false;
                c.blindRight = false;
                this.emit('change', c);
            }
        }, 500);
    }

    stop() {
        this._stopped = true;
        clearInterval(this._expire);
        this._timers.forEach(clearTimeout);
        this._timers = [];
        this._proxies.forEach((p) => { try { if (p.shutdown) p.shutdown(); } catch (e) { /* gone */ } });
        this._proxies = [];
    }

    _watch(iface, instance, handlers, retryMs) {
        if (this._stopped) return;
        const short = iface.split('.').pop();
        let proxy = null;
        Promise.resolve()
            .then(() => this._build(iface, instance))
            .then((p) => {
                if (!p) throw new Error('no proxy');
                proxy = p;
                return p.init();
            })
            .then(() => (typeof proxy.waitUntilAvailable === 'function' ? proxy.waitUntilAvailable(AVAILABLE_MS) : null))
            .then(() => {
                if (this._stopped) return;
                this._proxies.push(proxy);
                const members = Object.keys(handlers).filter((m) => proxy[m] && typeof proxy[m].subscribe === 'function');
                if (!members.length) {
                    this._log.info(`HUD readouts: ${short} has none of ${Object.keys(handlers).join(', ')}`);
                    return;
                }
                members.forEach((m) => {
                    const on = (v) => {
                        this._logRaw(m, v);
                        try {
                            handlers[m](v);
                        } catch (e) {
                            this._log.warn(`HUD readouts: ${short}.${m}: ${e && e.message}`);
                            return;
                        }
                        if (!this._stopped) this.emit('change', this.car);
                    };
                    Promise.resolve()
                        .then(() => proxy[m].subscribe(on))
                        .catch((e) => this._log.info(`HUD readouts: subscribe ${short}.${m}: ${e && e.message}`));
                    if (typeof proxy[m].getValue === 'function') {
                        Promise.resolve().then(() => proxy[m].getValue()).then(on, () => {});
                    }
                });
                this._log.info(`HUD readouts: ${short}: ${members.join(', ')}`);
            })
            .catch((e) => {
                if (proxy && typeof proxy.shutdown === 'function') {
                    Promise.resolve().then(() => proxy.shutdown()).catch(() => {});
                }
                if (this._stopped) return;
                this._log.info(`HUD readouts: ${short} unavailable (${e && e.message}); again in ${Math.round(retryMs / 1000)} s`);
                this._timers.push(setTimeout(() => this._watch(iface, instance, handlers,
                    Math.min(retryMs * 2, RETRY_MAX_MS)), retryMs));
            });
    }
}

module.exports = { HudSignals, scaled, gearOf, stageOf, selectionOf, driveModeOf, laneChangeOf, frontVehicleOf,
    gapAheadOf, BLIND_EVENT_MS };
