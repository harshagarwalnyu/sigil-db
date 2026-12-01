import { describe, expect, it } from "vitest";
import { parseProofInput, proofLink, readProofToken } from "../../client/src/proofLink";

describe("proof links", () => {
  it("puts the token in the fragment and decodes it once", () => {
    const token = "a+b/%2F&c#d";
    const url = new URL(proofLink(token), "https://sigil.example");
    expect(url.pathname).toBe("/verify");
    expect(url.search).toBe("");
    expect(readProofToken(url.hash)).toBe(token);
  });

  it("requires a token parameter in the fragment", () => {
    for (const hash of ["", "#main", "#other=value", "#t="]) {
      expect(readProofToken(hash)).toBe("");
    }
  });

  it("accepts pasted fragment links, legacy links, and bare tokens", () => {
    for (const input of [
      " https://sigil.example/verify#t=demo-token-1 ",
      "/verify#t=demo-token-1",
      "https://sigil.example/verify/demo-token-1/?example=1#main",
      "demo-token-1",
    ]) {
      expect(parseProofInput(input)).toBe("demo-token-1");
    }
  });

  it("does not use the verifier path as the token", () => {
    expect(parseProofInput("/verify#t=")).toBe("");
    expect(parseProofInput("https://sigil.example/verify/")).toBe("");
    expect(parseProofInput(" ")).toBe("");
  });
});
