import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { LinkCard } from "../screens/post/LinkCard";
import { setInAppUrlRouter } from "../links";
import { mapPost } from "../../sources/reddit/mappers/post";

afterEach(() => setInAppUrlRouter(null));

it("a link post to another Reddit thread opens in Janus", () => {
  const url = "https://www.reddit.com/r/AskReddit/comments/abc12/title/";
  const post = mapPost({
    data: {
      name: "t3_own1",
      title: "Best of",
      author: "a",
      subreddit: "bestof",
      permalink: "/r/bestof/comments/own1/best_of/",
      url,
    },
  });
  const router = jest.fn(async () => true);
  setInAppUrlRouter(router);
  render(<LinkCard post={post} url={post.externalLink!} />);
  fireEvent.press(screen.getByLabelText("Open link: reddit.com"));
  expect(router).toHaveBeenCalledWith(url);
});
