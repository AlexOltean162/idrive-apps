// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The readouts' pictures: one image layer each on the HUD, drawn here on the
 * CPU (src/raster.js) from the model's view (src/model.js). Each ELEMENTS
 * entry has its place on an 800x480 HUD (rect; src/hud.js moves and scales
 * it as the driver set it, and scales it to a smaller HUD), the views it is
 * in (shows), and:
 *
 *   key(view)             what it shows, as a string: drawn again only when it changes
 *   draw(img, view)       draws it in a cleared img of rect's size
 *
 * Comfort (every drive mode but Sport), one row under BMW's speed rail:
 *   rail   a hairline continuing the rail BMW draws under its speed
 *   gear   D3, S4, M5, P, R, N beside BMW's speed
 *   ahead  the car ahead: an icon, the time gap big (1.8 s), and beside it,
 *          small, the speed difference (closing or pulling away, km/h) over
 *          the distance (42 m). Under HEADWAY_MIN_KMH, or with the speed not
 *          known, the distance is the big number. The gap, distance and
 *          three bars share a colour independent of the closing speed.
 * Sport (while no route guides: its rev band and gear take the place the
 * turn arrow and HUD map use): rev, sportGear, g, sportAhead, temps.
 * Both: a steady amber car with radar arcs on the affected side.
 */
const { Canvas, font, seg, box } = require('./raster.js');
const FONTS = require('./font_data.js');
const { TONE } = require('./model.js');

/* 800x480: the HUD's visible part is about x 112..688, y 100..380 */
const HUD_W = 800, HUD_H = 480;

const COLORS = {};
COLORS[TONE.white] = [1, 1, 1, 1];
COLORS[TONE.amber] = [1, 0.78, 0.2, 1];
COLORS[TONE.red] = [1, 0.4, 0.3, 1];
COLORS[TONE.dim] = [0.85, 0.88, 0.91, 0.75];
COLORS[TONE.green] = [0.5, 1, 0.72, 1];
COLORS[TONE.yellow] = [1, 0.9, 0.12, 1];
const WHITE = COLORS[TONE.white], DIM = COLORS[TONE.dim], FAINT = [1, 1, 1, 0.28], RED = COLORS[TONE.red];
const STEEL = [0.93, 0.97, 1, 1], SUB = [0.93, 0.96, 1, 0.85], MARKER = [1, 0.77, 0.02, 1];
const INACTIVE = [0.8, 0.8, 0.8, 0.48];
const colorOf = (tone) => COLORS[tone] || WHITE;

const f = (name) => font(FONTS, name);

/* the car ahead, from behind: body, cabin, wheels; w x h about 30 x 22 */
function carIcon(img, x, y, color) {
    img.shape(x, y, 32, 24, (px, py) => {
        const body = box(px - (x + 16), py - (y + 15), 14, 5.5, 3);
        const cabin = box(px - (x + 16), py - (y + 7), 9.5, 4.5, 3);
        const wheelL = box(px - (x + 7), py - (y + 21.5), 3, 2.5, 1.2);
        const wheelR = box(px - (x + 25), py - (y + 21.5), 3, 2.5, 1.2);
        /* the rear window and lamps cut out of the shape, so it reads at 30 px */
        const glass = box(px - (x + 16), py - (y + 7.6), 7, 2.6, 1.5);
        const lampL = box(px - (x + 8), py - (y + 14), 3, 1.4, 0.8);
        const lampR = box(px - (x + 24), py - (y + 14), 3, 1.4, 0.8);
        const solid = Math.min(body, cabin, wheelL, wheelR);
        return Math.max(solid, -glass, -lampL, -lampR);
    }, color);
}

/* a small triangle: up (dir 1, the gap closing), down (dir -1, opening); centred on x, y */
function triangle(img, x, y, dir, color) {
    const s = 5;
    img.shape(x - s - 1, y - s - 1, 2 * s + 2, 2 * s + 2, (px, py) => {
        const a = [x - s, y + dir * s * 0.7];
        const b = [x + s, y + dir * s * 0.7];
        const c = [x, y - dir * s * 0.8];
        const inside = (p, q) => (q[0] - p[0]) * (py - p[1]) - (q[1] - p[1]) * (px - p[0]);
        const s1 = inside(a, b), s2 = inside(b, c), s3 = inside(c, a);
        const ins = (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
        const d = Math.min(seg(px, py, a[0], a[1], b[0], b[1]), seg(px, py, b[0], b[1], c[0], c[1]), seg(px, py, c[0], c[1], a[0], a[1]));
        return ins ? -d : d;
    }, color);
}

/* the car ahead's big number and its unit: { big, unit, small } */
function aheadParts(a) {
    if (!a) return null;
    const m = a.m;
    const metres = m < 10 ? m.toFixed(1).replace(/\.0$/, '') : String(Math.round(m));
    if (a.headway) {
        return { big: a.headway.replace(/ s$/, ''), unit: 's', small: metres + ' m' };
    }
    return { big: metres, unit: 'm', small: '' };
}

/* the speed difference as shown: "6 km/h", with its direction (1 closing, -1 opening, 0 or null none) */
function relOf(a) {
    if (!a || !a.rel || a.dir === null) return { text: '', dir: null };
    return { text: a.rel, dir: a.dir };
}

/* With no car ahead (none seen, or lost for longer than the model's AHEAD_HOLD_MS), the row keeps its
 * footprint, grey, every number a dash. A car lost for a split second stays as it was (src/model.js). */
function carAndBars(img, car, bars) {
    carIcon(img, 0, 8, car);
    for (let i = 0; i < 3; i++) img.fillRect(7 - 2 * i, 35 + 5 * i, 18 + 4 * i, 3, bars);
}

/* ink: the dashes' and the car's colour; bars: the three bars' (lit in the start check, src/hud.js) */
function inactiveAhead(img, ink, bars) {
    ink = ink || INACTIVE;
    carAndBars(img, ink, bars || ink);
    img.fillRect(44, 27, 24, 4, ink);
    img.fillRect(74, 27, 24, 4, ink);
    img.text(f('unit'), 's', 106, 47, ink, 'left');
    img.fillRect(168, 12, 2, 36, FAINT);
    img.text(f('tiny'), '-- km/h', 178, 26, ink, 'left');
    img.text(f('tiny'), '-- m', 178, 47, ink, 'left');
}

const ELEMENTS = {
    rail: {
        rect: { x: 336, y: 329, w: 352, h: 3 },
        shows: ['comfort'],
        key: () => 'rail',
        draw(img) {
            img.shape(0, 0, img.w, img.h, (px, py) => box(px - img.w / 2, py - img.h / 2, img.w / 2 - 0.5, 1, 1), [1, 1, 1, 0.55]);
        },
    },
    gear: {
        /* Centre at x 357 between the speed unit (~280) and the car (~434). */
        rect: { x: 317, y: 342, w: 80, h: 38 },
        shows: ['comfort'],
        key: (v) => v.gear || '',
        draw(img, v) {
            if (!v.gear) return;
            img.text(f('gear'), v.gear, img.w / 2, 33, STEEL, 'center');
        },
    },
    ahead: {
        rect: { x: 432, y: 328, w: 256, h: 54 },
        shows: ['comfort'],
        key: (v) => {
            const p = aheadParts(v.ahead);
            if (!p) return v.check ? 'check' : 'inactive';
            const r = relOf(v.ahead);
            return [p.big, p.unit, p.small, r.text, r.dir, v.ahead.tone, v.ahead.relTone].join('|');
        },
        draw(img, v) {
            const a = v.ahead, p = aheadParts(a);
            if (!p) return v.check ? inactiveAhead(img, WHITE, COLORS[TONE.green]) : inactiveAhead(img);
            const tone = colorOf(a.tone);
            carAndBars(img, WHITE, tone);
            const dist = f('dist'), unit = f('unit'), tiny = f('tiny');
            const base = 47;
            const big = img.text(dist, p.big, 40, base, tone, 'left');
            img.text(unit, p.unit, big.x + big.w + 3, base, tone, 'left');
            /* the small column: the speed difference over the distance, after a hairline */
            const col = 178;
            img.fillRect(col - 10, 12, 2, 36, FAINT);
            const r = relOf(a);
            if (r.text) {
                const rc = r.dir === 1 && a.relTone !== TONE.white ? colorOf(a.relTone) : SUB;
                if (r.dir === 1 || r.dir === -1) triangle(img, col + 5, 21, r.dir, rc);
                img.text(tiny, r.text, col + 14, 26, rc, 'left');
            }
            if (p.small) img.text(tiny, p.small, col, 47, tone, 'left');
        },
    },
    rev: {
        rect: { x: 150, y: 100, w: 500, h: 48 },
        shows: ['sport'],
        key: (v) => Math.round((v.rev || 0) * 60) + '|' + (v.revRed || 0),
        draw(img, v) {
            const n = 60, gap = 2, w = (img.w - gap * (n - 1)) / n;
            const lit = Math.round((v.rev || 0) * n), red = Math.round((v.revRed || 1) * n);
            for (let i = 0; i < n; i++) {
                /* the band rises left to right */
                const hh = 14 + 26 * (i / (n - 1));
                const x = i * (w + gap), y = img.h - 4 - hh;
                const color = i < lit ? (i >= red ? RED : WHITE) : i >= red ? [1, 0.24, 0.2, 0.25] : FAINT;
                img.fillRect(x, y, w, hh, color);
            }
        },
    },
    sportGear: {
        rect: { x: 285, y: 160, w: 174, h: 132 },
        shows: ['sport'],
        key: (v) => (v.gear || '') + '|' + (v.rpm || ''),
        draw(img, v) {
            if (v.gear) img.text(f('big'), v.gear, img.w / 2, 92, v.gear === 'R' ? RED : WHITE, 'center');
            if (v.rpm) img.text(f('small'), v.rpm + ' rpm', img.w / 2, 124, DIM, 'center');
        },
    },
    g: {
        rect: { x: 514, y: 162, w: 160, h: 134 },
        shows: ['sport'],
        key: (v) => (v.g ? [Math.round(v.g.x * 40), Math.round(v.g.y * 40), v.g.text].join('|') : ''),
        draw(img, v) {
            const cx = 80, cy = 50, r = 46;
            img.shape(cx - r - 2, cy - r - 2, 2 * r + 4, 2 * r + 4, (px, py) => Math.abs(Math.hypot(px - cx, py - cy) - r) - 0.8, FAINT);
            img.shape(cx - r, cy - r, 2 * r, 2 * r, (px, py) => Math.abs(Math.hypot(px - cx, py - cy) - r / 2) - 0.5, FAINT);
            img.fillRect(cx - r, cy, 2 * r, 1, FAINT);
            img.fillRect(cx, cy - r, 1, 2 * r, FAINT);
            if (!v.g || !v.g.known) return;
            /* braking (gLong negative) moves the dot up, as the body is thrown forward */
            const dx = cx + v.g.x * (r - 6), dy = cy - v.g.y * (r - 6);
            img.shape(dx - 8, dy - 8, 16, 16, (px, py) => Math.hypot(px - dx, py - dy) - 6, WHITE);
            if (v.g.text) img.text(f('small'), v.g.text, cx, 128, DIM, 'center');
        },
    },
    sportAhead: {
        rect: { x: 372, y: 294, w: 308, h: 24 },
        shows: ['sport'],
        key: (v) => (v.ahead ? [v.ahead.headway, v.ahead.text, v.ahead.rel, v.ahead.dir, v.ahead.tone, v.ahead.relTone].join('|') : v.check ? 'check' : 'inactive'),
        draw(img, v) {
            const a = v.ahead;
            if (!a) {
                img.text(f('small'), '-- s   -- m   -- km/h', img.w, 18, v.check ? WHITE : INACTIVE, 'right');
                return;
            }
            const rel = a.rel ? (a.dir === 1 ? '−' : a.dir === -1 ? '+' : '') + a.rel : '';
            const small = f('small');
            const gap = [a.headway, a.text].filter(Boolean).join('   ');
            let right = img.w;
            if (rel) right = img.text(small, rel, right, 18, colorOf(a.relTone), 'right').x - small.measure('   ');
            img.text(small, gap, right, 18, colorOf(a.tone), 'right');
        },
    },
    temps: {
        rect: { x: 372, y: 338, w: 308, h: 24 },
        shows: ['sport'],
        key: (v) => [v.oil && v.oil.text, v.oil && v.oil.tone, v.coolant && v.coolant.text, v.coolant && v.coolant.tone].join('|'),
        draw(img, v) {
            const small = f('small');
            let right = img.w;
            if (v.coolant && v.coolant.text) {
                const t = img.text(small, v.coolant.text, right, 18, colorOf(v.coolant.tone), 'right');
                right = t.x - 18;
            }
            if (v.oil && v.oil.text) img.text(small, v.oil.text, right, 18, colorOf(v.oil.tone), 'right');
        },
    },
    /* Both level at the HUD's edges, under the map's height and above the readouts' row (y 284-328): one place
     * whether or not a route guides, so a lit warning never jumps when the HUD map comes or goes. */
    blindL: {
        rect: { x: 112, y: 284, w: 40, h: 44 },
        shows: ['comfort', 'sport', 'aside'],
        key: (v) => (v.blind && v.blind.left ? 'on' : ''),
        draw(img, v) { if (v.blind && v.blind.left) marker(img, 1); },
    },
    blindR: {
        rect: { x: 648, y: 284, w: 40, h: 44 },
        shows: ['comfort', 'sport', 'aside'],
        key: (v) => (v.blind && v.blind.right ? 'on' : ''),
        draw(img, v) { if (v.blind && v.blind.right) marker(img, -1); },
    },
};

/* Top view. Reflect the whole picture so the arcs always face outwards. */
function marker(img, side) {
    img.shape(0, 0, img.w, img.h, (px, py) => {
        const x = (px - img.w / 2) * side - 7, y = py - img.h / 2;
        const body = Math.abs(box(x, y, 7.3, 15, 4.5)) - 1.1;
        const roof = box(x, y + 0.6, 5, 7.4, 1.6);
        const mirrors = box(Math.abs(x) - 8.6, y + 6, 1.9, 1.3, 1);
        // Two round-ended arcs alongside the rear doors.
        const dx = -x - 6, dy = Math.abs(y - 4);
        const arc = (r) => dy * 0.8 <= dx * 0.6
            ? Math.abs(Math.hypot(dx, dy) - r)
            : Math.hypot(dx - 0.8 * r, dy - 0.6 * r);
        return Math.min(body, roof, mirrors, Math.min(arc(10), arc(16)) - 1.65);
    }, MARKER);
}

/* the element's name -> its picture now: { key, data } (a Canvas of rect's size) */
function picture(name, view) {
    const e = ELEMENTS[name];
    const img = new Canvas(e.rect.w, e.rect.h);
    if (e.shows.indexOf(view.mode) >= 0) e.draw(img, view);
    return img;
}

module.exports = { ELEMENTS, HUD_W, HUD_H, picture, aheadParts, relOf, COLORS };
