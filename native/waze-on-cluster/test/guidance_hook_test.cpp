// SPDX-License-Identifier: GPL-3.0-or-later
/* Host test of the phone's own guidance (guidance_hook.h): the hooks'
 * datagrams decoded, and refused when cut, padded, of another version or
 * kind; CarPlay's iAP2 manoeuvre types as the card's arrows, as carplay
 * converts them (U-turns and off-ramps by the side traffic keeps to, a
 * roundabout by its exit angle); the distance with its units; the current
 * list in order, the first manoeuvre with the update's distance, a list cut
 * where a manoeuvre is not described yet; fields an update leaves out kept;
 * no route and arrival emptying it; Android Auto's addEventsOnRoute and
 * updateEventsOnRoute as the route box's events, setGuidanceState inactive
 * emptying them; which source the card follows for each guidingProvider,
 * and none once a source's process is gone; malformed input read without a
 * fault. */
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "event_payload.h"
#include "guidance_hook.h"

using namespace woc;
using namespace woc_test;

static int failures;

static void ok(const char *name, bool cond)
{
    std::printf("%-4s %s\n", cond ? "ok" : "FAIL", name);
    if (!cond) failures++;
}

namespace {

/* A datagram as wocpatch.c lays it out: little-endian. */
struct Dgram {
    std::vector<uint8_t> b;
    explicit Dgram(int kind) { b = {'W', 'O', 'C', 'G', 1, (uint8_t)kind, 0, 0}; }
    Dgram &u8(unsigned v) { b.push_back((uint8_t)v); return *this; }
    Dgram &u16(unsigned v) { b.push_back((uint8_t)v); b.push_back((uint8_t)(v >> 8)); return *this; }
    Dgram &u32(uint32_t v) { for (int s = 0; s < 32; s += 8) b.push_back((uint8_t)(v >> s)); return *this; }
    Dgram &str(const std::string &s) { u16((unsigned)s.size()); b.insert(b.end(), s.begin(), s.end()); return *this; }
    Dgram &raw(const std::vector<uint8_t> &v) { b.insert(b.end(), v.begin(), v.end()); return *this; }
};

/* RouteGuidanceUpdate: state, distance to the next manoeuvre as shown and
 * its units, the current list */
Dgram update(uint8_t state, const std::string &dist, uint8_t units, const std::vector<uint16_t> &list,
             uint16_t fields = 1 | 4 | 8 | 16 | 32 | 64 | 128)
{
    Dgram d(kHookCarPlayUpdate);
    d.u16(fields).u8(state).u8(0).u32(0).u8(units).u16((unsigned)list.size()).str(dist).str("Rua Atual");
    d.u16((unsigned)list.size());
    for (uint16_t i : list)
        d.u16(i);
    return d;
}

/* RouteGuidanceManeuverInformation */
Dgram maneuver(uint16_t index, uint8_t type, const std::string &road, const std::string &dist = "", uint8_t units = 2,
               uint8_t side = 0, int exit_angle = 0x7FFF, const std::string &description = "",
               const std::vector<int> &roads = std::vector<int>())
{
    uint16_t fields = 1 | 2 | 4 | 16 | 32 | 64;
    if (exit_angle != 0x7FFF)
        fields |= 256;
    Dgram d(kHookCarPlayManeuver);
    d.u16(fields).u16(index).u8(type).u8(side).u8(exit_angle != 0x7FFF).u16((uint16_t)(int16_t)(exit_angle == 0x7FFF ? 0 : exit_angle));
    d.u32(0).u8(units).str(dist).str(road).str(description).u8((uint8_t)roads.size());
    for (int a : roads)
        d.u16((uint16_t)(int16_t)a);
    return d;
}

Dgram someip(uint16_t method, const std::vector<uint8_t> &payload)
{
    Dgram d(kHookSomeip);
    d.u16(method).u8(1).u8(0).u32((uint32_t)payload.size()).raw(payload);
    return d;
}

/* the events as an array: a u32 of its bytes, then each union */
std::vector<uint8_t> event_list(const std::vector<Payload> &events)
{
    Payload p, all;
    for (const Payload &e : events)
        all.raw(e);
    p.u32((uint32_t)all.b.size()).raw(all);
    return p.b;
}

Maneuver::Kind kind_of(uint8_t type, uint8_t side = 0, int exit_angle = 0x7FFF, int *deg = nullptr)
{
    int kind = 0;
    CarPlayUpdate u;
    CarPlayManeuver m;
    SomeipCall c;
    const Dgram d = maneuver(0, type, "R", "", 2, side, exit_angle);
    if (!decode_hook(d.b.data(), d.b.size(), &kind, &u, &m, &c))
        return Maneuver::None;
    const Maneuver x = carplay_maneuver(m);
    if (deg)
        *deg = x.exit_deg;
    return x.kind;
}

/* The whole manoeuvre, for its clockwise. */
Maneuver carplay_maneuver_of(uint8_t type, uint8_t side, int exit_angle)
{
    int kind = 0;
    CarPlayUpdate u;
    CarPlayManeuver m;
    SomeipCall c;
    const Dgram d = maneuver(0, type, "R", "", 2, side, exit_angle);
    return decode_hook(d.b.data(), d.b.size(), &kind, &u, &m, &c) ? carplay_maneuver(m) : Maneuver();
}

bool feed(PhoneGuidance *g, const Dgram &d, int pid = 100, int64_t now = 0)
{
    return g->on_datagram(d.b.data(), d.b.size(), pid, now);
}

}  // namespace

int main()
{
    int kind = 0;
    CarPlayUpdate u;
    CarPlayManeuver m;
    SomeipCall c;
    {
        const Dgram d = update(1, "300", 2, {4, 5, 6});
        ok("an update decodes: state, distance as shown, units, list",
           decode_hook(d.b.data(), d.b.size(), &kind, &u, &m, &c) && kind == kHookCarPlayUpdate && u.state == 1 &&
               u.distance_text == "300" && u.units == 2 && u.road == "Rua Atual" && u.list == std::vector<uint16_t>({4, 5, 6}));
        std::vector<uint8_t> cut(d.b.begin(), d.b.end() - 1), padded = d.b;
        padded.push_back(0);
        ok("cut short or with bytes after it: refused", !decode_hook(cut.data(), cut.size(), &kind, &u, &m, &c) && kind == 0 &&
                                                            !decode_hook(padded.data(), padded.size(), &kind, &u, &m, &c));
        std::vector<uint8_t> v2 = d.b, other = d.b;
        v2[4] = 2;
        other[5] = 9;
        ok("another version, another kind, another magic: refused",
           !decode_hook(v2.data(), v2.size(), &kind, &u, &m, &c) && !decode_hook(other.data(), other.size(), &kind, &u, &m, &c) &&
               !decode_hook(d.b.data() + 1, d.b.size() - 1, &kind, &u, &m, &c));
        ok("nothing, or a header only: refused without a fault",
           !decode_hook(nullptr, 0, &kind, &u, &m, &c) && !decode_hook(d.b.data(), 8, &kind, &u, &m, &c));
        Dgram longstr(kHookCarPlayManeuver);
        longstr.u16(0).u16(0).u8(0).u8(0).u8(0).u16(0).u32(0).u8(0).u16(300);
        ok("a string longer than a hook sends: refused", !decode_hook(longstr.b.data(), longstr.b.size(), &kind, &u, &m, &c));
        Dgram longlist(kHookCarPlayUpdate);
        longlist.u16(128).u8(1).u8(0).u32(0).u8(0).u16(0).str("").str("").u16(65);
        for (int i = 0; i < 65; i++)
            longlist.u16(i);
        ok("a list longer than a hook sends: refused", !decode_hook(longlist.b.data(), longlist.b.size(), &kind, &u, &m, &c));
        const Dgram s = someip(13, {1, 2, 3});
        ok("aapd's request decodes: method, payload",
           decode_hook(s.b.data(), s.b.size(), &kind, &u, &m, &c) && kind == kHookSomeip && c.method == 13 &&
               c.payload == std::vector<uint8_t>({1, 2, 3}));
        std::vector<uint8_t> bad = s.b;
        bad[12] = 9;   /* the length says more than came */
        ok("a payload length that does not match: refused", !decode_hook(bad.data(), bad.size(), &kind, &u, &m, &c));
    }

    ok("straight and follow the road; roundabout without bearing not guessed",
       kind_of(0) == Maneuver::Other && kind_of(3) == Maneuver::Straight && kind_of(5) == Maneuver::Straight &&
           kind_of(6) == Maneuver::Other && kind_of(7) == Maneuver::Other && kind_of(11) == Maneuver::Straight &&
           kind_of(6, 1, -90) == Maneuver::Roundabout);
    ok("left, right, at the road's end too",
       kind_of(1) == Maneuver::Left && kind_of(20) == Maneuver::Left && kind_of(2) == Maneuver::Right && kind_of(21) == Maneuver::Right);
    ok("sharp and slight turns", kind_of(47) == Maneuver::SharpLeft && kind_of(48) == Maneuver::SharpRight &&
                                     kind_of(49) == Maneuver::SlightLeft && kind_of(50) == Maneuver::SlightRight);
    ok("a U-turn over the left where traffic keeps right, over the right where it keeps left",
       kind_of(4) == Maneuver::UTurn && kind_of(18) == Maneuver::UTurn && kind_of(26) == Maneuver::UTurn &&
           kind_of(4, 1) == Maneuver::UTurnRight);
    ok("keep left and right, a change of motorway to a side too",
       kind_of(13) == Maneuver::KeepLeft && kind_of(52) == Maneuver::KeepLeft && kind_of(14) == Maneuver::KeepRight &&
           kind_of(53) == Maneuver::KeepRight);
    ok("an off-ramp: on its side, else on the side traffic keeps to",
       kind_of(22) == Maneuver::ExitLeft && kind_of(23) == Maneuver::ExitRight && kind_of(8) == Maneuver::ExitRight &&
           kind_of(8, 1) == Maneuver::ExitLeft);
    ok("arriving: ahead, on the left, on the right",
       kind_of(10) == Maneuver::Arrive && kind_of(12) == Maneuver::Arrive && kind_of(27) == Maneuver::Arrive &&
           kind_of(24) == Maneuver::ArriveLeft && kind_of(25) == Maneuver::ArriveRight);
    {
        int deg = 0;
        const bool third = kind_of(30, 0, 90, &deg) == Maneuver::Roundabout && deg == 90;
        const bool left = kind_of(28, 0, -90, &deg) == Maneuver::Roundabout && deg == -90;
        const bool back = kind_of(19, 0, 0x7FFF, &deg) == Maneuver::Roundabout && deg == 180;
        const bool wrap = kind_of(46, 0, 270, &deg) == Maneuver::Roundabout && deg == -90;
        ok("a roundabout: its exit angle, a U-turn round it at 180, angles past 180 the other way",
           third && left && back && wrap);
        ok("a roundabout without an angle: a plain mark", kind_of(30) == Maneuver::Other);
        ok("where traffic keeps left: the same angle, driven round clockwise",
           kind_of(30, 1, 90, &deg) == Maneuver::Roundabout && deg == 90 &&
               carplay_maneuver_of(30, 1, -90).clockwise && !carplay_maneuver_of(30, 0, -90).clockwise);
    }
    ok("known ferry, entry and motorway changes; unknown stays unknown",
       kind_of(15) == Maneuver::FerryEnter && kind_of(16) == Maneuver::FerryExit && kind_of(17) == Maneuver::FerryChange &&
           kind_of(9) == Maneuver::OnRamp && kind_of(51) == Maneuver::HighwayChange && kind_of(60) == Maneuver::Other);
    ok("distances with their units", carplay_distance("300", 2) == "300 m" && carplay_distance("1.5", 0) == "1.5 km" &&
                                         carplay_distance("0.2", 1) == "0.2 mi" && carplay_distance("500", 4) == "500 ft" &&
                                         carplay_distance("200", 3) == "200 yd" && carplay_distance(" ", 2).empty() &&
                                         carplay_distance("7", 9) == "7");

    {
        /* CarPlay's lane guidance, raw: decoded, logged a few times a carplay, each distinct once */
        auto raw = [](uint8_t fill, uint16_t len) {
            Dgram d(kHookCarPlayLanesRaw);
            d.u16(2);
            d.u32(0x1000).u32(0x7f).u16(len);
            for (uint16_t i = 0; i < len; i++)
                d.u8((uint8_t)(fill + i));
            d.u32(0x2000).u32(0).u16(2).u8(0xab).u8(0xcd);
            return d;
        };
        int k = 0;
        CarPlayUpdate uu;
        CarPlayManeuver mm;
        SomeipCall cc;
        LaneDump ld;
        const Dgram d = raw(0, 200);
        ok("a raw lane guidance decodes: its blocks, their addresses",
           decode_hook(d.b.data(), d.b.size(), &k, &uu, &mm, &cc, &ld) && k == kHookCarPlayLanesRaw && ld.blocks.size() == 2 &&
               ld.blocks[0].first == 0x7f00001000ull && ld.blocks[0].second.size() == 200 && ld.blocks[1].second[1] == 0xcd);
        Dgram cut = raw(0, 200);
        cut.b.pop_back();
        ok("one cut short: refused", !decode_hook(cut.b.data(), cut.b.size(), &k, &uu, &mm, &cc, &ld));
        const std::vector<std::string> lines = lane_dump_lines(ld, 3);
        ok("as log lines: a head, each block in 128-byte lines of hex",
           lines.size() == 4 && lines[0] == "lanes raw #3: 2 blocks" && lines[1].find("b0 @7f00001000 +000: 000102") != std::string::npos &&
               lines[2].find("+080: 80818283") != std::string::npos && lines[3].find("b1 @2000 +000: abcd") != std::string::npos);
        PhoneGuidance g;
        feed(&g, raw(0, 64), 300);
        feed(&g, raw(0, 64), 300);
        ok("logged once (a head and a line a block), the same again not", g.take_logs().size() == 3 && g.take_logs().empty());
        for (int i = 1; i < 20; i++)
            feed(&g, raw((uint8_t)i, 64), 300);
        ok("at most a few a carplay", g.take_logs().size() == (PhoneGuidance::kMaxLaneLogs - 1) * 3);
        feed(&g, raw(50, 64), 301);
        ok("another carplay: its own", g.take_logs().size() == 3);
        ok("not a manoeuvre: nothing guides", !g.active(PhoneGuidance::CarPlay));
    }
    {
        // Observed 32-byte SDK lane records, including a preferred lane
        // with only a highlighted angle and a nonpreferred straight lane.
        LaneDump d;
        d.blocks = {{0x1000, std::vector<uint8_t>(40)}, {0x2000, std::vector<uint8_t>(64)},
                    {0x3000, {0, 0}}};
        auto &root = d.blocks[0].second;
        auto &rows = d.blocks[1].second;
        root[0x10] = 7; root[0x18] = 2; root[0x21] = 0x20;
        rows[4] = 2; rows[24] = 1; rows[26] = 0xa6; rows[27] = 0xff; // -90
        rows[32] = 1; rows[40] = 1; rows[49] = 0x30;
        uint16_t index = 0;
        std::vector<Lane> lanes;
        ok("candidate decoder: two ordered lanes and an explicit left highlight",
           decode_lane_candidate(d, &index, &lanes) && index == 7 && lanes.size() == 2 &&
               lanes[0].status == Lane::Preferred && lanes[0].angles == std::vector<int>{-90} &&
               lanes[0].highlight == -90 && lanes[1].status == Lane::NotGood &&
               lanes[1].angles == std::vector<int>{0});
        rows[32] = 0;
        ok("candidate decoder: repeated position rejected", !decode_lane_candidate(d, &index, &lanes) && lanes.empty());
        rows[32] = 1;
        d.blocks.pop_back();
        ok("candidate decoder: missing angle data rejected", !decode_lane_candidate(d, &index, &lanes));
        LaneDump probe;
        probe.blocks = {{0, {'L','C','P','1',1,2,0,1,4,0,1,1,1}}};
        ok("probe: candidate selector logged without interpreting it as guidance",
           lane_cursor_probe(probe) == "lane cursor candidate @b0/b4/b8: index=2 count=4 showing=1 route=1");
        Dgram packet(kHookCarPlayLanesRaw);
        packet.u16(1).u32(0).u32(0).u16(13).raw(probe.blocks[0].second);
        PhoneGuidance g;
        feed(&g, packet, 300);
        feed(&g, packet, 300);
        ok("probe: rate limited and never creates a route", g.take_logs().size() == 1 &&
           !g.active(PhoneGuidance::CarPlay) && g.list(PhoneGuidance::CarPlay).empty());
        probe.blocks[0].second[11] = 2;
        ok("probe: invalid candidate bool rejected", lane_cursor_probe(probe).empty());
    }
    {
        /* the junction's roads, for the HUD: each angle as the phone says it, held to -179..180 */
        int k = 0;
        CarPlayUpdate uu;
        CarPlayManeuver mm;
        SomeipCall cc;
        const Dgram d = maneuver(0, 2, "R", "", 2, 0, 90, "", {-90, 0, 270, 180});
        const Maneuver x = decode_hook(d.b.data(), d.b.size(), &k, &uu, &mm, &cc) ? carplay_maneuver(mm) : Maneuver();
        ok("a junction's roads and the way out of it", x.kind == Maneuver::Right && x.angle_known && x.angle == 90 &&
                                                          x.roads == std::vector<int>({-90, 0, -90, 180}));
    }
    {
        PhoneGuidance g;
        /* six manoeuvres, each with its own distance from the one before */
        ok("CarPlay's manoeuvres come before the update that lists them",
           feed(&g, maneuver(4, 2, "Rua Um", "120", 2)) && feed(&g, maneuver(5, 1, "Rua Dois", "450", 2)) &&
               feed(&g, maneuver(6, 49, "Rua Tres", "1.2", 0)) && feed(&g, maneuver(7, 13, "A1", "3", 0)) &&
               feed(&g, maneuver(8, 30, "Rotunda", "800", 2, 0, 90)) && feed(&g, maneuver(9, 12, "", "50", 2, 0, 0x7FFF, "Destino")));
        ok("before an update: not active", !g.active(PhoneGuidance::CarPlay) && g.pick(1) == -1);
        feed(&g, update(1, "300", 2, {4, 5, 6, 7, 8, 9}));
        const std::vector<Maneuver> &l = g.list(PhoneGuidance::CarPlay);
        ok("the current list in order, all six", l.size() == 6 && l[0].kind == Maneuver::Right && l[1].kind == Maneuver::Left &&
                                                     l[2].kind == Maneuver::SlightLeft && l[3].kind == Maneuver::KeepLeft &&
                                                     l[4].kind == Maneuver::Roundabout && l[5].kind == Maneuver::Arrive);
        ok("the first with the update's distance, the others their own",
           l.size() == 6 && l[0].distance == "300 m" && l[1].distance == "450 m" && l[2].distance == "1.2 km" &&
               l[4].distance == "800 m");
        ok("the road after it, else the description", l.size() == 6 && l[0].road == "Rua Um" && l[5].road == "Destino");
        ok("each knows the one after it (the HUD's guidance), the last none",
           l.size() == 6 && l[0].then == Maneuver::Left && l[0].then_distance == "450 m" && l[3].then == Maneuver::Roundabout &&
               l[3].then_exit_deg == 90 && l[5].then == Maneuver::None);
        ok("the way out where the phone says it", l.size() == 6 && l[4].angle_known && l[4].angle == 90 && !l[0].angle_known);
        ok("active, followed for CarPlay only", g.active(PhoneGuidance::CarPlay) && g.pick(1) == PhoneGuidance::CarPlay);
        ok("not while Android Auto, the car's navigation or no one guides, nor while not known",
           g.pick(2) == -1 && g.pick(0) == -1 && g.pick(-1) == -1 && g.pick(3) == -1);
        /* an update with only the distance: the list is kept */
        feed(&g, update(0, "250", 0, {}, 8));
        ok("an update with the distance alone keeps the list, the units, the state",
           g.list(PhoneGuidance::CarPlay).size() == 6 && g.list(PhoneGuidance::CarPlay)[0].distance == "250 m");
        feed(&g, update(1, "90", 2, {5, 6, 7, 8, 9}));
        ok("the next update: the turn passed, the left next", g.list(PhoneGuidance::CarPlay).size() == 5 &&
                                                                    g.list(PhoneGuidance::CarPlay)[0].kind == Maneuver::Left &&
                                                                    g.list(PhoneGuidance::CarPlay)[0].distance == "90 m");
        feed(&g, update(5, "90", 2, {12, 13}));
        ok("rerouting, the new manoeuvres not described yet: an empty list, still active",
           g.list(PhoneGuidance::CarPlay).empty() && g.active(PhoneGuidance::CarPlay));
        feed(&g, maneuver(12, 47, "Rua Nova"));
        ok("described: the list again, cut before the one not described",
           g.list(PhoneGuidance::CarPlay).size() == 1 && g.list(PhoneGuidance::CarPlay)[0].kind == Maneuver::SharpLeft);
        feed(&g, update(2, "", 2, {}));
        ok("arrived: no manoeuvre, not active", g.list(PhoneGuidance::CarPlay).empty() && !g.active(PhoneGuidance::CarPlay) &&
                                                    g.pick(1) == -1);
        feed(&g, update(1, "100", 2, {12}));
        ok("the manoeuvres forgotten on arriving", g.list(PhoneGuidance::CarPlay).empty());
        feed(&g, maneuver(12, 47, "Rua Nova"));
        g.gone(PhoneGuidance::CarPlay);
        ok("its process gone: not active, the route box again", !g.active(PhoneGuidance::CarPlay) && g.pick(1) == -1 && g.pick(-1) == -1);
    }
    {
        PhoneGuidance g;
        using Phase = PhoneGuidance::Phase;
        auto state = [&](int v, int64_t t) { return feed(&g, update(v, "", 2, {}, 1), 100, t); };
        ok("provider before phone grants nothing", !g.carplay(1, 0).eligible(true, true));
        state(3, 10);
        ok("phone before provider waits, then leases without showing a turn",
           !g.carplay(-1, 11).eligible(true, true) && !g.carplay(0, 11).eligible(true, true) &&
           g.carplay(1, 12).phase == Phase::Calculating && g.carplay(1, 12).eligible(true, false) &&
           !g.carplay(1, 12).eligible(false, true) && !g.carplay(1, 12).turn);
        for (int v : {4, 6, 5, 3, 1}) {
            state(v, 20);
            ok("loading, locating, proceed, reroute and first acquisition have no arrow",
               g.carplay(1, 21).silent() && !g.carplay(1, 21).turn);
        }
        state(3, 25);
        feed(&g, maneuver(2, 1, "C"), 100, 26);
        feed(&g, update(1, "45", 2, {2}), 100, 27);
        ok("first detail can precede route set during loading", g.carplay(1, 28).turn);
        state(5, 29);
        bool cycles = true;
        for (int i = 0; i < 50; i++) {
            const int t = 100 + i * 100;
            feed(&g, update(1, "100", 2, {4}), 100, t);
            cycles = cycles && g.carplay(1, t).phase == Phase::Acquiring;
            feed(&g, maneuver(4, i % 2 ? 2 : 1, "A"), 100, t + 1);
            cycles = cycles && g.carplay(1, t + 1).turn && !g.carplay(1, t + 1).eligible(true, false) &&
                     g.carplay(1, t + 1).eligible(true, true);
            state(5, t + 2);
            cycles = cycles && g.carplay(1, t + 2).phase == Phase::Rerouting &&
                     g.list(PhoneGuidance::CarPlay).empty();
            state(1, t + 3);
            cycles = cycles && !g.carplay(1, t + 3).turn;
        }
        ok("50 reroutes with reused turn index never resurrect the previous direction", cycles);
        feed(&g, update(1, "70", 2, {3}), 100, 5200);
        feed(&g, maneuver(3, 2, "B"), 100, 5201);
        state(1, 43100);
        ok("state renews route only", g.carplay(1, 43201).session && !g.carplay(1, 43201).turn &&
           !g.carplay(1, 43201).eligible(true, true));
        state(1, 43300);
        ok("later state pulses never revive a lost turn", !g.carplay(1, 43300).eligible(true, true));
        ok("silence expires without process death", !g.carplay(1, 63301).session);
        feed(&g, update(1, "60", 2, {3}), 100, 63500);
        feed(&g, maneuver(3, 2, "B"), 100, 63501);
        feed(&g, update(1, "", 2, {}, 64), 100, 63600);
        ok("wire zero count with no list flag removes the turn", g.carplay(1, 63601).phase == Phase::Quiet &&
           g.list(PhoneGuidance::CarPlay).empty());
        feed(&g, update(1, "", 2, {3}, 128), 100, 63700);
        ok("after an empty list a reused index needs new detail", !g.carplay(1, 63700).turn);
        bool motorway = true;
        for (int t = 64000; t < 424000; t += 2000) {
            feed(&g, update(1, "", 2, {}), 100, t);
            motorway = motorway && g.carplay(1, t + 1999).phase == Phase::Quiet;
        }
        ok("six minutes of fresh empty lists keep a quiet route", motorway);
        state(2, 424000);
        ok("arrival releases immediately", g.carplay(1, 424000).phase == Phase::Arrival &&
           !g.carplay(1, 424000).eligible(true, true));
        state(3, 424001);
        state(0, 424002);
        ok("cancel during calculation releases", !g.carplay(1, 424002).eligible(true, true));
        state(5, 424003);
        g.provider_changed(1, 0);
        ok("native guidance and return need new evidence", !g.carplay(1, 424004).session);
        state(3, 424005);
        feed(&g, maneuver(4, 1, "C"), 200, 424006);
        ok("a different process cannot inherit the phone session", !g.carplay(1, 424006).session);
        state(3, 424007);
        ok("invalid route state revokes", !state(7, 424008) && !g.carplay(1, 424008).session);
        state(3, 424009);
        ok("broken packet from the current hook revokes", !g.on_datagram(nullptr, 0, 100, 424010) &&
           !g.carplay(1, 424010).session);
    }
    {
        PhoneGuidance q;
        feed(&q, update(1, "", 2, {}), 100, 50);
        ok("only a fresh empty list from the current phone can be quiet",
           q.quiet(1, 50) && !q.quiet(2, 50) && !q.quiet(1, 49) && !q.quiet(1, 20051));
        feed(&q, update(1, "", 2, {42}), 100, 60);
        ok("phone data expires even if the process stays alive", q.fresh(1, 60) && !q.fresh(1, 20061));
        ok("an unresolved instruction is not quiet", !q.quiet(1, 60));
        PhoneGuidance lost;
        for (int t = 0; t <= 4000; t += 500)
            feed(&lost, update(1, "100", 2, {77}), 100, t);
        ok("repeated unresolved index eventually returns to factory", !lost.carplay(1, 4000).eligible(true, true));
        feed(&lost, maneuver(77, 2, "D"), 100, 4001);
        ok("a late matching detail restores a fresh turn", lost.carplay(1, 4001).eligible(true, true));
        /* The phone describes a manoeuvre once. A long road with only its
         * distance counting down, a quiet stretch, a reroute in steps: the
         * turn comes back from the next update, never re-described. */
        PhoneGuidance r;
        feed(&r, update(1, "12 km", 2, {5}), 100, 0);
        feed(&r, maneuver(5, 2, "M50"), 100, 1);
        bool counting = true;
        for (int t = 1000; t <= 60000; t += 1000) {
            feed(&r, update(1, "", 2, {5}, 4), 100, t);
            counting = counting && r.carplay(1, t + 999).eligible(true, true);
        }
        ok("only the distance number for a minute: the turn stays", counting);
        ok("the turn holds 19 s past its last update (kGuidanceHoldMs)", r.carplay(1, 79000).eligible(true, true));
        ok("a quiet stretch ages it out", !r.carplay(1, 81000).eligible(true, true));
        feed(&r, update(1, "", 2, {5}, 4), 100, 90000);
        ok("the next distance after silence brings the turn back, not re-described",
           r.carplay(1, 90000).eligible(true, true) && !r.list(PhoneGuidance::CarPlay).empty() &&
           r.list(PhoneGuidance::CarPlay).front().road == "M50");
        feed(&r, update(1, "", 2, {5}, 1 | 8), 100, 95000);
        ok("distance text alone after a gap too", r.carplay(1, 95000).eligible(true, true));
        feed(&r, update(5, "", 2, {}, 1), 100, 96000);
        feed(&r, maneuver(9, 1, "N7"), 100, 96001);
        feed(&r, update(1, "", 2, {}, 1), 100, 96002);
        ok("rerouting clears the old turn", !r.carplay(1, 96002).turn);
        feed(&r, update(1, "300", 2, {9}), 100, 96003);
        ok("a reroute in steps (detail, state, then list) keeps the new turn",
           r.carplay(1, 96003).turn && r.list(PhoneGuidance::CarPlay).front().road == "N7");
        feed(&r, update(5, "", 2, {}, 1), 100, 97000);
        feed(&r, update(1, "300", 2, {5}), 100, 97001);
        ok("an index from before the reroute is not reused", !r.carplay(1, 97001).turn);
        feed(&q, update(5, "", 2, {}), 100, 70);
        ok("rerouting is not quiet", !q.quiet(1, 70));
        feed(&q, someip(11, event_list({})), 200, 80);
        ok("Android Auto empty event list", q.quiet(2, 80));
        q.gone(PhoneGuidance::AndroidAuto);
        ok("a lost source cannot stay quiet", !q.quiet(2, 81));
        PhoneGuidance g;
        const std::vector<uint8_t> list = event_list({turn("200", 4, "Rua Um", 5), roundabout("1,2", 1, "Rotunda", 270, 3),
                                                      fork("3", 1, "A2", 1), turn("600", 4, "Rua Quatro", 3),
                                                      turn("2", 1, "Rua Cinco", 6), destination("4", 1, "Destino", 3)});
        ok("Android Auto's addEventsOnRoute", feed(&g, someip(11, list), 200, 10));
        const std::vector<Maneuver> &l = g.list(PhoneGuidance::AndroidAuto);
        ok("its six events, each with its distance and road",
           l.size() == 6 && l[0].kind == Maneuver::Right && l[0].distance == "200 m" && l[0].road == "Rua Um" &&
               l[1].kind == Maneuver::Roundabout && l[1].exit_deg == -90 && l[1].distance == "1,2 km" &&
               l[2].kind == Maneuver::KeepLeft && l[3].kind == Maneuver::SlightLeft && l[5].kind == Maneuver::ArriveRight);
        ok("followed for Android Auto, not for CarPlay", g.pick(2) == PhoneGuidance::AndroidAuto && g.pick(1) == -1);
        feed(&g, someip(13, event_list({turn("150", 4, "Rua Um", 5)})), 200, 20);
        ok("updateEventsOnRoute replaces the list", g.list(PhoneGuidance::AndroidAuto).size() == 1 &&
                                                        g.list(PhoneGuidance::AndroidAuto)[0].distance == "150 m");
        feed(&g, update(1, "300", 2, {}), 100, 30);
        ok("both reporting: each followed only for its own provider",
           g.pick(1) == PhoneGuidance::CarPlay && g.pick(2) == PhoneGuidance::AndroidAuto && g.pick(-1) == -1);
        Payload state;
        state.u32(0).u32(2);
        feed(&g, someip(9, state.b), 200, 40);
        ok("setGuidanceState inactive: no manoeuvres, not active",
           g.list(PhoneGuidance::AndroidAuto).empty() && !g.active(PhoneGuidance::AndroidAuto) && g.pick(2) == -1);
        std::vector<uint8_t> cut = list;
        cut.resize(cut.size() / 2);
        feed(&g, someip(11, cut), 200, 50);
        ok("a list cut short: ignored", g.list(PhoneGuidance::AndroidAuto).empty() && !g.active(PhoneGuidance::AndroidAuto));
        ok("a payload of garbage: no fault", feed(&g, someip(13, std::vector<uint8_t>(64, 0xFF)), 200, 60));
        ok("another method: nothing changes", feed(&g, someip(12, {0, 0, 0, 1}), 200, 70) && !g.active(PhoneGuidance::AndroidAuto));
    }

    std::printf(failures ? "%d FAILED\n" : "all ok\n", failures);
    return failures ? 1 : 0;
}
