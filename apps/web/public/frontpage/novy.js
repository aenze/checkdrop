(() => {
  const TYPO = {
    "gmil.com": "gmail.com",
    "gmal.com": "gmail.com",
    "gmail.cz": "gmail.com",
    "gmali.com": "gmail.com",
    "gamil.com": "gmail.com",
    "sezam.cz": "seznam.cz",
    "senam.cz": "seznam.cz",
    "seznam.com": "seznam.cz",
    "sezmam.cz": "seznam.cz",
    "emial.cz": "email.cz",
    "centrum.cs": "centrum.cz",
    "centrun.cz": "centrum.cz",
    "hotmail.co": "hotmail.com",
    "hotmial.com": "hotmail.com",
    "outlok.com": "outlook.com",
  };
  const STREETS = [
    {
      m: "karlovo nam",
      o: [
        { s: "Karlovo náměstí 19/13", c: "Praha 2", z: "120 00" },
        { s: "Karlovo náměstí 19/5", c: "Praha 2", z: "120 00" },
      ],
    },
    {
      m: "vaclavske nam",
      o: [
        { s: "Václavské náměstí 846/1", c: "Praha 1", z: "110 00" },
        { s: "Václavské náměstí 1282/51", c: "Praha 1", z: "110 00" },
      ],
    },
    {
      m: "masarykova",
      o: [
        { s: "Masarykova 427/12", c: "Brno", z: "602 00" },
        { s: "Masarykova 12", c: "Rudná", z: "252 19" },
      ],
    },
    {
      m: "moskevska",
      o: [
        { s: "Moskevská 1842", c: "Kladno", z: "272 04" },
        { s: "Moskevská 1842/8", c: "Praha 10", z: "101 00" },
      ],
    },
  ];
  const INITIAL = {
    email: "jan.novak@gmil.com",
    phone: "777123456",
    street: "Karlovo nám 19",
    city: "Praha",
    zip: "",
  };

  const I18N = {
    cs: {
      typo: "Překlep v doméně",
      emailOk: "Doména přijímá poštu",
      none: "Zatím bez připomínek",
      waiting: "Čeká na vstup",
      phoneAuto: "Sjednotí se automaticky",
      phoneDone: "Sjednocen formát",
      phoneValid: "Platné české číslo",
      addrIncomplete: "Neúplná adresa",
      addrOk: "Adresní místo existuje",
      allOk: "Vše potvrzeno",
      one: "1 návrh k potvrzení",
      many: (n) => `${n} návrhy k potvrzení`,
      emailSyntax: "Neplatný formát e-mailu",
      emailNoDns: "Doména neexistuje",
      emailNoMx: "Doména nepřijímá poštu",
      emailInvalid: "Neplatný e-mail",
      phoneInvalid: "Telefon musí mít 9 číslic",
      phoneForeign: "Použijte české číslo s +420",
      addrNone: "Adresu jsme nenašli",
      addrChars: "Adresa obsahuje neplatné znaky",
      addrUnavailable: "Adresu teď nejde ověřit",
      zipInvalid: "PSČ má mít 5 číslic",
      fixOne: "1 údaj k opravě",
      fixMany: (n) => `${n} údaje k opravě`,
    },
    en: {
      typo: "Typo in the domain",
      emailOk: "Domain accepts mail",
      none: "No remarks yet",
      waiting: "Waiting for input",
      phoneAuto: "Will be normalised automatically",
      phoneDone: "Format normalised",
      phoneValid: "Valid Czech number",
      addrIncomplete: "Incomplete address",
      addrOk: "Address point exists",
      allOk: "All confirmed",
      one: "1 suggestion to confirm",
      many: (n) => `${n} suggestions to confirm`,
      emailSyntax: "Invalid e-mail format",
      emailNoDns: "Domain does not exist",
      emailNoMx: "Domain does not accept mail",
      emailInvalid: "Invalid e-mail",
      phoneInvalid: "The phone number must have 9 digits",
      phoneForeign: "Use a Czech number with +420",
      addrNone: "Address not found",
      addrChars: "The address contains invalid characters",
      addrUnavailable: "The address cannot be checked right now",
      zipInvalid: "The postal code must have 5 digits",
      fixOne: "1 field to fix",
      fixMany: (n) => `${n} fields to fix`,
    },
  };
  const T = I18N[(document.documentElement.lang || "cs").slice(0, 2)] || I18N.cs;
  const $ = (id) => document.getElementById(id);
  const reel = $("showreel");
  if (reel) {
    const frame = reel.parentElement;
    const play = () => {
      reel.play();
    };
    $("showreel-play").addEventListener("click", play);
    reel.addEventListener("play", () => {
      reel.controls = true;
      frame.classList.add("is-playing");
    });
    reel.addEventListener("ended", () => frame.classList.remove("is-playing"));
  }
  // Example cards are toggle buttons: hover flips them via CSS, a click, tap, Enter or Space keeps
  // them flipped and aria-pressed tells screen readers which value is shown.
  for (const card of document.querySelectorAll(".fix")) {
    const toggle = () => card.setAttribute("aria-pressed", String(card.classList.toggle("is-on")));
    card.addEventListener("click", toggle);
    card.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggle();
    });
  }
  const fold = (s) =>
    (s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[.,]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  const email = $("f-email");
  const phone = $("f-phone");
  const street = $("f-street");
  const city = $("f-city");
  const zip = $("f-zip");
  if (!email) return;

  const rowEmail = $("row-email");
  const rowPhone = $("row-phone");
  const rowAddr = $("row-addr");
  let emailDone = false;
  let addrDone = false;
  let playing = false;
  const timers = {};
  const versions = { email: 0, address: 0 };

  function setRow(row, state, status) {
    row.classList.remove("is-suggest", "is-ok", "is-error");
    if (state) row.classList.add(state);
    row.querySelector(".fstatus").textContent = status;
  }
  // The demo runs the strict setting: a value the service rejects is marked and the order cannot
  // continue until it is fixed. Mistakes come first in the counter, suggestions after them.
  const rows = [rowEmail, rowPhone, rowAddr];
  const marked = (state) => rows.filter((row) => row.classList.contains(state)).length;
  function count() {
    const errors = marked("is-error");
    const n = marked("is-suggest");
    const empty = !email.value && !phone.value && !street.value;
    $("f-count").textContent = empty
      ? T.waiting
      : errors === 1
        ? T.fixOne
        : errors > 1
          ? T.fixMany(errors)
          : n === 0
            ? T.allOk
            : n === 1
              ? T.one
              : T.many(n);
  }

  // Live lookups go to the anonymous demo route with a server-side key. Failures and
  // late replies never touch the field: a suggestion is only shown, never applied.
  function live(kind, route, body, onResult) {
    if (playing) return;
    clearTimeout(timers[kind]);
    const version = ++versions[kind];
    timers[kind] = setTimeout(async () => {
      try {
        const headers = { "Content-Type": "application/json" };
        if (typeof crypto !== "undefined" && crypto.randomUUID) {
          headers["Idempotency-Key"] = crypto.randomUUID();
        }
        const response = await fetch(`/public-demo/v1/${route}`, {
          method: "POST",
          credentials: "omit",
          cache: "no-store",
          headers,
          body: JSON.stringify(body),
          signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(5000) : undefined,
        });
        if (version !== versions[kind] || !response.ok) return;
        const result = await response.json();
        if (version !== versions[kind]) return;
        onResult(result);
      } catch {
        // fail open: the typed value stays as it is
      }
    }, 400);
  }

  function showEmailSuggestion(proposal) {
    const box = $("s-email");
    $("s-email-val").textContent = proposal;
    box.dataset.value = proposal;
    box.hidden = false;
    setRow(rowEmail, "is-suggest", T.typo);
    count();
  }
  const EMAIL_ISSUES = {
    "email.syntax_invalid": "emailSyntax",
    "email.domain_no_dns": "emailNoDns",
    "email.domain_no_mx": "emailNoMx",
  };
  function checkEmail(commit) {
    const v = email.value.trim();
    const at = v.indexOf("@");
    const domain = at > -1 ? v.slice(at + 1).toLowerCase() : "";
    const fix = TYPO[domain];
    const shaped = at > 0 && domain.includes(".");
    // Leaving the field settles nothing by itself: a verdict that is already shown stays.
    if (commit && (shaped || !v || emailDone)) return;
    versions.email++;
    clearTimeout(timers.email);
    if (!emailDone && fix) {
      showEmailSuggestion(v.slice(0, at + 1) + fix);
      return;
    }
    $("s-email").hidden = true;
    if (emailDone && at > 0) setRow(rowEmail, "is-ok", T.emailOk);
    else if (commit) setRow(rowEmail, "is-error", T.emailSyntax);
    else setRow(rowEmail, "", v ? T.none : T.waiting);
    count();
    if (!emailDone && shaped) {
      live("email", "emails/validate", { email: v, policy: "assist" }, (result) => {
        if (email.value.trim() !== v) return;
        if (typeof result.suggestion === "string" && result.suggestion !== v) {
          showEmailSuggestion(result.suggestion);
        } else if (result.status === "invalid") {
          const issues = Array.isArray(result.issues) ? result.issues : [];
          const known = issues.map((issue) => EMAIL_ISSUES[issue?.code]).find(Boolean);
          setRow(rowEmail, "is-error", T[known || "emailInvalid"]);
          count();
        } else if (result.status === "valid") {
          setRow(rowEmail, "is-ok", T.emailOk);
          count();
        }
      });
    }
  }

  // The phone never leaves the browser. The rule is the one the service applies to Czech numbers:
  // nine digits, with or without the +420 dialling code.
  function checkPhone(commit) {
    const v = phone.value.trim();
    const compact = v.replace(/[\s()./-]/g, "");
    const dialled = /^(?:\+|00)(.*)$/.exec(compact);
    let d = dialled ? dialled[1] : compact;
    let foreign = false;
    if (dialled) {
      if (d.indexOf("420") === 0) d = d.slice(3);
      else if (/^\d{3}/.test(d)) foreign = true;
      else if (/^\d*$/.test(d)) d = "";
    } else if (d.length === 12 && d.indexOf("420") === 0) {
      d = d.slice(3);
    }
    const digitsOnly = /^\d*$/.test(d);
    const f =
      digitsOnly && !foreign && d.length === 9
        ? d.replace(/(\d{3})(\d{3})(\d{3})/, "+420 $1 $2 $3")
        : "";
    if (f && f !== v) {
      if (commit) {
        phone.value = f;
        setRow(rowPhone, "is-ok", T.phoneDone);
      } else {
        setRow(rowPhone, "", T.phoneAuto);
      }
    } else if (f) {
      setRow(rowPhone, "is-ok", T.phoneValid);
    } else if (!v) {
      setRow(rowPhone, "", T.waiting);
    } else if (foreign) {
      setRow(rowPhone, "is-error", T.phoneForeign);
    } else if (!digitsOnly || d.length > 9 || commit) {
      // Too short is a mistake only once the customer leaves the field.
      setRow(rowPhone, "is-error", T.phoneInvalid);
    } else {
      setRow(rowPhone, "", T.none);
    }
    count();
  }

  function renderAddressOptions(options, source) {
    const list = $("s-addr-list");
    list.replaceChildren();
    for (const o of options) {
      const b = document.createElement("button");
      b.type = "button";
      const label = document.createElement("span");
      label.textContent = o.s;
      const detail = document.createElement("small");
      detail.textContent = o.z || o.c ? `${o.z} ${o.c}`.trim() : source;
      b.append(label, detail);
      b.addEventListener("click", () => {
        street.value = o.s;
        if (o.c) city.value = o.c;
        if (o.z) zip.value = o.z;
        addrDone = true;
        checkAddr();
      });
      list.append(b);
    }
    $("s-addr").hidden = options.length === 0;
    if (options.length) setRow(rowAddr, "is-suggest", T.addrIncomplete);
    count();
  }
  function checkAddr(commit) {
    const f = fold(street.value);
    const town = fold(city.value);
    const digits = zip.value.replace(/\s/g, "");
    // A postal code still being typed is neither wrong nor part of the lookup yet.
    const zipWrong =
      !/^\d{0,5}$/.test(digits) || (commit && digits.length > 0 && digits.length < 5);
    const code = digits.length === 5 ? zip.value.trim() : "";
    const entry = STREETS.find((item) => f && f.indexOf(item.m) === 0);
    // A built-in example is offered only for the town the customer typed, if any.
    const local = entry
      ? entry.o.filter(
          (o) => !town || fold(o.c).indexOf(town) === 0 || town.indexOf(fold(o.c)) === 0,
        )
      : [];
    versions.address++;
    clearTimeout(timers.address);
    // Letters, digits and the punctuation an address uses; anything else cannot be an address.
    const plain = /^[\p{L}\p{M}\d\s.,'’()/-]*$/u;
    const wrong = zipWrong
      ? T.zipInvalid
      : plain.test(street.value) && plain.test(city.value)
        ? ""
        : T.addrChars;
    if (!addrDone && wrong) {
      renderAddressOptions([], "RÚIAN");
      setRow(rowAddr, "is-error", wrong);
      count();
      return;
    }
    if (!addrDone && local.length) {
      renderAddressOptions(local, "RÚIAN");
      return;
    }
    renderAddressOptions([], "RÚIAN");
    if (addrDone) setRow(rowAddr, "is-ok", T.addrOk);
    else setRow(rowAddr, "", street.value ? T.none : T.waiting);
    count();
    if (!addrDone && f.length >= 4) {
      // The whole address goes to the lookup, so a street is searched in the typed town.
      const components = {
        street_line: street.value.slice(0, 200),
        city: city.value.slice(0, 80),
        postal_code: code.slice(0, 10),
      };
      const query = [
        components.street_line.trim(),
        components.city.trim(),
        components.postal_code.trim(),
      ]
        .filter(Boolean)
        .join(" ")
        .slice(0, 256);
      const typed = [street.value, city.value, zip.value].join("\n");
      live(
        "address",
        "addresses/autocomplete",
        { query, country: "CZ", limit: 3, components },
        (result) => {
          if ([street.value, city.value, zip.value].join("\n") !== typed) return;
          const options = (Array.isArray(result.suggestions) ? result.suggestions : [])
            .filter((s) => typeof s.label === "string")
            .slice(0, 3)
            .map((s) => {
              const line = s.village_street_line || s.street_line;
              return [line, s.city, s.postal_code].every((part) => typeof part === "string" && part)
                ? { s: line, c: s.city, z: s.postal_code.replace(/^(\d{3})(\d{2})$/, "$1 $2") }
                : { s: s.label, c: "", z: "" };
            });
          renderAddressOptions(options, "RÚIAN");
          if (!options.length && result.status === "no_match") {
            setRow(rowAddr, "is-error", T.addrNone);
            count();
          } else if (!options.length && result.status === "unavailable") {
            // The lookup itself failed: say so, and do not hold the order because of it.
            setRow(rowAddr, "", T.addrUnavailable);
          }
        },
      );
    }
  }

  email.addEventListener("input", () => {
    emailDone = false;
    checkEmail();
  });
  $("s-email-use").addEventListener("click", () => {
    email.value = $("s-email").dataset.value;
    emailDone = true;
    checkEmail();
  });
  $("s-email-keep").addEventListener("click", () => {
    emailDone = true;
    checkEmail();
  });
  email.addEventListener("blur", () => checkEmail(true));
  phone.addEventListener("input", () => checkPhone(false));
  phone.addEventListener("blur", () => checkPhone(true));
  for (const part of [street, city, zip]) {
    part.addEventListener("input", () => {
      addrDone = false;
      checkAddr();
    });
  }
  // Leaving a half-typed postal code marks it. With suggestions on screen nothing is redrawn: the
  // blur comes before the click on a suggestion, and picking one fills the postal code anyway.
  zip.addEventListener("blur", () => {
    const partial = /^\d{1,4}$/.test(zip.value.replace(/\s/g, ""));
    if (partial && !addrDone && $("s-addr").hidden) checkAddr(true);
  });
  function fill(values) {
    email.value = values.email;
    phone.value = values.phone;
    street.value = values.street;
    city.value = values.city;
    zip.value = values.zip;
    emailDone = false;
    addrDone = false;
    checkEmail();
    checkPhone(false);
    checkAddr();
  }
  // Strict setting: with a rejected value the order does not continue; the first such field gets
  // the focus instead.
  $("f-reset").addEventListener("click", () => {
    const wrong = rows.find((row) => row.classList.contains("is-error"));
    if (wrong) wrong.querySelector("input").focus();
    else fill(INITIAL);
  });

  // The demo plays by itself: a visitor types a typo, Checkdrop suggests the fix, the visitor
  // accepts it; the phone is normalised; an address is picked from RÚIAN. It loops while the card
  // is on screen and stops for good as soon as the visitor touches the card.
  const card = document.querySelector(".review");
  const note = $("demo-note");
  // No animation without matchMedia (old browsers, tests) or when the visitor asks for less motion.
  const reduced =
    typeof window.matchMedia !== "function" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let stopped = reduced || !card;
  let visible = false;
  // The demo runs one step at a time, so at most one wait is pending. Its timer starts only while
  // the card is on screen and the tab is visible; otherwise it waits for that without any timer.
  let pending = null;
  const active = () => visible && !document.hidden;
  const arm = () => {
    const step = pending;
    if (!step || step.timer || !active()) return;
    step.timer = setTimeout(() => {
      if (pending === step) pending = null;
      step.resolve();
    }, step.ms);
  };
  const wait = (ms) =>
    new Promise((resolve, reject) => {
      if (stopped) return reject(new Error("stopped"));
      pending = { ms, resolve, reject, timer: 0 };
      arm();
    });
  async function type(input, text, check) {
    input.classList.add("is-typing");
    for (let i = 1; i <= text.length; i++) {
      input.value = text.slice(0, i);
      check();
      await wait(100);
    }
    input.classList.remove("is-typing");
  }
  async function press(button) {
    button.classList.add("is-press");
    await wait(300);
    button.classList.remove("is-press");
    button.click();
  }
  async function play() {
    for (;;) {
      fill({ email: "", phone: "", street: "", city: "", zip: "" });
      await wait(900);
      await type(email, "jan.novak@gmil.com", () => {
        emailDone = false;
        checkEmail();
      });
      await wait(1800);
      await press($("s-email-use"));
      await wait(700);
      await type(phone, "777123456", () => checkPhone(false));
      await wait(900);
      checkPhone(true);
      await wait(1200);
      await type(street, "Karlovo nám 19", () => {
        addrDone = false;
        checkAddr();
      });
      await wait(1800);
      const first = $("s-addr-list").querySelector("button");
      if (first) await press(first);
      await wait(600);
      const pay = $("f-reset");
      pay.classList.add("is-press");
      await wait(2600);
      pay.classList.remove("is-press");
    }
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    playing = false;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error("stopped"));
      pending = null;
    }
    for (const el of card.querySelectorAll(".is-typing, .is-press")) {
      el.classList.remove("is-typing", "is-press");
    }
    fill(INITIAL);
    if (note) note.textContent = note.dataset.manual;
  }

  fill(INITIAL);
  if (!stopped) {
    // The tallest moment of the animation is the address with RÚIAN options; keep that height so
    // the page below does not jump while the demo plays.
    const body = card.querySelector(".review-body");
    fill({ email: "jan.novak@gmail.com", phone: "", street: "Karlovo nám 19", city: "", zip: "" });
    body.style.minHeight = `${body.offsetHeight}px`;
    fill(INITIAL);
    playing = true;
    if (note) note.textContent = note.dataset.auto;
    for (const kind of ["pointerdown", "focusin", "keydown"]) {
      card.addEventListener(kind, stop, { capture: true });
    }
    if ("IntersectionObserver" in window) {
      new IntersectionObserver((entries) => {
        visible = entries.some((e) => e.isIntersecting);
        arm();
      }).observe(card);
    } else {
      visible = true;
    }
    document.addEventListener("visibilitychange", arm);
    play().catch(() => {});
  }
})();
