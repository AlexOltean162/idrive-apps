// SPDX-License-Identifier: GPL-3.0-or-later
#include "turn_card_setting.h"

#include <fcntl.h>
#include <unistd.h>

#include <cstdlib>
#include <fstream>

#include "log.h"

namespace woc {

namespace {

const char kKey[] = "turn_card";

bool known(const std::string &value, TurnCardSetting::Mode *out)
{
    if (value == "off")
        *out = TurnCardSetting::Off;
    else if (value == "bottom")
        *out = TurnCardSetting::Bottom;
    else if (value == "top")
        *out = TurnCardSetting::Top;
    else
        return false;
    return true;
}

/* A mode's name as the mode; anything else counts as off, with a warning
 * naming where it came from. */
TurnCardSetting::Mode parse(const std::string &value, const std::string &from)
{
    TurnCardSetting::Mode m = TurnCardSetting::Off;
    if (!known(value, &m))
        log_warn("%s: %s must be off, bottom or top, not \"%s\": no turn card", from.c_str(), kKey, value.c_str());
    return m;
}

}  // namespace

TurnCardSetting::TurnCardSetting(const std::string &conf, const std::string &state_path) : path_(state_path)
{
    conf_mode_ = parse(conf, "settings");
    if (access(path_.c_str(), F_OK) != 0)
        return;
    saved_ = true;
    std::ifstream f(path_);
    if (!f) {
        log_warn("%s: cannot read it: no turn card", path_.c_str());
        saved_mode_ = Off;
        return;
    }
    std::string line, value = "(none)";
    const std::string prefix = std::string(kKey) + " = ";
    bool mode_line = false, place_line = false;
    auto number = [&](const std::string &key, long lo, long hi, long *out) {
        const std::string p = key + " = ";
        if (line.compare(0, p.size(), p) != 0)
            return;
        place_line = true;
        const std::string v = line.substr(p.size());
        char *end = nullptr;
        const long n = std::strtol(v.c_str(), &end, 10);
        if (v.empty() || *end || n < lo || n > hi)
            log_warn("%s: %s must be from %ld to %ld, not \"%s\": left out", path_.c_str(), key.c_str(), lo, hi, v.c_str());
        else
            *out = n;
    };
    long x = 0, y = 0, scale = 100;
    while (std::getline(f, line)) {
        if (line.compare(0, prefix.size(), prefix) == 0) {
            value = line.substr(prefix.size());
            mode_line = true;
        }
        number("turn_card_x", -kTurnCardMaxMove, kTurnCardMaxMove, &x);
        number("turn_card_y", -kTurnCardMaxMove, kTurnCardMaxMove, &y);
        number("turn_card_scale_pct", kTurnCardMinScale, kTurnCardMaxScale, &scale);
    }
    x_ = (int)x;
    y_ = (int)y;
    scale_ = (unsigned)scale;
    /* the place alone: the mode as if no choice were saved */
    if (!mode_line && place_line) {
        saved_ = false;
        return;
    }
    saved_mode_ = parse(value, path_);
}

const char *TurnCardSetting::name() const
{
    const Mode m = mode();
    return m == Bottom ? "bottom" : m == Top ? "top" : "off";
}

bool TurnCardSetting::set_android_auto(bool aa)
{
    const Mode was = mode();
    android_auto_ = aa;
    return mode() != was;
}

bool TurnCardSetting::set(const std::string &value)
{
    Mode m;
    if (!known(value, &m))
        return false;
    saved_ = true;
    saved_mode_ = m;
    save();
    return true;
}

bool TurnCardSetting::set_place(int x, int y, unsigned scale_pct)
{
    if (x < -kTurnCardMaxMove || x > kTurnCardMaxMove || y < -kTurnCardMaxMove || y > kTurnCardMaxMove ||
        scale_pct < kTurnCardMinScale || scale_pct > kTurnCardMaxScale)
        return false;
    x_ = x;
    y_ = y;
    scale_ = scale_pct;
    save();
    return true;
}

void TurnCardSetting::save()
{
    std::string text = saved_ ? std::string(kKey) + " = " + name() + "\n" : std::string();
    if (x_ || y_ || scale_ != 100)
        text += "turn_card_x = " + std::to_string(x_) + "\nturn_card_y = " + std::to_string(y_) +
                "\nturn_card_scale_pct = " + std::to_string(scale_) + "\n";
    /* nothing to keep: no file, which an empty one would not be (no mode: off) */
    if (text.empty()) {
        unlink(path_.c_str());
        return;
    }
    const std::string tmp = path_ + ".tmp";
    const int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    const bool whole = fd >= 0 && write(fd, text.data(), text.size()) == (ssize_t)text.size() && fsync(fd) == 0;
    if (fd >= 0)
        close(fd);
    if (!whole || rename(tmp.c_str(), path_.c_str()) != 0) {
        unlink(tmp.c_str());
        log_warn("turn card: cannot write %s; the choice (%s) lasts until the service stops", path_.c_str(), name());
    }
}

}  // namespace woc
