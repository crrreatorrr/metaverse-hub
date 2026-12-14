// A small fake of the Web Audio API: enough for the hub's audio engine, with a hand-driven clock.

export class FakeParam {
  value: number;
  events: { kind: string; value: number; time: number }[] = [];
  constructor(value = 1) {
    this.value = value;
  }
  setValueAtTime(value: number, time: number): this {
    this.events.push({ kind: 'set', value, time });
    this.value = value;
    return this;
  }
  linearRampToValueAtTime(value: number, time: number): this {
    this.events.push({ kind: 'ramp', value, time });
    this.value = value;
    return this;
  }
  setTargetAtTime(value: number, time: number): this {
    this.events.push({ kind: 'target', value, time });
    this.value = value;
    return this;
  }
  cancelScheduledValues(): this {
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
}

export class FakeGain extends FakeNode {
  gain = new FakeParam(1);
}

export class FakeSource extends FakeNode {
  buffer: { duration: number; tag: string } | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  playbackRate = new FakeParam(1);
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  offset = 0;
  stoppedAt: number | null = null;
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
    this.onended?.();
  }
}

export class FakePanner extends FakeNode {
  panningModel = 'equalpower';
  distanceModel = 'inverse';
  refDistance = 1;
  maxDistance = 10000;
  rolloffFactor = 1;
  positionX = new FakeParam(0);
  positionY = new FakeParam(0);
  positionZ = new FakeParam(0);
}

export class FakeFilter extends FakeNode {
  type = 'lowpass';
  frequency = new FakeParam(350);
  Q = new FakeParam(1);
}

export class FakeCompressor extends FakeNode {
  threshold = new FakeParam(-24);
  knee = new FakeParam(30);
  ratio = new FakeParam(12);
  attack = new FakeParam(0.003);
  release = new FakeParam(0.25);
}

export class FakeContext {
  currentTime = 0;
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  sources: FakeSource[] = [];
  destination = new FakeNode(this, 'destination');
  listener = {
    positionX: new FakeParam(0), positionY: new FakeParam(0), positionZ: new FakeParam(0),
    forwardX: new FakeParam(0), forwardY: new FakeParam(0), forwardZ: new FakeParam(-1),
    upX: new FakeParam(0), upY: new FakeParam(1), upZ: new FakeParam(0),
  };
  resumes = 0;
  suspends = 0;
  /** Seconds of decoded audio per file, keyed by the fetched bytes' tag. */
  durations = new Map<string, number>();
  createGain(): FakeGain {
    return new FakeGain(this, 'gain');
  }
  createBufferSource(): FakeSource {
    return new FakeSource(this, 'source');
  }
  createPanner(): FakePanner {
    return new FakePanner(this, 'panner');
  }
  createBiquadFilter(): FakeFilter {
    return new FakeFilter(this, 'filter');
  }
  createDynamicsCompressor(): FakeCompressor {
    return new FakeCompressor(this, 'compressor');
  }
  resume(): Promise<void> {
    this.resumes++;
    this.state = 'running';
    return Promise.resolve();
  }
  suspend(): Promise<void> {
    this.suspends++;
    this.state = 'suspended';
    return Promise.resolve();
  }
  decodeAudioData(bytes: ArrayBuffer): Promise<{ duration: number; tag: string }> {
    const tag = new TextDecoder().decode(bytes);
    return Promise.resolve({ duration: this.durations.get(tag) ?? 1, tag });
  }
  /** Live (started, not ended) sources with a given buffer tag prefix. */
  playing(prefix = ''): FakeSource[] {
    return this.sources.filter((s) => s.stoppedAt === null && (s.buffer?.tag ?? '').includes(prefix));
  }
}

/** fetchBytes for the engine: the URL itself becomes the "audio data", so tests can see which file played. */
export function fakeFetch(fetched: string[] = []): (url: string) => Promise<ArrayBuffer> {
  return (url: string) => {
    fetched.push(url);
    const bytes = new TextEncoder().encode(url);
    return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  };
}

export const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
