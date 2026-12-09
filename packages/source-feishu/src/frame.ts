/**
 * The frame Feishu's long connection sends both ways (`pbbp2.Frame`, a
 * protobuf message), encoded and decoded by hand: only these fields exist.
 *
 * ```
 * Frame  { uint64 SeqID = 1; uint64 LogID = 2; int32 service = 3; int32 method = 4;
 *          repeated Header headers = 5; string payload_encoding = 6;
 *          string payload_type = 7; bytes payload = 8; string LogIDNew = 9 }
 * Header { string key = 1; string value = 2 }
 * ```
 */

export interface FeishuFrame {
  seqId: bigint
  logId: bigint
  service: number
  /** 0: control (ping, pong); 1: data (an event). */
  method: number
  headers: Array<{ key: string; value: string }>
  payloadEncoding?: string
  payloadType?: string
  payload?: Uint8Array
  logIdNew?: string
}

export const FRAME_CONTROL = 0
export const FRAME_DATA = 1

function varint(value: bigint, out: number[]): void {
  let rest = BigInt.asUintN(64, value)
  while (rest >= 0x80n) {
    out.push(Number(rest & 0x7fn) | 0x80)
    rest >>= 7n
  }
  out.push(Number(rest))
}

function key(field: number, wire: number, out: number[]): void {
  varint(BigInt((field << 3) | wire), out)
}

function bytesField(field: number, bytes: Uint8Array, out: number[]): void {
  key(field, 2, out)
  varint(BigInt(bytes.length), out)
  for (const byte of bytes) out.push(byte)
}

const text = new TextEncoder()
const words = new TextDecoder()

export function encodeFrame(frame: FeishuFrame): Uint8Array {
  const out: number[] = []
  key(1, 0, out); varint(frame.seqId, out)
  key(2, 0, out); varint(frame.logId, out)
  key(3, 0, out); varint(BigInt(frame.service), out)
  key(4, 0, out); varint(BigInt(frame.method), out)
  for (const header of frame.headers) {
    const inner: number[] = []
    bytesField(1, text.encode(header.key), inner)
    bytesField(2, text.encode(header.value), inner)
    bytesField(5, Uint8Array.from(inner), out)
  }
  if (frame.payloadEncoding !== undefined) bytesField(6, text.encode(frame.payloadEncoding), out)
  if (frame.payloadType !== undefined) bytesField(7, text.encode(frame.payloadType), out)
  if (frame.payload !== undefined) bytesField(8, frame.payload, out)
  if (frame.logIdNew !== undefined) bytesField(9, text.encode(frame.logIdNew), out)
  return Uint8Array.from(out)
}

class Reader {
  at = 0
  constructor(private readonly bytes: Uint8Array) {}
  get done(): boolean { return this.at >= this.bytes.length }
  varint(): bigint {
    let result = 0n
    let shift = 0n
    for (;;) {
      if (this.at >= this.bytes.length || shift > 63n) throw new TypeError('a frame ends inside a number')
      const byte = this.bytes[this.at++] ?? 0
      result |= BigInt(byte & 0x7f) << shift
      if ((byte & 0x80) === 0) return result
      shift += 7n
    }
  }
  chunk(): Uint8Array {
    const length = Number(this.varint())
    if (this.at + length > this.bytes.length) throw new TypeError('a frame is cut short')
    const out = this.bytes.subarray(this.at, this.at + length)
    this.at += length
    return out
  }
  skip(wire: number): void {
    if (wire === 0) this.varint()
    else if (wire === 2) this.chunk()
    else if (wire === 1) this.at += 8
    else if (wire === 5) this.at += 4
    else throw new TypeError(`a frame has wire type ${wire}`)
  }
}

function decodeHeader(bytes: Uint8Array): { key: string; value: string } {
  const reader = new Reader(bytes)
  let name = ''
  let value = ''
  while (!reader.done) {
    const tag = Number(reader.varint())
    if (tag >> 3 === 1 && (tag & 7) === 2) name = words.decode(reader.chunk())
    else if (tag >> 3 === 2 && (tag & 7) === 2) value = words.decode(reader.chunk())
    else reader.skip(tag & 7)
  }
  return { key: name, value }
}

/** Reads a frame; throws a TypeError on bytes that are not one. */
export function decodeFrame(bytes: Uint8Array): FeishuFrame {
  const reader = new Reader(bytes)
  const frame: FeishuFrame = { seqId: 0n, logId: 0n, service: 0, method: 0, headers: [] }
  while (!reader.done) {
    const tag = Number(reader.varint())
    const field = tag >> 3
    const wire = tag & 7
    if (wire === 0 && field === 1) frame.seqId = reader.varint()
    else if (wire === 0 && field === 2) frame.logId = reader.varint()
    else if (wire === 0 && field === 3) frame.service = Number(BigInt.asIntN(32, reader.varint()))
    else if (wire === 0 && field === 4) frame.method = Number(BigInt.asIntN(32, reader.varint()))
    else if (wire === 2 && field === 5) frame.headers.push(decodeHeader(reader.chunk()))
    else if (wire === 2 && field === 6) frame.payloadEncoding = words.decode(reader.chunk())
    else if (wire === 2 && field === 7) frame.payloadType = words.decode(reader.chunk())
    else if (wire === 2 && field === 8) frame.payload = Uint8Array.from(reader.chunk())
    else if (wire === 2 && field === 9) frame.logIdNew = words.decode(reader.chunk())
    else reader.skip(wire)
  }
  return frame
}

export function header(frame: FeishuFrame, name: string): string | undefined {
  return frame.headers.find(entry => entry.key === name)?.value
}
