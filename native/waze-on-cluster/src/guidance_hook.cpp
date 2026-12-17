// SPDX-License-Identifier: GPL-3.0-or-later
#include "guidance_hook.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <functional>

#include "route_box.h"

namespace woc {

namespace {

/* At most this many CarPlay manoeuvres kept by index, and in a list. */
const size_t kMaxManeuvers = 256, kMaxList = 64;

struct Reader {
    const uint8_t *p;
    size_t n, at;
    bool bad;

    bool take(size_t k) { if (bad || k > n - at) { bad = true; return false; } return true; }
    uint8_t u8() { if (!take(1)) return 0; return p[at++]; }
    uint16_t u16() { if (!take(2)) return 0; uint16_t v = (uint16_t)(p[at] | p[at + 1] << 8); at += 2; return v; }
    uint32_t u32()
    {
        if (!take(4))
            return 0;
        uint32_t v = (uint32_t)p[at] | (uint32_t)p[at + 1] << 8 | (uint32_t)p[at + 2] << 16 | (uint32_t)p[at + 3] << 24;
        at += 4;
        return v;
    }
    std::string str()
    {
        const uint16_t k = u16();
        if (k > 255 || !take(k))
            return bad = true, std::string();
        std::string s(reinterpret_cast<const char *>(p + at), k);
        at += k;
        return s;
    }
};

uint32_t be32(const uint8_t *p) { return (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | (uint32_t)p[3]; }

bool blank(const std::string &s) { return s.find_first_not_of(' ') == std::string::npos; }

/* iAP2 ManeuverType */
enum {
    kNoTurn = 0, kLeft = 1, kRight = 2, kStraight = 3, kUTurn = 4, kFollowRoad = 5, kEnterRoundabout = 6,
    kExitRoundabout = 7, kOffRamp = 8, kOnRamp = 9, kArriveEndOfNavigation = 10, kStartRoute = 11,
    kArrive = 12, kKeepLeft = 13, kKeepRight = 14, kEnterFerry = 15, kExitFerry = 16, kChangeFerry = 17,
    kStartRouteWithUTurn = 18, kUTurnAtRoundabout = 19, kLeftAtEnd = 20, kRightAtEnd = 21, kOffRampLeft = 22,
    kOffRampRight = 23, kArriveLeft = 24, kArriveRight = 25, kUTurnWhenPossible = 26, kArriveEndOfDirections = 27,
    kRoundaboutExit1 = 28, kRoundaboutExit19 = 46, kSharpLeft = 47, kSharpRight = 48, kSlightLeft = 49,
    kSlightRight = 50, kChangeHighway = 51, kChangeHighwayLeft = 52, kChangeHighwayRight = 53,
};

const uint16_t kHasType = 1, kHasRoad = 2, kHasDescription = 4, kHasDistanceText = 16, kHasUnits = 32, kHasSide = 64,
               kHasExitAngle = 256;
const uint16_t kUpdateState = 1, kUpdateDistance = 4, kUpdateDistanceText = 8, kUpdateUnits = 16, kUpdateCount = 64, kUpdateList = 128;

}  // namespace

bool decode_hook(const uint8_t *p, size_t n, int *kind, CarPlayUpdate *u, CarPlayManeuver *m, SomeipCall *c, LaneDump *l)
{
    *kind = 0;
    if (!p || n < 8 || std::memcmp(p, "WOCG", 4) != 0 || p[4] != 1 || p[6] || p[7])
        return false;
    Reader r{p, n, 8, false};
    const int k = p[5];
    if (k == kHookCarPlayUpdate) {
        CarPlayUpdate v;
        v.fields = r.u16();
        v.state = r.u8();
        v.maneuver_state = r.u8();
        v.distance = r.u32();
        v.units = r.u8();
        v.count = r.u16();
        v.distance_text = r.str();
        v.road = r.str();
        const uint16_t len = r.u16();
        if (len > kMaxList)
            return false;
        for (uint16_t i = 0; i < len && !r.bad; i++)
            v.list.push_back(r.u16());
        if (r.bad || r.at != n)
            return false;
        *u = v;
    } else if (k == kHookCarPlayManeuver) {
        CarPlayManeuver v;
        v.fields = r.u16();
        v.index = r.u16();
        v.type = r.u8();
        v.side = r.u8();
        v.junction = r.u8();
        v.exit_angle = (int16_t)r.u16();
        v.distance = r.u32();
        v.units = r.u8();
        v.distance_text = r.str();
        v.road = r.str();
        v.description = r.str();
        const uint8_t len = r.u8();
        if (len > 16)
            return false;
        for (uint8_t i = 0; i < len && !r.bad; i++)
            v.angles.push_back((int16_t)r.u16());
        if (r.bad || r.at != n)
            return false;
        *m = v;
    } else if (k == kHookSomeip) {
        SomeipCall v;
        v.method = r.u16();
        v.version = r.u8();
        r.u8();
        const uint32_t len = r.u32();
        if (r.bad || len != n - r.at)
            return false;
        v.payload.assign(p + r.at, p + n);
        *c = v;
    } else if (k == kHookCarPlayLanesRaw) {
        LaneDump v;
        const uint16_t blocks = r.u16();
        if (blocks > 64)
            return false;
        for (uint16_t i = 0; i < blocks && !r.bad; i++) {
            const uint64_t lo = r.u32(), hi = r.u32();
            const uint16_t len = r.u16();
            if (len > 0x1000 || !r.take(len))
                return false;
            v.blocks.emplace_back(hi << 32 | lo, std::vector<uint8_t>(p + r.at, p + r.at + len));
            r.at += len;
        }
        if (r.bad || r.at != n || v.blocks.empty())
            return false;
        if (l)
            *l = v;
    } else {
        return false;
    }
    *kind = k;
    return true;
}

std::vector<std::string> lane_dump_lines(const LaneDump &d, unsigned k)
{
    std::vector<std::string> out;
    char line[64];
    std::snprintf(line, sizeof line, "lanes raw #%u: %zu blocks", k, d.blocks.size());
    out.push_back(line);
    static const char hex[] = "0123456789abcdef";
    for (size_t b = 0; b < d.blocks.size(); b++) {
        const std::vector<uint8_t> &v = d.blocks[b].second;
        for (size_t at = 0; at < v.size(); at += kLaneLogBytes) {
            std::snprintf(line, sizeof line, "lanes raw #%u b%zu @%llx +%03zx: ", k, b, (unsigned long long)d.blocks[b].first, at);
            std::string s = line;
            for (size_t i = at; i < v.size() && i < at + kLaneLogBytes; i++) {
                s += hex[v[i] >> 4];
                s += hex[v[i] & 15];
            }
            out.push_back(s);
        }
    }
    return out;
}

bool decode_lane_candidate(const LaneDump &d, uint16_t *index, std::vector<Lane> *lanes)
{
    lanes->clear();
    if (d.blocks.empty() || !d.blocks.front().first) return false;
    const auto &root = d.blocks.front().second;
    if (root.size() < 0x28) return false;
    auto u = [](const std::vector<uint8_t> &v, size_t at, size_t n) {
        uint64_t value = 0;
        for (size_t i = 0; i < n; ++i) value |= (uint64_t)v[at + i] << (8 * i);
        return value;
    };
    auto block = [&](uint64_t address, size_t need) -> const std::vector<uint8_t> * {
        for (const auto &b : d.blocks)
            if (address && b.first == address && b.second.size() >= need) return &b.second;
        return nullptr;
    };
    const uint64_t count = u(root, 0x18, 8);
    if (!count || count > kMaxLanes) return false;
    const auto *arr = block(u(root, 0x20, 8), (size_t)count * 32);
    if (!arr) return false;
    std::vector<Lane> result;
    for (size_t i = 0; i < count; ++i) {
        const size_t at = i * 32;
        // The observed SDK layout: lane position, status, angle array, highlight.
        const uint64_t status = u(*arr, at + 4, 4), n = u(*arr, at + 8, 8);
        const uint8_t highlight = (*arr)[at + 24];
        if (u(*arr, at, 2) != i || status > Lane::Preferred || n > kMaxLaneAngles || highlight > 1)
            return false;
        Lane l;
        l.status = (int)status;
        if (n) {
            const auto *angles = block(u(*arr, at + 16, 8), (size_t)n * 2);
            if (!angles) return false;
            for (size_t j = 0; j < n; ++j) {
                const int angle = (int16_t)u(*angles, j * 2, 2);
                if (angle < -180 || angle > 180) return false;
                l.angles.push_back(angle);
            }
        }
        if (highlight) {
            l.highlight = (int16_t)u(*arr, at + 26, 2);
            if (l.highlight < -180 || l.highlight > 180) return false;
            // Some real SDK packets only give the selected direction.
            if (std::find(l.angles.begin(), l.angles.end(), l.highlight) == l.angles.end()) {
                if (l.angles.size() == kMaxLaneAngles) return false;
                l.angles.push_back(l.highlight);
            }
        }
        if (l.status == Lane::Preferred && l.angles.empty()) return false;
        result.push_back(l);
    }
    *index = (uint16_t)u(root, 0x10, 2);
    lanes->swap(result);
    return true;
}

std::string lane_cursor_probe(const LaneDump &d)
{
    if (d.blocks.size() != 1 || d.blocks[0].first != 0) return {};
    const auto &v = d.blocks[0].second;
    if (v.size() != 13 || std::memcmp(v.data(), "LCP1", 4) != 0) return {};
    // Three candidate presence flags, two u16 values, one bool;
    // 0xff is the route state when omitted. Not a source of HUD guidance.
    if (v[4] > 1 || v[7] > 1 || v[10] > 1 || (v[10] && v[11] > 1) ||
        (v[12] > 6 && v[12] != 255)) return {};
    auto field = [&](size_t at) {
        return v[at] ? std::to_string(v[at + 1] | (v[at + 2] << 8)) : "-";
    };
    return "lane cursor candidate @b0/b4/b8: index=" + field(4) + " count=" + field(7) +
        " showing=" + (v[10] ? std::to_string(v[11]) : "-") + " route=" + std::to_string(v[12]);
}

std::string carplay_distance(const std::string &text, uint8_t units)
{
    if (blank(text))
        return std::string();
    static const char *const names[] = {"km", "mi", "m", "yd", "ft"};
    return units < 5 ? road_text(text) + " " + names[units] : road_text(text);
}

Maneuver carplay_maneuver(const CarPlayManeuver &c)
{
    Maneuver m;
    const bool left_traffic = (c.fields & kHasSide) && c.side == 1;
    switch (c.type) {
    case kNoTurn: m.kind = Maneuver::Other; break;
    case kStraight:
    case kFollowRoad:
    case kStartRoute: m.kind = Maneuver::Straight; break;
    case kEnterRoundabout:
    case kExitRoundabout:
        /* Without a known exit bearing and traffic side, no direction is inferred. */
        if ((c.fields & kHasExitAngle) && (c.fields & kHasSide) && c.side <= 1) {
            m.kind = Maneuver::Roundabout;
            m.clockwise = left_traffic;
            int angle = c.exit_angle % 360;
            m.exit_deg = angle > 180 ? angle - 360 : angle <= -180 ? angle + 360 : angle;
        } else m.kind = Maneuver::Other;
        break;
    case kOnRamp: m.kind = Maneuver::OnRamp; break;
    case kChangeHighway: m.kind = Maneuver::HighwayChange; break;
    case kEnterFerry: m.kind = Maneuver::FerryEnter; break;
    case kExitFerry: m.kind = Maneuver::FerryExit; break;
    case kChangeFerry: m.kind = Maneuver::FerryChange; break;
    case kLeft:
    case kLeftAtEnd: m.kind = Maneuver::Left; break;
    case kRight:
    case kRightAtEnd: m.kind = Maneuver::Right; break;
    case kSharpLeft: m.kind = Maneuver::SharpLeft; break;
    case kSharpRight: m.kind = Maneuver::SharpRight; break;
    case kSlightLeft: m.kind = Maneuver::SlightLeft; break;
    case kSlightRight: m.kind = Maneuver::SlightRight; break;
    case kUTurn:
    case kStartRouteWithUTurn:
    case kUTurnWhenPossible: m.kind = left_traffic ? Maneuver::UTurnRight : Maneuver::UTurn; break;
    case kKeepLeft:
    case kChangeHighwayLeft: m.kind = Maneuver::KeepLeft; break;
    case kKeepRight:
    case kChangeHighwayRight: m.kind = Maneuver::KeepRight; break;
    case kOffRampLeft: m.kind = Maneuver::ExitLeft; break;
    case kOffRampRight: m.kind = Maneuver::ExitRight; break;
    case kOffRamp: m.kind = left_traffic ? Maneuver::ExitLeft : Maneuver::ExitRight; break;
    case kArriveEndOfNavigation:
    case kArrive:
    case kArriveEndOfDirections: m.kind = Maneuver::Arrive; break;
    case kArriveLeft: m.kind = Maneuver::ArriveLeft; break;
    case kArriveRight: m.kind = Maneuver::ArriveRight; break;
    default:
        if (c.type == kUTurnAtRoundabout || (c.type >= kRoundaboutExit1 && c.type <= kRoundaboutExit19)) {
            /* anticlockwise where traffic keeps right, clockwise where it
             * keeps left (Maneuver::clockwise) */
            m.clockwise = left_traffic;
            if (c.fields & kHasExitAngle) {
                int a = c.exit_angle % 360;
                a = a > 180 ? a - 360 : a <= -180 ? a + 360 : a;
                m.kind = Maneuver::Roundabout;
                m.exit_deg = a;
            } else if (c.type == kUTurnAtRoundabout) {
                m.kind = Maneuver::Roundabout;
                m.exit_deg = 180;
            } else {
                m.kind = Maneuver::Other;
            }
        } else {
            m.kind = Maneuver::Other;   /* unknown: do not infer a direction */
        }
    }
    if (!(c.fields & kHasType))
        m.kind = Maneuver::Other;
    /* the junction as the phone draws it, for the HUD's guidance */
    auto norm = [](int a) {
        a %= 360;
        return a > 180 ? a - 360 : a <= -180 ? a + 360 : a;
    };
    if (c.fields & kHasExitAngle) {
        m.angle_known = true;
        m.angle = norm(c.exit_angle);
    }
    for (int16_t a : c.angles)
        m.roads.push_back(norm(a));
    const std::string road = (c.fields & kHasRoad) && !blank(c.road) ? c.road : (c.fields & kHasDescription) ? c.description : "";
    m.road = road_text(road);
    if (c.fields & kHasDistanceText)
        m.distance = carplay_distance(c.distance_text, (c.fields & kHasUnits) ? c.units : 0xFF);
    return m;
}

PhoneGuidance::Session PhoneGuidance::carplay(int provider, int64_t now) const
{
    const State &s = src_[CarPlay];
    Session out;
    if (!(update_.fields & kUpdateState)) return out;
    out.route = update_.state;
    out.session_at = s.session_at;
    out.turn_at = s.at;
    out.unresolved_at = s.unresolved_at;
    out.session = active(CarPlay) && s.session_at >= 0 && now >= s.session_at && now - s.session_at <= kGuidanceHoldMs;
    out.turn = out.session && fresh(1, now) && !s.list.empty();
    if (out.route == 0) return out;
    if (out.route == 2) out.phase = Phase::Arrival;
    else if (provider != 1) out.phase = Phase::Fallback;
    else if (!out.session) out.phase = Phase::Unavailable;
    else if (out.route == 3) out.phase = Phase::Calculating;
    else if (out.route == 5) out.phase = Phase::Rerouting;
    else if (out.route == 4 || out.route == 6) out.phase = Phase::Acquiring;
    else if (out.route != 1) out.phase = Phase::Fallback;
    else if (out.turn) out.phase = Phase::Active;
    else if (quiet(1, now)) out.phase = Phase::Quiet;
    else if (s.unresolved_at >= 0 && now >= s.unresolved_at && now - s.unresolved_at <= kUnresolvedMs &&
             (!(update_.fields & kUpdateList) || (fresh(1, now) && s.list.empty())))
        out.phase = Phase::Acquiring;
    else out.phase = Phase::Unavailable; // state-only traffic cannot keep a stale turn alive
    return out;
}

bool PhoneGuidance::on_datagram(const uint8_t *p, size_t n, int pid, int64_t now)
{
    int kind = 0;
    CarPlayUpdate u;
    CarPlayManeuver m;
    SomeipCall c;
    LaneDump lanes;
    if (pid <= 0 || !decode_hook(p, n, &kind, &u, &m, &c, &lanes)) {
        if (pid == src_[CarPlay].pid) gone(CarPlay);
        return false;
    }
    if (kind == kHookCarPlayLanesRaw) {
        if (lane_pid_ != pid) {   /* another carplay: its own few */
            lane_pid_ = pid;
            lane_seen_.clear();
            lane_dumps_ = 0;
            lane_probes_ = 0;
            lane_candidates_.clear();
            last_lane_probe_.clear();
        }
        if (lanes.blocks.front().first == 0) {
            const std::string probe = lane_cursor_probe(lanes);
            if (!probe.empty() && probe != last_lane_probe_ && lane_probes_ < 128) {
                logs_.push_back(probe);
                last_lane_probe_ = probe;
                ++lane_probes_;
            }
            return true; // diagnostic only, never renew the route or select a lane
        }
        /* each distinct one, its bytes without the addresses, a few a process */
        std::string all;
        for (const auto &b : lanes.blocks)
            all.append(reinterpret_cast<const char *>(b.second.data()), b.second.size());
        const size_t h = std::hash<std::string>()(all);
        lane_dumps_++;
        if (std::find(lane_seen_.begin(), lane_seen_.end(), h) == lane_seen_.end() && lane_seen_.size() < kMaxLaneLogs) {
            lane_seen_.push_back(h);
            const std::vector<std::string> lines = lane_dump_lines(lanes, lane_dumps_);
            logs_.insert(logs_.end(), lines.begin(), lines.end());
        }
        // Keep compact candidate logs beyond the initial handful of raw dumps.
        uint16_t index = 0;
        std::vector<Lane> candidate;
        if (lane_candidates_.size() < 128 && decode_lane_candidate(lanes, &index, &candidate)) {
            std::string line = "lane group candidate index=" + std::to_string(index);
            for (const Lane &l : candidate) {
                line += " s=" + std::to_string(l.status) + " a=";
                for (int angle : l.angles) line += std::to_string(angle) + ",";
                if (l.highlight != kNoLaneAngle) line += " h=" + std::to_string(l.highlight);
            }
            if (std::find(lane_candidates_.begin(), lane_candidates_.end(), line) == lane_candidates_.end()) {
                lane_candidates_.push_back(line);
                logs_.push_back(line);
            }
        }
        return true;
    }
    if (kind == kHookCarPlayUpdate || kind == kHookCarPlayManeuver) {
        State &s = src_[CarPlay];
        if (s.pid != pid) {   /* another carplay: nothing of the last one's */
            s = State();
            maneuvers_.clear();
            update_ = CarPlayUpdate();
        }
        s.pid = pid;
        if (kind == kHookCarPlayUpdate) {
            // send_update sets bit 128 only for a nonempty array. An
            // explicitly sent zero count is an empty list, unlike omission.
            if ((u.fields & kUpdateCount) && !u.count && u.list.empty()) u.fields |= kUpdateList;
            if (((u.fields & kUpdateState) && u.state > 6) ||
                ((u.fields & kUpdateUnits) && u.units > 4) ||
                ((u.fields & 2) && u.maneuver_state > 3) ||
                ((u.fields & kUpdateCount) && !u.count && !u.list.empty())) {
                gone(CarPlay);
                return false;
            }
            // Never reuse an index across a recalculation or a terminal
            // state. Leaving route set (1) for any other state, or a
            // repeated 0 or 2, clears the route; coming back to 1 keeps what
            // was staged since (descriptions and the list can come during
            // loading or rerouting, before or after the state update), so a
            // route that arrives over several updates is not lost.
            // Silence only ages the data: the phone describes each
            // manoeuvre once, so a quiet stretch (a long road, a light) must
            // not delete descriptions it will not send again. Stale data
            // cannot claim the HUD (the clocks below), it just comes back
            // with the next update.
            const bool expired = s.session_at >= 0 && (now < s.session_at || now - s.session_at > kGuidanceHoldMs);
            const bool boundary = (u.fields & kUpdateState) && u.state != 1 &&
                (u.state == 0 || u.state == 2 || ((update_.fields & kUpdateState) && update_.state != u.state));
            if (boundary) {
                update_ = CarPlayUpdate();
                maneuvers_.clear();
            }
            if (expired || boundary)
                s.at = s.empty_at = s.session_at = s.unresolved_at = -1;
            if (u.fields & (kUpdateState | kUpdateList | kUpdateDistanceText | kUpdateDistance)) s.session_at = now;
            if ((u.fields & kUpdateList) && u.list.empty() && !update_.list.empty()) maneuvers_.clear();
            if ((u.fields & kUpdateList) && u.list != update_.list && !(u.fields & kUpdateDistanceText))
                update_.fields &= ~kUpdateDistanceText;
            /* the current turn's own distance, or a new list, renews it */
            if ((u.fields & kUpdateList) ||
                ((u.fields & (kUpdateDistanceText | kUpdateDistance)) && !update_.list.empty()))
                s.at = now;
            /* fields an update leaves out keep their last value */
            if (u.fields & kUpdateState)
                update_.state = u.state;
            if (u.fields & kUpdateDistanceText)
                update_.distance_text = u.distance_text;
            if (u.fields & kUpdateUnits)
                update_.units = u.units;
            if (u.fields & kUpdateList)
                update_.list = u.list;
            update_.fields |= u.fields;
            if (update_.state != 1 || !update_.list.empty())
                s.empty_at = -1;
            else if (u.fields & kUpdateList)
                s.empty_at = now;
            if (update_.state == 0 || update_.state == 2)   /* no route, or arrived */
                maneuvers_.clear();
        } else if (maneuvers_.size() < kMaxManeuvers || maneuvers_.count(m.index)) {
            maneuvers_[m.index] = m;
        }
        s.guiding = (update_.fields & kUpdateState) && update_.state != 0 && update_.state != 2;
        rebuild_carplay();
        // Repeated references to an index whose description never arrives
        // cannot indefinitely renew an empty HUD. Count from the first miss.
        if (update_.state != 1 || !s.list.empty() || s.empty_at >= 0)
            s.unresolved_at = -1;
        else if (s.unresolved_at < 0)
            s.unresolved_at = now;
        return true;
    }
    State &s = src_[AndroidAuto];
    if (s.pid != pid) s = State();
    s.pid = pid;
    if (c.method == 9) {   /* setGuidanceState: u32 the state (0 inactive), u32 the provider */
        if (c.payload.size() >= 4 && be32(c.payload.data()) == 0) {
            s.empty_at = -1;
            s.guiding = false;
            s.list.clear();
        }
    } else if (c.method == 11 || c.method == 13) {
        std::vector<RouteBoxEvent> events;
        s.empty_at = s.at = -1;
        if (parse_event_list(c.payload.data(), c.payload.size(), &events)) {
            s.list.clear();
            for (const RouteBoxEvent &e : events) {
                const Maneuver x = event_maneuver(e);
                if (x.kind != Maneuver::None)
                    s.list.push_back(x);
            }
            s.at = now;
            if (events.empty()) s.empty_at = now;
            s.guiding = true;
        }
    }
    return true;
}

void PhoneGuidance::rebuild_carplay()
{
    State &s = src_[CarPlay];
    s.list.clear();
    if (!s.guiding)
        return;
    for (size_t i = 0; i < update_.list.size(); i++) {
        const auto it = maneuvers_.find(update_.list[i]);
        if (it == maneuvers_.end())
            break;   /* not described yet: the list ends before it */
        Maneuver m = carplay_maneuver(it->second);
        if (i == 0)
            m.distance = (update_.fields & kUpdateDistanceText)
                             ? carplay_distance(update_.distance_text, (update_.fields & kUpdateUnits) ? update_.units : 0xFF)
                             : std::string();
        s.list.push_back(m);
    }
    /* each one knows the one after it */
    for (size_t i = 0; i + 1 < s.list.size(); i++) {
        s.list[i].then = s.list[i + 1].kind;
        s.list[i].then_exit_deg = s.list[i + 1].exit_deg;
        s.list[i].then_clockwise = s.list[i + 1].clockwise;
        s.list[i].then_distance = s.list[i + 1].distance;
    }
}

int PhoneGuidance::pick(int provider) const
{
    if (provider == 1)
        return active(CarPlay) ? CarPlay : -1;
    if (provider == 2)
        return active(AndroidAuto) ? AndroidAuto : -1;
    return -1;
}

}  // namespace woc
