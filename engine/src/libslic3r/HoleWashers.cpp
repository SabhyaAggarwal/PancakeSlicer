#include "HoleWashers.hpp"

#include "ClipperUtils.hpp"
#include "ExPolygon.hpp"
#include "Flow.hpp"
#include "Layer.hpp"
#include "Print.hpp"
#include "PrintConfig.hpp"
#include "Surface.hpp"
#include "libslic3r.h"

#include <algorithm>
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

void print_solid(LayerRegion &layerm, const ExPolygons &solid, bool join)
{
    Surfaces  surfaces, added;
    Surfaces &into = join ? added : surfaces;
    for (Surface &surface : layerm.fill_surfaces.surfaces) {
        if (surface.surface_type != stInternal) {
            surfaces.emplace_back(std::move(surface));
            continue;
        }
        for (ExPolygon &rest : diff_ex(ExPolygons{ surface.expolygon }, solid))
            surfaces.emplace_back(surface, std::move(rest));
        for (ExPolygon &ring : intersection_ex(ExPolygons{ surface.expolygon }, solid)) {
            into.emplace_back(surface, std::move(ring));
            into.back().surface_type = stInternalSolid;
        }
    }
    if (join && !added.empty()) {
        const Surface    like = added.front();
        ExPolygons       joined = to_expolygons(added);
        const ExPolygons around = offset_ex(joined, float(scale_(0.05)));
        surfaces.erase(std::remove_if(surfaces.begin(), surfaces.end(), [&](const Surface &surface) {
            if (surface.surface_type != stInternalSolid || surface.bridge_angle >= 0. || surface.thickness_layers != like.thickness_layers ||
                intersection_ex(ExPolygons{ surface.expolygon }, around).empty())
                return false;
            joined.emplace_back(surface.expolygon);
            return true;
        }), surfaces.end());
        added.clear();
        for (ExPolygon &part : union_safety_offset_ex(joined))
            added.emplace_back(like, std::move(part));
    }
    append(surfaces, std::move(added));
    layerm.fill_surfaces.surfaces = std::move(surfaces);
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
            print_solid(*layerm, solid);
        }
    }
}

} // namespace Slic3r
