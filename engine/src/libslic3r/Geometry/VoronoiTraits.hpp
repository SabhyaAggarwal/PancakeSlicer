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
    VoronoiInt(const VoronoiInt &other) : m_count(other.m_count) { copy_limbs(other); }

    VoronoiInt& operator=(int32_t value) { assign(value); return *this; }
    VoronoiInt& operator=(int64_t value) { assign(value); return *this; }
    VoronoiInt& operator=(const VoronoiInt &other)
    {
        m_count = other.m_count;
        copy_limbs(other);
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
        else if (pair_limbs() && other.pair_limbs())
            out.combine_128(*this, other, other.m_count);
        else
            out.combine(*this, other, false);
        return out;
    }

    VoronoiInt operator-(const VoronoiInt &other) const
    {
        VoronoiInt out;
        if (single() && other.single())
            out.combine_single(*this, other, -other.m_count);
        else if (pair_limbs() && other.pair_limbs())
            out.combine_128(*this, other, -other.m_count);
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

    VoronoiInt operator*(int32_t value) const
    {
        VoronoiInt out;
        out.multiply_scalar(*this, int64_t(value));
        return out;
    }

    VoronoiInt operator*(int64_t value) const
    {
        VoronoiInt out;
        out.multiply_scalar(*this, value);
        return out;
    }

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
        const int size = this->size();
        if (size == 0)
            return 0.;
        if (size <= 2) {
            const double v = double(m_limbs[0]);
            return m_count < 0 ? -v : v;
        }
        const std::pair<double, int> value = p();
        if (value.second <= 927) {
            const uint64_t bits = uint64_t(1023 + value.second) << 52;
            double         scale;
            std::memcpy(&scale, &bits, sizeof(scale));
            return value.first * scale;
        }
        return std::ldexp(value.first, value.second);
    }

private:
    static constexpr int max_chunks   = 64;
    static constexpr int inline_limbs = 4;

    void copy_limbs(const VoronoiInt &other)
    {
        std::memcpy(m_limbs, other.m_limbs, inline_limbs * sizeof(uint64_t));
        if (const int limbs = other.limbs(); limbs > inline_limbs)
            std::copy_n(other.m_limbs + inline_limbs, limbs - inline_limbs, m_limbs + inline_limbs);
    }

    int  limbs() const { return (size() + 1) >> 1; }
    bool single() const { return unsigned(m_count + 2) <= 4 && m_count != 0; }
    bool pair_limbs() const { return unsigned(m_count + 4) <= 8 && m_count != 0; }
    unsigned __int128 u128() const
    {
        return size() <= 2 ? (unsigned __int128) m_limbs[0] : (((unsigned __int128) m_limbs[1] << 64) | m_limbs[0]);
    }

    void set_count(int size, bool negative)
    {
        const int trimmed = size - (chunk(size - 1) == 0);
        m_count           = negative ? -trimmed : trimmed;
    }

    void combine_128(const VoronoiInt &l, const VoronoiInt &r, int32_t r_count)
    {
        const unsigned __int128 a = l.u128(), b = r.u128();
        if ((l.m_count ^ r_count) >= 0) {
            const unsigned __int128 total = a + b;
            const uint64_t          lo    = uint64_t(total);
            const uint64_t          hi    = uint64_t(total >> 64);
            m_limbs[0]                    = lo;
            m_limbs[1]                    = hi;
            if (total < a) {
                m_limbs[2] = 1;
                m_count    = l.m_count < 0 ? -5 : 5;
            } else {
                const int sz = (hi >> 32) != 0 ? 4 : 3;
                m_count      = l.m_count < 0 ? -sz : sz;
            }
        } else {
            if (a == b) {
                m_count = 0;
                return;
            }
            const bool              swap = a < b;
            const unsigned __int128 diff = swap ? b - a : a - b;
            const uint64_t          lo   = uint64_t(diff);
            const uint64_t          hi   = uint64_t(diff >> 64);
            m_limbs[0]                   = lo;
            int sz;
            if (hi != 0) {
                m_limbs[1] = hi;
                sz         = (hi >> 32) != 0 ? 4 : 3;
            } else {
                sz = (lo >> 32) != 0 ? 2 : 1;
            }
            m_count = ((l.m_count < 0) != swap) ? -sz : sz;
        }
    }

    void multiply_scalar(const VoronoiInt &l, int64_t value)
    {
        if (l.m_count == 0 || value == 0) {
            m_count = 0;
            return;
        }
        const uint64_t mag = value < 0 ? -uint64_t(value) : uint64_t(value);
        if (mag == 1) {
            *this = l;
            if (value < 0)
                m_count = -m_count;
            return;
        }
        const bool neg     = (l.m_count < 0) != (value < 0);
        const int  l_size  = l.size();
        const int  l_limbs = (l_size + 1) >> 1;
        if (mag == 2) {
            uint64_t carry = 0;
            for (int i = 0; i < l_limbs; ++i) {
                const uint64_t v = l.m_limbs[i];
                m_limbs[i]       = (v << 1) | carry;
                carry            = v >> 63;
            }
            int sz = l_size;
            if (sz & 1) {
                if ((m_limbs[l_limbs - 1] >> 32) != 0)
                    ++sz;
            } else if (carry != 0 && sz < max_chunks) {
                m_limbs[l_limbs] = carry;
                ++sz;
            }
            m_count = neg ? -sz : sz;
            return;
        }
        const int size = l_size + ((mag >> 32) != 0 ? 2 : 1);
        if (size > max_chunks) {
            multiply_truncated(l, VoronoiInt(value));
            return;
        }
        uint64_t carry = 0;
        for (int i = 0; i < l_limbs; ++i) {
            const unsigned __int128 total = (unsigned __int128) l.m_limbs[i] * mag + carry;
            m_limbs[i]                    = uint64_t(total);
            carry                         = uint64_t(total >> 64);
        }
        const int out_limbs = (size + 1) >> 1;
        if (l_limbs < out_limbs)
            m_limbs[l_limbs] = carry;
        set_count(size, neg);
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
        const int out_limbs = (size + 1) >> 1;
        if (l_limbs == 2 && r_limbs == 2) {
            const uint64_t          a0   = l.m_limbs[0], a1 = l.m_limbs[1];
            const uint64_t          b0   = r.m_limbs[0], b1 = r.m_limbs[1];
            const unsigned __int128 p00  = (unsigned __int128) a0 * b0;
            const unsigned __int128 p01  = (unsigned __int128) a0 * b1;
            const unsigned __int128 p10  = (unsigned __int128) a1 * b0;
            const unsigned __int128 p11  = (unsigned __int128) a1 * b1;
            m_limbs[0]                   = uint64_t(p00);
            const unsigned __int128 mid1 = (p00 >> 64) + uint64_t(p01) + uint64_t(p10);
            m_limbs[1]                   = uint64_t(mid1);
            const unsigned __int128 mid2 = (mid1 >> 64) + (p01 >> 64) + (p10 >> 64) + uint64_t(p11);
            m_limbs[2]                   = uint64_t(mid2);
            if (out_limbs > 3)
                m_limbs[3] = uint64_t(mid2 >> 64) + uint64_t(p11 >> 64);
            set_count(size, (l.m_count ^ r.m_count) < 0);
            return;
        }
        switch (r_limbs) {
        case 1: multiply_limbs<1>(l, r, l_limbs, 1, out_limbs); break;
        case 2: multiply_limbs<2>(l, r, l_limbs, 2, out_limbs); break;
        case 3: multiply_limbs<3>(l, r, l_limbs, 3, out_limbs); break;
        case 4: multiply_limbs<4>(l, r, l_limbs, 4, out_limbs); break;
        default: multiply_limbs<0>(l, r, l_limbs, r_limbs, out_limbs); break;
        }
        set_count(size, (l.m_count > 0) != (r.m_count > 0));
    }

    template<int Fixed> void multiply_limbs(const VoronoiInt &l, const VoronoiInt &r, int l_limbs, int r_count, int out_limbs)
    {
        const int r_limbs = Fixed == 0 ? r_count : Fixed;
        uint64_t  carry   = 0;
        for (int j = 0; j < r_limbs; ++j) {
            const unsigned __int128 total = (unsigned __int128) l.m_limbs[0] * r.m_limbs[j] + carry;
            m_limbs[j]                    = uint64_t(total);
            carry                         = uint64_t(total >> 64);
        }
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
    VoronoiFloat() : m_value(0.), m_exponent(0) {}
    explicit VoronoiFloat(double value) { split(value, 0); }
    VoronoiFloat(double value, int exponent) { split(value, exponent); }

    bool is_pos() const { return m_value > 0; }
    bool is_neg() const { return m_value < 0; }
    bool is_zero() const { return m_value == 0; }

    VoronoiFloat operator-() const { return VoronoiFloat(Raw{}, -m_value, m_exponent); }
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
    struct Raw {};
    VoronoiFloat(Raw, double value, int exponent) : m_value(value), m_exponent(exponent) {}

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
        if (value == 0.) {
            m_value    = value;
            m_exponent = exponent;
            return;
        }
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
            return VoronoiFloat(Raw{}, other_value, other.m_exponent);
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

struct VoronoiNumbers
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

struct VoronoiTraits : VoronoiNumbers {};

class VoronoiRoots
{
public:
    VoronoiRoots(const VoronoiInt *radicands, int count) : m_radicands(radicands)
    {
        for (int i = 0; i < count; ++i)
            m_roots[i] = root(radicands[i]);
        m_product      = radicands[0] * radicands[1];
        m_product_root = root(m_product);
    }

    static VoronoiFloat convert(const VoronoiInt &value) { return VoronoiNumbers::ToExtendedFloat()(value); }
    static VoronoiFloat root(const VoronoiInt &value) { return convert(value).sqrt(); }
    static bool same_side(const VoronoiFloat &a, const VoronoiFloat &b) { return (!a.is_neg() && !b.is_neg()) || (!a.is_pos() && !b.is_pos()); }

    const VoronoiFloat& at(int i) const { return m_roots[i]; }
    const VoronoiInt&   product() const { return m_product; }
    const VoronoiFloat& product_root() const { return m_product_root; }
    const VoronoiInt&   radicand(int i) const { return m_radicands[i]; }

    VoronoiFloat whole_and_product(const VoronoiInt &whole, const VoronoiInt &factor) const
    {
        const VoronoiFloat a = convert(whole), b = convert(factor) * m_product_root;
        return same_side(a, b) ? a + b : convert(whole * whole - factor * factor * m_product) / (a - b);
    }

private:
    const VoronoiInt *m_radicands;
    VoronoiFloat      m_roots[4];
    VoronoiInt        m_product;
    VoronoiFloat      m_product_root;
};

class VoronoiPair
{
public:
    VoronoiPair(const VoronoiInt *factors, const VoronoiRoots &roots) : m_factors(factors), m_roots(roots) {}

    VoronoiFloat sum()
    {
        const VoronoiFloat a = VoronoiRoots::convert(m_factors[0]) * m_roots.at(0), b = VoronoiRoots::convert(m_factors[1]) * m_roots.at(1);
        if (VoronoiRoots::same_side(a, b))
            return a + b;
        this->square();
        return VoronoiRoots::convert(m_first - m_second) / (a - b);
    }

    VoronoiInt squares()
    {
        this->square();
        return m_first + m_second;
    }

    VoronoiInt doubled_product() const { return m_factors[0] * m_factors[1] * 2; }

private:
    void square()
    {
        if (m_squared)
            return;
        m_first   = m_factors[0] * m_factors[0] * m_roots.radicand(0);
        m_second  = m_factors[1] * m_factors[1] * m_roots.radicand(1);
        m_squared = true;
    }

    const VoronoiInt   *m_factors;
    const VoronoiRoots &m_roots;
    VoronoiInt          m_first, m_second;
    bool                m_squared{ false };
};

}

namespace boost::polygon::detail {

template<>
template<typename Site, typename Circle>
class voronoi_predicates<Slic3r::Geometry::VoronoiTraits>::mp_circle_formation_functor
    : public voronoi_predicates<Slic3r::Geometry::VoronoiNumbers>::mp_circle_formation_functor<Site, Circle>
{
    using Int   = Slic3r::Geometry::VoronoiInt;
    using Float = Slic3r::Geometry::VoronoiFloat;
    using Roots = Slic3r::Geometry::VoronoiRoots;
    using Pair  = Slic3r::Geometry::VoronoiPair;

public:
    void pss(const Site &site1, const Site &site2, const Site &site3, int point_index, Circle &circle, bool recompute_x, bool recompute_y, bool recompute_lower_x)
    {
        const auto &start1 = site2.point1(), &end1 = site2.point0(), &start2 = site3.point0(), &end2 = site3.point1();
        Int         a[2], b[2], c[2], A[4], B[4];
        a[0]                  = int64_t(end1.x()) - int64_t(start1.x());
        b[0]                  = int64_t(end1.y()) - int64_t(start1.y());
        a[1]                  = int64_t(end2.x()) - int64_t(start2.x());
        b[1]                  = int64_t(end2.y()) - int64_t(start2.y());
        const Int orientation = a[1] * b[0] - a[0] * b[1];
        if (is_zero(orientation)) {
            voronoi_predicates<Slic3r::Geometry::VoronoiNumbers>::mp_circle_formation_functor<Site, Circle>::pss(
                site1, site2, site3, point_index, circle, recompute_x, recompute_y, recompute_lower_x);
            return;
        }
        c[0]         = b[0] * end1.x() - a[0] * end1.y();
        c[1]         = a[1] * end2.y() - b[1] * end2.x();
        const Int ix = a[0] * c[1] + a[1] * c[0];
        const Int iy = b[0] * c[1] + b[1] * c[0];
        const Int dx = ix - orientation * site1.x();
        const Int dy = iy - orientation * site1.y();
        if (is_zero(dx) && is_zero(dy)) {
            const double denominator = orientation.d(), x = ix.d() / denominator, y = iy.d() / denominator;
            circle                   = Circle(x, y, x);
            return;
        }

        const Int sign = ((point_index == 2) ? 1 : -1) * (is_neg(orientation) ? 1 : -1);
        A[0]           = a[1] * -dx + b[1] * -dy;
        A[1]           = a[0] * -dx + b[0] * -dy;
        A[2]           = sign;
        A[3]           = 0;
        B[0]           = a[0] * a[0] + b[0] * b[0];
        B[1]           = a[1] * a[1] + b[1] * b[1];
        B[2]           = a[0] * a[1] + b[0] * b[1];
        B[3]           = (a[0] * dy - b[0] * dx) * (a[1] * dy - b[1] * dx) * -2;
        const Roots  roots(B, 2);
        const Float  last_root   = Roots::root(B[3]);
        const Float  nested      = nested_root(roots, B[2]);
        const double scale       = nested_sum(A, roots, last_root, nested).d();
        const double denominator = scale * orientation.d();
        const Int    distance = dx * dx + dy * dy, along1 = dx * a[1] + dy * b[1], along0 = dx * a[0] + dy * b[0];
        if (recompute_y) {
            A[0] = b[1] * distance - iy * along1;
            A[1] = b[0] * distance - iy * along0;
            A[2] = iy * sign;
            circle.y(nested_sum(A, roots, last_root, nested).d() / denominator);
        }
        if (recompute_x || recompute_lower_x) {
            A[0] = a[1] * distance - ix * along1;
            A[1] = a[0] * distance - ix * along0;
            A[2] = ix * sign;
            if (recompute_x)
                circle.x(nested_sum(A, roots, last_root, nested).d() / denominator);
            if (recompute_lower_x) {
                A[3] = orientation * distance * (scale < 0 ? -1 : 1);
                circle.lower_x(nested_sum(A, roots, last_root, nested).d() / denominator);
            }
        }
    }

    void sss(const Site &site1, const Site &site2, const Site &site3, Circle &circle, bool recompute_x, bool recompute_y, bool recompute_lower_x)
    {
        const Site *sites[3] = { &site1, &site2, &site3 };
        Int         a[3], b[3], c[3], A[4], B[3];
        for (int i = 0; i < 3; ++i) {
            const Site &site = *sites[i];
            a[i]             = int64_t(site.x1()) - int64_t(site.x0());
            b[i]             = int64_t(site.y1()) - int64_t(site.y0());
            c[i]             = int64_t(site.x0()) * int64_t(site.y1()) - int64_t(site.y0()) * int64_t(site.x1());
        }
        for (int i = 0; i < 3; ++i)
            B[i] = a[i] * a[i] + b[i] * b[i];
        const auto cross = [&A](const Int *l, const Int *r) {
            for (int i = 0; i < 3; ++i)
                A[i] = l[(i + 1) % 3] * r[(i + 2) % 3] - l[(i + 2) % 3] * r[(i + 1) % 3];
        };
        const Roots roots(B, 3);
        cross(a, b);
        const double denominator = triple_sum(A, roots).d();
        if (recompute_y) {
            cross(b, c);
            circle.y(triple_sum(A, roots).d() / denominator);
        }
        if (recompute_x || recompute_lower_x) {
            for (int i = 0; i < 3; ++i)
                A[i] = a[(i + 1) % 3] * c[(i + 2) % 3] - a[(i + 2) % 3] * c[(i + 1) % 3];
            if (recompute_x)
                circle.x(triple_sum(A, roots).d() / denominator);
            if (recompute_lower_x) {
                A[3] = 0;
                for (int i = 0; i < 3; ++i)
                    A[3] = A[3] + A[i] * b[i];
                circle.lower_x(triple_sum_and_whole(A, roots).d() / denominator);
            }
        }
    }

private:
    static Float nested_root(const Roots &roots, const Int &whole)
    {
        const Float a = roots.product_root(), b = Roots::convert(whole);
        return (Roots::same_side(a, b) ? a + b : Roots::convert(roots.product() - whole * whole) / (a - b)).sqrt();
    }

    static Float triple_sum(const Int *A, const Roots &roots)
    {
        Pair        pair(A, roots);
        const Float a = pair.sum(), b = Roots::convert(A[2]) * roots.at(2);
        if (Roots::same_side(a, b))
            return a + b;
        return roots.whole_and_product(pair.squares() - A[2] * A[2] * roots.radicand(2), pair.doubled_product()) / (a - b);
    }

    static Float pair_and_whole(Pair &pair, const Int &whole, const Roots &roots)
    {
        const Float a = pair.sum(), b = Roots::convert(whole);
        if (Roots::same_side(a, b))
            return a + b;
        return roots.whole_and_product(pair.squares() - whole * whole, pair.doubled_product()) / (a - b);
    }

    static Float triple_sum_and_whole(const Int *A, const Roots &roots)
    {
        Pair        pair(A, roots);
        const Float a = pair.sum(), c = Roots::convert(A[2]) * roots.at(2), d = Roots::convert(A[3]);
        const Float b = Roots::same_side(c, d) ? c + d : Roots::convert(A[2] * A[2] * roots.radicand(2) - A[3] * A[3]) / (c - d);
        if (Roots::same_side(a, b))
            return a + b;
        const Int   whole = pair.squares() - A[2] * A[2] * roots.radicand(2) - A[3] * A[3], twice = pair.doubled_product(), mixed = A[2] * A[3] * -2;
        const Float e = roots.whole_and_product(whole, twice), f = Roots::convert(mixed) * roots.at(2);
        if (Roots::same_side(e, f))
            return (e + f) / (a - b);
        const Int rest = whole * whole + twice * twice * roots.product() - mixed * mixed * roots.radicand(2);
        return roots.whole_and_product(rest, whole * twice * 2) / (e - f) / (a - b);
    }

    static Float nested_sum(const Int *A, const Roots &roots, const Float &last_root, const Float &nested)
    {
        Pair        pair(A, roots);
        const Float right = Roots::convert(A[2]) * last_root * nested;
        const Int  &middle = roots.radicand(2), &last = roots.radicand(3);
        if (is_zero(A[3])) {
            const Float left = pair.sum();
            if (Roots::same_side(left, right))
                return left + right;
            const Int square = A[2] * A[2] * last;
            return roots.whole_and_product(pair.squares() - square * middle, pair.doubled_product() - square) / (left - right);
        }
        const Float left = pair_and_whole(pair, A[3], roots);
        if (Roots::same_side(left, right))
            return left + right;
        const Int   factors[2] = { A[3] * A[0] * 2, A[3] * A[1] * 2 };
        const Int   whole      = pair.squares() + A[3] * A[3] - A[2] * A[2] * middle * last;
        const Int   factor     = pair.doubled_product() - A[2] * A[2] * last;
        Pair        scaled(factors, roots);
        const Float l = scaled.sum(), r = roots.whole_and_product(whole, factor);
        if (Roots::same_side(l, r))
            return (l + r) / (left - right);
        const Int rest = scaled.squares() - whole * whole - factor * factor * roots.radicand(0) * roots.radicand(1);
        return roots.whole_and_product(rest, (factors[0] * factors[1] - whole * factor) * 2) / (l - r) / (left - right);
    }
};

}

namespace Slic3r::Geometry {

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
