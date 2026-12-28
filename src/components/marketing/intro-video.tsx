"use client";

import * as React from "react";
import { Play, Volume2, VolumeX } from "lucide-react";
import { getConsentServerSnapshot, getConsentSnapshot, subscribeConsent } from "@/lib/consent";
import { INTRO_VIDEO, PLAYER_ORIGIN, poster } from "@/lib/intro-video";
import { cn } from "@/lib/utils";

function playerSrc(autoplay: boolean, muted: boolean): string {
  const params = new URLSearchParams({
    autoplay: autoplay ? "1" : "0",
    mute: muted ? "1" : "0",
    playsinline: "1",
    controls: "1",
    rel: "0",
    loop: "1",
    playlist: INTRO_VIDEO.id,
    cc_load_policy: "1",
    enablejsapi: "1",
    origin: window.location.origin,
  });
  return `${PLAYER_ORIGIN}/embed/${INTRO_VIDEO.id}?${params}`;
}

/**
 * The home page's product video: YouTube's player, loaded when it scrolls
 * near the screen and playing muted (the only way browsers allow autoplay),
 * with its own controls plus a "Turn sound on" button. It pauses while
 * scrolled away and carries on when back.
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
  const pausedByScroll = React.useRef(false);
  // YouTube's `autoplay=1` isn't reliable in an embed, so the start is also
  // asked for once the player says it's ready ("muted" from scrolling in,
  // "sound" from the click-to-play button).
  const startWhenReady = React.useRef<"muted" | "sound" | null>(null);
  const heard = React.useRef(false);
  const consent = React.useSyncExternalStore(subscribeConsent, getConsentSnapshot, getConsentServerSnapshot);
  const clickToPlay = consent === "denied";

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
          const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          setSrc((current) => {
            if (current) return current;
            startWhenReady.current = still ? null : "muted";
            return playerSrc(!still, true);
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

  // The player's messages: start it once it's ready, and follow its own mute
  // button so ours never says the wrong thing.
  React.useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.origin !== PLAYER_ORIGIN || typeof e.data !== "string") return;
      let data: { event?: string; info?: { muted?: unknown } };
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
      if (data.event === "infoDelivery" && typeof data.info?.muted === "boolean") setMuted(data.info.muted);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [command]);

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

  return (
    <div className={className}>
      <div
        ref={box}
        className="relative aspect-video overflow-hidden rounded-2xl border bg-muted shadow-xl ring-1 ring-foreground/5"
      >
        {src ? (
          <iframe
            ref={frame}
            src={src}
            title={INTRO_VIDEO.title}
            onLoad={listen}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            className="absolute inset-0 size-full"
          />
        ) : (
          <>
            <div
              aria-hidden
              className="absolute inset-0 bg-cover bg-center"
              style={{ backgroundImage: `url(${poster("maxresdefault")}), url(${poster("hqdefault")})` }}
            />
            {clickToPlay ? (
              <button
                type="button"
                onClick={() => {
                  setMuted(false);
                  startWhenReady.current = "sound";
                  setSrc(playerSrc(true, false));
                }}
                className="group absolute inset-0 flex items-center justify-center bg-black/20 outline-none focus-visible:ring-4 focus-visible:ring-ring/60"
              >
                <span className="flex size-16 items-center justify-center rounded-full bg-black/75 text-white shadow-lg transition-transform group-hover:scale-105">
                  <Play aria-hidden className="ml-1 size-7 fill-current" />
                </span>
                <span className="sr-only">Play the video: {INTRO_VIDEO.title}</span>
              </button>
            ) : null}
          </>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted-foreground">
        {src ? (
          <button
            type="button"
            onClick={toggleSound}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
              muted && "border-foreground/20 bg-background text-foreground",
            )}
          >
            {muted ? <VolumeX aria-hidden className="size-3.5" /> : <Volume2 aria-hidden className="size-3.5" />}
            {muted ? "Turn sound on" : "Mute"}
          </button>
        ) : (
          <span>{clickToPlay ? "Press play to load the video from YouTube." : "2 minutes · plays without sound"}</span>
        )}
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
