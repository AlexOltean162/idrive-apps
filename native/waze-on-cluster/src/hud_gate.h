// SPDX-License-Identifier: GPL-3.0-or-later
/* The HUD map near junctions only (hud_junctions): the map shows on the HUD
 * while a roundabout (and, if asked, a motorway exit, a fork or a turn) is
 * close, and steps aside the rest of the time, so the HUD shows BMW's own
 * guidance: its turn arrow, lane bar and exit symbols, drawn by the head
 * unit itself from the same route guidance the phone sends. As BMW's own
 * navigation does: its HUD keeps the exit sign and lanes at motorway exits
 * and shows a junction view at roundabouts.
 *
 * The manoeuvre is the turn card's (MapFeeds::set_maneuver: the
 * navigation's, the phone's own guidance or the app's example), and its
 * distance the one the card shows ("300 m", "1,5 km", "0.3 mi", "500 yd",
 * "1000 ft"). A kind opens the gate once its positive distance is at or below its
 * class's threshold:
 *
 *   roundabout_m  a roundabout or a U-turn
 *   exit_m        a motorway exit, a fork with road/lane evidence; 0, the
 *                 default: never, BMW's exit sign and lanes stay
 *   turn_m        other turns (slight turns require road evidence); 0: turns never open it
 *
 * Complex turns (four or more other roads reported) use complex_m when turns
 * open it at all; arrival uses arrival_m.
 * Straight on and unknown instructions never open the gate. The same manoeuvre (kind,
 * exit, side and road) keeps it open while its distance is up to a quarter
 * past the threshold (GPS jitter), zero, or not shown (the navigation's "now").
 * Once the manoeuvre is passed, or the route ends, it stays open linger_ms
 * more, so the map shows the way out of the junction, then closes unless
 * the next one is close too (two roundabouts in a row).
 *
 * Without a distance in a unit it knows, a manoeuvre never opens it: with an
 * app that sends the car no route guidance (Waze before its beta with it),
 * there is no junction to wait for and the HUD keeps BMW's content. */
#ifndef WOC_HUD_GATE_H
#define WOC_HUD_GATE_H

#include <stdint.h>
#include <stdlib.h>

#include <algorithm>
#include <string>

#include "turn_card.h"

namespace woc {

struct HudGateConfig {
    unsigned roundabout_m = 400;
    unsigned exit_m = 0;
    unsigned turn_m = 0;
    unsigned complex_m = 180;
    unsigned arrival_m = 150;
    unsigned linger_ms = 4000;
};

/* A distance as the card shows it, in metres; -1 without one, or in a unit
 * not known. A comma is a decimal point ("1,5 km"). */
inline int maneuver_metres(const std::string &d)
{
    size_t i = 0;
    while (i < d.size() && d[i] == ' ')
        i++;
    std::string num;
    while (i < d.size() && ((d[i] >= '0' && d[i] <= '9') || d[i] == ',' || d[i] == '.'))
        num += d[i] == ',' ? '.' : d[i], i++;
    if (num.empty() || num == ".")
        return -1;
    while (i < d.size() && d[i] == ' ')
        i++;
    const std::string unit = d.substr(i);
    // Match hud_nav.js: a single thousands group in whole metres, yards or feet.
    const auto sep = num.find('.');
    if ((unit == "m" || unit == "yd" || unit == "ft") && sep >= 1 && sep <= 3 &&
        num.front() != '0' && sep + 4 == num.size() && num.find('.', sep + 1) == std::string::npos)
        num.erase(sep, 1);
    char *end = nullptr;
    const double v = strtod(num.c_str(), &end);
    if (!end || *end != 0) return -1;
    double k;
    if (unit == "m")
        k = 1;
    else if (unit == "km")
        k = 1000;
    else if (unit == "mi")
        k = 1609.344;
    else if (unit == "yd")
        k = 0.9144;
    else if (unit == "ft")
        k = 0.3048;
    else
        return -1;
    const double m = v * k;
    return m > 1e7 ? -1 : (int)(m + 0.5);
}

/* Match the app's lane check (hud_nav.js canDraw). A lane-critical
 * manoeuvre (an exit, a fork, a ramp) the phone gives no lanes for is drawn
 * as its arrow alone: with a phone's route BMW has no guidance of its own
 * to fall back to, so refusing it left the HUD with nothing. Lanes the
 * phone does send must be consistent, or the HUD keeps BMW's. None means no
 * instruction, not a lane-critical one. Never infer a lane. */
inline bool hud_route_supported(const Maneuver &m)
{
    if (m.kind == Maneuver::Other) return false;
    switch (m.kind) {
    case Maneuver::KeepLeft:
    case Maneuver::KeepRight:
    case Maneuver::ExitLeft:
    case Maneuver::ExitRight:
    case Maneuver::OnRamp:
    case Maneuver::HighwayChange: {
        if (m.lanes.empty()) return true;
        if (m.lanes.size() > kMaxLanes) return false;
        bool good = false;
        for (const Lane &l : m.lanes) {
            if (l.status < Lane::NotGood || l.status > Lane::Preferred || l.angles.size() > kMaxLaneAngles ||
                (l.status == Lane::Preferred && l.angles.empty())) return false;
            for (int a : l.angles) if (a < -180 || a > 180) return false;
            if (l.highlight != kNoLaneAngle &&
                std::find(l.angles.begin(), l.angles.end(), l.highlight) == l.angles.end()) return false;
            good = good || (l.status >= Lane::Good && !l.angles.empty());
        }
        return good;
    }
    default: return true;
    }
}

/* Match the app's initial quiet-guidance thresholds. With junction-only
 * enabled, its closer map gate still decides when to show. A short existing
 * junction linger is preserved. Unknown distances are not deemed far. */
inline bool hud_guidance_far(const Maneuver &m, bool was_near = false)
{
    if (m.kind == Maneuver::None || !hud_route_supported(m)) return false;
    const int d = maneuver_metres(m.distance);
    if (d < 0) return false;
    int threshold = 1500;
    switch (m.kind) {
    case Maneuver::Straight: threshold = 800; break;
    case Maneuver::KeepLeft:
    case Maneuver::KeepRight:
    case Maneuver::ExitLeft:
    case Maneuver::ExitRight:
    case Maneuver::OnRamp:
    case Maneuver::HighwayChange:
    case Maneuver::FerryEnter:
    case Maneuver::FerryExit:
    case Maneuver::FerryChange: threshold = 3000; break;
    default: break;
    }
    return d > threshold * (was_near ? 1.15 : 1.0);
}

class HudGate {
public:
    explicit HudGate(const HudGateConfig &c = HudGateConfig()) : cfg_(c) {}
    void set_config(const HudGateConfig &c) { cfg_ = c; }
    const HudGateConfig &config() const { return cfg_; }

    /* The threshold for m's kind, in metres; 0: it never opens the gate. */
    unsigned threshold(const Maneuver &m) const
    {
        switch (m.kind) {
        case Maneuver::Roundabout:
        case Maneuver::UTurn:
        case Maneuver::UTurnRight: return cfg_.roundabout_m;
        case Maneuver::Other: return 0;
        case Maneuver::Arrive:
        case Maneuver::ArriveLeft:
        case Maneuver::ArriveRight: return cfg_.arrival_m;
        case Maneuver::OnRamp:
        case Maneuver::HighwayChange: return 0; /* keep factory lane guidance */
        case Maneuver::ExitLeft:
        case Maneuver::ExitRight: return cfg_.exit_m;
        case Maneuver::KeepLeft:
        case Maneuver::KeepRight:
            return (!m.roads.empty() || !m.lanes.empty()) ? cfg_.exit_m : 0;
        case Maneuver::SlightLeft:
        case Maneuver::SlightRight:
        case Maneuver::Left:
        case Maneuver::SharpLeft:
        case Maneuver::Right:
        case Maneuver::SharpRight:
            /* turn_m 0: turns never. An ordinary crossroads already reports
             * three other roads; complex is more than that. */
            if (!cfg_.turn_m) return 0;
            if ((m.kind == Maneuver::SlightLeft || m.kind == Maneuver::SlightRight) && m.roads.empty())
                return 0; // a bend alone is not a junction
            return m.roads.size() >= 4 && cfg_.complex_m > cfg_.turn_m ? cfg_.complex_m : cfg_.turn_m;
        default: return 0;
        }
    }

    /* The manoeuvre shown at now (kind None: none). */
    void update(const Maneuver &m, int64_t now)
    {
        /* Do not linger over a new unknown or motorway instruction. */
        if (m.kind == Maneuver::Other || m.kind == Maneuver::OnRamp || m.kind == Maneuver::HighwayChange ||
            ((m.kind == Maneuver::ExitLeft || m.kind == Maneuver::ExitRight || m.kind == Maneuver::KeepLeft ||
              m.kind == Maneuver::KeepRight) && cfg_.exit_m == 0)) {
            near_ = false;
            until_ = -1;
            return;
        }
        const bool same = near_ && same_junction(m, at_);
        const unsigned t = threshold(m);
        const int d = maneuver_metres(m.distance);
        bool near = false;
        if (t) {
            if (d >= 0)
                // A zero without a prior approach may be an uninitialised
                // distance during a route change. Keep a real ongoing turn.
                near = (d > 0 && (unsigned)d <= t) || (same && (unsigned)d <= t + t / 4);
            else
                near = same;   /* "now": the distance no longer shown */
        }
        if (near) {
            at_ = m;
            until_ = -1;
        } else if (same && d >= 0) {
            until_ = -1; // distance jumped away: not a passed junction
        } else if (near_) {
            until_ = now + cfg_.linger_ms;   /* passed: the way out a while more */
        }
        near_ = near;
    }

    /* Whether the HUD map is wanted at now. */
    bool open(int64_t now) const { return near_ || (until_ >= 0 && now < until_); }
    /* A junction close now (not only lingering). */
    bool near() const { return near_; }

private:
    static bool same_junction(const Maneuver &a, const Maneuver &b)
    {
        return a.kind == b.kind && a.exit_deg == b.exit_deg && a.clockwise == b.clockwise && a.road == b.road;
    }

    HudGateConfig cfg_;
    bool near_ = false;
    Maneuver at_;
    int64_t until_ = -1;
};

}  // namespace woc

#endif
