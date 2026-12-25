#pragma once

#include "../ExPolygon.hpp"

namespace Slic3r {

class Layer;
class PrintObjectConfig;

double   support_span(const PrintObjectConfig &config);
Polygons gaps_between_strips(const Layer &layer, double span);
bool     is_support_strip(const ExPolygon &area);

}
