// SPDX-License-Identifier: GPL-3.0-or-later
/* The turn card: the next manoeuvre (an arrow, the distance to it and the
 * road it leads to) as a small RGBA picture drawn over the cluster map
 * (MapFeed::set_card), below the phone's own UI or over the top of it, as
 * turn_card_setting.h says.
 *
 * The card is kTurnCardW x kTurnCardH, straight alpha: a dark rounded plate,
 * the arrow in its left square, the distance on the first line and the road
 * on the second. With an arrival time, a segment of its own at the right,
 * after a thin grey divider: the time in the distance's bold over the time
 * left in grey; the text left of it ends before the divider. Below the
 * arrow it is compact, kTurnCardCompactH high: the arrow smaller and the
 * distance and road side by side on one line, the segment at its end (the
 * time left after the time only where some of the road still fits). The
 * arrows are drawn as BMW's own are: a heavy white way to go, the roads not
 * taken grey, a right-hand kind the mirror of its left-hand one. The text
 * is antialiased Roboto (card_font.h), accents and all; a line that does
 * not fit ends in an ellipsis. */
#ifndef WOC_TURN_CARD_H
#define WOC_TURN_CARD_H

#include <stdint.h>
#include <string>
#include <vector>

namespace woc {

const unsigned kTurnCardW = 360, kTurnCardH = 56, kTurnCardCompactH = 34;
/* Where the card goes in the 1088x480 map, by its top-left corner: centred
 * on the part the cluster shows in full (x 306-782). On photos of a car's
 * cluster (iDrive 7, Google Maps over CarPlay, 2026-11-21) the map shows
 * from its top row down to about y 453 in the middle, the phone's position
 * arrow's circle spans about y 336-386 and the street name the phone writes
 * under it about y 389-415. Bottom is the compact card, between that name
 * and where the cluster's frame ends the map: a two-line card there (at
 * 392) covered the name, and at 344 the arrow. Top is near the map's top
 * edge: at the top of the phone's safe area (y 72) some 70 rows of map
 * showed above the card. */
const int kTurnCardX = 364, kTurnCardBottomY = 418, kTurnCardTopY = 16;

/* A lane at the manoeuvre, left to right, as iAP2's LaneGuidanceInformation
 * gives it: how good it is for the route, the ways its arrows point
 * (degrees clockwise from straight on) and the one of them the route takes
 * (kNoLaneAngle: none). */
const int kNoLaneAngle = 1000;
const size_t kMaxLanes = 12, kMaxLaneAngles = 4;
struct Lane {
    enum Status { NotGood = 0, Good = 1, Preferred = 2 };
    int status = NotGood;
    std::vector<int> angles;
    int highlight = kNoLaneAngle;
    bool operator==(const Lane &o) const { return status == o.status && angles == o.angles && highlight == o.highlight; }
};

struct Maneuver {
    enum Kind {
        None,   /* no manoeuvre: no card */
        Straight,
        SlightLeft,
        Left,
        SharpLeft,
        SlightRight,
        Right,
        SharpRight,
        UTurn,        /* back over the left, as where traffic keeps right */
        UTurnRight,   /* back over the right, as where traffic keeps left */
        KeepLeft,     /* a fork's left branch, the right one grey */
        KeepRight,
        ExitLeft,     /* off a motorway to the left, the motorway grey */
        ExitRight,
        Roundabout,   /* the ring, and its exit at exit_deg */
        Arrive,       /* the destination: a flag */
        ArriveLeft,   /* the destination on the left of the road */
        ArriveRight,
        Other,  /* a manoeuvre whose arrow is not known (route_box.h): a plain mark */
        OnRamp, HighwayChange, FerryEnter, FerryExit, FerryChange,
    };
    Kind kind = None;
    /* Roundabout: where its exit leads, in degrees clockwise from straight
     * ahead (-90 left, 0 straight on, 90 right, 180 back), driven round
     * anticlockwise as where traffic keeps right, or clockwise where it
     * keeps left (the UK, Ireland, ...): then drawn as the mirror of the
     * right-hand one, whose exit is at -exit_deg */
    int exit_deg = 0;
    bool clockwise = false;
    std::string distance;   /* as shown: "200 m" */
    std::string road;       /* the road after the manoeuvre, or its description */
    std::string arrival;    /* the arrival time at the destination, "HH:MM"; "" none */
    std::string remaining;  /* the time left to it, "12 min", "1 h 05"; only with arrival */
    /* For the HUD's own guidance (the app's HUD readouts), from the phone
     * where it says them (CarPlay): the way out of the junction in degrees
     * clockwise from straight ahead (angle_known), every other road at it
     * the same way, and the manoeuvre after this one with its distance
     * from this one (then None: none known). */
    bool angle_known = false;
    int angle = 0;
    std::vector<int> roads;
    Kind then = None;
    int then_exit_deg = 0;
    bool then_clockwise = false;
    std::string then_distance;
    std::vector<Lane> lanes;   /* the lanes at it, left to right; none: not known */

    bool operator==(const Maneuver &o) const
    {
        return kind == o.kind && exit_deg == o.exit_deg && clockwise == o.clockwise && distance == o.distance && road == o.road &&
               arrival == o.arrival && remaining == o.remaining && angle_known == o.angle_known && angle == o.angle &&
               roads == o.roads && lanes == o.lanes && then == o.then && then_exit_deg == o.then_exit_deg && then_clockwise == o.then_clockwise && then_distance == o.then_distance;
    }
    bool operator!=(const Maneuver &o) const { return !(*this == o); }
};

/* The kind by its name on the control socket ("straight", "slight_left",
 * "left", "sharp_left", "slight_right", "right", "sharp_right", "uturn",
 * "uturn_right", "keep_left", "keep_right", "exit_left", "exit_right",
 * "roundabout", "arrive", "arrive_left", "arrive_right", "other", "none");
 * false for another name. */
bool maneuver_kind(const std::string &name, Maneuver::Kind *out);
/* Lanes written "2:0,45@45;1:0;0:-90" (each its status, its angles and
 * after @ the one taken), as the app's example sends them; false, and
 * none, for any other text or more than kMaxLanes, kMaxLaneAngles each,
 * angles -180..180. "" is no lanes. */
bool parse_lanes(const std::string &text, std::vector<Lane> *out);
/* And the name of a kind, as maneuver_kind takes it. */
const char *maneuver_name(Maneuver::Kind kind);

/* The card for m as kTurnCardW * kTurnCardH * 4 bytes of RGBA; compact,
 * kTurnCardW * kTurnCardCompactH, all on one line. */
void render_turn_card(const Maneuver &m, std::vector<uint8_t> *rgba, bool compact = false);

}  // namespace woc

#endif
