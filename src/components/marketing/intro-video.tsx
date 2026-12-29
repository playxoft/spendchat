"use client";

import * as React from "react";
import { Maximize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { getConsentServerSnapshot, getConsentSnapshot, subscribeConsent } from "@/lib/consent";
import { INTRO_VIDEO, PLAYER_ORIGIN, poster } from "@/lib/intro-video";
import { cn } from "@/lib/utils";

function playerSrc(autoplay: boolean, muted: boolean): string {
  const params = new URLSearchParams({
    autoplay: autoplay ? "1" : "0",
    mute: muted ? "1" : "0",
    playsinline: "1",
    // YouTube's own control bar off — a documented parameter — and our small
    // pill in its place (playback-control overlays are allowed by YouTube's
    // developer policies; covering or cropping the player is not, so we don't).
    controls: "0",
    rel: "0",
    iv_load_policy: "3",
    loop: "1",
    playlist: INTRO_VIDEO.id,
    cc_load_policy: "1",
    enablejsapi: "1",
    origin: window.location.origin,
  });
  return `${PLAYER_ORIGIN}/embed/${INTRO_VIDEO.id}?${params}`;
}

/** YouTube's player states, as its messages report them. */
const PLAYING = 1;
const PAUSED = 2;
const BUFFERING = 3;

/** The longest the poster stays up after the player loads, if it never says it's playing. */
const FADE_IN_FALLBACK_MS = 4000;

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

type PlayerInfo = { muted?: unknown; playerState?: unknown; currentTime?: unknown; duration?: unknown };

/**
 * The home page's product video: YouTube's embedded player, loaded when it
 * scrolls near the screen and playing muted (the only way browsers allow
 * autoplay). YouTube's control bar is turned off (`controls=0`) and one small
 * pill of ours does play/pause, sound, time and fullscreen; the poster stays
 * under the player and it fades in once it's actually playing, so the load's
 * black frames and spinner never show. It pauses while scrolled away and
 * carries on when back. Everything goes through YouTube's postMessage player
 * API; nothing covers or crops the player.
 *
 * Someone who declined cookies (or whose browser sends Global Privacy
 * Control) gets the poster and a play button instead: nothing from YouTube
 * loads until they press it. Reduced-motion visitors also start it themselves.
 */
export function IntroVideo({ className }: { className?: string }) {
  const box = React.useRef<HTMLDivElement>(null);
  const frame = React.useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = React.useState<string | null>(null);
  const [muted, setMuted] = React.useState(true);
  const [state, setState] = React.useState<number | null>(null);
  const [time, setTime] = React.useState({ current: 0, duration: 0 });
  const [shown, setShown] = React.useState(false);
  const pausedByScroll = React.useRef(false);
  // YouTube's `autoplay=1` isn't reliable in an embed, so the start is also
  // asked for once the player says it's ready ("muted" from scrolling in,
  // "sound" from the click-to-play button).
  const startWhenReady = React.useRef<"muted" | "sound" | null>(null);
  const heard = React.useRef(false);
  const consent = React.useSyncExternalStore(subscribeConsent, getConsentSnapshot, getConsentServerSnapshot);
  const clickToPlay = consent === "denied";
  const playing = state === PLAYING || state === BUFFERING;

  const command = React.useCallback((func: string, args: unknown[] = []) => {
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args }), PLAYER_ORIGIN);
  }, []);

  // Load near the screen; pause while away, resume when back (only if we paused it).
  React.useEffect(() => {
    const el = box.current;
    if (!el || clickToPlay) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.isIntersecting) {
          // Reduced-motion visitors start it themselves, from the poster.
          if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
          setSrc((current) => {
            if (current) return current;
            startWhenReady.current = "muted";
            return playerSrc(true, true);
          });
          if (pausedByScroll.current) {
            pausedByScroll.current = false;
            command("playVideo");
          }
        } else if (frame.current) {
          pausedByScroll.current = true;
          command("pauseVideo");
        }
      },
      { rootMargin: "200px 0px", threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [clickToPlay, command]);

  // The player's messages: start it once it's ready, and follow its state,
  // sound and time so the pill never says the wrong thing.
  React.useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.origin !== PLAYER_ORIGIN || typeof e.data !== "string") return;
      let data: { event?: string; info?: PlayerInfo | number };
      try {
        data = JSON.parse(e.data);
      } catch {
        return; // Not the player's message.
      }
      heard.current = true;
      if ((data.event === "onReady" || data.event === "initialDelivery") && startWhenReady.current) {
        if (startWhenReady.current === "muted") command("mute");
        startWhenReady.current = null;
        command("playVideo");
      }
      if (data.event === "onStateChange" && typeof data.info === "number") setState(data.info);
      if (data.event === "infoDelivery" && data.info && typeof data.info === "object") {
        const info = data.info;
        if (typeof info.muted === "boolean") setMuted(info.muted);
        if (typeof info.playerState === "number") setState(info.playerState);
        if (typeof info.currentTime === "number" || typeof info.duration === "number") {
          setTime((t) => ({
            current: typeof info.currentTime === "number" ? info.currentTime : t.current,
            duration: typeof info.duration === "number" && info.duration > 0 ? info.duration : t.duration,
          }));
        }
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [command]);

  // Fade the player in once it plays — or after a few seconds regardless, so
  // the poster never sits under a player that loaded but stayed quiet.
  React.useEffect(() => {
    if (!src || shown) return;
    const t = window.setTimeout(() => setShown(true), state === PLAYING ? 150 : FADE_IN_FALLBACK_MS);
    return () => window.clearTimeout(t);
  }, [src, state, shown]);

  function listen() {
    // Ask the player to report its state as it changes — again every 250 ms
    // until it answers, as YouTube's own API does, since its script may not
    // be running yet when the frame's load event fires.
    heard.current = false;
    let tries = 0;
    const ask = () => {
      if (heard.current || tries++ > 20) return;
      frame.current?.contentWindow?.postMessage(
        JSON.stringify({ event: "listening", id: "intro-video", channel: "widget" }),
        PLAYER_ORIGIN,
      );
      window.setTimeout(ask, 250);
    };
    ask();
  }

  function start(withSound: boolean) {
    setMuted(!withSound);
    startWhenReady.current = withSound ? "sound" : "muted";
    setSrc(playerSrc(true, !withSound));
  }

  function togglePlay() {
    if (playing) {
      command("pauseVideo");
      setState(PAUSED);
    } else {
      command("playVideo");
      setState(PLAYING);
    }
  }

  function toggleSound() {
    if (muted) {
      command("unMute");
      command("setVolume", [100]);
      command("playVideo");
    } else {
      command("mute");
    }
    setMuted(!muted);
  }

  function fullscreen() {
    void frame.current?.requestFullscreen?.().catch(() => {});
  }

  function seek(e: React.MouseEvent<HTMLButtonElement>) {
    if (!time.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    const to = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * time.duration;
    command("seekTo", [to, true]);
    setTime((t) => ({ ...t, current: to }));
  }

  const progress = time.duration ? Math.min(1, time.current / time.duration) : 0;

  return (
    <div className={className}>
      <div
        ref={box}
        className="group/video relative aspect-video overflow-hidden rounded-2xl border border-foreground/10 bg-neutral-950 shadow-2xl shadow-foreground/10 ring-1 ring-foreground/5"
      >
        {/* The poster sits under the player, so the player fades in over it. */}
        <div
          aria-hidden
          className="absolute inset-0 bg-cover bg-center"
          style={{ backgroundImage: `url(${poster("maxresdefault")}), url(${poster("hqdefault")})` }}
        />

        {src ? (
          <iframe
            ref={frame}
            src={src}
            title={INTRO_VIDEO.title}
            onLoad={listen}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            className={cn(
              "absolute inset-0 size-full transition-opacity duration-700 ease-out",
              shown ? "opacity-100" : "opacity-0",
            )}
          />
        ) : (
          <button
            type="button"
            onClick={() => start(true)}
            className="group/play absolute inset-0 flex items-center justify-center outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-ring/60"
          >
            <span className="flex size-20 items-center justify-center rounded-full bg-white/90 text-neutral-950 shadow-2xl ring-1 ring-black/10 backdrop-blur transition-transform duration-200 group-hover/play:scale-105">
              <Play aria-hidden className="ml-1 size-8 fill-current" />
            </span>
            <span className="sr-only">Play the video: {INTRO_VIDEO.title}</span>
          </button>
        )}

        {src ? (
          // Our playback controls, in the corner YouTube's player leaves free with
          // `controls=0`. Compact while it plays; time, progress and full screen
          // join on hover or keyboard focus, and stay while it's paused.
          <div
            className={cn(
              "absolute bottom-3 left-3 flex items-center gap-1 rounded-full bg-neutral-950/60 p-1 text-white shadow-lg ring-1 ring-white/10 backdrop-blur-md transition-opacity duration-300",
              shown ? "opacity-100" : "pointer-events-none opacity-0",
            )}
          >
            <button
              type="button"
              onClick={togglePlay}
              aria-label={playing ? "Pause the video" : "Play the video"}
              className="flex size-9 items-center justify-center rounded-full outline-none transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/70"
            >
              {playing ? (
                <Pause aria-hidden className="size-4 fill-current" />
              ) : (
                <Play aria-hidden className="ml-0.5 size-4 fill-current" />
              )}
            </button>
            <button
              type="button"
              onClick={toggleSound}
              aria-label={muted ? "Turn sound on" : "Mute"}
              className={cn(
                "flex h-9 items-center gap-1.5 rounded-full px-2.5 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white/70",
                muted ? "bg-white text-neutral-950 hover:bg-white/90" : "hover:bg-white/15",
              )}
            >
              {muted ? <VolumeX aria-hidden className="size-4" /> : <Volume2 aria-hidden className="size-4" />}
              {muted ? <span>Sound on</span> : null}
            </button>
            <div
              className={cn(
                "flex items-center gap-2 overflow-hidden transition-[max-width,opacity] duration-300",
                playing
                  ? "max-w-0 opacity-0 group-focus-within/video:max-w-80 group-focus-within/video:opacity-100 group-hover/video:max-w-80 group-hover/video:opacity-100"
                  : "max-w-80 opacity-100",
              )}
            >
              <button
                type="button"
                onClick={seek}
                aria-label="Jump to a point in the video"
                tabIndex={time.duration ? 0 : -1}
                className="relative ml-1 h-9 w-28 shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white/70 sm:w-36"
              >
                <span aria-hidden className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/25" />
                <span
                  aria-hidden
                  className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white"
                  style={{ width: `${progress * 100}%` }}
                />
              </button>
              <span className="shrink-0 text-sm tabular-nums text-white/85">
                {clock(time.current)}
                {time.duration ? ` / ${clock(time.duration)}` : ""}
              </span>
              <button
                type="button"
                onClick={fullscreen}
                aria-label="Watch full screen"
                className="flex size-9 shrink-0 items-center justify-center rounded-full outline-none transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <Maximize aria-hidden className="size-4" />
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm text-muted-foreground">
        <span>{clickToPlay ? "Press play to load the video from YouTube." : "2 minutes · starts without sound"}</span>
        <a
          href={`https://www.youtube.com/watch?v=${INTRO_VIDEO.id}`}
          target="_blank"
          rel="noreferrer"
          className="underline-offset-4 hover:text-foreground hover:underline"
        >
          Watch on YouTube
        </a>
      </div>
    </div>
  );
}
