import { describe, expect, it } from "vitest";

import {
  cleanPersonName,
  cleanText,
  clientKey,
  demandRef,
  developmentKey,
  normalizeEmail,
  normalizePhone,
  personNameKey,
  unitRef,
} from "@/domain/normalize";

describe("keys", () => {
  it("ignore case, outer and repeated whitespace", () => {
    expect(clientKey("  Harbour   PROPERTY Management ")).toBe(clientKey("Harbour Property Management"));
    expect(personNameKey("  FERGAL   quinn")).toBe(personNameKey("Fergal Quinn"));
  });
  it("ignore accents", () => {
    expect(personNameKey("Seán Ó Súilleabháin")).toBe(personNameKey("Sean O Suilleabhain"));
    expect(personNameKey("Ciarán O'Brien")).toBe(personNameKey("ciaran obrien"));
  });
  it("treat Harbourview and Harbour View as one development", () => {
    expect(developmentKey("Harbourview")).toBe(developmentKey("Harbour View"));
    expect(developmentKey("Millbrook Court")).not.toBe(developmentKey("Harbour View"));
  });
  it("upper-case unit and demand refs", () => {
    expect(unitRef(" ha-a01 ")).toBe("HA-A01");
    expect(demandRef("d-1042")).toBe("D-1042");
    expect(unitRef("")).toBe("");
  });
});

describe("display cleaning", () => {
  it("collapses whitespace", () => expect(cleanText("  a   b ")).toBe("a b"));
  it("title-cases ALL CAPS and all lower names only", () => {
    expect(cleanPersonName("FERGAL QUINN")).toBe("Fergal Quinn");
    expect(cleanPersonName("fergal quinn")).toBe("Fergal Quinn");
    expect(cleanPersonName("CIARÁN O'BRIEN")).toBe("Ciarán O'Brien");
    expect(cleanPersonName("Orla McCarthy")).toBe("Orla McCarthy");
    expect(cleanPersonName("Seán Ó Súilleabháin")).toBe("Seán Ó Súilleabháin");
  });
});

describe("normalizeEmail", () => {
  it("lower-cases and strips spaces", () => {
    expect(normalizeEmail(" sorcha.macgiolla19@example.com ")).toEqual({
      value: "sorcha.macgiolla19@example.com",
      status: "ok",
      raw: " sorcha.macgiolla19@example.com ",
    });
    expect(normalizeEmail("Aoife.byrne1@example.com").value).toBe("aoife.byrne1@example.com");
  });
  it("marks empty and malformed addresses as unusable and keeps the raw value", () => {
    expect(normalizeEmail("")).toMatchObject({ value: null, status: "empty" });
    expect(normalizeEmail("padraig.murphy6@@example.com")).toMatchObject({
      value: null,
      status: "invalid",
      raw: "padraig.murphy6@@example.com",
    });
    for (const bad of ["no-at.example.com", "a@b", "a@.com"]) {
      expect(normalizeEmail(bad).status).toBe("invalid");
    }
  });
});

describe("normalizePhone", () => {
  it("accepts the shapes in the files and compares without spaces", () => {
    expect(normalizePhone("+353 87 453 1695")).toMatchObject({ value: "+353874531695", status: "ok" });
    expect(normalizePhone("0854924219").status).toBe("ok");
    expect(normalizePhone("+44 7700 900123").status).toBe("ok");
  });
  it("flags too-short numbers and empties", () => {
    expect(normalizePhone("0871234")).toMatchObject({ value: null, status: "invalid", raw: "0871234" });
    expect(normalizePhone("").status).toBe("empty");
  });
});
