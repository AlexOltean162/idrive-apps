// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The HUD readouts app: the car's signals decoded (src/signals.js), what the
 * HUD shows from them (src/model.js), how it is drawn (src/draw.js,
 * src/raster.js), when and how it goes on the HUD (src/hud.js, against a
 * fake cluster-render and a fake claim folder), the layout (src/layout.js),
 * the settings file (src/setting.js), and that the RHMI page has every
 * component the app looks up.
 *
 *   node tools/test_hud.js
 */
const assert = require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HERE = path.join(__dirname, '..');
const sig = require('../src/signals.js');
const { HudModel, TONE, AHEAD_HOLD_MS } = require('../src/model.js');
const { ELEMENTS, picture, aheadParts } = require('../src/draw.js');
const { Canvas, font, changedRows } = require('../src/raster.js');
const FONTS = require('../src/font_data.js');
const { Hud, conditionGate, hudSize, topBusy, testView, CHECK_MS, TICK_MS, FADE_MS, NO_CONDITION_MS, RETRY_MS } = require('../src/hud.js');
const lay = require('../src/layout.js');
const { Setting } = require('../src/setting.js');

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
test('signals: the cluster programme 0 is D; 1 S, 2 M', () => {
    const p = (v) => sig.clusterProgrammeOf({ displayProgramGearbox: v });
    assert.strictEqual(p(0), 'D');
    assert.strictEqual(p('0'), 'D');
    assert.strictEqual(p(1), 'S');
    assert.strictEqual(p(2), 'M');
});

test('signals: GapVehicleDrivingAhead in whole metres; an object id from 250 is no car', () => {
    assert.strictEqual(sig.gapAheadOf({ gapVehicleDrivingAhead: 42 }), 42);
    for (const gap of [252, 253, 254, 255, -1, 42.5, NaN]) {
        assert.strictEqual(sig.gapAheadOf({ gapVehicleDrivingAhead: gap }), null);
    }
    assert.strictEqual(sig.gapAheadOf({ gapVehicleDrivingAhead: 251 }), 251);
    assert.deepStrictEqual(sig.frontVehicleOf({ frontVehicleObjectID: 4, frontVehicleGapX: 800 }), { id: 4, gapM: 40 });
    assert.deepStrictEqual(sig.frontVehicleOf({ frontVehicleObjectID: 250, frontVehicleGapX: 800 }), { id: null, gapM: null });
});

test('signals: VehicleCondition by name, number or partial networks', () => {
    assert.strictEqual(sig.conditionOf({ statusConditionVehicle: 'FAHREN' }), 10);
    assert.strictEqual(sig.conditionOf({ statusConditionVehicle: 7 }), 7);
    assert.strictEqual(sig.conditionOf({ statusConditionVehicle: 'FAHRBEREITSCHAFT_HERSTELLEN' }), 8);
    assert.strictEqual(sig.conditionOf({ statusConditionVehicle: 15, controlBasePartialNetworks: 'KOM_WOHNEN' }), 5);
    assert.strictEqual(sig.conditionOf({ statusConditionVehicle: 15, controlBasePartialNetworks: 'KEINE_KOMMUNIKATION' }), 1);
    assert.strictEqual(sig.conditionOf({ statusConditionVehicle: 15 }), undefined);
    assert.strictEqual(sig.RETRY_MAX_MS <= 10000, true, 'a proxy missing at boot is tried again within 10 s');
});

function fakeProxies(have) {
    const subs = {};
    const build = (iface) => {
        if (!have[iface]) return Promise.reject(new Error('not on this unit'));
        const p = { init: () => Promise.resolve(), waitUntilAvailable: () => Promise.resolve(), shutdown() {} };
        have[iface].forEach((m) => {
            p[m] = { subscribe: (cb) => { subs[m] = cb; return Promise.resolve(); }, getValue: () => Promise.resolve(undefined) };
        });
        return Promise.resolve(p);
    };
    return { build, subs };
}

test('signals: the condition, a D3 with no programme, and the gap sources\' ratio logged', async () => {
    const logs = [];
    const f = fakeProxies({
        'de.bmw.infrastructure.VehicleCondition': ['VehicleCondition', 'vehicleConditionNoCrc'],
        'de.bmw.infrastructure.VehicleInformation': ['statusGearboxDrive', 'DataPowerTrain2'],
        'de.bmw.dass.GapVehicleAhead': ['DataFrontVehicle', 'GapVehicleDrivingAhead'],
    });
    const s = new sig.HudSignals({ build: f.build, log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) } });
    s.start();
    await until('subscribed', () => f.subs.VehicleCondition && f.subs.DataFrontVehicle && f.subs.statusGearboxDrive);
    f.subs.VehicleCondition({ statusConditionVehicle: 'FAHREN' });
    assert.strictEqual(s.car.condition, 10);
    f.subs.vehicleConditionNoCrc({ statusConditionVehicle: 'FAHRBEREITSCHAFT_BEENDEN' });
    assert.strictEqual(s.car.condition, 12);
    f.subs.DataFrontVehicle({ frontVehicleObjectID: 7, frontVehicleGapX: 800 });
    f.subs.GapVehicleDrivingAhead({ gapVehicleDrivingAhead: 40 });
    assert(logs.some((l) => /gap sources 40\.0 m \(DataFrontVehicle\) and 40 m \(GapVehicleDrivingAhead\), ratio 1\.00/.test(l)), logs.join('\n'));
    s.stop();
});

test('signals: losing a tracked car does not resurrect a cached or range-limit distance', () => {
    let now = 100;
    const s = new sig.HudSignals({ build: () => Promise.reject(new Error('unused')), now: () => now });
    s._source('front', 7, 40);
    s._source('gap2', 'g', 41);
    now += 10;
    s._source('front', null, null);
    assert.strictEqual(s.car.gapM, null);
    now += 10;
    s._source('gap2', 'g', sig.gapAheadOf({ gapVehicleDrivingAhead: 252 }));
    assert.strictEqual(s.car.gapM, null);
    now += 10;
    s._source('gap2', 'g', 35);
    assert.strictEqual(s.car.gapM, 35, 'fresh fallback still works');
    now += 10;
    s._source('front', 8, 30);
    assert.strictEqual(s.car.aheadId, 8);
});

/* ---- model ---- */
function modelWith(car, now) {
    const m = new HudModel();
    m.update(Object.assign({ stage: null, gear: null, speedKmh: null, speedAt: null, gapM: null, aheadId: null, gapAt: 0,
        clusterProgram: null, gearboxProgram: null, displayStage: null, displayAt: null, mode: null }, car), now);
    return m;
}

test('model: a gear in with nothing saying S or M reads D; S and M as reported; P R N alone', () => {
    assert.strictEqual(modelWith({ gear: 3 }, 1000).gear(), 'D3');
    assert.strictEqual(modelWith({ gear: 3, clusterProgram: 'M' }, 1000).gear(), 'M3');
    assert.strictEqual(modelWith({ gear: 5, stage: 'S' }, 1000).gear(), 'S5');
    assert.strictEqual(modelWith({ gear: 0, stage: 'P' }, 1000).gear(), 'P');
    assert.strictEqual(modelWith({ gear: null }, 1000).gear(), '');
});

test('model: the time gap without D on the selector; yellow under 1.5 s, red under 1 s; none slow or stale', () => {
    const at = 10000;
    const base = { gear: 4, speedKmh: 90, speedAt: at, aheadId: 3, gapAt: at };
    let a = modelWith(Object.assign({ gapM: 50 }, base), at).ahead();
    assert.strictEqual(a.headway, '2.0 s');
    assert.strictEqual(a.tone, TONE.green);
    a = modelWith(Object.assign({ gapM: 30 }, base), at).ahead();
    assert.strictEqual(a.headway, '1.2 s');
    assert.strictEqual(a.tone, TONE.yellow);
    a = modelWith(Object.assign({ gapM: 20 }, base), at).ahead();
    assert.strictEqual(a.tone, TONE.red);
    a = modelWith(Object.assign({}, base, { gapM: 20, speedKmh: 8 }), at).ahead();
    assert.strictEqual(a.headway, '', 'under 10 km/h: the distance only');
    a = modelWith(Object.assign({}, base, { gapM: 20, speedAt: at - 4000 }), at).ahead();
    assert.strictEqual(a.headway, '0.8 s', 'a speed 4 s old still counts');
    a = modelWith(Object.assign({}, base, { gapM: 20, speedAt: at - 6000 }), at).ahead();
    assert.strictEqual(a.headway, '');
    a = modelWith(Object.assign({}, base, { gapM: 300, speedKmh: 30 }), at).ahead();
    assert.strictEqual(a.headway, '', 'over 9.9 s: the distance is the big number');
    a = modelWith(Object.assign({}, base, { gapM: 20, stage: 'R' }), at).ahead();
    assert.strictEqual(a.headway, '', 'reversing: the distance only');
});

function trend(gap, kmh) {
    const m = new HudModel();
    for (const t of [0, 250, 500]) {
        m.update({ gapM: gap + (500 - t) * kmh / 3600, gapAt: t, speedAt: t, speedKmh: 36, aheadId: 1 }, t);
    }
    return m.view(false, 500);
}

test('gap bands include 1.0 and 1.5 and ignore even rapid closing', () => {
    for (const [gap, label, tone] of [[9.9, '0.9 s', TONE.red], [10, '1.0 s', TONE.yellow],
        [14.9, '1.4 s', TONE.yellow], [15, '1.5 s', TONE.green], [18, '1.8 s', TONE.green]]) {
        const a = trend(gap, 18).ahead;
        assert.strictEqual(a.tone, tone);
        assert.strictEqual(a.headway, label);
        assert.strictEqual(a.relTone, TONE.red);
    }
    assert.strictEqual(modelWith({ gapM: 15 }, 1000).ahead().tone, TONE.white);
});

/* ---- drawing ---- */
test('triangle points up while closing, down while opening, absent when steady', () => {
    for (const speed of [7, -7, 0]) {
        const img = picture('ahead', trend(18, speed));
        const width = (y) => {
            let count = 0;
            for (let x = 178; x < 188; x++) if (img.data[4 * (y * img.w + x) + 3] > 100) count++;
            return count;
        };
        if (speed === 0) assert.strictEqual(width(18) + width(23), 0);
        else assert.strictEqual(Math.sign(width(23) - width(18)), Math.sign(speed));
    }
});

test('three separate bars match the time and metres in every gap band', () => {
    for (const [gap, rgb] of [[18, [128, 255, 184]], [13, [255, 230, 31]], [8, [255, 102, 77]]]) {
        const img = picture('ahead', trend(gap, 7));
        const pixel = (x, y) => Array.from(img.data.subarray(4 * (y * img.w + x), 4 * (y * img.w + x) + 4));
        // Every lit car pixel stays white, including the antialiased edges.
        assert(pixel(16, 22)[3] > 200);
        for (let y = 8; y < 32; y++) for (let x = 0; x < 32; x++) {
            const px = pixel(x, y);
            if (px[3]) assert.deepStrictEqual(px.slice(0, 3), [255, 255, 255]);
        }
        for (const y of [36, 41, 46]) assert.deepStrictEqual(pixel(16, y), rgb.concat(255));
        for (const y of [33, 39, 44, 49]) assert.strictEqual(pixel(16, y)[3], 0);
        for (const [start, end] of [[40, 165], [178, 256]]) {
            let lit = 0;
            for (let y = 31; y < 49; y++) for (let x = start; x < end; x++) {
                const px = pixel(x, y);
                if (px[3] > 200) { assert.deepStrictEqual(px.slice(0, 3), rgb); lit++; }
            }
            assert(lit > 20);
        }
    }
});

test('draw: the car ahead\'s big number is the time gap, the distance smaller; without it, the distance', () => {
    assert.deepStrictEqual(aheadParts({ m: 42.3, headway: '1.8 s' }), { big: '1.8', unit: 's', small: '42 m' });
    assert.deepStrictEqual(aheadParts({ m: 8.46, headway: '' }), { big: '8.5', unit: 'm', small: '' });
    assert.strictEqual(aheadParts(null), null);
});

test('draw: every glyph the readouts use is in their fonts', () => {
    const need = { gear: 'DSMPRN0123456789', dist: '0123456789.', unit: 'sm', tiny: '0123456789 km/h', big: 'DSMPRN0123456789',
        small: '0123456789 rpmgOILH2O°.−+ks/' };
    Object.keys(need).forEach((n) => assert(font(FONTS, n).has(need[n]), `${n} lacks some of ${need[n]}`));
});

test('draw: each element draws within its rect, and nothing out of its view', () => {
    const ahead = { m: 42, text: '42 m', headway: '1.4 s', seconds: 1.4, rel: '6 km/h', dir: 1, tone: TONE.yellow, relTone: TONE.amber };
    const comfort = { mode: 'comfort', gear: 'D3', ahead: ahead, blind: { left: true, right: true } };
    const sport = Object.assign(testView('sport', 1000), { blind: { left: true, right: true } });
    const lit = (img) => { let n = 0; for (let i = 3; i < img.data.length; i += 4) if (img.data[i]) n++; return n; };
    Object.keys(ELEMENTS).forEach((name) => {
        const e = ELEMENTS[name];
        const view = e.shows.indexOf('comfort') >= 0 ? comfort : sport;
        const img = picture(name, view);
        assert.deepStrictEqual([img.w, img.h], [e.rect.w, e.rect.h]);
        assert(lit(img) > 0, `${name} draws something`);
        assert(e.rect.x >= 100 && e.rect.x + e.rect.w <= 700 && e.rect.y >= 100 && e.rect.y + e.rect.h <= 385, `${name} on the visible HUD`);
        if (e.shows.indexOf('aside') < 0) {
            const other = e.shows.indexOf('comfort') >= 0 ? sport : comfort;
            assert.strictEqual(lit(picture(name, other)), 0, `${name} not in ${other.mode}`);
        }
    });
});

test('different gear labels stay centred between the speed unit and car', () => {
    for (const gear of ['P', 'D4', 'M10']) {
        const img = picture('gear', { mode: 'comfort', gear });
        let lo = img.w, hi = -1;
        for (let i = 3; i < img.data.length; i += 4) if (img.data[i]) {
            const x = Math.floor(i / 4) % img.w;
            lo = Math.min(lo, x);
            hi = Math.max(hi, x);
        }
        assert(hi >= 0);
        const centre = ELEMENTS.gear.rect.x + (lo + hi + 1) / 2;
        assert(Math.abs(centre - (280 + ELEMENTS.ahead.rect.x + 2) / 2) <= 2, gear);
    }
});

test('no car ahead: dim neutral dashes; a car held through a dropout draws as it was', () => {
    const live = { m: 30, text: '30 m', headway: '1.4 s', seconds: 1.4, tone: TONE.yellow, rel: '3 km/h', dir: 1, relTone: TONE.white };
    for (const [mode, name] of [['comfort', 'ahead'], ['sport', 'sportAhead']]) {
        const empty = picture(name, { mode, ahead: null });
        const shown = picture(name, { mode, ahead: Object.assign({ held: false }, live) });
        const held = picture(name, { mode, ahead: Object.assign({ held: true }, live) });
        assert(shown.data.equals(held.data), 'held: the same picture, no flick');
        assert.strictEqual(ELEMENTS[name].key({ mode, ahead: Object.assign({ held: true }, live) }),
            ELEMENTS[name].key({ mode, ahead: Object.assign({ held: false }, live) }), 'held: nothing redrawn');
        assert(!empty.data.equals(shown.data));
        let lit = 0;
        for (let i = 0; i < empty.data.length; i += 4) {
            const [r, g, b, a] = empty.data.subarray(i, i + 4);
            if (!a) continue;
            assert(r === g && g === b && a < 150);
            lit++;
        }
        assert(lit > 100);
    }
});

test('raster: changed rows found as one band', () => {
    const a = new Canvas(10, 10), b = new Canvas(10, 10);
    assert.strictEqual(changedRows(a.data, b.data, 10), null);
    b.fillRect(2, 3, 2, 4, [1, 1, 1, 1]);
    assert.deepStrictEqual(changedRows(b.data, a.data, 10), { y: 3, h: 4 });
});

/* ---- layout ---- */
test('layout: moves and sizes kept within bounds; the icons move as a mirrored pair', () => {
    let l = lay.normalize({ gear: { x: 999, y: -999, scale: 10 }, junk: 1 });
    assert.deepStrictEqual(l.gear, { x: lay.MAX_X, y: -lay.MAX_Y, scale: lay.SCALE_MIN });
    assert.strictEqual(l.junk, undefined);
    l = lay.move(lay.normalize(null), 'blind', 10, 5);
    const r = { x: 100, y: 100, w: 40, h: 40 };
    assert.deepStrictEqual(lay.place('blindL', r, l), { x: 110, y: 105, w: 40, h: 40 });
    assert.deepStrictEqual(lay.place('blindR', r, l), { x: 90, y: 105, w: 40, h: 40 });
    l = lay.resize(l, 'gear', 5);
    assert.deepStrictEqual(lay.place('gear', { x: 100, y: 100, w: 80, h: 40 }, l), { x: 80, y: 90, w: 120, h: 60 }, 'sized about its middle');
    assert.strictEqual(lay.describe(l, 'gear'), 'x 0, y 0, 150 %');
    assert.deepStrictEqual(lay.reset(l, 'gear').gear, { x: 0, y: 0, scale: 100 });
    assert.deepStrictEqual(lay.reset(l).blind, { x: 0, y: 0, scale: 100 });
    lay.ELEMENTS.forEach((e) => e[2].forEach((layer) => assert(ELEMENTS[layer], `${layer} is an element`)));
    Object.keys(ELEMENTS).forEach((layer) => assert(lay.elementOf(layer), `${layer} can be moved`));
});

test('setting: kept whole and read back; defaults on', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hro-'));
    let s = new Setting({ dirs: [dir] });
    assert.deepStrictEqual([s.on, s.sport], [true, true]);
    assert(s.set({ on: false, layout: lay.move(s.layout, 'ahead', 20, 0) }));
    s = new Setting({ dirs: [dir] });
    assert.deepStrictEqual([s.on, s.sport, s.layout.ahead.x], [false, true, 20]);
    fs.rmSync ? fs.rmSync(dir, { recursive: true }) : null;
});

/* ---- on the HUD ---- */
class FakeRender extends EventEmitter {
    constructor() {
        super();
        this.layers = new Map();
        this.next = 1;
        this.ops = [];
        this.targets = 'panel:1920x720,hud:800x480';
        this.connected = false;
    }
    connect() { this.connected = true; }
    close() { this.connected = false; this.layers.clear(); this.ops.push(['close']); }
    image(o) { const ref = this.next++; this.layers.set(ref, Object.assign({ px: 0 }, o)); this.ops.push(['image', ref]); return ref; }
    pixels(ref, rects, px) {
        const l = this.layers.get(ref);
        assert(l, 'pixels of a layer made');
        const bytes = rects ? rects.reduce((n, r) => n + r.w * r.h * 4, 0) : l.iw * l.ih * 4;
        assert.strictEqual(px.length, bytes, 'whole rows of the image');
        l.px++;
        this.ops.push(['pixels', ref, rects ? rects.length : 'whole']);
        return true;
    }
    set(ref, o) { Object.assign(this.layers.get(ref), o); this.ops.push(['set', ref, o]); }
    drop(ref) { this.layers.delete(ref); this.ops.push(['drop', ref]); }
    byName(rect) { return Array.from(this.layers.values()).find((l) => l.iw === rect.w && l.ih === rect.h); }
}

class FakeSignals extends EventEmitter {
    constructor() {
        super();
        this.car = { speedKmh: null, speedAt: null, rpm: null, oilC: null, coolantC: null, gLong: null, gLat: null, stage: null, gear: null,
            mode: null, gearboxProgram: null, clusterProgram: null, displayStage: null, displayAt: null, gapM: null, aheadId: null, gapAt: 0,
            blindLeft: false, blindRight: false, blindAt: 0, condition: null };
        this.running = false;
    }
    start() { this.running = true; }
    stop() { this.running = false; }
    set(o, hud) { Object.assign(this.car, o); this.emit('change', this.car); }
}

function rig(opts) {
    const o = opts || {};
    let now = 100000;
    const cr = new FakeRender();
    const signals = new FakeSignals();
    const claim = { held: [], standingOn: null, others() { return this.held; }, standing(id, on) { this.standingOn = on; } };
    let status = null;
    const logs = [];
    const hud = new Hud({ log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) }, signals: signals, render: () => cr,
        claim: claim, now: () => now, tick: false, readStatus: () => status, sport: o.sport, check: !!o.check });
    const r = {
        hud, cr, signals, claim, logs,
        get now() { return now; },
        run(ms) { for (let t = 0; t < ms; t += TICK_MS) { now += TICK_MS; hud._tick(); } },
        status(st) { status = st ? { st: st, at: now } : null; },
        shown() { return Object.keys(hud._layers).filter((n) => hud._layers[n].opacity > 0); },
    };
    return r;
}

test('hud: nothing on the HUD before the ignition; up at 7 or 10; gone at 12', () => {
    const r = rig();
    r.hud.setEnabled(true);
    assert(r.signals.running);
    assert.strictEqual(r.claim.standingOn, true, 'says it stands on the HUD');
    r.signals.set({ condition: 5, gear: 3, speedKmh: 80, speedAt: r.now, gapM: 40, aheadId: 1, gapAt: r.now });
    r.run(500);
    assert.strictEqual(r.cr.connected, false, 'not even connected while the ignition is off');
    assert.strictEqual(r.hud.state().reason, 'car off');
    r.signals.set({ condition: 8 });
    r.run(500);
    assert.strictEqual(r.cr.layers.size, 0, 'nothing made while the car starts (the cluster restarts then)');
    r.signals.set({ condition: 10, speedAt: r.now, gapAt: r.now });
    r.run(FADE_MS + 100);
    assert(r.cr.connected);
    assert.deepStrictEqual(r.shown().sort(), ['ahead', 'gear', 'rail']);
    assert.strictEqual(r.hud.state().reason, 'shown');
    const gear = r.cr.byName(ELEMENTS.gear.rect);
    assert.strictEqual(gear.opacity, 1, 'faded in');
    assert(r.cr.ops.filter((op) => op[0] === 'set' && op[1] === r.hud._layers.gear.ref).length >= 4, 'in steps, by the app');
    r.signals.set({ condition: 8 });
    r.run(200);
    assert.deepStrictEqual(r.shown().sort(), ['ahead', 'gear', 'rail'], 'a car restarting keeps what is up');
    r.signals.set({ condition: 12 });
    r.run(FADE_MS + 200);
    assert.strictEqual(r.cr.layers.size, 0, 'every layer dropped when the car switches off');
    r.hud.setEnabled(false);
    assert.strictEqual(r.claim.standingOn, false);
});

test('car ahead: a dropout under 2 s changes nothing; longer, dashes; back, the numbers', () => {
    const r = rig();
    r.hud.setEnabled(true);
    r.signals.set({ condition: 7, gear: 4 });
    r.run(500);
    const layer = r.hud._layers.ahead, grey = layer.img;
    assert.strictEqual(layer.key, 'inactive');
    const feed = (ms, gapM) => {
        for (let t = 0; t < ms; t += 100) {
            r.signals.set({ gapM, aheadId: gapM === null ? null : 7, gapAt: r.now, speedKmh: 72, speedAt: r.now });
            r.run(100);
        }
    };
    feed(1500, 30);
    const live = layer.key, pixels = r.cr.ops.filter((op) => op[0] === 'pixels').length;
    assert(!layer.img.equals(grey) && live !== 'inactive');
    feed(300, null);
    assert.strictEqual(layer.key, live, 'a split-second loss: as it was');
    assert.strictEqual(r.cr.ops.filter((op) => op[0] === 'pixels').length, pixels, 'not drawn again');
    feed(1000, 30);
    assert.notStrictEqual(r.hud._model.ahead().rel, '', 'the closing speed goes on through the dropout');
    feed(AHEAD_HOLD_MS - 200, null);
    assert(!layer.img.equals(grey), 'held up to AHEAD_HOLD_MS');
    feed(400, null);
    assert(layer.img.equals(grey), 'then dashes');
    assert.strictEqual(r.hud._layers.ahead, layer);
    assert.strictEqual(layer.opacity, 1, 'the row stays up, grey');
    feed(100, 18);
    assert(!layer.img.equals(grey), 'a car again: its numbers at once');
});

test('hud: a car that never says its condition gets the readouts after NO_CONDITION_MS', () => {
    const r = rig();
    r.hud.setEnabled(true);
    r.signals.set({ gear: 2 });
    r.run(1000);
    assert.strictEqual(r.cr.layers.size, 0);
    assert.strictEqual(r.hud.state().reason, 'waiting for the car');
    r.run(NO_CONDITION_MS);
    assert(r.shown().indexOf('gear') >= 0);
});

test('hud: gives way while another app holds the HUD; back after', () => {
    const r = rig();
    r.hud.setEnabled(true);
    r.signals.set({ condition: 10, gear: 4 });
    r.run(500);
    assert(r.shown().indexOf('gear') >= 0);
    r.claim.held = ['redline'];
    r.run(1500);
    assert.strictEqual(r.cr.layers.size, 0, 'gone for Redline');
    assert.strictEqual(r.hud.state().reason, 'given way');
    assert(r.logs.some((l) => /giving way to redline/.test(l)));
    r.claim.held = [];
    r.run(1500);
    assert(r.shown().indexOf('gear') >= 0, 'back once Redline lets go');
});

test('hud: a quarantine keeps it off until the next ignition cycle; a refused layer is made again later', () => {
    const r = rig();
    r.hud.setEnabled(true);
    r.signals.set({ condition: 10, gear: 4 });
    r.run(500);
    r.cr.emit('quarantine', 'display lost twice');
    r.run(500);
    assert.strictEqual(r.cr.layers.size, 0);
    assert.strictEqual(r.hud.state().reason, 'quarantined');
    r.signals.set({ condition: 1 });
    r.run(100);
    r.signals.set({ condition: 10 });
    r.run(500);
    assert(r.shown().indexOf('gear') >= 0, 'the next cycle lifts it');
    const ref = r.hud._layers.gear.ref;
    r.cr.emit('layer', ref, 'error', 'no memory');
    r.run(RETRY_MS - 500);
    assert(!r.hud._layers.gear, 'not made again at once');
    r.run(1000);
    assert(r.hud._layers.gear, 'made again after RETRY_MS');
});

test('hud: the readouts stay through a route\'s guidance; Sport falls back to the comfort row then', () => {
    const r = rig();
    r.hud.setEnabled(true);
    r.signals.set({ condition: 10, gear: 4, mode: 'sport', rpm: 4000, speedKmh: 90, speedAt: r.now, gapM: 40, aheadId: 1, gapAt: r.now });
    r.run(500);
    assert(r.shown().indexOf('rev') >= 0 && r.shown().indexOf('sportGear') >= 0, 'Sport\'s gauges');
    r.status({ guiding: 1, nav_live: 0 });
    r.signals.set({ speedAt: r.now, gapAt: r.now });
    r.run(FADE_MS + 600);
    assert.deepStrictEqual(r.shown().sort(), ['ahead', 'gear', 'rail'], 'the comfort row while a route guides');
    r.status({ guiding: 0, nav_live: 0, hud: 1, hud_state: 'showing' });
    r.run(600);
    assert(r.shown().indexOf('gear') >= 0, 'and while the HUD map shows');
    r.status({ guiding: 0, nav_live: 0 });
    r.run(FADE_MS + 600);
    assert(r.shown().indexOf('rev') >= 0, 'Sport again');
    r.hud.setSport(false);
    r.run(FADE_MS + 100);
    assert.strictEqual(r.shown().indexOf('rev'), -1, 'Sport gauges switched off');
});

test('hud: a stale status file says nothing', () => {
    assert.strictEqual(topBusy({ guiding: 1 }, 1000), true);
    assert.strictEqual(topBusy({ guiding: 1 }, 60000), false);
    assert.strictEqual(topBusy({ guiding: 0, nav_live: 0 }, 0), false);
});

test("hud: only changed rows are sent; the blind spot's marker at once; the layout moves layers", () => {
    const r = rig();
    r.hud.setEnabled(true);
    r.signals.set({ condition: 10, gear: 3, speedKmh: 90, speedAt: r.now, gapM: 50, aheadId: 1, gapAt: r.now });
    r.run(500);
    const ref = r.hud._layers.ahead.ref;
    const before = r.cr.ops.length;
    r.run(500);
    assert.strictEqual(r.cr.ops.slice(before).filter((op) => op[0] === 'pixels').length, 0, 'nothing sent while nothing changes');
    r.signals.set({ gapM: 30, speedAt: r.now, gapAt: r.now });
    r.run(100);
    const sent = r.cr.ops.slice(before).filter((op) => op[0] === 'pixels' && op[1] === ref);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0][2], 1, 'one band of rows');
    r.signals.set({ blindLeft: true });
    r.run(TICK_MS);
    assert.strictEqual(r.cr.layers.get(r.hud._layers.blindL.ref).opacity, 1, 'a warning shows at once, steady');
    r.hud.setLayout(lay.move(lay.normalize(null), 'gear', 30, -10));
    const g = r.cr.layers.get(r.hud._layers.gear.ref);
    assert.deepStrictEqual([g.x, g.y], [ELEMENTS.gear.rect.x + 30, ELEMENTS.gear.rect.y - 10]);
});

test('hud: a smaller HUD scales every layer', () => {
    const r = rig();
    r.cr.targets = 'panel:1920x720,hud:480x240';
    r.hud.setEnabled(true);
    r.signals.set({ condition: 10, gear: 3 });
    r.run(100);
    r.cr.emit('ready');
    const g = r.cr.layers.get(r.hud._layers.gear.ref);
    assert.deepStrictEqual([g.x, g.w], [Math.round(ELEMENTS.gear.rect.x * 0.6), Math.round(ELEMENTS.gear.rect.w * 0.6)]);
    assert.deepStrictEqual(hudSize('hud:800x480'), { w: 800, h: 480 });
    assert.deepStrictEqual(hudSize(''), { w: 800, h: 480 });
});

test('hud: the test shows made-up values, and ends', () => {
    const r = rig();
    r.hud.setEnabled(true);
    r.signals.set({ condition: 7 });
    r.run(200);
    assert.deepStrictEqual(r.shown().sort(), ['ahead', 'rail']);
    r.hud.setTest('sport');
    r.run(500);
    assert(r.shown().indexOf('rev') >= 0 && r.shown().indexOf('g') >= 0);
    r.hud.setTest(null);
    r.run(FADE_MS + 100);
    assert.deepStrictEqual(r.shown().sort(), ['ahead', 'rail']);
    assert.strictEqual(r.hud._layers.ahead.key, 'inactive');
    assert.strictEqual(conditionGate(7), 'show');
    assert.strictEqual(conditionGate(8), 'hold');
    assert.strictEqual(conditionGate(12), 'off');
    assert.strictEqual(conditionGate(null), 'unknown');
});

/* ---- the page ---- */
test('page: the uiDescription has every component the app looks up, and the xml every id', () => {
    const ui = JSON.parse(fs.readFileSync(path.join(HERE, 'package/rhmiData/uiDescriptions/ID7/uiDescription.json'), 'utf8'));
    const xml = fs.readFileSync(path.join(HERE, 'package/rhmiData/uiDescriptions/ID7/application.xml'), 'utf8');
    const app = fs.readFileSync(path.join(HERE, 'src/robertn_hud_readouts.js'), 'utf8');
    const names = new Set();
    Object.keys(ui.containers).forEach((cid) => {
        const c = ui.containers[cid];
        names.add(c.name);
        assert(new RegExp(`<container id="${cid}"`).test(xml), `container ${cid} in the xml`);
        Object.keys(c.components).forEach((id) => {
            names.add(c.components[id].name);
            assert(new RegExp(`<component id="${id}" type="${c.components[id].type}"`).test(xml), `component ${id} in the xml`);
        });
    });
    const wanted = (app.match(/'(hro[A-Za-z]+|ST_[A-Za-z_]+)'/g) || []).map((s) => s.slice(1, -1));
    assert(wanted.length > 10);
    wanted.forEach((n) => assert(names.has(n), `${n} in the uiDescription`));
    const rows = Object.values(ui.containers['1'].components).find((c) => c.name === 'hroElement').rows.length;
    assert.strictEqual(rows, lay.ELEMENTS.length, 'a drop-down row per element');
    const appJson = JSON.parse(fs.readFileSync(path.join(HERE, 'package/rhmiData/application.json'), 'utf8'));
    const textId = appJson.application.entryPoints[0].textId;
    const texts = path.join(HERE, 'package/rhmiData/variantGroups/Common/texts');
    fs.readdirSync(texts).forEach((f) => assert(JSON.parse(fs.readFileSync(path.join(texts, f), 'utf8'))[textId], `${f} names the tile`));
    const icon = appJson.application.entryPoints[0].icon;
    assert(fs.existsSync(path.join(HERE, 'package/rhmiData/variantGroups/Common/images', icon)));
});

test('package: every module the app requires is in mgu-app.json; the manifest has VehicleCondition', () => {
    const m = JSON.parse(fs.readFileSync(path.join(HERE, 'mgu-app.json'), 'utf8'));
    const listed = new Set(m.modules.map((p) => path.basename(p)));
    fs.readdirSync(path.join(HERE, 'src')).forEach((f) => {
        const body = fs.readFileSync(path.join(HERE, 'src', f), 'utf8');
        (body.match(/require\('\.\/([^']+)'\)/g) || []).forEach((r) => {
            const name = /'\.\/([^']+)'/.exec(r)[1];
            assert(listed.has(name.endsWith('.js') ? name : name + '.js'), `${f} requires ${name}, which mgu-app.json lists`);
        });
    });
    m.modules.forEach((p) => assert(fs.existsSync(path.join(HERE, p)), `${p} is there`));
    const manifest = JSON.parse(fs.readFileSync(path.join(HERE, 'package/manifest.json'), 'utf8'));
    assert(manifest.proxies['de.bmw.infrastructure.VehicleCondition']);
    sig.HudSignals.prototype.watches.call(new sig.HudSignals({ build: () => null })).forEach((w) =>
        assert(manifest.proxies[w[0]], `${w[0]} in the manifest`));
    const client = fs.readFileSync(path.join(HERE, 'src/cluster_render_client.js'));
    const shipped = fs.readFileSync(path.join(HERE, '../../native/cluster-render/js/cluster_render_client.js'));
    assert(client.equals(shipped), 'src/cluster_render_client.js is cluster-render\'s');
});

/* The oap-sdk's own start (the vehicle units, wake-up on demand, provisioning,
 * the user session) calls these; an app whose SOME/IP manifest leaves one out
 * gets no answer on the car and stays at "Starting application". */
const PLATFORM_PROXIES = [
    'de.bmw.infotainment.telematic.oapcontroller.OAPController',
    'de.bmw.infotainment.hmi.remote.RemoteHmi',
    'de.bmw.infotainment.hmi.remote.RemoteHmiApplication',
    'de.bmw.infotainment.hmi.entrypoint.EntryPoint',
    'de.bmw.infotainment.hmi.entrypoint.EntryPointManager',
    'de.bmw.infotainment.hmi.resourcemanagement.ResourceManager',
    'de.bmw.infotainment.hmi.resourcemanagement.ResourceBundle',
    'de.bmw.infotainment.hmi.resourcemanagement.StringBundle',
    'de.bmw.infotainment.telematic.oap.PrivateEntryPoint',
    'de.bmw.infotainment.telematic.oap.AppBookmarks',
    'de.bmw.infotainment.telematic.oap.WakeUpOnDemand',
    'de.bmw.infotainment.telematic.oap.WodControl',
    'de.bmw.infotainment.telematic.provisioning.Provisioning',
    'de.bmw.infotainment.vehicle.Vehicle',
    'de.bmw.infrastructure.EnvironmentalInformation',
    'de.bmw.infotainment.certification.Certification',
    'de.bmw.infotainment.personalization.SessionManager',
];

test('package: the SOME/IP manifest has every platform proxy the oap-sdk starts with, as Maps on Cluster has', () => {
    const own = JSON.parse(fs.readFileSync(path.join(HERE, 'package/manifest.json'), 'utf8'));
    const woc = JSON.parse(fs.readFileSync(path.join(HERE, '../robertn_waze_cluster/package/manifest.json'), 'utf8'));
    PLATFORM_PROXIES.forEach((p) => {
        assert(woc.proxies[p], `${p}: Maps on Cluster, which starts on the car, has it`);
        assert.deepStrictEqual(own.proxies[p], woc.proxies[p], `${p} in the manifest, as Maps on Cluster has it`);
    });
    assert.deepStrictEqual(own.services, woc.services, 'the AppStatus service, as Maps on Cluster offers it');
});

test('readouts reconnect on the next ignition after the HUD was unavailable', () => {
    const r = rig();
    r.hud.setEnabled(true);
    r.signals.set({ condition: 7, gear: 3 });
    r.run(500);
    assert(r.shown().includes('gear'));
    r.cr.emit('target', 'hud', 'unavailable');
    r.run(500);
    r.signals.set({ condition: 12 });
    r.run(500);
    assert(!r.cr.connected);
    r.signals.set({ condition: 7 });
    r.run(30000);
    assert(r.cr.connected, 'no connection to receive the new HUD state');
    assert(!r.shown().length);
    r.cr.emit('target', 'hud', 'available');
    r.run(500);
    assert(r.shown().includes('gear'));
});

test('blind-spot cars and radar arcs mirror each other pixel for pixel', () => {
    const v = { mode: 'comfort', blind: { left: true, right: true } };
    const l = picture('blindL', v), r = picture('blindR', v);
    for (let y = 0; y < l.h; y++) {
        for (let x = 0; x < l.w; x++) {
            assert.strictEqual(l.data.readUInt32LE(4 * (y * l.w + x)),
                r.data.readUInt32LE(4 * (y * r.w + r.w - 1 - x)));
        }
    }
    assert(l.data[4 * (26 * l.w + 5) + 3] > 200, 'outer arc');
    assert(l.data[4 * (26 * l.w + 11) + 3] > 200, 'inner arc');
    v.blind.right = false;
    assert(!picture('blindR', v).data.some(Boolean));
});

test('both warnings stay level, in one place through junctions; moved into the map, put back under it', () => {
    const r = rig();
    r.hud.setEnabled(true);
    r.signals.set({ condition: 7, blindRight: true, blindLeft: true });
    r.run(500);
    const marker = r.cr.layers.get(r.hud._layers.blindR.ref);
    const left = r.cr.layers.get(r.hud._layers.blindL.ref);
    const aligned = () => {
        assert.deepStrictEqual([left.y, left.w, left.h], [marker.y, marker.w, marker.h]);
        assert.strictEqual(left.x + marker.x + marker.w, 800);
    };
    const original = [marker.x, marker.y];
    assert(marker.y >= 252 && marker.y + marker.h <= 328, 'by default under the map, above the readouts');
    assert(marker.x >= 598 && marker.x + marker.w <= 688, 'clear of the lanes');
    aligned();
    r.status({ hud: 1, hud_state: 'showing' });
    r.run(600);
    assert.deepStrictEqual([marker.x, marker.y], original, 'a lit warning does not jump when the map comes');
    aligned();
    r.status(null);
    r.run(600);
    r.hud.setLayout({ blind: { scale: 100, x: 0, y: -90 } });
    assert(marker.y < 252, 'moved up into the map corner');
    aligned();
    r.status({ hud: 1, hud_state: 'showing' });
    r.run(600);
    assert(marker.y >= 282 && marker.y + marker.h <= 328);
    assert(marker.x >= 598 && marker.x + marker.w <= 688);
    aligned();
    assert(r.shown().includes('blindR'));
    r.hud.setLayout({ blind: { scale: 200, x: 90, y: -90 } });
    assert(marker.y >= 282 && marker.y + marker.h <= 328);
    assert(marker.x >= 598 && marker.x + marker.w <= 688);
    aligned();
    r.hud.setLayout(null);
    r.status(null);
    r.run(600);
    assert.deepStrictEqual([marker.x, marker.y], original);
    aligned();
    r.signals.set({ blindRight: false });
    r.run(100);
    r.status({ hud: 1, hud_state: 'showing' });
    r.run(600);
    assert(left.y >= 282 && !r.shown().includes('blindR'));
    r.signals.set({ blindRight: true });
    r.run(50);
    assert.strictEqual(r.cr.layers.get(r.hud._layers.blindR.ref).y, left.y);
});

test('below 10 km/h only distance is shown even after a closing trend', () => {
    const m = new HudModel();
    for (const t of [0, 250, 500]) {
        m.update({ gapM: 20 - t / 500, gapAt: t, speedAt: t, speedKmh: 9, aheadId: 1 }, t);
    }
    const a = m.view(false, 500).ahead;
    assert.strictEqual(a.text, '19 m');
    assert.strictEqual(require('../src/draw.js').relOf(a).text, '');
});

test('a quiet radar with the car still there reads steady, not blank, and the time gap stays', () => {
    const m = new HudModel();
    for (const t of [0, 250, 500]) {
        m.update({ gapM: 60 - t / 200, gapAt: t, speedAt: t, speedKmh: 72, aheadId: 1 }, t);
    }
    assert.strictEqual(m.view(false, 500).ahead.dir, 1);
    for (let t = 550; t <= 2600; t += 50) {
        const a = m.view(false, t).ahead;
        assert.notStrictEqual(a.rel, '', 'never blank at ' + t);
        assert.notStrictEqual(a.headway, '', 'the time gap stays at ' + t);
    }
    const quiet = m.view(false, 2600).ahead;
    assert.deepStrictEqual([quiet.dir, quiet.rel], [0, '0 km/h'], 'no news: the gap held');
    m.update({ gapM: 57.5, gapAt: 2700, speedAt: 2700, speedKmh: 72, aheadId: 1 }, 2700);
    assert.strictEqual(m.ahead().rel, '0 km/h', 'the old trend is not reused, and nothing blanks');
    for (const t of [2950, 3200, 3450]) m.update({ gapM: 57.5 - (t - 2700) / 100, gapAt: t, speedAt: t, speedKmh: 72, aheadId: 1 }, t);
    assert.strictEqual(m.view(false, 3450).ahead.dir, 1, 'a new slope once samples come');
});

test('start check: every icon lit for 2 s at the start from a standstill, once per ignition', () => {
    const r = rig({ check: true });
    r.hud.setEnabled(true);
    r.signals.set({ condition: 3 });
    r.run(200);
    r.signals.set({ condition: 7, gear: null, stage: 'P', speedKmh: 0, speedAt: r.now });
    r.run(FADE_MS + 100);
    assert.deepStrictEqual(r.shown().sort(), ['ahead', 'blindL', 'blindR', 'gear', 'rail']);
    assert.strictEqual(r.hud._layers.ahead.key, 'check');
    assert.strictEqual(r.hud._layers.blindL.opacity, 1, 'lit together, at once');
    r.run(CHECK_MS);
    assert(!r.shown().includes('blindL') && !r.shown().includes('blindR'), 'over after CHECK_MS');
    assert.strictEqual(r.hud._layers.ahead.key, 'inactive');
    r.signals.set({ condition: 8 });
    r.run(200);
    r.signals.set({ condition: 10 });
    r.run(500);
    assert(!r.shown().includes('blindL'), 'not again when the drive starts');
    r.signals.set({ condition: 1 });
    r.run(FADE_MS + 200);
    r.signals.set({ condition: 7, speedKmh: 0, speedAt: r.now });
    r.run(FADE_MS + 100);
    assert(r.shown().includes('blindL'), 'again at the next ignition');
    r.signals.set({ speedKmh: 12, speedAt: r.now });
    r.run(100);
    assert(!r.shown().includes('blindL'), 'moving off ends it');
    const m = rig({ check: true });
    m.hud.setEnabled(true);
    m.signals.set({ condition: 10, speedKmh: 80, speedAt: m.now });
    m.run(FADE_MS + 100);
    assert(!m.shown().includes('blindL'), 'never while driving (the app started mid-drive)');
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log(`ok   ${name}`);
        } catch (e) {
            failed++;
            console.log(`FAIL ${name}\n     ${e && e.stack}`);
        }
    }
    console.log(`${tests.length - failed}/${tests.length} passed`);
    if (failed) process.exitCode = 1;
})();
