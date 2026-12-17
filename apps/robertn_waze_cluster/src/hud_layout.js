// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Where the driver moved each part of the HUD's route guidance (the HUD
 * layout page). No I/O.
 *
 * An element is one or more of hud_guidance.js's layers that move together
 * (the arrow, its distance and the road). Its offset is in the 800x480
 * HUD's pixels, scaled like the layout to the HUD the car has. The gear,
 * the car ahead and the blind spot moved to robertn_hud_readouts, with
 * their own layout page there; their saved offsets here are dropped.
 *
 *   const off = normalize(saved);            // { nav: { x, y }, ... }, none left out
 *   move(off, 'nav', 10, 0)                  // -> a new offsets object
 *   place('navArrow', LAYOUT.navArrow, off)  // -> { x, y } on the 800x480 HUD
 */

/* the elements, in the page's order, and their layers */
const ELEMENTS = [
    { id: 'nav', name: 'Route guidance', parts: ['navArrow', 'navDist', 'navUnit', 'navRoad', 'navBar', 'navLanes', 'navClaim'], view: 'comfort' },
    { id: 'turn', name: 'Route guidance', suffix: ' · Arrow', parts: ['navArrow'], view: 'comfort' },
    { id: 'turnDistance', name: 'Route guidance', suffix: ' · 300 m', parts: ['navDist', 'navUnit'], view: 'comfort' },
    { id: 'road', name: 'Route guidance', suffix: ' · Road', parts: ['navRoad', 'navBar'], view: 'comfort' },
    { id: 'lanes', name: 'Route guidance', suffix: ' · Lanes', parts: ['navLanes'], view: 'comfort' },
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

/* a layer's place: its layout's x, y moved by its element's offset */
function place(part, rect, offsets) {
    const e = ofPart[part];
    const at = { x: rect.x, y: rect.y };
    if (!e || !offsets || part === 'navClaim') return at;
    for (const item of [parent[e.id], e]) {
        const o = item && offsets[item.id];
        if (!o) continue;
        at.x += o.x;
        at.y += o.y;
        if (o.width || o.height || o.scale) {
            const scale = 1 + (o.scale || 0) / 100;
            at.w = Math.round((at.w === undefined ? rect.w : at.w) * scale) + (o.width || 0);
            at.h = Math.round((at.h === undefined ? rect.h : at.h) * scale) + (o.height || 0);
        }
    }
    return at;
}

/* the parts that move together with part p: its group's (the outermost element holding it) */
function groupParts(p) {
    const e = ofPart[p];
    if (!e) return [p];
    return (parent[e.id] || e).parts;
}

module.exports = { ELEMENTS, MAX_X, MAX_Y, STEP, FINE_STEP, normalize, move, resize, reset, place, groupParts,
    elementOf: (p) => ofPart[p] || null };
