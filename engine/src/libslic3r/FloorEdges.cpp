#include "FloorEdges.hpp"

#include "ClipperUtils.hpp"
#include "ExPolygon.hpp"
#include "Flow.hpp"
#include "Layer.hpp"
#include "Print.hpp"
#include "PrintConfig.hpp"
#include "Surface.hpp"
#include "VaseSlopes.hpp"
#include "libslic3r.h"

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>

#include <algorithm>
#include <vector>

namespace Slic3r {

void seal_floor_edges(PrintObject &object)
{
    bool enabled = false;
    for (size_t region_id = 0; region_id < object.num_printing_regions(); ++region_id)
        enabled |= object.printing_region(region_id).config().seal_floor_edges.value;
    if (!enabled)
        return;
    const auto   layers = object.layers();
    const size_t count  = layers.size();
    const bool   vase   = object.print()->config().spiral_mode.value;
    std::vector<ExPolygons> tops(count), bottoms(count);
    tbb::parallel_for(tbb::blocked_range<size_t>(0, count), [&](const tbb::blocked_range<size_t> &range) {
        for (size_t k = range.begin(); k < range.end(); ++k) {
            const float line = float(layers[k]->regions().front()->flow(frPerimeter).scaled_width());
            if (k + 1 < count)
                tops[k] = opening_ex(diff_ex(layers[k]->lslices, layers[k + 1]->lslices), 2.f * line);
            bottoms[k] = k == 0 ? layers[k]->lslices : opening_ex(diff_ex(layers[k]->lslices, layers[k - 1]->lslices), 2.f * line);
        }
    });
    for (size_t region_id = 0; region_id < object.num_printing_regions(); ++region_id) {
        const PrintRegionConfig &config = object.printing_region(region_id).config();
        const int                loops  = config.wall_loops.value;
        if (!config.seal_floor_edges.value || loops < 1)
            continue;
        tbb::parallel_for(tbb::blocked_range<size_t>(0, count), [&](const tbb::blocked_range<size_t> &range) {
            for (size_t k = range.begin(); k < range.end(); ++k) {
                if (!vase && meets_curved_top(*layers[k]))
                    continue;
                LayerRegion &region = *layers[k]->get_region(int(region_id));
                const float  walls  = float(loops) * float(region.flow(frPerimeter).scaled_spacing());
                for (Surface &surface : region.slices.surfaces) {
                    const double inside = 0.5 * area(offset_ex(surface.expolygon, -walls));
                    if (inside <= 0.)
                        continue;
                    int below = -1;
                    if (vase) {
                        if (int(k) < config.bottom_shell_layers.value)
                            below = config.bottom_shell_layers.value - 1 - int(k);
                    } else {
                        const int top = config.top_shell_layers.value, bottom = config.bottom_shell_layers.value;
                        int       above = -1, under = -1;
                        for (int j = 0; j < bottom && j <= int(k) && under < 0; ++j)
                            if (area(intersection_ex({ surface.expolygon }, bottoms[k - j])) > inside)
                                under = j;
                        const int reach = under < 0 ? top : top + bottom - under;
                        for (int j = 0; j < reach && k + j < count && above < 0; ++j)
                            if (area(intersection_ex({ surface.expolygon }, tops[k + j])) > inside)
                                above = j;
                        below = above >= 0 ? above : under;
                    }
                    if (below < 0)
                        continue;
                    if (vase || loops == 1)
                        surface.extra_perimeters = (unsigned short) (below % 2);
                    else
                        surface.extra_perimeters = (unsigned short) (short) (below % 2 - 1);
                }
            }
        });
    }
}

} // namespace Slic3r
