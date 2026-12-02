import { bytesToBinaryString, parseHeaders } from './emailParserSource.js';

const MIN_WASM_BYTES = 1024;
const MAX_WASM_BYTES = 4 * 1024 * 1024;
let wasmModule;
let kernel;

export function configureEmailMimeWasm(module) {
  wasmModule = module;
  kernel = undefined;
}

export function withEmailMimeBytes(raw, parse) {
  if (!wasmModule) return undefined;
  const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw)
    : ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
    : null;
  if (!bytes || bytes.length < MIN_WASM_BYTES || bytes.length > MAX_WASM_BYTES) return undefined;

  kernel ??= new WebAssembly.Instance(wasmModule).exports;
  return withBuffer(bytes.length * 2, (ptr) => {
    view(ptr, bytes.length).set(bytes);
    return parse(range(ptr, bytes.length), ptr + bytes.length);
  });
}

function withBuffer(length, use) {
  const ptr = kernel.mime_alloc(length);
  try {
    return use(ptr);
  } finally {
    kernel.mime_dealloc(ptr, length);
  }
}

function view(ptr, length) {
  return new Uint8Array(kernel.memory.buffer, ptr, length);
}

function range(ptr, length) {
  return { ptr, length };
}

export function mimeBinaryString({ ptr, length }, onlyHtml = false) {
  const bytes = view(ptr, length);
  return onlyHtml && !bytes.includes(60) ? '' : bytesToBinaryString(bytes);
}

export function splitMimeHeaders({ ptr, length }) {
  const end = kernel.header_end(ptr, length);
  if (end === length) return { headers: {}, body: range(ptr, length) };
  const size = view(ptr + end, 1)[0] === 13 ? 4 : 2;
  return {
    headers: parseHeaders(mimeBinaryString(range(ptr, end))),
    body: range(ptr + end + size, length - end - size),
  };
}

export function decodeMimeTransfer({ ptr, length }, encoding, scratch) {
  if (encoding === 'quoted-printable') return view(scratch, kernel.decode_qp(ptr, length, scratch));
  if (encoding !== 'base64') return view(ptr, length);
  const written = kernel.decode_base64(ptr, length, scratch);
  return written < 0 ? new TextEncoder().encode(mimeBinaryString(range(ptr, length))) : view(scratch, written);
}

export function* splitMimeParts({ ptr, length }, boundary) {
  const delimiter = '--' + boundary;
  const delimiterPtr = kernel.mime_alloc(delimiter.length);
  try {
    view(delimiterPtr, delimiter.length).set(Uint8Array.from(delimiter, (char) => char.charCodeAt(0)));
    let cursor = 0;
    let part = -1;
    while (cursor < length) {
      const match = kernel.find_boundary(ptr + cursor, length - cursor, delimiterPtr, delimiter.length);
      if (!match) break;
      const line = cursor + (match & 0x7fffffff) - 1;
      const bytes = view(ptr, length);
      let partEnd = line - 1;
      if (bytes[partEnd - 1] === 13) partEnd -= 1;
      if (part >= 0 && partEnd > part) yield normalizedPart(ptr + part, partEnd - part);

      const newline = view(ptr, length).indexOf(10, line);
      cursor = newline < 0 ? length : newline + 1;
      part = match < 0 ? -1 : cursor;
    }
  } finally {
    kernel.mime_dealloc(delimiterPtr, delimiter.length);
  }
}

function normalizedPart(ptr, length) {
  // Defer normalization until the parser actually visits this part.
  return (parse) => withBuffer(length, (normalized) => {
    const written = kernel.copy_lf(ptr, length, normalized);
    return parse(range(normalized, written));
  });
}
