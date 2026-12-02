use std::{ptr, slice};

// The JS bridge owns each allocation and keeps all input/output ranges within it.
#[unsafe(no_mangle)]
pub extern "C" fn mime_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn mime_dealloc(start: *mut u8, len: usize) {
    unsafe { drop(Box::from_raw(ptr::slice_from_raw_parts_mut(start, len))) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn header_end(start: *const u8, len: usize) -> usize {
    let bytes = unsafe { slice::from_raw_parts(start, len) };
    let mut lf_separator = len;
    for (index, &byte) in bytes.iter().enumerate() {
        if byte != b'\n' {
            continue;
        }
        if index > 0
            && bytes[index - 1] == b'\r'
            && bytes.get(index + 1..index + 3) == Some(b"\r\n")
        {
            return index - 1;
        }
        if lf_separator == len && bytes.get(index + 1) == Some(&b'\n') {
            lf_separator = index;
        }
    }
    lf_separator
}

fn is_js_space(byte: u8) -> bool {
    matches!(byte, b'\t'..=b'\r' | b' ' | 0xa0)
}

// Offset + 1 in low bits, closing delimiter in high bit, zero for no match.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn find_boundary(
    start: *const u8,
    len: usize,
    delimiter: *const u8,
    delimiter_len: usize,
) -> u32 {
    let bytes = unsafe { slice::from_raw_parts(start, len) };
    let delimiter = unsafe { slice::from_raw_parts(delimiter, delimiter_len) };
    let mut offset = 0;
    for mut line in bytes.split(|&byte| byte == b'\n') {
        let next_offset = offset + line.len() + 1;
        while line.first().is_some_and(|&byte| is_js_space(byte)) {
            line = &line[1..];
        }
        if let Some(suffix) = line.strip_prefix(delimiter) {
            if suffix.iter().copied().all(is_js_space) {
                return offset as u32 + 1;
            }
            if suffix
                .strip_prefix(b"--")
                .is_some_and(|tail| tail.iter().copied().all(is_js_space))
            {
                return (offset as u32 + 1) | 0x8000_0000;
            }
        }
        offset = next_offset;
    }
    0
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn copy_lf(start: *const u8, len: usize, output: *mut u8) -> usize {
    let bytes = unsafe { slice::from_raw_parts(start, len) };
    let out = unsafe { slice::from_raw_parts_mut(output, len) };
    let mut written = 0;
    for (index, &byte) in bytes.iter().enumerate() {
        if byte == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
            continue;
        }
        out[written] = byte;
        written += 1;
    }
    written
}

fn hex(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn decode_qp(start: *const u8, len: usize, output: *mut u8) -> usize {
    let bytes = unsafe { slice::from_raw_parts(start, len) };
    let out = unsafe { slice::from_raw_parts_mut(output, len) };
    let mut read = 0;
    let mut compacted = 0;
    while read < len {
        if bytes[read] == b'=' {
            if bytes[read..].starts_with(b"=\r\n") {
                read += 3;
                continue;
            }
            if bytes[read..].starts_with(b"=\n") {
                read += 2;
                continue;
            }
        }
        out[compacted] = bytes[read];
        compacted += 1;
        read += 1;
    }
    read = 0;
    let mut written = 0;
    while read < compacted {
        if out[read] == b'='
            && read + 2 < compacted
            && let (Some(hi), Some(lo)) = (hex(out[read + 1]), hex(out[read + 2]))
        {
            out[written] = hi * 16 + lo;
            written += 1;
            read += 3;
            continue;
        }
        out[written] = out[read];
        read += 1;
        written += 1;
    }
    written
}

fn sextet(byte: u8) -> Option<u32> {
    match byte {
        b'A'..=b'Z' => Some((byte - b'A').into()),
        b'a'..=b'z' => Some((byte - b'a' + 26).into()),
        b'0'..=b'9' => Some((byte - b'0' + 52).into()),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn decode_base64(start: *const u8, len: usize, output: *mut u8) -> i32 {
    let bytes = unsafe { slice::from_raw_parts(start, len) };
    let out = unsafe { slice::from_raw_parts_mut(output, len) };
    let mut bits = 0;
    let mut accumulator = 0;
    let mut pad = 0;
    let mut written = 0;
    for &byte in bytes {
        if is_js_space(byte) {
            continue;
        }
        if byte == b'=' {
            pad += 1;
            continue;
        }
        let Some(value) = sextet(byte) else {
            return -1;
        };
        if pad != 0 {
            return -1;
        }
        accumulator = (accumulator << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out[written] = (accumulator >> bits) as u8;
            written += 1;
        }
    }
    if !matches!((bits, pad), (0, 0) | (4, 0 | 2) | (2, 0 | 1)) {
        return -1;
    }
    written as i32
}
