import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";

const C = loadExtension().api.HtmlUrlClassifier;

const CASES = [
  ["https://www.facebook.com/hashtag/cuba", "HashtagParser"],
  ["https://www.facebook.com/reel/1234567890", "ReelParser"],
  ["https://www.facebook.com/watch/?v=987654321", "VideoParser"],
  ["https://www.facebook.com/groups/mi.grupo/posts/111222333", "PostParser"],
  ["https://www.facebook.com/groups/mi.grupo/permalink/111222333/", "PostParser"],
  ["https://www.facebook.com/groups/mi.grupo/", "GroupParser"],
  ["https://www.facebook.com/alguien/posts/pfbidABC123", "PostParser"],
  ["https://www.facebook.com/profile.php?id=100001", "ProfileParser"],
  ["https://www.facebook.com/permalink.php?story_fbid=1&id=2", "PostParser"],
  ["https://www.facebook.com/share/r/AbCdE/", "ReelParser"],
  ["https://www.facebook.com/share/p/AbCdE/", "PostParser"],
  ["https://www.facebook.com/share/v/AbCdE/", "ReelParser"],
  ["https://www.facebook.com/search/top?q=cuba", "SearchParser"],
  ["https://www.facebook.com/alguien", "ProfileParser"],
  ["https://www.facebook.com/marketplace", "UnknownParser"],
  ["https://m.facebook.com/reel/555", "ReelParser"],
  ["http://fb.com/reel/555", "ReelParser"],
  ["https://www.facebook.com/alguien/posts/123?__cft__[0]=zzz&mibextid=abc", "PostParser"],
];

for (const [url, expected] of CASES) {
  test(`classify ${url}`, () => assert.equal(C.classify(url), expected));
}

test("entrada vacía → UnknownParser", () => {
  assert.equal(C.classify(""), "UnknownParser");
  assert.equal(C.classify(null), "UnknownParser");
});
