// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 mlurker@gmail.com
#include "map_rect.h"
#include "hud_map_rect.h"

#include <stdio.h>

using namespace woc;

static int failures = 0;

static void expect(bool ok, const char *what)
{
    if (!ok) {
        fprintf(stderr, "FAIL: %s\n", what);
        failures++;
    }
}

int main()
{
    MapRect r;
    const char *e = parse_map_rect("", &r);
    expect(!e && !r.set(), "empty is the map area");
    e = parse_map_rect("0,0,1088,480", &r);
    expect(!e && r.set() && r.w == 1088 && r.h == 480, "the whole slot");
    expect(r.fits(1088, 480) && !r.fits(1087, 480), "fits its target only");
    e = parse_map_rect("40,20,900,338", &r);
    expect(!e && r.x == 40 && r.y == 20 && r.fits(1088, 480), "a smaller rect");
    e = parse_map_rect("200,0,900,480", &r);
    expect(!e && !r.fits(1088, 480), "parsed, but outside the slot");
    e = parse_map_rect("5000,0,900,480", &r);
    expect(!e && !r.fits(1920, 720), "an origin past any target parses and never fits");
    e = parse_map_rect("1,2,3", &r);
    expect(e && !r.set(), "three numbers");
    expect(parse_map_rect("0,0,1088,480x", &r) != nullptr, "trailing text");
    expect(parse_map_rect("0,0,8,8", &r) != nullptr, "too small");
    expect(parse_map_rect("0,0,5000,480", &r) != nullptr, "too large");

    e = parse_map_rect("0,0,8,8", &r);
    expect(e && !r.set(), "a bad map_rect is the map area, with a reason");

    /* host_crop: the part of the frame a host's src shows, and where it
     * lands in the host's rect */
    MapRect c, p;
    const MapRect slot{0, 0, 1088, 480}, at{700, 160, 560, 400};
    expect(host_crop(slot, 1088, 480, MapRect{264, 40, 560, 400}, at, &c, &p) && c.x == 264 && c.y == 40 &&
               c.w == 560 && c.h == 400 && p.x == 700 && p.y == 160 && p.w == 560 && p.h == 400,
           "host: the frame filling its target, a part of it 1:1, filling the rect");
    expect(host_crop(slot, 1088, 480, MapRect{1000, 400, 400, 400}, MapRect{0, 0, 400, 400}, &c, &p) && c.x == 1000 &&
               c.y == 400 && c.w == 88 && c.h == 80 && p.x == 0 && p.y == 0 && p.w == 88 && p.h == 80,
           "host: cut at the map's edge, only that much of the rect");
    expect(host_crop(slot, 1088, 480, MapRect{263, 41, 561, 399}, at, &c, &p) && c.x == 262 && c.y == 40 &&
               c.w == 562 && c.h == 400 && p.x == 700 && p.y == 160 && p.w == 560 && p.h == 400,
           "host: grown to even edges, held inside the rect");
    expect(host_crop(MapRect{416, 120, 1088, 480}, 1088, 480, MapRect{0, 0, 1920, 720}, MapRect{100, 50, 960, 360}, &c,
                     &p) &&
               c.x == 0 && c.y == 0 && c.w == 1088 && c.h == 480 && p.x == 308 && p.y == 110 && p.w == 544 && p.h == 240,
           "host: the whole panel into a half-size rect: the centred map whole, as the centred 544x240 at 208,60");
    expect(host_crop(MapRect{0, 0, 544, 240}, 1088, 480, MapRect{100, 50, 100, 50}, at, &c, &p) && c.x == 200 &&
               c.y == 100 && c.w == 200 && c.h == 100 && p.x == 700 && p.y == 160 && p.w == 560 && p.h == 400,
           "host: a map drawn at half size, the frame's part twice as large");
    expect(!host_crop(slot, 1088, 480, MapRect{1088, 0, 100, 100}, at, &c, &p) &&
               !host_crop(MapRect{}, 1088, 480, slot, at, &c, &p),
           "host: missing the map");

    // Pure geometry regression: even extreme saved settings cannot put
    // video on the left, above the visible area or on the readout row.
    int px, py;
    auto q = hud_split_quad(1088, 480, 85, 0, 0, true, &px, &py);
    expect(q.x == 400 && q.y == 100 && q.w == 288 && q.h == 124, "wide saved setting fits right viewport");
    q = hud_split_quad(1088, 480, 20, -100, 30, true, &px, &py);
    expect(q.x == 428 && q.y == 130 && q.w == 160 && q.h == 68 && px == -100 && py == 30,
           "smaller map can still move in the viewport");
    for (unsigned pct : {0u, 20u, 30u, 40u, 85u, 100u})
        for (auto size : {crk::QuadRect{0,0,1088,480}, crk::QuadRect{0,0,1088,720}, crk::QuadRect{0,0,320,480}})
            for (int x : {-800, 0, 800})
                for (int y : {-800, 0, 800})
                    for (bool scale : {false, true}) {
                        q = hud_split_quad(size.w, size.h, pct, x, y, scale, &px, &py);
                        expect(q.x >= 400 && q.y >= 100 && q.w > 0 && q.h > 0 &&
                               q.x + q.w <= 688 && q.y + q.h <= 228, "all map quads fit");
                    }

    if (failures)
        return 1;
    printf("map_rect_test: ok\n");
    return 0;
}
