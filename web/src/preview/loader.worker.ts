import { unzipSync } from 'fflate';
import { gcodeToStream } from './gcode';
import { MoveShapes, MoveTimes, Rows, type Resume } from './packed';
import { Finisher, type FinishedChunk } from './finish';
import { openWire, wakeWire, type Wire } from './wire';
import { CHUNK, MAGIC, PACKED_MAGIC, TRANSFER_FORM, TRANSFER_MAGIC, allocStates, chunkBuffer, chunkOn, putStates, readHeader, sliceStates, transferBlockSize, readStates, readStatistics, type Header, type LayerRec, type MoveChunk, type States, type StreamMeta } from './format';

const IN_FLIGHT = 4;
const SPLIT_MOVES = 1 << 19;

export type WorkerIn = { url?: string; file?: Blob; shellLayers?: boolean };
export type WorkerOut =
  | { kind: 'header'; header: Header; states: States; bytesTotal: number; port: MessagePort }
  | { kind: 'chunk'; chunk: MoveChunk; states: States | null; statesAt: number; bytes: number } & FinishedChunk
  | { kind: 'done'; layers: LayerRec[]; meta: StreamMeta; ms: number; bytes: number; layerTableMatches: boolean }
  | { kind: 'error'; message: string };

type HelperIn =
  | { kind: 'help'; header: Header; shellLayers: boolean; port: MessagePort }
  | { kind: 'rows'; rows: ArrayBuffer; body: Uint8Array; at: Resume; n: number; start: number; count: number; states: States | null; statesAt: number; bytes: number }
  | { kind: 'end'; layers: LayerRec[]; meta: StreamMeta; ms: number; bytes: number };

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

class Pool<T> {
  private waiting: ((v: T) => void) | null = null;
  constructor(private free: T[]) {}
  take(): T | Promise<T> {
    return this.free.pop() ?? new Promise((resolve) => { this.waiting = resolve; });
  }
  give(v: T) {
    const next = this.waiting;
    this.waiting = null;
    if (next) next(v);
    else this.free.push(v);
  }
}

class Output {
  private buffers: Pool<ArrayBuffer>;
  private finisher: Finisher;
  constructor(private header: Header, states: States, shellLayers: boolean, private port: MessagePort) {
    this.buffers = new Pool(Array.from({ length: IN_FLIGHT }, () => chunkBuffer(header)));
    this.finisher = new Finisher(states, shellLayers);
    port.onmessage = (e: MessageEvent<ArrayBuffer>) => this.buffers.give(e.data);
  }
  async chunk(start: number, count: number) {
    return chunkOn(await this.buffers.take(), this.header, start, count);
  }
  send(chunk: MoveChunk, states: States | null, statesAt: number, bytes: number) {
    const built = this.finisher.chunk(chunk);
    this.port.postMessage({ kind: 'chunk', chunk, ...built, states, statesAt, bytes } satisfies WorkerOut, [chunk.buffer, ...[built.lod, built.coarse].flatMap((m) => [m.pairs.buffer as ArrayBuffer, m.blocks.buffer as ArrayBuffer])]);
  }
  end(layers: LayerRec[], meta: StreamMeta, ms: number, bytes: number) {
    this.port.postMessage({ kind: 'done', ...this.finisher.end(layers, meta), meta, ms, bytes } satisfies WorkerOut);
  }
  fail(message: string) {
    this.port.postMessage({ kind: 'error', message } satisfies WorkerOut);
  }
}

class Helper {
  private worker = new Worker(self.location.href, { type: 'module' });
  private rows = new Pool(Array.from({ length: 3 }, () => new Rows()));
  private broken: Promise<never>;
  private finished: Promise<void>;
  constructor(header: Header, shellLayers: boolean, port: MessagePort, onBroken: () => void) {
    let finish = () => {};
    this.finished = new Promise((resolve) => { finish = resolve; });
    this.broken = new Promise((_, reject) => {
      this.worker.onerror = (e) => { e.preventDefault(); onBroken(); reject(new Error(e.message || 'the preview helper stopped')); };
    });
    this.broken.catch(() => {});
    this.worker.onmessage = (e: MessageEvent<ArrayBuffer | null>) => (e.data ? this.rows.give(new Rows(e.data)) : finish());
    this.send({ kind: 'help', header, shellLayers, port }, [port]);
  }
  private send(m: HelperIn, transfer: Transferable[] = []) {
    this.worker.postMessage(m, transfer);
  }
  take() {
    return Promise.race([this.rows.take(), this.broken]);
  }
  give(rows: Rows, body: Uint8Array, m: Omit<Extract<HelperIn, { kind: 'rows' }>, 'kind' | 'rows' | 'body'>) {
    const own = body.slice();
    this.send({ kind: 'rows', rows: rows.buffer, body: own, ...m }, [rows.buffer, own.buffer]);
  }
  end(layers: LayerRec[], meta: StreamMeta, ms: number, bytes: number) {
    this.send({ kind: 'end', layers, meta, ms, bytes });
    return Promise.race([this.finished, this.broken]);
  }
  stop() {
    this.worker.terminate();
  }
}

let help: ((m: HelperIn) => Promise<void>) | null = null;
function startHelping({ header, shellLayers, port }: Extract<HelperIn, { kind: 'help' }>) {
  const states = allocStates(header.stateCount), times = new MoveTimes(header, states), out = new Output(header, states, shellLayers, port);
  let turn = Promise.resolve();
  const step = async (m: HelperIn) => {
    if (m.kind === 'rows') {
      if (m.states) putStates(states, m.states, m.statesAt);
      const c = await out.chunk(m.start, m.count);
      times.block(m.body, m.at, m.n, new Rows(m.rows), c);
      post(m.rows, [m.rows]);
      out.send(c, m.states, m.statesAt, m.bytes);
    } else if (m.kind === 'end') {
      out.end(m.layers, m.meta, m.ms, m.bytes);
      post(null);
    }
  };
  help = (m) => (turn = turn.then(() => step(m)).catch((err) => { help = async () => {}; out.fail(String(err?.message ?? err)); }));
}

async function open(src: WorkerIn, wire: Wire): Promise<{ stream: ReadableStream<Uint8Array>; total: number; wide: boolean }> {
  let body: ReadableStream<Uint8Array>;
  let total = 0, wide = true;
  if (src.file) {
    const peek = new Uint8Array(await src.file.slice(0, 8).arrayBuffer());
    const magic = String.fromCharCode(...peek);
    if (magic.startsWith('PK') || (magic !== MAGIC && magic !== TRANSFER_MAGIC && magic !== PACKED_MAGIC && !(peek[0] === 0x1f && peek[1] === 0x8b))) {
      let text: string;
      if (magic.startsWith('PK')) {
        const zip = unzipSync(new Uint8Array(await src.file.arrayBuffer()), { filter: (f) => /^Metadata\/plate_\d+\.gcode$/.test(f.name) });
        const name = Object.keys(zip).sort()[0];
        if (!name) throw new Error('no plate G-code in this 3MF');
        text = new TextDecoder().decode(zip[name]);
      } else text = await src.file.text();
      const stream = new Blob([gcodeToStream(text)]);
      return { stream: stream.stream() as ReadableStream<Uint8Array>, total: stream.size, wide };
    }
    body = src.file.stream() as ReadableStream<Uint8Array>;
    total = src.file.size;
  } else {
    const url = new URL(src.url!, self.location.href);
    if (url.pathname.endsWith('/moves')) {
      wide = url.searchParams.get('extended') === '1';
      url.searchParams.set('extended', '1');
      if (typeof DecompressionStream !== 'undefined') url.searchParams.set('raw', '1');
    }
    url.searchParams.set('form', TRANSFER_FORM);
    ({ body, total } = await openWire(url, wire));
  }
  const reader = body.getReader();
  const first = await reader.read();
  let head = first.value ?? new Uint8Array(), ended = first.done;
  while (!ended && head.length < 2) {
    const next = await reader.read();
    ended = next.done;
    if (next.value) {
      const joined = new Uint8Array(head.length + next.value.length);
      joined.set(head);
      joined.set(next.value, head.length);
      head = joined;
    }
  }
  const rest = new ReadableStream<Uint8Array>({
    start(c) {
      if (head.length) c.enqueue(head);
      if (ended) c.close();
    },
    async pull(c) {
      const { value, done } = await reader.read();
      if (done) c.close();
      else c.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  if (head[0] === 0x1f && head[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined')
      throw new Error('Unsupported browser: gzip preview requires Chrome or Edge 109+, Firefox 115+, or Safari 16.4+.');
    return { stream: rest.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>), total: 0, wide };
  }
  return { stream: rest, total, wide };
}

class Bytes {
  buf = new Uint8Array(1 << 20);
  len = 0;
  pos = 0;
  push(b: Uint8Array) {
    if (this.len + b.length > this.buf.length) {
      const keep = this.len - this.pos;
      const cap = Math.max(this.buf.length, (keep + b.length) * 2);
      if (cap > this.buf.length) {
        const next = new Uint8Array(cap);
        next.set(this.buf.subarray(this.pos, this.len), 0);
        this.buf = next;
      } else this.buf.copyWithin(0, this.pos, this.len);
      this.len = keep;
      this.pos = 0;
    }
    this.buf.set(b, this.len);
    this.len += b.length;
  }
  get avail() {
    return this.len - this.pos;
  }
  view(n: number) {
    return new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, n);
  }
}

function untransfer(q: Bytes, first: number, n: number, m: number, t: number, words: number, diffs: Uint32Array, prev: Uint32Array, out: Uint32Array): DataView {
  const b = q.buf, at = q.pos + 8;
  const tokens = new DataView(b.buffer, b.byteOffset + at, 12 * t);
  const lit = at + 12 * t;
  let o = first, li = 0;
  const literal = (count: number) => {
    if (li + count > m) throw new Error('invalid transfer block (literals)');
    for (const end = li + count; li < end; ++li, ++o)
      for (let w = 0, p = lit + li; w < words; ++w, p += 4 * m) diffs[o * words + w] = (b[p] | b[p + m] << 8 | b[p + 2 * m] << 16 | b[p + 3 * m] << 24) >>> 0;
  };
  for (let k = 0; k < t; ++k) {
    literal(tokens.getUint32(k * 4, true));
    const dist = tokens.getUint32((t + k) * 4, true), len = tokens.getUint32((2 * t + k) * 4, true);
    if (!dist || dist > o || o + len > first + n) throw new Error('invalid transfer block (copy)');
    if (dist >= len) diffs.copyWithin(o * words, (o - dist) * words, (o - dist + len) * words);
    else for (let r = 0; r < len; ++r) diffs.copyWithin((o + r) * words, (o + r - dist) * words, (o + r - dist + 1) * words);
    o += len;
  }
  literal(m - li);
  if (o !== first + n) throw new Error('invalid transfer block (moves)');
  for (let i = 0, d = first * words; i < n; ++i)
    for (let w = 0; w < words; ++w, ++d) out[i * words + w] = prev[w] = (prev[w] + diffs[d]) >>> 0;
  return new DataView(out.buffer, 0, n * words * 4);
}

function readMeta(bytes: Uint8Array): StreamMeta {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return { ...value, statistics: readStatistics(value.statistics) };
  } catch {
    return {};
  }
}

let alone = typeof navigator !== 'undefined' && navigator.hardwareConcurrency < 3;

async function run(src: WorkerIn, wire: Wire) {
  let helper: Helper | null = null;
  try {
    await read(src, wire, (header, port) => {
      if (alone || header.moveCount < SPLIT_MOVES || typeof Worker === 'undefined') return null;
      return (helper = new Helper(header, !!src.shellLayers, port, () => { alone = wire.changed = true; }));
    });
  } catch (err) {
    (helper as Helper | null)?.stop();
    throw err;
  }
}

async function read(src: WorkerIn, wire: Wire, split: (header: Header, port: MessagePort) => Helper | null) {
  const t0 = performance.now();
  const { stream, total, wide } = await open(src, wire);
  const reader = stream.getReader();
  const q = new Bytes();
  let received = 0;
  let header: Header | null = null;
  let parsed = 0;
  let stage: 'header' | 'states' | 'moves' | 'layers' | 'meta' | 'end' = 'header';
  const fileLayers: LayerRec[] = [];
  let meta: StreamMeta = {};
  let eof = false;
  let diffs = new Uint32Array(0), last = new Uint32Array(0), records = new Uint32Array(0);
  let block = 0;
  let shapes: MoveShapes | null = null, times: MoveTimes | null = null, rows: Rows | null = null;
  let out: Output | null = null, helper: Helper | null = null;

  const start = (h: Header, states: States) => {
    const { port1, port2 } = new MessageChannel();
    post({ kind: 'header', header: h, states, bytesTotal: total, port: port1 } satisfies WorkerOut, [port1]);
    helper = shapes && split(h, port2);
    if (helper) return;
    out = new Output(h, states, !!src.shellLayers, port2);
    if (shapes) {
      times = new MoveTimes(h, states);
      rows = new Rows();
    }
  };

  const packedBlock = async (body: Uint8Array, n: number, count: number) => {
    const known = shapes!.stateCount, into = helper ? await helper.take() : rows!;
    shapes!.block(body, n, into);
    const states = shapes!.stateCount > known ? sliceStates(shapes!.states, known, shapes!.stateCount) : null;
    if (helper) return helper.give(into, body, { at: shapes!.at, n, start: parsed, count, states, statesAt: known, bytes: received });
    const c = await out!.chunk(parsed, count);
    times!.block(body, shapes!.at, n, into, c);
    out!.send(c, states, known, received);
  };

  const plainBlock = async (h: Header, size: number, n: number, literals: number, copies: number) => {
    const words = h.moveStride / 4, c = await out!.chunk(parsed, n);
    const dv = h.transfer === 1 ? untransfer(q, parsed, n, literals, copies, words, diffs, last, records) : q.view(size);
    for (let i = 0, o = 0; i < n; ++i, o += h.moveStride) {
      c.gcode[i] = dv.getUint32(o, true);
      c.type[i] = dv.getUint8(o + 4);
      c.role[i] = dv.getUint8(o + 5);
      c.extruder[i] = dv.getUint8(o + 6);
      c.cp[i] = dv.getUint8(o + 7);
      c.pos[i * 4] = dv.getFloat32(o + 8, true);
      c.pos[i * 4 + 1] = dv.getFloat32(o + 12, true);
      c.pos[i * 4 + 2] = dv.getFloat32(o + 16, true);
      c.de[i] = dv.getFloat32(o + 20, true);
      c.feed[i] = dv.getFloat32(o + 24, true);
      c.width[i] = dv.getFloat32(o + 28, true);
      c.height[i] = dv.getFloat32(o + 32, true);
      c.mm3[i] = dv.getFloat32(o + 36, true);
      c.time[i] = dv.getFloat32(o + 40, true);
      c.layer[i] = dv.getUint32(o + 44, true);
      const state = dv.getUint32(o + 48, true);
      c.state[i] = state < h.stateCount ? state : 0;
      if (h.extended) {
        c.actual[i] = dv.getFloat32(o + 52, true);
        c.clearance[i] = dv.getFloat32(o + 56, true);
      }
      if (h.oriented) for (let k = 0; k < 3; ++k) c.orientation[i * 3 + k] = dv.getFloat32(o + h.moveStride - 16 + k * 4, true);
    }
    out!.send(c, null, 0, received);
  };

  const flushMoves = async (final: boolean) => {
    const h = header!;
    while (parsed < h.moveCount) {
      const frame = h.transfer === 2;
      if (frame && q.avail < 12) {
        if (final) throw new Error('truncated move stream (moves)');
        return;
      }
      const copied = h.transfer === 1;
      const n = frame ? q.view(4).getUint32(0, true) : Math.min(copied ? transferBlockSize(block) : CHUNK, h.moveCount - parsed);
      if (!n || n > CHUNK || n > h.moveCount - parsed) throw new Error('invalid toolpath block');
      const counts = copied && q.avail >= 8 ? q.view(8) : null;
      const literals = counts?.getUint32(0, true) ?? 0, copies = counts?.getUint32(4, true) ?? 0;
      const size = frame ? 12 + q.view(12).getUint32(8, true) : !copied ? n * h.moveStride : counts ? 8 + 12 * copies + literals * h.moveStride : Infinity;
      if (q.avail < size) {
        if (final) throw new Error('truncated move stream (moves)');
        return;
      }
      if (frame) await packedBlock(q.buf.subarray(q.pos + 12, q.pos + size), q.view(8).getUint32(4, true), n);
      else await plainBlock(h, size, n, literals, copies);
      q.pos += size;
      ++block;
      parsed += n;
    }
  };

  for (;;) {
    if (!eof) {
      const { value, done } = await reader.read();
      if (done) eof = true;
      else {
        q.push(value);
        received += value.length;
      }
    }
    if (stage === 'header' && q.avail >= 64) {
      const dv0 = q.view(64);
      const h = readHeader(dv0);
      if (q.avail < h.headerSize) { if (eof) throw new Error('truncated header'); continue; }
      if (!wide) h.extended = false;
      header = h;
      q.pos += h.headerSize;
      stage = 'states';
    }
    if (stage === 'states' && header?.transfer === 2) {
      shapes = new MoveShapes(header);
      start(header, shapes.states);
      stage = 'moves';
    }
    if (stage === 'states' && header && q.avail >= header.stateCount * header.stateStride) {
      const states = readStates(q.view(header.stateCount * header.stateStride), 0, header);
      q.pos += header.stateCount * header.stateStride;
      if (header.transfer === 1) {
        const words = header.moveStride / 4;
        diffs = new Uint32Array(header.moveCount * words);
        last = new Uint32Array(words);
        records = new Uint32Array(CHUNK * words);
      }
      start(header, states);
      stage = 'moves';
    }
    if (stage === 'moves') {
      await flushMoves(eof);
      if (parsed === header!.moveCount) stage = 'layers';
    }
    if (stage === 'layers' && shapes) {
      const size = q.avail >= 12 ? 12 + q.view(12).getUint32(8, true) : Infinity;
      if (q.avail >= size) {
        const end = shapes.tail(q.buf.subarray(q.pos + 12, q.pos + size), header!.layerCount, header!.metaBytes);
        fileLayers.push(...end.layers);
        meta = readMeta(end.meta);
        stage = 'end';
      }
    } else if (stage === 'layers' && q.avail >= header!.layerCount * header!.layerStride) {
      const h = header!;
      const dv = q.view(h.layerCount * h.layerStride);
      for (let i = 0, o = 0; i < h.layerCount; ++i, o += h.layerStride)
        fileLayers.push({ id: dv.getUint32(o, true), first: Number(dv.getBigUint64(o + 4, true)), z: dv.getFloat32(o + 12, true) });
      q.pos += h.layerCount * h.layerStride;
      stage = 'meta';
    }
    if (stage === 'meta' && q.avail >= header!.metaBytes) {
      const bytes = q.buf.slice(q.pos, q.pos + header!.metaBytes);
      meta = readMeta(bytes);
      stage = 'end';
    }
    if (stage === 'end') break;
    if (eof) throw new Error(`truncated move stream (${stage})`);
  }
  const ms = performance.now() - t0;
  if (helper) await (helper as Helper).end(fileLayers, meta, ms, received);
  else out!.end(fileLayers, meta, ms, received);
}

async function load(src: WorkerIn) {
  for (let left = 3; ; --left) {
    const wire: Wire = { changed: false };
    try { return await run(src, wire); } catch (err) { if (!wire.changed || !left) throw err; }
  }
}

self.onmessage = (e: MessageEvent<WorkerIn | HelperIn | { kind: 'wake' }>) => {
  const m = e.data;
  if (!('kind' in m)) return void load(m).catch((err) => post({ kind: 'error', message: String(err?.message ?? err) } satisfies WorkerOut));
  if (m.kind === 'wake') wakeWire();
  else if (m.kind === 'help') startHelping(m);
  else void help?.(m);
};
