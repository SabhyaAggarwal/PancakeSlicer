#include "ColourBands.hpp"

#include "ClipperUtils.hpp"
#include "CustomGCode.hpp"
#include "ExPolygon.hpp"
#include "ExtrusionEntityCollection.hpp"
#include "FilamentMixer.hpp"
#include "GCode/ToolOrdering.hpp"
#include "Geometry/ConvexHull.hpp"
#include "Layer.hpp"
#include "Line.hpp"
#include "Model.hpp"
#include "Nonplanar/HeadEnvelope.hpp"
#include "Print.hpp"
#include "PrintConfig.hpp"
#include "libslic3r.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>
#include <set>
#include <utility>
#include <vector>

namespace Slic3r {

static constexpr unsigned int no_filament = 0, many_filaments = (unsigned int)(-1);

unsigned int own_filament(const PrintObject &object, const Layer *layer, const SupportLayer *support_layer)
{
    std::set<unsigned int> used;
    if (layer != nullptr)
        for (const LayerRegion *layerm : layer->regions()) {
            const PrintRegionConfig &config = layerm->region().config();
            if (!layerm->perimeters.entities.empty())
                used.insert({ (unsigned int)(config.outer_wall_filament_id.value), (unsigned int)(config.inner_wall_filament_id.value) });
            for (const ExtrusionEntity *fill : layerm->fills.entities)
                used.insert(LayerTools(0.).extruder(*static_cast<const ExtrusionEntityCollection *>(fill), layerm->region()) + 1);
        }
    if (support_layer != nullptr)
        for (const ExtrusionEntity *path : support_layer->support_fills.entities)
            used.insert((unsigned int)(path->role() == erSupportMaterialInterface ? object.config().support_interface_filament.value :
                                                                                    object.config().support_filament.value));
    used.erase(no_filament);
    return used.empty() ? no_filament : used.size() == 1 ? *used.begin() : many_filaments;
}

bool colour_bands_enabled(const Print &print)
{
    const PrintConfig &config = print.config();
    return config.fewer_filament_changes && config.print_sequence == PrintSequence::ByLayer && config.nozzle_diameter.size() == 1 &&
           !config.belt_printer && !config.spiral_mode && !config.enable_wrapping_detection && !config.wipe_tower_no_sparse_layers &&
           !config.wipe_tower_sparse_layers_combination && config.wipe_tower_filament == 0 && config.timelapse_type != TimelapseType::tlSmooth &&
           config.toolchange_ordering == ToolChangeOrderingType::Default && config.other_layers_print_sequence_nums == 0 &&
           !has_any_mixed_filament(config.filament_is_mixed.values) && print.calib_mode() == CalibMode::Calib_None &&
           !(config.skirt_loops > 0 && config.skirt_height > 1) && !print.has_infinite_skirt() &&
           print.model().get_curr_plate_custom_gcodes().gcodes.empty() &&
           std::none_of(print.objects().begin(), print.objects().end(), [](const PrintObject *object) {
               return object->config().flush_into_objects.value || object->config().pause_for_inserts.value;
           });
}

static double gap_between(const Polygon &a, const Polygon &b)
{
    if (a.points.size() < 3 || b.points.size() < 3 || a.contains(b.points.front()) || b.contains(a.points.front()))
        return 0.;
    double gap = std::numeric_limits<double>::max();
    for (const auto &[from, to] : { std::pair(&a, &b), std::pair(&b, &a) })
        for (const Line &line : to->lines())
            for (const Point &point : from->points)
                gap = std::min(gap, line.distance_to(point));
    return unscale<double>(gap);
}

static double clear_height(const Nonplanar::HeadEnvelope &head, double gap)
{
    double height = std::numeric_limits<double>::max();
    for (const Nonplanar::HeadBox &box : head.boxes) {
        const double reach = std::hypot(std::max(std::abs(box.min.x()), std::abs(box.max.x())), std::max(std::abs(box.min.y()), std::abs(box.max.y())));
        if (box.infinite_x || box.infinite_y || reach + head.lateral_margin > gap)
            height = std::min(height, box.min.z());
    }
    return height - head.margin;
}

static Polygon outline(const PrintObject &object)
{
    Points points, support;
    for (const Layer *layer : object.layers())
        for (const ExPolygon &island : layer->lslices)
            append(points, island.contour.points);
    for (const SupportLayer *layer : object.support_layers())
        layer->support_fills.collect_points(support);
    if (support.size() > 2)
        for (const Polygon &edge : offset(Geometry::convex_hull(std::move(support)), float(scale_(0.3))))
            append(points, edge.points);
    return Geometry::convex_hull(std::move(points));
}

void keep_loaded_filament_first(std::vector<LayerTools> &layers)
{
    for (size_t i = 1; i < layers.size(); ++i) {
        std::vector<unsigned int> &filaments = layers[i].extruders;
        if (layers[i - 1].extruders.empty())
            continue;
        const auto loaded = std::find(filaments.begin(), filaments.end(), layers[i - 1].extruders.back());
        if (loaded != filaments.end())
            std::rotate(filaments.begin(), loaded, loaded + 1);
    }
}

bool gather_colour_bands(const Print &print, ToolOrdering &ordering, const Polygon &tower)
{
    std::vector<LayerTools> &layers = ordering.layer_tools();
    if (!colour_bands_enabled(print) || ordering.all_extruders().size() < 2 || layers.size() < 3)
        return false;

    const Nonplanar::HeadEnvelope head  = Nonplanar::resolve_full_head_envelope(print.config());
    const size_t                  count = print.objects().size();
    std::vector<std::vector<Polygon>> outlines(count);
    for (size_t i = 0; i < count; ++i) {
        const Polygon own = outline(*print.objects()[i]);
        for (const PrintInstance &instance : print.objects()[i]->instances()) {
            outlines[i].emplace_back(own);
            outlines[i].back().translate(instance.shift);
        }
    }
    auto clear_between = [&head](const std::vector<Polygon> &a, const std::vector<Polygon> &b) {
        double gap = std::numeric_limits<double>::max();
        for (const Polygon &p : a)
            for (const Polygon &q : b)
                gap = std::min(gap, gap_between(p, q));
        return clear_height(head, gap);
    };
    std::vector<std::vector<double>> clear(count, std::vector<double>(count, 0.));
    std::vector<double>              clear_of_tower(count, std::numeric_limits<double>::max());
    for (size_t i = 0; i < count; ++i) {
        for (size_t j = 0; j < i; ++j)
            clear[i][j] = clear[j][i] = clear_between(outlines[i], outlines[j]);
        if (!tower.empty())
            clear_of_tower[i] = clear_between(outlines[i], { tower });
    }

    auto filaments_at = [&print, count](coordf_t z) {
        std::vector<unsigned int> filaments(count, no_filament);
        for (size_t i = 0; i < count; ++i) {
            const PrintObject  &object  = *print.objects()[i];
            const Layer        *layer   = object.get_layer_at_printz(z, EPSILON);
            const SupportLayer *support = object.get_support_layer_at_printz(z, EPSILON);
            filaments[i]                = own_filament(object, layer, support);
            if (filaments[i] == no_filament && support != nullptr && support->has_extrusions())
                filaments[i] = (unsigned int)(object.printing_region(0).config().outer_wall_filament_id.value);
        }
        return filaments;
    };

    bool gathered = false;
    for (size_t first = 1; first < layers.size();) {
        const std::vector<unsigned int> start = filaments_at(layers[first].print_z);
        const unsigned int              loaded = layers[first - 1].extruders.empty() ? no_filament : layers[first - 1].extruders.back() + 1;
        const auto lead_object = std::find(start.begin(), start.end(), loaded);
        const unsigned int lead = lead_object != start.end() && loaded != no_filament ? loaded :
            *std::max_element(start.begin(), start.end(), [](unsigned int a, unsigned int b) { return (a == many_filaments ? 0 : a) < (b == many_filaments ? 0 : b); });
        std::vector<unsigned int> filaments(count, no_filament);
        size_t                    last = first;
        for (size_t k = first; k < layers.size(); ++k) {
            const std::vector<unsigned int> now = filaments_at(layers[k].print_z);
            bool   fits   = std::find(now.begin(), now.end(), lead) != now.end();
            double height = std::numeric_limits<double>::max();
            for (size_t i = 0; i < count && fits; ++i)
                if (now[i] != no_filament) {
                    fits         = now[i] != many_filaments && (filaments[i] == no_filament || filaments[i] == now[i]);
                    filaments[i] = now[i];
                }
            for (size_t i = 0; i < count && fits; ++i)
                if (filaments[i] != no_filament) {
                    height = std::min(height, clear_of_tower[i]);
                    for (size_t j = 0; j < i; ++j)
                        if (filaments[j] != no_filament && filaments[j] != filaments[i])
                            height = std::min(height, clear[i][j]);
                }
            if (!fits || layers[k].print_z - layers[first].print_z > height)
                break;
            const std::set<unsigned int> here(now.begin(), now.end());
            if (std::all_of(filaments.begin(), filaments.end(), [&here](unsigned int filament) { return filament == no_filament || here.count(filament) > 0; }))
                last = k;
        }

        std::set<unsigned int> colours;
        for (size_t k = first; k <= last; ++k)
            for (unsigned int filament : filaments_at(layers[k].print_z))
                colours.insert(filament);
        colours.erase(no_filament);
        if (last == first || colours.size() < 2) {
            ++first;
            continue;
        }

        colours.erase(lead);
        unsigned int closing = *colours.rbegin();
        if (last + 1 < layers.size()) {
            const std::vector<unsigned int> next = filaments_at(layers[last + 1].print_z);
            for (unsigned int filament : colours)
                if (std::find(next.begin(), next.end(), filament) != next.end())
                    closing = filament;
        }
        colours.erase(closing);
        for (size_t k = first; k <= last; ++k) {
            LayerTools plain(layers[k].print_z);
            plain.has_object  = layers[k].has_object;
            plain.has_support = layers[k].has_support;
            plain.has_skirt   = layers[k].has_skirt;
            plain.extruders   = { lead - 1 };
            layers[k]         = std::move(plain);
        }
        for (unsigned int filament : colours)
            layers[last].extruders.emplace_back(filament - 1);
        layers[last].extruders.emplace_back(closing - 1);
        gathered = true;
        first    = last + 1;
    }
    return gathered;
}

} // namespace Slic3r
