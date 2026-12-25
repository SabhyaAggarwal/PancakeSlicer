package main

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"math/bits"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
)

const (
	movePackMagic   = "ORCAMP01"
	movePackForm    = "mp1"
	movePackSuffix  = ".mp1"
	movePack2Magic  = "ORCAMP02"
	movePack2Form   = "mp2"
	movePack2Suffix = ".mp2"
	movePack2Seg    = 1 << 20
	movePackBlock   = 16384
	movePackHistory = 1 << 16
	packNum         = 160
	noClearance     = -1 << 30

	planCurve   = 1
	planScaled  = 2
	planReverse = 4
	planCorner  = 8

	beadCorner = 0.21460183660255172
	feedUnit   = 0.01666666753590107
)

var planModes = []int{planCurve | planScaled, planCurve, planScaled | planReverse, planCorner, planCorner | planCurve}

type moveRow struct {
	line, flags, layer, state uint32
	feed, width, height, mm3  uint32
	x, y, z, de, v            int
	inner, twin               int
	time                      float64
	at                        [2][3]float64
	cruise                    float64
	clear                     [3]int
}

type packPlan struct {
	speed, accel, length, safe float64
	cruise, smooth             float64
	x, y, z, e                 float64
	jerk                       [3]float64
}

type packRecent struct {
	v [63]uint32
	n int
}

func (r *packRecent) take(v uint32) int {
	k := 0
	for k < r.n && r.v[k] != v {
		k++
	}
	code := k
	if k == r.n {
		code = 63
		if r.n < 63 {
			r.n++
		} else {
			k = 62
		}
	}
	copy(r.v[1:k+1], r.v[:k])
	r.v[0] = v
	return code
}

type packPick struct{ cost [9]int }

func (p *packPick) best(n int) (int, int) {
	b := 0
	for k := 1; k < n; k++ {
		if p.cost[k] < p.cost[b] {
			b = k
		}
	}
	return b, min(p.cost[b]>>7, 15)
}

func (p *packPick) learn(k, miss int) {
	p.cost[k] += (bits.Len32(uint32(miss))<<7 - p.cost[k]) >> 2
}

type moveCoder struct {
	out   []byte
	low   uint64
	width uint32
	cache byte
	carry int
	probs []uint32
}

type packPast struct {
	x, y, z, de              int32
	flags, feed, width       uint32
	height, line, mm3, _, __ uint32
}

type movePacker struct {
	moveCoder
	ctx struct {
		match, flags, tool, major, minor, z, layer, line               int
		stateSame, stateKey, stateNew, stateRecent, defSame, defRecent int
		defWhole, defNum                                               int
		valueSame, valueRecent, valueWhole, valueNum                   int
		capped, capNum                                                 int
		deMatch, de, wipe, retract, retractNum                         int
		flow, flowSkew, flowKept, flowRecent                           int
		layerID, layerFirst, layerWhole, layerZ, meta                  int
	}

	defs     [][8]uint32
	stateIDs []int32
	states   int

	rows                     int
	past                     []packPast
	sequences, corners       []int32
	match, matched, trail    int
	near                     [3]int
	prev                     moveRow
	before                   uint32
	prevBead                 float64
	prevBeadW, prevBeadH     uint32
	d                        [4][3]int
	lastZ                    int
	xyPick                   [16]packPick
	minorPick                [16]packPick
	zPick                    [32]packPick
	flagsRecent, stateRecent packRecent
	defRecent                [8]packRecent
	valueRecent              [3]packRecent
	retractRecent            packRecent
	flowRecent               packRecent
	keyed                    [4][]uint32
	caps                     [2]float64
	flow                     [32]float64
	area                     float64
}

type moveTimer struct {
	moveCoder
	ctx struct {
		speed, idle, kind, cruise, placed, inner, place, time int
		clearSame, clearNone, clearNum                        int
	}

	mode               int
	defs               [][8]uint32
	rows               int
	hv                 []uint32
	twinPick           packPick
	jx, jz, je, zAccel float64
	last               packPlan
	v                  int
	late               float64
	clear, lastClear   int
	plans              []packPlan
	limits, energy     []float64
	missed             int
}

func (m *moveCoder) contexts(lay func(at func(size int) int)) {
	n := 0
	lay(func(size int) int {
		n += size
		return n - size
	})
	m.probs = make([]uint32, n)
	for i := range m.probs {
		m.probs[i] = 32768 << 4
	}
	m.start()
}

func newMovePacker(defs [][8]uint32) *movePacker {
	m := &movePacker{defs: defs, stateIDs: make([]int32, len(defs)), match: -1, area: 2.405281875}
	for i := range m.stateIDs {
		m.stateIDs[i] = -1
	}
	m.contexts(func(at func(size int) int) {
		c := &m.ctx
		c.match = at(64)
		c.flags, c.tool = at(256*64), at(16)
		c.major = at(9 * 16 * packNum)
		c.minor = at(5 * 32 * packNum)
		c.z = at(64 * packNum)
		c.layer = at(2 * packNum)
		c.line = at(16 * 64 * packNum)
		c.stateSame, c.stateKey, c.stateNew = at(64), at(2), at(2)
		c.stateRecent = at(64)
		c.defSame, c.defRecent, c.defWhole, c.defNum = at(8), at(8*64), at(8), at(8*packNum)
		c.valueSame, c.valueRecent, c.valueWhole, c.valueNum = at(3*256), at(3*2*64), at(3), at(3*packNum)
		c.capped, c.capNum = at(2), at(packNum)
		c.deMatch, c.de, c.wipe = at(17*packNum), at(16*packNum), at(2*packNum)
		c.retract, c.retractNum = at(256*64), at(16*packNum)
		c.flow, c.flowSkew, c.flowKept, c.flowRecent = at(3), at(packNum), at(16), at(64)
		c.layerID, c.layerFirst, c.layerWhole, c.layerZ, c.meta = at(packNum), at(packNum), at(1), at(packNum), at(256)
	})
	m.past = make([]packPast, movePackHistory)
	m.sequences, m.corners = make([]int32, 1<<18), make([]int32, 1<<18)
	for i := range m.keyed {
		m.keyed[i] = make([]uint32, 1<<16)
	}
	return m
}

func newMoveTimer(mode int, defs [][8]uint32) *moveTimer {
	m := &moveTimer{mode: mode, defs: defs, hv: make([]uint32, movePackHistory), jx: 9, zAccel: 1e9, clear: noClearance}
	m.contexts(func(at func(size int) int) {
		c := &m.ctx
		c.speed, c.idle = at(2048*packNum), at(16*packNum)
		c.kind, c.cruise, c.placed, c.inner, c.place = at(16), at(packNum), at(1), at(packNum), at(packNum)
		c.time = at(16 * packNum)
		c.clearSame, c.clearNone, c.clearNum = at(64), at(1), at(2*packNum)
	})
	return m
}

func (m *moveCoder) start() {
	m.restart(m.out)
}

func (m *moveCoder) restart(out []byte) {
	if cap(out) < 1<<18 {
		out = make([]byte, 11, 1<<18)
	} else {
		out = out[:11]
	}
	m.out, m.low, m.width, m.cache, m.carry = out, 0, math.MaxUint32, 0, 1
}

func (m *moveCoder) resume(from *moveCoder) {
	m.out, m.low, m.width, m.cache, m.carry = from.out, from.low, from.width, from.cache, from.carry
}

func (m *moveCoder) shift() {
	if m.low < 0xff000000 || m.low > math.MaxUint32 {
		over := byte(m.low >> 32)
		for ; m.carry > 0; m.carry-- {
			m.out = append(m.out, m.cache+over)
			m.cache = 0xff
		}
		m.cache = byte(m.low >> 24)
	}
	m.carry++
	m.low = m.low & 0xffffff << 8
}

func (m *moveCoder) finish() []byte {
	for i := 0; i < 5; i++ {
		m.shift()
	}
	return m.out[12:]
}

func (m *moveCoder) renorm() {
	for m.width < 1<<24 {
		m.width <<= 8
		if m.low < 0xff000000 || m.low > math.MaxUint32 {
			over := byte(m.low >> 32)
			for ; m.carry > 0; m.carry-- {
				m.out = append(m.out, m.cache+over)
				m.cache = 0xff
			}
			m.cache = byte(m.low >> 24)
		}
		m.carry++
		m.low = m.low & 0xffffff << 8
		if m.width >= 1<<24 {
			return
		}
		m.width <<= 8
		m.shift()
	}
}

func (m *moveCoder) bit(at, b int) {
	s := m.probs[at]
	p, n := s>>4, s&15
	q := p >> 4
	if q == 0 {
		q = 1
	}
	bound := (m.width >> 12) * q
	if n < 4 {
		n++
	}
	if b == 0 {
		m.width = bound
		p += (65535 - p) >> n
	} else {
		m.low += uint64(bound)
		m.width -= bound
		p -= p >> n
	}
	m.probs[at] = p<<4 | n
	if m.width < 1<<24 {
		m.renorm()
	}
}

func (m *moveCoder) flag(at int, b bool) bool {
	if b {
		m.bit(at, 1)
	} else {
		m.bit(at, 0)
	}
	return b
}

func (m *moveCoder) raw(n int, v uint32) {
	if n > 12 {
		m.raw(n-12, v>>12)
		n = 12
		v &= 4095
	}
	if n == 0 {
		return
	}
	m.width >>= n
	m.low += uint64(m.width) * uint64(v)
	for m.width < 1<<24 {
		m.width <<= 8
		m.shift()
	}
}

func (m *moveCoder) tree(at, n, v int) {
	node := 1
	for i := n - 1; i >= 0; i-- {
		b := v >> i & 1
		m.bit(at+node, b)
		node = node<<1 | b
	}
}

func (m *moveCoder) num(at, signed int) {
	v := uint32(signed)<<1 ^ uint32(int32(signed)>>31)
	if v == 0 {
		m.bit(at, 0)
		return
	}
	m.bit(at, 1)
	l := bits.Len32(v) - 1
	m.tree(at, 5, l)
	k := min(l, 2)
	m.tree(at+32+l*4, k, int(v>>(l-k))&(1<<k-1))
	m.raw(l-k, v&(1<<(l-k)-1))
}

func round(x float64) int { return int(math.Floor(float64(x) + 0.5)) }

func float(v uint32) float64 { return float64(math.Float32frombits(v)) }

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func one(b bool) int {
	if b {
		return 1
	}
	return 0
}

func length(x, y, z float64) float64 {
	return math.Sqrt(float64(x*x) + float64(y*y) + float64(z*z))
}

func packHash(a, b int) uint32 {
	return (uint32(a)*0x9e3779b1 ^ uint32(b)*0x85ebca77) >> 14
}

func (m *movePacker) held(i int) int {
	if i > 0 && i < m.rows && i > m.rows-movePackHistory+2 {
		return i
	}
	return 0
}

func (m *movePacker) geometry(pr, r *moveRow) {
	c := &m.ctx
	const mask = movePackHistory - 1
	d := [3]int{r.x - pr.x, r.y - pr.y, r.z - pr.z}
	t, pt, bt := int(r.flags&15), int(pr.flags&15), int(m.before&15)
	same, q := 0, 0
	var from, twin *packPast
	m.near = [3]int{}
	if m.match >= 0 {
		q = m.match & mask
		twin, from = &m.past[q], &m.past[(m.match-1)&mask]
		m.near = [3]int{int(twin.x - from.x), int(twin.y - from.y), int(twin.z - from.z)}
		same = one(m.near == d && uint16(twin.flags) == uint16(r.flags))
		m.bit(c.match+m.trail*8+min(bits.Len(uint(m.matched)), 7), same)
		m.trail = (m.trail<<1 | same) & 7
		if same == 1 {
			m.matched++
		} else if m.matched = 0; m.trail == 0 {
			m.match = -1
		}
	}
	if same == 0 {
		k := m.flagsRecent.take(r.flags & 0xffff)
		m.tree(c.flags+(pt*16+bt)*64, 6, k)
		if k == 63 {
			m.raw(16, r.flags&0xffff)
		}
	}
	if m.flag(c.tool+t, r.flags>>16 != pr.flags>>16) {
		m.raw(16, r.flags>>16)
	}
	r.twin = -1
	if same == 0 {
		m.shape(pr, d, t)
	} else {
		r.twin = q
	}
	if d[2] != 0 {
		m.lastZ = d[2]
	}
	changed := one(r.flags != pr.flags)
	m.num(c.layer+changed*packNum, int(r.layer)-int(pr.layer))
	key := int(r.flags&15 | r.flags>>8&31<<4 | r.flags>>16&7<<9)
	m.state(pr, r, key, t, changed, same)
	var qv, ov [3]uint32
	if same == 1 {
		qv, ov = [3]uint32{twin.width, twin.height, twin.feed}, [3]uint32{from.width, from.height, from.feed}
	}
	bead := m.prevBead
	if r.width != m.prevBeadW || r.height != m.prevBeadH {
		h := float(r.height)
		bead = h * (float(r.width) - h*beadCorner)
		m.prevBead, m.prevBeadW, m.prevBeadH = bead, r.width, r.height
	}
	now, was := [3]uint32{r.width, r.height, r.feed}, [3]uint32{pr.width, pr.height, pr.feed}
	for k := range now {
		m.value(k, now[k], was[k], qv[k], ov[k], key, (t*2+changed)*8, changed, same, t == 10 && bead > 0, bead)
	}
	diff := one(r.width != pr.width) | one(r.height != pr.height)<<1 | one(r.feed != pr.feed)<<2 | one(r.state != pr.state)<<3
	step := 1
	if same == 1 {
		step = int(twin.line) - int(from.line)
	}
	m.num(c.line+(t*64+diff*4+changed*2+same)*packNum, int(r.line)-int(pr.line)-step)
	l := length(float64(d[0]), float64(d[1]), float64(d[2])) / 1000
	role := int(r.flags >> 8 & 31)
	mm3, kept := float(r.mm3), float(pr.mm3)
	if t == 10 && l > 0 {
		if bead <= 0 {
			bead = 1
		}
		if same == 1 {
			m.num(c.deMatch+16*packNum, r.de-int(twin.de))
			kept = float(twin.mm3)
		} else {
			m.num(c.de+(changed*8+min(bits.Len32(uint32(round(l*1000)))/2, 7))*packNum, r.de-m.extrusion(m.flow[role]*bead*l/m.area*1e5))
		}
		by := float64(float32(m.area * float64(r.de) / 1e5 / l))
		off, stay := math.Abs(by-mm3), math.Abs(kept-mm3)
		use := 2
		if off <= 1e-4*mm3 {
			use = 0
		} else if stay <= 1e-4*mm3 {
			use = 1
		}
		if m.flag(c.flow, use != 0) && m.flag(c.flow+1, use != 1) {
			if skew := round((mm3/by - 1) * 10000); m.flag(c.flow+2, by > 0 && abs(skew) < 10000) {
				m.num(c.flowSkew, skew)
				mm3 = float64(float32(by * (1 + float64(skew)/10000)))
			} else {
				m.raw(32, r.mm3)
			}
			if r.de > 100000 || r.de > 2000 && math.Abs(by-mm3) > 0.1*mm3 {
				m.area = mm3 * l / (float64(r.de) / 1e5)
			}
		}
		if use == 0 {
			mm3 = by
		} else if use == 1 {
			mm3 = kept
		}
		m.flow[role] = mm3 / bead
	} else {
		if same == 1 {
			m.num(c.deMatch+t*packNum, r.de-int(twin.de))
		} else if t == 9 && l > 0 {
			guess := 0
			if p := length(float64(m.d[0][0]), float64(m.d[0][1]), 0); p > 0 && pt == 9 {
				guess = m.extrusion(float64(pr.de) * l * 1000 / p)
			}
			m.num(c.wipe+one(pt == 9)*packNum, r.de-guess)
		} else {
			k := m.retractRecent.take(uint32(int32(r.de)))
			m.tree(c.retract+(t*16+pt)*64, 6, k)
			if k == 63 {
				m.num(c.retractNum+t*packNum, r.de)
			}
		}
		if m.flag(c.flowKept+t, math.Abs(kept-mm3) > 1e-4*math.Abs(mm3)) {
			k := m.flowRecent.take(r.mm3)
			m.tree(c.flowRecent, 6, k)
			if k == 63 {
				m.raw(32, r.mm3)
			}
		} else {
			mm3 = kept
		}
	}
	r.mm3 = math.Float32bits(float32(mm3))
	m.remember(r, d)
	m.before = pr.flags
}

func (m *movePacker) extrusion(v float64) int {
	if !(math.Abs(v) < 1<<29) {
		return 0
	}
	return round(v)
}

func (m *movePacker) shape(pr *moveRow, d [3]int, t int) {
	c := &m.ctx
	const mask = movePackHistory - 1
	cell := packHash(pr.x>>8, pr.y>>8)
	var guess [9][2]int
	var near [2]int
	d0, d1, d3 := &m.d[0], &m.d[1], &m.d[3]
	guess[1], guess[2], guess[3] = [2]int{d0[0], d0[1]}, [2]int{-d1[0], -d1[1]}, [2]int{d1[0], d1[1]}
	ax, ay, bx, by := float64(d0[0]), float64(d0[1]), float64(d1[0]), float64(d1[1])
	la, lb := length(ax, ay, 0), length(bx, by, 0)
	if la > 0 && lb > 0 {
		rx, ry := (float64(ax*bx)+float64(ay*by))/(la*lb), (float64(ay*bx)-float64(ax*by))/(la*lb)
		guess[4] = [2]int{round(float64(ax*rx) - float64(ay*ry)), round(float64(ax*ry) + float64(ay*rx))}
	}
	if j := m.held(int(m.corners[cell])); j > 0 {
		j, i := j&mask, (j-1)&mask
		at, was := &m.past[j], &m.past[i]
		guess[5] = [2]int{int(at.x) - pr.x, int(at.y) - pr.y}
		near = [2]int{int(at.x - was.x), int(at.y - was.y)}
	}
	guess[6], guess[7], guess[8] = [2]int{-d3[0], -d3[1]}, [2]int{d3[0], d3[1]}, [2]int{m.near[0], m.near[1]}
	pick := &m.xyPick[t]
	sel, level := pick.best(9)
	a, b := 0, 1
	if abs(d1[1]) > abs(d1[0]) {
		a, b = 1, 0
	}
	m.num(c.major+(sel*16+level)*packNum, d[a]-guess[sel][a])
	side := [5]int{guess[sel][b]}
	for k, w := range [4][2]int{{d0[a], d0[b]}, {d1[a], d1[b]}, {d3[a], d3[b]}, {near[a], near[b]}} {
		if w[0] != 0 {
			if v := round(float64(d[a]) * float64(w[1]) / float64(w[0])); abs(v) < 1<<21 {
				side[k+1] = v
			}
		}
	}
	minor := &m.minorPick[t]
	s, level := minor.best(5)
	m.num(c.minor+((s*16+level)*2+one(d[a] == guess[sel][a]))*packNum, d[b]-side[s])
	for k, v := range side {
		minor.learn(k, abs(d[b]-v))
	}
	for k, g := range guess {
		pick.learn(k, abs(d[0]-g[0])+abs(d[1]-g[1]))
	}
	still := one(d[0] == 0 && d[1] == 0)
	lift := [4]int{0, -m.lastZ, m.lastZ, 0}
	if la > 0 {
		if v := round(float64(d0[2]) * length(float64(d[0]), float64(d[1]), 0) / la); abs(v) < 1<<21 {
			lift[3] = v
		}
	}
	zs := &m.zPick[t*2+still]
	s, level = zs.best(4)
	m.num(c.z+(level*4+still*2+one(d0[2] != 0))*packNum, d[2]-lift[s])
	for k, v := range lift {
		zs.learn(k, abs(d[2]-v))
	}
	m.corners[cell] = int32(m.rows)
}

func (m *movePacker) state(pr, r *moveRow, key, t, changed, same int) {
	c := &m.ctx
	if m.stateIDs[r.state] < 0 {
		m.stateIDs[r.state] = int32(m.states)
	}
	id, was := uint32(m.stateIDs[r.state]), uint32(max(m.stateIDs[pr.state], 0))
	if m.rows == 0 {
		was = 0
	}
	def := m.defs[r.state]
	key = int(packHash(int(was), key) >> 2)
	fresh := int(id) == m.states
	if !m.flag(c.stateSame+(changed*2+same)*16+t, fresh || id != was) {
		m.keyed[3][key] = id + 1
		return
	}
	if k := m.keyed[3][key]; k > 0 && k-1 != was && !m.flag(c.stateKey+changed, k-1 != id) {
		m.keyed[3][key] = id + 1
		return
	}
	if m.flag(c.stateNew+changed, !fresh) {
		k := m.stateRecent.take(id)
		m.tree(c.stateRecent, 6, k)
		if k == 63 {
			m.raw(32, id)
		}
		m.keyed[3][key] = id + 1
		return
	}
	m.stateRecent.take(id)
	m.states++
	var old [8]uint32
	if id > 0 {
		old = m.defs[pr.state]
	}
	for k, v := range def {
		if !m.flag(c.defSame+k, v != old[k]) {
			continue
		}
		i := m.defRecent[k].take(v)
		m.tree(c.defRecent+k*64, 6, i)
		if i < 63 {
			continue
		}
		n, whole := packWhole(v, 1000, 1)
		if m.flag(c.defWhole+k, k < 6 && whole) {
			was, _ := packWhole(old[k], 1000, 1)
			m.num(c.defNum+k*packNum, n-was)
		} else {
			m.raw(32, v)
		}
	}
	m.keyed[3][key] = id + 1
}

func packWhole(v uint32, scale, unit float64) (int, bool) {
	x := math.Floor(float64(float(v)/unit*scale) + 0.5)
	if !(math.Abs(x) < 1<<29) {
		return 0, false
	}
	return int(x), math.Float32bits(float32(x/scale*unit)) == v
}

func packNear(v uint32, scale, unit float64) uint32 {
	if n, whole := packWhole(v, scale, unit); !whole && n != 0 {
		return math.Float32bits(float32(float64(n) / scale * unit))
	}
	return v
}

func (m *movePacker) value(k int, v, was, qv, ov uint32, key, at, changed, same int, bounded bool, bead float64) {
	c := &m.ctx
	guess, how := was, 0
	if same == 1 && qv != ov {
		guess, how = qv, 1
	} else if g := m.keyed[k][key]; changed == 1 && g != 0 {
		guess, how = g, 2
	}
	m.keyed[k][key] = v
	if !m.flag(c.valueSame+k*256+at+how*2+same, v != guess) {
		return
	}
	i := m.valueRecent[k].take(v)
	m.tree(c.valueRecent+(k*2+changed)*64, 6, i)
	if i < 63 {
		return
	}
	scale, unit := 1e5, 1.0
	if k == 2 {
		scale, unit = 1000, feedUnit
	}
	n, whole := packWhole(v, scale, unit)
	if !m.flag(c.valueWhole+k, whole) {
		m.raw(32, v)
		return
	}
	if k == 2 && bounded {
		hit := 0
		for hit < 2 && !(math.Abs(float64(n)-m.caps[hit]/bead) < 200) {
			hit++
		}
		if !m.flag(c.capped, hit != 0) || !m.flag(c.capped+1, hit != 1) {
			m.num(c.capNum, n-round(m.caps[hit]/bead))
			if hit == 1 {
				m.caps[0], m.caps[1] = m.caps[1], m.caps[0]
			}
			return
		}
		m.caps[1] = float64(n) * bead
	}
	p, _ := packWhole(was, scale, unit)
	m.num(c.valueNum+k*packNum, n-p)
}

func (m *movePacker) remember(r *moveRow, d [3]int) {
	m.past[m.rows&(movePackHistory-1)] = packPast{x: int32(r.x), y: int32(r.y), z: int32(r.z), de: int32(r.de),
		flags: r.flags, feed: r.feed, width: r.width, height: r.height, line: r.line, mm3: r.mm3}
	m.d[3], m.d[2], m.d[1], m.d[0] = m.d[2], m.d[1], m.d[0], d
	m.rows++
	if m.match >= 0 {
		m.match++
	}
	if m.rows < 4 {
		return
	}
	h := uint32(0)
	for k := 2; k >= 0; k-- {
		h = (h ^ uint32(m.d[k][0])) * 0x9e3779b1
		h = (h>>15 ^ h ^ uint32(m.d[k][1])) * 0x85ebca77
	}
	h >>= 14
	if m.match < 0 || m.matched == 0 {
		if j := m.held(int(m.sequences[h])); j > 0 && j != m.match {
			m.match, m.matched, m.trail = j, 0, 7
		}
	}
	m.sequences[h] = int32(m.rows)
}

func (m *moveTimer) plan(rows []moveRow, from *moveRow) {
	if cap(m.plans) < len(rows) {
		m.plans, m.limits, m.energy = make([]packPlan, movePackBlock), make([]float64, movePackBlock), make([]float64, movePackBlock)
	}
	m.plans, m.limits = m.plans[:len(rows)], m.limits[:len(rows)]
	for i := range rows {
		r, p := &rows[i], &m.plans[i]
		dx, dy, dz := float64(r.x-from.x), float64(r.y-from.y), float64(r.z-from.z)
		from = r
		def := &m.defs[r.state]
		accel, jerk := float(def[3]), float(def[4])
		*p = packPlan{speed: float(r.feed), accel: accel}
		l := length(dx, dy, dz) / 1000
		if l > 0 {
			p.length, p.x, p.y, p.z = l, dx/1000/l, dy/1000/l, dz/1000/l
			p.e = float64(r.de) / 1e5 / l
		} else if r.de != 0 && r.flags&127 != 3 {
			p.length, p.e = math.Abs(float64(r.de))/1e5, 1
			if r.de < 0 {
				p.e = -1
			}
		}
		if !(p.speed > 0 && accel > 0 && jerk >= 0) {
			p.length = 0
		}
		if p.length == 0 {
			continue
		}
		flat, was := length(p.x, p.y, 0), length(m.last.x, m.last.y, 0)
		if m.mode&planCurve != 0 && flat > 0 && was > 0 {
			ex, ey := p.x/flat-m.last.x/was, p.y/flat-m.last.y/was
			if turn := length(ex, ey, 0); turn < 0.5 && turn > 1e-5 {
				p.speed = min(p.speed, math.Sqrt(accel*l*flat/turn))
			}
		}
		if l == 0 {
			m.je = jerk
		} else if dx != 0 || dy != 0 {
			m.jx = jerk
		} else {
			m.jz = jerk
		}
		if dz != 0 {
			p.accel = min(accel, m.zAccel/math.Abs(p.z))
		}
		p.jerk = [3]float64{m.jx, m.jz, m.je}
		p.speed = float64(max(round(p.speed*100), 1)) / 100
		p.safe = 0
		if m.mode&planCorner == 0 {
			p.safe = p.speed
			for k, u := range [4]float64{p.x, p.y, p.z, p.e} {
				limit := p.jerk[max(k-1, 0)]
				if u = math.Abs(u); u*p.speed > limit {
					if m.mode&planScaled != 0 {
						limit /= u
					}
					p.safe = min(p.safe, limit)
				}
			}
		}
		p.cruise, p.smooth = p.speed, min(p.accel, accel/2)
		m.last = *p
	}
	next := -1
	for i := len(rows) - 1; i >= 0; i-- {
		p := &m.plans[i]
		if p.length == 0 {
			continue
		}
		if next < 0 {
			m.limits[i] = p.safe
		} else {
			q := &m.plans[next]
			m.limits[i] = m.junction(p, q)
			next = i
			continue
		}
		next = i
	}
	if m.mode&planCorner != 0 {
		m.smoothCruise()
	}
	next = -1
	for i := len(rows) - 1; i >= 0; i-- {
		if m.plans[i].length == 0 {
			continue
		}
		if next >= 0 {
			q := &m.plans[next]
			m.limits[i] = min(m.limits[i], math.Sqrt(float64(m.limits[next]*m.limits[next])+float64(2*q.accel*q.length)))
		}
		next = i
	}
}

func (m *moveTimer) smoothCruise() {
	at, from := m.energy[:len(m.plans)], float64(float64(m.v)/100*float64(m.v)/100)
	was := from
	for i := range m.plans {
		if p := &m.plans[i]; p.length > 0 {
			was = min(float64(m.limits[i]*m.limits[i]), was+float64(2*p.length*p.smooth))
			at[i] = was
		}
	}
	last := 0.0
	for i := len(m.plans) - 1; i >= 0; i-- {
		p := &m.plans[i]
		if p.length == 0 {
			continue
		}
		at[i] = min(at[i], last)
		last = at[i] + float64(2*p.length*p.smooth)
	}
	for i := range m.plans {
		if p := &m.plans[i]; p.length > 0 {
			p.cruise = min(p.cruise, math.Sqrt(float64(0.5*(from+at[i]))+float64(p.length*p.smooth)))
			from = at[i]
		}
	}
}

func (m *moveTimer) junction(p, q *packPlan) float64 {
	if m.mode&planCorner != 0 {
		return packCorner(p, q)
	}
	v := min(p.speed, q.speed)
	keep := 1.0
	from, to := [4]float64{p.x, p.y, p.z, p.e}, [4]float64{q.x, q.y, q.z, q.e}
	for k := range from {
		a, b := float64(v*from[k]), float64(q.speed*to[k])
		jump := math.Abs(b - a)
		if m.mode&planReverse != 0 && a*b < 0 {
			jump = max(math.Abs(a), math.Abs(b))
		}
		if limit := q.jerk[max(k-1, 0)]; jump*keep > limit {
			keep *= limit / (jump * keep)
		}
	}
	v *= keep
	if p.safe > v*0.99 && q.safe > v*0.99 {
		v = q.safe
	}
	return v
}

func packCorner(p, q *packPlan) float64 {
	np, nq := 1.0, 1.0
	if p.x != 0 || p.y != 0 || p.z != 0 {
		np = math.Sqrt(1 + float64(p.e*p.e))
	}
	if q.x != 0 || q.y != 0 || q.z != 0 {
		nq = math.Sqrt(1 + float64(q.e*q.e))
	}
	turn := -(float64(p.x*q.x) + float64(p.y*q.y) + float64(p.z*q.z) + float64(p.e*q.e)) / (np * nq)
	if turn > 0.999999 {
		return 0
	}
	turn = max(turn, -0.999999)
	s, c := math.Sqrt(0.5*(1-turn)), math.Sqrt(0.5*(1+turn))
	quarter := 0.25 * s / c
	v := q.jerk[0] * q.jerk[0] * 0.41421356237309515 / q.accel * min(p.accel, q.accel) * s / (1 - s)
	v = min(v, 2*q.length*q.accel*quarter, 2*p.length*p.accel*quarter, q.speed*q.speed, p.speed*p.speed)
	if e := math.Abs(q.e - p.e); e > 0 {
		v = min(v, 1/(e*e))
	}
	return math.Sqrt(v)
}

func packMotion(p *packPlan, v0, v1, top float64, moving bool) (at [2]float64, n int, time float64) {
	up, down := (float64(top*top)-float64(v0*v0))/(2*p.accel), (float64(top*top)-float64(v1*v1))/(2*p.accel)
	time = (top-v0)/p.accel + (top-v1)/p.accel + max(0, p.length-up-down)/top
	if !moving {
		return
	}
	if up > 1e-4 && up < p.length-1e-4 {
		at[n] = up
		n++
	}
	if down > 1e-4 && p.length-down > min(up, p.length)+1e-4 {
		at[n] = p.length - down
		n++
	}
	return
}

func (m *moveTimer) motion(rows []moveRow) {
	c, base := &m.ctx, m.rows
	m.rows += len(rows)
	missed := 0
	for i := range rows {
		r, p := &rows[i], &m.plans[i]
		t := int(r.flags & 15)
		took := 0.0
		if p.length > 0 {
			v0 := float64(m.v) / 100
			reach := float64(2 * p.accel * p.length)
			low, high := math.Sqrt(max(0, float64(v0*v0)-reach)), math.Sqrt(float64(v0*v0)+reach)
			guess := round(max(low, min(high, m.limits[i], p.speed)) * 100)
			plan, told, how := guess, 0, 0
			if r.twin >= 0 {
				told, how = int(m.hv[r.twin]), 1
				if abs(told-plan) > 1+plan/2000 {
					how = 2
					if m.twinPick.cost[1] < m.twinPick.cost[0] {
						guess, how = told, 3
					}
				}
			}
			off := r.v - guess
			if abs(off) <= 1+r.v/2000 {
				off = 0
			}
			nt := 0
			if i+1 < len(rows) {
				nt = int(rows[i+1].flags & 15)
			}
			m.num(c.speed+(((t*16+nt)*2+missed)*4+how)*packNum, off)
			missed = one(off != 0)
			m.missed += bits.Len32(uint32(abs(off)))
			r.v = guess + off
			if how > 1 {
				m.twinPick.learn(0, abs(r.v-plan))
				m.twinPick.learn(1, abs(r.v-told))
			}
			v1 := float64(r.v) / 100
			top := max(v0, v1, min(p.cruise, math.Sqrt(float64(p.accel*p.length)+(float64(v0*v0)+float64(v1*v1))/2)))
			if top <= 0 {
				top = 0.01
			}
			at, n, time := packMotion(p, v0, v1, top, t >= 8)
			ok := r.fits(p, at, n) && (n == 0 || math.Abs(r.cruise-top) < 0.02+top*1e-3)
			if m.flag(c.kind+t, !ok) {
				m.missed += 8
				model := round(top * 100)
				if r.inner > 0 {
					top = r.cruise
				}
				top = float64(max(round(top*100), 1)) / 100
				m.num(c.cruise, round(top*100)-model)
				at, n, time = packMotion(p, v0, v1, top, t >= 8)
				if p.x == 0 && p.y == 0 && p.z != 0 && r.inner > 0 && top > v0+1 && top > v1+1 && top < p.speed-1 {
					if a := round((float64(top*top)-(float64(v0*v0)+float64(v1*v1))/2)/p.length/10) * 10; a > 0 {
						m.zAccel = float64(a)
					}
				}
				if m.flag(c.placed, !r.fits(p, at, n)) {
					m.num(c.inner, r.inner)
					for j := 0; j < r.inner; j++ {
						m.num(c.place, round(r.along(p, j)*250))
					}
				}
			}
			took = time
		} else {
			m.num(c.idle+t*packNum, r.v-m.v)
		}
		late := m.late + r.time - took
		ticks := round(late * 1e4)
		if math.Abs(late) < 5e-4 && math.Abs(r.time-took) < 1.5e-4 {
			ticks = 0
		}
		m.late = late - float64(ticks)/1e4
		m.num(c.time+t*packNum, ticks)
		m.v = r.v
		m.hv[(base+i)&(movePackHistory-1)] = uint32(max(r.v, 0))
		for j := 0; j <= r.inner; j++ {
			v := r.clear[j]
			if m.flag(c.clearSame+(one(m.clear == noClearance)*2+one(j < r.inner))*16+t, v != m.clear) {
				if m.clear == noClearance || !m.flag(c.clearNone, v == noClearance) {
					m.num(c.clearNum+one(m.clear == noClearance)*packNum, v-m.lastClear)
					m.lastClear = v
				}
			}
			m.clear = v
		}
	}
}

func (r *moveRow) along(p *packPlan, j int) float64 {
	back := 0.0
	for k, u := range [3]float64{p.x, p.y, p.z} {
		back += float64((float64([3]int{r.x, r.y, r.z}[k])/1000 - r.at[j][k]) * u)
	}
	return p.length - back
}

func (r *moveRow) fits(p *packPlan, at [2]float64, n int) bool {
	if n != r.inner {
		return false
	}
	for j := 0; j < n; j++ {
		off := 0.0
		for k, u := range [3]float64{p.x, p.y, p.z} {
			e := float64([3]int{r.x, r.y, r.z}[k])/1000 - float64((p.length-at[j])*u) - r.at[j][k]
			off += float64(e * e)
		}
		if off > 36e-6 {
			return false
		}
	}
	return true
}

type moveSource struct {
	r        *bufio.Reader
	head     []byte
	moves    int
	layers   int
	meta     int
	defs     [][8]uint32
	stateIDs []uint32
	buf      []byte
	have     int
	left     int
	nearRaw  [3]uint32
	nearVal  [3]uint32
	nearInit [3]bool
}

func openMoveSource(src io.Reader) (*moveSource, error) {
	s := &moveSource{r: bufio.NewReaderSize(src, 1<<20), head: make([]byte, movesHeaderMin)}
	if _, err := io.ReadFull(s.r, s.head); err != nil {
		return nil, fmt.Errorf("move stream header: %w", err)
	}
	le := binary.LittleEndian
	if string(s.head[:8]) != "ORCAMV01" || le.Uint32(s.head[8:]) != movesHeaderMin || le.Uint32(s.head[12:]) != extMoveStride ||
		le.Uint32(s.head[16:]) != 32 || le.Uint32(s.head[20:]) != 16 || le.Uint32(s.head[28:]) != 1 || le.Uint64(s.head[32:]) >= 1<<29 {
		return nil, errUnpackable
	}
	s.moves, s.layers, s.meta = int(le.Uint64(s.head[32:])), int(le.Uint32(s.head[44:])), int(le.Uint64(s.head[48:]))
	s.left = s.moves
	table := make([]byte, 32*int(le.Uint32(s.head[40:])))
	if _, err := io.ReadFull(s.r, table); err != nil {
		return nil, fmt.Errorf("move stream states: %w", err)
	}
	ids := map[[8]uint32]uint32{}
	for ; len(table) > 0; table = table[32:] {
		var d [8]uint32
		for k := range d {
			d[k] = le.Uint32(table[k*4:])
		}
		d[1] = math.Float32bits(float32(math.Floor(float(d[1])*100+0.5) / 100))
		id, ok := ids[d]
		if !ok {
			id = uint32(len(s.defs))
			ids[d] = id
			s.defs = append(s.defs, d)
		}
		s.stateIDs = append(s.stateIDs, id)
	}
	if len(s.defs) == 0 {
		return nil, errUnpackable
	}
	s.buf = make([]byte, movePackBlock*extMoveStride)
	return s, nil
}

var errUnpackable = errors.New("move stream has no packed form")

func (s *moveSource) near(idx int, raw uint32, scale, unit float64) uint32 {
	if s.nearInit[idx] && raw == s.nearRaw[idx] {
		return s.nearVal[idx]
	}
	v := packNear(raw, scale, unit)
	s.nearRaw[idx], s.nearVal[idx], s.nearInit[idx] = raw, v, true
	return v
}

func (s *moveSource) block(rows []moveRow, size int) ([]moveRow, int, error) {
	n := min(size-s.have, s.left)
	if _, err := io.ReadFull(s.r, s.buf[s.have*extMoveStride:(s.have+n)*extMoveStride]); err != nil {
		return nil, 0, fmt.Errorf("move stream moves: %w", err)
	}
	s.left -= n
	n += s.have
	le := binary.LittleEndian
	buf := s.buf
	stateIDs := s.stateIDs
	nStates := uint32(len(stateIDs))
	rows = rows[:0]
	i := 0
	for i < n {
		k := i
		for k < n && k-i < 3 && le.Uint32(buf[k*extMoveStride+4:])&0x80 != 0 {
			k++
		}
		if k == n && s.left > 0 && i > 0 {
			break
		}
		if k != i {
			if k == n || k-i > 2 {
				k = i
			} else {
				kf := le.Uint32(buf[k*extMoveStride+4:]) & 0x7f
				if kf < 8 || kf > 10 || !s.inside(i, k) {
					k = i
				}
			}
		}
		ko := k * extMoveStride
		id := le.Uint32(buf[ko+48:])
		if id >= nStates {
			id = 0
		}
		rows = append(rows, moveRow{
			line:   le.Uint32(buf[ko:]),
			flags:  le.Uint32(buf[ko+4:]),
			layer:  le.Uint32(buf[ko+44:]),
			state:  stateIDs[id],
			feed:   s.near(0, le.Uint32(buf[ko+24:]), 1000, feedUnit),
			width:  s.near(1, le.Uint32(buf[ko+28:]), 1e5, 1),
			height: s.near(2, le.Uint32(buf[ko+32:]), 1e5, 1),
			mm3:    le.Uint32(buf[ko+36:]),
			x:      round(float(le.Uint32(buf[ko+8:])) * 1000),
			y:      round(float(le.Uint32(buf[ko+12:])) * 1000),
			z:      round(float(le.Uint32(buf[ko+16:])) * 1000),
			de:     round(float(le.Uint32(buf[ko+20:])) * 1e5),
			v:      round(float(le.Uint32(buf[ko+52:])) * 100),
			time:   float(le.Uint32(buf[ko+40:])),
			inner:  k - i,
			cruise: float(le.Uint32(buf[i*extMoveStride+52:])),
		})
		r := &rows[len(rows)-1]
		for j := i; j <= k; j++ {
			jo := j * extMoveStride
			if cv := float(le.Uint32(buf[jo+56:])); cv == cv {
				r.clear[j-i] = round(cv * 500)
			} else {
				r.clear[j-i] = noClearance
			}
			if j < k {
				r.at[j-i] = [3]float64{float(le.Uint32(buf[jo+8:])), float(le.Uint32(buf[jo+12:])), float(le.Uint32(buf[jo+16:]))}
			}
		}
		i = k + 1
	}
	s.have = copy(buf, buf[i*extMoveStride:n*extMoveStride]) / extMoveStride
	return rows, i, nil
}

func (s *moveSource) inside(i, k int) bool {
	if k == i {
		return true
	}
	le := binary.LittleEndian
	buf := s.buf
	ko := k * extMoveStride
	if !(float(le.Uint32(buf[ko+24:])) > 0) || float(le.Uint32(buf[ko+52:])) < 0 {
		return false
	}
	nStates := uint32(len(s.stateIDs))
	ks := le.Uint32(buf[ko+48:])
	var kid uint32
	if ks < nStates {
		kid = s.stateIDs[ks]
	}
	k0, k1, k6, k9, k11 := le.Uint32(buf[ko:]), le.Uint32(buf[ko+4:])|0x80, le.Uint32(buf[ko+24:]), le.Uint32(buf[ko+36:]), le.Uint32(buf[ko+44:])
	i13 := le.Uint32(buf[i*extMoveStride+52:])
	for j := i; j < k; j++ {
		jo := j * extMoveStride
		js := le.Uint32(buf[jo+48:])
		var jid uint32
		if js < nStates {
			jid = s.stateIDs[js]
		}
		if le.Uint32(buf[jo+4:]) != k1 || le.Uint32(buf[jo:]) != k0 || le.Uint32(buf[jo+24:]) != k6 || le.Uint32(buf[jo+36:]) != k9 ||
			le.Uint32(buf[jo+44:]) != k11 || jid != kid || float(le.Uint32(buf[jo+40:])) != 0 || le.Uint32(buf[jo+52:]) != i13 || !(float(le.Uint32(buf[jo+52:])) > 0) {
			return false
		}
	}
	return true
}

func (m *moveTimer) scoreMotion(rows []moveRow) int {
	missed := 0
	for i := range rows {
		r, p := &rows[i], &m.plans[i]
		t := int(r.flags & 15)
		if p.length > 0 {
			v0 := float64(m.v) / 100
			reach := float64(2 * p.accel * p.length)
			low, high := math.Sqrt(max(0, float64(v0*v0)-reach)), math.Sqrt(float64(v0*v0)+reach)
			guess := round(max(low, min(high, m.limits[i], p.speed)) * 100)
			off := r.v - guess
			if abs(off) <= 1+r.v/2000 {
				off = 0
			}
			missed += bits.Len32(uint32(abs(off)))
			rv := guess + off
			v1 := float64(rv) / 100
			top := max(v0, v1, min(p.cruise, math.Sqrt(float64(p.accel*p.length)+(float64(v0*v0)+float64(v1*v1))/2)))
			if top <= 0 {
				top = 0.01
			}
			at, n, _ := packMotion(p, v0, v1, top, t >= 8)
			ok := r.fits(p, at, n) && (n == 0 || math.Abs(r.cruise-top) < 0.02+top*1e-3)
			if !ok {
				missed += 8
				if r.inner > 0 {
					top = r.cruise
				}
				top = float64(max(round(top*100), 1)) / 100
				if p.x == 0 && p.y == 0 && p.z != 0 && r.inner > 0 && top > v0+1 && top > v1+1 && top < p.speed-1 {
					if a := round((float64(top*top)-(float64(v0*v0)+float64(v1*v1))/2)/p.length/10) * 10; a > 0 {
						m.zAccel = float64(a)
					}
				}
			}
			m.v = rv
		} else {
			m.v = r.v
		}
	}
	return missed
}

func packMode(f io.ReadSeeker) (int, error) {
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return 0, err
	}
	s, err := openMoveSource(f)
	if err != nil {
		return 0, err
	}
	skip := int64(max(0, s.moves/2-movePackBlock/2))
	at := int64(movesHeaderMin) + int64(len(s.stateIDs))*32 + skip*extMoveStride
	if _, err := f.Seek(at, io.SeekStart); err != nil {
		return 0, err
	}
	s.r.Reset(f)
	s.left -= int(skip)
	rows, _, err := s.block(nil, movePackBlock)
	if err != nil {
		return 0, err
	}
	if len(rows) == 0 {
		return 0, nil
	}
	best, fewest := 0, math.MaxInt
	m := &moveTimer{defs: s.defs, jx: 9, zAccel: 1e9}
	for _, mode := range planModes {
		m.mode, m.v, m.last, m.jx, m.jz, m.je, m.zAccel = mode, rows[0].v, packPlan{}, 9, 0, 0, 1e9
		m.plan(rows, &rows[0])
		if score := m.scoreMotion(rows); score < fewest {
			best, fewest = mode, score
		}
	}
	return best, nil
}

type packJob struct {
	rows  []moveRow
	moves int
	from  moveRow
	coder moveCoder
}

func packRecover(err *error) {
	if p := recover(); p != nil {
		*err = fmt.Errorf("encoder stopped: %v", p)
	}
}

func (s *moveSource) encode(m *movePacker, t *moveTimer, frame func(coder *moveCoder, a, b int) error) error {
	free, parsed, shaped := make(chan *packJob, 3), make(chan *packJob, 1), make(chan *packJob, 1)
	for range cap(free) {
		free <- &packJob{}
	}
	stop := make(chan struct{})
	var work sync.WaitGroup
	defer work.Wait()
	defer close(stop)
	work.Add(2)
	send := func(to chan *packJob, job *packJob) bool {
		select {
		case to <- job:
			return true
		case <-stop:
			return false
		}
	}
	var parseErr, shapeErr error
	go func() {
		defer work.Done()
		defer close(parsed)
		defer packRecover(&parseErr)
		for k, done := 0, 0; done < s.moves; k++ {
			var job *packJob
			select {
			case job = <-free:
			case <-stop:
				return
			}
			if job.rows, job.moves, parseErr = s.block(job.rows, int(transferBlockSize(k))); parseErr != nil {
				return
			}
			done += job.moves
			if !send(parsed, job) {
				return
			}
		}
	}()
	go func() {
		defer work.Done()
		defer close(shaped)
		defer packRecover(&shapeErr)
		for job := range parsed {
			m.restart(job.coder.out)
			job.from = m.prev
			from := &job.from
			for i := range job.rows {
				m.geometry(from, &job.rows[i])
				from = &job.rows[i]
			}
			m.prev = *from
			job.coder.resume(&m.moveCoder)
			if !send(shaped, job) {
				return
			}
		}
	}()
	for job := range shaped {
		t.resume(&job.coder)
		t.plan(job.rows, &job.from)
		t.motion(job.rows)
		if err := frame(&t.moveCoder, job.moves, len(job.rows)); err != nil {
			return err
		}
		job.coder.out = t.out
		free <- job
	}
	return errors.Join(parseErr, shapeErr)
}

func packable(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	s, err := openMoveSource(f)
	if err != nil {
		return err
	}
	const (
		limPos   = uint32(0x461c4000)
		limDe    = uint32(0x459c4000)
		limMm3   = uint32(0x49742400)
		limTime  = uint32(0x47435000)
		limVel   = uint32(0x47c35000)
		limClear = uint32(0x47c35000)
		expInf   = uint32(0x7f800000)
		absMask  = uint32(0x7fffffff)
	)
	checkBuf := func(b []byte) bool {
		le := binary.LittleEndian
		for len(b) >= extMoveStride {
			if le.Uint32(b[8:])&absMask >= limPos ||
				le.Uint32(b[12:])&absMask >= limPos ||
				le.Uint32(b[16:])&absMask >= limPos ||
				le.Uint32(b[20:])&absMask >= limDe ||
				le.Uint32(b[36:])&absMask >= limMm3 ||
				le.Uint32(b[40:])&absMask >= limTime ||
				le.Uint32(b[52:])&absMask >= limVel ||
				le.Uint32(b[0:]) >= 1<<29 ||
				le.Uint32(b[44:]) >= 1<<29 {
				return false
			}
			if cu := le.Uint32(b[56:]) & absMask; cu >= limClear && cu <= expInf {
				return false
			}
			b = b[extMoveStride:]
		}
		return true
	}
	workers := 1
	if s.moves > 262144 {
		workers = min(runtime.GOMAXPROCS(0), 8)
	}
	if workers == 1 {
		for n := 0; s.left > 0; s.left -= n {
			n = min(s.left, movePackBlock)
			if _, err := io.ReadFull(s.r, s.buf[:n*extMoveStride]); err != nil {
				return fmt.Errorf("move stream moves: %w", err)
			}
			if !checkBuf(s.buf[:n*extMoveStride]) {
				return errUnpackable
			}
		}
		return nil
	}
	baseOff := int64(movesHeaderMin) + int64(len(s.stateIDs))*32
	chunkMoves := (s.moves + workers - 1) / workers
	errs := make([]error, workers)
	var failed atomic.Bool
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		start := w * chunkMoves
		if start >= s.moves {
			break
		}
		end := min(start+chunkMoves, s.moves)
		wg.Add(1)
		go func(idx, from, to int) {
			defer wg.Done()
			buf := make([]byte, movePackBlock*extMoveStride)
			off := baseOff + int64(from)*extMoveStride
			for left := to - from; left > 0 && !failed.Load(); {
				n := min(left, movePackBlock)
				bytes := n * extMoveStride
				if _, err := f.ReadAt(buf[:bytes], off); err != nil {
					errs[idx] = fmt.Errorf("move stream moves: %w", err)
					failed.Store(true)
					return
				}
				if !checkBuf(buf[:bytes]) {
					errs[idx] = errUnpackable
					failed.Store(true)
					return
				}
				off += int64(bytes)
				left -= n
			}
		}(w, start, end)
	}
	wg.Wait()
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

func encodeMovePack(src io.Reader, dst io.Writer, flush func() error) error {
	f, ok := src.(io.ReadSeeker)
	if !ok {
		return errUnpackable
	}
	mode, err := packMode(f)
	if err != nil {
		return err
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	s, err := openMoveSource(f)
	if err != nil {
		return err
	}
	le := binary.LittleEndian
	copy(s.head, movePackMagic)
	le.PutUint32(s.head[40:], uint32(len(s.defs)))
	le.PutUint32(s.head[56:], movePackBlock)
	le.PutUint32(s.head[60:], uint32(mode))
	if err := writeAll(dst, s.head); err != nil {
		return err
	}
	frame := func(coder *moveCoder, a, b int) error {
		body := coder.finish()
		le.PutUint32(coder.out[0:], uint32(a))
		le.PutUint32(coder.out[4:], uint32(b))
		le.PutUint32(coder.out[8:], uint32(len(body)))
		if err := writeAll(dst, coder.out); err != nil {
			return err
		}
		return flush()
	}
	m := newMovePacker(s.defs)
	if err := s.encode(m, newMoveTimer(mode, s.defs), frame); err != nil {
		return err
	}
	m.start()
	return m.tail(s, frame)
}

func (m *movePacker) tail(s *moveSource, frame func(coder *moveCoder, a, b int) error) error {
	c, le := &m.ctx, binary.LittleEndian
	table := make([]byte, s.layers*16+s.meta)
	if _, err := io.ReadFull(s.r, table); err != nil {
		return fmt.Errorf("move stream layers: %w", err)
	}
	id, first, z := 0, 0, 0
	for i := 0; i < s.layers; i++ {
		l := table[i*16:]
		nid, nfirst := int(le.Uint32(l)), int(le.Uint64(l[4:]))
		m.num(c.layerID, nid-id)
		m.num(c.layerFirst, nfirst-first)
		v := le.Uint32(l[12:])
		n, whole := packWhole(v, 1e6, 1)
		if m.flag(c.layerWhole, whole) {
			m.num(c.layerZ, n-z)
			z = n
		} else {
			m.raw(32, v)
		}
		id, first = nid, nfirst
	}
	for _, b := range table[s.layers*16:] {
		m.tree(c.meta, 8, int(b))
	}
	return frame(&m.moveCoder, s.layers, s.meta)
}

type pack2Seg struct {
	start int
	end   int
	first bool
}

func readRowAt(f io.ReaderAt, baseOff int64, idx int, stateIDs []uint32) (moveRow, int, int, error) {
	var raw [extMoveStride]byte
	if _, err := f.ReadAt(raw[:], baseOff+int64(idx)*extMoveStride); err != nil {
		return moveRow{}, noClearance, 0, err
	}
	le := binary.LittleEndian
	id := le.Uint32(raw[48:])
	if int(id) >= len(stateIDs) {
		id = 0
	}
	r := moveRow{
		line:   le.Uint32(raw[0:]),
		flags:  le.Uint32(raw[4:]),
		layer:  le.Uint32(raw[44:]),
		state:  stateIDs[id],
		feed:   packNear(le.Uint32(raw[24:]), 1000, feedUnit),
		width:  packNear(le.Uint32(raw[28:]), 1e5, 1),
		height: packNear(le.Uint32(raw[32:]), 1e5, 1),
		mm3:    le.Uint32(raw[36:]),
		x:      round(float(le.Uint32(raw[8:])) * 1000),
		y:      round(float(le.Uint32(raw[12:])) * 1000),
		z:      round(float(le.Uint32(raw[16:])) * 1000),
		de:     round(float(le.Uint32(raw[20:])) * 1e5),
		v:      round(float(le.Uint32(raw[52:])) * 100),
	}
	clr, lastClr := noClearance, 0
	if cv := float(le.Uint32(raw[56:])); cv == cv {
		clr = round(cv * 500)
		lastClr = clr
	}
	return r, clr, lastClr, nil
}

func alignSegStart(f io.ReaderAt, baseOff int64, idx, total int) (int, error) {
	if idx <= 0 {
		return 0, nil
	}
	if idx >= total {
		return total, nil
	}
	var probe [4 * extMoveStride]byte
	avail := min(4, total-idx+1)
	if _, err := f.ReadAt(probe[:avail*extMoveStride], baseOff+int64(idx-1)*extMoveStride); err != nil {
		return 0, err
	}
	le := binary.LittleEndian
	for k := 0; k < avail; k++ {
		if le.Uint32(probe[k*extMoveStride+4:])&0x80 == 0 {
			return idx + k, nil
		}
	}
	return idx, nil
}

func (m *movePacker) resetSegment(initProbs []uint32) {
	copy(m.probs, initProbs)
	for i := range m.stateIDs {
		m.stateIDs[i] = int32(i)
	}
	m.states = len(m.defs)
	clear(m.past)
	clear(m.sequences)
	clear(m.corners)
	for i := range m.keyed {
		clear(m.keyed[i])
	}
	m.rows, m.match, m.matched, m.trail = 0, -1, 0, 0
	m.near = [3]int{}
	m.prev, m.before = moveRow{}, 0
	m.prevBead, m.prevBeadW, m.prevBeadH = 0, 0, 0
	m.d = [4][3]int{}
	m.lastZ = 0
	m.xyPick = [16]packPick{}
	m.minorPick = [16]packPick{}
	m.zPick = [32]packPick{}
	m.flagsRecent, m.stateRecent = packRecent{}, packRecent{}
	m.defRecent = [8]packRecent{}
	m.valueRecent = [3]packRecent{}
	m.retractRecent, m.flowRecent = packRecent{}, packRecent{}
	m.caps = [2]float64{}
	m.flow = [32]float64{}
	m.area = 2.405281875
	m.start()
}

func (m *moveTimer) resetSegment(initProbs []uint32) {
	copy(m.probs, initProbs)
	clear(m.hv)
	m.rows = 0
	m.twinPick = packPick{}
	m.jx, m.jz, m.je, m.zAccel = 9, 0, 0, 1e9
	m.last = packPlan{}
	m.v, m.late = 0, 0
	m.clear, m.lastClear = noClearance, 0
	m.missed = 0
}

func encodePack2Segment(f io.ReaderAt, baseOff int64, defs [][8]uint32, stateIDs []uint32, seg pack2Seg, m *movePacker, t *moveTimer, initPack, initTimer []uint32, buf []byte, rows []moveRow, br *bufio.Reader) ([]byte, []moveRow, error) {
	le := binary.LittleEndian
	m.resetSegment(initPack)
	t.resetSegment(initTimer)
	var seed [68]byte
	if seg.start > 0 {
		from, clr, lastClr, err := readRowAt(f, baseOff, seg.start-1, stateIDs)
		if err != nil {
			return nil, rows, err
		}
		m.prev = from
		m.before = from.flags
		t.v = from.v
		t.clear = clr
		t.lastClear = lastClr
		le.PutUint32(seed[0:], from.line)
		le.PutUint32(seed[4:], from.flags)
		le.PutUint32(seed[8:], from.layer)
		le.PutUint32(seed[12:], from.state)
		le.PutUint32(seed[16:], from.feed)
		le.PutUint32(seed[20:], from.width)
		le.PutUint32(seed[24:], from.height)
		le.PutUint32(seed[28:], from.mm3)
		le.PutUint32(seed[32:], uint32(int32(from.x)))
		le.PutUint32(seed[36:], uint32(int32(from.y)))
		le.PutUint32(seed[40:], uint32(int32(from.z)))
		le.PutUint32(seed[44:], uint32(int32(from.de)))
		le.PutUint32(seed[48:], uint32(int32(from.v)))
		le.PutUint32(seed[52:], uint32(int32(clr)))
		le.PutUint32(seed[56:], uint32(int32(lastClr)))
		le.PutUint64(seed[60:], math.Float64bits(m.area))
	} else {
		nc := int32(noClearance)
		le.PutUint32(seed[52:], uint32(nc))
		le.PutUint64(seed[60:], math.Float64bits(m.area))
	}
	segMoves := seg.end - seg.start
	sr := io.NewSectionReader(f, baseOff+int64(seg.start)*extMoveStride, int64(segMoves)*extMoveStride)
	br.Reset(sr)
	s := &moveSource{
		r:        br,
		moves:    segMoves,
		left:     segMoves,
		defs:     defs,
		stateIDs: stateIDs,
		buf:      buf,
	}
	out := make([]byte, 16, 16+68+segMoves/8)
	out = append(out, seed[:]...)
	blocks := 0
	for k, done := 0, 0; done < segMoves; k++ {
		sz := movePackBlock
		if seg.first {
			sz = int(transferBlockSize(k))
		}
		var n int
		var err error
		rows, n, err = s.block(rows, sz)
		if err != nil {
			return nil, rows, err
		}
		from := m.prev
		prev := &from
		for i := range rows {
			m.geometry(prev, &rows[i])
			prev = &rows[i]
		}
		m.prev = *prev
		t.resume(&m.moveCoder)
		t.plan(rows, &from)
		t.motion(rows)
		body := t.finish()
		m.out = t.out
		out = le.AppendUint32(out, uint32(n))
		out = le.AppendUint32(out, uint32(len(rows)))
		out = le.AppendUint32(out, uint32(len(body)))
		out = append(out, body...)
		m.start()
		done += n
		blocks++
	}
	le.PutUint32(out[0:], uint32(seg.start))
	le.PutUint32(out[4:], uint32(segMoves))
	le.PutUint32(out[8:], uint32(blocks))
	le.PutUint32(out[12:], uint32(len(out)-16))
	return out, rows, nil
}

func encodeMovePack2(src io.Reader, dst io.Writer, flush func() error) error {
	f, ok := src.(io.ReadSeeker)
	if !ok {
		return errUnpackable
	}
	ra, ok := src.(io.ReaderAt)
	if !ok {
		return errUnpackable
	}
	mode, err := packMode(f)
	if err != nil {
		return err
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	s, err := openMoveSource(f)
	if err != nil {
		return err
	}
	le := binary.LittleEndian
	copy(s.head, movePack2Magic)
	le.PutUint32(s.head[40:], uint32(len(s.defs)))
	le.PutUint32(s.head[56:], movePackBlock)
	le.PutUint32(s.head[60:], uint32(mode))
	if err := writeAll(dst, s.head); err != nil {
		return err
	}
	stateBytes := make([]byte, len(s.defs)*32)
	for i, d := range s.defs {
		for k := 0; k < 8; k++ {
			le.PutUint32(stateBytes[i*32+k*4:], d[k])
		}
	}
	if err := writeAll(dst, stateBytes); err != nil {
		return err
	}
	baseOff := int64(movesHeaderMin) + int64(len(s.stateIDs))*32
	var segs []pack2Seg
	if s.moves > 0 {
		firstEnd := s.moves
		if s.moves > movePackBlock*2 {
			firstEnd, err = alignSegStart(ra, baseOff, movePackBlock, s.moves)
			if err != nil {
				return err
			}
		}
		segs = append(segs, pack2Seg{start: 0, end: firstEnd, first: true})
		for cur := firstEnd; cur < s.moves; {
			next := min(cur+movePack2Seg, s.moves)
			if next < s.moves {
				next, err = alignSegStart(ra, baseOff, next, s.moves)
				if err != nil {
					return err
				}
				if next <= cur {
					next = min(cur+movePack2Seg, s.moves)
				}
			}
			segs = append(segs, pack2Seg{start: cur, end: next})
			cur = next
		}
	}
	m0 := newMovePacker(s.defs)
	t0 := newMoveTimer(mode, s.defs)
	initPack := make([]uint32, len(m0.probs))
	copy(initPack, m0.probs)
	initTimer := make([]uint32, len(t0.probs))
	copy(initTimer, t0.probs)
	br0 := bufio.NewReaderSize(nil, 256<<10)
	var rows0 []moveRow
	if len(segs) > 0 {
		var seg0 []byte
		seg0, rows0, err = encodePack2Segment(ra, baseOff, s.defs, s.stateIDs, segs[0], m0, t0, initPack, initTimer, s.buf, rows0, br0)
		if err != nil {
			return err
		}
		if err := writeAll(dst, seg0); err != nil {
			return err
		}
		if err := flush(); err != nil {
			return err
		}
	}
	if len(segs) > 1 {
		rest := segs[1:]
		workers := min(runtime.GOMAXPROCS(0), 8, len(rest))
		type segRes struct {
			idx  int
			data []byte
			err  error
		}
		jobs := make(chan int, len(rest))
		for i := range rest {
			jobs <- i
		}
		close(jobs)
		results := make(chan segRes, workers*2)
		var wg sync.WaitGroup
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func(w int) {
				defer wg.Done()
				var wm *movePacker
				var wt *moveTimer
				var wbuf []byte
				var wrows []moveRow
				var wbr *bufio.Reader
				if w == 0 {
					wm, wt, wbuf, wrows, wbr = m0, t0, s.buf, rows0, br0
				} else {
					wm = newMovePacker(s.defs)
					wt = newMoveTimer(mode, s.defs)
					wbuf = make([]byte, movePackBlock*extMoveStride)
					wbr = bufio.NewReaderSize(nil, 256<<10)
				}
				for idx := range jobs {
					var data []byte
					var err error
					data, wrows, err = encodePack2Segment(ra, baseOff, s.defs, s.stateIDs, rest[idx], wm, wt, initPack, initTimer, wbuf, wrows, wbr)
					results <- segRes{idx: idx, data: data, err: err}
				}
			}(w)
		}
		go func() {
			wg.Wait()
			close(results)
		}()
		pending := make(map[int][]byte, workers*2)
		nextWrite := 0
		var firstErr error
		for res := range results {
			if res.err != nil {
				if firstErr == nil {
					firstErr = res.err
				}
				continue
			}
			if firstErr != nil {
				continue
			}
			pending[res.idx] = res.data
			for {
				data, ok := pending[nextWrite]
				if !ok {
					break
				}
				delete(pending, nextWrite)
				if err := writeAll(dst, data); err != nil {
					firstErr = err
					break
				}
				if err := flush(); err != nil {
					firstErr = err
					break
				}
				nextWrite++
			}
		}
		if firstErr != nil {
			return firstErr
		}
	}
	tailOff := baseOff + int64(s.moves)*extMoveStride
	if _, err := f.Seek(tailOff, io.SeekStart); err != nil {
		return err
	}
	s.r.Reset(f)
	m0.resetSegment(initPack)
	return m0.tail(s, func(coder *moveCoder, a, b int) error {
		body := coder.finish()
		le.PutUint32(coder.out[0:], uint32(a))
		le.PutUint32(coder.out[4:], uint32(b))
		le.PutUint32(coder.out[8:], uint32(len(body)))
		if err := writeAll(dst, coder.out); err != nil {
			return err
		}
		coder.start()
		return flush()
	})
}
