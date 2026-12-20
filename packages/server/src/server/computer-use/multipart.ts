export interface MultipartPart {
  name: string;
  filename?: string;
  contentType: string;
  data: Buffer;
}

const CRLF_CRLF = Buffer.from("\r\n\r\n");
const LF_LF = Buffer.from("\n\n");

export function extractMultipartBoundary(contentType: string): string | null {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  return match?.[1] ?? match?.[2] ?? null;
}

/**
 * Parses a multipart/form-data HTTP response body into binary-safe parts. Used to decode
 * POST /v1/desktop/call responses that carry a JSON `result` part alongside raw image parts.
 */
export function parseMultipartFormData(body: Buffer, boundary: string): MultipartPart[] {
  const delimiter = Buffer.from(`--${boundary}`);
  const parts: MultipartPart[] = [];

  let cursor = body.indexOf(delimiter);
  if (cursor < 0) {
    return parts;
  }

  while (cursor >= 0) {
    cursor += delimiter.length;
    // Closing boundary `--<boundary>--`
    if (body[cursor] === 0x2d && body[cursor + 1] === 0x2d) {
      break;
    }
    if (body[cursor] === 0x0d && body[cursor + 1] === 0x0a) {
      cursor += 2;
    } else if (body[cursor] === 0x0a) {
      cursor += 1;
    }

    const nextDelim = body.indexOf(delimiter, cursor);
    if (nextDelim < 0) {
      break;
    }

    let partEnd = nextDelim;
    if (partEnd >= 2 && body[partEnd - 2] === 0x0d && body[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    } else if (partEnd >= 1 && body[partEnd - 1] === 0x0a) {
      partEnd -= 1;
    }

    const slice = body.subarray(cursor, partEnd);
    let headerEnd = slice.indexOf(CRLF_CRLF);
    let sepLen = 4;
    if (headerEnd < 0) {
      headerEnd = slice.indexOf(LF_LF);
      sepLen = 2;
    }
    if (headerEnd >= 0) {
      const headerText = slice.subarray(0, headerEnd).toString("utf8");
      const data = Buffer.from(slice.subarray(headerEnd + sepLen));
      const parsed = parsePartHeaders(headerText);
      if (parsed.name) {
        parts.push({
          name: parsed.name,
          ...(parsed.filename ? { filename: parsed.filename } : {}),
          contentType: parsed.contentType,
          data,
        });
      }
    }

    cursor = nextDelim;
  }

  return parts;
}

function parsePartHeaders(headerText: string): {
  name: string;
  filename?: string;
  contentType: string;
} {
  let name = "";
  let filename: string | undefined;
  let contentType = "application/octet-stream";

  for (const rawLine of headerText.split(/\r?\n/)) {
    const colon = rawLine.indexOf(":");
    if (colon < 0) continue;
    const key = rawLine.slice(0, colon).trim().toLowerCase();
    const value = rawLine.slice(colon + 1).trim();
    if (key === "content-type") {
      contentType = value;
    } else if (key === "content-disposition") {
      const nameMatch = /\bname="([^"]+)"/i.exec(value);
      if (nameMatch?.[1]) name = nameMatch[1];
      const fileMatch = /\bfilename="([^"]+)"/i.exec(value);
      if (fileMatch?.[1]) filename = fileMatch[1];
    }
  }

  return { name, filename, contentType };
}
