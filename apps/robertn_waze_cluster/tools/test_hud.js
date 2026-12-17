// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The HUD's route guidance: the route's next manoeuvre read from
 * waze-on-cluster's status (src/hud_nav.js), drawn through cluster-render
 * (src/hud_guidance.js, against a fake service), where the driver moved it
 * (src/hud_layout.js) and its switch (src/hud_setting.js). The gear, the
 * car ahead and the blind spot are robertn_hud_readouts' (its own tests).
 *
 *   node tools/test_hud.js
 */
const assert = require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HudGuidance, checkedStatus, hudMapShown, stepAside, hudSize, LAYOUT, SPLIT, NAV_PARTS, COLORS, splitUnit, ACCENT, SUB,
    MAP_LEFT, MAP_BOTTOM, READOUTS_TOP, STATUS_MAX_AGE_MS } = require('../src/hud_guidance.js');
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

/* ---- a fake cluster-render ---- */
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
    textStyle(ref, o) { Object.assign(this.layers.get(ref), o); this.calls.push(['textStyle', ref, o]); }
    set(ref, o) { Object.assign(this.layers.get(ref), o); this.calls.push(['set', ref, o]); }
    uniform(ref, name, v) { const l = this.layers.get(ref); (l.u = l.u || {})[name] = v; this.calls.push(['uniform', ref, name, v]); }
    drop(ref) { this.layers.delete(ref); this.calls.push(['drop', ref]); }
}

/* a layer's top on the 800x480 HUD: a text's baseline less its font's */
const FONT_DATA = require('../src/hud_font_data.js');
const ty = (n, r) => { r = r || LAYOUT[n]; return r.font ? r.base - FONT_DATA[r.font].base : r.y; };

function rig(targets, status, layout, fadeMs) {
    let cr = null;
    const st = { value: status || null };
    let t = 0;
    const r = new HudGuidance({ render: () => (cr = new FakeRender(targets)), readStatus: (cb) => cb(st.value),
        now: () => t, layout: layout, fadeMs: fadeMs === undefined ? 0 : fadeMs });
    const shown = () => Object.keys(LAYOUT).filter((n) => r._layers[n] && cr.layers.get(r._layers[n].ref) &&
        cr.layers.get(r._layers[n].ref).visible === 1).sort();
    return { r, cr: () => cr, st, shown, layer: (n) => cr.layers.get(r._layers[n].ref), advance: (dt) => { t += dt; } };
}
const LIVE = (o) => Object.assign({ guiding: 1, nav_live: 1, nav_ttl_ms: 20000 }, o);

/* ---- the layers ---- */
test('drawing: every layer made once, hidden, on the hud target; clear of BMW\'s column and the readouts\' row', async () => {
    const x = rig('map:1088x480,panel:1920x720,hud:800x480');
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    const cr = x.cr();
    const kinds = {};
    cr.calls.filter((c) => ['font', 'text', 'effect'].indexOf(c[0]) >= 0).forEach((c) => { kinds[c[0]] = (kinds[c[0]] || 0) + 1; });
    assert.deepStrictEqual(kinds, { font: 3, text: 3, effect: 4 }, 'the arrow, distance, unit, road, bar, lanes and the lease');
    [...cr.layers.values()].filter((l) => l.kind !== 'font').forEach((l) => {
        assert.strictEqual(l.target, 'hud');
        assert.strictEqual(l.klass, 'overlay');
    });
    assert.deepStrictEqual(x.shown(), [], 'nothing to show');
    Object.keys(LAYOUT).filter((n) => n !== 'navClaim').forEach((n) => {
        const l = x.layer(n);
        assert(l.x >= 352 || l.y + l.h <= 150, `${n} keeps out of BMW's column`);
        assert(l.x >= 112 && l.x + l.w <= 688 && l.y >= 100 && l.y + l.h <= READOUTS_TOP, `${n} inside the visible HUD, above the readouts`);
    });
    assert(!['gear', 'car', 'gap', 'glowL', 'glowR', 'rev', 'g'].some((n) => n in LAYOUT), 'no readouts left here');
    x.r.setEnabled(false);
    assert.strictEqual(x.r.state(), 'off');
    assert(!cr.connected, 'the HUD let go');
});

test('drawing: the F Series HUD (480x240): the layout scaled; a hello without a HUD: nothing', async () => {
    assert.deepStrictEqual(hudSize('map:1088x480,hud:480x240'), { w: 480, h: 240 });
    assert.strictEqual(hudSize('map:1088x480,panel:1920x720'), null);
    const x = rig('hud:480x240');
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    const a = x.layer('navArrow');
    assert.deepStrictEqual([a.x, a.y, a.w, a.h], [Math.round(352 * 0.6), 50, Math.round(64 * 0.6), 32]);
    assert.strictEqual(x.layer('navDist').h, Math.round(x.r._fonts.dist.lineHeight * 0.5), 'a text as high as its font\'s line, scaled');
    x.r.setEnabled(false);
    const y = rig('map:1088x480');
    y.r.setEnabled(true);
    await until('no HUD', () => y.r.state() === 'no-hud');
    assert.strictEqual(y.cr().layers.size, 0);
    y.r.setEnabled(false);
});

test('drawing: the copies of cluster-render\'s client are the service\'s own', () => {
    const js = path.join(__dirname, '..', '..', '..', 'native', 'cluster-render', 'js');
    ['cluster_render_client.js', 'cluster_render_text.js'].forEach((f) =>
        assert(fs.readFileSync(path.join(__dirname, '..', 'src', f)).equals(fs.readFileSync(path.join(js, f))),
            `src/${f} differs from native/cluster-render/js/${f}: copy it again`));
    ['dist', 'unit', 'road'].forEach((f) => assert(FONT_DATA[f], `the ${f} font baked`));
});

/* ---- the route read ---- */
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
    const ra = u({ kind: 'roundabout', exit: -90, cw: true, roads: [-90, 0, 90] });
    assert.deepStrictEqual([deg(ra.u_a[0]), ra.u_cw[0], ra.u_r0.filter((r) => r !== nav.NONE).map(deg)], [-90, 1, [0, 90]],
        'Irish roundabout: clockwise, the first exit left, the others grey');
    assert.deepStrictEqual(nav.FAKE.map((f) => f.kind).filter((k, i, a) => a.indexOf(k) === i).sort(),
        nav.KINDS.filter((k) => k !== 'other').sort(), 'the test shows every kind');
});

test('route guidance: lanes read and checked; an exit without lanes drawn as its arrow alone', () => {
    assert.deepStrictEqual(nav.lanesOf([{ s: 2, a: [0, 45], h: 45 }, { s: 0, a: [-90] }, { s: 1, a: [] }]),
        [{ s: 2, a: [0, 45], h: 45 }, { s: 0, a: [-90], h: null }, { s: 1, a: [], h: null }]);
    [null, [], 'x', [{ s: 3, a: [0] }], [{ s: 1, a: [200] }], [{ s: 1, a: [0], h: 'x' }], [{ s: 2, a: [0], h: 90 }],
        Array.from({ length: 13 }, () => ({ s: 1, a: [0] }))].forEach((l) => assert.deepStrictEqual(nav.lanesOf(l), [], JSON.stringify(l)));
    const u = nav.laneUniforms([{ s: 2, a: [0, 45], h: 45 }, { s: 0, a: [-90], h: null }]);
    assert.deepStrictEqual([u.u_n, u.u_ang.length, u.u_meta.slice(0, 4)], [[2], 48, [2, 45, 0, 0]]);
    assert(nav.canDraw(nav.navOf({ nav: { kind: 'exit_left', dist: '1 km' } })), 'an exit the phone gives no lanes for: its arrow');
    assert(nav.canDraw(nav.navOf({ nav: { kind: 'keep_right' } })), 'a fork too');
    assert(!nav.canDraw(nav.navOf({ nav: { kind: 'other' } })), 'unknown never claimed');
    assert(!stepAside(LIVE({ nav: { kind: 'keep_right', dist: '2 km' } })), 'a lane-less fork keeps the HUD');
});

test('route guidance: distances, the countdown bar, road names the font can draw', () => {
    assert.deepStrictEqual(['250 m', '1.2 km', '1,5 km', '0.3 mi', '500 ft', 'soon', ''].map(nav.metres),
        [250, 1200, 1500, 0.3 * 1609.344, 152.4, null, null]);
    assert.deepStrictEqual(['900 m', '800 m', '200 m', '0 m', 'x'].map(nav.barFill), [null, 0, 0.75, 1, null]);
    const fonts = {};
    Object.keys(FONT_DATA).forEach((k) => {
        fonts[k] = text.Font.fromGlyphs(FONT_DATA[k].line, FONT_DATA[k].glyphs.map((g) => ({ code: g[0], w: g[1], h: g[2], left: g[3],
            top: g[4], advance: g[5], pixels: Buffer.alloc(g[1] * g[2]) })));
    });
    assert.strictEqual(nav.drawable(fonts.road, 'Sráid an Chéipéil'), 'Sráid an Chéipéil', 'Irish accents drawn');
    assert.strictEqual(nav.drawable(fonts.dist, '1.2'), '1.2');
    assert.deepStrictEqual(['210 m', '1.2 km', '1,5 km', '24', ''].map(splitUnit),
        [{ n: '210', unit: 'm' }, { n: '1.2', unit: 'km' }, { n: '1,5', unit: 'km' }, { n: '24', unit: '' }, { n: '', unit: '' }]);
    const long = nav.fit(fonts.road, 'Bóthar na Trá agus an Chuain Mhóir Thiar', 228);
    assert(long.endsWith('…') && fonts.road.measure(long, fonts.road.lineHeight, 0).width <= 228, long);
});

test('quiet guidance: distance thresholds, hysteresis and no invented instructions', () => {
    const n = (kind, dist, lanes) => nav.navOf({ nav: { kind, dist, lanes } });
    assert(!nav.guidanceNear(n('straight', '200 km')));
    assert(!nav.guidanceNear(n('left', '12 km')));
    assert(nav.guidanceNear(n('left', '1.5 km')));
    assert(nav.guidanceNear(n('left', '1.6 km'), true));
    assert(!nav.guidanceNear(n('left', '1.8 km'), true));
    assert(nav.guidanceNear(n('exit_left', '3 km')));
    assert(!nav.guidanceNear(n('exit_left', '3.1 km')));
    assert(nav.guidanceNear(n('right', '')));
    assert.strictEqual(nav.manoeuvreKey(n('right', '300 m')), nav.manoeuvreKey(n('right', '280 m')));
});

/* ---- drawn ---- */
test('drawing: a live route: the arrow, distance, unit, road and bar; the lanes where the phone says them', async () => {
    const st = LIVE({ nav: { kind: 'roundabout', dist: '200 m', road: 'Galway Road', exit: 90, cw: 1, roads: [-90, 0] } });
    const x = rig('hud:800x480', st);
    x.r.setEnabled(true);
    await until('drawn', () => x.r._built && x.shown().includes('navArrow'));
    assert.deepStrictEqual(x.shown(), ['navArrow', 'navBar', 'navClaim', 'navDist', 'navRoad', 'navUnit']);
    assert.deepStrictEqual([x.layer('navDist').text, x.layer('navUnit').text, x.layer('navRoad').text], ['200', 'm', 'Galway Road']);
    assert.deepStrictEqual(x.layer('navBar').u.u_fill, [0.75], '200 m of 800: three quarters full');
    assert(x.layer('navUnit').x > x.layer('navDist').x + 60 && x.layer('navUnit').x < x.layer('navDist').x + 110, 'the unit right after "200"');
    assert.deepStrictEqual([x.layer('navArrow').u.u_kind, x.layer('navArrow').u.u_cw], [[13], [1]]);
    assert.deepStrictEqual([x.layer('navArrow').x, x.layer('navArrow').w], [LAYOUT.navArrow.x, LAYOUT.navArrow.w]);
    x.st.value = LIVE({ nav: { kind: 'keep_left', dist: '2.5 km', road: 'M50',
        lanes: [{ s: 2, a: [-20], h: -20 }, { s: 1, a: [-20, 0] }, { s: 0, a: [0] }] } });
    await until('the lanes', () => x.shown().includes('navLanes'));
    assert.deepStrictEqual([x.layer('navLanes').u.u_n, x.layer('navLanes').u.u_meta.slice(0, 2)], [[3], [2, -20]]);
    assert.deepStrictEqual([x.layer('navLanes').x, x.layer('navLanes').y], [LAYOUT.navLanes.x, LAYOUT.navLanes.y]);
    x.st.value = LIVE({ nav: { kind: 'exit_right', dist: '1.8 km', road: 'Exit 9' } });
    await until('an exit without lanes: its arrow alone', () => x.layer('navRoad').text === 'Exit 9' && !x.shown().includes('navLanes'));
    assert(x.shown().includes('navArrow') && x.shown().includes('navDist'));
    x.st.value = {};
    await until('the route over', () => !x.shown().includes('navArrow'));
    assert.deepStrictEqual(x.shown(), []);
    x.r.setEnabled(false);
});

test('drawing: the colours are set on the texts: the unit blue, the road light', async () => {
    const x = rig('hud:800x480', LIVE({ nav: { kind: 'left', dist: '300 m', road: 'Quay' } }));
    x.r.setEnabled(true);
    await until('drawn', () => x.r._built && x.shown().includes('navUnit'));
    assert.deepStrictEqual([x.r._fx.navUnit.color, x.r._fx.navRoad.color], [COLORS[ACCENT], COLORS[SUB]]);
    x.r.setEnabled(false);
});

test('drawing: while the lease hides BMW\'s arrow, a far turn still shows ours (no blank HUD); without it only near', async () => {
    const far = { kind: 'right', dist: '12 km', road: 'N17' };
    const x = rig('hud:800x480', LIVE({ nav: far }));
    x.r.setEnabled(true);
    await until('the lease', () => x.r._built && x.layer('navClaim').hud_nav_claim === 1);
    await until('the far turn drawn', () => x.shown().includes('navArrow'));
    assert.deepStrictEqual([x.layer('navDist').text, x.layer('navUnit').text], ['12', 'km'], 'its distance with it');
    x.st.value = { guiding: 1, nav: far };
    await until('no lease: far turn hidden', () => !x.shown().includes('navArrow') && x.layer('navClaim').hud_nav_claim === 0);
    x.st.value = { guiding: 1, nav: { kind: 'right', dist: '900 m', road: 'N17' } };
    await until('near without the lease', () => x.shown().includes('navArrow'));
    x.r.setEnabled(false);
});

test('drawing: live navigation holds the HUD (BMW\'s arrows give way), with our arrow or the map; previews never', async () => {
    const x = rig('hud:800x480', LIVE({ nav: { kind: 'left', dist: '200 m' } }));
    x.r.setEnabled(true);
    await until('navigation claim', () => x.r._built && x.layer('navClaim').hud_nav_claim === 1);
    const count = () => x.cr().calls.filter((c) => c[0] === 'set' && c[2].hud_nav_claim === 1).length;
    const before = count();
    await until('lease renewed without a new manoeuvre', () => count() > before);
    x.st.value = { guiding: 1, nav_live: 0, nav: { kind: 'right', dist: '300 m' } };
    await until('preview does not claim', () => x.layer('navClaim').hud_nav_claim === 0);
    assert(!x.shown().includes('navArrow'), 'non-live route yields');
    x.st.value = LIVE({ nav: { kind: 'other', dist: '300 m' } });
    await sleep(600);
    assert.strictEqual(x.layer('navClaim').hud_nav_claim, 0, 'unknown yields');
    assert(!x.shown().includes('navArrow'), 'unknown never drawn as straight');
    x.st.value = LIVE({ hud: 1, hud_state: 'showing', nav: { kind: 'roundabout', dist: '120 m' } });
    await until('the map', () => x.layer('navClaim').hud_nav_claim === 1 && x.r._mapShown);
    assert(x.shown().includes('navArrow'), 'arrow remains available to the compositor');
    assert.strictEqual(x.layer('navArrow').hud_nav_arrow, 1);
    x.st.value = LIVE();
    await until('nothing to draw: let go', () => x.layer('navClaim').hud_nav_claim === 0);
    x.r.setEnabled(false);
});

test('drawing: beside the HUD map (336x152 from x 352): the arrow and distance left of it, the road and lanes under it', async () => {
    const st = LIVE({ hud: 1, hud_state: 'showing', hud_split_safe: 1, nav: { kind: 'keep_right', dist: '150 m', road: 'Quay',
        lanes: [{ s: 0, a: [0] }, { s: 2, a: [20], h: 20 }] } });
    const x = rig('hud:800x480', st);
    x.r.setEnabled(true);
    await until('split', () => x.r._built && x.r._split && x.shown().includes('navLanes'));
    const map = { x: MAP_LEFT, y: 100, w: 688 - MAP_LEFT, h: MAP_BOTTOM - 100 };
    const meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (const name of ['navArrow', 'navDist', 'navUnit', 'navRoad', 'navLanes']) {
        const l = x.layer(name);
        assert(l.visible, `${name} shown`);
        assert(!meets(l, map), `${name} clear of the map`);
        assert(l.x >= 352 || l.y + l.h <= 150, `${name} clear of BMW's column`);
        assert(l.y + l.h <= READOUTS_TOP, `${name} above the readouts`);
    }
    assert.deepStrictEqual([x.layer('navArrow').x, x.layer('navArrow').w], [SPLIT.navArrow.x, SPLIT.navArrow.w]);
    assert(x.layer('navRoad').y >= MAP_BOTTOM && x.layer('navLanes').y >= MAP_BOTTOM, 'under the map');
    assert.strictEqual(x.layer('navArrow').hud_nav_arrow, 0, 'beside the map, not under it');
    assert(!x.shown().includes('navBar'), 'no bar beside the map');
    assert.strictEqual(x.layer('navRoad').align, 'center');
    assert.strictEqual(x.layer('navRoad').x + x.layer('navRoad').w / 2, 520);
    x.st.value = Object.assign({}, st, { hud_map_x: 448, hud_map_w: 240 });
    await until('road follows resized viewport', () => x.layer('navRoad').x === 448 && x.layer('navRoad').w === 240);
    assert.strictEqual(x.layer('navRoad').align, 'center');
    assert.strictEqual(x.layer('navRoad').x + x.layer('navRoad').w / 2, 568);
    x.st.value = Object.assign({}, st, { hud_split_safe: 0 });
    await until('unbounded: not beside it', () => !x.r._split);
    x.st.value = Object.assign({}, st, { hud_state: 'idle' });
    await until('map closed', () => !x.r._split && x.layer('navArrow').x === LAYOUT.navArrow.x);
    assert.strictEqual(x.layer('navRoad').align, 'left');
    assert(x.layer('navArrow').y >= 210 && x.layer('navDist').y >= 210);
    assert(x.layer('navRoad').y + x.layer('navRoad').h <= READOUTS_TOP);
    assert(READOUTS_TOP - (x.layer('navBar').y + x.layer('navBar').h) <= 12);
    x.r.setEnabled(false);
});

test('drawing: fades are stepped here (no renderer clock); a new turn eases in; a stale one hides at once', async () => {
    const x = rig('hud:800x480', null, null, 240);
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    x.cr().animate = () => { throw new Error('the renderer\'s clock is not used'); };
    x.st.value = LIVE({ nav: { kind: 'left', dist: '300 m', road: 'Quay' } });
    await until('shown', () => x.layer('navArrow').visible === 1);
    const alpha = () => x.layer('navArrow').u.u_alpha[0];
    assert.strictEqual(alpha(), 0, 'from nothing');
    x.advance(120);
    x.r._fadeStep();
    assert(alpha() > 0.3 && alpha() < 0.7, `halfway: ${alpha()}`);
    x.advance(200);
    x.r._fadeStep();
    assert.strictEqual(alpha(), 1, 'in');
    assert.strictEqual(x.layer('navRoad').color[3], COLORS[SUB][3], 'a text fades by its colour\'s alpha');
    /* a new turn: replaced at once, eased in from 0.30 */
    x.st.value = LIVE({ nav: { kind: 'right', dist: '600 m', road: 'Dock' } });
    await until('new turn', () => x.layer('navRoad').text === 'Dock');
    assert(Math.abs(alpha() - 0.3) < 1e-9, `the new arrow from 0.30: ${alpha()}`);
    x.advance(300);
    x.r._fadeStep();
    assert.strictEqual(alpha(), 1);
    /* gone stale: hidden at once, never faded */
    x.st.value = { guiding: 1, nav_live: 0 };
    await until('hidden at once', () => x.layer('navArrow').visible === 0);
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
        assert(!x.cr().calls.slice(first).some((c) => c[0] === 'set' && c[2].hud_nav_claim === 0));
        x.st.value = { nav_live: 0 };
        await until('cancel', () => !x.layer('navClaim').visible);
        const renderer = x.cr();
        x.r.setEnabled(false);
        assert(!renderer.connected);
    } finally { x.r.setEnabled(false); }
});

test('lease: the phone\'s turn held 20 s (waze-on-cluster\'s hold); stale files and malformed TTLs never renew it', () => {
    assert.strictEqual(STATUS_MAX_AGE_MS, 20000);
    const st = { nav_live: 1, nav_quiet: 1, nav_ttl_ms: 15000 };
    assert(!stepAside(checkedStatus(st, 14999)));
    for (const age of [15000, 20001, NaN, -2000]) assert(stepAside(checkedStatus(st, age)), `age ${age}`);
    for (const ttl of [0, -1, 20001, '500', null]) assert(stepAside(checkedStatus(Object.assign({}, st, { nav_ttl_ms: ttl }), 0)), `ttl ${ttl}`);
    assert(stepAside(checkedStatus({ nav_live: 1, nav_quiet: 1 }, 20000)));
    assert(stepAside(Object.assign({}, st, { bmw_route: 1 })));
    assert.strictEqual(hudMapShown({ hud: 1, hud_state: 'showing', hud_standby: 1 }), false, 'between junctions');
    assert.strictEqual(hudMapShown({ hud: 1, hud_state: 'showing', bmw_route: 1 }), false, 'BMW\'s route');
    assert.strictEqual(hudMapShown(null), false);
});

test('lease: a reconnect never replays it; a lost status lets go', async () => {
    const x = rig('hud:800x480', { nav_live: 1, nav_quiet: 1 });
    x.r.setEnabled(true);
    try {
        await until('held', () => x.r._built && x.layer('navClaim').visible);
        x.cr().emit('disconnected');
        assert(!x.layer('navClaim').visible && !x.shown().includes('navArrow'));
        x.cr().emit('ready');
        assert(!x.layer('navClaim').visible, 'reconnect cannot replay the previous lease');
        await until('new poll', () => x.layer('navClaim').visible);
        x.advance(5000);
        x.st.value = null;
        await until('lost status', () => !x.layer('navClaim').visible);
    } finally { x.r.setEnabled(false); }
});

/* ---- the layout page ---- */
test('layout: only the route guidance\'s elements; the readouts\' saved offsets dropped; moves kept within limits', () => {
    assert.deepStrictEqual(lay.ELEMENTS.map((e) => e.id), ['nav', 'turn', 'turnDistance', 'road', 'lanes']);
    const v = lay.normalize({ gear: { x: 20, y: 5 }, ahead: { x: 3, y: 1 }, nav: { x: 10, y: -4 } });
    assert.deepStrictEqual(Object.keys(v), ['nav', 'turn', 'turnDistance', 'road', 'lanes']);
    assert.deepStrictEqual(v.nav, { x: 10, y: -4 });
    assert.deepStrictEqual(lay.move(v, 'nav', 1000, -1000).nav, { x: lay.MAX_X, y: -lay.MAX_Y });
    assert.deepStrictEqual(lay.move(v, 'gear', 10, 0), v, 'an element not here: unchanged');
    let w = lay.move(null, 'nav', 5, -2);
    w = lay.resize(w, 'turn', 'scale', 25);
    w = lay.move(w, 'turn', -1, 1);
    assert.deepStrictEqual(lay.place('navArrow', LAYOUT.navArrow, w), { x: LAYOUT.navArrow.x + 4, y: LAYOUT.navArrow.y - 1, w: 80, h: 80 });
    assert.deepStrictEqual(lay.place('navRoad', { x: 426, y: 150 }, w), { x: 431, y: 148 });
    assert.deepStrictEqual(lay.reset(w), lay.normalize(null));
    assert.deepStrictEqual(lay.groupParts('navArrow'), lay.ELEMENTS[0].parts);
});

test('layout: moving or growing what sits above BMW\'s speed keeps it above; nothing moved over the readouts', async () => {
    const x = rig('hud:800x480', null, lay.move(lay.normalize(null), 'nav', 0, 1));
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    const lanes = x.r._rect('navLanes', x.r._layoutOf('navLanes'));
    assert.strictEqual(lanes.x, LAYOUT.navLanes.x, 'the lanes stay left of the arrow');
    assert(lanes.y + lanes.h <= 150, 'and above the speed column');
    x.r.setOffsets(lay.move(x.r.offsets(), 'road', 0, 200));
    const road = x.layer('navRoad');
    assert(road.y + road.h <= READOUTS_TOP, 'never moved over the readouts');
    x.r.setEnabled(false);
});

test('layout: the test shows made-up guidance with the switch off; a demo map in the map\'s corner; ending it lets go', async () => {
    const x = rig('hud:800x480');
    const seen = [];
    x.r.on('test', (v) => seen.push(v));
    x.r.setTest('comfort');
    assert.strictEqual(x.r.testView(), 'comfort');
    await until('ready', () => x.r._built);
    x.advance(1300);
    x.r._draw();
    assert(x.shown().includes('navArrow') && x.shown().includes('navDist'), x.shown().join());
    const map = x.layer('testMap');
    assert.deepStrictEqual([map.x, map.y, map.w, map.h, map.yield], [MAP_LEFT, 100, 336, 148, 1]);
    assert(!x.layer('navClaim').visible, 'a test never takes BMW\'s arrows away');
    assert.strictEqual(x.layer('navArrow').x, SPLIT.navArrow.x, 'beside the demo map');
    x.r._mapShown = true;
    x.r._draw();
    assert(!x.r._layers.testMap, 'the real map removes the demo');
    x.r.setTest(null);
    assert.strictEqual(x.r.state(), 'off', 'the switch off: the HUD let go');
    assert.deepStrictEqual(seen, ['comfort', null]);
    assert.deepStrictEqual([0, 1, 2, 3, 4].map((i) => nav.demoFrame(i * 6000 + 2000).nav.kind),
        ['right', 'left', 'exit_left', 'roundabout', 'arrive']);
});

test('drawing: the layers where the layout says, moved at once when it changes', async () => {
    const x = rig('hud:800x480', null, lay.move(lay.normalize(null), 'turn', 30, 20));
    x.r.setEnabled(true);
    await until('ready', () => x.r.state() === 'waiting');
    assert.deepStrictEqual([x.layer('navArrow').x, x.layer('navArrow').y], [LAYOUT.navArrow.x + 30, LAYOUT.navArrow.y + 20]);
    assert.deepStrictEqual([x.layer('navDist').x, x.layer('navDist').y], [LAYOUT.navDist.x, ty('navDist')]);
    const before = x.cr().calls.length;
    x.r.setOffsets(lay.move(x.r.offsets(), 'road', -10, 6));
    const sets = x.cr().calls.slice(before).filter((c) => c[0] === 'set' && c[2].x !== undefined);
    assert.deepStrictEqual(sets.map((c) => Object.keys(x.r._layers).find((n) => x.r._layers[n].ref === c[1])).sort(),
        ['navBar', 'navRoad'], 'only what moved is sent');
    const n = x.cr().calls.length;
    x.r.setOffsets(x.r.offsets());
    assert.strictEqual(x.cr().calls.length, n, 'the same layout again: nothing sent');
    x.r.setEnabled(false);
});

/* ---- the switch ---- */
test('setting: on until switched off, kept in the first folder that takes it; the layout beside it', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'woc-hud-'));
    const none = path.join(d, 'missing', 'deeper');
    let s = new HudSetting({ dirs: [none, d] });
    assert.strictEqual(s.on, true);
    assert.strictEqual(s.set(false), true);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(d, 'hud_readouts.json'), 'utf8')), { on: false, layout: lay.normalize(null) });
    assert.strictEqual(s.setLayout(lay.move(s.layout, 'nav', 20, -10)), true);
    s = new HudSetting({ dirs: [none, d] });
    assert.strictEqual(s.on, false, 'read back');
    assert.deepStrictEqual(s.layout.nav, { x: 20, y: -10 }, 'the layout read back');
    fs.writeFileSync(path.join(d, 'hud_readouts.json'), 'nonsense');
    assert.strictEqual(new HudSetting({ dirs: [d] }).on, true, 'an unreadable file: on');
});

/* ---- packaging ---- */
test('packaging: every app module a module requires is in mgu-app.json; the readouts\' modules and proxies gone', () => {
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
    ['hud_signals.js', 'hud_model.js', 'hud_mirror.js', 'hud_readouts.js'].forEach((f) =>
        assert(!fs.existsSync(path.join(dir, 'src', f)), `src/${f} is robertn_hud_readouts' now`));
    const proxies = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'package', 'manifest.json'), 'utf8')).proxies);
    ['de.bmw.dass.GapVehicleAhead', 'de.bmw.powertrain.Powertrain', 'de.bmw.infotainment.misc.MDrive']
        .forEach((p) => assert(proxies.indexOf(p) < 0, `${p}: no longer asked for`));
    assert.deepStrictEqual(NAV_PARTS, ['navArrow', 'navDist', 'navUnit', 'navRoad', 'navBar', 'navLanes']);
});

test('split roundabout distance leaves room for feet', async () => {
    const x = rig('hud:800x480', LIVE({ hud: 1, hud_state: 'showing', hud_split_safe: 1,
        nav: { kind: 'roundabout', exit: 90, dist: '1000 ft', road: 'Quay' } }));
    x.r.setEnabled(true);
    try {
        await until('unit', () => x.r._split && x.shown().includes('navUnit'));
        const d = x.layer('navDist'), u = x.layer('navUnit');
        const end = d.x + x.r._fonts.dist.measure(d.text, d.h, 0).width;
        assert(end <= u.x, 'number ends at ' + end + ', unit starts at ' + u.x);
        assert(u.x + u.w <= MAP_LEFT);
        const fitted = d.h;
        x.st.value = LIVE({ hud: 1, hud_state: 'showing', hud_split_safe: 1,
            nav: { kind: 'roundabout', exit: 90, dist: '90 ft', road: 'Quay' } });
        await until('shorter distance', () => d.text === '90');
        assert(d.h > fitted, 'restore full height once the distance fits');
    } finally { x.r.setEnabled(false); }
});

test('grouped whole feet match ungrouped feet, decimal kilometres still work', () => {
    assert.strictEqual(nav.metres('1,5 km'), 1500);
    assert.strictEqual(nav.metres('1,000 ft'), nav.metres('1000 ft'));
    assert.strictEqual(nav.metres('1.500 m'), 1500);
    assert.strictEqual(nav.metres('1,000 km'), 1000);
    assert.strictEqual(nav.metres('0.500 mi'), nav.metres('0.5 mi'));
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
