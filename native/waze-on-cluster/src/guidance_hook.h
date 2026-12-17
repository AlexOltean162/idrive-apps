// SPDX-License-Identifier: GPL-3.0-or-later
/* The phone's own route guidance, as libwocpatch's hooks in carplay and
 * aapd send it (preload/wocpatch.c, "The phone's guidance"): one datagram
 * each time the phone's navigation passes it on, decoded here into the turn
 * card's manoeuvres. guidance_link.h receives the datagrams.
 *
 * A datagram is "WOCG", version 1, its kind, two bytes 0, then, little-
 * endian (a string a u16 length and its bytes):
 *
 *   1  CarPlay's RouteGuidanceUpdate (iAP2): u16 which fields came (bit 0
 *      routeGuidanceState, 1 maneuverState, 2 distanceToNextManeuver, 3 its
 *      display string, 4 its units, 5 currentRoadName, 6
 *      routeGuidanceManeuverCount, 7 routeGuidanceManeuverCurrentList), u8
 *      the state, u8 maneuverState, u32 the distance in metres, u8 the
 *      units, u16 the count, string the distance as shown, string the road,
 *      u16 n and n u16 indices of the current list.
 *   2  CarPlay's RouteGuidanceManeuverInformation: u16 which fields came
 *      (bit 0 maneuverType, 1 afterManeuverRoadName, 2 maneuverDescription,
 *      3 distanceBetweenManeuver, 4 its display string, 5 its units, 6
 *      drivingSide, 7 junctionType, 8 junctionElementExitAngle), u16 its
 *      index, u8 the type, u8 drivingSide, u8 junctionType, s16 the exit angle, u32 the distance, u8 the units,
 *      strings the distance as shown, the road and the description, u8 n
 *      and n s16 junction angles.
 *   3  A ProjectedModeGuiding (0xFB35) request aapd sends: u16 its method
 *      (9 setGuidanceState, 11 addEventsOnRoute, 13 updateEventsOnRoute), u8
 *      the interface's major version, u8 0, u32 the payload's length and
 *      the payload as vsomeip sends it.
 *   4  CarPlay's LaneGuidanceInformation (iAP2 0x5204) raw, as the Cinemo
 *      SDK passes it, its layout not known yet: u16 n blocks, each u64 its
 *      address, u16 its length and its bytes; the first the struct, then
 *      what its words point at, then what theirs do (preload/wocpatch.c).
 *      Logged (PhoneGuidance::take_logs) for the layout to be read from a
 *      drive; not drawn. A single block at address zero with the LCP1
 *      marker contains candidate lane cursor scalars, never used for guidance.
 *
 * CarPlay's manoeuvres are the current list's, in order, each from its
 * RouteGuidanceManeuverInformation; the first one's distance is the
 * update's distance to the next manoeuvre, each later one's its distance
 * from the one before. Android Auto's are the events of the last
 * addEventsOnRoute or updateEventsOnRoute (route_box.h), each with its own
 * distance; setGuidanceState inactive (0) empties them. */
#ifndef WOC_GUIDANCE_HOOK_H
#define WOC_GUIDANCE_HOOK_H

#include <stddef.h>
#include <stdint.h>

#include <map>
#include <string>
#include <vector>

#include "turn_card.h"

namespace woc {

/* How long the phone's turn (and its route session) holds after its last
 * update. CarPlay sends a manoeuvre's distance only when the text changes,
 * and nothing at all on a long road: a 3 s window dropped the HUD's arrow
 * and distance between updates. A reroute, arrival, cancellation, another
 * process or the phone going still clears it at once. */
constexpr int64_t kGuidanceHoldMs = 20000;
/* An index whose description never arrives counts this long. */
constexpr int64_t kUnresolvedMs = 3000;

const int kHookCarPlayUpdate = 1, kHookCarPlayManeuver = 2, kHookSomeip = 3, kHookCarPlayLanesRaw = 4;

struct CarPlayUpdate {
    uint16_t fields = 0;
    uint8_t state = 0;            /* routeGuidanceState: 0 no route, 1 set, 2 arrived, 3 loading, 4 locating, 5 rerouting, 6 proceed to route */
    uint8_t maneuver_state = 0;
    uint32_t distance = 0;        /* metres to the next manoeuvre */
    uint8_t units = 0;            /* 0 km, 1 miles, 2 m, 3 yards, 4 feet */
    uint16_t count = 0;
    std::string distance_text;    /* as the phone shows it: "300", "1.5" */
    std::string road;
    std::vector<uint16_t> list;   /* the current list's indices */
};

struct CarPlayManeuver {
    uint16_t fields = 0;
    uint16_t index = 0;
    uint8_t type = 0;             /* iAP2 ManeuverType */
    uint8_t side = 0;             /* drivingSide: 0 traffic keeps right, 1 left */
    uint8_t junction = 0;         /* junctionType: 0 intersection, 1 roundabout */
    int16_t exit_angle = 0;       /* degrees from straight ahead, the right positive */
    uint32_t distance = 0;
    uint8_t units = 0;
    std::string distance_text, road, description;
    std::vector<int16_t> angles;
};

struct SomeipCall {
    uint16_t method = 0;
    uint8_t version = 0;
    std::vector<uint8_t> payload;
};

/* A raw lane guidance: each block its address and bytes. */
struct LaneDump {
    std::vector<std::pair<uint64_t, std::vector<uint8_t>>> blocks;
};

/* One datagram; false (and the kind 0) for one that is not a version 1
 * datagram of a known kind laid out whole. */
bool decode_hook(const uint8_t *p, size_t n, int *kind, CarPlayUpdate *u, CarPlayManeuver *m, SomeipCall *c,
                 LaneDump *l = nullptr);

/* A raw lane guidance as log lines: "lanes raw #k: n blocks", then each
 * block's address and length and its bytes in hex, kLaneLogBytes a line. */
const size_t kLaneLogBytes = 128;
std::vector<std::string> lane_dump_lines(const LaneDump &d, unsigned k);

/* Candidate SDK layout recovered from real lane dumps: diagnostic only
 * until the current lane group selector has been verified on the MGU. */
bool decode_lane_candidate(const LaneDump &d, uint16_t *index, std::vector<Lane> *lanes);
std::string lane_cursor_probe(const LaneDump &d);

/* CarPlay's manoeuvre as the card draws it, the way carplay converts it for
 * BMW's navigation; Maneuver::Other where the card has no arrow for it. */
Maneuver carplay_maneuver(const CarPlayManeuver &m);
/* A distance as the card shows it: "300 m", "1.5 km"; "" for a blank one. */
std::string carplay_distance(const std::string &text, uint8_t units);

/* What the hooks said, each phone's on its own. */
class PhoneGuidance {
public:
    enum Source { CarPlay = 0, AndroidAuto = 1 };

    enum class Phase { Idle, Calculating, Acquiring, Active, Quiet, Rerouting, Arrival, Unavailable, Fallback };
    struct Session {
        int route = -1;
        Phase phase = Phase::Idle;
        int64_t session_at = -1, turn_at = -1, unresolved_at = -1;
        bool session = false, turn = false;
        bool silent() const {
            return phase == Phase::Calculating || phase == Phase::Acquiring ||
                   phase == Phase::Quiet || phase == Phase::Rerouting;
        }
        bool eligible(bool transport, bool supported) const {
            return transport && session && (silent() || (phase == Phase::Active && turn && supported));
        }
    };
    Session carplay(int provider, int64_t now) const;
    void provider_changed(int previous, int current) {
        if (previous == 1 && current != 1) gone(CarPlay);
    }

    /* A datagram from the process pid at now (ms); false if it was not one. */
    bool on_datagram(const uint8_t *p, size_t n, int pid, int64_t now);
    /* The process that sent a source's last datagram is gone: it says
     * nothing from now on. */
    void gone(Source s)
    {
        src_[s] = State();
        if (s == CarPlay) {
            update_ = CarPlayUpdate();
            maneuvers_.clear();
        }
    }

    /* Whether a source speaks for the card: its process sent a datagram
     * and said a route is set (CarPlay's routeGuidanceState neither no
     * route nor arrived; Android Auto: a list of events since its
     * guidance state was last inactive). */
    bool active(Source s) const { return src_[s].pid > 0 && src_[s].guiding; }
    // A fresh, explicit empty list is distinct from an unresolved index,
    // an unknown event, arrival, rerouting or merely a live process.
    bool fresh(int provider, int64_t now) const
    {
        const int source = pick(provider);
        return source >= 0 && (source != CarPlay || update_.state == 1) && src_[source].at >= 0 &&
               now >= src_[source].at && now - src_[source].at <= kGuidanceHoldMs;
    }
    bool quiet(int provider, int64_t now) const
    {
        const int source = pick(provider);
        return source >= 0 && src_[source].empty_at >= 0 && now >= src_[source].empty_at &&
               now - src_[source].empty_at <= kGuidanceHoldMs && src_[source].list.empty();
    }
    int pid(Source s) const { return src_[s].pid; }
    /* The source whose manoeuvre the card shows for guidingProvider
     * provider: 1 CarPlay's, 2 Android Auto's, each only while it is
     * active. -1: none (any other provider, or not known), the card falls
     * back to the navigation's route box. */
    int pick(int provider) const;
    /* A source's manoeuvres, the next first (none while it guides nowhere). */
    const std::vector<Maneuver> &list(Source s) const { return src_[s].list; }
    /* What to log since the last call: CarPlay's raw lane guidance, each
     * one not seen before, kMaxLaneLogs a carplay process. */
    static const unsigned kMaxLaneLogs = 8;
    std::vector<std::string> take_logs()
    {
        std::vector<std::string> l;
        l.swap(logs_);
        return l;
    }

private:
    struct State {
        int pid = 0;
        bool guiding = false;
        int64_t session_at = -1;
        int64_t at = -1;
        int64_t empty_at = -1, unresolved_at = -1;
        std::vector<Maneuver> list;
    };
    void rebuild_carplay();

    State src_[2];
    std::vector<std::string> logs_;
    std::vector<size_t> lane_seen_;   /* the raw lane guidances logged, hashed */
    unsigned lane_dumps_ = 0;         /* this carplay's, logged or not */
    std::vector<std::string> lane_candidates_;
    std::string last_lane_probe_;
    unsigned lane_probes_ = 0;
    int lane_pid_ = 0;                /* the carplay they came from */
    CarPlayUpdate update_;
    std::map<uint16_t, CarPlayManeuver> maneuvers_;
};

}  // namespace woc

#endif
