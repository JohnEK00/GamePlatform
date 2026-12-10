import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { usePlatform } from "../context/config";
import { PageHeader } from "../components/PageHeader";
import { helpPath } from "../nav";
import { useDocumentTitle } from "../util";

type AboutLink = { label: string; to: string; primary?: boolean };

const SECTIONS: readonly { id: string; title: string; text: string; links: readonly AboutLink[] }[] = [
  {
    id: "play",
    title: "Play",
    text: "Browse the catalogue, see what's trending, keep favorites and collections, climb daily, weekly and all-time leaderboards and unlock achievements. When you're signed in, your saves and control bindings follow you between devices.",
    links: [{ label: "Browse games", to: "/browse", primary: true }],
  },
  {
    id: "make",
    title: "Make",
    text: "Write a game in the Studio with a live preview, or zip a folder with a game.json and upload it. Publish updates with release notes and watch your plays on your dashboard.",
    links: [
      { label: "Open the Studio", to: "/studio" },
      { label: "Read the creator docs", to: "/docs" },
    ],
  },
  {
    id: "share",
    title: "Share",
    text: "Follow creators, write posts, reply and heart, capture screenshots and curate public collections. Your profile collects all of it in one place.",
    links: [{ label: "Explore creators", to: "/creators" }],
  },
  {
    id: "safety",
    title: "Safety",
    text: "Games run in sandboxed frames with no access to your account. Anyone signed in can report a game, comment, post, screenshot, collection or profile, and moderators review every report.",
    links: [{ label: "How reporting works", to: helpPath("reporting") }],
  },
];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`about-${id}`} className="pf-panel">
      <h2 id={`about-${id}`}>{title}</h2>
      {children}
    </section>
  );
}

/** F037: what Pixelforge Arcade is (static). The host may add a "This app" section through `aboutExtra`. */
export function AboutPage() {
  useDocumentTitle("About");
  const { aboutExtra } = usePlatform();
  return (
    <div className="pf-container pf-page pf-narrow pf-about">
      <PageHeader
        eyebrow="About"
        title="Pixelforge Arcade"
        description="A place to play, make and share small browser games. Every game runs on Pixelforge, our WebGL2 engine, in your browser or in the desktop app."
      />
      {SECTIONS.map((s) => (
        <Section key={s.id} id={s.id} title={s.title}>
          <p>{s.text}</p>
          <div className="pf-about__links">
            {s.links.map((l) => (
              <Link key={l.to} to={l.to} className={l.primary ? "pf-btn pf-btn--primary" : "pf-btn"}>
                {l.label}
              </Link>
            ))}
          </div>
        </Section>
      ))}
      {aboutExtra != null && aboutExtra !== false && (
        <Section id="app" title="This app">
          <div className="pf-about__extra">{aboutExtra}</div>
        </Section>
      )}
      <p className="pf-muted">
        Questions? Visit the <Link to="/help">Help page</Link>.
      </p>
    </div>
  );
}
