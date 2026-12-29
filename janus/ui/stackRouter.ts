import type {
  NavigationAction,
  Router,
  StackNavigationState,
} from "@react-navigation/native";

import type { RootStackParamList } from "./types";

type StackState = StackNavigationState<RootStackParamList>;

/** What a route shows, for the ones that show one particular thing. */
const SUBJECT: {
  [K in keyof RootStackParamList]?: (
    p: RootStackParamList[K],
  ) => string | undefined;
} = {
  Post: (p) => p.post.id,
  Community: (p) => p.community.id,
  Profile: (p) => p.userId,
  MessageThread: (p) => p.correspondentId,
  // What's being written stays put: an open composer never takes new params.
  Compose: (p) =>
    p?.editPost
      ? `edit:${p.editPost.id}`
      : p?.shared && `shared:${JSON.stringify(p.shared)}`,
};

function subjectOf(name: string, params: unknown): string | undefined {
  const read = SUBJECT[name as keyof RootStackParamList] as
    | ((p: unknown) => string | undefined)
    | undefined;
  return read && params ? read(params) : undefined;
}

/**
 * The stack's router, with one rule changed: `navigate` to the kind of screen
 * you're already on opens another one on top, when it shows something else.
 *
 * React Navigation's own `navigate` keeps the open screen and swaps its
 * params. A link to post B tapped inside post A put B's title over A's body,
 * votes and comments, and back skipped A. The same goes for a profile, a
 * community or a conversation opened over another (a tapped notification),
 * and for a link shared into Janus while you're writing a post, which an open
 * composer has no use for.
 *
 * The same post again keeps its screen and takes the new params, so a
 * notification about the thread you're reading takes you to the comment
 * instead of stacking a copy.
 */
export function stacksOnItself<Action extends NavigationAction>(
  original: Router<StackState, Action>,
): Partial<Router<StackState, Action>> {
  return {
    getStateForAction(state, action, options) {
      const target = action.payload as
        | { name?: string; params?: unknown }
        | undefined;
      const open = state.routes[state.index ?? 0];
      if (
        action.type === "NAVIGATE" &&
        target?.name === open?.name &&
        subjectOf(open.name, open.params) !==
          subjectOf(open.name, target?.params)
      )
        return original.getStateForAction(
          state,
          { ...action, type: "PUSH" },
          options,
        );
      return original.getStateForAction(state, action, options);
    },
  };
}
