"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, CheckCircle2, ImagePlus, Loader2, Mail, ShieldCheck, Undo2, X } from "lucide-react";
import { changeStudentCodePeriodAction, checkStudentEmail, withdrawStudentApplicationAction } from "@/actions/students";
import type { StudentEmailKind } from "@/lib/academic-domains";
import { PERIODS, type Period } from "@/lib/pricing";
import {
  STUDENT_CONFIRM_HOURS,
  STUDENT_INSTITUTION_MAX,
  STUDENT_MIN_AGE,
  STUDENT_NAME_MAX,
  STUDENT_PHOTO_MAX_BYTES,
  STUDENT_PHOTO_MAX_DAYS,
} from "@/lib/students";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

const PERIOD_CHOICE: Record<Period, { title: string; note: string }> = {
  monthly: { title: "Monthly", note: "12 monthly bills discounted" },
  quarterly: { title: "Every 3 months", note: "4 quarterly bills discounted" },
  yearly: { title: "Yearly", note: "1 yearly bill discounted" },
};

const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Photos larger than this on their long side, or than `KEEP_BYTES`, are shrunk to a JPEG before upload. */
const MAX_SIDE = 2400;
const KEEP_BYTES = 4 * 1024 * 1024;
/** The preview's long side — the only copy of the photo kept on the page. */
const PREVIEW_MAX = 704;

type PreparedPhoto = { blob: Blob; name: string; bitmap: ImageBitmap };

/**
 * Read an ID photo the browser can decode — JPEG, PNG, WebP, and HEIC where
 * the browser can — and shrink anything big to a JPEG at most `MAX_SIDE` on its
 * long side, so a 50-megapixel phone photo isn't refused for its size. Null
 * when it can't be read or is still too big.
 */
async function preparePhoto(file: File): Promise<PreparedPhoto | null> {
  let full: ImageBitmap;
  try {
    // Turned the way the camera says, so a shrunk portrait photo isn't sideways.
    full = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return null;
  }
  try {
    const longSide = Math.max(full.width, full.height);
    let blob: Blob = file;
    let name = file.name;
    if (!PHOTO_TYPES.includes(file.type) || file.size > KEEP_BYTES || longSide > MAX_SIDE) {
      const scale = Math.min(1, MAX_SIDE / longSide);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(full.width * scale));
      canvas.height = Math.max(1, Math.round(full.height * scale));
      canvas.getContext("2d")?.drawImage(full, 0, 0, canvas.width, canvas.height);
      const shrunk = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
      if (!shrunk || shrunk.size > STUDENT_PHOTO_MAX_BYTES) return null;
      blob = shrunk;
      name = file.name.replace(/\.[^.]*$/, "") + ".jpg";
    }
    // Only a small copy is kept for the preview; the full-size one is let go now.
    const fit = Math.min(1, PREVIEW_MAX / longSide);
    const bitmap = await createImageBitmap(full, {
      resizeWidth: Math.max(1, Math.round(full.width * fit)),
      resizeHeight: Math.max(1, Math.round(full.height * fit)),
      resizeQuality: "medium",
    });
    return { blob, name, bitmap };
  } finally {
    full.close();
  }
}

/** The chosen photo, drawn on a canvas — the file never becomes markup or a URL on the page. */
function PhotoPreview({ bitmap }: { bitmap: ImageBitmap }) {
  const ref = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const scale = Math.min(1, 352 / bitmap.width, 224 / bitmap.height);
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  }, [bitmap]);
  return <canvas ref={ref} role="img" aria-label="Your student ID photo" className="h-28 w-44 rounded-md border object-contain" />;
}

/** What we say under the email box, once we know what kind of address it is. */
function EmailHint({ kind }: { kind: StudentEmailKind | null }) {
  if (!kind || kind === "invalid") return null;
  if (kind === "college") {
    return (
      <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 aria-hidden className="size-4 shrink-0" /> We recognise this college email. No ID photo needed.
      </p>
    );
  }
  const text =
    kind === "personal"
      ? "That's a personal address. Use your college email, or add a photo of your student ID below."
      : kind === "disposable"
        ? "That looks like a throwaway inbox. Use your college email, or an address you'll keep."
        : "We don't recognise this as a college email. Add a photo of your student ID below, or try another college address.";
  return <p className="text-sm text-muted-foreground">{text}</p>;
}

/**
 * The student discount form. The email box asks the server what kind of
 * address it is (`checkStudentEmail` — the lists stay on the server), and the
 * ID photo field appears only when it isn't a college email we recognise.
 * Sends multipart to `POST /api/student/apply`, which decides everything again.
 */
export function StudentApplyForm({ defaultName, defaultEmail }: { defaultName: string | null; defaultEmail: string | null }) {
  const router = useRouter();
  const [email, setEmail] = React.useState(defaultEmail ?? "");
  const [name, setName] = React.useState(defaultName ?? "");
  const [institution, setInstitution] = React.useState("");
  const [period, setPeriod] = React.useState<Period>("monthly");
  const [adult, setAdult] = React.useState(false);
  /** What the server said this address is — kept with the address it was asked about. */
  const [answer, setAnswer] = React.useState<{ email: string; kind: StudentEmailKind } | null>(null);
  const [photo, setPhoto] = React.useState<PreparedPhoto | null>(null);
  const [reading, setReading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const typed = email.trim().toLowerCase();
  const kind = EMAIL_LIKE.test(typed) && answer?.email === typed ? answer.kind : null;
  const needsPhoto = kind !== null && kind !== "college" && kind !== "invalid" && kind !== "disposable";

  // Ask what kind of address it is a moment after typing stops.
  React.useEffect(() => {
    if (!EMAIL_LIKE.test(typed) || answer?.email === typed) return;
    const t = window.setTimeout(async () => {
      const res = await checkStudentEmail(typed).catch(() => null);
      if (res?.ok) setAnswer({ email: typed, kind: res.kind });
    }, 400);
    return () => window.clearTimeout(t);
  }, [typed, answer]);

  // A decoded photo holds memory until it's closed: when it's replaced, removed, or the form goes away.
  const bitmap = photo?.bitmap;
  React.useEffect(() => () => bitmap?.close(), [bitmap]);

  async function pickPhoto(file: File | undefined) {
    if (!file) return;
    setReading(true);
    const prepared = await preparePhoto(file).finally(() => setReading(false));
    if (!prepared) {
      toast.error("We couldn't read that photo. Try a JPEG or PNG, or take the photo again.");
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setPhoto(prepared);
  }

  function clearPhoto() {
    setPhoto(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (needsPhoto && !photo) {
      setError("Add a photo of your student ID, or use your college email.");
      return;
    }
    const body = new FormData();
    body.set("email", email.trim());
    body.set("name", name);
    body.set("institution", institution);
    body.set("period", period);
    body.set("adult", adult ? "true" : "false");
    if (photo && needsPhoto) body.set("photo", photo.blob, photo.name);
    setPending(true);
    try {
      const res = await fetch("/api/student/apply", { method: "POST", body });
      const json = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      if (!res.ok) {
        if (json?.code === "student_photo_required") setAnswer({ email: typed, kind: "other" });
        setError(json?.error ?? "Couldn't send your application. Please try again.");
        return;
      }
      toast.success("Check your inbox for the confirmation link");
      router.refresh();
    } catch {
      setError("Couldn't reach SpendChat. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      <div className="space-y-2">
        <Label htmlFor="student-email">Your college email</Label>
        <Input
          id="student-email"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@college.edu"
        />
        {kind ? (
          <EmailHint kind={kind} />
        ) : (
          <p className="text-sm text-muted-foreground">
            No college email? Use any address you read, and add a photo of your student ID.
          </p>
        )}
      </div>

      <div className="grid gap-6 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="student-name">Your name, as on your student ID</Label>
          <Input
            id="student-name"
            autoComplete="name"
            required
            maxLength={STUDENT_NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="student-institution">College or university</Label>
          <Input
            id="student-institution"
            autoComplete="organization"
            required
            maxLength={STUDENT_INSTITUTION_MAX}
            value={institution}
            onChange={(e) => setInstitution(e.target.value)}
          />
        </div>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">How will you pay?</legend>
        <p className="text-sm text-muted-foreground">
          Your code works on Plus or Pro, billed this way. Either way it&apos;s 12 months of discount.
        </p>
        <div className="grid gap-2 pt-1 sm:grid-cols-3">
          {PERIODS.map((p) => (
            <label
              key={p}
              className={cn(
                "flex cursor-pointer flex-col gap-0.5 rounded-lg border px-3.5 py-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
                period === p ? "border-foreground bg-muted/50" : "hover:bg-muted/30",
              )}
            >
              <input
                type="radio"
                name="period"
                value={p}
                checked={period === p}
                onChange={() => setPeriod(p)}
                className="sr-only"
              />
              <span className="flex items-center justify-between text-sm font-medium">
                {PERIOD_CHOICE[p].title}
                {period === p ? <Check aria-hidden className="size-4" /> : null}
              </span>
              <span className="text-sm text-muted-foreground">{PERIOD_CHOICE[p].note}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {needsPhoto ? (
        <div className="space-y-2">
          <Label htmlFor="student-photo">Photo of your current student ID</Label>
          {photo ? (
            <div className="flex items-start gap-4 rounded-lg border p-3">
              <PhotoPreview bitmap={photo.bitmap} />
              <div className="min-w-0 flex-1 space-y-2 text-sm">
                <p className="break-all font-medium">{photo.name}</p>
                <p className="text-muted-foreground">{(photo.blob.size / 1024 / 1024).toFixed(1)} MB</p>
                <Button type="button" variant="outline" size="sm" onClick={clearPhoto}>
                  <X aria-hidden className="size-4" /> Remove
                </Button>
              </div>
            </div>
          ) : (
            <label
              htmlFor="student-photo"
              className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground transition-colors hover:bg-muted/30 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50"
            >
              {reading ? <Loader2 aria-hidden className="size-6 animate-spin" /> : <ImagePlus aria-hidden className="size-6" />}
              <span className="font-medium text-foreground">{reading ? "Reading the photo…" : "Choose or take a photo"}</span>
              <span>Any phone photo works — big ones are shrunk before they&apos;re sent</span>
            </label>
          )}
          <input
            ref={fileRef}
            id="student-photo"
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(e) => pickPhoto(e.target.files?.[0])}
          />
          <p className="flex gap-2 text-sm text-muted-foreground">
            <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              We need your name, your college and a date that&apos;s still valid. Cover your ID number if you like. The
              photo is encrypted, seen only by our team, and deleted as soon as it&apos;s checked ({STUDENT_PHOTO_MAX_DAYS}{" "}
              days at most).
            </span>
          </p>
        </div>
      ) : null}

      <label className="flex items-start gap-3 text-sm">
        <Checkbox checked={adult} onCheckedChange={(v) => setAdult(v === true)} className="mt-0.5" />
        <span>
          I&apos;m {STUDENT_MIN_AGE} or older, and I&apos;m studying at this college or university now.
        </span>
      </label>

      {error ? (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" size="lg" disabled={pending || !adult}>
          {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Mail aria-hidden className="size-4" />}
          Send confirmation email
        </Button>
        <p className="text-sm text-muted-foreground">
          We email a link to the address above. Click it within {STUDENT_CONFIRM_HOURS} hours.
        </p>
      </div>
    </form>
  );
}

/** Withdraw the application that's waiting, after a confirm. Its photo is deleted. */
export function WithdrawButton() {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  function withdraw() {
    startTransition(async () => {
      const res = await withdrawStudentApplicationAction();
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success("Withdrawn — you can send a new application");
      router.refresh();
    });
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={pending}>
          {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Undo2 aria-hidden className="size-4" />}
          Withdraw
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Withdraw this application?</AlertDialogTitle>
          <AlertDialogDescription>
            It stops here, and any photo you sent is deleted. You can apply again straight away.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction onClick={withdraw}>Withdraw</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Picked the wrong billing period? Swap an unused code for one on another
 * period — the server checks it hasn't been used yet.
 */
export function ChangeCodePeriod({ current }: { current: Period }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  function change(period: Period) {
    startTransition(async () => {
      const res = await changeStudentCodePeriodAction(period);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`Your new code is for ${PERIOD_CHOICE[period].title.toLowerCase()} billing — we've emailed it too`);
      router.refresh();
    });
  }
  return (
    <details className="mt-5 border-t pt-4 text-sm">
      <summary className="cursor-pointer font-medium [&::-webkit-details-marker]:hidden">
        Picked the wrong billing period?
      </summary>
      <p className="mt-2 text-muted-foreground">
        Switch your code to another one before you use it. Your old code stops working and you get a new one here and by
        email.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {PERIODS.filter((p) => p !== current).map((p) => (
          <Button key={p} type="button" variant="outline" size="sm" disabled={pending} onClick={() => change(p)}>
            {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
            Switch to {PERIOD_CHOICE[p].title.toLowerCase()}
          </Button>
        ))}
      </div>
    </details>
  );
}
