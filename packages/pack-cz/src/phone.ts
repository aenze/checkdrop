import { type PhoneValidation, resolveRecommendedAction } from "@checkdrop/core";
import { parsePhoneNumberFromString } from "libphonenumber-js";

export function validateCzechPhone(input: string): PhoneValidation {
  const parsed = parsePhoneNumberFromString(input, "CZ");
  if (parsed?.country && parsed.country !== "CZ") {
    return result("risky", parsed.number, ["phone.country_not_cz"]);
  }

  // The parser removes a dialling code itself; stripping "420" by hand also cut it from a nine-digit
  // national number that starts with 420.
  if (parsed?.nationalNumber.length !== 9 || !parsed.isPossible() || parsed.country !== "CZ") {
    return result("invalid", null, ["phone.number_impossible"]);
  }

  const compactInput = input.replace(/[\s()-]/g, "");
  const status = compactInput === parsed.number ? "valid" : "correctable";
  return result(status, parsed.number, status === "correctable" ? ["phone.normalized"] : []);
}

function result(
  status: PhoneValidation["status"],
  normalized: string | null,
  issues: readonly string[],
): PhoneValidation {
  return {
    status,
    recommended_action: resolveRecommendedAction({
      status,
      policy: "assist",
    }) as PhoneValidation["recommended_action"],
    normalized,
    issues,
  };
}
