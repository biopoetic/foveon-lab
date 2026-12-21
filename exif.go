package main

// Pure-Go EXIF APP1 writer for exported JPEGs: preserves capture metadata
// (camera make/model, lens, ISO, shutter speed, aperture, focal length,
// software, timestamp) from X3F/DNG headers into exported JPEGs without
// touching publish.go's privacy-first stripping.

import (
	"bytes"
	"encoding/binary"
	"math"
	"strconv"
	"strings"
)

type exifTag struct {
	id    uint16
	typ   uint16 // 2=ASCII, 3=SHORT, 4=LONG, 5=RATIONAL
	count uint32
	val   []byte
}

func exifASCII(id uint16, s string) exifTag {
	b := append([]byte(s), 0)
	return exifTag{id: id, typ: 2, count: uint32(len(b)), val: b}
}

func exifShort(id uint16, v uint16) exifTag {
	b := make([]byte, 2)
	binary.BigEndian.PutUint16(b, v)
	return exifTag{id: id, typ: 3, count: 1, val: b}
}

func exifLong(id uint16, v uint32) exifTag {
	b := make([]byte, 4)
	binary.BigEndian.PutUint32(b, v)
	return exifTag{id: id, typ: 4, count: 1, val: b}
}

func exifRational(id uint16, num, den uint32) exifTag {
	b := make([]byte, 8)
	binary.BigEndian.PutUint32(b[0:4], num)
	binary.BigEndian.PutUint32(b[4:8], den)
	return exifTag{id: id, typ: 5, count: 1, val: b}
}

func writeIFD(buf *bytes.Buffer, baseOff uint32, tags []exifTag) {
	// Tags must be in ascending tag-ID order per TIFF/EXIF spec.
	for i := 1; i < len(tags); i++ {
		for j := i; j > 0 && tags[j].id < tags[j-1].id; j-- {
			tags[j], tags[j-1] = tags[j-1], tags[j]
		}
	}
	var be = binary.BigEndian
	ifdSize := uint32(2 + len(tags)*12 + 4)
	dataOff := baseOff + ifdSize
	var extra bytes.Buffer

	_ = binary.Write(buf, be, uint16(len(tags)))
	for _, t := range tags {
		_ = binary.Write(buf, be, t.id)
		_ = binary.Write(buf, be, t.typ)
		_ = binary.Write(buf, be, t.count)
		if len(t.val) <= 4 {
			var pad [4]byte
			copy(pad[:], t.val)
			buf.Write(pad[:])
		} else {
			_ = binary.Write(buf, be, dataOff+uint32(extra.Len()))
			extra.Write(t.val)
			if extra.Len()%2 == 1 {
				extra.WriteByte(0)
			}
		}
	}
	_ = binary.Write(buf, be, uint32(0)) // next IFD offset = 0
	buf.Write(extra.Bytes())
}

// parseShutter parses strings like "1/250", "1/250 s", "0.5", "2\"" into num/den.
func parseShutter(s string) (uint32, uint32, bool) {
	s = strings.TrimSpace(strings.TrimSuffix(strings.TrimSuffix(strings.TrimSpace(s), "s"), "\""))
	if s == "" {
		return 0, 0, false
	}
	if a, b, ok := strings.Cut(s, "/"); ok {
		num, err1 := strconv.ParseFloat(strings.TrimSpace(a), 64)
		den, err2 := strconv.ParseFloat(strings.TrimSpace(b), 64)
		if err1 == nil && err2 == nil && num > 0 && den > 0 {
			return uint32(math.Round(num)), uint32(math.Round(den)), true
		}
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil && f > 0 {
		if f >= 1 {
			return uint32(math.Round(f * 10)), 10, true
		}
		return 1, uint32(math.Round(1 / f)), true
	}
	return 0, 0, false
}

// buildPhotoEXIF constructs an EXIF APP1 payload ("Exif\0\0" + TIFF header +
// IFD0 + ExifSubIFD) from ph's capture metadata. Returns nil if no metadata.
func buildPhotoEXIF(ph *Photo, software string) []byte {
	if ph == nil {
		return nil
	}
	get := func(k string) string {
		if ph.props != nil {
			if v := strings.TrimSpace(ph.props[k]); v != "" {
				return v
			}
		}
		if ph.Info != nil {
			return strings.TrimSpace(ph.Info[k])
		}
		return ""
	}
	make_ := get("CAMMANUF")
	model := get("CAMMODEL")
	if model == "" {
		model = strings.TrimSpace(ph.Camera)
	}
	if make_ == "" && ph.Kind == "x3f" {
		make_ = "SIGMA"
	}
	lens := get("LENS")
	isoStr := get("ISO")
	shStr := get("SH_DESC")
	apStr := strings.TrimPrefix(strings.ToLower(get("AP_DESC")), "f/")
	flStr := strings.TrimSuffix(strings.ToLower(get("FLENGTH")), "mm")

	var sub []exifTag
	if num, den, ok := parseShutter(shStr); ok {
		sub = append(sub, exifRational(0x829A, num, den)) // ExposureTime
	}
	if ap, err := strconv.ParseFloat(strings.TrimSpace(apStr), 64); err == nil && ap > 0 {
		sub = append(sub, exifRational(0x829D, uint32(math.Round(ap*10)), 10)) // FNumber
	}
	if iso, err := strconv.Atoi(isoStr); err == nil && iso > 0 && iso <= 65535 {
		sub = append(sub, exifShort(0x8827, uint16(iso))) // ISOSpeedRatings
	}
	if fl, err := strconv.ParseFloat(strings.TrimSpace(flStr), 64); err == nil && fl > 0 {
		sub = append(sub, exifRational(0x920A, uint32(math.Round(fl*10)), 10)) // FocalLength
	}
	if lens != "" {
		sub = append(sub, exifASCII(0xA434, lens)) // LensModel
	}

	var ifd0 []exifTag
	if make_ != "" {
		ifd0 = append(ifd0, exifASCII(0x010F, make_))
	}
	if model != "" {
		ifd0 = append(ifd0, exifASCII(0x0110, model))
	}
	if software != "" {
		ifd0 = append(ifd0, exifASCII(0x0131, software))
	}
	if len(ifd0) == 0 && len(sub) == 0 {
		return nil
	}

	// Build TIFF body: 8-byte header + IFD0 + optional ExifSubIFD.
	// First compute IFD0 size with placeholder ExifIFDPointer if sub is non-empty.
	if len(sub) > 0 {
		ifd0 = append(ifd0, exifLong(0x8769, 0))
	}
	var probe bytes.Buffer
	writeIFD(&probe, 8, append([]exifTag(nil), ifd0...))
	subOff := uint32(8 + probe.Len())
	if len(sub) > 0 {
		for i := range ifd0 {
			if ifd0[i].id == 0x8769 {
				ifd0[i] = exifLong(0x8769, subOff)
			}
		}
	}

	var tiff bytes.Buffer
	tiff.Write([]byte{'M', 'M', 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08})
	writeIFD(&tiff, 8, ifd0)
	if len(sub) > 0 {
		writeIFD(&tiff, subOff, sub)
	}
	out := make([]byte, 0, 6+tiff.Len())
	out = append(out, "Exif\x00\x00"...)
	out = append(out, tiff.Bytes()...)
	return out
}

// jpegWithEXIF inserts an EXIF APP1 payload right after SOI (0xFF 0xD8).
func jpegWithEXIF(jpg, exifPayload []byte) []byte {
	if len(jpg) < 2 || jpg[0] != 0xFF || jpg[1] != 0xD8 || len(exifPayload) == 0 || len(exifPayload) > 65533 {
		return jpg
	}
	seg := make([]byte, 4+len(exifPayload))
	seg[0], seg[1] = 0xFF, 0xE1
	binary.BigEndian.PutUint16(seg[2:4], uint16(len(exifPayload)+2))
	copy(seg[4:], exifPayload)
	out := make([]byte, 0, len(jpg)+len(seg))
	out = append(out, jpg[:2]...)
	out = append(out, seg...)
	return append(out, jpg[2:]...)
}
