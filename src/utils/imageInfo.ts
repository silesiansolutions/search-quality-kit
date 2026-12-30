export interface ImageInfo {
  width: number;
  height: number;
  type: string;
}

/** Enough for the dimensions of any supported format, including a JPEG with a large EXIF or ICC block. */
export const IMAGE_HEADER_BYTES = 512 * 1024;

const ascii = (bytes: Buffer, start: number, end: number) =>
  bytes.toString("latin1", start, end);

function png(bytes: Buffer): ImageInfo | undefined {
  if (bytes.length < 24 || ascii(bytes, 12, 16) !== "IHDR") return undefined;
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    type: "image/png",
  };
}

function gif(bytes: Buffer): ImageInfo | undefined {
  if (bytes.length < 10) return undefined;
  return {
    width: bytes.readUInt16LE(6),
    height: bytes.readUInt16LE(8),
    type: "image/gif",
  };
}

function jpeg(bytes: Buffer): ImageInfo | undefined {
  let at = 2;
  while (at + 9 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const isFrame =
      marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame)
      return {
        width: bytes.readUInt16BE(at + 7),
        height: bytes.readUInt16BE(at + 5),
        type: "image/jpeg",
      };
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return undefined;
}

function webp(bytes: Buffer): ImageInfo | undefined {
  if (bytes.length < 30) return undefined;
  const type = "image/webp";
  const chunk = ascii(bytes, 12, 16);
  if (chunk === "VP8X")
    return {
      width: bytes.readUIntLE(24, 3) + 1,
      height: bytes.readUIntLE(27, 3) + 1,
      type,
    };
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
      type,
    };
  }
  if (chunk === "VP8 ")
    return {
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff,
      type,
    };
  return undefined;
}

/** Reads the real size and type from the first bytes of a PNG, JPEG, GIF or WebP file. */
export function imageInfo(data: Uint8Array): ImageInfo | undefined {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (ascii(bytes, 0, 8) === "\x89PNG\r\n\x1a\n") return png(bytes);
  if (/^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return gif(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(bytes);
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP")
    return webp(bytes);
  return undefined;
}
