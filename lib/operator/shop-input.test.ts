import { describe, expect, test } from "vitest";
import {
  parseCreateShopInput,
  parseOwnerPasswordInput,
  parseUpdateShopInput,
} from "./shop-input";

const valid = {
  slug: "kedai-ali",
  name: "Kedai Gunting Rambut Ali",
  ownerEmail: "ali@example.com",
  ownerPassword: "correct-horse-battery",
};

/** The field a rejected body blames, or "(accepted)" when it wasn't rejected. */
function rejectedField(body: unknown) {
  const result = parseCreateShopInput(body);
  return result.ok ? "(accepted)" : result.field;
}

describe("parseCreateShopInput", () => {
  test("accepts a complete body and trims the name", () => {
    const result = parseCreateShopInput({ ...valid, name: "  Kedai Ali  " });

    expect(result).toEqual({
      ok: true,
      value: { ...valid, name: "Kedai Ali" },
    });
  });

  test("leaves the optional settings out so the database defaults apply", () => {
    const result = parseCreateShopInput(valid);

    expect(result.ok && result.value).not.toHaveProperty("headsUpThreshold");
    expect(result.ok && result.value).not.toHaveProperty("maxQueueSize");
  });

  test("accepts the optional Shop settings", () => {
    const result = parseCreateShopInput({
      ...valid,
      headsUpThreshold: 2,
      maxQueueSize: 15,
    });

    expect(result).toEqual({
      ok: true,
      value: { ...valid, headsUpThreshold: 2, maxQueueSize: 15 },
    });
  });

  test("refuses a field it does not know rather than ignoring it", () => {
    expect(rejectedField({ ...valid, nmae: "typo" })).toBe("nmae");
  });

  test.each(["lat", "lng"])(
    "refuses %s, since joining needs no location (ADR 0007)",
    (field) => {
      expect(rejectedField({ ...valid, [field]: 1 })).toBe(field);
    },
  );

  test("rejects a body that is not an object", () => {
    expect(rejectedField(null)).toBe("body");
    expect(rejectedField("kedai-ali")).toBe("body");
    expect(rejectedField([valid])).toBe("body");
  });

  test.each([
    ["too short", "ab"],
    ["too long", "a".repeat(41)],
    ["uppercase", "Kedai-Ali"],
    ["an underscore", "kedai_ali"],
    ["a space", "kedai ali"],
    ["a trailing newline", "kedai-ali\n"],
    ["not a string", 12345],
    ["missing", undefined],
  ])("rejects a slug that is %s", (_label, slug) => {
    expect(rejectedField({ ...valid, slug })).toBe("slug");
  });

  test.each([
    ["3 characters", "abc"],
    ["40 characters", "a".repeat(40)],
    ["digits and dashes", "kedai-24-jam"],
  ])("accepts a slug of %s", (_label, slug) => {
    expect(rejectedField({ ...valid, slug })).toBe("(accepted)");
  });

  test("rejects a blank or missing name", () => {
    expect(rejectedField({ ...valid, name: "   " })).toBe("name");
    expect(rejectedField({ ...valid, name: "" })).toBe("name");
    expect(rejectedField({ ...valid, name: undefined })).toBe("name");
    expect(rejectedField({ ...valid, name: 42 })).toBe("name");
  });

  test("rejects an address that is not an email", () => {
    expect(rejectedField({ ...valid, ownerEmail: "ali" })).toBe("ownerEmail");
    expect(rejectedField({ ...valid, ownerEmail: "ali@" })).toBe("ownerEmail");
    expect(rejectedField({ ...valid, ownerEmail: "@example.com" })).toBe("ownerEmail");
    expect(rejectedField({ ...valid, ownerEmail: "ali example@com" })).toBe("ownerEmail");
    expect(rejectedField({ ...valid, ownerEmail: undefined })).toBe("ownerEmail");
  });

  test("rejects an owner password under 10 characters", () => {
    expect(rejectedField({ ...valid, ownerPassword: "short-one" })).toBe("ownerPassword");
    expect(rejectedField({ ...valid, ownerPassword: undefined })).toBe("ownerPassword");
    expect(rejectedField({ ...valid, ownerPassword: "exactly-10" })).toBe("(accepted)");
  });

  test.each([
    ["headsUpThreshold", 0],
    ["headsUpThreshold", 2.5],
    ["maxQueueSize", 0],
    ["maxQueueSize", "30"],
  ])("rejects %s of %s", (field, value) => {
    expect(rejectedField({ ...valid, [field]: value })).toBe(field);
  });

  test("treats a null optional setting as absent", () => {
    const result = parseCreateShopInput({ ...valid, maxQueueSize: null });

    expect(result).toEqual({ ok: true, value: valid });
  });
});

/** The field a rejected PATCH body blames, or "(accepted)" when it wasn't rejected. */
function rejectedUpdateField(body: unknown) {
  const result = parseUpdateShopInput(body);
  return result.ok ? "(accepted)" : result.field;
}

describe("parseUpdateShopInput", () => {
  test("accepts any subset of the settings, trimming the name", () => {
    expect(parseUpdateShopInput({ name: "  Kedai Ali  ", isActive: false })).toEqual({
      ok: true,
      value: { name: "Kedai Ali", isActive: false },
    });
    expect(
      parseUpdateShopInput({ headsUpThreshold: 2, maxQueueSize: 15 }),
    ).toEqual({
      ok: true,
      value: { headsUpThreshold: 2, maxQueueSize: 15 },
    });
  });

  test("refuses to change the slug, and says why", () => {
    const result = parseUpdateShopInput({ name: "Kedai Ali", slug: "kedai-ali-2" });

    expect(result).toEqual({
      ok: false,
      field: "slug",
      message: expect.stringMatching(/QR code/),
    });
  });

  test("refuses a field it does not know rather than ignoring it", () => {
    expect(rejectedUpdateField({ ownerEmail: "new@example.com" })).toBe("ownerEmail");
    expect(rejectedUpdateField({ name: "Kedai Ali", nmae: "typo" })).toBe("nmae");
  });

  test.each(["lat", "lng"])(
    "refuses %s as unknown, since joining needs no location (ADR 0007)",
    (field) => {
      expect(parseUpdateShopInput({ [field]: 1 })).toEqual({
        ok: false,
        field,
        message: "Unknown field.",
      });
    },
  );

  test("refuses a body with nothing to update", () => {
    expect(rejectedUpdateField({})).toBe("body");
    expect(rejectedUpdateField(null)).toBe("body");
    expect(rejectedUpdateField([{ name: "x" }])).toBe("body");
  });

  test("checks each field as creation does", () => {
    expect(rejectedUpdateField({ name: "   " })).toBe("name");
    expect(rejectedUpdateField({ headsUpThreshold: 2.5 })).toBe("headsUpThreshold");
    expect(rejectedUpdateField({ maxQueueSize: "30" })).toBe("maxQueueSize");
  });

  test("takes isActive as a boolean only", () => {
    expect(rejectedUpdateField({ isActive: "false" })).toBe("isActive");
    expect(rejectedUpdateField({ isActive: 0 })).toBe("isActive");
    expect(rejectedUpdateField({ isActive: true })).toBe("(accepted)");
  });

  test("treats null as a bad value, since no setting can be unset", () => {
    expect(rejectedUpdateField({ maxQueueSize: null })).toBe("maxQueueSize");
    expect(rejectedUpdateField({ name: null })).toBe("name");
  });
});

describe("parseOwnerPasswordInput", () => {
  test("accepts a password of at least 10 characters", () => {
    expect(parseOwnerPasswordInput({ password: "exactly-10" })).toEqual({
      ok: true,
      value: { password: "exactly-10" },
    });
  });

  test("rejects a short, missing or non-string password", () => {
    for (const password of ["short-one", undefined, 1234567890, null]) {
      expect(parseOwnerPasswordInput({ password })).toMatchObject({
        ok: false,
        field: "password",
      });
    }
  });

  test("rejects a body that is not an object", () => {
    expect(parseOwnerPasswordInput("correct-horse-battery")).toMatchObject({ field: "body" });
  });
});
