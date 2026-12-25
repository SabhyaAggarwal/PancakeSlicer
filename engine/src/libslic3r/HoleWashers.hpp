#pragma once

#include "ExPolygon.hpp"

namespace Slic3r {

class Layer;
class LayerRegion;
class PrintObject;

Polygons washers_around_holes(const Layer &layer);
void     print_solid(LayerRegion &layerm, const ExPolygons &solid);
void     reinforce_holes(PrintObject &object);

} // namespace Slic3r
