// HDR / Dolby Vision flagging (pure helpers, every platform). The player shows what the media
// really is when the desktop engine probed it (desktop/media.cjs reports `hdr`); elsewhere, and on
// the title page, the provider's catalog hints ("4K HDR", "DV", get_vod_info video.color_transfer).
// Flags: 'Dolby Vision' | 'HDR10+' | 'HDR10' | 'HLG' | '' (SDR or unknown). The probe rules match
// desktop/media.cjs dynamicRange (tests/unit/hdr.test.cjs runs both on the same samples).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayHdr = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ROOT = typeof globalThis !== 'undefined' ? globalThis : this;
  var DOLBY_VISION = 'Dolby Vision', HDR10_PLUS = 'HDR10+', HDR10 = 'HDR10', HLG = 'HLG';
  var FLAGS = Object.freeze([DOLBY_VISION, HDR10_PLUS, HDR10, HLG]);
  var SDR_LABEL = 'SDR';
  var DOLBY_VISION_TAGS = ['dvh1', 'dvhe', 'dav1', 'dva1'];
  var PQ = 'smpte2084', ARIB_HLG = 'arib-std-b67';

  // Title words, strongest first. Word boundaries keep DVD, DVB, DVR, Dvorak, "HDRip"-style
  // words and "HDTV" out; "SDR" is never a hint.
  var TITLE_RULES = [
    { flag: DOLBY_VISION, re: /\bdolby[\s._-]*vision\b|\bdovi\b|\bDV\b/i },
    { flag: HDR10_PLUS, re: /\bHDR[\s._-]?10(?:\+|[\s._-]?plus\b)/i },
    { flag: HDR10, re: /\bHDR[\s._-]?10\b|\bUHD[\s._-]?HDR\b|\bHDR\b/i },
    { flag: HLG, re: /\bHLG\b/i },
  ];

  function lower(v) { return String(v == null ? '' : v).toLowerCase(); }
  function sideTypes(list) { return (Array.isArray(list) ? list : []).map(function (d) { return String(d && d.side_data_type || ''); }); }

  /** Canonical flag for any spelling ('dv', 'Dolby Vision', 'hdr10plus', 'pq', …); '' when none. */
  function label(flag) {
    var s = lower(flag).replace(/[\s._-]+/g, '');
    if (!s) return '';
    if (s === 'dolbyvision' || s === 'dv' || s === 'dovi') return DOLBY_VISION;
    if (s === 'hdr10+' || s === 'hdr10plus') return HDR10_PLUS;
    if (s === 'hdr10' || s === 'hdr' || s === 'pq' || s === PQ) return HDR10;
    if (s === 'hlg' || s === 'aribstdb67') return HLG;
    return '';
  }
  function isHdr(flag) { return label(flag) !== ''; }

  // One ffprobe video stream (+ the decoded frames ffprobe listed for it).
  function classifyStream(stream, frames) {
    if (!stream) return '';
    if (sideTypes(stream.side_data_list).some(function (t) { return /^DOVI configuration record/i.test(t); })) return DOLBY_VISION;
    if (DOLBY_VISION_TAGS.indexOf(lower(stream.codec_tag_string)) >= 0) return DOLBY_VISION;
    var own = (Array.isArray(frames) ? frames : []).filter(function (f) { return f && (f.media_type === undefined || f.media_type === 'video') && (f.stream_index === undefined || f.stream_index === stream.index); });
    if (own.some(function (f) { return sideTypes(f.side_data_list).some(function (t) { return /SMPTE ?2094-40/i.test(t); }); })) return HDR10_PLUS;
    var trc = lower(stream.color_transfer);
    return trc === PQ ? HDR10 : trc === ARIB_HLG ? HLG : '';
  }
  var PICTURE_CODECS = ['png', 'mjpeg', 'jpeg', 'bmp', 'gif', 'webp', 'tiff'];
  function programmeStream(streams) {
    return (Array.isArray(streams) ? streams : []).filter(function (s) {
      return s && s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic) && PICTURE_CODECS.indexOf(lower(s.codec_name)) < 0;
    })[0] || null;
  }

  /**
   * Flag from probe output: desktop/media.cjs parsed info (`hdr`, or `video.hdr`), the raw ffprobe
   * JSON (`streams` / `frames`), or bare color fields (`colorTransfer`).
   */
  function fromProbe(info) {
    if (!info || typeof info !== 'object') return '';
    if (Array.isArray(info.streams)) return classifyStream(programmeStream(info.streams), info.frames);
    if (typeof info.hdr === 'string') return label(info.hdr);
    if (info.video && typeof info.video.hdr === 'string') return label(info.video.hdr);
    var trc = lower(info.colorTransfer || info.color_transfer || (info.video && (info.video.colorTransfer || info.video.color_transfer)));
    return trc === PQ ? HDR10 : trc === ARIB_HLG ? HLG : '';
  }

  /** Flag hinted by a catalog name ("Dune (2021) 4K DV", "Planet Earth III HDR10+"). */
  function fromTitle(name) {
    var text = String(name == null ? '' : name);
    if (!text) return '';
    for (var i = 0; i < TITLE_RULES.length; i++) if (TITLE_RULES[i].re.test(text)) return TITLE_RULES[i].flag;
    return '';
  }

  /**
   * Flag from get_vod_info: the raw answer (`{ info: { video: { color_transfer } } }`), its `info`
   * object, or the shell's parsed details (`colorTransfer`, `name`). The stream facts win over the name.
   */
  function fromVodInfo(data) {
    if (!data || typeof data !== 'object') return '';
    var info = data.info && typeof data.info === 'object' ? data.info : data;
    var video = info.video && typeof info.video === 'object' ? info.video : null;
    var probed = video ? classifyStream(video, null) : '';
    if (probed) return probed;
    var trc = lower(info.colorTransfer || info.color_transfer);
    if (trc === PQ) return HDR10;
    if (trc === ARIB_HLG) return HLG;
    if (info.hdr) return label(info.hdr);
    var movie = data.movie_data && typeof data.movie_data === 'object' ? data.movie_data : {};
    return fromTitle(info.name || movie.name || info.o_name || '');
  }

  /** True when the screen showing the app can display HDR (CSS Media Queries 5 dynamic-range). */
  function displaySupportsHdr(win) {
    var w = win || ROOT;
    try { return !!(w && typeof w.matchMedia === 'function' && w.matchMedia('(dynamic-range: high)').matches); } catch (e) { return false; }
  }

  return {
    fromProbe: fromProbe, fromTitle: fromTitle, fromVodInfo: fromVodInfo, label: label, isHdr: isHdr,
    displaySupportsHdr: displaySupportsHdr, FLAGS: FLAGS, SDR_LABEL: SDR_LABEL,
  };
});
