import { mapRedditNotification } from "../mappers/notification";

/** A JSON inbox row as /message/inbox.json lists it, every name made up. */
const t1 = (data: Record<string, unknown>) => ({
  kind: "t1",
  data: {
    name: "t1_a",
    new: true,
    author: "bob",
    body: "reply!",
    created_utc: 1,
    context: "/r/x/comments/1/_/a/?context=3",
    ...data,
  },
});

describe("mapRedditNotification (the JSON inbox)", () => {
  it("names a reply by its post's title, as the app API's inbox does", () => {
    const n = mapRedditNotification(
      t1({
        type: "comment_reply",
        subject: "comment reply",
        link_title: "Sunset over the bay",
      }),
    );
    expect(n).toMatchObject({
      kind: "commentReply",
      subject: "Sunset over the bay",
      read: false,
    });
  });

  it("keeps Reddit's subject when the row has no post title", () => {
    const n = mapRedditNotification(
      t1({ type: "comment_reply", subject: "comment reply" }),
    );
    expect(n.subject).toBe("comment reply");
  });

  it("tells a reply to a post from a reply to a comment", () => {
    const n = mapRedditNotification(
      t1({
        type: "post_reply",
        subject: "post reply",
        link_title: "Sunset over the bay",
      }),
    );
    expect(n.kind).toBe("postReply");
    expect(n.subject).toBe("Sunset over the bay");
  });

  it("maps a mention, titled by its post", () => {
    const n = mapRedditNotification(
      t1({
        type: "username_mention",
        subject: "username mention",
        link_title: "Sunset over the bay",
      }),
    );
    expect(n).toMatchObject({
      kind: "mention",
      subject: "Sunset over the bay",
    });
  });

  it("keeps a private message's own subject", () => {
    const n = mapRedditNotification({
      kind: "t4",
      data: {
        name: "t4_b",
        new: false,
        author: "carol",
        body: "hi there",
        subject: "hello",
        created_utc: 2,
      },
    });
    expect(n).toMatchObject({
      kind: "privateMessage",
      subject: "hello",
      read: true,
    });
  });
});
