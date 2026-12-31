import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Corpus } from "./types";

type CsvRow = Record<string, string>;

declare module "../scripts/build-corpus.mjs" {
  export function readGcbotTable(name: string): CsvRow[];
  export function buildCorpus(): Corpus;
}

import { buildCorpus, readGcbotTable } from "../scripts/build-corpus.mjs";
import { keywordOf } from "../scripts/narrative-rules.mjs";
import { analyzeCorpus } from "./detect";
import { eachUtcDay, etDay } from "./format";
import { clockFromPosts } from "./thresholds";
import {
  inheritedNarrative,
  keywordOverride,
  narrativeHasKeywords,
  narrativeMatchesKeywords,
  type KeywordPost,
} from "./narrative-keywords";

const DAVIOS_REPLIES = [
  "2112833089257050575",
  "2112846506642289020",
  "2112863373704769854",
  "2112867489441108074",
  "2112867777849508141",
  "2112868517464649867",
  "2112870697483555179",
  "2112872401922834455",
  "2112876689210409020",
  "2112893094882689325",
  "2112908641766670739",
  "2112913230880186488",
  "2112887539296084357",
  "2112908521574396089",
  "2112908898055106631",
  "2112917319265747006",
  "2112918631327658419",
] as const;

function keywordPost(row: CsvRow): KeywordPost {
  return {
    postId: row.post_id,
    narrativeId: row.narrative_id,
    text: row.text,
    action: row.action,
    refPostId: row.ref_post_id,
    handle: row.handle,
  };
}

describe("phrase-search keyword sanity", () => {
  const posts = readGcbotTable("posts.csv");
  const keywordPosts = posts.map(keywordPost);
  const byKeywordId = new Map(keywordPosts.map((post) => [post.postId, post]));
  const overrides = readGcbotTable("post-overrides.csv");
  const corpus = buildCorpus();

  it("keeps an override for every phrase-search post the topic keywords reject", () => {
    const byId = new Map(overrides.map((row) => [row.post_id, row]));
    for (const post of keywordPosts) {
      const decision = keywordOverride(post, byKeywordId);
      const row = byId.get(post.postId);
      if (!decision) {
        assert.equal(row, undefined, post.postId);
        continue;
      }
      assert.ok(row, post.postId);
      assert.equal(row.action, decision.action, post.postId);
      assert.equal(row.new_narrative, decision.newNarrative, post.postId);
      byId.delete(post.postId);
    }
    assert.deepEqual([...byId.keys()], []);
  });

  it("counts a post only in a narrative whose keywords match the text, or whose parent it answers", () => {
    const byId = new Map(corpus.posts.map((post) => [post.id, post]));
    const whiteHouse = byId.get("2112915510702534675");
    assert.equal(whiteHouse?.narrativeId, "immigration");
    assert.equal(narrativeMatchesKeywords("immigration", whiteHouse?.text ?? ""), true);
    assert.equal(byId.get("2112447298781512161")?.narrativeId, null);
    assert.equal(byId.get("2112916859263578496")?.narrativeId, null);
    assert.equal(byId.get("2112907268014657717")?.narrativeId, null);
    assert.equal(byId.get("2112897467184505003")?.narrativeId, null);
    assert.equal(byId.get("2112909974661984445")?.narrativeId, "europe-protests");
    assert.equal(byId.get("2128220507455750530")?.narrativeId, null);
    assert.equal(byId.get("2128600214021795994")?.narrativeId, null);
    assert.equal(byId.get("2112562361361912027")?.narrativeId, "immigration");
    assert.equal(byId.get("2112811230637220130")?.narrativeId, "iran");

    for (const id of DAVIOS_REPLIES) {
      const post = byId.get(id);
      const raw = byKeywordId.get(id);
      assert.ok(post, id);
      assert.ok(raw, id);
      assert.equal(post.narrativeId, "iran", id);
      assert.equal(narrativeMatchesKeywords("iran", post.text), false, id);
      assert.equal(inheritedNarrative(raw, byKeywordId), "iran", id);
    }

    for (const post of corpus.posts) {
      if (!post.narrativeId || !narrativeHasKeywords(post.narrativeId)) continue;
      const raw = byKeywordId.get(post.id);
      const inherited = raw ? inheritedNarrative(raw, byKeywordId) === post.narrativeId : false;
      assert.equal(
        narrativeMatchesKeywords(post.narrativeId, post.text) || inherited,
        true,
        `${post.narrativeId} ${post.id}`,
      );
    }
  });

  it("keeps the earliest poster of a shared text as its originator and re-derives the affordability originator", () => {
    const report = analyzeCorpus(corpus);
    const cbsNews = report.posts.find((post) => post.account === "CBSNews");
    assert.ok(cbsNews?.clusterId);
    const cluster = report.clusters.find((item) => item.id === cbsNews.clusterId);
    assert.ok(cluster);
    const members = report.posts
      .filter((post) => post.clusterId === cbsNews.clusterId)
      .sort((a, b) => (a.postedAt < b.postedAt ? -1 : a.postedAt > b.postedAt ? 1 : a.id < b.id ? -1 : 1));
    const earliestPoster = members[0];
    assert.ok(earliestPoster);
    assert.equal(cluster.originAccount, earliestPoster.account);
    assert.equal(earliestPoster.role, "originator");
    assert.equal(earliestPoster.account, "shannonrwatts");
    // EThompsonWV links cbsnews.com, so CBS News is publishing its own article.
    assert.equal(cbsNews.role, "originator");
    assert.equal(cbsNews.matchedAccount, "EThompsonWV");
    const cbsAccount = report.accounts.find((item) => item.handle === "CBSNews");
    // That immigration post stays an originator. A later Gulf line is a near copy of @staunovo.
    const gulfLine = report.posts.find((post) => post.id === "2119188143802884363");
    assert.equal(gulfLine?.account, "CBSNews");
    assert.equal(gulfLine?.role, "near");
    assert.equal(gulfLine?.matchedAccount, "staunovo");
    assert.equal(gulfLine?.narrativeId, "iran-gulf");
    assert.equal(gulfLine?.url, "https://x.com/CBSNews/status/2119188143802884363");
    assert.equal(cbsAccount?.label, "Clone+Amp");
    // Includes two Dec 19 / Dec 26 AP wire copies in the 27 Dec refresh alongside the Nov 7 Gulf line.
    assert.equal(cbsAccount?.clonePostCount, 3);
    const philly = report.posts.find((post) => post.account === "CBSPhiladelphia");
    const phillyAccount = report.accounts.find((item) => item.handle === "CBSPhiladelphia");
    // Same domain, and the lede names CBS News, so Philadelphia is an Originator too.
    assert.equal(philly?.role, "originator");
    assert.equal(philly?.clusterId, null);
    assert.equal(phillyAccount?.label, "Originator");
    assert.equal(phillyAccount?.clonePostCount, 0);
    const affordability = report.narratives.find((item) => item.id === "affordability");
    assert.ok(affordability);
    const earliestAffordability = corpus.posts
      .filter(
        (post) =>
          post.narrativeId === "affordability" &&
          post.postedAt.slice(0, 10) >= report.clock.start &&
          post.postedAt.slice(0, 10) <= report.clock.end,
      )
      .sort((a, b) => (a.postedAt < b.postedAt ? -1 : a.postedAt > b.postedAt ? 1 : a.id < b.id ? -1 : 1))[0];
    assert.ok(earliestAffordability);
    assert.equal(affordability.originAccount, earliestAffordability.account);
    assert.notEqual(affordability.originAccount, "HardcoreMetal89");
    assert.equal(narrativeMatchesKeywords("affordability", earliestAffordability.text), true);
  });

  it("tags both weeks of fed-rates and us-elections with the current phrase rules", () => {
    const clock = clockFromPosts(corpus.posts);
    const days = eachUtcDay(clock.start, clock.end);
    const last = new Set(days.slice(-7));
    const prior = new Set(days.slice(-14, -7));
    const tally = (id: string) => {
      let current = 0;
      let previous = 0;
      for (const post of corpus.posts) {
        const utcDay = post.postedAt.slice(0, 10);
        if (utcDay < clock.start || utcDay > clock.end || post.narrativeId !== id) continue;
        const day = etDay(post.postedAt);
        if (last.has(day)) current += 1;
        else if (prior.has(day)) previous += 1;
      }
      return [current, previous];
    };
    // Last seven Eastern days are 21–27 Dec. The prior seven are 14–20 Dec.
    assert.deepEqual(tally("fed-rates"), [15, 19]);
    assert.deepEqual(tally("us-elections"), [13, 18]);
    // The foreign-election gate still removes the other countries' contests.
    let removed = 0;
    for (const row of posts) {
      const day = row.created_at.slice(0, 10);
      if (day < clock.start || day > clock.end) continue;
      const loose = keywordOf(row.text, row.created_at, { usElections: "loose" });
      const tight = keywordOf(row.text, row.created_at);
      if (loose === "us-elections" && tight !== "us-elections") removed += 1;
    }
    assert.equal(removed, 44);
  });
});
