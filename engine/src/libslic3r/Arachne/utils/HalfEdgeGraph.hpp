//Copyright (c) 2020 Ultimaker B.V.
//CuraEngine is released under the terms of the AGPLv3 or higher.

#ifndef UTILS_HALF_EDGE_GRAPH_H
#define UTILS_HALF_EDGE_GRAPH_H


#include <algorithm>
#include <list>
#include <cassert>
#include <cstddef>
#include <memory>
#include <vector>

#include "HalfEdge.hpp"
#include "HalfEdgeNode.hpp"

namespace Slic3r::Arachne
{
class GraphMemory
{
public:
    GraphMemory() = default;
    GraphMemory(const GraphMemory&) = delete;
    GraphMemory& operator=(const GraphMemory&) = delete;

    void* take(size_t size, size_t align)
    {
        size_t start = (used + align - 1) / align * align;
        if (start + size > capacity)
        {
            capacity = std::max(size, std::clamp<size_t>(capacity * 2, 4096, 262144));
            blocks.emplace_back(new std::byte[capacity]);
            start = 0;
        }
        used = start + size;
        return blocks.back().get() + start;
    }

private:
    std::vector<std::unique_ptr<std::byte[]>> blocks;
    size_t used = 0;
    size_t capacity = 0;
};

template<class T>
struct GraphAllocator
{
    using value_type = T;

    GraphMemory* memory;

    GraphAllocator(GraphMemory& memory) : memory(&memory) {}
    template<class U> GraphAllocator(const GraphAllocator<U>& other) : memory(other.memory) {}

    T* allocate(size_t count) { return static_cast<T*>(memory->take(count * sizeof(T), alignof(T))); }
    void deallocate(T*, size_t) noexcept {}

    template<class U> bool operator==(const GraphAllocator<U>& other) const { return memory == other.memory; }
    template<class U> bool operator!=(const GraphAllocator<U>& other) const { return memory != other.memory; }
};

template<class node_data_t, class edge_data_t, class derived_node_t, class derived_edge_t>
class HalfEdgeGraph
{
public:
    using edge_t = derived_edge_t;
    using node_t = derived_node_t;
    using Edges = std::list<edge_t, GraphAllocator<edge_t>>;
    using Nodes = std::list<node_t, GraphAllocator<node_t>>;

private:
    GraphMemory memory;

public:
    Edges edges{ memory };
    Nodes nodes{ memory };
};

}
#endif
