"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AeProject } from "@/content/after-effects";
import { CLAUDE_SEAL, CLAUDE_STATE, DISCORD_HANDLE, STATUS_LABEL } from "@/content/presence";
import { WORKS, type ShelfId } from "@/content/projects";
import type { HotspotId, Lamp, Layout, PanelId } from "@/lib/shanshui/types";
import { holdSong, releaseSong } from "@/lib/song-hold";
import Landscape from "./landscape/Landscape";
import SongPlayer from "./landscape/SongPlayer";

// The scroll (and the animation library it unrolls with) is only needed once
// something is opened, so it loads after the page instead of with it.
const ScrollPanel = dynamic(() => import("./landscape/ScrollPanel"), { ssr: false });
const Cinema = dynamic(() => import("./landscape/Cinema"), { ssr: false });
import { InkDefs } from "./landscape/LinkIcons";
import type { Showing } from "./landscape/Cinema";
import { AboutPanel, ClaudePanel, LinksPanel, ProjectsPanel, RecordPanel, SkyPanel, filmed, type OpenBook } from "./landscape/panels";
import { usePresence } from "./landscape/usePresenceStatus";
import { useSky } from "./landscape/useSky";

const TITLE_ID = "scroll-title";
// A picked video's ink has covered the page by now.
const PAGE_TURN_MS = 800;

/**
 * The whole site: an ink landscape (ported from shan-shui-inf) that paints
 * itself on load. The person opens About, the notice board opens Links, the
 * bookshelf opens Projects, the record player shows what's playing on Spotify,
 * the lantern shows what Claude Code is doing. The sky keeps Toronto's time.
 */
export default function Landing({ aeProjects }: { aeProjects: AeProject[] }) {
  const { pose, discord, spotify, claude, refresh } = usePresence();
  const sky = useSky();
  const [open, setOpen] = useState<PanelId | null>(null);
  const [layout, setLayout] = useState<Layout>("wide");
  // the bookshelf's open volume and page; null is the shelf of spines
  const [book, setBook] = useState<OpenBook | null>(null);
  // the video playing over everything
  const [showing, setShowing] = useState<Showing | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  // keep the last panel's content while the scroll rolls back up
  const lastRef = useRef<PanelId | null>(null);
  if (open) lastRef.current = open;
  const shown = open ?? lastRef.current;
  // touch screens keep every seal up at once, so the lantern's stays short
  // there instead of reaching over the person
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(hover: none)");
    const on = () => setTouch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const playing = !!spotify?.isPlaying;
  const status = discord ? `${STATUS_LABEL[discord]} ${DISCORD_HANDLE}` : DISCORD_HANDLE;
  const claudeStatus = claude?.status ?? "offline";
  const lamp: Lamp = claudeStatus === "active" ? "lit" : claudeStatus === "idle" ? "idle" : "off";
  const claudeDoing =
    claudeStatus === "active" ? (claude?.detail ?? CLAUDE_STATE.active).toLowerCase() : CLAUDE_STATE[claudeStatus];
  const seals: Record<HotspotId, string> = {
    person: status,
    board: "links",
    shelf: "projects",
    record: playing ? "♪ now playing" : "spotify",
    claude: claudeStatus === "offline" ? CLAUDE_SEAL : touch ? `✻ ${CLAUDE_SEAL}` : `✻ ${CLAUDE_SEAL} · ${claudeDoing}`,
  };
  const labels: Record<HotspotId, string> = {
    person: `About me (${status})`,
    board: "Links",
    shelf: "Projects",
    record: playing && spotify?.track ? `Now playing on Spotify: ${spotify.track}` : "Spotify",
    claude: `Claude Code: ${claudeDoing}`,
  };

  // the page scrolls (that drives the zoom); hold it still while a scroll is open
  useEffect(() => {
    if (!open) return;
    const el = document.documentElement;
    const prev = el.style.overflow;
    el.style.overflow = "hidden";
    return () => {
      el.style.overflow = prev;
    };
  }, [open]);

  const onOpen = useCallback(
    (id: PanelId, trigger: HTMLButtonElement) => {
      triggerRef.current = trigger;
      if (id === "record" || id === "claude") refresh();
      if (id === "shelf") setBook(null);
      setOpen(id);
    },
    [refresh],
  );

  const onClose = useCallback(() => {
    setOpen(null);
    const t = triggerRef.current;
    if (t) setTimeout(() => t.focus(), 0);
  }, []);

  /** The album lies open at a work, under its video. */
  const turnTo = (shelf: ShelfId, index: number) => {
    const slug = filmed(shelf)[index]?.slug;
    setBook({ shelf, index: Math.max(0, WORKS.filter((w) => w.shelf === shelf).findIndex((w) => w.slug === slug)) });
  };

  const onWatch = (shelf: ShelfId, index: number, from: { x: number; y: number }) => {
    // now, not once it's playing: the click that got us here also reaches SongPlayer's autostart
    holdSong();
    setShowing({ shelf, index, from });
  };

  // the page turns once the ink has covered it
  useEffect(() => {
    if (!showing) return;
    const t = setTimeout(() => turnTo(showing.shelf, showing.index), PAGE_TURN_MS);
    return () => clearTimeout(t);
  }, [showing]);

  return (
    <section aria-label="Landscape" className="relative w-full">
      <h1 className="sr-only">stayvyxed</h1>
      <InkDefs />
      <SongPlayer />
      <Landscape
        pose={pose}
        playing={playing}
        lamp={lamp}
        sky={sky}
        seals={seals}
        labels={labels}
        hidden={open !== null}
        onOpen={onOpen}
        onLayout={setLayout}
      />

      <ScrollPanel
        open={open !== null}
        vertical={layout === "tall"}
        size={shown === "shelf" ? (book ? "album" : "wide") : "base"}
        labelledBy={TITLE_ID}
        onClose={onClose}
      >
        {shown === "person" && <AboutPanel titleId={TITLE_ID} />}
        {shown === "board" && <LinksPanel titleId={TITLE_ID} />}
        {shown === "shelf" && (
          <ProjectsPanel titleId={TITLE_ID} aeProjects={aeProjects} book={book} vertical={layout === "tall"} watching={showing !== null} onBook={setBook} onWatch={onWatch} />
        )}
        {shown === "record" && <RecordPanel titleId={TITLE_ID} spotify={spotify} />}
        {shown === "claude" && <ClaudePanel titleId={TITLE_ID} claude={claude} />}
        {shown === "sky" && <SkyPanel titleId={TITLE_ID} sky={sky} />}
      </ScrollPanel>

      <Cinema
        showing={showing}
        onIndex={(index) => setShowing((s) => s && { ...s, index })}
        onClosed={() => {
          if (showing) turnTo(showing.shelf, showing.index);
          setShowing(null);
          releaseSong();
        }}
      />
    </section>
  );
}
