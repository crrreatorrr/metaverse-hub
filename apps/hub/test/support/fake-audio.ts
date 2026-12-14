// A small fake of the Web Audio API: enough for the hub's audio engine, with a hand-driven clock.
// AudioParams keep their automation events and evaluate them (set, linear ramp, set-target), so
// tests can read a param's value at any context time.

type ParamEvent = { kind: 'set' | 'ramp' | 'target'; value: number; time: number; tc: number };

export class FakeParam {
  events: ParamEvent[] = [];
  private base: number;
  constructor(value = 1, private readonly clock: () => number = () => 0) {
    this.base = value;
  }
  /** The value at the context's current time. Setting it is setValueAtTime(value, now). */
  get value(): number {
    return this.valueAt(this.clock());
  }
  set value(value: number) {
    if (this.events.length === 0) this.base = value;
    else this.add({ kind: 'set', value, time: this.clock(), tc: 0 });
  }
  setValueAtTime(value: number, time: number): this {
    return this.add({ kind: 'set', value, time, tc: 0 });
  }
  linearRampToValueAtTime(value: number, time: number): this {
    return this.add({ kind: 'ramp', value, time, tc: 0 });
  }
  setTargetAtTime(value: number, time: number, tc: number): this {
    return this.add({ kind: 'target', value, time, tc });
  }
  cancelScheduledValues(time: number): this {
    const kept = this.events.filter((e) => e.time < time);
    if (kept.length === 0 && this.events.length > 0) this.base = this.valueAt(time);
    this.events = kept;
    return this;
  }
  /** Evaluates the automation at time `t`. */
  valueAt(t: number): number {
    let lastT = 0;
    let lastV = this.base;
    let target: ParamEvent | null = null;
    const at = (x: number): number => (target ? target.value + (lastV - target.value) * Math.exp(-(x - lastT) / target.tc) : lastV);
    for (const e of this.events) {
      if (e.time > t) {
        if (e.kind === 'ramp') {
          const from = at(lastT);
          return e.time === lastT ? e.value : from + ((e.value - from) * (t - lastT)) / (e.time - lastT);
        }
        break;
      }
      const now = e.kind === 'target' ? at(e.time) : e.value;
      lastT = e.time;
      lastV = now;
      target = e.kind === 'target' ? e : null;
    }
    return at(t);
  }
  private add(event: ParamEvent): this {
    this.events.push(event);
    this.events.sort((a, b) => a.time - b.time);
    return this;
  }
}

export class FakeNode {
  connections: FakeNode[] = [];
  constructor(readonly context: FakeContext, readonly kind: string) {}
  connect(node: FakeNode): FakeNode {
    this.connections.push(node);
    return node;
  }
  disconnect(): void {
    this.connections = [];
  }
  protected param(value: number): FakeParam {
    return new FakeParam(value, () => this.context.currentTime);
  }
}

export class FakeGain extends FakeNode {
  gain = this.param(1);
}

export class FakeSource extends FakeNode {
  buffer: { duration: number; tag: string } | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  playbackRate = this.param(1);
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  offset = 0;
  stoppedAt: number | null = null;
  ended = false;
  start(at = 0, offset = 0): void {
    this.startedAt = at;
    this.offset = offset;
    this.context.sources.push(this);
  }
  stop(at = 0): void {
    this.stoppedAt = at;
  }
  /** Test helper: the source reached its end (or its stop time). */
  end(): void {
    this.ended = true;
    this.onended?.();
  }
}

export class FakePanner extends FakeNode {
  panningModel = 'equalpower';
  distanceModel = 'inverse';
  refDistance = 1;
  maxDistance = 10000;
  rolloffFactor = 1;
  positionX = this.param(0);
  positionY = this.param(0);
  positionZ = this.param(0);
}

export class FakeFilter extends FakeNode {
  type = 'lowpass';
  frequency = this.param(350);
  Q = this.param(1);
}

export class FakeCompressor extends FakeNode {
  threshold = this.param(-24);
  knee = this.param(30);
  ratio = this.param(12);
  attack = this.param(0.003);
  release = this.param(0.25);
}

export type FakeState = 'suspended' | 'running' | 'closed' | 'interrupted';

export class FakeContext {
  currentTime = 0;
  state: FakeState = 'suspended';
  sources: FakeSource[] = [];
  destination = new FakeNode(this, 'destination');
  listener: Record<string, FakeParam> | LegacyListener;
  resumes = 0;
  suspends = 0;
  /** While true, resume() leaves the state alone (iOS during an interruption). */
  blockResume = false;
  /** Seconds of decoded audio per file, keyed by the fetched bytes' tag. */
  durations = new Map<string, number>();
  /** Tags decodeAudioData rejects (an unsupported format). */
  undecodable = new Set<string>();
  created = { gain: 0, panner: 0, filter: 0, source: 0 };
  private listeners = new Set<() => void>();

  constructor(options: { legacyListener?: boolean } = {}) {
    const p = (v: number): FakeParam => new FakeParam(v, () => this.currentTime);
    this.listener = options.legacyListener
      ? new LegacyListener()
      : { positionX: p(0), positionY: p(0), positionZ: p(0), forwardX: p(0), forwardY: p(0), forwardZ: p(-1), upX: p(0), upY: p(1), upZ: p(0) };
  }
  createGain(): FakeGain {
    this.created.gain++;
    return new FakeGain(this, 'gain');
  }
  createBufferSource(): FakeSource {
    this.created.source++;
    return new FakeSource(this, 'source');
  }
  createPanner(): FakePanner {
    this.created.panner++;
    return new FakePanner(this, 'panner');
  }
  createBiquadFilter(): FakeFilter {
    this.created.filter++;
    return new FakeFilter(this, 'filter');
  }
  createDynamicsCompressor(): FakeCompressor {
    return new FakeCompressor(this, 'compressor');
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === 'statechange') this.listeners.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    if (type === 'statechange') this.listeners.delete(fn);
  }
  get statechangeListeners(): number {
    return this.listeners.size;
  }
  /** Test helper: the browser changes the state (fires statechange). */
  setState(state: FakeState): void {
    this.state = state;
    for (const fn of [...this.listeners]) fn();
  }
  resume(): Promise<void> {
    this.resumes++;
    if (this.state === 'closed') return Promise.reject(new Error('closed'));
    if (!this.blockResume && this.state !== 'running') this.setState('running');
    return Promise.resolve();
  }
  suspend(): Promise<void> {
    this.suspends++;
    if (this.state === 'closed') return Promise.reject(new Error('closed'));
    if (this.state !== 'suspended') this.setState('suspended');
    return Promise.resolve();
  }
  close(): Promise<void> {
    if (this.state !== 'closed') this.setState('closed');
    return Promise.resolve();
  }
  decodeAudioData(bytes: ArrayBuffer): Promise<{ duration: number; tag: string }> {
    const tag = new TextDecoder().decode(bytes);
    if (this.undecodable.has(tag)) return Promise.reject(new Error('EncodingError'));
    return Promise.resolve({ duration: this.durations.get(tag) ?? 1, tag });
  }
  /** Live (started, not stopped, not ended) sources whose buffer tag contains `prefix`. */
  playing(prefix = ''): FakeSource[] {
    return this.sources.filter((s) => s.stoppedAt === null && !s.ended && (s.buffer?.tag ?? '').includes(prefix));
  }
}

/** A listener without AudioParams (Firefox): setPosition / setOrientation only. */
export class LegacyListener {
  calls: string[] = [];
  setPosition(x: number, y: number, z: number): void {
    this.calls.push(`pos ${x},${y},${z}`);
  }
  setOrientation(fx: number, fy: number, fz: number, ux: number, uy: number, uz: number): void {
    this.calls.push(`ori ${fx},${fy},${fz},${ux},${uy},${uz}`);
  }
}

/** fetchBytes for the engine: the URL itself becomes the "audio data", so tests can see which file played. */
export function fakeFetch(fetched: string[] = [], missing: ReadonlySet<string> = new Set()): (url: string) => Promise<ArrayBuffer> {
  return (url: string) => {
    fetched.push(url);
    if (missing.has(url)) return Promise.reject(new Error('HTTP 404'));
    const bytes = new TextEncoder().encode(url);
    return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  };
}

export const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
