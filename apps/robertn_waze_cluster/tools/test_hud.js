// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The HUD readouts: the car's signals decoded (src/hud_signals.js), what
 * the HUD shows from them (src/hud_model.js) and how it is drawn through
 * cluster-render (src/hud_readouts.js, against a fake service), and the
 * route's next manoeuvre drawn beside them (src/hud_nav.js).
 *
 *   node tools/test_hud.js
 */
const assert = require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sig = require('../src/hud_signals.js');
const { HudModel, TONE, RATE_MIN_MS } = require('../src/hud_model.js');
const { HudReadouts, hudMapShown, stepAside, hudSize, LAYOUT, SHOWS, NAV_PARTS, NAV_NOT_SPORT, COLORS, splitUnit, ACCENT, SAFE, STEEL, SUB } = require('../src/hud_readouts.js');
const nav = require('../src/hud_nav.js');
const lay = require('../src/hud_layout.js');
const { HudSetting } = require('../src/hud_setting.js');
const text = require('../src/cluster_render_text.js');

let passed = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, cond, ms) {
    const end = Date.now() + (ms || 2000);
    while (!cond()) {
        if (Date.now() > end) throw new Error('timed out: ' + what);
        await sleep(5);
    }
}

/* ---- decoders ---- */
test('decoders: rpm, temperatures and g scaled; the "no value" codes none', () => {
    assert.strictEqual(sig.scaled('rpm', 4000 * 4), 4000);
    assert.strictEqual(sig.scaled('rpm', 65535), null);
    assert.strictEqual(sig.scaled('speed', 5760), 90);
    assert.strictEqual(sig.scaled('temp', 48 + 90), 90);
    assert.strictEqual(sig.scaled('temp', 255), null);
    assert.strictEqual(sig.scaled('accel', 32500), 0);
    assert.strictEqual(sig.scaled('accel', undefined), null);
});

test('decoders: the gear and selector as names or wire numbers', () => {
    assert.deepStrictEqual(['G1', 'G8', 'R', 'N_OR_P', 3, 10, 1, 2, 'X', 99].map(sig.gearOf), [1, 8, -1, 0, 1, 8, -1, 0, null, null]);
    assert.deepStrictEqual(['P', 'D', 1, 4, 'INITIALISIERUNG', 7].map(sig.stageOf), ['P', 'D', 'P', 'D', null, null]);
    assert.deepStrictEqual(sig.selectionOf('_3'), { stage: null, gear: 3 });
    assert.deepStrictEqual(sig.selectionOf(7), { stage: null, gear: 3 });
    assert.deepStrictEqual(sig.selectionOf('R'), { stage: 'R', gear: -1 });
    assert.strictEqual(sig.selectionOf('INITIALISIERUNG'), null);
    assert.strictEqual(sig.gearOf('G42'), null);
    assert.strictEqual(sig.gearOf(3.5), null);
    assert.strictEqual(sig.selectionOf(5.1), null);
    assert.strictEqual(sig.stageOf('S'), 'S');
    assert.strictEqual(sig.stageOf('M'), 'M');
    assert.strictEqual(sig.stageOf(5), null, 'unknown numeric stage not guessed');
    assert.deepStrictEqual([1, 2, 'S_MINUS_PROGRAMM', 'M_MINUS_PROGRAMM', 0, 99].map((x) => sig.clusterProgrammeOf({ displayProgramGearbox: x })), ['S', 'M', 'S', 'M', null, null]);
    assert.strictEqual(sig.gearboxProgrammeOf({ statusGearboxMode: 'MANUAL' }), 'M');
    assert.strictEqual(sig.gearboxProgrammeOf({ statusGearboxMode: 2, drivingExperienceMode: 'SPORT' }), null);
    assert.strictEqual(sig.displayStageOf({ displayGear: 3 }), null, 'engaged gear is not selector position');
    assert.deepStrictEqual(sig.selectionOf('M3'), { stage: 'M', gear: 3 });
});

test('decoders: the drive mode as a name or number', () => {
    assert.deepStrictEqual([1, 3, '2', 5, 10, 8, 'SPORT_PLUS', 'ECO_PRO', 'COMFORT', 'ADAPTIVE', 0, 'X'].map(sig.driveModeOf),
        ['sport', 'sport', 'sport', 'comfort', 'comfort', 'eco', 'sport', 'eco', 'comfort', 'comfort', null, null]);
});

test('decoders: the lane change warning from the field or the view\'s event, names or numbers', () => {
    assert.deepStrictEqual(sig.laneChangeOf({ lateralCollisionAvoidanceQualifiers: { statusLaneChangeWarning:
        { statusLaneChangeWarningLeft: 'WARNING_LEFT', statusLaneChangeWarningRight: 'NO_WARNING_RIGHT' } } }), { left: true, right: false });
    assert.deepStrictEqual(sig.laneChangeOf({ statusLaneChangeWarning: { statusLaneChangeWarningLeft: 0, statusLaneChangeWarningRight: 2 } }),
        { left: false, right: true });
    assert.deepStrictEqual(sig.laneChangeOf({ assistedDrivingViewLcaInput: { statusLaneChangeWarning:
        { statusLaneChangeWarningLeft: 'ACUTE_WARNING_LEFT', statusLaneChangeWarningRight: 0 } } }), { left: true, right: false });
    assert.strictEqual(sig.laneChangeOf({}), null);
    assert.strictEqual(sig.laneChangeOf(null), null);
});

test('decoders: the car ahead; its "no object" codes none', () => {
    assert.deepStrictEqual(sig.frontVehicleOf({ frontVehicleObjectID: 4, frontVehicleGapX: 800 }), { id: 4, gapM: 40 });
    assert.deepStrictEqual(sig.frontVehicleOf({ frontVehicleObjectID: 253, frontVehicleGapX: 4093 }), { id: null, gapM: null });
    assert.deepStrictEqual(sig.frontVehicleOf({ frontVehicleObjectID: 4, frontVehicleGapX: 4095 }), { id: 4, gapM: null });
    assert.strictEqual(sig.gapAheadOf({ gapVehicleDrivingAhead: 200 }), 20);
    assert.strictEqual(sig.gapAheadOf({ gapVehicleDrivingAhead: 255 }), null);
});

/* ---- signals over proxies ---- */
function fakeProxies(have) {
    const subs = {};
    const build = (iface) => {
        if (!have[iface]) return Promise.reject(new Error('not on this unit'));
        const p = { init: () => Promise.resolve(), waitUntilAvailable: () => Promise.resolve(), shutdown() {} };
        have[iface].forEach((m) => {
            p[m] = { subscribe: (cb) => { subs[m] = cb; return Promise.resolve(); } };
        });
        return Promise.resolve(p);
    };
    return { build, subs };
}

test('signals: each field to the car\'s values; an interface the unit lacks is left out and tried again later', async () => {
    const logs = [];
    const f = fakeProxies({
        'de.bmw.infotainment.vehicle.CDS': ['statusEngineSpeed2', 'statusEngineTemperature'],
        'de.bmw.infotainment.vehicle.CDS2': ['statusLongitudinalAccelerationMassCenter', 'statusLateralAccelerationMassCenter'],
        'de.bmw.infrastructure.VehicleInformation': ['statusGearboxDrive', 'DataPowerTrain2'],
        'de.bmw.infotainment.drivingexcitement.FES': ['statusFESVehicleDynamicSwitchHMI'],
        'de.bmw.dass.GapVehicleAhead': ['DataFrontVehicle', 'GapVehicleDrivingAhead'],
        'de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance': ['lateralCollisionAvoidanceQualifiers'],
    });
    const s = new sig.HudSignals({ build: f.build, log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) } });
    let changes = 0;
    s.on('change', () => changes++);
    s.start();
    await until('subscribed', () => Object.keys(f.subs).length === 10);
    f.subs.statusEngineSpeed2({ actualValueRPMEngineCrankshaft: 3000 * 4 });
    f.subs.statusEngineTemperature({ temperatureEngineDrive: 48 + 88, temperatureEngineOilDrive: 48 + 102 });
    f.subs.statusLateralAccelerationMassCenter({ lateralAccelerationCentreOfGravity: Math.round((65 + 4.903325) / 0.002) });
    f.subs.statusGearboxDrive({ statusActualStageDrive: 'D', statusActualGearDrive: 'G4' });
    f.subs.statusFESVehicleDynamicSwitchHMI({ actualValueModeDrivingExperience: 2 });
    f.subs.DataFrontVehicle({ frontVehicleObjectID: 7, frontVehicleGapX: 600 });
    f.subs.lateralCollisionAvoidanceQualifiers({ statusLaneChangeWarning: { statusLaneChangeWarningLeft: 1, statusLaneChangeWarningRight: 0 } });
    const c = s.car;
    assert.strictEqual(c.rpm, 3000);
    assert.deepStrictEqual([c.coolantC, c.oilC], [88, 102]);
    assert(Math.abs(c.gLat - 0.5) < 0.001, `lateral g ${c.gLat}`);
    assert.deepStrictEqual([c.stage, c.gear, c.mode], ['D', 4, 'sport']);
    assert.deepStrictEqual([c.aheadId, c.gapM], [7, 30]);
    assert.deepStrictEqual([c.blindLeft, c.blindRight], [true, false]);
    assert.strictEqual(changes, 7);
    /* GapVehicleDrivingAhead only while DataFrontVehicle has no gap */
    f.subs.GapVehicleDrivingAhead({ gapVehicleDrivingAhead: 150 });
    assert.strictEqual(c.gapM, 30, 'DataFrontVehicle\'s gap first');
    f.subs.DataFrontVehicle({ frontVehicleObjectID: 253, frontVehicleGapX: 4093 });
    assert.deepStrictEqual([c.aheadId, c.gapM], [7, 15], 'DataFrontVehicle lost it, GapVehicleDrivingAhead still has it: the same car');
    f.subs.GapVehicleDrivingAhead({ gapVehicleDrivingAhead: 140 });
    assert.deepStrictEqual([c.aheadId, c.gapM], [7, 14], 'GapVehicleDrivingAhead\'s gap without DataFrontVehicle\'s, the car\'s id kept');
    f.subs.GapVehicleDrivingAhead({ gapVehicleDrivingAhead: 255 });
    assert.deepStrictEqual([c.aheadId, c.gapM], [null, null], 'neither has a car: none');
    assert(logs.some((l) => /AssistedDrivingViewLateralCollisionAvoidance unavailable \(not on this unit\); again in 5 s/.test(l)),
        logs.join('\n'));
    s.stop();
});

test('signals: newer blind spot events still work after an inactive field', () => {
    let now = 1000;
    const s = new sig.HudSignals({ build: () => Promise.reject(new Error('x')), now: () => now });
    const w = s.watches();
    const lca = w.find((x) => /\.LateralCollisionAvoidance$/.test(x[0]))[2].lateralCollisionAvoidanceQualifiers;
    const view = w.find((x) => /AssistedDrivingView/.test(x[0]))[2].assistedDrivingViewLcaInput;
    view({ statusLaneChangeWarning: { statusLaneChangeWarningLeft: 0, statusLaneChangeWarningRight: 1 } });
    assert.deepStrictEqual([s.car.blindLeft, s.car.blindRight, s.car.blindAt], [false, true, 1000], 'the event, timed');
    lca({ statusLaneChangeWarning: { statusLaneChangeWarningLeft: 'NO_WARNING_LEFT', statusLaneChangeWarningRight: 'NO_WARNING_RIGHT' } });
    assert.deepStrictEqual([s.car.blindLeft, s.car.blindRight], [false, false], 'new field clears old event');
    view({ statusLaneChangeWarning: { statusLaneChangeWarningLeft: 1, statusLaneChangeWarningRight: 1 } });
    assert.deepStrictEqual([s.car.blindLeft, s.car.blindRight, s.car.blindAt], [true, true, 1000], 'new event is not masked');
    now = 3101;
    s._blindMerge();
    assert.deepStrictEqual([s.car.blindLeft, s.car.blindRight], [false, false], 'event expires');
});

test('signals: the two car ahead sources don\'t take turns; the blind spot from any source', () => {
    let t = 0;
    const s = new sig.HudSignals({ build: () => Promise.reject(new Error('x')), now: () => t });
    const w = s.watches();
    const gap = w.find((x) => /GapVehicleAhead$/.test(x[0]))[2];
    gap.DataFrontVehicle({ frontVehicleObjectID: 4, frontVehicleGapX: 400 });
    t = 100;
    gap.GapVehicleDrivingAhead({ gapVehicleDrivingAhead: 255 });
    assert.deepStrictEqual([s.car.aheadId, s.car.gapM], [4, 20], 'the other\'s "nothing" while the front has it: kept');
    t = 1500;
    gap.GapVehicleDrivingAhead({ gapVehicleDrivingAhead: 255 });
    assert.deepStrictEqual([s.car.aheadId, s.car.gapM], [null, null], 'the front quiet too long, the other has none: gone');
    /* the mirror request event and the mirror lamps */
    const lca = w.find((x) => /\.LateralCollisionAvoidance$/.test(x[0]))[2];
    lca.requestWarningSteeringWheelExteriorMirror({ requestExteriorMirrorDisplayWarningLeftHand: 2, requestExteriorMirrorDisplayWarningRightHand: 0 });
    assert.deepStrictEqual([s.car.blindLeft, s.car.blindRight], [true, false], 'the mirror request');
    t = 1500 + 6000;
    s._blindMerge();
    assert.deepStrictEqual([s.car.blindLeft, s.car.blindRight], [false, false], 'the request held a while, then gone');
    s.lamps(false, true);
    assert.deepStrictEqual([s.car.blindLeft, s.car.blindRight], [false, true], 'the lamps');
    assert.deepStrictEqual(['WARNING_LEFT', 'NO_WARNING_LEFT', 'ACUTE_WARNING_RIGHT_AND_STEERING', 'INFORMATION', 'SIGNAL_INVALID', 'OFF',
        1, 0, 255, 13, '2', ''].map(sig.warnOn), [true, false, true, true, false, false, true, false, false, false, true, false]);
    /* driving: a gear in or the engine running (the lamps are read then only) */
    Object.assign(s.car, { stage: 'P', gear: 0, rpm: 0 });
    assert.strictEqual(s.driving(), false);
    s.car.rpm = 800;
    assert.strictEqual(s.driving(), true);
});

test('mirror lamps: D347 read over TASU only while driving; the lamps from its reply', async () => {
    const { MirrorLamps, decodeD347, udsOf } = require('../src/hud_mirror.js');
    assert.deepStrictEqual(decodeD347([0x62, 0xd3, 0x47, 1, 0]), { left: true, right: false, raw: [1, 0] });
    assert.deepStrictEqual(decodeD347([0x62, 0xd3, 0x47, 0x0d, 0xff]), { left: false, right: false, raw: [0x0d, 0xff] }, 'fault, invalid: off');
    assert.strictEqual(decodeD347([0x7f, 0x22, 0x31]), null);
    assert.deepStrictEqual(udsOf([0, 0, 0, 0, 0, 0, 0x40, 0, 0, 0x62, 0xd3, 0x47, 3, 0]), [0x62, 0xd3, 0x47, 3, 0]);
    assert.strictEqual(udsOf([0, 0, 0, 0, 0, 0, 0x12, 0, 0, 0x62, 0xd3, 0x47, 3, 0]), null, 'another unit\'s');
    const sent = [];
    let onReply = null;
    const proxy = {
        init: () => Promise.resolve(),
        waitUntilAvailable: () => Promise.resolve(),
        sendTasuResponse: { subscribe: (cb) => { onReply = cb; return Promise.resolve(); } },
        sendTasuRequest: (p) => { sent.push(p); return Promise.resolve({ TasuErrorEnum: 'NO_ERROR' }); },
    };
    const lamps = [];
    const m = new MirrorLamps({ build: () => Promise.resolve(proxy), onChange: (l, r) => lamps.push([l, r]) });
    m.start();
    await until('ready', () => onReply !== null);
    m._tick();
    assert.strictEqual(sent.length, 0, 'parked: nothing sent');
    m.setActive(true);
    m._tick();
    assert.strictEqual(sent.length, 1);
    assert.deepStrictEqual([sent[0].targetAddress, sent[0].serviceID, Array.from(sent[0].udsData)], [0x40, 0x22, [0xd3, 0x47]]);
    m._tick();
    assert.strictEqual(sent.length, 1, 'one read at a time');
    onReply({ udsResponse: [0, 0, 0, 0, 0, 0, 0x40, 0, 0, 0x62, 0xd3, 0x47, 0, 2], errorCode: 0 });
    assert.deepStrictEqual(lamps, [[false, true]]);
    assert.deepStrictEqual([m.state().left, m.state().right, m.state().fresh], [false, true, true]);
    m.setActive(false);
    assert.deepStrictEqual(lamps[lamps.length - 1], [false, false], 'parked: off at once');
    m.stop();
});

/* ---- the model ---- */
function car(o) {
    return Object.assign({ rpm: null, oilC: null, coolantC: null, gLong: null, gLat: null, stage: null, gear: null, mode: null,
        gapM: null, aheadId: null, blindLeft: false, blindRight: false }, o);
}
/* gaps fed a second apart from t0, as the radar sends them: ten samples a second in between */
function feed(m, gaps, id, t0) {
    const at = (i) => (t0 || 0) + i * 1000;
    gaps.forEach((g, i) => {
        const next = i + 1 < gaps.length ? gaps[i + 1] : g;
        const n = i + 1 < gaps.length ? 10 : 1;
        for (let k = 0; k < n; k++) {
            const t = at(i) + k * 100;
            m.update(car({ gapM: g + (next - g) * k / 10, gapAt: t, aheadId: id === undefined ? 1 : id, stage: 'D', gear: 5 }), t);
        }
    });
}

test('model: the closing speed from the gap\'s rate; amber from 5 km/h, red from 15', () => {
    let m = new HudModel();
    feed(m, [40]);
    assert.strictEqual(m.closingKmh(), null, 'one sample: no rate');
    assert.deepStrictEqual(m.view(false).ahead, { m: 40, text: '40 m', headway: '', rel: '', dir: null, tone: TONE.white, relTone: TONE.dim, held: false });
    feed(m, [40, 39, 38, 37, 36]);
    let a = m.view(false).ahead;
    assert(Math.abs(m.closingKmh() - 3.6) < 0.05, `${m.closingKmh()}`);
    assert.deepStrictEqual([a.text, a.rel, a.dir, a.tone], ['36 m', '4 km/h', 1, TONE.white], 'closing slowly: white');
    m = new HudModel();
    feed(m, [40, 38, 36, 34]);
    a = m.view(false).ahead;
    assert.deepStrictEqual([a.rel, a.dir, a.tone, a.relTone], ['7 km/h', 1, TONE.amber, TONE.amber], 'closing at 7 km/h: amber');
    m = new HudModel();
    feed(m, [60, 55, 50, 45]);
    a = m.view(false).ahead;
    assert.deepStrictEqual([a.rel, a.tone], ['18 km/h', TONE.red], 'closing at 18 km/h: red');
    m = new HudModel();
    feed(m, [30, 32, 34]);
    a = m.view(false).ahead;
    assert.deepStrictEqual([a.rel, a.dir, a.tone, a.relTone], ['7 km/h', -1, TONE.white, TONE.dim], 'pulling away: the speed dim');
    m = new HudModel();
    feed(m, [30, 30.1, 30]);
    assert.deepStrictEqual([m.view(false).ahead.rel, m.view(false).ahead.dir, m.view(false).ahead.relTone], ['0 km/h', 0, TONE.dim], 'steady');
    /* in 5 cm steps, with the car's other signals changing in between (no new sample): still the right speed */
    m = new HudModel();
    for (let i = 0; i <= 30; i++) {
        const t = i * 100, g = Math.round((40 - i * 0.1 * 20 / 3.6) / 0.05) * 0.05;
        m.update(car({ gapM: g, gapAt: t, aheadId: 2, stage: 'D' }), t);
        m.update(car({ gapM: g, gapAt: t, aheadId: 2, stage: 'D', rpm: 1500 + i }), t + 50);
    }
    assert(Math.abs(m.closingKmh() - 20) < 1, `20 km/h in 5 cm steps: ${m.closingKmh()}`);
    /* the radar loses the car a moment: it stays, its speed blank, then goes */
    m.update(car({ gapM: null, stage: 'D' }), 3100);
    assert.deepStrictEqual([m.ahead().text, m.ahead().rel, m.ahead().held], [m.ahead().text, '', true], 'held');
    m.update(car({ gapM: null, stage: 'D' }), 3100 + 1600);
    assert.strictEqual(m.ahead(), null, 'gone after the hold');
});

test('model: headway uses fresh own speed and radar distance, never closing speed', () => {
    const m = new HudModel();
    const sample = car({ stage: 'D', gear: 5, gapM: 40, gapAt: 1000, speedKmh: 90, speedAt: 1000 });
    m.update(sample, 1000);
    assert.strictEqual(m.ahead().headway, '1.6 s');
    m.update(Object.assign({}, sample, { speedKmh: 0 }), 1000);
    assert.strictEqual(m.ahead().headway, '', 'stationary');
    m.update(Object.assign({}, sample, { stage: 'R' }), 1000);
    assert.strictEqual(m.ahead().headway, '', 'reverse');
    m.update(sample, 1000);
    assert.strictEqual(m.view(false, 3100).ahead.headway, '', 'stale signals');
    m.update(Object.assign({}, sample, { gapM: null }), 1100);
    assert.strictEqual(m.ahead().headway, '', 'held radar sample');
});

test('model: another car, a jump or no car starts the rate again', () => {
    const m = new HudModel();
    feed(m, [40, 38, 36]);
    assert(m.closingKmh() !== null);
    m.update(car({ gapM: 20, aheadId: 2 }), 3000);
    assert.strictEqual(m.closingKmh(), null, 'another car');
    m.update(car({ gapM: 19, aheadId: 2 }), 3100);
    m.update(car({ gapM: 60, aheadId: 2 }), 3200);
    assert.strictEqual(m.closingKmh(), null, 'a jump of 41 m');
    m.update(car({ gapM: null }), 5000);
    assert.strictEqual(m.view(false).ahead, null, 'no car (after the hold)');
    /* the rate needs RATE_MIN_MS of samples */
    m.update(car({ gapM: 30, aheadId: 3 }), 6000);
    m.update(car({ gapM: 29.9, aheadId: 3 }), 6000 + RATE_MIN_MS / 2);
    assert.strictEqual(m.closingKmh(), null, 'too short');
});

test('model: the gear: D4 in comfort, 4 in Sport, P, R and N as they are', () => {
    const m = new HudModel();
    const gear = (o, sport) => { m.update(car(o), 0); return m.gear(sport); };
    assert.strictEqual(gear({ stage: 'D', gear: 4 }), 'D4');
    assert.strictEqual(gear({ stage: 'D', gear: 4 }, true), 'D4');
    assert.strictEqual(gear({ stage: 'S', gear: 4 }, true), 'S4');
    assert.strictEqual(gear({ stage: 'M', gear: 3 }), 'M3');
    assert.strictEqual(gear({ stage: 'D', gear: 0 }), 'D');
    assert.strictEqual(gear({ stage: 'D', gear: null }, true), 'D');
    assert.strictEqual(gear({ stage: 'P', gear: 0 }), 'P');
    assert.strictEqual(gear({ stage: 'R', gear: -1 }, true), 'R');
    assert.strictEqual(gear({ stage: null, gear: -1 }), 'R');
    assert.strictEqual(gear({ stage: 'N', gear: 0 }, true), 'N');
    assert.strictEqual(gear({ stage: null, gear: null }), '');
    assert.strictEqual(gear({ stage: 'D', gear: 4, clusterProgram: 'S', gearboxProgram: 'D' }), 'S4');
    assert.strictEqual(gear({ stage: 'D', gear: 3, clusterProgram: 'M' }), 'M3');
    assert.strictEqual(gear({ stage: 'D', gear: 5, clusterProgram: null }), 'D5');
    assert.strictEqual(gear({ stage: 'P', gear: 0, clusterProgram: 'M' }), 'P');
});

test('model: Sport: rev band, rpm, g, oil and coolant with their warnings', () => {
    const m = new HudModel();
    m.update(car({ mode: 'sport', stage: 'D', gear: 3, rpm: 6034, oilC: 60, coolantC: 90, gLat: 0.6, gLong: -0.8 }), 0);
    const v = m.view(false);
    assert.strictEqual(v.mode, 'sport');
    assert.deepStrictEqual([v.gear, v.rpm], ['D3', '6030']);
    assert(Math.abs(v.rev - 6034 / 7000) < 1e-9);
    assert.deepStrictEqual([v.oil, v.coolant], [{ text: 'OIL 60°', tone: TONE.amber }, { text: 'H2O 90°', tone: TONE.white }],
        'cold oil: amber');
    assert.deepStrictEqual([v.g.text, v.g.known], ['1.00 g', true]);
    assert(Math.abs(v.g.x - 0.5) < 1e-9 && Math.abs(v.g.y + 0.8 / 1.2) < 1e-9);
    m.update(car({ mode: 'sport', oilC: 140, coolantC: 118, gLat: 3 }), 0);
    const h = m.view(false);
    assert.deepStrictEqual([h.oil.tone, h.coolant.tone, h.g.x, h.rpm], [TONE.red, TONE.red, 1, ''], 'hot: red; g held to the edge');
    m.update(car({ mode: 'comfort' }), 0);
    assert.strictEqual(m.view(false).mode, 'comfort');
    m.update(car({ mode: 'eco' }), 0);
    assert.strictEqual(m.view(false).mode, 'comfort', 'Eco Pro: the comfort layout');
});

test('model: stepped aside (the HUD map, a route), the blind spot alone', () => {
    const m = new HudModel();
    m.update(car({ mode: 'sport', blindRight: true, gapM: 20, aheadId: 1 }), 0);
    assert.deepStrictEqual(m.view(true), { mode: 'aside', blind: { left: false, right: true } });
});

/* ---- drawing ---- */
class FakeRender extends EventEmitter {
    constructor(targets) {
        super();
        this.targets = targets;
        this.texts = true;
        this.next = 1;
        this.layers = new Map();
        this.calls = [];
        this.connected = false;
    }
    connect() { this.connected = true; setImmediate(() => this.emit('ready')); }
    close() { this.connected = false; this.calls.push(['close']); }
    _add(kind, o) { const ref = this.next++; this.layers.set(ref, Object.assign({ kind: kind }, o)); this.calls.push([kind, ref]); return ref; }
    effect(o) { return this._add('effect', o); }
    font(o) { return this._add('font', o); }
    text(o) { return this._add('text', o); }
    setText(ref, s) { this.layers.get(ref).text = s; this.calls.push(['setText', ref, s]); return true; }
    textStyle(ref, o) { Object.assign(this.layers.get(ref), o); this.calls.push(['textStyle', ref]); }
    set(ref, o) { Object.assign(this.layers.get(ref), o); this.calls.push(['set', ref, o]); }
    uniform(ref, name, v) { const l = this.layers.get(ref); (l.u = l.u || {})[name] = v; this.calls.push(['uniform', ref, name]); }
    drop(ref) { this.layers.delete(ref); this.calls.push(['drop', ref]); }
}

/* a layer's top on the 800x480 HUD: a text's baseline less its font's */
const FONT_DATA = require('../src/hud_font_data.js');
const ty = (n, r) => { r = r || LAYOUT[n]; return r.font ? r.base - FONT_DATA[r.font].base : r.y; };

function rig(targets, status, layout) {
    const signals = new EventEmitter();
    signals.car = car({});
    signals.start = () => { signals.started = true; };
    signals.stop = () => { signals.started = false; };
    let cr = null;
    const st = { value: status || null };
    let t = 0;
    const r = new HudReadouts({ signals: signals, render: () => (cr = new FakeRender(targets)), readStatus: (cb) => cb(st.value),
        now: () => t, layout: layout });
    const shown = () => Object.keys(LAYOUT).filter((n) => r._layers[n] && cr.layers.get(r._layers[n].ref) &&
        cr.layers.get(r._layers[n].ref).visible === 1).sort();
    const send = (o, dt) => { t += dt || 0; Object.assign(signals.car, o); signals.emit('change', signals.car); };
    return { r, signals, cr: () => cr, st, shown, send, layer: (n) => cr.layers.get(r._layers[n].ref), advance: (dt) => { t += dt; } };
}

test('drawing: every layer made once, hidden, on the hud target; eight fonts; nothing shown without signals', async () => {
    const x = rig('map:1088x480,panel:1920x720,hud:800x480');
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    const cr = x.cr();
    const kinds = {};
    cr.calls.filter((c) => ['font', 'text', 'effect'].indexOf(c[0]) >= 0).forEach((c) => { kinds[c[0]] = (kinds[c[0]] || 0) + 1; });
    assert.deepStrictEqual(kinds, { font: 8, text: 13, effect: 12 });
    [...cr.layers.values()].filter((l) => l.kind !== 'font').forEach((l) => {
        assert.strictEqual(l.target, 'hud');
        assert.strictEqual(l.klass, 'overlay');
    });
    assert.deepStrictEqual(x.shown(), [], 'nothing to show');
    /* BMW's column (speed, speed limit, cruise control) left free; the line on BMW's own above its speed */
    Object.keys(LAYOUT).filter((n) => !/^glow/.test(n) && n !== 'gearLine').forEach((n) => {
        const l = x.layer(n);
        assert(l.x >= 352 || l.y + l.h <= 150, `${n} keeps out of BMW's column`);
        assert(l.x >= 112 && l.x + l.w <= 688 && l.y >= 100 && l.y + l.h <= 380, `${n} inside the visible HUD`);
    });
    /* the route's layers clear of the comfort view's, and in Sport of Sport's */
    const box = (n, sport) => {
        const r = Object.assign({}, LAYOUT[n], sport && LAYOUT[n].sport ? LAYOUT[n].sport : {});
        return { x: r.x, y: ty(n, r), w: r.w, h: r.font ? x.r._fonts[r.font].lineHeight : r.h };
    };
    const meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    NAV_PARTS.forEach((p) => {
        SHOWS.comfort.forEach((o) => assert(!meets(box(p, false), box(o, false)), `${p} clear of ${o}`));
        if (NAV_NOT_SPORT.indexOf(p) < 0) {
            SHOWS.sport.filter((o) => o !== 'rev').forEach((o) => assert(!meets(box(p, true), box(o, true)), `${p} clear of ${o} in Sport`));
        }
    });
    x.r.setEnabled(false);
    assert.strictEqual(x.r.state(), 'off');
    assert.strictEqual(x.signals.started, false);
});

test('drawing: comfort: the gear and the car ahead, its colour with the closing speed; the blind spot at once', async () => {
    const x = rig('hud:800x480');
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.send({ stage: 'D', gear: 4, mode: 'comfort' });
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['gear', 'gearLine']);
    assert.strictEqual(x.layer('gear').text, 'D4');
    /* closing at 2 m/s (7 km/h), as the radar sends it: ten samples a second */
    for (let i = 0; i <= 30; i++) x.send({ gapM: 40 - i * 0.2, aheadId: 3 }, i ? 100 : 0);
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapRule', 'gapUnit', 'gear', 'gearLine', 'rel', 'relIcon']);
    assert.deepStrictEqual([x.layer('gap').text, x.layer('gapUnit').text, x.layer('rel').text], ['34', 'm', '7 km/h']);
    assert.deepStrictEqual(x.layer('relIcon').u.u_dir, [1], 'closing: the chevron up');
    assert.deepStrictEqual(x.layer('gap').color, COLORS[TONE.amber], 'amber');
    assert.deepStrictEqual(x.layer('gapUnit').color, COLORS[TONE.amber], 'its unit too');
    assert.deepStrictEqual([x.layer('car').u.u_color, x.layer('car').u.u_body], [COLORS[TONE.amber], COLORS[TONE.amber]], 'the car amber too');
    assert.deepStrictEqual(x.layer('gear').color, COLORS[STEEL], 'the gear steel blue');
    const unit = x.layer('gapUnit'), num = x.layer('gap');
    assert(unit.x > num.x + 40 && unit.x < num.x + 60, 'the unit right after "34", ' + unit.x);
    const before = x.cr().calls.length;
    x.r._draw();
    assert.strictEqual(x.cr().calls.length, before, 'nothing changed: nothing sent');
    x.send({ blindLeft: true });
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapRule', 'gapUnit', 'gear', 'gearLine', 'glowL', 'rel', 'relIcon'], 'the glow without waiting for the tick');
    assert.deepStrictEqual(x.layer('glowL').u.u_side, [0]);
    assert.deepStrictEqual(x.layer('glowR').u.u_side, [1]);
    x.send({ blindLeft: false, gapM: null, aheadId: null });
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapUnit', 'gear', 'gearLine'], 'the radar lost it a moment: held, its speed blank');
    x.send({}, 1600);
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['gear', 'gearLine']);
    x.r.setEnabled(false);
});

test('drawing: modern car widget shows headway then metres; missing or stale speed falls back', async () => {
    const x = rig('hud:800x480');
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.send({ stage: 'S', gear: 5, gapM: 40, aheadId: 1, gapAt: 0, speedKmh: 90, speedAt: 0 });
    x.r._draw();
    assert.deepStrictEqual([x.layer('gear').text, x.layer('gap').text, x.layer('gapUnit').text, x.layer('gapM').text], ['S5', '1.6', 's', '40 m']);
    assert.deepStrictEqual(x.layer('gap').color, COLORS[SAFE], 'a safe gap green');
    assert.deepStrictEqual([x.layer('car').u.u_color, x.layer('car').u.u_body], [COLORS[SAFE], COLORS[TONE.white]], 'the car white on green road');
    assert.deepStrictEqual([x.layer('gearLine').visible, x.layer('gapM').visible, x.layer('gapRule').visible], [1, 1, 1]);
    assert.strictEqual(x.layer('relIcon').visible, 0);
    x.advance(2100);
    x.r._draw();
    assert.deepStrictEqual([x.layer('gap').text, x.layer('gapUnit').text], ['40', 'm']);
    assert.deepStrictEqual([x.layer('rel').visible, x.layer('gapM').visible, x.layer('gapRule').visible], [0, 0, 0]);
    x.r.setEnabled(false);
});

test('drawing: Sport: rev band, big gear, rpm, g, the car ahead, temperatures', async () => {
    const x = rig('hud:800x480');
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.send({ mode: 'sport', stage: 'D', gear: 3, rpm: 5000, oilC: 100, coolantC: 92, gLat: 0.3, gLong: 0.1, gapM: 25, aheadId: 1 });
    x.r._draw();
    assert.deepStrictEqual(x.shown(), SHOWS.sport.slice().sort());
    assert.deepStrictEqual([x.layer('big').text, x.layer('rpm').text, x.layer('gText').text, x.layer('sportGap').text, x.layer('temps').text],
        ['D3', '5000 rpm', '0.32 g', '25 m', 'OIL 100°   H2O 92°']);
    assert(Math.abs(x.layer('rev').u.u_rev[0] - 5000 / 7000) < 1e-9);
    assert.deepStrictEqual(x.layer('rev').u.u_red, [0.86]);
    x.send({ oilC: 50 });
    x.r._draw();
    assert.deepStrictEqual(x.layer('temps').color, COLORS[TONE.amber], 'cold oil: amber');
    x.send({ mode: 'comfort' });
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapUnit', 'gear', 'gearLine'], 'back to comfort');
    x.r.setEnabled(false);
});

test('drawing: the HUD map beside the readouts; a route guiding BMW\'s arrows: everything but the blind spot steps aside', async () => {
    const x = rig('hud:800x480', { hud: 1, hud_state: 'showing' });
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.send({ stage: 'D', gear: 2, gapM: 30, aheadId: 1, blindRight: true });
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapUnit', 'gear', 'gearLine', 'glowR'], 'the map in the guidance\'s place: the readouts stay');
    assert.strictEqual(hudMapShown({ hud: 1, hud_state: 'showing', hud_standby: 1 }), false, 'between junctions');
    assert.strictEqual(hudMapShown({ hud: 1, hud_state: 'showing', bmw_route: 1 }), false, 'BMW\'s route');
    assert.strictEqual(hudMapShown({ hud: 0, hud_state: 'showing' }), false, 'map not on the HUD');
    assert.strictEqual(hudMapShown(null), false, 'no waze-on-cluster');
    x.st.value = { hud: 1, hud_state: 'showing', hud_standby: 1, guiding: 1 };
    await until('aside', () => x.shown().indexOf('gear') < 0, 2500);
    assert.deepStrictEqual(x.shown(), ['glowR'], 'between junctions while a route guides with nothing to draw: BMW\'s arrows have the HUD');
    x.st.value = { hud: 1, hud_state: 'showing', hud_standby: 1 };
    await until('the route over', () => !x.shown().includes('navArrow') && x.shown().includes('gear') && !x.shown().includes('navArrow'), 2500);
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapUnit', 'gear', 'gearLine', 'glowR']);
    x.st.value = { hud: 0, hud_state: 'off', bmw_route: 1 };
    await until('BMW\'s own route', () => x.shown().indexOf('gear') < 0, 2500);
    assert.deepStrictEqual([stepAside({ guiding: 1 }), stepAside({ bmw_route: 1 }), stepAside({ hud: 0 }), stepAside(null)],
        [true, true, false, false]);
    const n = { kind: 'right', dist: '300 m', road: 'Main St' };
    assert.deepStrictEqual([stepAside({ guiding: 1, nav: n }), stepAside({ bmw_route: 1, nav: n }),
        stepAside({ guiding: 1, nav: n, hud: 1, hud_state: 'showing' }), stepAside({ guiding: 1, nav: { kind: 'warp' } }),
        stepAside({ guiding: 1, hud: 1, hud_state: 'showing' })],
    [false, true, false, true, false], 'BMW routes yield, supported phone manoeuvres stay');
    x.r.setEnabled(false);
});

test('route guidance: a manoeuvre read from the status, checked', () => {
    assert.strictEqual(nav.navOf(null), null);
    assert.strictEqual(nav.navOf({ guiding: 1 }), null);
    assert.strictEqual(nav.navOf({ nav: { kind: 'teleport' } }), null, 'a kind not known');
    const n = nav.navOf({ nav: { kind: 'roundabout', dist: '250 m', road: 'N7', exit: 450, cw: 1, roads: [-90, 'x', 270, 0],
        angle: -200, then: 'left', then_exit: 0, then_dist: '1.2 km', arrival: '14:05' } });
    assert.deepStrictEqual([n.kind, n.dist, n.road, n.exit, n.cw, n.angle, n.roads, n.then, n.thenDist],
        ['roundabout', '250 m', 'N7', 90, true, 160, [-90, -90, 0], 'left', '1.2 km']);
    assert.strictEqual(nav.navOf({ nav: { kind: 'left', then: 'nowhere' } }).then, null);
});

test('route guidance: every kind its own arrow; turns at the junction\'s angle; roundabouts their exit and way round', () => {
    const u = (o) => nav.arrowUniforms(Object.assign({ dist: '', road: '', exit: 0, cw: false, angle: null, roads: [] }, o));
    const deg = (r) => Math.round(r * 180 / Math.PI);
    nav.KINDS.forEach((k, i) => assert.deepStrictEqual(u({ kind: k }).u_kind, [i], k));
    assert.deepStrictEqual([u({ kind: 'left' }), u({ kind: 'slight_right' }), u({ kind: 'sharp_left' }), u({ kind: 'straight' })]
        .map((x) => deg(x.u_a[0])), [-90, 40, -140, 0], 'each turn its own angle where the phone gives none');
    assert.strictEqual(deg(u({ kind: 'right', angle: 70 }).u_a[0]), 70, 'the phone\'s angle');
    assert.strictEqual(deg(u({ kind: 'right', angle: -60 }).u_a[0]), 90, 'an angle on the wrong side: not used');
    const right = u({ kind: 'right', roads: [-90, 0, 90, 180] });
    assert.deepStrictEqual(right.u_r0.concat(right.u_r1).filter((r) => r !== nav.NONE).map(deg), [-90, 0],
        'the other roads grey, not the one taken or the one come from');
    assert.deepStrictEqual(u({ kind: 'left' }).u_r0.filter((r) => r !== nav.NONE).map(deg), [], 'no roads said: no fabricated geometry');
    const ra = u({ kind: 'roundabout', exit: -90, cw: true, roads: [-90, 0, 90] });
    assert.deepStrictEqual([deg(ra.u_a[0]), ra.u_cw[0], ra.u_r0.filter((r) => r !== nav.NONE).map(deg)], [-90, 1, [0, 90]],
        'Irish roundabout: clockwise, the first exit left, the others grey');
    assert.deepStrictEqual(u({ kind: 'roundabout', exit: 180 }).u_a.map(deg), [180], 'all the way round');
    assert.strictEqual(u({ kind: 'roundabout', exit: 45, roads: Array.from({ length: 12 }, (_, i) => i * 30 - 150) }).u_r1.length, 4,
        'at most eight roads');
    assert.deepStrictEqual(nav.FAKE.map((f) => f.kind).filter((k, i, a) => a.indexOf(k) === i).sort(),
        nav.KINDS.filter((k) => k !== 'other').sort(), 'the test shows every kind');
});

test('route guidance: lanes read from the status, checked; as the lane shader takes them', () => {
    assert.deepStrictEqual(nav.lanesOf([{ s: 2, a: [0, 45], h: 45 }, { s: 0, a: [-90] }, { s: 1, a: [] }]),
        [{ s: 2, a: [0, 45], h: 45 }, { s: 0, a: [-90], h: null }, { s: 1, a: [], h: null }]);
    [null, [], 'x', [{ s: 3, a: [0] }], [{ s: 1, a: [200] }], [{ s: 1, a: [0, 0, 0, 0, 0] }], [{ s: 1, a: [0], h: 'x' }],
        Array.from({ length: 13 }, () => ({ s: 1, a: [0] }))].forEach((l) => assert.deepStrictEqual(nav.lanesOf(l), [], JSON.stringify(l)));
    assert.deepStrictEqual(nav.navOf({ nav: { kind: 'left', lanes: [{ s: 2, a: [-90] }] } }).lanes, [{ s: 2, a: [-90], h: null }]);
    assert.deepStrictEqual(nav.navOf({ nav: { kind: 'left' } }).lanes, [], 'none said: none drawn');
    const u = nav.laneUniforms([{ s: 2, a: [0, 45], h: 45 }, { s: 0, a: [-90], h: null }]);
    assert.deepStrictEqual(u.u_n, [2]);
    assert.strictEqual(u.u_ang.length, 48);
    assert.deepStrictEqual(u.u_ang.slice(0, 8), [0, 45, nav.NO_ANGLE, nav.NO_ANGLE, -90, nav.NO_ANGLE, nav.NO_ANGLE, nav.NO_ANGLE]);
    assert.deepStrictEqual(u.u_meta.slice(0, 8), [2, 45, 0, 0, 0, nav.NO_ANGLE, 0, 0]);
    assert(nav.FAKE.filter((f) => f.lanes).length >= 6, 'the test shows lanes at several manoeuvres');
    assert.deepStrictEqual(nav.lanesOf([{ s: 2, a: [0], h: 90 }]), [], 'highlight must be one of the lane arrows');
    assert(!nav.canDraw(nav.navOf({ nav: { kind: 'exit_left' } })), 'factory exit guidance without lanes');
    assert(!nav.canDraw(nav.navOf({ nav: { kind: 'other' } })), 'unknown never claimed');
    assert(nav.canDraw(nav.navOf({ nav: { kind: 'on_ramp', lanes: [{ s: 2, a: [0], h: 0 }] } })));
    assert(stepAside({ guiding: 1, nav_live: 1, nav: { kind: 'keep_right' } }), 'factory fork without lanes');
});

test('route guidance: distances, the countdown bar, road names the font can draw', () => {
    assert.deepStrictEqual(['250 m', '1.2 km', '1,5 km', '0.3 mi', '500 ft', 'soon', ''].map(nav.metres),
        [250, 1200, 1500, 0.3 * 1609.344, 152.4, null, null]);
    assert.deepStrictEqual(['900 m', '800 m', '200 m', '0 m', 'x'].map(nav.barFill), [null, 0, 0.75, 1, null]);
    const fonts = {};
    const data = require('../src/hud_font_data.js');
    Object.keys(data).forEach((k) => {
        fonts[k] = text.Font.fromGlyphs(data[k].line, data[k].glyphs.map((g) => ({ code: g[0], w: g[1], h: g[2], left: g[3],
            top: g[4], advance: g[5], pixels: Buffer.alloc(g[1] * g[2]) })));
    });
    assert.strictEqual(nav.drawable(fonts.road, 'Sráid an Chéipéil'), 'Sráid an Chéipéil', 'Irish accents drawn');
    assert.strictEqual(nav.drawable(fonts.road, 'Łódź Straße'), 'Łódź Straße');
    assert.strictEqual(nav.drawable(fonts.dist, '1.2'), '1.2');
    assert.strictEqual(nav.drawable(fonts.unit, 'km'), 'km');
    assert.deepStrictEqual(['210 m', '1.2 km', '1,5 km', '15.5 s', '24', 'soon', ''].map(splitUnit),
        [{ n: '210', unit: 'm' }, { n: '1.2', unit: 'km' }, { n: '1,5', unit: 'km' }, { n: '15.5', unit: 's' }, { n: '24', unit: '' },
            { n: 'soon', unit: '' }, { n: '', unit: '' }]);
    assert.strictEqual(nav.drawable(fonts.small, '450 ft'), '450 ft');
    assert.strictEqual(nav.drawable(fonts.road, 'Ǻ北'), 'A', 'a letter it lacks: without its accent, else left out');
    const long = nav.fit(fonts.road, 'Bóthar na Trá agus an Chuain Mhóir Thiar', 228);
    assert(long.endsWith('\u2026') && fonts.road.measure(long, fonts.road.lineHeight, 0).width <= 228, long);
    assert.strictEqual(nav.fit(fonts.road, '  Main   St ', 228), 'Main St');
});

test('drawing: a route guiding with a manoeuvre: the readouts stay, the arrow, distance, road and next turn above', async () => {
    const st = { guiding: 1, nav: { kind: 'roundabout', dist: '200 m', road: 'Galway Road', exit: 90, cw: 1, roads: [-90, 0],
        then: 'left', then_exit: 0, then_dist: '450 m' } };
    const x = rig('hud:800x480', st);
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.send({ stage: 'D', gear: 4, mode: 'comfort', gapM: 30, aheadId: 1 });
    await until('drawn', () => x.shown().indexOf('navArrow') >= 0, 2500);
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapUnit', 'gear', 'gearLine', 'navArrow', 'navBar', 'navDist', 'navRoad', 'navUnit']);
    assert.deepStrictEqual([x.layer('navDist').text, x.layer('navUnit').text, x.layer('navRoad').text], ['200', 'm', 'Galway Road']);
    assert.deepStrictEqual([x.layer('navUnit').color, x.layer('navRoad').color], [COLORS[ACCENT], COLORS[SUB]], 'the unit blue, the road grey');
    assert.deepStrictEqual(x.layer('navBar').u.u_fill, [0.75], '200 m of 800: three quarters full');
    assert(x.layer('navUnit').x > x.layer('navDist').x + 60 && x.layer('navUnit').x < x.layer('navDist').x + 110, 'the unit right after "200"');
    assert.deepStrictEqual([x.layer('navArrow').u.u_kind, x.layer('navArrow').u.u_cw, x.layer('navArrow').u.u_small], [[13], [1], [0]]);
    assert(!x.r._layers.navThen && !x.r._layers.navThenDist, 'no secondary turn layers');
    assert.deepStrictEqual([x.layer('navArrow').x, x.layer('navArrow').w], [LAYOUT.navArrow.x, LAYOUT.navArrow.w]);
    /* Sport: smaller, where the rev band was; the road and the next turn left out */
    x.send({ mode: 'sport', gear: 3, rpm: 5000 });
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapUnit', 'gear', 'gearLine', 'navArrow', 'navBar', 'navDist', 'navRoad', 'navUnit']);
    assert.deepStrictEqual([x.layer('navArrow').x, x.layer('navArrow').w], [LAYOUT.navArrow.x, LAYOUT.navArrow.w]);
    x.send({ mode: 'comfort' });
    x.r._draw();
    assert.deepStrictEqual([x.layer('navArrow').w], [LAYOUT.navArrow.w], 'back in comfort, back in place');
    /* far off: no bar; no next turn known: none drawn */
    x.st.value = { guiding: 1, nav: { kind: 'keep_left', dist: '2.5 km', road: 'M50' } };
    await until('factory fork fallback', () => !x.shown().includes('navArrow'), 2500);
    assert.deepStrictEqual(x.shown(), []);
    /* the lanes, where the phone says them */
    x.st.value = { guiding: 1, nav: { kind: 'keep_left', dist: '2.5 km', road: 'M50',
        lanes: [{ s: 2, a: [-20], h: -20 }, { s: 1, a: [-20, 0] }, { s: 0, a: [0] }] } };
    await until('the lanes', () => x.shown().indexOf('navLanes') >= 0, 2500);
    assert.deepStrictEqual([x.layer('navLanes').u.u_n, x.layer('navLanes').u.u_ang.slice(0, 2), x.layer('navLanes').u.u_meta.slice(0, 2)],
        [[3], [-20, nav.NO_ANGLE], [2, -20]]);
    assert(Math.abs(x.layer('navLanes').u.u_aspect[0] - LAYOUT.navLanes.w / LAYOUT.navLanes.h) < 1e-9);
    assert.deepStrictEqual([x.layer('navLanes').x, x.layer('navLanes').y], [LAYOUT.navLanes.x, LAYOUT.navLanes.y]);
    /* the junction map on the HUD: it has the guidance's place, the readouts stay beside it */
    x.st.value = { guiding: 1, hud: 1, hud_state: 'showing', nav: st.nav };
    await until('the map', () => x.r._mapShown, 2500);
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapUnit', 'gear', 'gearLine', 'navArrow', 'navBar', 'navDist', 'navRoad', 'navUnit']);
    assert.strictEqual(x.layer('navArrow').hud_nav_arrow, 1, 'renderer suspends arrows, not the app');
    /* the route over */
    x.st.value = {};
    await until('the route over', () => !x.shown().includes('navArrow') && x.shown().includes('gear'), 2500);
    assert.deepStrictEqual(x.shown(), ['car', 'gap', 'gapUnit', 'gear', 'gearLine']);
    x.r.setEnabled(false);
});

test('drawing: live navigation holds the HUD (BMW\'s arrows give way), with our arrow or the map; previews never', async () => {
    const x = rig('hud:800x480', { guiding: 1, nav_live: 1, nav: { kind: 'left', dist: '200 m' } });
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.send({ stage: 'D', gear: 4, mode: 'comfort' });
    await until('navigation claim', () => x.layer('navClaim').hud_nav_claim === 1, 2500);
    assert.strictEqual(x.layer('navClaim').visible, 1);
    const count = () => x.cr().calls.filter((c) => c[0] === 'set' && c[2].hud_nav_claim === 1).length;
    const before = count();
    await until('lease renewed without a new manoeuvre', () => count() > before, 2500);
    x.st.value = { guiding: 1, nav_live: 0, nav: { kind: 'right', dist: '300 m' } };
    await until('preview does not claim', () => x.layer('navClaim').hud_nav_claim === 0, 2500);
    assert(!x.shown().includes('navArrow'), 'non-live route yields');
    x.st.value = { guiding: 1, nav_live: 1, nav: { kind: 'other', dist: '300 m' } };
    await sleep(1100);
    assert.strictEqual(x.layer('navClaim').hud_nav_claim, 0, 'unknown yields');
    assert(!x.shown().includes('navArrow'), 'unknown never drawn as straight');
    x.st.value = { guiding: 1, nav_live: 1, hud: 1, hud_state: 'showing', nav: { kind: 'roundabout', dist: '120 m' } };
    await until('the map', () => x.layer('navClaim').hud_nav_claim === 1 && x.r._mapShown, 2500);
    assert(x.shown().includes('navArrow'), 'arrow remains available to compositor');
    assert.strictEqual(x.layer('navArrow').hud_nav_arrow, 1);
    x.st.value = { guiding: 1, nav_live: 1, hud: 1, hud_state: 'standby', nav: { kind: 'roundabout', dist: '90 m' } };
    await until('map gone', () => !x.r._mapShown, 2500);
    assert.strictEqual(x.layer('navClaim').hud_nav_claim, 1, 'claim held across visual handoff');
    assert.strictEqual(x.layer('navClaim').hud_nav_claim, 1, 'the map shows the junction: the HUD still held');
    x.st.value = { guiding: 1, nav_live: 1 };
    await until('nothing to draw: let go', () => x.layer('navClaim').hud_nav_claim === 0, 2500);
    x.r.setEnabled(false);
});

test('drawing: elements fade in and out; one shown again mid-fade comes back from where it was', async () => {
    const x = rig('hud:800x480');
    const anims = [];
    x.r._fadeMs = 200;
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.cr().animate = (ref, o) => { anims.push(Object.assign({ ref: ref }, o)); return o.anim || anims.length; };
    x.cr().curves = true;
    x.send({ stage: 'D', gear: 4, mode: 'comfort' });
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['gear', 'gearLine']);
    const a = anims.filter((m) => m.ref === x.r._layers.gear.ref);
    assert.strictEqual(a.length, 1);
    assert.deepStrictEqual([a[0].property, a[0].name, a[0].keys[0][4], a[0].keys[1][4], a[0].keys[1][0]], ['uniform', 'u_color', 0, 1, 200],
        'the gear fades in');
    x.advance(250);
    x.send({ stage: 'P', gear: 0 });
    x.send({ stage: null, gear: null });
    x.r._draw();
    assert.deepStrictEqual(x.shown(), ['gear', 'gearLine'], 'still shown while it fades out');
    const out = anims.filter((m) => m.ref === x.r._layers.gear.ref).pop();
    assert.deepStrictEqual([out.keys[0][4], out.keys[1][4]], [1, 0], 'fading out');
    await sleep(300);
    assert.deepStrictEqual(x.shown(), [], 'hidden once faded');
    /* shown again halfway through a fade out: back up from where it was, over what is left */
    x.send({ stage: 'D', gear: 3 });
    x.r._draw();
    x.advance(250);
    x.send({ stage: null, gear: null });
    x.r._draw();
    x.advance(100);
    x.send({ stage: 'D', gear: 3 });
    x.r._draw();
    const back = anims.filter((m) => m.ref === x.r._layers.gear.ref).pop();
    assert.deepStrictEqual([back.keys[0][4], back.keys[1][4], back.keys[1][0]], [0.5, 1, 100]);
    assert.deepStrictEqual(x.shown(), ['gear', 'gearLine']);
    /* A real warning is immediate, never an animated decoration. */
    x.send({ blindRight: true });
    assert.strictEqual(x.layer('glowR').visible, 1);
    assert.deepStrictEqual(x.layer('glowR').u.u_alpha, [1]);
    assert(!anims.some((m) => m.ref === x.r._layers.glowR.ref));
    x.r.setEnabled(false);
});

test('drawing: the F Series HUD (480x240): the layout scaled; a hello without a HUD: nothing', async () => {
    assert.deepStrictEqual(hudSize('map:1088x480,hud:480x240'), { w: 480, h: 240 });
    assert.strictEqual(hudSize('map:1088x480,panel:1920x720'), null);
    const x = rig('hud:480x240');
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    const g = x.layer('glowR');
    assert.deepStrictEqual([g.x, g.y, g.w, g.h], [389, 98, 24, 22]);
    assert.strictEqual(x.layer('gap').h, Math.round(x.r._fonts.mid.lineHeight * 0.5), 'a text as high as its font\'s line, scaled');
    assert.strictEqual(x.layer('gapUnit').h, Math.round(x.r._fonts.unit.lineHeight * 0.5), 'its unit too');
    x.r.setEnabled(false);
    const y = rig('map:1088x480');
    y.r.setEnabled(true);
    await until('no HUD', () => y.r.state() === 'no-hud');
    y.r.setEnabled(false);
});

test('drawing: the baked fonts decode and fit their atlases', () => {
    const data = require('../src/hud_font_data.js');
    Object.keys(data).forEach((name) => {
        const f = data[name];
        const font = text.Font.fromGlyphs(f.line, f.glyphs.map((g) => ({ code: g[0], w: g[1], h: g[2], left: g[3], top: g[4],
            advance: g[5], pixels: Buffer.alloc(g[1] * g[2]) })));
        f.glyphs.forEach((g) => {
            assert.strictEqual(Buffer.from(g[6], 'base64').length, Math.ceil(g[1] * g[2] / 2), `${name} ${g[0]}: its pixels`);
            assert(g[4] >= 0 && g[4] + g[2] <= f.line, `${name} ${g[0]}: inside the line`);
        });
        assert(font.w <= 2048 && font.h <= 2048);
    });
    /* every character the readouts draw is in the font that draws it */
    const has = (name, s) => Array.from(s).every((c) => data[name].glyphs.some((g) => g[0] === c.codePointAt(0)));
    assert(has('mid', '123 1.6 9.5'));
    assert(has('gear', 'D4 S5 M3 P R N'));
    assert(has('unit', 'm km mi ft yd s'));
    assert(has('tiny', '44 m 12 km/h 450 ft'));
    assert(has('big', '0123456789PRNDSM'));
    assert(has('small', '1.6 s 12 km/h +− 6030 rpm 0.32 g OIL 100° H2O 92° 25 m 1.2 km 450 ft'));
    assert(has('dist', '250 1.2 0,3 500 200'));
    Object.keys(data).forEach((name) => assert(data[name].base > 0 && data[name].base < data[name].line, `${name}: its baseline`));
});

test('drawing: the copies of cluster-render\'s client are the service\'s own', () => {
    const js = path.join(__dirname, '..', '..', '..', 'native', 'cluster-render', 'js');
    ['cluster_render_client.js', 'cluster_render_text.js'].forEach((f) =>
        assert(fs.readFileSync(path.join(__dirname, '..', 'src', f)).equals(fs.readFileSync(path.join(js, f))),
            `src/${f} differs from native/cluster-render/js/${f}: copy it again`));
});

test('setting: on until switched off, kept in the first folder that takes it', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'woc-hud-'));
    const none = path.join(d, 'missing', 'deeper');
    let s = new HudSetting({ dirs: [none, d] });
    assert.strictEqual(s.on, true);
    assert.strictEqual(s.set(false), true);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(d, 'hud_readouts.json'), 'utf8')), { on: false, layout: lay.normalize(null) });
    assert.strictEqual(s.setLayout(lay.move(s.layout, 'gear', 20, -10)), true);
    s = new HudSetting({ dirs: [none, d] });
    assert.strictEqual(s.on, false, 'read back');
    assert.deepStrictEqual(s.layout.gear, { x: 20, y: -10 }, 'the layout read back');
    assert.strictEqual(s.on, false, 'the switch kept beside it');
    fs.writeFileSync(path.join(d, 'hud_readouts.json'), JSON.stringify({ on: true }));
    assert.deepStrictEqual(new HudSetting({ dirs: [d] }).layout, lay.normalize(null), 'a file from before the layout: every element where it was');
    fs.writeFileSync(path.join(d, 'hud_readouts.json'), 'nonsense');
    assert.strictEqual(new HudSetting({ dirs: [d] }).on, true, 'an unreadable file: on');
});

test('layout: every element at 0 by default; a move kept within its limits; a reset; the left glow mirrored', () => {
    const none = lay.normalize(null);
    assert.deepStrictEqual(Object.keys(none), lay.ELEMENTS.map((e) => e.id));
    Object.values(none).forEach((o) => assert.deepStrictEqual(o, { x: 0, y: 0 }));
    assert.deepStrictEqual(lay.normalize({ gear: { x: 'a', y: 12.4 }, ahead: { x: 9999, y: -9999 }, nope: { x: 1 } }).gear, { x: 0, y: 12 });
    assert.deepStrictEqual(lay.normalize({ ahead: { x: 9999, y: -9999 } }).ahead, { x: lay.MAX_X, y: -lay.MAX_Y });
    let off = lay.move(none, 'ahead', -30, 10);
    off = lay.move(off, 'blind', 20, -4);
    assert.deepStrictEqual(off.ahead, { x: -30, y: 10 });
    assert.deepStrictEqual(lay.move(off, 'nothing', 5, 5), off, 'an unknown element: nothing moves');
    assert.deepStrictEqual(none.gear, { x: 0, y: 0 }, 'a move gives a new object');
    /* The speed rail is fixed even when gear and car move independently. */
    assert.deepStrictEqual(lay.place('gearLine', LAYOUT.gearLine, lay.move(off, 'gear', 30, 40)), {x: 336, y: 329});
    Object.keys(LAYOUT).forEach((n) => assert(lay.elementOf(n), `${n} is in an element`));
    assert.deepStrictEqual(lay.place('gap', LAYOUT.gap, off), { x: LAYOUT.gap.x - 30, y: LAYOUT.gap.y + 10 });
    assert.deepStrictEqual(lay.place('car', LAYOUT.car, off), { x: LAYOUT.car.x - 30, y: LAYOUT.car.y + 10 }, 'the car ahead moves as one');
    assert.deepStrictEqual(lay.place('glowR', LAYOUT.glowR, off), { x: LAYOUT.glowR.x + 20, y: LAYOUT.glowR.y - 4 });
    assert.deepStrictEqual(lay.place('glowL', LAYOUT.glowL, off), { x: LAYOUT.glowL.x - 20, y: LAYOUT.glowL.y - 4 }, 'the glows apart');
    assert.deepStrictEqual(lay.reset(off, 'ahead').ahead, { x: 0, y: 0 });
    assert.deepStrictEqual(lay.reset(off, 'ahead').blind, { x: 20, y: -4 }, 'the others kept');
    assert.deepStrictEqual(lay.reset(off, null), none);
});

test('layout: the test\'s made-up car shows every state: closing amber and red, pulling away, the red band, both glows', () => {
    const m = new HudModel();
    const rels = new Set(), tones = new Set();
    for (let t = 0; t <= 24000; t += 100) {
        m.update(lay.fakeCar(t, 'comfort'), t);
        const a = m.view(false).ahead;
        if (a && a.rel) { rels.add(a.dir); tones.add(a.tone); }
        const v = m.view(false);
        assert(/^D[3-6]$/.test(v.gear), v.gear);
    }
    assert(rels.has(1) && rels.has(-1), [...rels].join());
    assert(tones.has(TONE.amber) && tones.has(TONE.red), 'amber and red');
    const s = new HudModel();
    let red = false, tempTones = new Set(), left = false, right = false;
    for (let t = 0; t <= 24000; t += 100) {
        s.update(lay.fakeCar(t, 'sport'), t);
        const v = s.view(false);
        assert.strictEqual(v.mode, 'sport');
        if (v.rev >= 0.86) red = true;
        tempTones.add(v.oil.tone);
        left = left || v.blind.left;
        right = right || v.blind.right;
        assert(v.g.known && Math.abs(v.g.x) <= 1);
    }
    assert(red, 'the rpm into the red');
    assert(tempTones.has(TONE.amber) && tempTones.has(TONE.red) && tempTones.has(TONE.white), 'the oil cold, warm and hot');
    assert(left && right, 'both glows');
});

test('drawing: the layers where the layout says, moved at once when it changes, scaled on a smaller HUD', async () => {
    const x = rig('hud:800x480', null, lay.move(lay.normalize(null), 'gear', 30, -20));
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    assert.deepStrictEqual([x.layer('gear').x, x.layer('gear').y], [LAYOUT.gear.x + 30, ty('gear') - 20], 'built where it was moved to');
    assert.deepStrictEqual([x.layer('gap').x, x.layer('gap').y], [LAYOUT.gap.x, ty('gap')]);
    const before = x.cr().calls.length;
    x.r.setOffsets(lay.move(lay.move(x.r.offsets(), 'ahead', -10, -6), 'blind', 0, 8));
    const sets = x.cr().calls.slice(before).filter((c) => c[0] === 'set' && c[2].x !== undefined);
    assert.deepStrictEqual(sets.map((c) => Object.keys(x.r._layers).find((n) => x.r._layers[n].ref === c[1])).sort(),
        ['car', 'gap', 'gapM', 'gapRule', 'gapUnit', 'glowL', 'glowR', 'rel', 'relIcon'], 'only what moved is sent');
    assert.deepStrictEqual([x.layer('car').x, x.layer('car').y], [LAYOUT.car.x - 10, LAYOUT.car.y - 6]);
    assert.deepStrictEqual([x.layer('glowL').y, x.layer('glowR').y], [LAYOUT.glowL.y + 8, LAYOUT.glowR.y + 8]);
    /* the glows sit at the visible HUD's edges: moved outward, they stay where they are seen */
    x.r.setOffsets(lay.move(x.r.offsets(), 'blind', 8, 0));
    assert.deepStrictEqual([x.layer('glowL').x, x.layer('glowR').x], [LAYOUT.glowL.x, LAYOUT.glowR.x]);
    /* nothing moved below what the driver sees */
    x.r.setOffsets(lay.move(x.r.offsets(), 'ahead', 0, 40));
    assert(x.layer('rel').y + x.layer('rel').h <= 380 && x.layer('car').y + x.layer('car').h <= 380);
    x.r.setOffsets(lay.move(lay.move(x.r.offsets(), 'ahead', 0, -40), 'blind', -8, 0));
    assert.deepStrictEqual([x.layer('gear').x, x.layer('gear').y], [LAYOUT.gear.x + 30, ty('gear') - 20], 'the gear kept');
    const n = x.cr().calls.length;
    x.r.setOffsets(x.r.offsets());
    assert.strictEqual(x.cr().calls.length, n, 'the same layout again: nothing sent');
    x.r.setEnabled(false);
    const f = rig('hud:480x240', null, lay.move(lay.normalize(null), 'gear', 30, -20));
    f.r.setEnabled(true);
    await until('ready', () => f.r.state() === 'waiting');
    assert.deepStrictEqual([f.layer('gear').x, f.layer('gear').y], [Math.round((LAYOUT.gear.x + 30) * 0.6), Math.round((ty('gear') - 20) * 0.5)]);
    f.r.setEnabled(false);
});

test('drawing: the test shows a view with made-up values, the switch off and a route guiding; ending it lets go', async () => {
    const x = rig('hud:800x480', { hud: 1, hud_state: 'showing', hud_standby: 1, guiding: 1 });
    const seen = [];
    x.r.on('test', (v) => seen.push(v));
    x.r.setTest('comfort');
    assert.strictEqual(x.r.testView(), 'comfort');
    await until('the test shown', () => x.shown().indexOf('gear') >= 0, 2000);
    assert.strictEqual(x.signals.started, true, 'the car still read while it runs');
    for (let i = 0; i < 10; i++) { x.advance(300); await sleep(110); }
    assert(['car', 'gap', 'gapUnit', 'gear', 'rel', 'navArrow', 'navDist', 'navRoad'].every((n) => x.shown().indexOf(n) >= 0), x.shown().join());
    assert(/^\d+\.\d$/.test(x.layer('gap').text) && x.layer('gapUnit').text === 's', x.layer('gap').text);
    assert(/^D[3-6]$/.test(x.layer('gear').text), 'comfort\'s gear');
    x.r.setTest('sport');
    for (let i = 0; i < 4; i++) { x.advance(300); await sleep(110); }
    assert(['big', 'g', 'gText', 'navArrow', 'navDist', 'rpm', 'sportGap', 'temps'].every((n) => x.shown().indexOf(n) >= 0), x.shown().join());
    assert.strictEqual(x.shown().indexOf('rev'), -1, 'the guidance in the rev band\'s place');
    assert.strictEqual(x.shown().indexOf('gear'), -1, 'comfort\'s gone');
    x.r.setTest(null);
    assert.strictEqual(x.r.state(), 'off', 'the switch off: the HUD let go');
    assert.deepStrictEqual(seen, ['comfort', 'sport', null]);
    /* with the switch on, the readouts go on as before */
    const y = rig('hud:800x480', { guiding: 1 });
    y.r.setEnabled(true);
    y.r.setTest('comfort');
    await until('the test shown', () => y.shown().indexOf('gear') >= 0, 2000);
    y.r.setTest(null);
    await sleep(50);
    assert.strictEqual(y.r.state() === 'off', false, 'still running');
    assert.deepStrictEqual(y.shown(), [], 'a route guiding: aside again');
    y.r.setEnabled(false);
});

test('quiet guidance: distance thresholds, hysteresis and no invented instructions', () => {
    const n = (kind, dist, lanes) => nav.navOf({nav: {kind, dist, lanes}});
    const lanes = [{s: 2, a: [-45], h: -45}];
    assert(!nav.guidanceNear(n('straight', '200 km')));
    assert(!nav.guidanceNear(n('left', '12 km')));
    assert(nav.guidanceNear(n('left', '1.5 km')));
    assert(nav.guidanceNear(n('left', '1.6 km'), true));
    assert(!nav.guidanceNear(n('left', '1.8 km'), true));
    assert(nav.guidanceNear(n('exit_left', '3 km', lanes)));
    assert(!nav.guidanceNear(n('exit_left', '3.1 km', lanes)));
    assert(!nav.guidanceNear(n('exit_left', '200 m')));
    assert(nav.guidanceNear(n('right', '')));
    assert.strictEqual(nav.manoeuvreKey(n('right', '300 m')), nav.manoeuvreKey(n('right', '280 m')));
});

test('drawing: quiet route retains live claim, normal guidance returns near turn', async () => {
    const x = rig('hud:800x480', {guiding: 1, nav_live: 1, nav: {kind: 'straight', dist: '200 km'}});
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.send({stage: 'D', gear: 6, mode: 'comfort'});
    await until('quiet live claim', () => x.layer('navClaim').hud_nav_claim === 1 && x.shown().includes('gear'));
    assert(!x.shown().includes('navArrow'));
    assert(x.shown().includes('gear'));
    x.st.value = {guiding: 1, nav_live: 1, nav: {kind: 'right', dist: '900 m', road: 'N7'}};
    await until('near turn', () => x.shown().includes('navArrow'));
    assert.strictEqual(x.layer('navClaim').hud_nav_claim, 1);
    x.st.value = {guiding: 1, nav_live: 0};
    await until('fallback', () => x.layer('navClaim').hud_nav_claim === 0);
    assert(!x.shown().includes('navArrow'));
    x.r.setEnabled(false);
});

test('drawing: navigation fades in, distance ticks are stable, new manoeuvre eases in', async () => {
    const x = rig('hud:800x480', {guiding: 1, nav_live: 1, nav: {kind: 'straight', dist: '200 km'}});
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    const anims = [];
    x.cr().animate = (ref, o) => { anims.push(Object.assign({ref}, o)); return o.anim || anims.length; };
    x.cr().curves = true;
    x.send({stage: 'D', gear: 6, mode: 'comfort'});
    x.st.value = {guiding: 1, nav_live: 1, nav: {kind: 'right', dist: '900 m', road: 'N7'}};
    await until('near', () => x.shown().includes('navArrow'));
    const arrow = () => anims.filter(a => a.ref === x.r._layers.navArrow.ref);
    assert.strictEqual(arrow().length, 1);
    assert.strictEqual(arrow()[0].interp, 'ease_in_out');
    x.advance(300);
    x.st.value = {guiding: 1, nav_live: 1, nav: {kind: 'right', dist: '880 m', road: 'N7'}};
    await until('distance changed', () => x.layer('navDist').text === '880' && x.layer('navUnit').text === 'm');
    assert.strictEqual(arrow().length, 1);
    x.st.value = {guiding: 1, nav_live: 1, nav: {kind: 'left', dist: '650 m', road: 'R1'}};
    await until('new turn', () => x.layer('navRoad').text === 'R1');
    assert.strictEqual(arrow().length, 2);
    assert.deepStrictEqual(arrow()[1].keys[0], [0, 0.30]);
    x.st.value = {guiding: 1, nav_live: 0};
    await until('fallback', () => x.layer('navClaim').hud_nav_claim === 0);
    assert(!x.shown().includes('navArrow'), 'invalid guidance hides immediately');
    x.r.setEnabled(false);
});

test('lease: repeated calculation, turn, reroute, cancellation and app shutdown', async () => {
    const silent = { nav_live: 1, nav_quiet: 1 };
    const x = rig('hud:800x480', silent);
    x.r.setEnabled(true);
    try {
        await until('calculating', () => x.r._built && x.layer('navClaim').visible);
        const first = x.cr().calls.length;
        for (let i = 0; i < 3; i++) {
            x.st.value = { nav_live: 1, nav: { kind: 'left', dist: '90 m', road: 'Road ' + i } };
            await until('turn', () => x.layer('navArrow').visible);
            x.st.value = silent;
            await until('reroute clears old arrow', () => !x.layer('navArrow').visible && !x.layer('navRoad').visible);
            assert(x.layer('navClaim').visible);
        }
        assert(!x.cr().calls.slice(first).some(c => c[0] === 'set' && c[2].hud_nav_claim === 0));
        x.st.value = { nav_live: 0 };
        await until('cancel', () => !x.layer('navClaim').visible);
        x.st.value = silent;
        await until('new phone', () => x.layer('navClaim').visible);
        const renderer = x.cr();
        x.r.setEnabled(false);
        assert(!renderer.connected);
    } finally { x.r.setEnabled(false); }
});

test('lease: stale files, malformed TTL and a daemon crash cannot renew a quiet session', () => {
    const { checkedStatus } = require('../src/hud_readouts.js');
    const st = { nav_live: 1, nav_quiet: 1, nav_ttl_ms: 750 };
    assert(!stepAside(checkedStatus(st, 749)));
    for (const age of [750, 3001, NaN, -2000]) assert(stepAside(checkedStatus(st, age)));
    for (const ttl of [0, -1, 3001, '500', null]) assert(stepAside(checkedStatus({...st, nav_ttl_ms: ttl}, 0)));
    assert(stepAside(checkedStatus({nav_live: 1, nav_quiet: 1}, 3000)));
    assert(stepAside({...st, bmw_route: 1}));
});

test('drawing: explicit empty route, split map, unknown fallback and stale state', async () => {
    const x = rig('hud:800x480', {nav_live: 1, nav_quiet: 1});
    x.r.setEnabled(true);
    try {
        await until('empty but live', () => x.r._built && x.layer('navClaim').hud_nav_claim === 1);
        assert(!x.shown().includes('navArrow'));
        x.send({mode:'sport', gapM: 30, aheadId: 3});
        x.r._draw();
        assert(x.shown().includes('gearLine') && !x.shown().includes('gear'));
        assert.strictEqual(x.layer('gearLine').w, LAYOUT.gearLine.w);
        const st = {nav_live:1, guiding:1, hud:1, hud_state:'showing', hud_split:1,
            hud_width_pct:85, hud_x:-500, hud_y:200, hud_split_safe:1, nav:{kind:'right',dist:'150 m',road:'Quay'}};
        x.st.value = st;
        await until('split', () => x.r._split);
        for (const name of ['navArrow','navRoad','navDist']) {
            const l = x.layer(name);
            assert(l.visible && l.hud_nav_arrow === 0);
            assert(l.x >= 352 || l.y + l.h <= 150);
            assert(l.x + l.w <= 400 || l.y >= 228);
        }
        const unit = x.layer('navUnit');
        assert(unit.x + unit.w <= 400, 'the distance unit stays outside the map');
        x.st.value = Object.assign({}, st, {hud_split_safe:0});
        await until('unbounded legacy layout', () => !x.r._split);
        const legacy = Object.assign({}, st, {hud_width_pct:0,hud_x:0,hud_y:0});
        delete legacy.hud_split_safe;
        x.st.value = legacy;
        await until('legacy default', () => x.r._split);
        x.st.value = Object.assign({}, st, {hud_split_safe:0});
        await until('unbounded again', () => !x.r._split);
        x.st.value = Object.assign({}, st);
        await until('bounded custom settings', () => x.r._split);
        x.st.value = Object.assign({}, st, {hud_state:'idle'});
        await until('map closed', () => !x.r._split);
        assert.strictEqual(x.layer('navArrow').x, LAYOUT.navArrow.x);
        x.cr().emit('disconnected');
        assert(!x.layer('navClaim').visible && !x.shown().includes('navArrow'));
        x.cr().emit('ready');
        assert(!x.layer('navClaim').visible, 'reconnect cannot replay the previous lease');
        await until('new poll', () => x.layer('navClaim').visible);
        x.st.value = {nav_live:1, nav_quiet:1, nav:{kind:'warp'}};
        await until('unknown yields', () => !x.layer('navClaim').visible);
        assert(!x.shown().includes('navArrow'));
        x.st.value = {nav_live:1, nav_quiet:1};
        await until('renewed', () => x.layer('navClaim').visible);
        x.advance(5000);
        x.st.value = null;
        await until('lost status', () => !x.layer('navClaim').visible);
    } finally { x.r.setEnabled(false); }
});

test('layout: demo slides, fades in both directions, yields to live map and releases resources', async () => {
    const x = rig('hud:800x480');
    x.r.setEnabled(true);
    try {
        await until('ready', () => x.r.state() === 'waiting');
        const animations = [];
        x.cr().animate = (ref, opts) => { animations.push({ref, opts}); return opts.anim || animations.length; };
        x.r.setTest('comfort');
        x.r._draw();
        assert(!x.r._layers.testMap);
        x.advance(1300);
        x.r._draw();
        const ref = x.r._layers.testMap.ref;
        const map = x.layer('testMap');
        assert.deepStrictEqual([map.x, map.y, map.w, map.h, map.visible, map.yield], [400,100,288,124,1,1]);
        assert(!map.hud_nav_claim && !map.hud_nav_map && !x.layer('navClaim').visible);
        assert.strictEqual(x.layer('navArrow').x, 150);
        assert(animations.some((a) => a.ref === ref && a.opts.keys[1][1] === 1));
        assert(animations.some((a) => a.opts.property === 'translate' && a.opts.keys[0][1] === LAYOUT.navArrow.x - 150));
        x.r.setOffsets(lay.resize(x.r.offsets(), 'rail', 'width', -20));
        assert.strictEqual(x.layer('gearLine').w, LAYOUT.gearLine.w - 20);
        x.advance(3000);
        x.r._draw();
        assert.strictEqual(x.layer('navArrow').x, LAYOUT.navArrow.x);
        assert(animations.some((a) => a.ref === ref && a.opts.keys[1][1] === 0));
        x.advance(900);
        x.r._draw();
        assert.strictEqual(x.r._fx.navArrow.to, 0);
        assert.strictEqual(x.r._fx.navRoad.to, 0);
        x.advance(2200);
        x.r._draw();
        assert.strictEqual(x.r._layers.testMap.ref, ref);
        assert.deepStrictEqual(map.u.u_kind, [1]);
        x.r._mapShown = true;
        x.r._draw();
        assert(!x.cr().layers.has(ref), 'real map removes demo');
        x.r.setTest(null);
        assert(!x.r._layers.testMap);
    } finally { x.r.setEnabled(false); }
});

test('layout: grouped settings survive individual changes, resize, reset and reload', () => {
    let v = lay.move(null, 'ahead', 5, -2);
    v = lay.resize(v, 'carIcon', 'scale', 25);
    v = lay.resize(v, 'carIcon', 'height', 3);
    v = lay.move(v, 'carIcon', -1, 1);
    const saved = lay.normalize(JSON.parse(JSON.stringify(v)));
    assert.deepStrictEqual(lay.place('car', LAYOUT.car, saved), {x: 436, y: 346, w: 50, h: 44});
    assert.deepStrictEqual(lay.place('gap', {x:566,y:320}, saved), {x:571,y:318});
    assert.deepStrictEqual(lay.reset(saved, 'carIcon').carIcon, {x: 0, y: 0});
    assert.strictEqual(lay.resize(saved, 'carIcon', 'scale', 1000).carIcon.scale, 50);
    assert.deepStrictEqual(lay.reset(saved), lay.normalize(null));
    assert.deepStrictEqual([0,1,2,3,4].map((i) => nav.demoFrame(i * 6000 + 2000).nav.kind),
        ['right','left','exit_left','roundabout','arrive']);
});

test('signals: MDrive programme tracks D to S to M to D', () => {
    const s = new sig.HudSignals({build: () => null, now: () => 1000});
    const w = s.watches();
    const gear = w.find((x) => /VehicleInformation$/.test(x[0]))[2].statusGearboxDrive;
    const program = w.find((x) => /MDrive$/.test(x[0]))[2].dataDisplayGearbox;
    const m = new HudModel();
    gear({statusActualStageDrive: 4, statusActualGearDrive: 7});
    const label = () => { m.update(s.car, 1000); return m.gear(); };
    assert.strictEqual(label(), 'D5');
    program({displayProgramGearbox: 1}); assert.strictEqual(label(), 'S5');
    gear({statusActualStageDrive: 4, statusActualGearDrive: 6}); assert.strictEqual(label(), 'S4');
    program({displayProgramGearbox: 2}); assert.strictEqual(label(), 'M4');
    program({displayProgramGearbox: 0}); assert.strictEqual(label(), 'D4');
    program({displayProgramGearbox: 1});
    gear({statusActualStageDrive: 1, statusActualGearDrive: 2}); assert.strictEqual(label(), 'P');
    gear({statusActualStageDrive: 4, statusActualGearDrive: 3}); assert.strictEqual(label(), 'D1');
});

/* the unit links only the modules mgu-app.json lists: a module the app requires and it doesn't is refused at install */
test('drawing: a text\'s fade animates its colour premultiplied, as the service draws it', async () => {
    const x = rig('hud:800x480');
    const anims = [];
    x.r._fadeMs = 200;
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.cr().animate = (ref, o) => { anims.push(Object.assign({ ref: ref }, o)); return o.anim || anims.length; };
    x.send({ stage: 'D', gear: 4, mode: 'comfort' });
    x.r._draw();
    const a = anims.filter((m) => m.ref === x.r._layers.gear.ref).pop();
    const c = x.r._fx.gear.color;
    assert.deepStrictEqual(a.keys[0].slice(1), [0, 0, 0, 0], 'from nothing, not from full brightness');
    assert.deepStrictEqual(a.keys[1].slice(1), [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]]);
    x.r.setEnabled(false);
});

test('layout: moving or growing what sits above BMW\'s speed keeps it above, not pushed onto the arrow', async () => {
    const x = rig('hud:800x480', null, lay.move(lay.normalize(null), 'nav', 0, 1));
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    const lanes = x.r._rect('navLanes', x.r._layoutOf('navLanes'));
    assert.strictEqual(lanes.x, LAYOUT.navLanes.x, 'the lanes stay left of the arrow');
    assert(lanes.y + lanes.h <= 150, 'and above the speed column');
    x.r.setEnabled(false);
    /* what is laid out beside the column still moves right of it */
    const g = rig('hud:800x480');
    g.r.setEnabled(true);
    await until('ready', () => g.r.state() === 'waiting');
    assert(g.r._rect('gear', { x: 200, y: 200, w: 100, h: 40 }).x >= 352);
    g.r.setEnabled(false);
});

test('layout: nothing drawn over anything else: the car ahead\'s two lines, the g gauge and the right glow', () => {
    /* ink rows of a text in its baked font, as text_layer.cpp places glyphs */
    const ink = (name, s) => {
        const r = LAYOUT[name], f = FONT_DATA[r.font], g = new Map(f.glyphs.map((x) => [x[0], x]));
        let top = Infinity, bottom = -Infinity;
        for (const ch of s) { const x = g.get(ch.codePointAt(0)); if (x && x[2]) { top = Math.min(top, x[4]); bottom = Math.max(bottom, x[4] + x[2]); } }
        const y = r.base - f.base;
        return [y + top, y + bottom];
    };
    const width = (name, s) => {
        const g = new Map(FONT_DATA[LAYOUT[name].font].glyphs.map((x) => [x[0], x]));
        return Array.from(s).reduce((w, ch) => w + (g.get(ch.codePointAt(0)) || [0, 0, 0, 0, 0, 0])[5], 0);
    };
    const line = LAYOUT.gearLine.y + LAYOUT.gearLine.h;
    /* the row under the line, left to right: gear, car, time gap and its unit, the hairline, the stack */
    assert(ink('gear', 'D4')[0] > line && ink('gear', 'D4')[1] <= 380, 'the gear between the line and the edge');
    assert(LAYOUT.gear.x + width('gear', 'D4') < LAYOUT.car.x, 'the gear clear of the car');
    assert(LAYOUT.car.y > line && LAYOUT.car.y + LAYOUT.car.h <= 380 && LAYOUT.car.x + LAYOUT.car.w < LAYOUT.gap.x, 'the car');
    for (const [n, u] of [['1.8', 's'], ['12.5', 's'], ['120', 'm'], ['9.5', 'm']]) {
        assert(ink('gap', n)[0] > line && ink('gap', n)[1] <= 380, `"${n}" between the line and the edge`);
        assert(ink('gapUnit', u)[1] <= 380, `its "${u}" inside the visible HUD`);
        assert(LAYOUT.gap.x + width('gap', n) + LAYOUT.gapUnit.gap + width('gapUnit', u) < LAYOUT.gapRule.x, `"${n} ${u}" clear of the hairline`);
    }
    for (const [m, rel] of [['44 m', '15 km/h'], ['120 m', '4 km/h']]) {
        assert(ink('gapM', m)[1] < ink('rel', rel)[0], `"${m}" clear of "${rel}" under it`);
        assert(ink('gapM', m)[0] > line, `"${m}" clear of the line`);
        assert(ink('rel', rel)[1] <= 380, `"${rel}" inside the visible HUD`);
        assert(LAYOUT.rel.x + width('rel', rel) <= 688, `"${rel}" inside the visible HUD`);
    }
    assert(LAYOUT.gapRule.x < LAYOUT.gapM.x && LAYOUT.gapRule.x < LAYOUT.relIcon.x, 'the hairline left of the stack');
    assert(LAYOUT.g.x + LAYOUT.g.w <= LAYOUT.glowR.x, 'the g gauge clear of the right glow');
});

test('layout: narrower blind-spot glows keep their inner edges, the pair symmetric', async () => {
    const x = rig('hud:800x480', null, lay.resize(lay.normalize(null), 'blind', 'width', -20));
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    const l = x.r._rect('glowL', x.r._layoutOf('glowL'));
    const r = x.r._rect('glowR', x.r._layoutOf('glowR'));
    assert.deepStrictEqual([l.x + l.w, l.w, r.x, r.w], [LAYOUT.glowL.x + LAYOUT.glowL.w, 20, LAYOUT.glowR.x, 20]);
    x.r.setEnabled(false);
});

test('mirror lamps: stopped and started while still connecting: one link, the old one shut down', async () => {
    const { MirrorLamps } = require('../src/hud_mirror.js');
    const made = [];
    const build = () => {
        const p = { shut: false, subs: 0, init: () => Promise.resolve(),
            sendTasuResponse: { subscribe: () => { p.subs++; return Promise.resolve(); } },
            sendTasuRequest: () => Promise.resolve({}), shutdown: () => { p.shut = true; } };
        let go;
        p.waitUntilAvailable = () => new Promise((res) => { go = res; });
        p.go = () => go();
        made.push(p);
        return Promise.resolve(p);
    };
    const m = new MirrorLamps({ build: build, onChange: () => {} });
    m.start();
    await until('first connecting', () => made.length === 1 && made[0].go);
    m.stop();
    m.start();
    await until('second connecting', () => made.length === 2);
    await sleep(10);
    made[0].go();
    made[1].go();
    await until('ready', () => m._p === made[1]);
    await sleep(10);
    assert(made[0].shut, 'the link from before the stop is shut down');
    assert(!made[1].shut && m._p === made[1]);
    m.stop();
});

test('packaging: every app module a module requires is in mgu-app.json', () => {
    const fs = require('fs');
    const path = require('path');
    const { builtinModules } = require('module');
    const dir = path.join(__dirname, '..');
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'mgu-app.json'), 'utf8'));
    const names = new Set(m.modules.map((f) => './' + path.basename(f)));
    const missing = [];
    m.modules.forEach((f) => {
        const re = /require\('([^']+)'\)/g;
        const src = fs.readFileSync(path.join(dir, f), 'utf8');
        let x;
        while ((x = re.exec(src)) !== null) {
            const n = x[1];
            if (!names.has(n) && m.sdk.indexOf(n) < 0 && builtinModules.indexOf(n) < 0) missing.push(`${f} -> ${n}`);
        }
    });
    assert.deepStrictEqual(missing, []);
    fs.readdirSync(path.join(dir, 'src')).filter((f) => /^hud_.*\.js$/.test(f))
        .forEach((f) => assert(m.modules.indexOf('src/' + f) >= 0, `src/${f} in mgu-app.json`));
});

(async () => {
    for (const [name, fn] of tests) {
        try {
            await fn();
            passed++;
            console.log('ok   ' + name);
        } catch (e) {
            console.log('FAIL ' + name + '\n' + (e && e.stack));
            process.exitCode = 1;
        }
    }
    console.log(`${passed}/${tests.length} passed`);
    process.exit(process.exitCode || 0);
})();
