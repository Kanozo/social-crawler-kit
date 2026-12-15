/**
 * lib/platforms/facebook/url-classifier.js
 * =========================
 * Clasificador de URLs de Facebook (replica de reaper.utils.fb_url_classifier).
 *
 * Expone HtmlUrlClassifier.classify(url) → nombre del parser:
 *   "PostParser", "ReelParser", "VideoParser", "GroupParser",
 *   "ProfileParser", "PhotoParser", "HashtagParser", "SearchParser",
 *   "UnknownParser".
 */
const HtmlUrlClassifier = {
  _RESERVED: new Set([
    "groups", "pages", "events", "marketplace", "watch", "gaming",
    "photos", "videos", "reels", "stories", "live", "notifications",
    "messages", "friends", "bookmarks", "saved", "search", "explore",
    "help", "settings", "privacy", "about", "ads", "business",
    "profile.php", "permalink.php", "login", "logout", "share", "hashtag",
    "photo.php", "photo", "video.php",
  ]),

  classify(url) {
    const { path, query } = this._normalize(url);

    if (/^\/hashtag\//i.test(path)) return "HashtagParser";
    if (/^\/reel\/\d+/i.test(path)) return "ReelParser";
    if (/\/videos\/(?:[^/]+\/)*\d+/i.test(path) || /(?:^|&)v=\d+/.test(query)) {
      return "VideoParser";
    }
    if (
      /\/photo(?:s|\.php)?\/?/i.test(path) &&
      (/(?:^|&)fbid=\d+/.test(query) || /\/photos?\/(?:[^/]+\/)?\d+/i.test(path))
    ) {
      return "PhotoParser";
    }
    if (/^\/groups\/[^/]+\/(?:posts|permalink)\//i.test(path)) return "PostParser";
    if (/^\/groups\//i.test(path)) return "GroupParser";
    if (/\/posts\/(?:\d+|pfbid[A-Za-z0-9]+|[^/]+\/\d+)/i.test(path)) return "PostParser";
    if (/\/profile\.php/i.test(path) && /(?:^|&)id=\d+/.test(query)) {
      return "ProfileParser";
    }
    if (/\/story\.php/i.test(path) || /\/permalink\.php/i.test(path)) {
      if (/story_fbid=/.test(query)) return "PostParser";
      if (/(?:^|&)id=\d+/.test(query)) return "PostParser";
    }
    if (/^\/share\/r\//i.test(path)) return "ReelParser";
    if (/^\/share\/p\//i.test(path)) return "PostParser";
    if (/^\/share\/v\//i.test(path)) return "ReelParser";
    if (/^\/share\//i.test(path)) return "PostParser";
    if (/^\/people\/[^/]+\/\d+\/?$/i.test(path)) return "ProfileParser";
    if (/^\/search(?:\/|$)/i.test(path)) return "SearchParser";

    const m = /^\/([A-Za-z0-9._-]+)\/?$/.exec(path);
    if (m && !this._RESERVED.has(m[1].toLowerCase()) && !/^\d+$/.test(m[1])) {
      return "ProfileParser";
    }
    return "UnknownParser";
  },

  _normalize(url) {
    if (!url) return { path: "/", query: "" };
    let clean = String(url).trim().replace(/^http:\/\//i, "https://");
    clean = clean.replace(/^https:\/\/m\.facebook/i, "https://www.facebook");
    clean = clean.replace(/^https:\/\/fb\.com\//i, "https://www.facebook.com/");
    try {
      const u = new URL(clean);
      const queryParams = new URLSearchParams(u.search);
      const tracking = ["__cft__", "__tn__", "mibextid", "app", "rdid", "ref", "__eep__", "sk"]
        .map((t) => t.replace(/_+$/, ""));
      for (const key of [...queryParams.keys()]) {
        if (tracking.some((t) => key.startsWith(t))) queryParams.delete(key);
      }
      const qs = queryParams.toString();
      return { path: u.pathname || "/", query: qs };
    } catch (_) {
      return { path: "/", query: "" };
    }
  },
};