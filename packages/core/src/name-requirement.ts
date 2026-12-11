/** Self-contained so the same synchronous rule can be included in the hosted browser script. */
export function personNameRequirement(
  input: string,
  part: "full" | "part" = "full",
): string | null {
  let name = input
    .normalize("NFC")
    .trim()
    .replace(/\p{White_Space}+/gu, " ")
    .replace(/[,;]+$/u, "")
    .trim();
  if (!name) return "Doplňte jméno i příjmení, ať se doručení nezpozdí.";
  // Word edges by Unicode letters: \b is ASCII-only, so "Matías" would contain "as" (a.s.).
  // No lookbehind, which older Safari in shop pages does not parse.
  if (
    /(?:^|[^\p{L}\p{N}])(?:s\.?\s*r\.?\s*o\.?|a\.?\s*s\.?|spol\.?\s+s\s+r\.?\s*o\.?|v\.?\s*o\.?\s*s\.?|družstvo)(?![\p{L}\p{N}])/iu.test(
      name,
    )
  ) {
    return "Uveďte jméno a příjmení kontaktní osoby.";
  }
  if (
    name.length > 240 ||
    /[^\p{L}\p{M}\p{White_Space}.'’,-]/u.test(name) ||
    /[-'’]{2,}|\.{2,}|(^|[\s,])[-'’]|[-'’](?=$|[\s,])/u.test(name)
  ) {
    return "Zkontrolujte znaky ve jménu a příjmení.";
  }
  const prefix =
    /^(?:(?:Ing\.\s*arch\.|PharmDr\.|MUDr\.|MDDr\.|MVDr\.|JUDr\.|PhDr\.|RNDr\.|ThDr\.|BcA\.|Ing\.|Mgr\.|MgA\.|Bc\.|doc\.|prof\.)\s*)+/iu;
  const dottedSuffix = /[\s,]+(?:Ph\.D\.|Th\.D\.|LL\.M\.|DiS\.|DrSc\.|CSc\.|DSc\.|MSc\.)$/iu;
  // Without dots only in capitals: "Ali Mba" is a surname, not MBA.
  const capitalSuffix = /[\s,]+(?:MBA|MPA)$/u;
  name = name.replace(prefix, "");
  for (let previous = ""; previous !== name; ) {
    previous = name;
    name = name.replace(dottedSuffix, "").replace(capitalSuffix, "");
  }
  name = name.trim();
  const tokens = name.split(/\p{White_Space}+/u);
  // A particle ends a name only as a capitalised surname ("Maria De").
  const parts = tokens.filter(
    (token, index) =>
      !/^(de|van|von|der|da|di|la|le)$/iu.test(token) ||
      (index > 0 && index === tokens.length - 1 && /^\p{Lu}/u.test(token)),
  );
  const complete = parts.filter(
    (token) =>
      /^[\p{L}\p{M}]+(?:[-'’][\p{L}\p{M}]+)*$/u.test(token) &&
      (token.match(/\p{L}/gu)?.length ?? 0) >= 2,
  );
  if (complete.length !== parts.length || complete.length < (part === "full" ? 2 : 1)) {
    return "Doplňte jméno i příjmení, ať se doručení nezpozdí.";
  }
  return null;
}
