#pragma once

#include <vector>

namespace Slic3r {

class Layer;
class PrintObject;

void share_walls(Layer &layer, std::vector<unsigned char> &done);
void share_hidden_infill(PrintObject &object);

}
