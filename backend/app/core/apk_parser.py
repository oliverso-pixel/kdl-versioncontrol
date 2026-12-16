import struct
import zipfile
from pathlib import Path
from typing import BinaryIO, Dict, Optional, Union

_RES_STRING_POOL_TYPE = 0x0001
_RES_XML_TYPE = 0x0003
_RES_XML_START_ELEMENT_TYPE = 0x0102
_RES_XML_RESOURCE_MAP_TYPE = 0x0180

_ATTR_RES_VERSION_CODE = 0x0101021B
_ATTR_RES_VERSION_NAME = 0x0101021C
_ATTR_RES_VERSION_CODE_MAJOR = 0x01010576

_TYPE_STRING = 0x03
_TYPE_INT_DEC = 0x10
_TYPE_INT_HEX = 0x11


def _read_utf8_len(buf: bytes, pos: int) -> tuple[int, int]:
    first = buf[pos]
    if first & 0x80:
        second = buf[pos + 1]
        return ((first & 0x7F) << 8) | second, pos + 2
    return first, pos + 1


def _read_utf16_len(buf: bytes, pos: int) -> tuple[int, int]:
    first = struct.unpack_from("<H", buf, pos)[0]
    if first & 0x8000:
        second = struct.unpack_from("<H", buf, pos + 2)[0]
        return ((first & 0x7FFF) << 16) | second, pos + 4
    return first, pos + 2


def _parse_string_pool(data: bytes, chunk_start: int, header_size: int) -> list[str]:
    string_count, _style_count, flags, strings_start, _styles_start = struct.unpack_from(
        "<IIIII", data, chunk_start + 8
    )
    is_utf8 = bool(flags & 0x100)
    offsets_base = chunk_start + header_size
    pool_base = chunk_start + strings_start

    strings: list[str] = []
    for idx in range(string_count):
        rel_off = struct.unpack_from("<I", data, offsets_base + idx * 4)[0]
        pos = pool_base + rel_off
        if is_utf8:
            _, pos = _read_utf8_len(data, pos)  # UTF-16 char count
            byte_len, pos = _read_utf8_len(data, pos)
            raw = data[pos:pos + byte_len]
            strings.append(raw.decode("utf-8", errors="replace"))
        else:
            char_len, pos = _read_utf16_len(data, pos)
            raw = data[pos:pos + char_len * 2]
            strings.append(raw.decode("utf-16-le", errors="replace"))
    return strings


def parse_axml_manifest(data: bytes) -> Dict[str, Optional[Union[str, int]]]:
    """Parse AndroidManifest.xml (AXML binary XML) and extract package, versionCode, versionName."""
    if len(data) < 8:
        raise ValueError("Invalid AndroidManifest.xml (too short)")

    root_type, root_header_size, root_size = struct.unpack_from("<HHI", data, 0)
    if root_type != _RES_XML_TYPE:
        raise ValueError(f"Unsupported AndroidManifest.xml header type: 0x{root_type:04x}")

    strings: list[str] = []
    res_ids: list[int] = []
    end = min(len(data), root_size)
    offset = root_header_size

    package_name: Optional[str] = None
    version_code_low: Optional[int] = None
    version_code_major: Optional[int] = None
    version_name: Optional[str] = None

    while offset + 8 <= end:
        chunk_type, header_size, chunk_size = struct.unpack_from("<HHI", data, offset)
        if chunk_size < 8 or offset + chunk_size > end:
            break

        if chunk_type == _RES_STRING_POOL_TYPE:
            strings = _parse_string_pool(data, offset, header_size)
        elif chunk_type == _RES_XML_RESOURCE_MAP_TYPE:
            count = (chunk_size - header_size) // 4
            if count > 0:
                res_ids = list(struct.unpack_from(f"<{count}I", data, offset + header_size))
        elif chunk_type == _RES_XML_START_ELEMENT_TYPE:
            body = offset + header_size
            if body + 20 <= offset + chunk_size:
                _ns_idx, name_idx, attr_start, attr_size, attr_count = struct.unpack_from(
                    "<IIHHH", data, body
                )
                elem_name = strings[name_idx] if 0 <= name_idx < len(strings) else ""
                if elem_name == "manifest":
                    attr_base = body + attr_start
                    for a_idx in range(attr_count):
                        a_off = attr_base + a_idx * attr_size
                        if a_off + 20 > offset + chunk_size:
                            break
                        _a_ns, a_name_idx, a_raw_idx, _v_size, _res0, v_type, v_data = struct.unpack_from(
                            "<IIIHBBI", data, a_off
                        )
                        a_name = strings[a_name_idx] if 0 <= a_name_idx < len(strings) else ""
                        a_res_id = res_ids[a_name_idx] if 0 <= a_name_idx < len(res_ids) else 0

                        str_val: Optional[str] = None
                        if v_type == _TYPE_STRING and 0 <= v_data < len(strings):
                            str_val = strings[v_data]
                        elif 0 <= a_raw_idx < len(strings):
                            str_val = strings[a_raw_idx]

                        int_val: Optional[int] = None
                        if v_type in (_TYPE_INT_DEC, _TYPE_INT_HEX):
                            int_val = struct.unpack("<i", struct.pack("<I", v_data))[0]
                        elif str_val is not None:
                            try:
                                int_val = int(str_val.strip())
                            except ValueError:
                                int_val = None

                        if a_name == "package" and str_val:
                            package_name = str_val.strip()
                        elif a_res_id == _ATTR_RES_VERSION_CODE or a_name == "versionCode":
                            if int_val is not None:
                                version_code_low = int_val
                        elif a_res_id == _ATTR_RES_VERSION_CODE_MAJOR or a_name == "versionCodeMajor":
                            if int_val is not None:
                                version_code_major = int_val
                        elif a_res_id == _ATTR_RES_VERSION_NAME or a_name == "versionName":
                            if str_val is not None:
                                version_name = str_val.strip()
                    break

        offset += chunk_size

    version_code: Optional[int] = version_code_low
    if version_code_low is not None and version_code_major is not None and version_code_major > 0:
        version_code = (version_code_major << 32) | (version_code_low & 0xFFFFFFFF)

    return {
        "package_name": package_name,
        "version_code": version_code,
        "version_name": version_name,
    }


def parse_apk_metadata(source: Union[str, Path, BinaryIO]) -> Dict[str, Optional[Union[str, int]]]:
    """Read AndroidManifest.xml from an APK (path or binary stream) and extract metadata."""
    try:
        with zipfile.ZipFile(source, "r") as zf:
            try:
                manifest_bytes = zf.read("AndroidManifest.xml")
            except KeyError as exc:
                raise ValueError("APK 內找不到 AndroidManifest.xml") from exc
    except zipfile.BadZipFile as exc:
        raise ValueError("無效的 APK（非合法 ZIP 封裝格式）") from exc

    return parse_axml_manifest(manifest_bytes)
