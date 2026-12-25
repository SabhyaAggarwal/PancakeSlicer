#pragma once

#include "Polygon.hpp"

namespace Slic3r {

class Layer;
class PrintObject;

Polygons washers_around_holes(const Layer &layer);
void     reinforce_holes(PrintObject &object);

} // namespace Slic3r
