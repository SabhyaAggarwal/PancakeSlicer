#ifndef slic3r_WallContinuity_hpp_
#define slic3r_WallContinuity_hpp_

#include "../Point.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <vector>

namespace Slic3r {

struct LayerWalls
{
    static constexpr float unlimited = std::numeric_limits<float>::infinity();

    std::vector<size_t>  starts;
    std::vector<float>   limits;
    std::vector<Vec2f>   points;
    std::vector<int32_t> below;
    std::vector<int32_t> above;

    int add_wall()
    {
        starts.emplace_back(points.size());
        limits.emplace_back(unlimited);
        return int(starts.size()) - 1;
    }

    void add_line(const Vec2f &from, const Vec2f &to, float length)
    {
        const int steps = std::max(1, int(std::ceil(length)));
        for (int i = 0; i < steps; ++i)
            points.emplace_back(from + (to - from) * ((i + 0.5f) / steps));
    }

    void add_arc(const Vec2f &from, const Vec2f &center, float length, bool ccw)
    {
        const Vec2f arm   = from - center;
        const float angle = (ccw ? 1.f : -1.f) * length / std::max(arm.norm(), 1e-4f);
        const int   steps = std::max(1, int(std::ceil(length)));
        for (int i = 0; i < steps; ++i)
            points.emplace_back(center + Eigen::Rotation2Df(angle * (i + 0.5f) / steps) * arm);
    }

    static void stack(LayerWalls &lower, LayerWalls &upper)
    {
        lower.above = lower.touching(upper);
        upper.below = upper.touching(lower);
        lower.points.clear();
        lower.points.shrink_to_fit();
    }

    bool follow(const std::vector<int32_t> &touching, const LayerWalls &other, float ratio)
    {
        bool               changed = false;
        std::vector<float> near_limits;
        for (size_t wall = 0; wall < starts.size(); ++wall) {
            const size_t begin = starts[wall];
            const size_t end   = wall + 1 < starts.size() ? starts[wall + 1] : touching.size();
            if (begin >= end)
                continue;
            near_limits.clear();
            for (size_t i = begin; i < end; ++i)
                near_limits.emplace_back(touching[i] < 0 ? unlimited : other.limits[touching[i]]);
            const auto middle = near_limits.begin() + (near_limits.size() - 1) / 2;
            std::nth_element(near_limits.begin(), middle, near_limits.end());
            if (*middle * ratio < limits[wall]) {
                limits[wall] = *middle * ratio;
                changed      = true;
            }
        }
        return changed;
    }

private:
    std::vector<int32_t> touching(const LayerWalls &other) const
    {
        static constexpr float    reach = 0.6f;
        static constexpr uint64_t empty = uint64_t(1) << 63;

        size_t size = 16;
        while (size < 2 * other.points.size())
            size *= 2;
        std::vector<uint64_t> keys(size, empty);
        std::vector<uint32_t> found(size);
        const auto cell = [](float v) { return int(std::floor(v / reach)); };
        const auto slot = [&keys, size](int x, int y) {
            const uint64_t key = (uint64_t(uint32_t(x)) << 32) | uint32_t(y);
            size_t         i   = size_t((key * 0x9E3779B97F4A7C15ull) >> 32) & (size - 1);
            while (keys[i] != empty && keys[i] != key)
                i = (i + 1) & (size - 1);
            return std::make_pair(i, key);
        };
        std::vector<int32_t> next(other.points.size(), -1);
        for (size_t p = 0; p < other.points.size(); ++p) {
            const auto [i, key] = slot(cell(other.points[p].x()), cell(other.points[p].y()));
            if (keys[i] == key)
                next[p] = int32_t(found[i]);
            keys[i]  = key;
            found[i] = uint32_t(p);
        }

        std::vector<int32_t> out(points.size(), -1);
        for (size_t p = 0; p < points.size(); ++p) {
            const Vec2f &point   = points[p];
            const int    x       = cell(point.x()), y = cell(point.y());
            float        nearest = reach * reach;
            int32_t      hit     = -1;
            for (int dx = -1; dx <= 1; ++dx)
                for (int dy = -1; dy <= 1; ++dy)
                    if (const size_t i = slot(x + dx, y + dy).first; keys[i] != empty)
                        for (int32_t q = int32_t(found[i]); q >= 0; q = next[q])
                            if (const float d = (other.points[q] - point).squaredNorm(); d < nearest) {
                                nearest = d;
                                hit     = q;
                            }
            if (hit >= 0)
                out[p] = int32_t(std::upper_bound(other.starts.begin(), other.starts.end(), size_t(hit)) - other.starts.begin()) - 1;
        }
        return out;
    }
};

}

#endif
