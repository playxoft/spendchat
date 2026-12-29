import Link from "next/link";
import {
  ArrowRight,
  BadgeCheck,
  CalendarRange,
  FileText,
  GraduationCap,
  PiggyBank,
  Receipt,
  ShieldCheck,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FaqSection } from "@/components/marketing/faq-section";
import { JsonLd } from "@/components/json-ld";
import { PrimaryCtaButton } from "@/components/marketing/primary-cta";
import { checkoutCurrency } from "@/lib/checkout";
import { marketingCta } from "@/lib/marketing";
import { pricingCountry } from "@/lib/pricing-country";
import { PLAN_NAMES, SPLIT_GROUP_MAX_PEOPLE } from "@/lib/plans";
import {
  PAID_PERSONAL_PLANS,
  PERIODS,
  STUDENT_DISCOUNT,
  STUDENT_DISCOUNT_MONTHS,
  formatAmount,
  pct,
  studentDiscountCycles,
  studentOffer,
  studentQuote,
  type Currency,
  type Period,
} from "@/lib/pricing";
import { createMetadata, faqJsonLd, type Faq } from "@/lib/seo";
import {
  STUDENT_APPLY_HREF,
  STUDENT_CODE_VALID_DAYS,
  STUDENT_CONFIRM_HOURS,
  STUDENT_MIN_AGE,
  STUDENT_PHOTO_MAX_DAYS,
  STUDENT_RECORD_YEARS,
  STUDENT_REPLY_WORKING_DAYS,
} from "@/lib/students";

// Per request: the price table is in the visitor's currency.
export const dynamic = "force-dynamic";

const RATE = pct(STUDENT_DISCOUNT);

export const metadata = createMetadata({
  title: `Student Discount: ${RATE} Off Plus and Pro for a Year`,
  description: `Students ${STUDENT_MIN_AGE}+ get ${RATE} off SpendChat Plus or Pro for 12 months, billed monthly, quarterly or yearly. Verify with a college email in a minute, or a student ID. Here's how.`,
  path: "/student",
});

const PERIOD_NAME: Record<Period, string> = {
  monthly: "Monthly",
  quarterly: "Every 3 months",
  yearly: "Yearly",
};

const BILLS: Record<Period, string> = {
  monthly: "12 monthly bills",
  quarterly: "4 quarterly bills",
  yearly: "1 yearly bill",
};

function studentFaqs(): Faq[] {
  return [
    {
      q: "How much is the SpendChat student discount?",
      a: `${studentOffer()} on Plus or Pro, for ${STUDENT_DISCOUNT_MONTHS} months whichever way you pay: ${BILLS.monthly}, ${BILLS.quarterly} or ${BILLS.yearly}. The Free plan is free for everyone, forever.`,
    },
    {
      q: "Who can get it?",
      a: `Anyone ${STUDENT_MIN_AGE} or older who is studying at a college, university or equivalent — full-time, part-time or online, undergraduate or postgraduate, in any country. You prove it with your college email address or a photo of your current student ID.`,
    },
    {
      q: "How do I get my code?",
      a: `Sign in (or create a free account) and fill in the short form on this page: your college email, your name and college, and how you'll pay. We email you a link; click it within ${STUDENT_CONFIRM_HOURS} hours to confirm the address is yours. A college email we recognise gets its one-time code straight away. Otherwise you add a photo of your current student ID, and a person on our team checks it within ${STUDENT_REPLY_WORKING_DAYS} working days.`,
    },
    {
      q: "How long does it take to get my code?",
      a: `With a college email we recognise, about a minute: the code shows as soon as you confirm your email, and we email it to you too. With a student ID photo, within ${STUDENT_REPLY_WORKING_DAYS} working days. You can see where your application is in SpendChat any time, under Student discount.`,
    },
    {
      q: "Do I need a .edu email?",
      a: "No. We recognise about 30,000 college and university email domains worldwide, whatever the ending (.edu, .ac.in, .ac.uk and so on), from two open lists. If yours isn't on them, or your college doesn't give you an email, a photo of your current student ID does the same job.",
    },
    {
      q: "What happens after the year?",
      a: `Your plan renews at its normal price, and you can cancel or move to the Free plan at any time before then. The student discount is once per person, so it can't be renewed for a second year.`,
    },
    {
      q: "Can I get the student discount again on another account?",
      a: `No — it's one per person, ever. We keep the email addresses you verified with for ${STUDENT_RECORD_YEARS} years, even if you delete your account, so the same student can't claim it twice.`,
    },
    {
      q: "What happens to my student ID photo?",
      a: `We only check that you're a current student: your name, your college and a date that's still valid, so cover the ID number if you like. The photo is encrypted before it's stored, only our team can open it, and it's deleted as soon as we've checked it — never kept longer than ${STUDENT_PHOTO_MAX_DAYS} days.`,
    },
    {
      q: `Is it ${RATE} off Plus and Pro both?`,
      a: `Yes. The code works on Plus or Pro, on the billing period you pick in the form, and if you switch between Plus and Pro during your year the discount comes with you. Picked the wrong billing period? Switch your code to another one in SpendChat before you use it. It's for plans only, not AI top-ups, one code works once, and you have ${STUDENT_CODE_VALID_DAYS} days to use it.`,
    },
    {
      q: "Can I try SpendChat before I ask for the discount?",
      a: "Yes. The Free plan has unlimited transactions, voice entry, budgets, split bills and file storage, with no card needed. Ask for your code whenever you're ready to upgrade.",
    },
  ];
}

const USES = [
  {
    icon: Wallet,
    title: "Know where your allowance goes",
    body: "Type “chai 20, metro 45, notes 120” like a message and it's three tidy expenses. See what's left for the month at a glance.",
  },
  {
    icon: Users,
    title: "Split rent and bills with flatmates",
    body: `Split groups of up to ${SPLIT_GROUP_MAX_PEOPLE} people work out who owes whom, on every plan. Nobody needs a calculator at the end of the month.`,
  },
  {
    icon: PiggyBank,
    title: "Budgets that warn you early",
    body: "Set a monthly limit for food, transport or going out, and get a nudge before you run past it, not after.",
  },
  {
    icon: Receipt,
    title: "Receipts and documents in one place",
    body: "Keep fee receipts, hostel bills and scholarship letters beside the payments they belong to.",
  },
  {
    icon: Sparkles,
    title: "Ask about your money",
    body: "“How much did I spend on food this month?” SpendChat AI answers from your own numbers.",
  },
  {
    icon: FileText,
    title: "Invoices for freelance work",
    body: "Tutoring or design gigs on the side? Send a proper invoice and mark it paid when the money lands.",
  },
];

export default async function StudentPage() {
  const currency: Currency = checkoutCurrency(undefined, await pricingCountry());
  const faqs = studentFaqs();

  return (
    <div className="relative">
      <JsonLd data={faqJsonLd(faqs)} />

      {/* Hero */}
      <section className="mx-auto max-w-4xl px-4 pt-14 pb-16 text-center sm:pt-20">
        <span className="inline-flex items-center gap-1.5 rounded-full border bg-background px-3 py-1 text-sm text-muted-foreground">
          <GraduationCap className="size-3.5" aria-hidden /> For students {STUDENT_MIN_AGE}+
        </span>
        <h1 className="mt-5 text-balance text-4xl font-semibold tracking-tight sm:text-6xl">
          Student discount: {RATE} off SpendChat for a year
        </h1>
        <p className="mx-auto mt-5 max-w-2xl text-pretty text-lg text-muted-foreground">
          The expense tracker you use like a chat, at a student price. {studentOffer()} on Plus or Pro for{" "}
          {STUDENT_DISCOUNT_MONTHS} months, whichever way you pay, after a quick check that you&apos;re studying.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button asChild className={marketingCta}>
            {/* A full page load: through sign-in, into the app (`lib/app-entry.ts`). */}
            <a
              href={STUDENT_APPLY_HREF}
              data-track-event="cta_click"
              data-track-params={JSON.stringify({ location: "student_hero", label: "apply_for_student_code" })}
            >
              <GraduationCap aria-hidden /> Apply for your code
            </a>
          </Button>
          <PrimaryCtaButton
            label="Create your free account"
            trackLabel="create_free_account"
            location="student_hero"
            icon={<ArrowRight />}
            variant="outline"
            className={marketingCta}
          />
        </div>
        <p className="mt-5 text-sm text-muted-foreground">
          A college email can get its code in about a minute; a student ID photo is checked within{" "}
          {STUDENT_REPLY_WORKING_DAYS} working days. No card needed to start.
        </p>
      </section>

      {/* What you get */}
      <section aria-labelledby="what-you-get" className="border-y bg-muted/30">
        <div className="mx-auto max-w-6xl px-4 py-16">
          <h2 id="what-you-get" className="text-center text-3xl font-semibold tracking-tight">
            What you get
          </h2>
          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {[
              {
                icon: BadgeCheck,
                title: `${RATE} off Plus or Pro`,
                body: "More AI actions, storage and people to share with, at a student price.",
              },
              {
                icon: CalendarRange,
                title: `${STUDENT_DISCOUNT_MONTHS} months, any billing period`,
                body: `One year of discount whichever way you pay: ${BILLS.monthly}, ${BILLS.quarterly} or ${BILLS.yearly}.`,
              },
              {
                icon: ShieldCheck,
                title: "Everything else stays the same",
                body: "Cancel any time, export your data any time, and nothing you've added is ever deleted if you go back to Free.",
              },
            ].map((card) => (
              <div key={card.title} className="rounded-2xl border bg-card p-6">
                <card.icon className="size-5 text-muted-foreground" aria-hidden />
                <h3 className="mt-4 font-medium">{card.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{card.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Student prices */}
      <section aria-labelledby="student-prices" className="mx-auto max-w-4xl px-4 py-20">
        <div className="mx-auto max-w-2xl text-center">
          <h2 id="student-prices" className="text-3xl font-semibold tracking-tight">
            Student prices
          </h2>
          <p className="mt-3 text-muted-foreground">
            What you pay each billing period with a {RATE} student code, and what the discounted year saves you.
          </p>
        </div>
        <div className="mt-10 overflow-x-auto rounded-2xl border">
          <table className="w-full text-sm">
            <caption className="sr-only">Student prices for Plus and Pro in {currency}</caption>
            <thead className="bg-muted/40 text-left text-sm text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Plan</th>
                <th scope="col" className="px-4 py-3 font-medium">Billing</th>
                <th scope="col" className="px-4 py-3 font-medium">Normal price</th>
                <th scope="col" className="px-4 py-3 font-medium">Student price</th>
                <th scope="col" className="px-4 py-3 font-medium">You save in the year</th>
              </tr>
            </thead>
            <tbody>
              {PAID_PERSONAL_PLANS.flatMap((plan) =>
                PERIODS.map((period, i) => {
                  const q = studentQuote(plan, period, currency);
                  return (
                    <tr key={`${plan}-${period}`} className="border-t">
                      {i === 0 ? (
                        <th scope="rowgroup" rowSpan={PERIODS.length} className="px-4 py-3 text-left align-top text-lg font-semibold">
                          {PLAN_NAMES[plan]}
                        </th>
                      ) : null}
                      <td className="px-4 py-3 text-muted-foreground">
                        {PERIOD_NAME[period]}
                        <span className="block text-sm">
                          {studentDiscountCycles(period)} {studentDiscountCycles(period) === 1 ? "bill" : "bills"} discounted
                        </span>
                      </td>
                      <td className="px-4 py-3 tabular-nums text-muted-foreground line-through decoration-muted-foreground/50">
                        {formatAmount(q.full, currency)}
                      </td>
                      <td className="px-4 py-3 font-medium tabular-nums">{formatAmount(q.student, currency)}</td>
                      <td className="px-4 py-3 tabular-nums text-emerald-700 dark:text-emerald-400">
                        {formatAmount(q.savedOverYear, currency)}
                      </td>
                    </tr>
                  );
                }),
              )}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-center text-sm text-muted-foreground">
          Prices in {currency}, before any tax. Checkout shows the exact amount.{" "}
          <Link href="/pricing" className="underline underline-offset-4 hover:text-foreground">
            Compare what each plan includes
          </Link>
          .
        </p>
      </section>

      {/* Eligibility + how to */}
      <section aria-labelledby="how-to-get-it" className="border-t bg-muted/30">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-20 lg:grid-cols-2">
          <div>
            <h2 className="text-3xl font-semibold tracking-tight">Who can get it</h2>
            <ul className="mt-6 space-y-3 text-base leading-relaxed text-muted-foreground">
              {[
                `You're ${STUDENT_MIN_AGE} or older.`,
                "You're studying at a college, university or equivalent: full-time, part-time or online, undergraduate or postgraduate.",
                "Any country. No special email ending needed.",
                "You can show it with your college email address, or a photo of your current student ID.",
                "You haven't had the SpendChat student discount before. It's once per person.",
              ].map((line) => (
                <li key={line} className="flex gap-2.5">
                  <BadgeCheck className="mt-1 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
                  {line}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 id="how-to-get-it" className="text-3xl font-semibold tracking-tight">
              How to get your code
            </h2>
            <ol className="mt-6 space-y-5">
              {[
                {
                  title: "Sign in and fill in the form",
                  body: "Sign in, or create a free account with any email. Then give your college email, your name and college, and how you'll pay.",
                },
                {
                  title: "Confirm your email",
                  body: `We email a link to the address you gave. Click it within ${STUDENT_CONFIRM_HOURS} hours to show it's yours.`,
                },
                {
                  title: "Get your code",
                  body: `A college email we recognise gets its code straight away. No college email? Add a photo of your student ID, and a person checks it within ${STUDENT_REPLY_WORKING_DAYS} working days.`,
                },
                {
                  title: "Enter the code at checkout",
                  body: `Pick Plus or Pro, pay the way you chose, and enter your code within ${STUDENT_CODE_VALID_DAYS} days. The discount runs for the next 12 months.`,
                },
              ].map((step, i) => (
                <li key={step.title} className="flex gap-4">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-sm font-semibold text-background">
                    {i + 1}
                  </span>
                  <div>
                    <h3 className="font-medium">{step.title}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
            <Button asChild variant="outline" className={`mt-8 ${marketingCta}`}>
              <a
                href={STUDENT_APPLY_HREF}
                data-track-event="cta_click"
                data-track-params={JSON.stringify({ location: "student_steps", label: "apply_for_student_code" })}
              >
                <GraduationCap aria-hidden /> Apply for your code
              </a>
            </Button>
          </div>
        </div>
      </section>

      {/* Verification and data */}
      <section aria-labelledby="verification" className="mx-auto max-w-3xl px-4 py-20">
        <h2 id="verification" className="text-3xl font-semibold tracking-tight">
          Verification and your data
        </h2>
        <div className="mt-6 space-y-4 leading-relaxed text-muted-foreground">
          <p>
            We only check one thing: that you&apos;re a current student. A college email shows it on its own: we check
            its domain against two open lists of about 30,000 college and university email domains (
            <a href="https://github.com/JetBrains/swot" className="text-foreground underline underline-offset-4">
              JetBrains&apos; swot
            </a>{" "}
            and{" "}
            <a
              href="https://github.com/Hipo/university-domains-list"
              className="text-foreground underline underline-offset-4"
            >
              Hipo&apos;s university list
            </a>
            ), built into SpendChat, so your address isn&apos;t sent anywhere to do it. A student ID photo needs your
            name, your college and a date that&apos;s still valid. Feel free to cover the ID number.
          </p>
          <p>
            Your ID photo is encrypted before it&apos;s stored, only our team can open it, and it&apos;s deleted the
            moment we decide, and never kept longer than {STUDENT_PHOTO_MAX_DAYS} days. We keep the email addresses you
            verified with (your college email and your SpendChat email) and the date for {STUDENT_RECORD_YEARS} years,
            even if you delete your account, so the discount stays one per person. We never use them for marketing.
            SpendChat is open source, so you can read exactly how this works. The{" "}
            <Link href="/privacy" className="text-foreground underline underline-offset-4">
              Privacy Policy
            </Link>{" "}
            has the details.
          </p>
        </div>
      </section>

      {/* Policy in short */}
      <section aria-labelledby="rules" className="mx-auto max-w-3xl px-4 pb-20">
        <div className="rounded-2xl border bg-card p-6">
          <h2 id="rules" className="text-xl font-semibold tracking-tight">
            The rules in short
          </h2>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground marker:text-muted-foreground/60">
            <li>
              For people {STUDENT_MIN_AGE} or older who are studying at a college, university or equivalent.
            </li>
            <li>
              {RATE} off Plus or Pro for {STUDENT_DISCOUNT_MONTHS} months, whichever way you pay: {BILLS.monthly},{" "}
              {BILLS.quarterly} or {BILLS.yearly}.
            </li>
            <li>Each code is for one person and one use, and works on plans only (not AI top-ups).</li>
            <li>It can be given once per person, ever, across every account.</li>
            <li>
              After the discounted year the plan renews at its full price, unless you cancel or move to Free first.
            </li>
            <li>
              We may cancel a code, or reprice a plan, if it was got with false details or used by someone it
              wasn&apos;t issued to.
            </li>
            <li>
              Everything else follows our{" "}
              <Link href="/billing-policy" className="text-foreground underline underline-offset-4">
                Billing &amp; refunds policy
              </Link>
              ,{" "}
              <Link href="/terms" className="text-foreground underline underline-offset-4">
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link href="/privacy" className="text-foreground underline underline-offset-4">
                Privacy Policy
              </Link>
              .
            </li>
          </ul>
        </div>
      </section>

      {/* Why students use it */}
      <section aria-labelledby="for-students" className="border-t">
        <div className="mx-auto max-w-6xl px-4 py-20">
          <div className="mx-auto max-w-2xl text-center">
            <h2 id="for-students" className="text-3xl font-semibold tracking-tight">
              A budget app built for student life
            </h2>
            <p className="mt-3 text-muted-foreground">
              Allowance, stipend, part-time pay, shared rent: SpendChat keeps the whole month in one place, without
              spreadsheets.
            </p>
          </div>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {USES.map((u) => (
              <div key={u.title} className="rounded-2xl border bg-card p-6">
                <u.icon className="size-5 text-muted-foreground" aria-hidden />
                <h3 className="mt-4 font-medium">{u.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{u.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-6 text-center text-sm text-muted-foreground">
            AI entry, voice entry and SpendChat AI are for people {STUDENT_MIN_AGE} and older.
          </p>
        </div>
      </section>

      {/* FAQ */}
      <section className="mx-auto max-w-3xl px-4 py-20">
        <FaqSection faqs={faqs} heading="Student discount FAQ" className="mt-0" />
      </section>

      {/* Final CTA */}
      <section className="mx-auto max-w-6xl px-4 pb-24">
        <div className="rounded-2xl border bg-card px-6 py-16 text-center">
          <h2 className="text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
            Start free, then claim your student price
          </h2>
          <p className="mx-auto mt-3 max-w-md text-muted-foreground">
            Make your account in under a minute, then apply whenever you&apos;re ready.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <PrimaryCtaButton
              label="Create your free account"
              trackLabel="create_free_account"
              location="student_final_cta"
              icon={<ArrowRight />}
              className={marketingCta}
              reserveWidth={false}
            />
            <Button asChild variant="outline" className={marketingCta}>
              <a
                href={STUDENT_APPLY_HREF}
                data-track-event="cta_click"
                data-track-params={JSON.stringify({ location: "student_final_cta", label: "apply_for_student_code" })}
              >
                <GraduationCap aria-hidden /> Apply for your code
              </a>
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
