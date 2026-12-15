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
    speed: { factor: 0.015625, offset: 0, invalid: 65535 },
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
/* the mirror warning request event, sent on change: held this long after its last sample */
const MIRROR_EVENT_MS = 5000;
/* a car ahead source counts this long after its last sample: the other one's "nothing" meanwhile is not taken,
 * so the two don't take turns (the readout blinking, the closing speed starting again each time) */
const AHEAD_SOURCE_MS = 1200;
/* the engine above this (rpm), or a gear in: the car drives (the mirror lamps are read) */
const DRIVING_RPM = 350;
/* a proxy that failed to set up is tried again after this, doubling up to RETRY_MAX_MS */
const RETRY_MS = 5000;
const RETRY_MAX_MS = 120000;
/* how long a proxy's service is waited for before it is set up again */
const AVAILABLE_MS = 30000;
/* the first RAW_LOGS different messages of these go to the log as they came, to check their scaling on a car */
const RAW_LOGGED = ['DataFrontVehicle', 'GapVehicleDrivingAhead', 'lateralCollisionAvoidanceQualifiers',
    'assistedDrivingViewLcaInput', 'requestWarningSteeringWheelExteriorMirror', 'statusFESVehicleDynamicSwitchHMI', 'statusGearboxDrive', 'DataPowerTrain2', 'dataDisplayGearboxSecure', 'dataDisplayGearbox'];
const RAW_LOGS = 8;
const BLIND_FIELD_MS = 5000;
const DISPLAY_STAGE_MS = 2500;

const isNum = (v) => typeof v === 'number' && isFinite(v);

function scaled(kind, raw) {
    const c = SCALE[kind];
    if (!isNum(raw) || raw === c.invalid) return null;
    return raw * c.factor + c.offset;
}

/* statusActualGearDrive: names (G1 .. G10, R, N_OR_P) or wire numbers (G1 = 3 ... G10 = 12, R = 1, N_OR_P = 2) */
function gearOf(x) {
    if (isNum(x)) return Number.isInteger(x) && x >= 3 && x <= 12 ? x - 2 : x === 1 ? -1 : x === 2 ? 0 : null;
    const m = /^G(10|[1-9])$/.exec(String(x));
    if (m) return Number(m[1]);
    return x === 'R' ? -1 : x === 'N_OR_P' ? 0 : null;
}

/* statusActualStageDrive: P/R/N/D names or known wire numbers; explicit S/M names if supplied */
const STAGES = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
/* Only explicit named transmission modes are accepted; no guessing undocumented wire enums. */
const stageOf = (x) => STAGES[x] || (typeof x === 'string' ? ({ S: 'S', SPORT: 'S', DS: 'S', M: 'M', MANUAL: 'M' }[x.trim().toUpperCase()] || null) : null);

/* The cluster programme is a different enum from the selector position.
 * M Vitals (idrive7-apps/apps/car_vitals/main.js, MIT) reads this same
 * MDrive.dataDisplayGearbox field: S_MINUS_PROGRAMM=1, M_MINUS_PROGRAMM=2.
 * An event without an S/M programme clears that override. Never use FES. */
function programmeName(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim().toUpperCase();
    if (/^(D|S|M)(?:[1-9]|10)$/.test(s)) return s[0];
    const names = { D: 'D', DRIVE: 'D', AUTOMATIC: 'D', D_MINUS_PROGRAMM: 'D', D_PROGRAMM: 'D',
        S: 'S', DS: 'S', SPORT: 'S', S_MINUS_PROGRAMM: 'S', S_PROGRAMM: 'S',
        M: 'M', MANUAL: 'M', M_MINUS_PROGRAMM: 'M', M_PROGRAMM: 'M', TIPTRONIC: 'M' };
    return Object.prototype.hasOwnProperty.call(names, s) ? names[s] : null;
}

function clusterProgrammeOf(v) {
    const raw = v && v.displayProgramGearbox;
    if (raw === 1 || raw === '1') return 'S';
    if (raw === 2 || raw === '2') return 'M';
    return programmeName(raw);
}

/* Some transmissions publish explicit named programmes with the selector.
 * Do not interpret undocumented integers or generic driving-mode fields. */
function gearboxProgrammeOf(v) {
    if (!v || typeof v !== 'object') return null;
    for (const k of Object.keys(v)) {
        if (!/gearbox|gear|selector|lever|transmission/i.test(k) || !/program|mode|select|position|manual|sport|tip/i.test(k) ||
            /qualifier|statusActualGearDrive|statusActualStageDrive/i.test(k)) continue;
        const x = programmeName(v[k]);
        if (x) return x;
    }
    return null;
}

/* The instrument cluster exposes an additional read-only gear display.
 * Only named S/M values are recognised: dummy numeric enums need a trace. */
function displayStageOf(v) {
    if (!v || typeof v !== 'object') return null;
    const programme = programmeName(v.displayProgramGearbox) || programmeName(v.displayGear);
    if (programme) return programme;
    for (const raw of [v.displayPositionGearbox, v.dummy4]) {
        const s = programmeName(raw) || stageOf(raw);
        if (s) return s;
    }
    // A numeric displayGear is an engaged gear, not a P/R/N/D selector enum.
    return null;
}

/* DataPowerTrain2.statusGearSelectionDrive (N = 1, R = 2, P = 3, NP = 4, _1 = 5 ... _9 = 13) -> { stage, gear } */
function selectionOf(x) {
    const named = /^(D|S|M)(10|[1-9])$/.exec(String(x).trim().toUpperCase());
    if (named) return { stage: named[1], gear: Number(named[2]) };
    const n = isNum(x) ? x : { N: 1, R: 2, P: 3, NP: 4 }[x] || (/^_\d$/.test(String(x)) ? 4 + Number(String(x).slice(1)) : undefined);
    if (n === 1) return { stage: 'N', gear: 0 };
    if (n === 2) return { stage: 'R', gear: -1 };
    if (n === 3) return { stage: 'P', gear: 0 };
    if (n === 4) return { stage: null, gear: 0 };
    if (Number.isInteger(n) && n >= 5 && n <= 13) return { stage: null, gear: n - 4 };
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

/* a lane change warning side: a number 1-12 (0 none, 13 a display fault, 255 invalid), or a name that is not
 * a "no warning", "off", "invalid" or the like: WARNING_LEFT, ACUTE_WARNING_RIGHT_AND_STEERING, PREWARNING,
 * INFORMATION, LEVEL_1, ON... */
const WARN_OFF = /(^|_)(NO|NONE|OFF|INACTIVE|INVALID|UNKNOWN|NOT|IDLE|STANDBY|FAULT|ERROR|UNAVAILABLE|DEACTIVATED|SNA|RESERVED)(_|$)/i;
function warnOn(v) {
    if (isNum(v)) return v >= 1 && v <= 12;
    if (typeof v === 'boolean') return v;
    if (typeof v !== 'string' || !v.trim()) return false;
    if (/^\d+$/.test(v.trim())) return warnOn(Number(v.trim()));
    const name = v.trim();
    return !WARN_OFF.test(name) && /(^|_)(WARNING|PREWARNING|INFORMATION|ON|ACTIVE|STEADY|BLINK|BLINKING|LEVEL)(_|$)/i.test(name);
}

/* the lane change warning's struct, as the field or the view's event carries it -> { left, right } or null */
function laneChangeOf(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const data = msg.lateralCollisionAvoidanceQualifiers || msg.assistedDrivingViewLcaInput || msg;
    const sides = data.statusLaneChangeWarning || data;
    if (!sides || typeof sides !== 'object') return null;
    const l = sides.statusLaneChangeWarningLeft, r = sides.statusLaneChangeWarningRight;
    if (l === undefined && r === undefined) return null;
    return { left: warnOn(l), right: warnOn(r) };
}

/* LateralCollisionAvoidance's requestWarningSteeringWheelExteriorMirror: the mirror lamps asked for -> { left, right } */
function mirrorRequestOf(msg) {
    const d = msg && typeof msg === 'object' ? (msg.requestWarningSteeringWheelExteriorMirror || msg) : null;
    if (!d || typeof d !== 'object') return null;
    const l = d.requestExteriorMirrorDisplayWarningLeftHand, r = d.requestExteriorMirrorDisplayWarningRightHand;
    if (l === undefined && r === undefined) return null;
    return { left: warnOn(l), right: warnOn(r) };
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
    /* o.build(iface, instance) -> Promise of a typed proxy; o.log; o.now; o.lamps */
    constructor(o) {
        super();
        this._build = o.build;
        this._log = o.log || { info() {}, warn() {} };
        this._now = o.now || Date.now;
        this.car = { speedKmh: null, speedAt: null, rpm: null, oilC: null, coolantC: null, gLong: null, gLat: null, stage: null, gear: null,
            mode: null, gearboxProgram: null, clusterProgram: null, displayStage: null, displayAt: null, gapM: null, aheadId: null, gapAt: 0, blindLeft: false, blindRight: false, blindAt: 0 };
        this._src = { front: null, gap2: null };   /* each car ahead source's last { id, m, at } (m null: none) */
        this._blindField = null; /* independent timestamped sources */
        this._blindEvent = null;
        this._blindMirror = { left: false, right: false, at: null };   /* the mirror request event's */
        this._blindLamps = { left: false, right: false };   /* the mirror lamps' (hud_mirror.js) */
        /* o.lamps(onChange) -> the mirror lamps' reader (hud_mirror.js MirrorLamps), optional */
        this._lamps = o.lamps ? o.lamps((l, r) => this.lamps(l, r)) : null;
        this._proxies = [];
        this._timers = [];
        this._generation = 0;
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
            ['de.bmw.infotainment.vehicle.Vehicle2', '1', {
                statusCarSpeed2: (v) => {
                    const speed = scaled('speed', v && v.speedVehicleCentreOfGravity);
                    this.car.speedKmh = speed !== null && speed >= 0 && speed <= 400 ? speed : null;
                    this.car.speedAt = this.car.speedKmh === null ? null : this._now();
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
                    const stage = stageOf(v && v.statusActualStageDrive);
                    this.car.stage = stage;
                    this.car.gear = gearOf(v && v.statusActualGearDrive);
                    this.car.gearboxProgram = gearboxProgrammeOf(v) || (stage === 'S' || stage === 'M' ? stage : null);
                    if (['P', 'R', 'N'].indexOf(stage) >= 0) this.car.gearboxProgram = this.car.clusterProgram = null;
                },
                DataPowerTrain2: (v) => {
                    const sel = selectionOf(v && v.statusGearSelectionDrive);
                    if (sel) {
                        /* The numeric engaged-gear fallback does not tell D/S/M apart. */
                        if (sel.stage || !sel.gear || ['P', 'R', 'N'].includes(this.car.stage))
                            this.car.stage = sel.stage;
                        set('gear', sel.gear);
                        if (['P', 'R', 'N'].indexOf(sel.stage) >= 0) this.car.gearboxProgram = this.car.clusterProgram = null;
                        else if (/^(D|S|M)\d+$/.test(String(v.statusGearSelectionDrive)))
                            this.car.gearboxProgram = sel.stage;
                    }
                },
            }],
            ['de.bmw.infotainment.misc.MDrive', '1', {
                dataDisplayGearbox: (v) => {
                    // This is an on-change programme display; retain it until
                    // the next sample, a non-driving selector, or shutdown.
                    this.car.clusterProgram = clusterProgrammeOf(v);
                },
            }],
            ['de.bmw.powertrain.Powertrain', '1', {
                dataDisplayGearboxSecure: (v) => {
                    this.car.displayStage = displayStageOf(v);
                    this.car.displayAt = this.car.displayStage === null ? null : this._now();
                },
            }],
            ['de.bmw.infotainment.drivingexcitement.FES', '1', {
                statusFESVehicleDynamicSwitchHMI: (v) => set('mode', driveModeOf(v && v.actualValueModeDrivingExperience)),
            }],
            ['de.bmw.dass.GapVehicleAhead', '1', {
                DataFrontVehicle: (v) => {
                    const f = frontVehicleOf(v);
                    if (!f) return;
                    this._source('front', f.id, f.gapM);
                },
                GapVehicleDrivingAhead: (v) => this._source('gap2', 'g', gapAheadOf(v)),
            }],
            ['de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance', '1', {
                lateralCollisionAvoidanceQualifiers: (v) => this._blind(laneChangeOf(v), true),
                requestWarningSteeringWheelExteriorMirror: (v) => {
                    const m = mirrorRequestOf(v);
                    if (!m) return;
                    this._blindMirror = { left: m.left, right: m.right, at: this._now() };
                    this._blindMerge();
                },
            }],
            ['de.bmw.dass.driverassistanceapplications.AssistedDrivingViewLateralCollisionAvoidance', '1', {
                assistedDrivingViewLcaInput: (v) => this._blind(laneChangeOf(v), false),
            }],
        ];
    }

    /* a car ahead source's sample (m null: it sees none). DataFrontVehicle's first: GapVehicleDrivingAhead's
     * only while DataFrontVehicle has had no car for AHEAD_SOURCE_MS; a source's "none" clears the car only
     * once the other has had none for as long. */
    _source(name, id, m) {
        const now = this._now();
        this._src[name] = { id: m === null ? null : id, m: m, at: now };
        const fresh = (s) => s && now - s.at <= AHEAD_SOURCE_MS;
        const f = this._src.front, g = this._src.gap2;
        let use = null;
        if (f && f.m !== null && fresh(f)) use = f;
        else if (g && g.m !== null && fresh(g) && !(f && f.m !== null && fresh(f))) {
            /* the car the front source had is still the one the other measures: its id kept */
            use = { id: this.car.aheadId !== null ? this.car.aheadId : g.id, m: g.m, at: g.at };
        }
        if (use) {
            this.car.aheadId = use.id;
            this.car.gapM = use.m;
            this.car.gapAt = use.at;
            return;
        }
        /* this source has none: the car goes once neither has seen it lately */
        const other = name === 'front' ? g : f;
        if (other && other.m !== null && fresh(other)) return;
        this.car.aheadId = null;
        this.car.gapM = null;
        this.car.gapAt = now;
    }

    _blind(lc, field) {
        if (!lc) return;
        const sample = { left: lc.left, right: lc.right, at: this._now() };
        if (field) {
            /* A newer complete field sample supersedes an older event;
             * later events remain valid even if the field once reported off. */
            this._blindField = sample;
            this._blindEvent = null;
        } else this._blindEvent = sample;
        this.car.blindAt = sample.at;
        this._blindMerge();
    }

    /* the mirror lamps (hud_mirror.js) */
    lamps(left, right) {
        this._blindLamps = { left: !!left, right: !!right };
        this._blindMerge();
        if (!this._stopped) this.emit('change', this.car);
    }

    /* a car in the blind spot by any source */
    _blindMerge() {
        const now = this._now();
        const fresh = (s, ms) => s && isNum(s.at) && now >= s.at && now - s.at <= ms ? s : null;
        const field = fresh(this._blindField, BLIND_FIELD_MS);
        const event = fresh(this._blindEvent, BLIND_EVENT_MS);
        const mirror = fresh(this._blindMirror, MIRROR_EVENT_MS);
        const sources = [field, event, mirror, this._blindLamps].filter(Boolean);
        this.car.blindLeft = sources.some((s) => s.left);
        this.car.blindRight = sources.some((s) => s.right);
    }

    /* the car drives: a gear in, or the engine running */
    driving() {
        const c = this.car;
        return c.stage === 'D' || c.stage === 'S' || c.stage === 'M' || c.stage === 'R' || (isNum(c.gear) && c.gear !== 0) || (isNum(c.rpm) && c.rpm > DRIVING_RPM);
    }

    start() {
        if (!this._stopped) return;
        this._stopped = false;
        this.watches().forEach((w) => this._watch(w[0], w[1], w[2], RETRY_MS));
        if (this._lamps) this._lamps.start();
        /* an event's warning goes when its samples stop */
        this._expire = setInterval(() => {
            const c = this.car;
            const now = this._now();
            let changed = false;
            if (c.displayAt !== null && now - c.displayAt > DISPLAY_STAGE_MS) {
                c.displayAt = null;
                c.displayStage = null;
                changed = true;
            }
            if (c.gapM !== null && (now < c.gapAt || now - c.gapAt > 3000)) {
                c.gapM = c.aheadId = null;
                changed = true;
            }
            const was = (c.blindLeft ? 1 : 0) + (c.blindRight ? 2 : 0);
            this._blindMerge();
            if (was !== (c.blindLeft ? 1 : 0) + (c.blindRight ? 2 : 0)) changed = true;
            if (this._lamps) this._lamps.setActive(this.driving());
            if (changed) this.emit('change', c);
        }, 250);
    }

    stop() {
        this._stopped = true;
        this._generation++;
        clearInterval(this._expire);
        if (this._lamps) this._lamps.stop();
        this._timers.forEach(clearTimeout);
        this._timers = [];
        this._proxies.forEach((p) => { try { if (p.shutdown) p.shutdown(); } catch (e) { /* gone */ } });
        this._proxies = [];
        this._blindField = this._blindEvent = null;
        this._blindMirror = { left: false, right: false, at: null };
        this._blindLamps = { left: false, right: false };
        this._src = { front: null, gap2: null };
        Object.keys(this.car).forEach((key) => { this.car[key] = null; });
        this.car.blindLeft = this.car.blindRight = false;
        this.car.gapAt = this.car.blindAt = 0;
    }

    _watch(iface, instance, handlers, retryMs) {
        if (this._stopped) return;
        const generation = this._generation;
        const obsolete = () => this._stopped || generation !== this._generation;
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
                if (obsolete()) throw new Error('expired subscription');
                this._proxies.push(proxy);
                const members = Object.keys(handlers).filter((m) => proxy[m] && typeof proxy[m].subscribe === 'function');
                if (!members.length) {
                    this._log.info(`HUD readouts: ${short} has none of ${Object.keys(handlers).join(', ')}`);
                    return;
                }
                members.forEach((m) => {
                    const on = (v) => {
                        if (obsolete()) return;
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
                if (obsolete()) return;
                this._log.info(`HUD readouts: ${short} unavailable (${e && e.message}); again in ${Math.round(retryMs / 1000)} s`);
                const retry = setTimeout(() => {
                    this._timers = this._timers.filter((t) => t !== retry);
                    if (!obsolete()) this._watch(iface, instance, handlers, Math.min(retryMs * 2, RETRY_MAX_MS));
                }, retryMs);
                this._timers.push(retry);
            });
    }
}

module.exports = { HudSignals, scaled, gearOf, stageOf, displayStageOf, programmeName, clusterProgrammeOf, gearboxProgrammeOf, selectionOf, driveModeOf, laneChangeOf, frontVehicleOf,
    gapAheadOf, mirrorRequestOf, warnOn, BLIND_EVENT_MS, AHEAD_SOURCE_MS };
