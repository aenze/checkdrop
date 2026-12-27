// Texts of the checkdrop.dev inquiry form (InquiryForm.astro). Kept apart from the component so the
// tests can check the form script against the very messages the page renders.
export const SUPPORT_EMAIL = "support@checkdrop.dev";

export const inquiryCopy = {
  cs: {
    name: "Jméno a příjmení",
    email: "E-mail",
    phone: "Telefon",
    ico: "IČO",
    company: "Firma",
    street: "Ulice a číslo",
    city: "Město",
    zip: "PSČ",
    shop: "Adresa formuláře",
    shopHint: "www.vas-web.cz/poptavka nebo /kosik",
    message: "Co chcete ve formuláři kontrolovat",
    required: "Stačí e-mail a k němu adresa formuláře nebo pár slov. Ostatní je nepovinné.",
    submit: "Odeslat poptávku",
    sending: "Odesílám…",
    ok: "Děkujeme, poptávka dorazila. Ozveme se do dvou pracovních dnů.",
    email_error: "Zkontrolujte prosím e-mail, abychom vám mohli odpovědět.",
    empty: "Doplňte adresu formuláře nebo pár slov o tom, co chcete kontrolovat.",
    error:
      "Poptávku se nepodařilo odeslat. Údaje zůstaly ve formuláři: zkuste to prosím znovu, nebo nám napište na support@checkdrop.dev.",
    timeout:
      "Formulář teď neodpovídá. Údaje zůstaly ve formuláři: zkuste to prosím znovu, nebo nám napište na support@checkdrop.dev.",
    invalid:
      "Poptávku se nepodařilo přijmout. Zkontrolujte prosím vyplněné údaje, nebo nám napište na support@checkdrop.dev.",
    fallback:
      "Formulář se v tomto prohlížeči nepodařilo spustit. Poptávku nám prosím pošlete e-mailem na",
    limit:
      "Poslali jste několik poptávek za sebou. Zkuste to prosím za minutu, nebo nám napište na support@checkdrop.dev.",
    note: "Formulář běží s Checkdropem: zkuste překlep v e-mailu, telefon bez předvolby nebo IČO firmy.",
    privacy: "Jak s údaji nakládáme",
    privacyHref: "/soukromi/",
    newsletter:
      "Chci občas dostat e-mail s novinkami o Checkdropu. Souhlas můžu kdykoli odvolat odkazem v e-mailu nebo na support@checkdrop.dev.",
  },
  en: {
    name: "Full name",
    email: "E-mail",
    phone: "Phone",
    ico: "Company ID (IČO)",
    company: "Company",
    street: "Street and number",
    city: "City",
    zip: "Postal code",
    shop: "Form address",
    shopHint: "www.your-site.com/contact or /checkout",
    message: "What should Checkdrop check in your form",
    required:
      "An e-mail and either the form address or a few words are enough. The rest is optional.",
    submit: "Send inquiry",
    sending: "Sending…",
    ok: "Thank you, we received your inquiry and will reply within two working days.",
    email_error: "Please check the e-mail address so we can reply.",
    empty: "Add your form address or a few words about what you want to check.",
    error:
      "The inquiry could not be sent. Your details are still in the form: please try again, or write to support@checkdrop.dev.",
    timeout:
      "The form is not responding. Your details are still in the form: please try again, or write to support@checkdrop.dev.",
    invalid:
      "The inquiry was not accepted. Please check the details, or write to support@checkdrop.dev.",
    fallback: "This form could not start in this browser. Please e-mail your inquiry to",
    limit:
      "You sent several inquiries in a row. Please try again in a minute, or write to support@checkdrop.dev.",
    note: "This form runs Checkdrop: try a typo in the e-mail, a phone without the prefix or a Czech company ID.",
    privacy: "How we handle the data",
    privacyHref: "/soukromi/",
    newsletter:
      "Send me occasional e-mails with Checkdrop news. I can withdraw at any time through the link in each e-mail or at support@checkdrop.dev.",
  },
} as const;

/** The messages the form script shows, keyed by the result of an attempt. */
export function inquiryMessages(lang: keyof typeof inquiryCopy) {
  const copy = inquiryCopy[lang];
  return {
    sending: copy.sending,
    ok: copy.ok,
    email: copy.email_error,
    empty: copy.empty,
    invalid: copy.invalid,
    error: copy.error,
    timeout: copy.timeout,
    limit: copy.limit,
    submit: copy.submit,
  };
}
