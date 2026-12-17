// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The app's settings, kept in a small JSON file in its own folder (its home,
 * else its working folder) so they hold from one start of the head unit to
 * the next: on (the readouts on the HUD; on until switched off), sport
 * (Sport's gauges in Sport; else the comfort row in every mode) and the
 * layout (src/layout.js). Written whole (a temp file renamed over it).
 *
 *   const s = new Setting({ log });
 *   s.on, s.sport, s.layout
 *   s.set({ on: false })   // kept at once; returns whether it was kept
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalize } = require('./layout.js');

const FILE = 'hud_readouts.json';

function folders() {
    const out = [];
    const add = (d) => { if (d && out.indexOf(d) < 0) out.push(d); };
    add(process.env.HOME);
    try { add(os.homedir()); } catch (e) { /* none */ }
    add(process.cwd());
    return out;
}

class Setting {
    /* o: log, dirs (folders to try, for the tests) */
    constructor(o) {
        const opts = o || {};
        this._log = opts.log || { info() {}, warn() {} };
        this._dirs = opts.dirs || folders();
        this.on = true;
        this.sport = true;
        this.layout = normalize(null);
        this._file = null;
        for (const d of this._dirs) {
            const f = path.join(d, FILE);
            try {
                const v = JSON.parse(fs.readFileSync(f, 'utf8'));
                if (v && typeof v === 'object') {
                    if (typeof v.on === 'boolean') this.on = v.on;
                    if (typeof v.sport === 'boolean') this.sport = v.sport;
                    this.layout = normalize(v.layout);
                    this._file = f;
                    break;
                }
            } catch (e) {
                /* none here */
            }
        }
    }

    set(change) {
        const c = change || {};
        if (typeof c.on === 'boolean') this.on = c.on;
        if (typeof c.sport === 'boolean') this.sport = c.sport;
        if (c.layout) this.layout = normalize(c.layout);
        const body = JSON.stringify({ on: this.on, sport: this.sport, layout: this.layout }) + '\n';
        const tries = this._file ? [this._file] : this._dirs.map((d) => path.join(d, FILE));
        for (const f of tries) {
            try {
                fs.writeFileSync(f + '.tmp', body);
                fs.renameSync(f + '.tmp', f);
                this._file = f;
                return true;
            } catch (e) {
                this._log.info(`HUD readouts: can't keep the settings in ${f}: ${e && e.message}`);
            }
        }
        return false;
    }
}

module.exports = { Setting, FILE };
