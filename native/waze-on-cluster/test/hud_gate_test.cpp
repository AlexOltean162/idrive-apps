// SPDX-License-Identifier: GPL-3.0-or-later
/* Host test of the HUD map near junctions only (hud_gate.h): distances as
 * the card shows them in metres, each unit; which kinds open the gate and
 * at what distance; the same junction kept through jitter and a blank
 * distance; the linger after it is passed, and two roundabouts in a row. */
#include <cstdio>
#include <string>

#include "hud_gate.h"

using namespace woc;

static int failures;

static void ok(const char *name, bool cond)
{
    std::printf("%-4s %s\n", cond ? "ok" : "FAIL", name);
    if (!cond) failures++;
}

static Maneuver m(Maneuver::Kind k, const std::string &d, const std::string &road = "R1", int exit = 0)
{
    Maneuver x;
    x.kind = k;
    x.distance = d;
    x.road = road;
    x.exit_deg = exit;
    return x;
}

int main()
{
    ok("metres, kilometres with a comma or a point",
       maneuver_metres("300 m") == 300 && maneuver_metres("1,5 km") == 1500 && maneuver_metres("0.8 km") == 800);
    ok("grouped whole units and decimal kilometres",
       maneuver_metres("1,000 ft") == 305 && maneuver_metres("1.500 m") == 1500 &&
       maneuver_metres("1,000 yd") == 914 && maneuver_metres("1,000 km") == 1000 &&
       maneuver_metres("0.500 mi") == 805);
    ok("malformed numeric distance: rejected", maneuver_metres("1.2.3 km") == -1);
    ok("miles, yards, feet", maneuver_metres("0.5 mi") == 805 && maneuver_metres("500 yd") == 457 &&
                                 maneuver_metres("1000 ft") == 305);
    ok("blank, a number alone or a unit not known: none",
       maneuver_metres("") == -1 && maneuver_metres(" ") == -1 && maneuver_metres("300") == -1 &&
           maneuver_metres("300 furlongs") == -1 && maneuver_metres("km") == -1);

    {
        HudGate g;
        g.update(m(Maneuver::Roundabout, "1,2 km"), 0);
        ok("a roundabout far away: shut", !g.open(0));
        g.update(m(Maneuver::Roundabout, "450 m"), 1000);
        ok("at 450 m: shut (400 m)", !g.open(1000));
        g.update(m(Maneuver::Roundabout, "0 m"), 1500);
        ok("an isolated zero is not an approach", !g.open(1500));
        g.update(m(Maneuver::Roundabout, "400 m"), 2000);
        ok("at 400 m: open", g.open(2000) && g.near());
        g.update(m(Maneuver::Roundabout, "0 m"), 2500);
        ok("zero at the end of a confirmed approach keeps its map", g.open(2500));
        g.update(m(Maneuver::Roundabout, "460 m"), 3000);
        ok("the same one a little further (GPS): still open", g.open(3000));
        g.update(m(Maneuver::Roundabout, ""), 4000);
        ok("the same one with no distance shown: still open", g.open(4000));
        g.update(m(Maneuver::Straight, "2 km", "R2"), 5000);
        ok("passed: open for the linger", g.open(5000) && !g.near() && g.open(8999));
        ok("then shut", !g.open(9000));
    }
    {
        HudGate g;
        g.update(m(Maneuver::Roundabout, "100 m"), 0);
        g.update(m(Maneuver::Roundabout, "250 m", "R2", 90), 1000);
        ok("two roundabouts in a row: open through both", g.open(1000) && g.near());
        g.update(m(Maneuver::None, ""), 2000);
        ok("the route ends: open for the linger, then shut", g.open(2000) && !g.open(6000));
    }
    {
        HudGate d;
        d.update(m(Maneuver::ExitLeft, "100 m"), 0);
        ok("a motorway exit: never, by default (BMW's exit sign and lanes)", !d.open(0));
        d.update(m(Maneuver::KeepRight, "50 m"), 0);
        ok("a fork: never, by default", !d.open(0));
        HudGateConfig ec;
        ec.exit_m = 800;
        HudGate g(ec);
        g.update(m(Maneuver::ExitLeft, "800 m"), 0);
        ok("exits asked for: a motorway exit at 800 m: open", g.open(0));
        HudGate k(ec);
        Maneuver fork = m(Maneuver::KeepRight, "1,0 km");
        fork.roads = {-45};
        k.update(fork, 0);
        ok("a fork at 1 km: shut", !k.open(0));
        fork.distance = "0.4 mi";
        k.update(fork, 0);
        ok("at 0.4 mi (644 m): open", k.open(0));
    }
    {
        HudGate g;
        g.update(m(Maneuver::Left, "50 m"), 0);
        ok("a turn: never, by default", !g.open(0));
        g.update(m(Maneuver::Straight, "10 m"), 0);
        g.update(m(Maneuver::Arrive, "10 m"), 0);
        ok("destination close: map opens", g.open(0));
        HudGate a;
        a.update(m(Maneuver::ArriveLeft, "151 m"), 0);
        ok("destination far: shut", !a.open(0));
        a.update(m(Maneuver::ArriveLeft, "150 m"), 100);
        ok("destination threshold: opens", a.open(100));
        HudGateConfig jc;
        jc.turn_m = 250;
        jc.complex_m = 400;
        HudGate j(jc);
        Maneuver junction = m(Maneuver::Right, "380 m");
        junction.roads = {-90, 0, 90};
        j.update(junction, 0);
        ok("an ordinary crossroads is not complex: shut at 380 m", !j.open(0));
        junction.roads = {-135, -45, 0, 90};
        j.update(junction, 50);
        ok("complex junction near: map opens", j.open(50));
        HudGate never;   /* turn_m 0: turns never */
        never.update(junction, 0);
        ok("turns never open it: complex ones neither", !never.open(0));
        j.update(m(Maneuver::ExitLeft, "100 m"), 100);
        ok("exit immediately yields, no linger over lane guidance", !j.open(100));
        HudGateConfig c;
        c.turn_m = 200;
        HudGate t(c);
        t.update(m(Maneuver::Right, "150 m"), 0);
        ok("a turn with turn_m 200: open at 150 m", t.open(0));
        t.update(m(Maneuver::Right, "2 km"), 100);
        ok("distance jumps back: no false linger", !t.open(100));
        HudGate bend(c);
        bend.update(m(Maneuver::SlightRight, "150 m"), 0);
        ok("simple bend does not open map", !bend.open(0));
        Maneuver junctionBend = m(Maneuver::SlightRight, "150 m");
        junctionBend.roads = {0};
        bend.update(junctionBend, 100);
        ok("slight turn with a reported junction opens map", bend.open(100));
        c.exit_m = 750;
        HudGate keep(c);
        keep.update(m(Maneuver::KeepRight, "200 m"), 0);
        ok("keep right with no road or lane evidence is not a junction", !keep.open(0));
    }
    {
        HudGate g;
        g.update(m(Maneuver::Roundabout, "300"), 0);
        ok("a distance in a unit not known: shut", !g.open(0));
        g.update(m(Maneuver::Other, "300 m"), 0);
        ok("unknown manoeuvre: preserve factory guidance", !g.open(0));
    }
    {
        Maneuver x = m(Maneuver::ExitLeft, "100 m");
        ok("an exit with no lanes: the arrow alone", hud_route_supported(x));
        Lane lane;
        lane.status = Lane::Preferred;
        lane.angles = {-45, 0};
        lane.highlight = -45;
        x.lanes.push_back(lane);
        ok("HUD map allowed with reported lane", hud_route_supported(x));
        x.lanes[0].highlight = 90;
        ok("HUD map yields for inconsistent lane highlight", !hud_route_supported(x));
        ok("HUD map yields for unknown instruction", !hud_route_supported(m(Maneuver::Other, "100 m")));
        ok("HUD map allowed for roundabout", hud_route_supported(m(Maneuver::Roundabout, "100 m")));
    }
    ok("200 km straight quiet", hud_guidance_far(m(Maneuver::Straight, "200 km")));
    ok("straight at 800 m visible", !hud_guidance_far(m(Maneuver::Straight, "800 m")));
    ok("ordinary turn at 1.5 km visible", !hud_guidance_far(m(Maneuver::Left, "1.5 km")));
    ok("ordinary turn far quiet", hud_guidance_far(m(Maneuver::Left, "2 km")));
    ok("hysteresis holds a near turn through rounding", !hud_guidance_far(m(Maneuver::Left, "1.6 km"), true));
    ok("hysteresis ends for a sufficiently distant turn", hud_guidance_far(m(Maneuver::Left, "1.8 km"), true));
    ok("unknown distance does not hide", !hud_guidance_far(m(Maneuver::Left, "")));
    Maneuver exit = m(Maneuver::ExitLeft, "3.1 km");
    Lane lane;
    lane.status = Lane::Preferred;
    lane.angles = {-45};
    lane.highlight = -45;
    exit.lanes.push_back(lane);
    ok("valid exit far quiet", hud_guidance_far(exit));
    exit.distance = "3 km";
    ok("valid exit at 3 km visible", !hud_guidance_far(exit));
    std::printf(failures ? "%d FAILED\n" : "all ok\n", failures);
    return failures ? 1 : 0;
}
