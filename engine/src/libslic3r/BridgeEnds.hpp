#pragma once

#include "ExtrusionEntity.hpp"

namespace Slic3r {

class ExPolygon;
class Layer;

void fit_supported_bridge_lines(const Layer &layer, const ExPolygon &area, double spacing, ExtrusionEntity *lines);

} // namespace Slic3r
