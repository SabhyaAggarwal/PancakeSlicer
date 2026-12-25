#include "HoleWashers.hpp"

#include "ClipperUtils.hpp"
#include "ExPolygon.hpp"
#include "Flow.hpp"
#include "Layer.hpp"
#include "Print.hpp"
#include "PrintConfig.hpp"
#include "Surface.hpp"
#include "libslic3r.h"

#include <cmath>
#include <utility>

namespace Slic3r {

Polygons washers_around_holes(const Layer &layer)
{
    Polygons washers;
    for (const ExPolygon &island : layer.lslices)
        for (Polygon hole : island.holes) {
            hole.make_counter_clockwise();
            const double area   = hole.area() * SCALING_FACTOR * SCALING_FACTOR;
            const double edge   = unscale<double>(hole.length());
            const double across = 2. * std::sqrt(area / PI);
            const bool   round  = 4. * PI * area > 0.75 * edge * edge;
            if (round && across > 1.5 && across < 12.)
                append(washers, offset(hole, float(scale_(0.5 + 0.4 * across))));
        }
    return washers;
}

void reinforce_holes(PrintObject &object)
{
    const LayerPtrs &layers = object.layers();
    for (size_t region_id = 0; region_id < object.num_printing_regions(); ++region_id) {
        if (!object.printing_region(region_id).config().reinforce_holes.value)
            continue;
        for (size_t k = 1; k < layers.size(); ++k) {
            LayerRegion     *layerm = layers[k]->get_region(int(region_id));
            const ExPolygons sparse = to_expolygons(layerm->fill_surfaces.filter_by_type(stInternal));
            if (sparse.empty())
                continue;
            ExPolygons solid = intersection_ex(sparse, washers_around_holes(*layers[k]));
            if (solid.empty())
                continue;
            ExPolygons sparse_below;
            for (const LayerRegion *below : layers[k - 1]->regions())
                append(sparse_below, to_expolygons(below->fill_surfaces.filter_by_type(stInternal)));
            const float line = float(layerm->flow(frSolidInfill).scaled_spacing());
            solid = opening_ex(intersection_ex(solid, offset_ex(diff_ex(layers[k - 1]->lslices, sparse_below), 0.5f * line)), 0.25f * line);
            if (solid.empty())
                continue;
            Surfaces surfaces;
            for (Surface &surface : layerm->fill_surfaces.surfaces) {
                if (surface.surface_type != stInternal) {
                    surfaces.emplace_back(std::move(surface));
                    continue;
                }
                for (ExPolygon &rest : diff_ex(ExPolygons{ surface.expolygon }, solid))
                    surfaces.emplace_back(surface, std::move(rest));
                for (ExPolygon &ring : intersection_ex(ExPolygons{ surface.expolygon }, solid)) {
                    surfaces.emplace_back(surface, std::move(ring));
                    surfaces.back().surface_type = stInternalSolid;
                }
            }
            layerm->fill_surfaces.surfaces = std::move(surfaces);
        }
    }
}

} // namespace Slic3r
