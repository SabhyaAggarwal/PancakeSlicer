// Copyright Andrii Sydorchuk 2010-2012.
// Distributed under the Boost Software License, Version 1.0.

#ifndef slic3r_Geometry_VoronoiSweep_hpp_
#define slic3r_Geometry_VoronoiSweep_hpp_

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <iterator>
#include <map>
#include <memory>
#include <new>
#include <queue>
#include <utility>
#include <vector>

#include "VoronoiTraits.hpp"

namespace Slic3r::Geometry {

class NodePool
{
public:
    NodePool() = default;
    NodePool(const NodePool&) = delete;
    NodePool& operator=(const NodePool&) = delete;

    void* take(size_t size)
    {
        if (m_size == 0)
            m_size = std::max(size, sizeof(Free));
        if (size > m_size)
            return ::operator new(size);
        if (m_free != nullptr)
            return std::exchange(m_free, m_free->next);
        if (m_left == 0) {
            m_left = m_blocks.empty() ? 32 : 512;
            m_next = static_cast<std::byte*>(::operator new(m_left * m_size));
            m_blocks.emplace_back(m_next);
        }
        --m_left;
        return std::exchange(m_next, m_next + m_size);
    }

    void give(void *node, size_t size)
    {
        if (size > m_size)
            ::operator delete(node);
        else
            m_free = new (node) Free{ m_free };
    }

private:
    struct Free { Free *next; };
    struct Release { void operator()(std::byte *block) const { ::operator delete(block); } };

    std::vector<std::unique_ptr<std::byte, Release>> m_blocks;
    std::byte                                       *m_next = nullptr;
    Free                                            *m_free = nullptr;
    size_t                                           m_size = 0, m_left = 0;
};

template<typename T> struct PoolAllocator
{
    using value_type = T;

    NodePool *pool;

    explicit PoolAllocator(NodePool &pool) : pool(&pool) {}
    template<typename U> PoolAllocator(const PoolAllocator<U> &other) : pool(other.pool) {}

    T*   allocate(size_t count) { return static_cast<T*>(pool->take(count * sizeof(T))); }
    void deallocate(T *node, size_t count) { pool->give(node, count * sizeof(T)); }

    template<typename U> bool operator==(const PoolAllocator<U> &other) const { return pool == other.pool; }
    template<typename U> bool operator!=(const PoolAllocator<U> &other) const { return pool != other.pool; }
};

template<typename Diagram> class VoronoiSweep
{
    using Predicates = boost::polygon::detail::voronoi_predicates<VoronoiTraits>;
    using Point      = boost::polygon::detail::point_2d<boost::int32_t>;
    using Site       = VoronoiSite;
    using Circle     = VoronoiCircle;
    using Maker      = VoronoiCircleMaker<Site, Circle>;
    using Key        = boost::polygon::detail::beach_line_node_key<Site>;
    using Value      = boost::polygon::detail::beach_line_node_data<void, Circle>;
    using Order      = typename Predicates::template node_comparison_predicate<Key>;
    using BeachLine  = std::map<Key, Value, Order, PoolAllocator<std::pair<const Key, Value>>>;
    using Iterator   = typename BeachLine::iterator;
    using EndPoint   = std::pair<Point, Iterator>;

    struct Event
    {
        Circle   circle;
        Iterator node;
    };

    struct LaterEvent
    {
        const std::vector<Site> *sites;

        bool operator()(Event *l, Event *r) const
        {
            if (l->circle.lower_x() != r->circle.lower_x())
                return r->circle.lower_x() < l->circle.lower_x();
            Maker::settle(l->circle, *sites);
            Maker::settle(r->circle, *sites);
            return r->circle.y() < l->circle.y();
        }
    };

    struct LaterEndPoint
    {
        bool operator()(const EndPoint &l, const EndPoint &r) const { return typename Predicates::template point_comparison_predicate<Point>()(r.first, l.first); }
    };

public:
    explicit VoronoiSweep(Diagram &diagram) : m_diagram(diagram) {}

    void reserve(size_t segments) { m_sites.reserve(3 * segments); }

    void insert_segment(const Point &from, const Point &to)
    {
        using namespace boost::polygon;
        const auto add = [this](Site site, SourceCategory category) { m_sites.push_back(site.initial_index(m_segments).source_category(category)); };
        add(Site(from), SOURCE_CATEGORY_SEGMENT_START_POINT);
        add(Site(to), SOURCE_CATEGORY_SEGMENT_END_POINT);
        if (typename Predicates::template point_comparison_predicate<Point>()(from, to))
            add(Site(from, to), SOURCE_CATEGORY_INITIAL_SEGMENT);
        else
            add(Site(to, from), SOURCE_CATEGORY_REVERSE_SEGMENT);
        ++m_segments;
    }

    void construct()
    {
        m_diagram._reserve(m_sites.size());
        std::sort(m_sites.begin(), m_sites.end(), m_event_order);
        m_sites.erase(std::unique(m_sites.begin(), m_sites.end()), m_sites.end());
        for (size_t i = 0; i < m_sites.size(); ++i)
            m_sites[i].sorted_index(i);
        this->start_beach_line();
        while (!m_queue.empty() || m_next_site < m_sites.size()) {
            if (m_queue.empty() || (m_next_site < m_sites.size() && m_event_order(m_sites[m_next_site], m_queue.top()->circle)))
                this->process_sites();
            else
                this->process_circle();
            while (!m_queue.empty() && !m_queue.top()->circle.is_active())
                this->drop_first_circle();
        }
        m_diagram._build();
    }

private:
    void start_beach_line()
    {
        if (m_sites.empty())
            return;
        if (m_sites.size() == 1) {
            m_diagram._process_single_site(m_sites.front());
            ++m_next_site;
            return;
        }
        while (m_next_site < m_sites.size() && Predicates::is_vertical(m_sites[m_next_site].point0(), m_sites.front().point0()) &&
               Predicates::is_vertical(m_sites[m_next_site]))
            ++m_next_site;
        if (m_next_site == 1) {
            this->insert_arc(m_sites[0], m_sites[0], m_sites[1], m_beach_line.end());
            ++m_next_site;
        } else
            for (size_t i = 1; i < m_next_site; ++i)
                m_beach_line.insert(m_beach_line.end(), { Key(m_sites[i - 1], m_sites[i]), Value(m_diagram._insert_new_edge(m_sites[i - 1], m_sites[i]).first) });
    }

    void process_sites()
    {
        Site   site = m_sites[m_next_site];
        size_t last = m_next_site + 1;
        if (!site.is_segment()) {
            while (!m_end_points.empty() && m_end_points.top().first == site.point0()) {
                const Iterator ended = m_end_points.top().second;
                m_end_points.pop();
                m_beach_line.erase(ended);
            }
        } else
            while (last < m_sites.size() && m_sites[last].is_segment() && m_sites[last].point0() == site.point0())
                ++last;

        Iterator right = m_beach_line.lower_bound(Key(m_sites[m_next_site]));
        for (; m_next_site != last; ++m_next_site) {
            site          = m_sites[m_next_site];
            Iterator left = right;
            if (right == m_beach_line.end()) {
                --left;
                const Site &arc = left->first.right_site();
                right           = this->insert_arc(arc, arc, site, right);
                this->activate(left->first.left_site(), left->first.right_site(), site, right);
            } else if (right == m_beach_line.begin()) {
                const Site &arc = right->first.left_site();
                left            = this->insert_arc(arc, arc, site, right);
                if (site.is_segment())
                    site.inverse();
                this->activate(site, right->first.left_site(), right->first.right_site(), right);
                right = left;
            } else {
                const Site &arc2 = right->first.left_site(), &site3 = right->first.right_site();
                this->deactivate(right->second);
                --left;
                const Site    &arc1 = left->first.right_site(), &site1 = left->first.left_site();
                const Iterator added = this->insert_arc(arc1, arc2, site, right);
                this->activate(site1, arc1, site, added);
                if (site.is_segment())
                    site.inverse();
                this->activate(site, arc2, site3, right);
                right = added;
            }
        }
    }

    void process_circle()
    {
        Event *event = m_queue.top();
        Maker::settle(event->circle, m_sites);
        Iterator first = event->node, last = first;
        Site     site3 = first->first.right_site();
        void    *bisector2 = first->second.edge();
        --first;
        void *bisector1 = first->second.edge();
        Site  site1     = first->first.left_site();
        if (!site1.is_segment() && site3.is_segment() && site3.point1() == site1.point0())
            site3.inverse();
        const_cast<Key&>(first->first).right_site(site3);
        first->second.edge(m_diagram._insert_new_edge(site1, site3, event->circle, bisector1, bisector2).first);
        m_beach_line.erase(last);
        last = first;
        this->drop_first_circle();
        if (first != m_beach_line.begin()) {
            this->deactivate(first->second);
            --first;
            this->activate(first->first.left_site(), site1, site3, last);
        }
        ++last;
        if (last != m_beach_line.end()) {
            this->deactivate(last->second);
            this->activate(site1, site3, last->first.right_site(), last);
        }
    }

    Iterator insert_arc(const Site &arc1, const Site &arc2, const Site &site, Iterator position)
    {
        const Key left(arc1, site);
        Key       right(site, arc2);
        if (site.is_segment())
            right.left_site().inverse();
        const std::pair<void*, void*> edges = m_diagram._insert_new_edge(arc2, site);
        position = m_beach_line.insert(position, { right, Value(edges.second) });
        if (site.is_segment()) {
            Key ended(site, site);
            ended.right_site().inverse();
            position = m_beach_line.insert(position, { ended, Value(nullptr) });
            m_end_points.push({ site.point1(), position });
        }
        return m_beach_line.insert(position, { left, Value(edges.first) });
    }

    void activate(const Site &site1, const Site &site2, const Site &site3, Iterator node)
    {
        Circle circle;
        if (!m_formation(site1, site2, site3, circle))
            return;
        Event *event = new (m_event_memory.take(sizeof(Event))) Event{ circle, node };
        m_queue.push(event);
        node->second.circle_event(&event->circle);
    }

    static void deactivate(Value &value)
    {
        if (value.circle_event()) {
            value.circle_event()->deactivate();
            value.circle_event(nullptr);
        }
    }

    void drop_first_circle()
    {
        Event *event = m_queue.top();
        m_queue.pop();
        m_event_memory.give(event, sizeof(Event));
    }

    Diagram          &m_diagram;
    std::vector<Site> m_sites;
    size_t            m_segments = 0, m_next_site = 0;
    NodePool          m_beach_memory, m_event_memory;
    BeachLine         m_beach_line{ Order(), PoolAllocator<std::pair<const Key, Value>>(m_beach_memory) };

    std::priority_queue<EndPoint, std::vector<EndPoint>, LaterEndPoint> m_end_points;
    std::priority_queue<Event*, std::vector<Event*>, LaterEvent>        m_queue{ LaterEvent{ &m_sites } };

    typename Predicates::template event_comparison_predicate<Site, Circle>   m_event_order;
    typename Predicates::template circle_formation_predicate<Site, Circle>   m_formation;
};

template<typename SegmentIterator, typename Diagram>
void build_voronoi(SegmentIterator begin, SegmentIterator end, Diagram *diagram)
{
    using Segment = typename std::iterator_traits<SegmentIterator>::value_type;
    using Traits  = boost::polygon::segment_traits<Segment>;
    using Point   = boost::polygon::detail::point_2d<boost::int32_t>;

    const auto to_point = [](const auto &point) {
        using PointTraits = boost::polygon::point_traits<std::decay_t<decltype(point)>>;
        return Point(boost::int32_t(PointTraits::get(point, boost::polygon::HORIZONTAL)), boost::int32_t(PointTraits::get(point, boost::polygon::VERTICAL)));
    };
    VoronoiSweep<Diagram> sweep(*diagram);
    sweep.reserve(size_t(std::distance(begin, end)));
    for (; begin != end; ++begin)
        sweep.insert_segment(to_point(Traits::get(*begin, boost::polygon::LOW)), to_point(Traits::get(*begin, boost::polygon::HIGH)));
    sweep.construct();
}

}

#endif
