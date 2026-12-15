// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The HUD readouts' switch (src/hud_readouts.js), kept in a small JSON file
 * in the app's own folder (its home, else its working folder), so it holds
 * from one start of the head unit to the next. On until switched off.
 *
 *   const s = new HudSetting({ log });
 *   s.on          // true or false
 *   s.set(false)  // kept at once
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = 'hud_readouts.json';

function folders() {
    const out = [];
    const add = (d) => { if (d && out.indexOf(d) < 0) out.push(d); };
    add(process.env.HOME);
    try { add(os.homedir()); } catch (e) { /* none */ }
    add(process.cwd());
    return out;
}

class HudSetting {
    /* o: log, dirs (folders to try, for the tests) */
    constructor(o) {
        const opts = o || {};
        this._log = opts.log || { info() {}, warn() {} };
        this._dirs = opts.dirs || folders();
        this.on = true;
        this._file = null;
        for (const d of this._dirs) {
            const f = path.join(d, FILE);
            try {
                const v = JSON.parse(fs.readFileSync(f, 'utf8'));
                if (v && typeof v.on === 'boolean') {
                    this.on = v.on;
                    this._file = f;
                    break;
                }
            } catch (e) {
                /* none here */
            }
        }
    }

    set(on) {
        this.on = !!on;
        const body = JSON.stringify({ on: this.on }) + '\n';
        const tries = this._file ? [this._file] : this._dirs.map((d) => path.join(d, FILE));
        for (const f of tries) {
            try {
                fs.writeFileSync(f + '.tmp', body);
                fs.renameSync(f + '.tmp', f);
                this._file = f;
                return true;
            } catch (e) {
                this._log.info(`HUD readouts: can't keep the switch in ${f}: ${e && e.message}`);
            }
        }
        return false;
    }
}

module.exports = { HudSetting, FILE };
