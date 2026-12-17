// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Where the driver put each readout: per element of the layout page's
 * drop-down, an offset from its place (x, y, HUD pixels of the 800x480
 * layout) and a size (scale, per cent, about its middle). The blind-spot
 * glows move as a pair, mirrored: right moves the left glow right and the
 * right glow left (both inwards).
 *
 *   normalize(saved)                      -> a whole layout, every value within bounds
 *   move(layout, element, dx, dy)         -> the layout with that element moved
 *   resize(layout, element, steps)        -> ... sized SCALE_STEP per cent a step
 *   reset(layout, element) / reset(layout) (all)
 *   place(layer, rect, layout)            -> the layer's rect as the driver set it
 */

/* the drop-down's rows: [element, its English label, the layers it moves] */
const ELEMENTS = [
    ['gear', 'Gear', ['gear']],
    ['ahead', 'Car ahead', ['ahead']],
    ['rail', 'Line under the speed', ['rail']],
    ['blind', 'Blind-spot glows', ['blindL', 'blindR']],
    ['rev', 'Rev band (Sport)', ['rev']],
    ['sportGear', 'Gear and rpm (Sport)', ['sportGear']],
    ['g', 'G-forces (Sport)', ['g']],
    ['sportAhead', 'Car ahead (Sport)', ['sportAhead']],
    ['temps', 'Oil and coolant (Sport)', ['temps']],
];
const NAMES = ELEMENTS.map((e) => e[0]);
const MAX_X = 300, MAX_Y = 200;
const STEP = 10, FINE_STEP = 1;
const SCALE_MIN = 50, SCALE_MAX = 200, SCALE_STEP = 10;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const int = (v, d) => (typeof v === 'number' && isFinite(v) ? Math.round(v) : d);

function normalize(saved) {
    const out = {};
    NAMES.forEach((n) => {
        const s = saved && typeof saved === 'object' && saved[n] && typeof saved[n] === 'object' ? saved[n] : {};
        out[n] = { x: clamp(int(s.x, 0), -MAX_X, MAX_X), y: clamp(int(s.y, 0), -MAX_Y, MAX_Y),
            scale: clamp(int(s.scale, 100), SCALE_MIN, SCALE_MAX) };
    });
    return out;
}

function move(layout, element, dx, dy) {
    const l = normalize(layout);
    if (!l[element]) return l;
    l[element].x = clamp(l[element].x + dx, -MAX_X, MAX_X);
    l[element].y = clamp(l[element].y + dy, -MAX_Y, MAX_Y);
    return l;
}

function resize(layout, element, steps) {
    const l = normalize(layout);
    if (!l[element]) return l;
    l[element].scale = clamp(l[element].scale + steps * SCALE_STEP, SCALE_MIN, SCALE_MAX);
    return l;
}

function reset(layout, element) {
    const l = normalize(element === undefined ? null : layout);
    if (element !== undefined && l[element]) l[element] = { x: 0, y: 0, scale: 100 };
    return l;
}

/* the element a layer belongs to */
function elementOf(layer) {
    const e = ELEMENTS.find((row) => row[2].indexOf(layer) >= 0);
    return e ? e[0] : null;
}

/* the layer's rect, moved and sized about its middle as the driver set its element */
function place(layer, rect, layout) {
    const name = elementOf(layer);
    const s = name && layout && layout[name] ? layout[name] : { x: 0, y: 0, scale: 100 };
    const dx = layer === 'blindR' ? -s.x : s.x;
    const k = s.scale / 100;
    const w = Math.round(rect.w * k), h = Math.max(1, Math.round(rect.h * k));
    return { x: Math.round(rect.x + rect.w / 2 - w / 2 + dx), y: Math.round(rect.y + rect.h / 2 - h / 2 + s.y), w: w, h: h };
}

/* the layout page's position line: "x +10, y −20, 120 %" */
function describe(layout, element) {
    const s = normalize(layout)[element];
    if (!s) return '';
    const sign = (v) => (v > 0 ? '+' + v : v < 0 ? '−' + -v : '0');
    return `x ${sign(s.x)}, y ${sign(s.y)}, ${s.scale} %`;
}

/* the view the layout page's test shows for an element */
function testMode(element) {
    return ['rev', 'sportGear', 'g', 'sportAhead', 'temps'].indexOf(element) >= 0 ? 'sport' : 'comfort';
}

module.exports = { ELEMENTS, NAMES, normalize, move, resize, reset, place, elementOf, describe, testMode,
    MAX_X, MAX_Y, STEP, FINE_STEP, SCALE_MIN, SCALE_MAX, SCALE_STEP };
