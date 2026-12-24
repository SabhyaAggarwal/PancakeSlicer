#ifndef slic3r_CoolingBuffer_hpp_
#define slic3r_CoolingBuffer_hpp_

#include "../Point.hpp"
#include <cstddef>
#include <map>
#include <string>
#include <cfloat>
#include <memory>
#include <vector>

namespace Slic3r {

class GCode;
class Layer;
class PrintConfig;
struct PerExtruderAdjustments;

class CoolingBuffer {
    struct SpareLines;
public:
    static constexpr const char *ZaaMaxFeedTag = ";_ZAA_MAX_FEED:";
    CoolingBuffer(GCode &gcodegen);
    ~CoolingBuffer();
    void        reset(const Vec3d &position);
    void        set_current_extruder(unsigned int extruder_id, unsigned int nozzle_id) { m_current_extruder = m_parsed_extruder = extruder_id; m_current_nozzle = nozzle_id; }
    std::string process_layer(std::string &&gcode, size_t layer_id, bool flush, bool last_layer);

private:
	CoolingBuffer& operator=(const CoolingBuffer&) = delete;
    struct PendingLayer;
    std::string release_layer();
    std::vector<PerExtruderAdjustments> parse_layer_gcode(const std::string &gcode, std::vector<float> &current_pos, bool &inverse_time, unsigned int &current_extruder);
    float       calculate_layer_slowdown(std::vector<PerExtruderAdjustments> &per_extruder_adjustments);
    float       apply_nonplanar_pass_time(std::vector<PerExtruderAdjustments> &per_extruder_adjustments);
    std::string apply_layer_cooldown(const std::string &gcode, size_t layer_id, float fan_layer_time, std::vector<PerExtruderAdjustments> &per_extruder_adjustments);

    std::string apply_zaa_feed_limits(std::string &&gcode);
    double m_nominal_feed = 0.;
    double m_emitted_feed = 0.;

    float                       m_wall_speed_ratio;
    float                       m_layer_time_ratio;
    size_t                      m_lookahead;
    std::vector<PendingLayer>   m_pending;
    std::vector<float>          m_wall_speed_limits;
    std::vector<float>          m_wall_lengths;
    float                       m_fan_layer_time;
    float                       m_min_layer_time;

    std::string                 m_gcode;
    std::string                 m_spare_gcode;
    std::shared_ptr<SpareLines> m_spare_lines;
    std::vector<char>           m_axis;
    std::vector<float>          m_current_pos;
    bool                        m_inverse_time = false;
    int                         m_fan_speed;
    int                         m_additional_fan_speed;
    std::vector<unsigned int>   m_extruder_ids;
    unsigned int                m_num_extruders { 0 };
    const std::string           m_toolchange_prefix;
    const PrintConfig          &m_config;
    const GCode                &m_gcodegen;
    unsigned int                m_current_extruder;
    unsigned int                m_parsed_extruder;
    unsigned int                m_current_nozzle;
    int                         m_current_fan_speed;
    bool                        m_belt_band_active = false;
};

}

#endif
