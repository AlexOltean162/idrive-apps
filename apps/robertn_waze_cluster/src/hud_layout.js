// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Where the driver moved each HUD readout (the HUD layout page), and the
 * made-up values its test shows. No I/O.
 *
 * An element is one or more of hud_readouts.js's layers that move together
 * (the car ahead's symbol, distance and closing speed). Its offset is in the
 * 800x480 HUD's pixels, scaled like the layout to the HUD the car has. The
 * blind spot's two glows move apart (right) and together (left) as a pair,
 * and up and down together.
 *
 *   const off = normalize(saved);            // { gear: { x, y }, ... }, none left out
 *   move(off, 'gear', 10, 0)                 // -> a new offsets object
 *   place('glowL', LAYOUT.glowL, off)        // -> { x, y } on the 800x480 HUD
 *   fakeCar(ms, 'sport')                     // the test's car at ms into it
 */

/* the elements, in the page's order: its layers, and the view the test shows it in */
const ELEMENTS = [
    { id: 'gear', name: 'Gear', parts: ['gear'], view: 'comfort' },
    { id: 'ahead', name: 'Car ahead', parts: ['car', 'gap', 'gapUnit', 'gapRule', 'gapM', 'relIcon', 'rel'], view: 'comfort' },
    { id: 'rev', name: 'Rev band', parts: ['rev'], view: 'sport' },
    { id: 'sportGear', name: 'Gear and rpm (Sport)', parts: ['big', 'rpm'], view: 'sport' },
    { id: 'g', name: 'G-forces', parts: ['g', 'gText'], view: 'sport' },
    { id: 'sportAhead', name: 'Car ahead (Sport)', parts: ['sportGap'], view: 'sport' },
    { id: 'temps', name: 'Oil and coolant', parts: ['temps'], view: 'sport' },
    { id: 'blind', name: 'Blind-spot glows', parts: ['glowL', 'glowR'], view: null },
    { id: 'nav', name: 'Route guidance', parts: ['navArrow', 'navDist', 'navUnit', 'navRoad', 'navBar', 'navLanes', 'navClaim'], view: 'comfort' },
    { id: 'rail', name: 'Gear', suffix: ' · Divider', parts: ['gearLine'], view: 'comfort' },
    { id: 'carIcon', name: 'Car ahead', suffix: ' · Icon', parts: ['car'], view: 'comfort' },
    { id: 'seconds', name: 'Car ahead', suffix: ' · 1.8 s', parts: ['gap', 'gapUnit'], view: 'comfort' },
    { id: 'metres', name: 'Car ahead', suffix: ' · 45 m', parts: ['gapM'], view: 'comfort' },
    { id: 'rate', name: 'Car ahead', suffix: ' · ±', parts: ['relIcon', 'rel'], view: 'comfort' },
    { id: 'sportNumber', name: 'Gear', suffix: ' · Sport', parts: ['big'], view: 'sport' },
    { id: 'rpmText', name: 'Rev band', suffix: ' · rpm', parts: ['rpm'], view: 'sport' },
    { id: 'gDot', name: 'G-forces', suffix: ' · ○', parts: ['g'], view: 'sport' },
    { id: 'gValue', name: 'G-forces', suffix: ' · 0.3 g', parts: ['gText'], view: 'sport' },
    { id: 'turn', name: 'Route guidance', suffix: ' · Arrow', parts: ['navArrow'], view: 'comfort' },
    { id: 'turnDistance', name: 'Route guidance', suffix: ' · 300 m', parts: ['navDist', 'navUnit'], view: 'comfort' },
    { id: 'road', name: 'Route guidance', suffix: ' · Road', parts: ['navRoad', 'navBar'], view: 'comfort' },
    { id: 'lanes', name: 'Route guidance', suffix: ' · Lanes', parts: ['navLanes'], view: 'comfort' },
    { id: 'leftMarker', name: 'Blind-spot glows', suffix: ' · L', parts: ['glowL'], view: null },
    { id: 'rightMarker', name: 'Blind-spot glows', suffix: ' · R', parts: ['glowR'], view: null },
];
/* how far an element may go from where it starts */
const MAX_X = 300, MAX_Y = 200;
const STEP = 10, FINE_STEP = 1;

const byId = {};
const ofPart = {};
const parent = {};
ELEMENTS.forEach((e) => {
    byId[e.id] = e;
    e.parts.forEach((p) => { if (ofPart[p]) parent[e.id] = ofPart[p]; ofPart[p] = e; });
});

const clamp = (v, m) => Math.max(-m, Math.min(m, Math.round(v)));
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);

/* every element's offset, from a saved object (anything else: all at 0) */
function normalize(saved) {
    const out = {};
    ELEMENTS.forEach((e) => {
        const s = saved && typeof saved === 'object' && saved[e.id];
        out[e.id] = { x: clamp(num(s && s.x), MAX_X), y: clamp(num(s && s.y), MAX_Y) };
        for (const key of ['width', 'height', 'scale']) {
            const delta = clamp(num(s && s[key]), key === 'scale' ? 50 : 300);
            if (delta) out[e.id][key] = delta;
        }
    });
    return out;
}

function resize(offsets, id, key, delta) {
    const out = normalize(offsets);
    if (!byId[id] || !['width', 'height', 'scale'].includes(key)) return out;
    out[id][key] = (out[id][key] || 0) + delta;
    return normalize(out);
}

/* offsets with id moved by dx, dy (within the limits); id null or unknown: unchanged */
function move(offsets, id, dx, dy) {
    const out = normalize(offsets);
    if (!byId[id]) return out;
    out[id].x = clamp(out[id].x + dx, MAX_X);
    out[id].y = clamp(out[id].y + dy, MAX_Y);
    return out;
}

function reset(offsets, id) {
    const out = normalize(offsets);
    if (id === undefined || id === null) return normalize(null);
    if (byId[id]) out[id] = { x: 0, y: 0 };
    return out;
}

/* a layer's place: its layout's x, y moved by its element's offset (the left glow mirrored) */
function place(part, rect, offsets) {
    const e = ofPart[part];
    const at = { x: rect.x, y: rect.y };
    if (!e || !offsets || part === 'navClaim') return at;
    for (const item of [parent[e.id], e]) {
        const o = item && offsets[item.id];
        if (!o) continue;
        at.x += item.id === 'blind' && part === 'glowL' ? -o.x : o.x;
        at.y += o.y;
        if (o.width || o.height || o.scale) {
            const scale = 1 + (o.scale || 0) / 100;
            at.w = Math.round((at.w === undefined ? rect.w : at.w) * scale) + (o.width || 0);
            at.h = Math.round((at.h === undefined ? rect.h : at.h) * scale) + (o.height || 0);
        }
    }
    return at;
}

/* The test's car at ms into it: in comfort, D3-D6 and a car ahead 15-45 m
 * away that closes and pulls away (amber and red, then ▼); in Sport the rpm
 * sweeping to the red and back, the gear with it, the g dot going round,
 * the oil cold, warm, then hot; a car in the blind spot left, then right. */
function fakeCar(ms, view, now) {
    const t = Math.max(0, ms);
    const wave = (period) => 0.5 - 0.5 * Math.cos(2 * Math.PI * t / period);
    const sport = view === 'sport';
    const sweep = wave(6000);
    const blind = t % 6000;
    return {
        mode: sport ? 'sport' : 'comfort',
        stage: sport ? 'S' : 'D',
        speedKmh: 90,
        speedAt: now === undefined ? t : now,
        gapAt: now === undefined ? t : now,
        gear: sport ? 1 + Math.min(5, Math.floor(sweep * 6)) : 3 + Math.floor(t / 3000) % 4,
        aheadId: 1,
        gapM: 30 + 15 * Math.cos(2 * Math.PI * t / 12000),
        rpm: 900 + 5900 * sweep,
        gLat: 0.9 * Math.sin(2 * Math.PI * t / 5000),
        gLong: 0.6 * Math.cos(2 * Math.PI * t / 5000),
        oilC: 60 + 80 * wave(20000),
        coolantC: 88,
        blindLeft: blind < 2000,
        blindRight: blind >= 3000 && blind < 5000,
    };
}

/* the parts that move together with part p: its group's (the outermost element holding it) */
function groupParts(p) {
    const e = ofPart[p];
    if (!e) return [p];
    return (parent[e.id] || e).parts;
}

module.exports = { ELEMENTS, MAX_X, MAX_Y, STEP, FINE_STEP, normalize, move, resize, reset, place, fakeCar, groupParts,
    elementOf: (p) => ofPart[p] || null };
