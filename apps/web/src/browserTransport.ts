// One HTTPS ticket authenticates a standalone WebTransport session. The hub
// opens /ws only after failure and never replays uncertain input.
type Offer = { ticket: string; url: string; pin: string | null; name: string };
const encoder = new TextEncoder();

export async function readLines(stream: ReadableStream<Uint8Array>, receive: (line: string) => void) {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let partial = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw Error('stream ended');
    const lines = (partial + decoder.decode(value, { stream: true })).split('\n');
    partial = lines.pop()!;
    if (partial.length > 9 << 20) throw Error('oversize frame');
    for (const line of lines) receive(line);
  }
}

export class BrowserTransport {
  readyState: number = WebSocket.CONNECTING;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  private readonly controller = new AbortController();
  private wt?: WebTransport;
  private input?: WritableStreamDefaultWriter<Uint8Array>;
  private timer?: number;
  private sent = 0;
  private acknowledged = 0;
  private lastAck = 0;
  private pending: number[] = [];
  private bytes = 0;
  private received = { t: 0, e: 0 };
  private pingStarted?: number;
  private name = '';
  private lastPong = -Infinity;
  private sample?: { name: string; ms: number };

  constructor(mode: 'summary' | 'delta') {
    this.timer = window.setTimeout(() => this.close(), 10_000);
    void this.connect(mode).catch(() => this.close());
  }

  get measurement() {
    return this.readyState === WebSocket.OPEN && performance.now() - this.lastPong < 8_000 ? this.sample : undefined;
  }

  close() {
    if (this.controller.signal.aborted) return;
    this.readyState = WebSocket.CLOSED;
    this.controller.abort();
    window.clearTimeout(this.timer);
    this.wt?.close();
    this.onclose?.();
  }

  private write(frame: string) {
    if (this.controller.signal.aborted) return;
    void this.input!.write(encoder.encode(frame + '\n')).catch(() => this.close());
  }

  send(data: string) {
    const frame = 'i' + (++this.sent) + ':' + data;
    if (!this.pending.length) this.lastAck = performance.now();
    this.pending.push(frame.length);
    this.bytes += frame.length;
    this.write(frame);
    if (this.bytes > 1 << 20 || this.pending.length > 256) this.close();
  }

  private heartbeat = () => {
    const now = performance.now();
    if ((this.pingStarted !== undefined && now - this.pingStarted > 6_000) ||
        (this.pending.length && now - this.lastAck > 6_000)) return this.close();
    if (this.pingStarted === undefined) {
      this.pingStarted = now;
      this.write('ping');
    }
    this.timer = window.setTimeout(this.heartbeat, 2_000);
  };

  private receive(frame: string, terminal: boolean) {
    if (this.controller.signal.aborted) return;
    if (!terminal && frame === 'pong' && this.pingStarted !== undefined) {
      this.lastPong = performance.now();
      this.sample = { name: this.name, ms: Math.round(this.lastPong - this.pingStarted) };
      this.pingStarted = undefined;
      return;
    }
    if (!terminal && frame.startsWith('a')) {
      const n = Number(frame.slice(1));
      if (!Number.isSafeInteger(n) || n > this.sent || n < this.acknowledged) return this.close();
      if (n === this.acknowledged) return;
      this.lastAck = performance.now();
      while (this.acknowledged < n) {
        this.bytes -= this.pending.shift()!;
        this.acknowledged++;
      }
      return;
    }
    const lane = terminal ? 't' : 'e';
    const split = frame.indexOf(':');
    if (frame[0] !== lane || split < 2 || Number(frame.slice(1, split)) !== this.received[lane] + 1) return this.close();
    this.write(lane + ++this.received[lane]);
    this.onmessage?.({ data: frame.slice(split + 1) });
  }

  private async connect(mode: string) {
    const { signal } = this.controller;
    const response = await fetch('/_rodeo/ticket?progress=' + mode, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal,
    });
    if (!response.ok) throw Error('WebTransport unavailable');
    const { ticket, url, pin, name }: Offer = await response.json();
    signal.throwIfAborted();
    if (!/^[\w-]{43}$/.test(ticket) || !url) throw Error('Invalid offer');
    this.name = name;
    const wt = this.wt = new WebTransport(url, pin ? {
      serverCertificateHashes: [{ algorithm: 'sha-256', value: Uint8Array.from(atob(pin), c => c.charCodeAt(0)) }],
    } : {});
    const fail = () => this.close();
    void wt.closed.then(fail, fail);
    await wt.ready;
    const stream = await wt.createBidirectionalStream();
    this.input = stream.writable.getWriter();
    await this.input.write(encoder.encode(ticket));
    const terminal = await wt.incomingUnidirectionalStreams.getReader().read();
    if (terminal.done || signal.aborted) return fail();
    const start = (source: ReadableStream<Uint8Array>, isTerminal: boolean) => new Promise<void>((resolve, reject) => {
      let ready = false;
      void readLines(source, line => {
        if (ready) return this.receive(line, isTerminal);
        if (line !== 'ready') throw Error('invalid stream');
        ready = true;
        resolve();
      }).catch(err => { reject(err); fail(); });
    });
    await Promise.all([start(stream.readable, false), start(terminal.value, true)]);
    if (signal.aborted) return;
    window.clearTimeout(this.timer);
    this.write('on');
    this.readyState = WebSocket.OPEN;
    this.heartbeat();
    this.onopen?.();
  }
}
