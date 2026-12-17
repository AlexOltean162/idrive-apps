// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef WOC_HUD_MAP_RECT_H
#define WOC_HUD_MAP_RECT_H

#include <algorithm>
#include "map_geometry.h"

namespace woc {

/* The G-Series HUD's upper-right area, above the readouts and clear of
 * the factory speed column: from x 352 (the column ends at 350) to the
 * visible right edge, 152 high, which leaves the road name and lanes room
 * above the readouts' row (y 329). The 1088x480 map fits it 336x148.
 * Shared with the application's split layout (hud_guidance.js SPLIT). */
constexpr uint32_t kGSeriesHudWidth = 800, kGSeriesHudHeight = 480;
constexpr uint32_t kHudCornerRight = 688, kHudCornerTop = 100;
constexpr uint32_t kHudCornerWidth = 336, kHudCornerHeight = 152;

inline crk::QuadRect hud_split_quad(uint32_t video_w, uint32_t video_h, unsigned pct,
                                   int offset_x, int offset_y, bool scale_down,
                                   int *placed_x, int *placed_y)
{
    // A saved wide map or offset must never cross the split viewport.
    // Preserve the source aspect ratio, fit (rather than stretch), then
    // align the texture before calculating the position.
    uint64_t w = pct ? (uint64_t)kGSeriesHudWidth * pct / 100 : kHudCornerWidth;
    w = std::min<uint64_t>(w, kHudCornerWidth);
    uint64_t h = (w * video_h + video_w / 2) / video_w;
    if (h > kHudCornerHeight) {
        h = kHudCornerHeight;
        w = std::max<uint64_t>(1, (h * video_w + video_h / 2) / video_h);
    }
    h = std::max<uint64_t>(1, h);
    if (scale_down && w >= 64 && h >= 32 && w <= video_w && h <= video_h) {
        w &= ~uint64_t(3);
        h &= ~uint64_t(3);
    }
    const long cx = kHudCornerRight - w, cy = kHudCornerTop;
    const long left = kHudCornerRight - kHudCornerWidth, bottom = kHudCornerTop + kHudCornerHeight;
    const long x = std::max(left, std::min(cx + offset_x, (long)(kHudCornerRight - w)));
    const long y = std::max(cy, std::min(cy + offset_y, bottom - (long)h));
    *placed_x = (int)(x - cx);
    *placed_y = (int)(y - cy);
    return crk::QuadRect{(uint32_t)x, (uint32_t)y, (uint32_t)w, (uint32_t)h};
}

}  // namespace woc

#endif
