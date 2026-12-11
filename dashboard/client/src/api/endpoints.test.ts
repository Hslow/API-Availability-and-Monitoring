import { describe, expect, it } from "vitest";
import { describeFailure, isEmail, validateInput } from "./endpoints";

describe("describeFailure", () => {
  it("rewrites the backend's validation details into plain language", () => {
    const msg = describeFailure(400, { message: "Validation failed", details: ["url must be a valid http(s) URL", "check_interval must be an integer between 30 and 86400 seconds"] }, "add the endpoint");
    expect(msg).toBe("Enter a full web address starting with http:// or https://. Check interval must be between 30 seconds and 24 hours.");
  });
  it("tells a deleted endpoint apart from a backend that is too old to have the route", () => {
    expect(describeFailure(404, { error: true, message: "Endpoint not found" }, "save your changes")).toMatch(/no longer exists/);
    const outdated = describeFailure(404, {}, "send the test email");
    expect(outdated).toMatch(/older version/);
    expect(outdated).toMatch(/send the test email/);
    expect(outdated).not.toMatch(/no longer exists/);
  });

  it("explains duplicates, missing API keys and server errors", () => {
    expect(describeFailure(409, {}, "add the endpoint")).toMatch(/already being monitored/);
    expect(describeFailure(401, {}, "add the endpoint")).toMatch(/API key/);
    expect(describeFailure(500, { message: "Internal" }, "save your changes")).toMatch(/while trying to save your changes/);
  });
});

describe("isEmail (standard format, any domain)", () => {
  it.each(["someone@gmail.com", "student01@student.uni.edu.my", "first.last+alerts@company.co.uk", "o'brien@example.ie"])(
    "accepts %s", e => expect(isEmail(e)).toBe(true));
  it.each(["not-an-email", "@gmail.com", "user@localhost", "a..b@gmail.com", ".a@gmail.com", "a b@gmail.com", "a@b@gmail.com", "a@-x.com", "a@x..com", "a@host.123"])(
    "rejects %s", e => expect(isEmail(e)).toBe(false));
});

describe("describeFailure: Google-only recipients", () => {
  it("shows the backend's explanation as-is", () => {
    const message = '"company.com" is not a Google (Gmail / Google Workspace) mailbox. Its email is handled by x.outlook.com. Alerts can only be sent to Gmail or Google Workspace addresses.';
    expect(describeFailure(400, { error: true, code: "ALERT_EMAIL_NOT_GOOGLE", message, details: [message] }, "add the endpoint")).toBe(message);
    expect(describeFailure(503, { error: true, code: "ALERT_EMAIL_CHECK_UNAVAILABLE", message: "Try again in a moment." }, "add the endpoint")).toBe("Try again in a moment.");
  });
});

describe("validateInput", () => {
  it("accepts a normal URL and interval", () => {
    expect(validateInput("https://api.example.com/health", 60)).toEqual({});
  });
  it("catches the common mistakes", () => {
    expect(validateInput("", 60).url).toMatch(/Enter the URL/);
    expect(validateInput("example.com", 60).url).toMatch(/Include the scheme/);
    expect(validateInput("ftp://example.com", 60).url).toMatch(/Only http/);
    expect(validateInput("https://x.test", 29).interval).toMatch(/30 seconds/);
    expect(validateInput("https://x.test", 86_401).interval).toMatch(/24 hours/);
    expect(validateInput("https://x.test", NaN).interval).toMatch(/whole number/);
  });
});
