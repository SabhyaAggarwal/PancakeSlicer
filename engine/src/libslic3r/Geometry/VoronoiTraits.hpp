#ifndef slic3r_Geometry_VoronoiTraits_hpp_
#define slic3r_Geometry_VoronoiTraits_hpp_

#include <boost/polygon/voronoi.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iterator>
#include <utility>

namespace Slic3r::Geometry {

#ifdef __SIZEOF_INT128__

class VoronoiInt
{
public:
    VoronoiInt() {}
    VoronoiInt(int32_t value) { assign(value); }
    VoronoiInt(int64_t value) { assign(value); }
    VoronoiInt(const VoronoiInt &other) : m_count(other.m_count) { std::copy_n(other.m_limbs, other.limbs(), m_limbs); }

    VoronoiInt& operator=(int32_t value) { assign(value); return *this; }
    VoronoiInt& operator=(int64_t value) { assign(value); return *this; }
    VoronoiInt& operator=(const VoronoiInt &other)
    {
        m_count = other.m_count;
        std::copy_n(other.m_limbs, other.limbs(), m_limbs);
        return *this;
    }

    int32_t count() const { return m_count; }
    int     size() const { return m_count < 0 ? -m_count : m_count; }
    uint32_t chunk(int i) const { return uint32_t(m_limbs[i >> 1] >> ((i & 1) << 5)); }

    VoronoiInt operator-() const
    {
        VoronoiInt out = *this;
        out.m_count    = -out.m_count;
        return out;
    }

    VoronoiInt operator+(const VoronoiInt &other) const
    {
        VoronoiInt out;
        if (single() && other.single())
            out.combine_single(*this, other, other.m_count);
        else
            out.combine(*this, other, false);
        return out;
    }

    VoronoiInt operator-(const VoronoiInt &other) const
    {
        VoronoiInt out;
        if (single() && other.single())
            out.combine_single(*this, other, -other.m_count);
        else
            out.combine(*this, other, true);
        return out;
    }

    VoronoiInt operator*(const VoronoiInt &other) const
    {
        VoronoiInt out;
        if (single() && other.single()) {
            const unsigned __int128 product = (unsigned __int128) m_limbs[0] * other.m_limbs[0];
            const int               size    = this->size() + other.size();
            out.m_limbs[0]                  = uint64_t(product);
            out.m_limbs[1]                  = uint64_t(product >> 64);
            out.set_count(size, (m_count ^ other.m_count) < 0);
        } else
            out.multiply(*this, other);
        return out;
    }

    VoronoiInt operator*(int32_t value) const { return *this * VoronoiInt(value); }
    VoronoiInt operator*(int64_t value) const { return *this * VoronoiInt(value); }

    std::pair<double, int> p() const
    {
        std::pair<double, int> out(0., 0);
        const int              size = this->size();
        if (size == 0)
            return out;
        if (size <= 2)
            out.first = double(m_limbs[0]);
        else {
            const uint64_t top = (size & 1) ? (m_limbs[size >> 1] << 32) | (m_limbs[(size >> 1) - 1] >> 32) : m_limbs[(size >> 1) - 1];
            out.first          = double(top) * 4294967296. + double(chunk(size - 3));
            out.second         = (size - 3) * 32;
        }
        if (m_count < 0)
            out.first = -out.first;
        return out;
    }

    double d() const
    {
        const std::pair<double, int> value = p();
        return std::ldexp(value.first, value.second);
    }

private:
    static constexpr int max_chunks = 64;

    int  limbs() const { return (size() + 1) >> 1; }
    bool single() const { return unsigned(m_count + 2) <= 4 && m_count != 0; }

    void set_count(int size, bool negative)
    {
        const int trimmed = size - (chunk(size - 1) == 0);
        m_count           = negative ? -trimmed : trimmed;
    }

    void combine_single(const VoronoiInt &l, const VoronoiInt &r, int32_t r_count)
    {
        const uint64_t a = l.m_limbs[0], b = r.m_limbs[0];
        const int      l_size = l.size(), r_size = r.size();
        if ((l.m_count ^ r_count) >= 0) {
            const uint64_t total = a + b;
            const int      size  = std::max(l_size, r_size);
            m_limbs[0]           = total;
            m_limbs[1]           = 1;
            const int grown      = size + (size == 1 ? (total >> 32) != 0 : total < a);
            m_count              = l.m_count < 0 ? -grown : grown;
        } else {
            const bool swap = l_size == r_size ? a < b : l_size < r_size;
            const int  size = l_size != r_size ? 2 : ((a ^ b) >> 32) != 0 ? 2 : 1;
            if (l_size == r_size && a == b) {
                m_count = 0;
                return;
            }
            m_limbs[0] = swap ? b - a : a - b;
            set_count(size, (l.m_count < 0) != swap);
        }
    }

    void assign(int64_t value)
    {
        const uint64_t magnitude = value < 0 ? -uint64_t(value) : uint64_t(value);
        m_limbs[0]               = magnitude;
        m_count                  = magnitude == 0 ? 0 : (magnitude >> 32) != 0 ? 2 : 1;
        if (value < 0)
            m_count = -m_count;
    }

    void combine(const VoronoiInt &l, const VoronoiInt &r, bool subtract)
    {
        if (l.m_count == 0) {
            *this = r;
            if (subtract)
                m_count = -m_count;
            return;
        }
        if (r.m_count == 0) {
            *this = l;
            return;
        }
        if (((l.m_count > 0) != (r.m_count > 0)) != subtract)
            difference(l, r);
        else
            sum(l, r);
        if (l.m_count < 0)
            m_count = -m_count;
    }

    void sum(const VoronoiInt &l, const VoronoiInt &r)
    {
        const bool        swap = l.size() < r.size();
        const VoronoiInt &a = swap ? r : l, &b = swap ? l : r;
        const int         size = a.size(), a_limbs = a.limbs(), b_limbs = b.limbs();
        uint64_t          carry = 0;
        int               i     = 0;
        for (; i < b_limbs; ++i) {
            const unsigned __int128 total = (unsigned __int128) a.m_limbs[i] + b.m_limbs[i] + carry;
            m_limbs[i]                    = uint64_t(total);
            carry                         = uint64_t(total >> 64);
        }
        for (; i < a_limbs; ++i) {
            m_limbs[i] = a.m_limbs[i] + carry;
            carry      = m_limbs[i] < carry;
        }
        m_count = size;
        if (size == max_chunks)
            return;
        if (size & 1)
            m_count += (m_limbs[a_limbs - 1] >> 32) != 0;
        else if (carry != 0) {
            m_limbs[a_limbs] = carry;
            ++m_count;
        }
    }

    void difference(const VoronoiInt &l, const VoronoiInt &r)
    {
        int  size    = l.size();
        int  smaller = r.size();
        bool swap    = size < smaller;
        if (swap)
            std::swap(size, smaller);
        else if (size == smaller) {
            int top = l.limbs() - 1;
            while (top >= 0 && l.m_limbs[top] == r.m_limbs[top])
                --top;
            if (top < 0) {
                m_count = 0;
                return;
            }
            swap    = l.m_limbs[top] < r.m_limbs[top];
            size    = top * 2 + (((l.m_limbs[top] ^ r.m_limbs[top]) >> 32) != 0 ? 2 : 1);
            smaller = size;
        }
        const uint64_t *a = swap ? r.m_limbs : l.m_limbs, *b = swap ? l.m_limbs : r.m_limbs;
        const int       a_limbs = (size + 1) >> 1, b_limbs = (smaller + 1) >> 1;
        uint64_t        borrow = 0;
        int             i      = 0;
        for (; i < b_limbs; ++i) {
            const unsigned __int128 total = (unsigned __int128) a[i] - b[i] - borrow;
            m_limbs[i]                    = uint64_t(total);
            borrow                        = uint64_t(total >> 64) & 1;
        }
        for (; i < a_limbs; ++i) {
            const uint64_t limb = a[i];
            m_limbs[i]          = limb - borrow;
            borrow              = limb < borrow;
        }
        if (size & 1)
            m_limbs[a_limbs - 1] &= 0xffffffffull;
        set_count(size, swap);
    }

    void multiply(const VoronoiInt &l, const VoronoiInt &r)
    {
        if (l.m_count == 0 || r.m_count == 0) {
            m_count = 0;
            return;
        }
        const int l_limbs = l.limbs(), r_limbs = r.limbs();
        const int size = l.size() + r.size();
        if (size > max_chunks) {
            multiply_truncated(l, r);
            return;
        }
        uint64_t  carry = 0;
        for (int j = 0; j < r_limbs; ++j) {
            const unsigned __int128 total = (unsigned __int128) l.m_limbs[0] * r.m_limbs[j] + carry;
            m_limbs[j]                    = uint64_t(total);
            carry                         = uint64_t(total >> 64);
        }
        const int out_limbs = (size + 1) >> 1;
        if (r_limbs < out_limbs)
            m_limbs[r_limbs] = carry;
        for (int i = 1; i < l_limbs; ++i) {
            carry = 0;
            for (int j = 0; j < r_limbs; ++j) {
                const unsigned __int128 total = (unsigned __int128) l.m_limbs[i] * r.m_limbs[j] + m_limbs[i + j] + carry;
                m_limbs[i + j]                = uint64_t(total);
                carry                         = uint64_t(total >> 64);
            }
            if (i + r_limbs < out_limbs)
                m_limbs[i + r_limbs] = carry;
        }
        set_count(size, (l.m_count > 0) != (r.m_count > 0));
    }

    void multiply_truncated(const VoronoiInt &l, const VoronoiInt &r)
    {
        const int l_limbs = l.limbs(), r_limbs = r.limbs(), out_limbs = max_chunks / 2;
        std::fill_n(m_limbs, out_limbs, 0);
        for (int i = 0; i < l_limbs; ++i) {
            uint64_t carry = 0;
            for (int j = 0; j < r_limbs && i + j < out_limbs; ++j) {
                const unsigned __int128 total = (unsigned __int128) l.m_limbs[i] * r.m_limbs[j] + m_limbs[i + j] + carry;
                m_limbs[i + j]                = uint64_t(total);
                carry                         = uint64_t(total >> 64);
            }
            if (i + r_limbs < out_limbs)
                m_limbs[i + r_limbs] = carry;
        }
        m_count = (l.m_count > 0) != (r.m_count > 0) ? -max_chunks : max_chunks;
    }

    uint64_t m_limbs[max_chunks / 2];
    int32_t  m_count;
};

inline bool is_pos(const VoronoiInt &value) { return value.count() > 0; }
inline bool is_neg(const VoronoiInt &value) { return value.count() < 0; }
inline bool is_zero(const VoronoiInt &value) { return value.count() == 0; }

class VoronoiFloat
{
public:
    explicit VoronoiFloat(double value) { split(value, 0); }
    VoronoiFloat(double value, int exponent) { split(value, exponent); }

    bool is_pos() const { return m_value > 0; }
    bool is_neg() const { return m_value < 0; }
    bool is_zero() const { return m_value == 0; }

    VoronoiFloat operator-() const { return VoronoiFloat(-m_value, m_exponent); }
    VoronoiFloat operator+(const VoronoiFloat &other) const { return sum(other, other.m_value); }
    VoronoiFloat operator-(const VoronoiFloat &other) const { return sum(other, -other.m_value); }
    VoronoiFloat operator*(const VoronoiFloat &other) const { return VoronoiFloat(m_value * other.m_value, m_exponent + other.m_exponent); }
    VoronoiFloat operator/(const VoronoiFloat &other) const { return VoronoiFloat(m_value / other.m_value, m_exponent - other.m_exponent); }
    VoronoiFloat& operator+=(const VoronoiFloat &other) { return *this = *this + other; }
    VoronoiFloat& operator-=(const VoronoiFloat &other) { return *this = *this - other; }
    VoronoiFloat& operator*=(const VoronoiFloat &other) { return *this = *this * other; }
    VoronoiFloat& operator/=(const VoronoiFloat &other) { return *this = *this / other; }

    VoronoiFloat sqrt() const
    {
        const int odd = m_exponent & 1;
        return VoronoiFloat(std::sqrt(odd ? m_value * 2. : m_value), (m_exponent - odd) >> 1);
    }

    double d() const { return m_exponent >= -1000 && m_exponent <= 1000 ? m_value * power(m_exponent) : std::ldexp(m_value, m_exponent); }

private:
    static constexpr int max_significant_exponent_difference = 54;

    static double power(int exponent)
    {
        const uint64_t bits = uint64_t(1023 + exponent) << 52;
        double         out;
        std::memcpy(&out, &bits, sizeof(out));
        return out;
    }

    void split(double value, int exponent)
    {
        uint64_t bits;
        std::memcpy(&bits, &value, sizeof(bits));
        const int biased = int(bits >> 52) & 0x7ff;
        if (biased == 0 || biased == 0x7ff) {
            m_value = std::frexp(value, &m_exponent);
            m_exponent += exponent;
            return;
        }
        bits = (bits & ~(uint64_t(0x7ff) << 52)) | (uint64_t(1022) << 52);
        std::memcpy(&m_value, &bits, sizeof(bits));
        m_exponent = biased - 1022 + exponent;
    }

    VoronoiFloat sum(const VoronoiFloat &other, double other_value) const
    {
        if (m_value == 0. || other.m_exponent > m_exponent + max_significant_exponent_difference)
            return VoronoiFloat(other_value, other.m_exponent);
        if (other_value == 0. || m_exponent > other.m_exponent + max_significant_exponent_difference)
            return *this;
        return m_exponent >= other.m_exponent ?
            VoronoiFloat(m_value * power(m_exponent - other.m_exponent) + other_value, other.m_exponent) :
            VoronoiFloat(other_value * power(other.m_exponent - m_exponent) + m_value, m_exponent);
    }

    double m_value;
    int    m_exponent;
};

inline bool         is_pos(const VoronoiFloat &value) { return value.is_pos(); }
inline bool         is_neg(const VoronoiFloat &value) { return value.is_neg(); }
inline bool         is_zero(const VoronoiFloat &value) { return value.is_zero(); }
inline VoronoiFloat get_sqrt(const VoronoiFloat &value) { return value.sqrt(); }

struct VoronoiTraits
{
    struct ToFloat
    {
        template<typename T> double operator()(const T &value) const { return double(value); }
        double operator()(const VoronoiInt &value) const { return value.d(); }
        double operator()(const VoronoiFloat &value) const { return value.d(); }
    };
    struct ToExtendedFloat
    {
        VoronoiFloat operator()(const VoronoiInt &value) const
        {
            const std::pair<double, int> p = value.p();
            return VoronoiFloat(p.first, p.second);
        }
    };

    using int_type               = boost::int32_t;
    using int_x2_type            = boost::int64_t;
    using uint_x2_type           = boost::uint64_t;
    using big_int_type           = VoronoiInt;
    using fpt_type               = double;
    using efpt_type              = VoronoiFloat;
    using ulp_cmp_type           = boost::polygon::detail::ulp_comparison<double>;
    using to_fpt_converter_type  = ToFloat;
    using to_efpt_converter_type = ToExtendedFloat;
};

using VoronoiBuilder = boost::polygon::voronoi_builder<boost::int32_t, VoronoiTraits>;

#else

using VoronoiBuilder = boost::polygon::default_voronoi_builder;

#endif

template<typename SegmentIterator, typename Diagram>
void build_voronoi(SegmentIterator begin, SegmentIterator end, Diagram *diagram)
{
    VoronoiBuilder builder;
    boost::polygon::insert(begin, end, &builder);
    builder.construct(diagram);
}

}

#endif
