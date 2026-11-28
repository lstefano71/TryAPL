const headerSize = 8;
const maxFrameSize = 16 * 1024 * 1024;
const magic = new Uint8Array([0x52, 0x49, 0x44, 0x45]);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

// Not program output: the input echo (11, 14), or the six-space prompt (3) Dyalog sends instead when its tty output is redirected.
export const isEcho = (type, text) => type === 11 || type === 14 || (type === 3 && /^ *$/.test(text));

function execute(text, trace) {
  const lines = text.replace(/\r\n?/g, "\n");
  return ["Execute", { text: lines.endsWith("\n") ? lines : `${lines}\n`, trace }];
}

export function encodeRide(payload) {
  const body = encoder.encode(typeof payload === "string" ? payload : JSON.stringify(payload));
  const frame = new Uint8Array(headerSize + body.length);
  if (frame.length > maxFrameSize) throw new Error("RIDE frame too large");
  new DataView(frame.buffer).setUint32(0, frame.length);
  frame.set(magic, 4);
  frame.set(body, headerSize);
  return frame;
}

export async function* readRide(readable) {
  const header = new Uint8Array(headerSize);
  let head = 0;
  let body;
  let tail = 0;
  for await (const chunk of readable) {
    let offset = 0;
    while (offset < chunk.length) {
      if (!body) {
        const n = Math.min(headerSize - head, chunk.length - offset);
        header.set(chunk.subarray(offset, offset + n), head);
        head += n;
        offset += n;
        if (head < headerSize) continue;

        const size = new DataView(header.buffer).getUint32(0);
        if (size <= headerSize || size > maxFrameSize ||
            !magic.every((byte, i) => byte === header[i + 4])) {
          throw new Error("Invalid RIDE frame header");
        }
        body = new Uint8Array(size - headerSize);
      }

      const n = Math.min(body.length - tail, chunk.length - offset);
      body.set(chunk.subarray(offset, offset + n), tail);
      tail += n;
      offset += n;
      if (tail === body.length) {
        yield decoder.decode(body);
        head = tail = 0;
        body = undefined;
      }
    }
  }
  if (head) throw new Error("Truncated RIDE frame");
}

export class Ride {
  #writer;
  #pending;
  #prompt = 0;
  #failure;
  #identified = Promise.withResolvers();
  #ended = Promise.withResolvers();
  #version;
  #protocol = false;
  #onEvent;
  #socket;

  constructor(socket, onEvent) {
    this.#socket = socket;
    this.#onEvent = onEvent;
    this.#writer = socket.writable.getWriter();
    this.ready = this.#identified.promise;
    this.ended = this.#ended.promise;
    this.#receive().catch((error) => this.#fail(error));
    this.#send(
      "SupportedProtocols=2", "UsingProtocol=2",
      ["Identify", { apiVersion: 1, identity: 1 }], ["Connect", { remoteId: 2 }],
    ).catch((error) => this.#fail(error));
  }

  async #send(...frames) {
    for (const frame of frames) await this.#writer.write(encodeRide(frame));
  }

  async #receive() {
    for await (const payload of readRide(this.#socket.readable)) {
      if (!this.#protocol) {
        if (payload === "SupportedProtocols=2") continue;
        if (payload !== "UsingProtocol=2") throw new Error(`Unsupported RIDE handshake: ${payload}`);
        this.#protocol = true;
        continue;
      }
      const [name, args] = JSON.parse(payload);
      await this.#receiveMessage(name, args);
      if (this.#version && this.#prompt === 1) this.#identified.resolve(this.#version);
    }
    throw new Error("RIDE connection closed");
  }

  async #receiveMessage(name, args) {
    switch (name) {
      case "ReplyIdentify":
        if (args.Vendor !== "Dyalog Limited" || args.Language !== "APL" ||
            typeof args.version !== "string") {
          throw new Error("RIDE peer is not a Dyalog APL interpreter");
        }
        this.#version = args.version;
        break;
      case "AppendSessionOutput":
        this.#onEvent({ type: "output", text: args.result, kind: args.type });
        if (this.#pending) {
          if (isEcho(args.type, args.result)) this.#pending.started = true;
          else this.#pending.result.output += args.result;
        }
        break;
      case "HadError":
        if (this.#pending) this.#pending.result.error = true;
        this.#onEvent({ type: "language-error" });
        break;
      case "SetPromptType":
        // Closing an editor can produce a second idle prompt after the next Execute is sent.
        if (args.type === 1 && this.#pending && !this.#pending.started) break;
        this.#prompt = args.type;
        if (this.#pending) this.#pending.started = true;
        this.#onEvent({ type: "prompt", prompt: this.#prompt });
        if (this.#prompt === 1 && this.#pending) {
          const pending = this.#pending;
          // Dyalog sometimes reports a StrongInterrupt as blank lines only; say what happened.
          if (pending.interruptedAt !== undefined && pending.result.error &&
              !/\S/.test(pending.result.output.slice(pending.interruptedAt))) {
            pending.result.output += "INTERRUPT\n";
            this.#onEvent({ type: "output", text: "INTERRUPT\n", kind: 5 });
          }
          pending.resolve(pending.result);
          this.#pending = undefined;
        } else if (this.#prompt !== 0 && ![1, 2, 3, 4].includes(this.#prompt)) {
          throw new Error(`Unsupported RIDE prompt ${this.#prompt}; restart the interpreter`);
        }
        break;
      case "OpenWindow":
      case "UpdateWindow":
        if (this.#pending) this.#pending.result.unsupported = true;
        this.#onEvent({ type: "notice", text: `RIDE ${args.debugger ? "tracer" : "editor"} is not available; closing window.` });
        await this.#send(["CloseWindow", { win: args.token }]);
        break;
      case "SysError":
      case "InternalError":
      case "Disconnect":
        throw new Error(`RIDE ${name}: ${args.text ?? args.error_text ?? args.message}`);
    }
  }

  #fail(error) {
    if (this.#failure) return;
    this.#failure = error;
    this.#prompt = 0;
    this.#identified.reject(error);
    this.#pending?.reject(error);
    this.#pending = undefined;
    this.#ended.resolve(error);
  }

  async submit(text, trace = 0) {
    if (this.#failure) throw this.#failure;
    if (this.#prompt !== 1 || this.#pending) throw new Error("Dyalog is not ready for a command");
    const pending = {
      ...Promise.withResolvers(), started: false,
      result: { output: "", error: false, unsupported: false },
    };
    this.#pending = pending;
    this.#prompt = 0;
    this.#send(execute(text, trace)).catch((error) => this.#fail(error));
    return pending.promise;
  }

  async reply(text) {
    if (!this.#pending || ![2, 3, 4].includes(this.#prompt)) {
      throw new Error("Dyalog is not waiting for input");
    }
    this.#prompt = 0;
    await this.#send(execute(text, 0));
  }

  async interrupt() {
    if (!this.#pending) throw new Error("No execution to interrupt");
    this.#pending.interruptedAt ??= this.#pending.result.output.length;
    await this.#send(["StrongInterrupt", {}]);
  }

  async close() {
    this.#fail(new Error("RIDE session disposed"));
    await this.#socket.close();
  }
}
