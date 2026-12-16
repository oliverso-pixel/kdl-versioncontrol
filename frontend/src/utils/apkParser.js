/* global DecompressionStream */
// Pure-browser APK AndroidManifest.xml parser (ZIP Central Directory + AXML binary XML).
// Falls back cleanly via thrown error if browser lacks DecompressionStream('deflate-raw').

const RES_STRING_POOL_TYPE = 0x0001;
const RES_XML_TYPE = 0x0003;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;

const ATTR_RES_VERSION_CODE = 0x0101021b;
const ATTR_RES_VERSION_NAME = 0x0101021c;
const ATTR_RES_VERSION_CODE_MAJOR = 0x01010576;

const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;

const textDecoderUtf8 = new TextDecoder('utf-8');
const textDecoderUtf16 = new TextDecoder('utf-16le');

function readUtf8Len(bytes, pos) {
  const first = bytes[pos];
  if (first & 0x80) {
    const second = bytes[pos + 1];
    return [((first & 0x7f) << 8) | second, pos + 2];
  }
  return [first, pos + 1];
}

function readUtf16Len(view, pos) {
  const first = view.getUint16(pos, true);
  if (first & 0x8000) {
    const second = view.getUint16(pos + 2, true);
    return [((first & 0x7fff) << 16) | second, pos + 4];
  }
  return [first, pos + 2];
}

function parseStringPool(bytes, view, chunkStart, headerSize) {
  const stringCount = view.getUint32(chunkStart + 8, true);
  const flags = view.getUint32(chunkStart + 16, true);
  const stringsStart = view.getUint32(chunkStart + 20, true);
  const isUtf8 = Boolean(flags & 0x100);
  const offsetsBase = chunkStart + headerSize;
  const poolBase = chunkStart + stringsStart;

  const strings = new Array(stringCount);
  for (let i = 0; i < stringCount; i += 1) {
    const relOff = view.getUint32(offsetsBase + i * 4, true);
    let pos = poolBase + relOff;
    if (isUtf8) {
      [, pos] = readUtf8Len(bytes, pos); // UTF-16 char length
      const [byteLen, nextPos] = readUtf8Len(bytes, pos);
      strings[i] = textDecoderUtf8.decode(bytes.subarray(nextPos, nextPos + byteLen));
    } else {
      const [charLen, nextPos] = readUtf16Len(view, pos);
      strings[i] = textDecoderUtf16.decode(bytes.subarray(nextPos, nextPos + charLen * 2));
    }
  }
  return strings;
}

export function parseAxmlManifest(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8) {
    throw new Error('AndroidManifest.xml 檔案過短');
  }

  const rootType = view.getUint16(0, true);
  const rootHeaderSize = view.getUint16(2, true);
  const rootSize = view.getUint32(4, true);
  if (rootType !== RES_XML_TYPE) {
    throw new Error(`無效的 AXML 標頭: 0x${rootType.toString(16)}`);
  }

  let strings = [];
  let resIds = [];
  const end = Math.min(bytes.byteLength, rootSize);
  let offset = rootHeaderSize;

  let packageName = null;
  let versionCodeLow = null;
  let versionCodeMajor = null;
  let versionName = null;

  while (offset + 8 <= end) {
    const chunkType = view.getUint16(offset, true);
    const headerSize = view.getUint16(offset + 2, true);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkSize < 8 || offset + chunkSize > end) break;

    if (chunkType === RES_STRING_POOL_TYPE) {
      strings = parseStringPool(bytes, view, offset, headerSize);
    } else if (chunkType === RES_XML_RESOURCE_MAP_TYPE) {
      const count = Math.floor((chunkSize - headerSize) / 4);
      resIds = new Array(count);
      for (let i = 0; i < count; i += 1) {
        resIds[i] = view.getUint32(offset + headerSize + i * 4, true);
      }
    } else if (chunkType === RES_XML_START_ELEMENT_TYPE) {
      const body = offset + headerSize;
      if (body + 20 <= offset + chunkSize) {
        const nameIdx = view.getInt32(body + 4, true);
        const attrStart = view.getUint16(body + 8, true);
        const attrSize = view.getUint16(body + 10, true);
        const attrCount = view.getUint16(body + 12, true);
        const elemName = nameIdx >= 0 && nameIdx < strings.length ? strings[nameIdx] : '';
        if (elemName === 'manifest') {
          const attrBase = body + attrStart;
          for (let a = 0; a < attrCount; a += 1) {
            const aOff = attrBase + a * attrSize;
            if (aOff + 20 > offset + chunkSize) break;
            const aNameIdx = view.getInt32(aOff + 4, true);
            const aRawIdx = view.getInt32(aOff + 8, true);
            const vType = bytes[aOff + 15];
            const vData = view.getUint32(aOff + 16, true);
            const vSigned = view.getInt32(aOff + 16, true);

            const aName = aNameIdx >= 0 && aNameIdx < strings.length ? strings[aNameIdx] : '';
            const aResId = aNameIdx >= 0 && aNameIdx < resIds.length ? resIds[aNameIdx] : 0;

            let strVal = null;
            if (vType === TYPE_STRING && vData < strings.length) {
              strVal = strings[vData];
            } else if (aRawIdx >= 0 && aRawIdx < strings.length) {
              strVal = strings[aRawIdx];
            }

            let intVal = null;
            if (vType === TYPE_INT_DEC || vType === TYPE_INT_HEX) {
              intVal = vSigned;
            } else if (strVal !== null && /^-?\d+$/.test(strVal.trim())) {
              intVal = Number.parseInt(strVal.trim(), 10);
            }

            if (aName === 'package' && strVal) {
              packageName = strVal.trim();
            } else if (aResId === ATTR_RES_VERSION_CODE || aName === 'versionCode') {
              if (intVal !== null && !Number.isNaN(intVal)) versionCodeLow = intVal;
            } else if (aResId === ATTR_RES_VERSION_CODE_MAJOR || aName === 'versionCodeMajor') {
              if (intVal !== null && !Number.isNaN(intVal)) versionCodeMajor = intVal;
            } else if (aResId === ATTR_RES_VERSION_NAME || aName === 'versionName') {
              if (strVal !== null) versionName = strVal.trim();
            }
          }
          break;
        }
      }
    }
    offset += chunkSize;
  }

  let versionCode = versionCodeLow;
  if (versionCodeLow !== null && versionCodeMajor !== null && versionCodeMajor > 0) {
    versionCode = versionCodeMajor * 0x100000000 + (versionCodeLow >>> 0);
  }

  return { packageName, versionCode, versionName };
}

async function inflateRaw(compressedBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser lacks DecompressionStream');
  }
  const stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

export async function parseApkInBrowser(file) {
  if (!file || typeof file.slice !== 'function') {
    throw new Error('無效的檔案物件');
  }

  // 1. Read tail up to 65KB to locate End of Central Directory (0x06054b50)
  const tailSize = Math.min(file.size, 65536 + 22);
  const tailBuf = await file.slice(file.size - tailSize, file.size).arrayBuffer();
  const tailBytes = new Uint8Array(tailBuf);
  const tailView = new DataView(tailBuf);

  let eocdOffset = -1;
  for (let i = tailBytes.length - 22; i >= 0; i -= 1) {
    if (tailView.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('無法定位 APK ZIP 目錄 (EOCD)');
  }

  const cdSize = tailView.getUint32(eocdOffset + 12, true);
  const cdOffset = tailView.getUint32(eocdOffset + 16, true);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || cdOffset + cdSize > file.size) {
    throw new Error('不支援的 ZIP64 或損壞的 APK 結構');
  }

  // 2. Scan Central Directory for "AndroidManifest.xml"
  const cdBuf = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdBytes = new Uint8Array(cdBuf);
  const cdView = new DataView(cdBuf);

  let manifestEntry = null;
  let pos = 0;
  while (pos + 46 <= cdBytes.length) {
    if (cdView.getUint32(pos, true) !== 0x02014b50) break;
    const method = cdView.getUint16(pos + 10, true);
    const compressedSize = cdView.getUint32(pos + 20, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    const localHeaderOffset = cdView.getUint32(pos + 42, true);
    const entryName = textDecoderUtf8.decode(cdBytes.subarray(pos + 46, pos + 46 + nameLen));

    if (entryName === 'AndroidManifest.xml') {
      manifestEntry = { method, compressedSize, localHeaderOffset };
      break;
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  if (!manifestEntry) {
    throw new Error('APK 內找不到 AndroidManifest.xml');
  }

  // 3. Read Local File Header + compressed payload of AndroidManifest.xml only
  const lfhBuf = await file
    .slice(manifestEntry.localHeaderOffset, manifestEntry.localHeaderOffset + 30)
    .arrayBuffer();
  const lfhView = new DataView(lfhBuf);
  if (lfhView.getUint32(0, true) !== 0x04034b50) {
    throw new Error('無效的 Local File Header');
  }
  const lfhNameLen = lfhView.getUint16(26, true);
  const lfhExtraLen = lfhView.getUint16(28, true);
  const dataStart = manifestEntry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
  const payloadBuf = await file
    .slice(dataStart, dataStart + manifestEntry.compressedSize)
    .arrayBuffer();

  let manifestBytes;
  if (manifestEntry.method === 0) {
    manifestBytes = new Uint8Array(payloadBuf);
  } else if (manifestEntry.method === 8) {
    manifestBytes = await inflateRaw(payloadBuf);
  } else {
    throw new Error(`不支援的 ZIP 壓縮方式: ${manifestEntry.method}`);
  }

  return parseAxmlManifest(manifestBytes);
}
