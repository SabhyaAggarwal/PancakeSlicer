#ifndef slic3r_TimeEstimate_hpp_
#define slic3r_TimeEstimate_hpp_

#include "GCodeProcessor.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <vector>

namespace Slic3r {

inline bool is_timed_move(EMoveType type) { return type == EMoveType::Extrude || type == EMoveType::Travel || type == EMoveType::Wipe; }

template<class T> class CarriedVector
{
public:
    void start(size_t first_id, size_t room)
    {
        m_items.clear();
        m_items.resize(room);
        m_first    = room;
        m_first_id = first_id;
    }
    void prepend(const std::vector<T> &items)
    {
        if (items.size() > m_first) {
            m_items.insert(m_items.begin() + m_first, items.size() - m_first, T());
            m_first = items.size();
        }
        m_first -= items.size();
        m_first_id -= items.size();
        std::copy(items.begin(), items.end(), m_items.begin() + m_first);
    }
    void append(size_t count) { m_items.resize(m_items.size() + count); }
    T   &push_back(const T &item) { return m_items.emplace_back(item); }

    size_t   first_id() const { return m_first_id; }
    size_t   end_id() const { return m_first_id + m_items.size() - m_first; }
    T       &operator[](size_t id) { return m_items[m_first + id - m_first_id]; }
    const T &operator[](size_t id) const { return m_items[m_first + id - m_first_id]; }
    void     copy_from(size_t id, std::vector<T> &out) const { out.assign(m_items.begin() + m_first + id - m_first_id, m_items.end()); }

private:
    std::vector<T> m_items;
    size_t         m_first{ 0 };
    size_t         m_first_id{ 0 };
};

struct GCodeProcessor::Estimate
{
    using Move   = GCodeProcessorResult::MoveVertex;
    using Blocks = std::array<CarriedVector<PlannedBlock>, 2>;

    struct Context
    {
        MotionSettings motion;
        SkipType       skippable_type{ SkipType::stNone };
        unsigned int   layer_id{ 0 };
        float          feed_interval{ 0.f };
        bool           prepare_stage{ false };
        bool           nonplanar{ false };
    };

    struct Step
    {
        AxisCoords   delta;
        float        feedrate;
        unsigned int move;
        unsigned int g1_line_id;
        unsigned int remaining_internal_g1_lines;
        unsigned int context;
        EMoveType    type;
        bool         follows_block : 1;
        bool         tool_change : 1;
        bool         timed : 1;
        bool         arc_continuation : 1;
        bool         stealth_arc_continuation : 1;
    };

    struct Flush
    {
        size_t    steps;
        size_t    moves;
        size_t    states;
        size_t    count;
        size_t    keep;
        float     additional_time;
        EMoveType target_move_type;
        bool      synchronize_at_end;
        size_t    finished;
        size_t    changed_states;
    };

    struct Carried
    {
        std::vector<Step>                         steps;
        std::array<std::vector<PlannedBlock>, 2>  blocks;
        std::vector<Move>                         moves;
        std::vector<Vec3d>                        tips;
        std::vector<Context>                      contexts;
        std::vector<GCodeProcessorResult::MoveState> states;
        size_t                                    first_move{ 0 };

        void resume(GCodeProcessor &processor) const;
    };

    struct LookBack
    {
        std::array<TimeMachine::State, 2> states;
        std::array<PlannedBlock, 2>       blocks;
        std::vector<Step>                 steps;
        std::vector<Context>              contexts;
        bool                              after_tool_change{ false };
    };

    GCodeReader::ParsedBuffer buffer;
    size_t                    serial_from{ size_t(-1) };
    bool                      scanned{ false };

    std::vector<Context>                         contexts;
    std::vector<GCodeProcessorResult::MoveState> states;
    CarriedVector<Step>                          steps;
    CarriedVector<Move>                          moves;
    CarriedVector<Vec3d>                         tips;
    std::vector<Flush>                           flushes;
    ExtrudedMasses                               masses;
    LookBack                                     before;

    Blocks                                  blocks;
    std::array<TimeMachine::State, 2>       last_states;
    bool                                    has_last_states{ false };
    size_t                                  finished_moves{ 0 };
    Carried                                 tail;

    std::vector<Move>                 finished;
    std::vector<Vec3d>                finished_tips;
    std::array<std::vector<float>, 2> times;
    std::vector<unsigned int>         finished_ids;
    std::vector<unsigned int>         changed_states;
    std::vector<unsigned int>         state_ids;
    std::optional<float>              previous_feedrate;

    void commit_times(GCodeProcessorResult &result, TimeMachine &machine, const Flush &flush, size_t mode, size_t first);
};

struct GCodeProcessor::Estimator
{
    static constexpr size_t CarriedSteps = TimeProcessor::Planner::refresh_threshold;
    static constexpr size_t CarriedMoves = 2 * CarriedSteps;

    std::mutex               mutex;
    std::vector<EstimatePtr> spares;

    bool               serial{ false };
    size_t             next_step{ 0 };
    size_t             next_move{ 0 };
    size_t             open_blocks{ 0 };
    Vec3f              last_position{ Vec3f::Zero() };
    bool               context_stale{ true };
    Estimate::LookBack look_back;
    ankerl::unordered_dense::map<GCodeProcessorResult::MoveState, unsigned int, MoveStateHash> state_ids;
    std::array<unsigned int, 2> recent_states{ 0, 0 };

    Estimate::Carried carried;
};

template<class Block> void plan_block_speeds(Block *blocks, size_t count)
{
    const auto allowable_speed = [](float acceleration, float target_velocity, float distance) {
        const float value = std::max(0.0f, sqr(target_velocity) - 2.0f * acceleration * distance);
        return std::sqrt(value);
    };

    for (size_t i = count - 1; i > 0; --i) {
        Block       &curr            = blocks[i - 1];
        const Block &next            = blocks[i];
        const float  max_entry_speed = curr.max_entry_speed;
        if (curr.feedrate_profile.entry != max_entry_speed || next.recalculate) {
            const float new_entry_speed = curr.nominal_length ? max_entry_speed :
                std::min(max_entry_speed, allowable_speed(-curr.acceleration, next.feedrate_profile.entry, curr.distance));
            if (curr.feedrate_profile.entry != new_entry_speed) {
                curr.feedrate_profile.entry = new_entry_speed;
                curr.recalculate = true;
            }
        }
    }

    for (size_t i = 0; i + 1 < count; ++i) {
        const Block &prev = blocks[i];
        Block       &curr = blocks[i + 1];
        if (!prev.nominal_length && prev.feedrate_profile.entry < curr.feedrate_profile.entry) {
            const float new_entry_speed = allowable_speed(-prev.acceleration, prev.feedrate_profile.entry, prev.distance);
            if (new_entry_speed < curr.feedrate_profile.entry) {
                curr.feedrate_profile.entry = new_entry_speed;
                curr.recalculate = true;
            }
        }
    }

    if (blocks[0].smooth_acceleration > 0.0f) {
        static thread_local std::vector<float> s2;
        s2.resize(count + 1);
        s2[0] = sqr(blocks[0].feedrate_profile.entry);
        for (size_t i = 1; i < count; ++i) {
            const float limit = sqr(blocks[i].max_entry_speed);
            s2[i] = std::min(limit, s2[i - 1] + 2.0f * blocks[i - 1].distance * blocks[i - 1].smooth_acceleration);
        }
        s2[count] = sqr(blocks[count - 1].safe_feedrate);
        for (size_t i = count; i-- > 0;)
            s2[i] = std::min(s2[i], s2[i + 1] + 2.0f * blocks[i].distance * blocks[i].smooth_acceleration);
        for (size_t i = 0; i < count; ++i) {
            Block &b = blocks[i];
            if (b.smooth_acceleration <= 0.0f)
                continue;
            const float cap = std::sqrt(0.5f * (s2[i] + s2[i + 1]) + b.distance * b.smooth_acceleration);
            if (cap != b.smooth_cruise) {
                b.smooth_cruise = cap;
                b.recalculate   = true;
            }
        }
    }

    for (size_t i = 1; i < count; ++i) {
        if (blocks[i - 1].recalculate || blocks[i].recalculate)
            blocks[i - 1].feedrate_profile.exit = blocks[i].feedrate_profile.entry;
        blocks[i - 1].recalculate = false;
    }
    blocks[count - 1].feedrate_profile.exit = blocks[count - 1].safe_feedrate;
    blocks[count - 1].recalculate           = false;
}

}

#endif
