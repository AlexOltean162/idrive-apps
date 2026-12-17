// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * A small RGBA canvas drawn on the head unit's CPU, for the HUD's image
 * layers (src/draw.js). Redline draws its HUD the same way
 * (cauliflowermossgrape/idrive7-apps, "HUD drawing: a picture, not a
 * shader"): an image layer needs no shader of its own on the KOMBI, whose
 * renderer restarts the cluster and the HUD when shaders take it too long,
 * and cluster-render's loss guard then keeps the app off the HUD.
 *
 * Straight alpha, as cluster-render takes an image (PROTOCOL.md "image").
 * Text is drawn from the fonts baked at the sizes drawn (src/font_data.js),
 * shapes from signed distances (negative inside, in pixels), antialiased
 * over a pixel.
 *
 *   const img = new Canvas(w, h);
 *   img.clear();
 *   img.text(font, 'D3', x, baseline, [r, g, b, a], 'left');
 *   img.shape(x, y, w, h, (px, py) => distance, color);
 *   const band = changedRows(img.data, prev, w);   // { y, h } or null
 */

const FONT_CACHE = {};

/* A baked font (src/font_data.js's { line, base, glyphs }) as glyph alpha maps, made once per name. */
function font(data, name) {
    if (FONT_CACHE[name]) return FONT_CACHE[name];
    const f = data[name];
    if (!f) throw new Error(`no font ${name}`);
    const glyphs = new Map();
    f.glyphs.forEach((g) => {
        const w = g[1], h = g[2], packed = Buffer.from(g[6], 'base64'), a = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) {
            const nib = i % 2 === 0 ? packed[i >> 1] >> 4 : packed[i >> 1] & 15;
            a[i] = nib * 17;
        }
        glyphs.set(g[0], { w: w, h: h, left: g[3], top: g[4], advance: g[5], a: a });
    });
    const out = { name: name, line: f.line, base: typeof f.base === 'number' ? f.base : Math.round(f.line * 0.78), glyphs: glyphs };
    out.has = (s) => Array.from(String(s)).every((c) => glyphs.has(c.codePointAt(0)));
    /* the width of s in pixels (characters the font lacks count nothing) */
    out.measure = (s) => Array.from(String(s || '')).reduce((w, c) => {
        const g = glyphs.get(c.codePointAt(0));
        return w + (g ? g.advance : 0);
    }, 0);
    FONT_CACHE[name] = out;
    return out;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

class Canvas {
    constructor(w, h) {
        this.w = w;
        this.h = h;
        this.data = Buffer.alloc(w * h * 4);
    }

    clear() {
        this.data.fill(0);
    }

    /* clears a rect (to transparent) */
    clearRect(x, y, w, h) {
        const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(this.w, Math.ceil(x + w)), y1 = Math.min(this.h, Math.ceil(y + h));
        for (let yy = y0; yy < y1; yy++) this.data.fill(0, (yy * this.w + x0) * 4, (yy * this.w + x1) * 4);
    }

    /* color [r, g, b, a] (0..1) over pixel (x, y) at coverage k (0..1): straight-alpha "over" */
    blend(x, y, color, k) {
        if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
        const sa = clamp01(color[3] * k);
        if (sa <= 0) return;
        const i = (y * this.w + x) * 4, d = this.data;
        const da = d[i + 3] / 255;
        const oa = sa + da * (1 - sa);
        if (oa <= 0) return;
        for (let c = 0; c < 3; c++) {
            const s = clamp01(color[c]) * 255;
            d[i + c] = Math.round((s * sa + d[i + c] * da * (1 - sa)) / oa);
        }
        d[i + 3] = Math.round(oa * 255);
    }

    fillRect(x, y, w, h, color) {
        const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
        const x1 = Math.min(this.w, Math.round(x + w)), y1 = Math.min(this.h, Math.round(y + h));
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.blend(xx, yy, color, 1);
    }

    /* s in font f, its baseline at y; align: 'left' (x its left), 'right' (x its right), 'center' (x its middle).
     * Returns the text's { x, w } as drawn. */
    text(f, s, x, y, color, align) {
        const w = f.measure(s);
        let pen = Math.round(align === 'right' ? x - w : align === 'center' ? x - w / 2 : x);
        const left = pen;
        const top = Math.round(y - f.base);
        Array.from(String(s || '')).forEach((c) => {
            const g = f.glyphs.get(c.codePointAt(0));
            if (!g) return;
            const gx = pen + g.left, gy = top + g.top;
            for (let j = 0; j < g.h; j++) {
                for (let i = 0; i < g.w; i++) {
                    const a = g.a[j * g.w + i];
                    if (a) this.blend(gx + i, gy + j, color, a / 255);
                }
            }
            pen += g.advance;
        });
        return { x: left, w: w };
    }

    /* a shape over the rect (x, y, w, h): dist(px, py) its signed distance at a pixel's centre, in pixels
     * (negative inside); antialiased over about a pixel. color: [r, g, b, a], or a function (px, py) -> one. */
    shape(x, y, w, h, dist, color) {
        const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(this.w, Math.ceil(x + w)), y1 = Math.min(this.h, Math.ceil(y + h));
        for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
                const d = dist(px + 0.5, py + 0.5);
                const k = clamp01(0.5 - d);
                if (k > 0) this.blend(px, py, typeof color === 'function' ? color(px + 0.5, py + 0.5) : color, k);
            }
        }
    }
}

/* the distance from p to the segment a-b */
function seg(px, py, ax, ay, bx, by) {
    const vx = bx - ax, vy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / Math.max(vx * vx + vy * vy, 1e-6)));
    const dx = px - ax - vx * t, dy = py - ay - vy * t;
    return Math.sqrt(dx * dx + dy * dy);
}

/* a rounded box's signed distance: centre-relative p, half sizes bx, by, corner radius r */
function box(px, py, bx, by, r) {
    const qx = Math.abs(px) - bx + r, qy = Math.abs(py) - by + r;
    const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
    return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/* The rows of a w-wide RGBA image that differ from prev, as one band { y, h }; null when none do. */
function changedRows(cur, prev, w) {
    const row = w * 4, rows = cur.length / row;
    let top = -1, bottom = -1;
    for (let y = 0; y < rows; y++) {
        if (cur.compare(prev, y * row, (y + 1) * row, y * row, (y + 1) * row) !== 0) {
            if (top < 0) top = y;
            bottom = y;
        }
    }
    return top < 0 ? null : { y: top, h: bottom - top + 1 };
}

/* the rows y .. y + h of a w-wide RGBA image, packed as cluster-render takes a rect's pixels */
function rowsOf(img, w, y, h) {
    return img.slice(y * w * 4, (y + h) * w * 4);
}

module.exports = { Canvas, font, seg, box, changedRows, rowsOf, clamp01 };
