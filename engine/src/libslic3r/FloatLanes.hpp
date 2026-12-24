#ifndef slic3r_FloatLanes_hpp_
#define slic3r_FloatLanes_hpp_

#include <Eigen/Core>
#include <cmath>
#include <cstdint>
#include <limits>

#if defined(__SSE2__) || defined(_M_X64)
#include <emmintrin.h>
#elif defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
#endif

namespace Slic3r {

using FloatLanes = Eigen::Array4f;

inline unsigned lanes_below(const FloatLanes &l, const FloatLanes &r)
{
#if defined(__SSE2__) || defined(_M_X64)
    return unsigned(_mm_movemask_ps(_mm_cmplt_ps(_mm_loadu_ps(l.data()), _mm_loadu_ps(r.data()))));
#elif defined(__aarch64__) || defined(_M_ARM64)
    static constexpr uint32_t bits[4] = {1, 2, 4, 8};
    return vaddvq_u32(vandq_u32(vcltq_f32(vld1q_f32(l.data()), vld1q_f32(r.data())), vld1q_u32(bits)));
#else
    return unsigned(l[0] < r[0]) | unsigned(l[1] < r[1]) << 1 | unsigned(l[2] < r[2]) << 2 | unsigned(l[3] < r[3]) << 3;
#endif
}

inline unsigned lanes_at_most(const FloatLanes &l, const FloatLanes &r)
{
#if defined(__SSE2__) || defined(_M_X64)
    return unsigned(_mm_movemask_ps(_mm_cmple_ps(_mm_loadu_ps(l.data()), _mm_loadu_ps(r.data()))));
#elif defined(__aarch64__) || defined(_M_ARM64)
    static constexpr uint32_t bits[4] = {1, 2, 4, 8};
    return vaddvq_u32(vandq_u32(vcleq_f32(vld1q_f32(l.data()), vld1q_f32(r.data())), vld1q_u32(bits)));
#else
    return unsigned(l[0] <= r[0]) | unsigned(l[1] <= r[1]) << 1 | unsigned(l[2] <= r[2]) << 2 | unsigned(l[3] <= r[3]) << 3;
#endif
}

inline float float_below(double value)
{
    const float out = float(value);
    return double(out) > value ? std::nextafter(out, -std::numeric_limits<float>::infinity()) : out;
}

inline float float_above(double value) { return -float_below(-value); }

}

#endif
