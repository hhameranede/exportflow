import test from "node:test";
import assert from "node:assert/strict";
import { parseBingRss } from "./lib/bing-rss-parser.mjs";

test("parses Bing RSS items with CDATA, escaped entities, and multiline fields", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss><channel>
      <item>
        <title><![CDATA[NVIDIA NIM &amp; Tool Calling]]></title>
        <link>https://docs.nvidia.com/nim/tool-calling?x=1&amp;y=2</link>
        <description><![CDATA[Official <b>documentation</b> with
          multiple lines and &#x1F680; examples.]]></description>
      </item>
      <item>
        <title>Second &#38; useful result</title>
        <link><![CDATA[https://developer.nvidia.com/nim]]></link>
        <description>API &lt;guide&gt; &quot;quoted&quot;</description>
      </item>
    </channel></rss>`;
  assert.deepEqual(parseBingRss(xml), [
    {
      title: "NVIDIA NIM & Tool Calling",
      url: "https://docs.nvidia.com/nim/tool-calling?x=1&y=2",
      snippet: "Official documentation with multiple lines and 🚀 examples.",
    },
    {
      title: "Second & useful result",
      url: "https://developer.nvidia.com/nim",
      snippet: 'API <guide> "quoted"',
    },
  ]);
});

test("ignores malformed items and non-http URLs", () => {
  const xml = `<rss><channel>
    <item><title>No URL</title><description>Missing link</description></item>
    <item><title>Unsafe</title><link>javascript:alert(1)</link><description>Skip</description></item>
    <item><title>Valid</title><link>https://example.com/path</link><description>OK</description></item>
  </channel></rss>`;
  assert.deepEqual(parseBingRss(xml), [
    { title: "Valid", url: "https://example.com/path", snippet: "OK" },
  ]);
});

test("respects the maximum result count", () => {
  const xml = Array.from({ length: 4 }, (_, i) =>
    `<item><title>Result ${i}</title><link>https://example.com/${i}</link><description>Text</description></item>`
  ).join("");
  assert.equal(parseBingRss(xml, 2).length, 2);
});
