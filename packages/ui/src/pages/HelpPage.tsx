import { Fragment, useEffect, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { PageHeader } from "../components/PageHeader";
import { useRouteFocusOptOut } from "../components/RouteFocus";
import { HELP_BLOCK_HOW, HELP_BLOCK_WHAT } from "../blocks";
import { HASHTAG_HELP_ANSWER, HASHTAG_HELP_QUESTION } from "../hashtags";
import { MORE_ACTIONS_GLYPH } from "../itemMenu";
import { MENTION_HELP_ANSWER, MENTION_HELP_QUESTION } from "../mentions";
import { helpPath, isHelpTopicId, type HelpTopicId } from "../nav";
import { EDIT_HELP_ANSWER, EDIT_HELP_QUESTION } from "../posts";
import { SAVED_HELP_ANSWER, SAVED_HELP_QUESTION } from "../savedPosts";
import { SCREENSHOT_SHARE_HELP_ANSWER, SCREENSHOT_SHARE_HELP_QUESTION } from "../screenshotShare";
import { scrollBehavior, useDocumentTitle } from "../util";

export type HelpEntry = { q: string; a: ReactNode };
export type HelpTopic = { id: HelpTopicId; title: string; entries: readonly HelpEntry[] };

/** F037: the Help page topics, in page order (ids are HELP_TOPIC_IDS; `/help?topic={id}` deep-links one). */
export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    id: "account",
    title: "Accounts and profiles",
    entries: [
      {
        q: "Do I need an account to play?",
        a: "No. Anyone can play. Sign up to rate, comment, post, follow creators, keep favorites and sync saves.",
      },
      {
        q: "How do I change my name, bio, avatar or banner?",
        a: (
          <>
            Open <Link to="/settings">Settings</Link>. <Link to="/me">Your profile</Link> shows what other people see.
          </>
        ),
      },
      {
        q: "Can people see my profile?",
        a: "Yes. Profiles are public: your name, bio, links, banner, games, public collections, screenshots and posts.",
      },
    ],
  },
  {
    id: "playing",
    title: "Playing games",
    entries: [
      {
        q: "How do I find games?",
        a: (
          <>
            Use <Link to="/search">Search</Link> to find games, people, collections and tags, or <Link to="/browse">Browse</Link> to filter by tag
            and sort, or check the shelves on the home page. <Link to="/creators">Creators</Link> lists the people who make them.
            Select a tag on a game page or in Search to see every game with that tag and the collections that feature them.
          </>
        ),
      },
      {
        q: "Can other people see what I searched for?",
        a: "No. Recent searches are kept only in this browser, and you can clear them on the Search page.",
      },
      {
        q: "Where are the games I played?",
        a: (
          <>
            When you're signed in, the games you play appear under Continue playing on the home page and in{" "}
            <Link to="/me/history">Play history</Link>. Only you can see them, and you can remove a game or clear the list there.
          </>
        ),
      },
      {
        q: "What are leaderboards?",
        a: "Games can submit scores to daily, weekly and all-time boards, shown on the game page. Log in so your scores count.",
      },
    ],
  },
  {
    id: "controls",
    title: "Controls and gamepads",
    entries: [
      {
        q: "How do I see or change a game's controls?",
        a: "Press the ⌨ button under the player to open the controls panel. You can rebind keys and gamepad buttons; signed-in players keep their bindings on every device.",
      },
      {
        q: "My gamepad doesn't work.",
        a: "Press a button while the game has focus. Browsers only expose gamepads after a press, and some block them on plain http addresses.",
      },
    ],
  },
  {
    id: "saves",
    title: "Saves and progress",
    entries: [
      {
        q: "Are my saves kept?",
        a: "Games that save progress keep it in your browser. When you're signed in, saves (up to 256 KB per game) sync to your account.",
      },
    ],
  },
  {
    id: "uploading",
    title: "Making and uploading games",
    entries: [
      {
        q: "How do I make a game?",
        a: (
          <>
            Start in <Link to="/studio">the Studio</Link> from a template, or read <Link to="/docs">the creator docs</Link> to build one
            yourself.
          </>
        ),
      },
      {
        q: "What can I upload?",
        a: (
          <>
            A .zip of up to 50 MB with a game.json at its root. <Link to="/upload">Upload it</Link> as a draft, then publish it when it's
            ready.
          </>
        ),
      },
      {
        q: "How do I update a game?",
        a: "Replace the bundle from the game's Edit page, or publish an update from the Studio, and add release notes so players know what changed.",
      },
    ],
  },
  {
    id: "screenshots",
    title: "Screenshots",
    entries: [
      {
        q: "How do I take a screenshot?",
        a: "Press \u{1F4F7} under the player (or Ctrl+Shift+S in the desktop app). You can download it, copy it or post it to the game page.",
      },
      { q: SCREENSHOT_SHARE_HELP_QUESTION, a: SCREENSHOT_SHARE_HELP_ANSWER },
    ],
  },
  {
    id: "collections",
    title: "Collections",
    entries: [
      {
        q: "What are collections?",
        a: "Ordered lists of up to 100 games with notes. Public ones appear on your profile and on the games' pages; private ones are only for you. Use + Collection on any game page.",
      },
    ],
  },
  {
    id: "posts",
    title: "Posts, comments and notifications",
    entries: [
      {
        q: "Who sees my posts?",
        a: "Posts are public on your profile and appear in your followers' feeds. A post about a game or a collection also appears on that game's or collection's page.",
      },
      {
        q: "Can I keep a post at the top of my profile?",
        a: `Yes. In the Posts section of your profile, open the More actions menu (${MORE_ACTIONS_GLYPH}) on one of your posts and choose Pin to profile. It shows first on your profile with a Pinned label until you unpin it. You can pin one post at a time.`,
      },
      {
        q: "Can I add images to a post?",
        a: "Yes, up to 4 PNG, JPEG or WebP images per post, each up to 2 MB. Choose Add images in the composer, or paste an image into the text field. Add a description to each image so people using screen readers know what it shows. Images are re-encoded, and metadata such as location is removed.",
      },
      {
        q: "Is an unfinished post kept?",
        a: "Yes. The text and the attached game or collection are kept on this device until you post or discard them. Images aren't kept, so add them again when you come back. Logging out removes the draft.",
      },
      {
        q: "What shows when I share a link?",
        a: "Links to games, profiles, posts, public collections and tags show a preview card in chat apps and social sites, with a title, a short description and an image. Links to unpublished games and private collections show only the site name, like any other Pixelforge Arcade link.",
      },
      {
        q: "How do I control notifications?",
        a: (
          <>
            Turn kinds on or off in <Link to="/settings">Settings</Link>, and mute a game or a thread from its page.
          </>
        ),
      },
      // F046 section 0.13.
      { q: MENTION_HELP_QUESTION, a: MENTION_HELP_ANSWER },
      // F054 section 0.12.
      { q: HASHTAG_HELP_QUESTION, a: HASHTAG_HELP_ANSWER },
      // F053 section 0.16.
      { q: EDIT_HELP_QUESTION, a: EDIT_HELP_ANSWER },
      // F040 section 0.14.
      {
        q: "How do I stop notifications from one post?",
        a: `Open the post and choose Mute post in its More actions menu (${MORE_ACTIONS_GLYPH}), or choose Mute this post on one of its notifications. You won't get notifications about replies, hearts or mentions in that post. Unmute it the same way, or in Settings under Notifications, Muted.`,
      },
      {
        q: "Can I heart a reply?",
        a: "Yes. Press the heart under any reply that isn't yours. The person who wrote it gets a notification unless they've turned off Hearts on my posts.",
      },
      // F055 section 0.12.
      { q: SAVED_HELP_QUESTION, a: SAVED_HELP_ANSWER },
    ],
  },
  {
    id: "reporting",
    title: "Reporting and safety",
    entries: [
      {
        q: "How do I report something?",
        a: `Use Report on the game, screenshot, collection or profile, or in the More actions menu (${MORE_ACTIONS_GLYPH}) of a post, reply or comment. Reports are private: only moderators see them, and they review every one.`,
      },
      {
        q: "Is it safe to play games here?",
        a: "Games run in sandboxed frames that can't reach your account, cookies or other pages.",
      },
      // F042 section 0.16.
      { q: HELP_BLOCK_HOW.q, a: HELP_BLOCK_HOW.a },
      { q: HELP_BLOCK_WHAT.q, a: HELP_BLOCK_WHAT.a },
    ],
  },
  {
    id: "desktop",
    title: "The desktop app",
    entries: [
      {
        q: "What does the desktop app add?",
        a: "Native menus and shortcuts, fullscreen with F11, native file dialogs, opening local game folders in the Studio and optional system notifications.",
      },
      {
        q: "How do I connect to a different server?",
        a: "Open Settings in the desktop app and change the server address.",
      },
    ],
  },
];

/** Scrolls to and focuses a topic heading (DocsPage's jumpTo rule for the scroll behaviour). */
function jumpToTopic(id: HelpTopicId) {
  const el = document.getElementById(`help-${id}`);
  if (!el) return;
  if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start", behavior: scrollBehavior() });
  el.focus({ preventScroll: true });
}

/** F037: answers to common questions. `?topic={id}` jumps to a topic (unknown values are ignored). */
export function HelpPage() {
  useDocumentTitle("Help");
  const [params] = useSearchParams();
  const location = useLocation();
  const topic = params.get("topic");
  // F048: a valid topic focuses its own heading, so Layout only announces the page.
  useRouteFocusOptOut(isHelpTopicId(topic));

  useEffect(() => {
    if (!isHelpTopicId(topic)) return;
    // After Layout's scroll-to-top effect for the route change.
    const t = window.setTimeout(() => jumpToTopic(topic), 0);
    return () => window.clearTimeout(t);
    // location.key: re-run when a TOC link for the current topic is followed again.
  }, [topic, location.key]);

  return (
    <div className="pf-container pf-page pf-narrow pf-help">
      <PageHeader title="Help" description="Answers to common questions about playing, making and sharing games." />
      <nav aria-label="Help topics" className="pf-help__toc pf-panel">
        <ul>
          {HELP_TOPICS.map((t) => (
            <li key={t.id}>
              <Link replace to={helpPath(t.id)}>
                {t.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {HELP_TOPICS.map((t) => (
        <section key={t.id} aria-labelledby={`help-${t.id}`} className="pf-help__topic">
          <h2 id={`help-${t.id}`} tabIndex={-1}>
            {t.title}
          </h2>
          {t.entries.map((e) => (
            <Fragment key={e.q}>
              <h3>{e.q}</h3>
              <p>{e.a}</p>
            </Fragment>
          ))}
        </section>
      ))}
      <p className="pf-muted">
        Still stuck? <Link to={helpPath("reporting")}>Report a problem</Link> from the page where it happens.
      </p>
    </div>
  );
}
