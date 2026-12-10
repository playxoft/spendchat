/**
 * Well-known throwaway-inbox domains, for the site admin's "Disposable" badge
 * and filter (`/admin/users`). A signal for a human to weigh — nothing is
 * refused or limited because of it — so the list is short and curated: only
 * domains that exist to hand out temporary inboxes (Mailinator and its alias
 * domains, Guerrilla Mail, 10 Minute Mail, YOPmail, Fake Name Generator's
 * domains, …). Forwarding and alias services people use for good reasons
 * (SimpleLogin, Firefox Relay, iCloud Hide My Email, 33mail) are deliberately
 * not here. A subdomain of a listed domain matches too (`x.mailinator.com`).
 *
 * Pure — imported by server code and tests alike. `disposableDomainRegex`
 * is the same set as a Postgres regex, for the list's filter; the two are
 * checked against each other in `tests/integration/admin-signals.test.ts`.
 */
export const DISPOSABLE_EMAIL_DOMAINS: readonly string[] = [
  // Mailinator and the domains it receives for
  "mailinator.com",
  "mailinator.net",
  "mailinator.org",
  "mailinator2.com",
  "binkmail.com",
  "bobmail.info",
  "chammy.info",
  "devnullmail.com",
  "letthemeatspam.com",
  "mailismagic.com",
  "mailtothis.com",
  "monumentmail.com",
  "notmailinator.com",
  "safetymail.info",
  "sendspamhere.com",
  "sogetthis.com",
  "spamhereplease.com",
  "spamherelots.com",
  "spamthisplease.com",
  "streetwisemail.com",
  "suremail.info",
  "thisisnotmyrealemail.com",
  "tradermail.info",
  "veryrealemail.com",
  "zippymail.info",
  // Guerrilla Mail
  "guerrillamail.com",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamail.biz",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamailblock.com",
  "grr.la",
  "sharklasers.com",
  "pokemail.net",
  "spam4.me",
  // 10 Minute Mail and other timed inboxes
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.co.uk",
  "10minutemail.de",
  "20minutemail.com",
  "10mail.org",
  "minuteinbox.com",
  // Temp Mail and look-alikes
  "temp-mail.org",
  "temp-mail.io",
  "tempmail.net",
  "tempmailo.com",
  "tempail.com",
  "tempinbox.com",
  "tempr.email",
  "temporary-mail.net",
  "temporaryemail.net",
  "temporaryinbox.com",
  "tempmailaddress.com",
  "tempomail.fr",
  "tmpmail.org",
  "tmpmail.net",
  "tmail.ws",
  "tmails.net",
  "tmpeml.com",
  "emltmp.com",
  "mytemp.email",
  // YOPmail and its alternate domains
  "yopmail.com",
  "yopmail.net",
  "yopmail.fr",
  "cool.fr.nf",
  "jetable.fr.nf",
  "courriel.fr.nf",
  "moncourrier.fr.nf",
  "monemail.fr.nf",
  "monmail.fr.nf",
  "nospam.ze.tc",
  "nomail.xl.cx",
  "mega.zik.dj",
  "speed.1s.fr",
  // TrashMail and friends
  "trashmail.com",
  "trashmail.net",
  "trashmail.de",
  "trashmail.me",
  "trashmail.org",
  "trashmail.io",
  "trashmail.at",
  "trashmail.ws",
  "trashmailer.com",
  "trash-mail.at",
  "trash-mail.com",
  "trash-mail.de",
  "trashymail.com",
  "mytrashmail.com",
  "wegwerfmail.de",
  "wegwerfmail.net",
  "wegwerfmail.org",
  "kurzepost.de",
  "objectmail.com",
  "proxymail.eu",
  "rcpt.at",
  // Fake Name Generator's inboxes
  "armyspy.com",
  "cuvox.de",
  "dayrep.com",
  "einrot.com",
  "fleckens.hu",
  "gustr.com",
  "jourrapide.com",
  "rhyta.com",
  "superrito.com",
  "teleworm.us",
  // 1secmail
  "1secmail.com",
  "1secmail.net",
  "1secmail.org",
  // Other single-purpose throwaway services
  "getnada.com",
  "nada.email",
  "dispostable.com",
  "maildrop.cc",
  "throwawaymail.com",
  "throwawayemailaddress.com",
  "throwam.com",
  "fakeinbox.com",
  "fakemail.net",
  "fakemailgenerator.com",
  "emailfake.com",
  "mohmal.com",
  "emailondeck.com",
  "mintemail.com",
  "moakt.com",
  "moakt.cc",
  "moakt.ws",
  "mailnesia.com",
  "mailcatch.com",
  "mailsac.com",
  "mailpoof.com",
  "inboxkitten.com",
  "dropmail.me",
  "discard.email",
  "discardmail.com",
  "discardmail.de",
  "burnermail.io",
  "anonbox.net",
  "anonymbox.com",
  "mailexpire.com",
  "mailforspam.com",
  "mailmoat.com",
  "mailnull.com",
  "incognitomail.org",
  "jetable.org",
  "spamgourmet.com",
  "spamgourmet.net",
  "spamgourmet.org",
  "spambox.us",
  "spamfree24.org",
  "spamdecoy.net",
  "harakirimail.com",
  "linshiyouxiang.net",
  "byom.de",
  "getairmail.com",
  "hidemail.de",
  "haltospam.com",
  "nowmymail.com",
  "receiveee.com",
  "zetmail.com",
  "0815.ru",
  "wh4f.org",
  "trbvm.com",
];

const DOMAINS = new Set(DISPOSABLE_EMAIL_DOMAINS);

/** The part after the last "@", trimmed and lowercased; null without one. */
function domainOf(email: string): string | null {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at < 0 || at === address.length - 1) return null;
  return address.slice(at + 1);
}

/** Is this address at a listed throwaway domain, or a subdomain of one? */
export function isDisposableEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const domain = domainOf(email);
  if (!domain) return false;
  // `a.b.mailinator.com` → `a.b.mailinator.com`, `b.mailinator.com`, `mailinator.com`, `com`.
  for (let d = domain; d; d = d.slice(d.indexOf(".") + 1)) {
    if (DOMAINS.has(d)) return true;
    if (!d.includes(".")) break;
  }
  return false;
}

/**
 * The list as one Postgres regex over an address's domain: the whole domain
 * is a listed one, or ends in "." + one. Built once; dots are escaped (no
 * listed domain has any other regex character).
 */
export const disposableDomainRegex: string = `(^|\\.)(${DISPOSABLE_EMAIL_DOMAINS.map((d) => d.replace(/\./g, "\\.")).join("|")})$`;
