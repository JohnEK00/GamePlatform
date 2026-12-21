// F040 section 0.7: `Mute post` / `Unmute post` on the post permalink.
import { useAuth } from "../context/auth";
import { useNotifications } from "../context/notifications";
import { muteToastText, useMuteToggle } from "./muteSupport";

export const MUTE_POST_TEXT = "Mute post";
export const UNMUTE_POST_TEXT = "Unmute post";
export const mutePostLabel = (muted: boolean, name: string) => `${muted ? UNMUTE_POST_TEXT : MUTE_POST_TEXT} by ${name}`;

export type MutePostButtonProps = {
  postId: string;
  /** `Post.notificationsMuted`; undefined = muting not supported here (renders nothing). */
  muted: boolean | undefined;
  /** The post author's display name (for the accessible name). */
  authorName: string;
};

/**
 * F040 section 0.7: a ghost small toggle on the F018 `useMuteToggle` (optimistic, newest response wins, reverts with
 * an error toast). The label changes with the state and starts with the visible text (WCAG 2.5.3), so there is no
 * `aria-pressed`. Renders nothing signed out, when the server didn't send `notificationsMuted`, or without the
 * notifications API (the F018 rule).
 */
export function MutePostButton({ postId, muted: initial, authorName }: MutePostButtonProps) {
  const { user } = useAuth();
  const notificationsSupported = useNotifications().supported;
  const supported = typeof initial === "boolean";
  const { muted, toggle } = useMuteToggle("post", postId, supported ? initial : undefined, {
    muted: muteToastText.postMuted,
    unmuted: muteToastText.postUnmuted,
  });
  if (!user || !supported || !notificationsSupported) return null;
  const on = muted === true;
  return (
    <button
      type="button"
      className={`pf-btn pf-btn--ghost pf-btn--sm pf-post__mute${on ? " is-on" : ""}`}
      aria-label={mutePostLabel(on, authorName)}
      onClick={() => void toggle(!on)}
    >
      {on ? UNMUTE_POST_TEXT : MUTE_POST_TEXT}
    </button>
  );
}
