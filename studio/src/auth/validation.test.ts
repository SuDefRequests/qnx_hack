import { describe, expect, it } from "vitest";
import { initials, passwordStrength, signupProblems, validateSignup } from "./validation";

describe("sign-up validation", () => {
  it("accepts a normal account and normalises name and email", () => {
    expect(validateSignup("  Ada   Lovelace ", " Ada@Example.COM ", "correct horse battery")).toEqual({
      name: "Ada Lovelace",
      email: "ada@example.com",
    });
  });

  it("reports every problem at once, by field", () => {
    const fields = signupProblems("", "not-an-email", "short").map((p) => p.field);
    expect(fields).toEqual(["name", "email", "password"]);
  });

  it("rejects over-long names, odd emails and guessable passwords", () => {
    expect(signupProblems("x".repeat(81), "a@b.co", "long enough pw").map((p) => p.field)).toEqual(["name"]);
    for (const bad of ["a@b", "@example.com", "a b@example.com", "a@example..com"]) {
      expect(signupProblems("Ada", bad, "long enough pw").map((p) => p.field)).toEqual(["email"]);
    }
    expect(signupProblems("Ada", "a@example.com", "password").map((p) => p.field)).toEqual(["password"]);
    expect(signupProblems("Ada", "a@example.com", "        ").map((p) => p.field)).toEqual(["password"]);
    expect(signupProblems("Ada", "a@example.com", "x".repeat(129)).map((p) => p.field)).toEqual(["password"]);
  });

  it("scores passwords by length and variety", () => {
    expect(passwordStrength("").score).toBe(0);
    expect(passwordStrength("password").score).toBe(0);
    expect(passwordStrength("abcdefgh").score).toBeLessThan(passwordStrength("Abcdefgh12345!").score);
    expect(passwordStrength("Sample-Pass-2026!").label).toBe("Strong");
  });

  it("derives avatar initials", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("  grace  ")).toBe("G");
    expect(initials("Jean Luc Picard")).toBe("JP");
    expect(initials(undefined)).toBe("?");
  });
});
