import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("../pages/index.astro", import.meta.url), "utf8");
const czech = readFileSync(new URL("../pages/cs/index.astro", import.meta.url), "utf8");
const developers = readFileSync(new URL("../pages/developers.astro", import.meta.url), "utf8");
const vyvojari = readFileSync(new URL("../pages/cs/vyvojari.astro", import.meta.url), "utf8");
const repositoryUrl = "https://github.com/aenze/checkdrop";
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const contact = read("../pages/kontakt.astro");
const terms = read("../pages/podminky.astro");
const privacy = read("../pages/soukromi.astro");
const processing = read("../pages/zpracovani.astro");
const analytics = read("./SiteAnalytics.astro");
const robots = read("../../public/robots.txt");
const sitemap = read("../../public/sitemap.xml");

describe("public landing page", () => {
  it("shows the Checkdrop brand and a protected application login without public signup claims", () => {
    expect(page).toContain("Checkdrop");
    expect(page).toContain("https://app.checkdrop.dev/integrations");
    expect(page).toContain("Client login");
    expect(czech).toContain("Přihlášení klientů");
    expect(page).toContain("support@checkdrop.dev");
    expect(page).toContain("RÚIAN");
    expect(page).toContain("ARES");
    expect(page).not.toContain("Zaregistrovat");
  });

  it("offers exactly two prices: paid deployment from CZK 9,900 and free open source", () => {
    expect(page).toContain("from CZK 9,900");
    expect(page).toContain("Free");
    expect(page).not.toContain("[CENA]");
    expect(czech).toContain("od 9 900 Kč");
    expect(czech).toContain("Zdarma");
  });

  it("keeps the client login out of the header and only in the footer", () => {
    for (const source of [page, czech, developers, vyvojari]) {
      expect(source).not.toContain('class="nav-login"');
      expect(source).toContain('class="foot-login"');
    }
  });

  it("plays each language its own showreel, loaded only on request", () => {
    expect(page).toContain("/frontpage/assets/showreel-20261211.mp4");
    expect(czech).toContain("/frontpage/assets/showreel-cs-20261219.mp4");
    expect(czech).toContain("/frontpage/assets/showreel-poster-cs-20261218.webp");
    expect(czech).not.toContain("showreel-20261211.mp4");
    expect(czech).not.toContain("Klip je v angličtině");
    for (const source of [page, czech]) {
      expect(source).toContain('<video id="showreel" preload="none" playsinline');
      expect(source).toContain('id="showreel-play"');
    }
  });

  it("sends inquiries through the form that runs Checkdrop, not through a mail client", () => {
    for (const source of [page, czech]) {
      expect(source).toContain("<InquiryForm ");
      expect(source).not.toContain('action="mailto:');
    }
  });

  it("keeps the inquiry form disabled with an e-mail hint until its script has fully started", () => {
    const form = read("./InquiryForm.astro");
    expect(form).not.toContain('action="/poptavka"');
    expect(form).not.toContain("form.action");
    expect(form).not.toContain("<noscript>");
    expect(form).toMatch(/<button class="btn btn-blue" type="submit" disabled>/);
    const hint = form.split("\n").find((line) => line.includes("data-inquiry-fallback>")) ?? "";
    expect(hint).toContain("{copy.fallback}");
    expect(hint).toContain("mailto:support@checkdrop.dev");
    // The button is enabled only after the submit handler exists; an earlier failure leaves the hint.
    const handler = form.indexOf('form.addEventListener("submit"');
    const enabled = form.lastIndexOf("button.disabled = false;");
    expect(handler).toBeGreaterThan(0);
    expect(enabled).toBeGreaterThan(
      form.indexOf('form.querySelector("[data-inquiry-fallback]")?.remove();'),
    );
    expect(
      form.indexOf('form.querySelector("[data-inquiry-fallback]")?.remove();'),
    ).toBeGreaterThan(handler);
    // Older browsers and plain HTTP have no crypto.randomUUID.
    expect(form.match(/crypto\.randomUUID\(\)/g)).toHaveLength(1);
    expect(form).toContain('typeof crypto.randomUUID === "function"');
  });

  it("links the English and Czech versions to each other", () => {
    expect(page).toContain('href="/cs/"');
    expect(czech).toContain('href="/"');
  });

  it("lets search engines index the public pages and measures them with Umami", () => {
    for (const source of [page, czech, developers, vyvojari, contact]) {
      expect(source).not.toContain('name="robots"');
      expect(source).toContain("<SiteAnalytics />");
    }
    // The legal texts are final and indexed under their canonical address.
    for (const [source, path] of [
      [terms, "podminky"],
      [privacy, "soukromi"],
      [processing, "zpracovani"],
    ]) {
      expect(source).not.toContain('name="robots"');
      expect(source).toContain(`<link rel="canonical" href="https://checkdrop.dev/${path}/">`);
      expect(source).toContain("<SiteAnalytics />");
      expect(sitemap).toContain(`<loc>https://checkdrop.dev/${path}/</loc>`);
    }
    expect(analytics).toContain('data-domains="checkdrop.dev,www.checkdrop.dev"');
    expect(privacy).toContain("Umami");
    expect(privacy).not.toContain("neobsahuje analytické");
    expect(robots).toContain("Sitemap: https://checkdrop.dev/sitemap.xml");
    expect(sitemap).toContain("<loc>https://checkdrop.dev/cs/vyvojari/</loc>");
  });

  it("keeps the GitHub repository URL in one constant per page", () => {
    for (const source of [page, czech, developers, vyvojari]) {
      expect(source.split(repositoryUrl)).toHaveLength(2);
      expect(source).toContain("href={GITHUB_URL}");
    }
  });

  it("explains self-hosting, licences and data attribution on both developer pages", () => {
    for (const source of [developers, vyvojari]) {
      expect(source).toContain("${GITHUB_URL}/blob/main/INSTALL.md");
      expect(source).toContain("href={INSTALL_URL}");
      expect(source).toContain("AGPL-3.0");
      expect(source).toContain("MIT");
      expect(source).toContain("RÚIAN ©&nbsp;ČÚZK, CC&nbsp;BY&nbsp;4.0");
    }
    expect(developers).toContain('id="self-hosting"');
    expect(vyvojari).toContain('id="vlastni-server"');
    expect(page).toContain('href="/developers/#self-hosting"');
    expect(czech).toContain('href="/cs/vyvojari/#vlastni-server"');
  });

  it("has its own not-found page in English first, kept out of search engines", () => {
    const notFound = read("../pages/404.astro");
    const caddy = read("../../../../infra/site/Caddyfile");
    expect(notFound).toContain('<html lang="en">');
    expect(notFound).toContain('<meta name="robots" content="noindex">');
    expect(notFound).toContain('<section lang="cs">');
    expect(notFound).toContain('href="/cs/"');
    expect(notFound).toContain('href="/developers/"');
    expect(caddy).toContain("rewrite * /404.html");
  });

  it("shows the current monitor screenshots, marked as sample data", () => {
    expect(page).toContain("/frontpage/assets/monitor-en-20261211.webp");
    expect(page).toContain("/frontpage/assets/monitor-mobile-en-20261211.webp");
    expect(page).toContain("monitor with sample data");
    expect(czech).toContain("/frontpage/assets/monitor-cs-20261211.webp");
    expect(czech).toContain("/frontpage/assets/monitor-mobile-cs-20261211.webp");
    expect(czech).toContain("s ukázkovými daty");
  });

  it("counts clicks on the inquiry and GitHub buttons by place", () => {
    for (const source of [page, czech]) {
      for (const place of ["nav", "hero", "pricing"]) {
        expect(source).toContain(
          `data-umami-event="inquiry_cta_click" data-umami-event-place="${place}"`,
        );
      }
      expect(source).toContain('data-umami-event="github_click" data-umami-event-place="pricing"');
    }
    for (const source of [developers, vyvojari]) {
      for (const place of ["developers_nav", "developers"]) {
        expect(source).toContain(
          `data-umami-event="inquiry_cta_click" data-umami-event-place="${place}"`,
        );
      }
      expect(source).toContain(
        'data-umami-event="github_click" data-umami-event-place="developers"',
      );
    }
  });

  it("serves a favicon.ico for browsers and crawlers that ask for it directly", () => {
    // The hosted service's own proxy route is tested where its configuration lives; this test also
    // runs in the public repository.
    expect(
      readFileSync(new URL("../../public/favicon.ico", import.meta.url)).length,
    ).toBeGreaterThan(0);
    // The site build keeps only allow-listed output; without this the file never reaches the image.
    expect(read("../../astro.config.mjs")).toContain('"favicon.ico",');
  });

  it("links the service status page from every footer in the page's language", () => {
    for (const source of [czech, vyvojari, read("./MarketingFooter.astro")]) {
      expect(source).toContain('<a href="https://status.checkdrop.dev/">Stav služby</a>');
    }
    for (const source of [page, developers]) {
      expect(source).toContain('<a href="https://status.checkdrop.dev/en/">Service status</a>');
    }
  });
});
