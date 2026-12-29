import { Vote } from "../../../core/vote";
import {
  asksToSignIn,
  commentsOn,
  postsOn,
  readerOf,
  refusalOn,
  replyForm,
  votesOn,
} from "../page";

/** As the site served them to a guest on 2026-12-29, cut to what matters. */
const GUEST_PAGE = `<html lang="en" op="item"><body><center><table id="hnmain" border="0"><tr><td bgcolor="#ff6600"><table border="0"><tr><td style="line-height:12pt; height:10px;"><span class="pagetop"><b class="hnname"><a href="news">Hacker News</a></b><a href="newest">new</a> | <a href="submit" rel="nofollow">submit</a></span></td><td style="text-align:right;padding-right:4px;"><span class="pagetop"><a href="login?goto=item%3Fid%3D51103946">login</a></span></td></tr></table></td></tr><tr style='height:10px'/><tr id="bigbox"><td><table class="fatitem" border="0"><tr class="athing" id="51103946"><td class="ind"></td><td valign="top" class="votelinks"><center><a id='up_51103946' href='vote?id=51103946&amp;how=up&amp;goto=item%3Fid%3D51103946#51103946'><div class='votearrow' title='upvote'></div></a></center></td><td class="default"><div style="margin-top:2px; margin-bottom:-10px;"><span class="comhead"><a href="user?id=Pet_Ant">Pet_Ant</a> <span class="age" title="2026-12-29T14:10:17"><a href="item?id=51103946">36 minutes ago</a></span> <span id="unv_51103946"></span><span class="navs"> | <a href="item?id=51103319">parent</a></span></span></div><br>
<div class="comment"><div class="commtext c00">How is this different from the other Riemann proofs?</div><div class="reply"></div></div></td></tr><tr style='height:6px'/><tr><td colspan="2"></td><td><form action="comment" method="post"><input type="hidden" name="parent" value="51103946"><input type="hidden" name="goto" value="item?id=51103946"><input type="hidden" name="hmac" value="d9c521b0c68b30a25f60b21c082289e6d7b6159c"><textarea name="text" rows="8" cols="80" wrap="virtual" style="vertical-align:bottom"></textarea>&nbsp;<a href="formatdoc" tabindex="-1"><font size="-2" color="#AFAFAF">help</font></a><br><br>
<input type="submit" value="reply"></form></td></tr></table><br>
<table border="0" class="comment-tree"><tr class="athing comtr" id="51104016"><td><table border="0"><tr><td class="ind" indent="0"><img src="s.gif" height="1" width="0"></td><td valign="top" class="votelinks"><center><a id='up_51104016' href='vote?id=51104016&amp;how=up&amp;goto=item%3Fid%3D51103946#51104016'><div class='votearrow' title='upvote'></div></a></center></td><td class="default"><div style="margin-top:2px; margin-bottom:-10px;"><span class="comhead"><a href="user?id=pcstl">pcstl</a> <span id="unv_51104016"></span></span></div><br>
<div class="comment"><div class="commtext c00">The <i>Grand</i> one.<p>It is.</div><div class="reply"><p><font size="1"><u><a href="reply?id=51104016&amp;goto=item%3Fid%3D51103946%2351104016" rel="nofollow">reply</a></u></font></div></div></td></tr></table></td></tr></table></td></tr></table></center></body></html>`;

const LOGIN_PAGE = `<html lang="en"><head><meta name="referrer" content="origin"></head><body><b>Login</b><br><br>
<form method="post"><table border="0"><tr><td>username:</td><td><input type="text" name="acct" size="20"></td></tr><tr><td>password:</td><td><input type="password" name="pw" size="20"></td></tr></table><br>
<input type="submit" value="login"></form></body></html>`;

const signedIn = (page: string) =>
  page.replace(
    /<a href="login\?[^<]*<\/a>/,
    `<a id='me' href="user?id=Some-One_1">Some-One_1</a> (<span id='karma'>12</span>) | <a id='logout' href="logout?auth=abc&amp;goto=news">logout</a>`,
  );

describe("a page of news.ycombinator.com", () => {
  it("says who it was drawn for", () => {
    expect(readerOf(GUEST_PAGE)).toBeNull();
    expect(readerOf(signedIn(GUEST_PAGE))).toBe("Some-One_1");
    expect(readerOf(LOGIN_PAGE)).toBeUndefined();
    expect(readerOf("<html><body>Sorry.</body></html>")).toBeUndefined();
    expect(asksToSignIn(LOGIN_PAGE)).toBe(true);
    expect(asksToSignIn(GUEST_PAGE)).toBe(false);
  });

  it("isn't taken in by what somebody wrote on it", () => {
    const page = GUEST_PAGE.replace(
      "How is this",
      "&lt;a id=&#x27;me&#x27; href=&quot;user?id=pg&quot;&gt; How is this",
    );
    expect(readerOf(page)).toBeNull();
    expect(votesOn(page).size).toBe(2);
  });

  it("has no vote to sign for a guest", () => {
    expect(votesOn(GUEST_PAGE).get(51103946)).toEqual({
      vote: Vote.None,
      undo: false,
    });
  });

  it("shows what you voted, before and after it's too late to undo", () => {
    const link = (id: number, how: string, cls: string) =>
      `<a id='${how}_${id}' class='clicky${cls}' href='vote?id=${id}&amp;how=${how}&amp;auth=a${id}&amp;goto=x'>`;
    const page = [
      `${link(1, "up", "")}<div></div></a><span id='unv_1'></span>`,
      `${link(2, "up", " nosee")}<div></div></a><span id='unv_2'> | ${link(2, "un", "")}unvote</a></span>`,
      `${link(3, "up", " nosee")}<div></div></a><span id='unv_3'></span>`,
      `${link(4, "up", " nosee")}<div></div></a>${link(4, "down", " nosee")}<div></div></a><span> | ${link(4, "un", "")}undown</a></span>`,
    ].join("");
    expect([...votesOn(page)]).toEqual([
      [1, { vote: Vote.None, auth: "a1", undo: false }],
      [2, { vote: Vote.Up, auth: "a2", undo: true }],
      [3, { vote: Vote.Up, auth: "a3", undo: false }],
      [4, { vote: Vote.Down, auth: "a4", undo: true }],
    ]);
  });

  it("gives the form for a reply, to that item only", () => {
    expect(replyForm(GUEST_PAGE, 51103946)).toEqual({
      parent: "51103946",
      goto: "item?id=51103946",
      hmac: "d9c521b0c68b30a25f60b21c082289e6d7b6159c",
    });
    expect(replyForm(GUEST_PAGE, 51104016)).toBeNull();
    expect(replyForm(LOGIN_PAGE, 1)).toBeNull();
  });

  it("lists its comments and posts", () => {
    expect(commentsOn(GUEST_PAGE)).toEqual([
      {
        id: 51103946,
        by: "Pet_Ant",
        html: "How is this different from the other Riemann proofs?",
      },
      { id: 51104016, by: "pcstl", html: "The <i>Grand</i> one.<p>It is." },
    ]);
    expect(
      postsOn(
        `<tr class="athing submission" id="7"><td></td></tr><tr class='athing submission' id='9'>`,
      ),
    ).toEqual([7, 9]);
  });

  it("tells a refusal from a page", () => {
    expect(
      refusalOn(
        "<html><head><title>x</title></head><body>You're posting too fast. Please slow down. Thanks.</body></html>",
      ),
    ).toBe("You're posting too fast. Please slow down. Thanks.");
    expect(refusalOn(GUEST_PAGE)).toBeUndefined();
    expect(refusalOn("")).toBeUndefined();
  });
});
