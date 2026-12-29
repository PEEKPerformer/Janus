import { hostname } from "./links";

/** Sites where a link is a video to watch, not a page to read. */
const VIDEO_HOST =
  /(?:^|\.)(?:youtube\.com|youtu\.be|vimeo\.com|streamable\.com|twitch\.tv|dailymotion\.com|dai\.ly|tiktok\.com|redgifs\.com|streamff\.\w+|streamin\.\w+)$/i;

/** PeerTube has no one host; its watch pages have these paths. */
const PEERTUBE_PATH = /^https?:\/\/[^/]+\/(?:w\/[\w-]{20,}|videos\/watch\/)/i;

/** Does this link lead to a video? Its preview then gets a play button. */
export function isVideoLink(url?: string): boolean {
  if (!url) return false;
  return VIDEO_HOST.test(hostname(url)) || PEERTUBE_PATH.test(url);
}
