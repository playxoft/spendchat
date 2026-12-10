"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Bug, ImageOff, Lightbulb, Loader2, Maximize2, MessageCircle, Send } from "lucide-react";
import { toast } from "sonner";
import { Segmented, type SegmentOption } from "@/components/pricing/segmented";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useIsMac } from "@/hooks/use-shortcut";
import {
  FEEDBACK_MESSAGE_MAX,
  feedbackErrorMessage,
  isSendShortcut,
  screenshotFileName,
  type FeedbackKind,
} from "@/lib/feedback-client";
import { describeShortcut, formatShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import {
  captureScreenshot,
  snapshotOrigin,
  waitForMenusToClose,
  type FeedbackOrigin,
} from "./feedback-capture";

const SEND_COMBO = "mod+enter";

/**
 * How long after the dialog opens the capture starts. Copying the page holds
 * the main thread for a moment; started at once it would freeze the dialog
 * halfway through its entrance (100ms).
 */
const CAPTURE_DELAY_MS = 180;

/** Past nine tenths of the cap the counter turns amber, as the AI note's does. */
const COUNT_WARN_AT = 0.9;

const KIND_OPTIONS: SegmentOption<FeedbackKind>[] = [
  { value: "bug", label: <><Bug className="size-4" aria-hidden /> Bug</> },
  { value: "idea", label: <><Lightbulb className="size-4" aria-hidden /> Idea</> },
  { value: "other", label: <><MessageCircle className="size-4" aria-hidden /> Other</> },
];

const PLACEHOLDERS: Record<FeedbackKind, string> = {
  bug: "What happened, and what did you expect to happen?",
  idea: "What would make SpendChat better for you?",
  other: "What's on your mind?",
};

type Shot =
  | { status: "capturing" }
  | { status: "ready"; blob: Blob; url: string }
  | { status: "failed" };

type Session = { id: number; origin: FeedbackOrigin };

let sessionCount = 0;

/**
 * "Send feedback" from the account menu. `start()` waits for the menu to
 * finish closing, notes where the person is (page, browser, window), and opens
 * the dialog; the dialog then takes the screenshot behind itself, leaving its
 * own layer out. Render `dialog` anywhere — it portals.
 */
export function useFeedbackDialog(): { start: () => void; dialog: ReactNode } {
  const [session, setSession] = useState<Session | null>(null);
  const [open, setOpen] = useState(false);
  const starting = useRef(false);

  const start = useCallback(() => {
    if (starting.current) return;
    starting.current = true;
    void (async () => {
      try {
        await waitForMenusToClose();
        sessionCount += 1;
        setSession({ id: sessionCount, origin: snapshotOrigin() });
        setOpen(true);
      } finally {
        starting.current = false;
      }
    })();
  }, []);

  // Once closed — after its exit animation — the session goes, and with it
  // the screenshot and its object URL.
  useEffect(() => {
    if (open || !session) return;
    const timer = setTimeout(() => setSession(null), 400);
    return () => clearTimeout(timer);
  }, [open, session]);

  return {
    start,
    dialog: session ? (
      <FeedbackDialog key={session.id} origin={session.origin} open={open} onOpenChange={setOpen} />
    ) : null,
  };
}

function FeedbackDialog({
  origin,
  open,
  onOpenChange,
}: {
  origin: FeedbackOrigin;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const isMac = useIsMac();
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [message, setMessage] = useState("");
  const [include, setInclude] = useState(true);
  const [shot, setShot] = useState<Shot>({ status: "capturing" });
  const [zoomed, setZoomed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messageId = useId();
  const countId = useId();
  const switchId = useId();
  const noteId = useId();

  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    const timer = setTimeout(() => {
      void captureScreenshot(origin.view).then((blob) => {
        if (cancelled) return;
        if (blob) {
          url = URL.createObjectURL(blob);
          setShot({ status: "ready", blob, url });
        } else {
          setShot({ status: "failed" });
        }
      });
    }, CAPTURE_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [origin]);

  const length = message.length;
  const trimmed = message.trim();
  // Only a screenshot the person has seen goes out: while it's still being
  // taken (at most `SCREENSHOT_CAPTURE_TIMEOUT_MS`) and they've left it on,
  // Send waits — it never attaches a picture that turns up after they pressed it.
  const waitingForShot = include && shot.status === "capturing";

  async function send() {
    if (pending || waitingForShot) return;
    if (!trimmed) {
      setError("Write a few words first");
      textareaRef.current?.focus();
      return;
    }
    setPending(true);
    setError(null);
    try {
      // "ready" is what the thumbnail shows, so this is the picture they saw.
      const screenshot = include && shot.status === "ready" ? shot.blob : null;
      const form = new FormData();
      form.set("kind", kind);
      form.set("message", trimmed);
      form.set("pagePath", origin.pagePath);
      form.set("client", origin.client);
      if (screenshot) {
        form.set(
          "screenshot",
          new File([screenshot], screenshotFileName(screenshot.type), { type: screenshot.type }),
        );
      }
      const res = await fetch("/api/feedback", { method: "POST", body: form });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setError(feedbackErrorMessage(res.status, body));
        return;
      }
      toast.success("Thanks — your feedback was sent");
      onOpenChange(false);
    } catch {
      setError("Couldn't send your feedback — check your connection and try again");
    } finally {
      setPending(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send();
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (
      !isSendShortcut({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        isComposing: event.nativeEvent.isComposing,
      })
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void send();
  }

  const sendKeys = formatShortcut(SEND_COMBO, isMac);
  const sendSpoken = describeShortcut(SEND_COMBO, isMac);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          // Keeps this layer out of the screenshot taken behind it
          // (`FEEDBACK_DIALOG_ATTR` in ./feedback-capture).
          data-feedback-dialog=""
          className="sm:max-w-md"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            textareaRef.current?.focus();
          }}
        >
          <form onSubmit={onSubmit} onKeyDown={onKeyDown} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Send feedback</DialogTitle>
              <DialogDescription>
                Found a bug, or have an idea? Tell us — every message is read.
              </DialogDescription>
            </DialogHeader>

            <Segmented label="Kind of feedback" value={kind} onChange={setKind} options={KIND_OPTIONS} />

            <div className="grid gap-1.5">
              <Label htmlFor={messageId} className="sr-only">
                Your feedback
              </Label>
              <Textarea
                ref={textareaRef}
                id={messageId}
                value={message}
                onChange={(event) => {
                  setMessage(event.target.value);
                  if (error) setError(null);
                }}
                placeholder={PLACEHOLDERS[kind]}
                maxLength={FEEDBACK_MESSAGE_MAX}
                aria-describedby={countId}
                className="max-h-64 min-h-28 resize-none"
              />
              <p
                id={countId}
                className={cn(
                  "text-right text-[0.6875rem] leading-4 tabular-nums transition-colors",
                  length >= FEEDBACK_MESSAGE_MAX
                    ? "text-destructive"
                    : length >= FEEDBACK_MESSAGE_MAX * COUNT_WARN_AT
                      ? "text-amber-600 dark:text-amber-500"
                      : "text-muted-foreground/70",
                )}
              >
                <span aria-hidden>
                  {length.toLocaleString("en-US")} / {FEEDBACK_MESSAGE_MAX.toLocaleString("en-US")}
                </span>
                <span className="sr-only">
                  {length.toLocaleString("en-US")} of {FEEDBACK_MESSAGE_MAX.toLocaleString("en-US")} characters
                </span>
              </p>
            </div>

            <ScreenshotRow
              shot={shot}
              include={include}
              onIncludeChange={setInclude}
              onZoom={() => setZoomed(true)}
              aspect={origin.view.width / Math.max(1, origin.view.height)}
              switchId={switchId}
              noteId={noteId}
            />

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={pending || waitingForShot || !trimmed}
                aria-label={
                  pending
                    ? "Sending feedback"
                    : waitingForShot
                      ? "Taking screenshot — Send is ready once it's shown"
                      : `Send feedback (${sendSpoken})`
                }
                className="gap-1.5"
              >
                {pending || waitingForShot ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Send className="size-4" />
                )}
                {pending ? "Sending…" : waitingForShot ? "Taking screenshot…" : "Send"}
                {!pending && !waitingForShot ? (
                  <span aria-hidden className="hidden text-xs font-semibold tracking-wide opacity-80 sm:inline">
                    {sendKeys}
                  </span>
                ) : null}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {shot.status === "ready" ? (
        <Dialog open={zoomed} onOpenChange={setZoomed}>
          <DialogContent
            data-feedback-dialog=""
            closeOnOutsideClick
            className="gap-2 p-2 sm:max-w-[min(72rem,calc(100%-2rem))]"
          >
            <DialogTitle className="sr-only">Screenshot</DialogTitle>
            <DialogDescription className="sr-only">
              The screenshot that will be sent with your feedback.
            </DialogDescription>
            {/* eslint-disable-next-line @next/next/no-img-element -- a local blob URL; nothing to optimise */}
            <img
              src={shot.url}
              alt="Screenshot of the page you were on"
              className="max-h-[calc(100dvh-4rem)] w-full rounded-lg object-contain"
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

/** The thumbnail (tap for the full picture), the switch, and what the picture contains. */
function ScreenshotRow({
  shot,
  include,
  onIncludeChange,
  onZoom,
  aspect,
  switchId,
  noteId,
}: {
  shot: Shot;
  include: boolean;
  onIncludeChange: (include: boolean) => void;
  onZoom: () => void;
  /** The window's width over its height, so the frame is the picture's shape. */
  aspect: number;
  switchId: string;
  noteId: string;
}) {
  // A frame of the window's shape, 72px tall and no wider than 128px — a
  // phone's tall shot gets a narrow frame, a desktop's a wide one.
  const frame = "relative h-18 max-w-32 shrink-0 overflow-hidden rounded-md border bg-muted";
  const frameStyle = { aspectRatio: String(Math.min(Math.max(aspect, 0.4), 2.5)) };

  if (shot.status === "failed") {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-dashed px-3 py-2.5 text-sm text-muted-foreground">
        <ImageOff className="size-4 shrink-0" aria-hidden />
        Couldn&apos;t take a screenshot
      </div>
    );
  }

  return (
    <div className="flex items-start gap-3 rounded-lg border p-2.5">
      {shot.status === "ready" ? (
        <button
          type="button"
          onClick={onZoom}
          className={cn(
            frame,
            "group cursor-zoom-in outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          )}
          style={frameStyle}
          aria-label="View the screenshot larger"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a local blob URL; nothing to optimise */}
          <img
            src={shot.url}
            alt=""
            className={cn(
              "size-full object-cover object-top transition-opacity",
              !include && "opacity-40 grayscale",
            )}
          />
          <span
            aria-hidden
            className="absolute inset-0 grid place-items-center bg-black/0 text-white opacity-0 transition group-hover:bg-black/35 group-hover:opacity-100 group-focus-visible:bg-black/35 group-focus-visible:opacity-100"
          >
            <Maximize2 className="size-4" />
          </span>
        </button>
      ) : (
        <div className={cn(frame, "grid place-items-center")} style={frameStyle}>
          <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
          <span className="sr-only">Taking a screenshot…</span>
        </div>
      )}
      <div className="grid min-w-0 gap-1.5">
        <div className="flex items-center gap-2">
          <Switch
            id={switchId}
            size="sm"
            checked={include}
            onCheckedChange={onIncludeChange}
            aria-describedby={noteId}
          />
          <Label htmlFor={switchId} className="text-sm font-medium">
            Include screenshot
          </Label>
        </div>
        <p id={noteId} className="text-xs leading-relaxed text-muted-foreground">
          {shot.status === "capturing" ? "Taking a screenshot… " : null}
          The screenshot shows what&apos;s on your screen right now, amounts included. Only the
          SpendChat team sees it.
        </p>
      </div>
    </div>
  );
}
