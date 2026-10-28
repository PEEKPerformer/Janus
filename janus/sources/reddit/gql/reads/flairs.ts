import type { PostFlairChoice } from "../../../../core/model";
import type { GqlCtx } from "../context";
import { gqlSubredditInfo } from "./lookup";

/**
 * The post flairs the composer offers for a community, through Reddit's app
 * GraphQL (after Hydra's api/gql/PostFlair.ts). Both ops are public, so this
 * works signed out too.
 *
 * Where the JSON route's link_flair_v2 answers 403 for a community with
 * flair off, this asks the community's flair settings first and answers
 * none, with no error.
 */

type SettingsData = {
  subredditInfoByName?: {
    postFlairSettings?: {
      isEnabled?: boolean | null;
      isSelfAssignable?: boolean | null;
    } | null;
  } | null;
};
type TemplatesData = {
  subredditInfoById?: { postFlairTemplates?: unknown[] | null } | null;
};

/** gql-fed names a flair's text colour; the JSON route maps light/dark to these. */
const TEXT_COLOR: Record<string, string> = { LIGHT: "#fff", DARK: "#000" };

/**
 * Flair templates as the JSON route's getPostFlairs gives them. Mod-only
 * templates are dropped (a moderator assigns them from Reddit's own tools),
 * and so are templates with no text; a transparent background is none. A
 * richtext template's `text` already holds its plain form.
 */
export function mapGqlFlairTemplates(templates: unknown[]): PostFlairChoice[] {
  const out: PostFlairChoice[] = [];
  for (const t of templates ?? []) {
    const tpl = t as any;
    if (!tpl || tpl.isModOnly) continue;
    const id = typeof tpl.id === "string" ? tpl.id : "";
    const text = typeof tpl.text === "string" ? tpl.text : "";
    if (!id || !text) continue;
    const bg = tpl.backgroundColor;
    out.push({
      id,
      text,
      backgroundColor:
        typeof bg === "string" && bg && bg !== "transparent" ? bg : undefined,
      textColor: TEXT_COLOR[tpl.textColor],
    });
  }
  return out;
}

/**
 * The flairs the account can pick when posting to `name`: none when the
 * community has post flair off, or when only its moderators assign flair and
 * the account isn't one who may. The community's status (cached for the
 * session, it also gives the `t5_` id) and its flair settings are asked
 * together; the templates only when there are some to offer.
 */
export async function gqlPostFlairs(
  ctx: GqlCtx,
  name: string,
): Promise<PostFlairChoice[]> {
  const [info, settingsRes] = await Promise.all([
    gqlSubredditInfo(ctx, name),
    ctx.run<SettingsData>("GetPostFlairSettings", { subredditName: name }),
  ]);
  const settings = settingsRes.data.subredditInfoByName?.postFlairSettings;
  const perms = (info?.modPermissions ?? null) as {
    isAllAllowed?: boolean;
    isFlairEditingAllowed?: boolean;
  } | null;
  const canEditFlair = !!perms?.isAllAllowed || !!perms?.isFlairEditingAllowed;
  if (
    info?.__typename !== "Subreddit" ||
    !info.id ||
    !settings?.isEnabled ||
    !(settings.isSelfAssignable || canEditFlair)
  )
    return [];
  const res = await ctx.run<TemplatesData>("GetPostFlairs", {
    subredditId: info.id,
  });
  return mapGqlFlairTemplates(
    res.data.subredditInfoById?.postFlairTemplates ?? [],
  );
}
