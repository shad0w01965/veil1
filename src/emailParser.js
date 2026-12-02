import { extractCode } from '../public/js/verification-code.js';
import { decodeBodyWithCharset, decodeMimeHeader, decodeTransferEncodingToBytes } from './emailParserDecoding.js';
import { decodeMimeTransfer, mimeBinaryString, splitMimeHeaders, splitMimeParts, withEmailMimeBytes } from './emailMimeWasm.js';
import { guessHtmlFromRaw, hasHtmlTagPair, stripHtml, textToHtml } from './emailParserHtml.js';
import {
  getBoundary,
  getDispositionType,
  getMimeType,
  normalizeContentId,
  normalizeRawEmailSource,
  splitHeadersAndBody,
  splitMultipart,
} from './emailParserSource.js';

export { decodeMimeHeader } from './emailParserDecoding.js';

const EMPTY_BODY = Object.freeze({ text: '', html: '' });
const EMPTY_MESSAGE = Object.freeze({
  headers: {},
  subject: '',
  from: '',
  to: '',
  text: '',
  html: '',
  inlineAttachments: [],
});

export function parseEmailBody(raw) {
  const source = normalizeRawEmailSource(raw);
  if (!source) return { ...EMPTY_BODY };
  const { headers, body } = splitHeadersAndBody(source);
  return parseEntity(headers, body);
}

export function parseEmailMessage(raw) {
  return withEmailMimeBytes(raw, parseMessageSource) ?? parseMessageSource(normalizeRawEmailSource(raw));
}

function parseMessageSource(source, scratch) {
  if (!source) return { ...EMPTY_MESSAGE, headers: {}, inlineAttachments: [] };
  const { headers, body } = splitEntityHeaders(source, scratch);
  const inlineAttachments = [];
  const parsed = parseEntity(headers, body, inlineAttachments, scratch);
  return buildParsedMessage(headers, parsed, inlineAttachments);
}

function buildParsedMessage(headers, parsed, inlineAttachments) {
  return {
    headers,
    subject: decodeMimeHeader(headers.subject || ''),
    from: decodeMimeHeader(headers.from || ''),
    to: decodeMimeHeader(headers.to || ''),
    text: parsed.text || '',
    html: parsed.html || '',
    inlineAttachments,
  };
}

function splitEntityHeaders(source, scratch) {
  return scratch === undefined ? splitHeadersAndBody(source) : splitMimeHeaders(source);
}

function parseEntity(headers, body, inlineAttachments = [], scratch, depth = 0) {
  const contentTypeRaw = headers['content-type'] || '';
  const contentType = contentTypeRaw.toLowerCase();
  if (!contentType.startsWith('multipart/')) {
    return parseSingleEntity({ headers, body, contentTypeRaw, contentType, inlineAttachments, scratch });
  }
  if (scratch !== undefined && depth >= 4) {
    return parseEntity(headers, mimeBinaryString(body), inlineAttachments);
  }
  return parseMultipartEntity({ body, boundary: getBoundary(contentTypeRaw), inlineAttachments, scratch, depth });
}

function parseSingleEntity({ headers, body, contentTypeRaw, contentType, inlineAttachments, scratch }) {
  const transferEncoding = (headers['content-transfer-encoding'] || '').toLowerCase().trim();
  const rawBytes = scratch === undefined ? decodeTransferEncodingToBytes(body, transferEncoding)
    : decodeMimeTransfer(body, transferEncoding, scratch);
  const decoded = decodeBodyWithCharset(rawBytes, contentType);
  const guessedHtml = guessHtmlFromRaw(decoded || (scratch === undefined ? body : mimeBinaryString(body, true)));
  const isHtml = contentType.includes('text/html');
  const isText = contentType.includes('text/plain') || !contentType;
  addInlineAttachment({ headers, contentTypeRaw, isHtml, isText, rawBytes, inlineAttachments, scratch });
  if (isHtml) return { text: isText ? decoded : '', html: guessedHtml || decoded };
  if (guessedHtml) return { text: isText ? decoded : '', html: guessedHtml };
  return { text: isText ? decoded : '', html: isHtml ? decoded : '' };
}

function addInlineAttachment({ headers, contentTypeRaw, isHtml, isText, rawBytes, inlineAttachments, scratch }) {
  const contentId = normalizeContentId(headers['content-id'] || '');
  if (!contentId || rawBytes.length === 0 || isHtml || isText) return;
  inlineAttachments.push({
    contentId,
    contentType: getMimeType(contentTypeRaw),
    disposition: getDispositionType(headers['content-disposition'] || ''),
    bytes: scratch === undefined ? rawBytes : rawBytes.slice(),
  });
}

function parseMultipartEntity({ body, boundary, inlineAttachments, scratch, depth }) {
  let result = { ...EMPTY_BODY };
  if (boundary) {
    const parts = scratch === undefined ? splitMultipart(body, boundary) : splitMimeParts(body, boundary);
    for (const part of parts) {
      const parsed = scratch === undefined ? parseMultipartPart(part, inlineAttachments)
        : part((source) => parseMultipartPart(source, inlineAttachments, scratch, depth + 1));
      result = mergeEntityResult(result, parsed);
      if (result.text && result.html) break;
    }
  }
  const rawHtml = result.html || (scratch === undefined ? body : mimeBinaryString(body, true));
  return finalizeEntityResult(result, rawHtml);
}

function parseMultipartPart(part, inlineAttachments, scratch, depth) {
  const { headers, body } = splitEntityHeaders(part, scratch);
  const contentType = (headers['content-type'] || '').toLowerCase();
  if (contentType.includes('rfc822-headers')) return { ...EMPTY_BODY };
  if (contentType.startsWith('message/rfc822')) {
    return parseEmailBody(scratch === undefined ? body : mimeBinaryString(body));
  }
  return parseEntity(headers, body, inlineAttachments, scratch, depth);
}

function mergeEntityResult(result, source) {
  return {
    text: result.text || source.text || '',
    html: result.html || source.html || '',
  };
}

function finalizeEntityResult(result, body) {
  const html = result.html || guessHtmlFromRaw(body) || (hasHtmlTagPair(body) ? body : '');
  return {
    text: result.text,
    html: html || (result.text ? textToHtml(result.text) : ''),
  };
}

export function extractVerificationCode({ subject = '', text = '', html = '' } = {}) {
  const content = `${String(subject || '')} ${String(text || '')} ${stripHtml(html)}`;
  return extractCode(content) || '';
}
