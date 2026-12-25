#pragma once

#include "Polygon.hpp"

#include <vector>

namespace Slic3r {

class Layer;
class LayerTools;
class Print;
class PrintObject;
class SupportLayer;
class ToolOrdering;

unsigned int own_filament(const PrintObject &object, const Layer *layer, const SupportLayer *support_layer);
bool         colour_bands_enabled(const Print &print);
void         keep_loaded_filament_first(std::vector<LayerTools> &layers);
bool         gather_colour_bands(const Print &print, ToolOrdering &ordering, const Polygon &tower);

} // namespace Slic3r
