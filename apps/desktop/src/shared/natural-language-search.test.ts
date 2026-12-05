import { describe, expect, it } from "vitest";
import {
  naturalLanguageFtsQuery,
  naturalLanguageSearchStem,
  naturalLanguageSearchTerms,
} from "./natural-language-search";

describe("natural-language search analysis", () => {
  it("removes PT-BR function words, accents, and simple inflections", () => {
    expect(naturalLanguageSearchTerms("Como eu recupero o contexto antigo das memórias?")).toEqual([
      "recuper",
      "context",
      "antig",
      "memor",
    ]);
  });

  it("removes EN function words and converges common morphology", () => {
    expect(naturalLanguageSearchTerms("How do I retrieve old context memories?")).toEqual([
      "retriev",
      "old",
      "context",
      "memor",
    ]);
  });

  it("converges PT-BR verb and noun forms used in natural queries", () => {
    expect(naturalLanguageSearchStem("recuperar")).toBe("recuper");
    expect(naturalLanguageSearchStem("recuperação")).toBe("recuper");
    expect(naturalLanguageSearchStem("recupero")).toBe("recuper");
    expect(naturalLanguageSearchStem("recuperamos")).toBe("recuper");
    expect(naturalLanguageSearchStem("configurado")).toBe("configur");
    expect(naturalLanguageSearchStem("configurar")).toBe("configur");
    expect(naturalLanguageSearchStem("decidimos")).toBe("decid");
  });

  it("builds a prefix OR query instead of requiring every natural-language token", () => {
    expect(naturalLanguageFtsQuery("como recuperar o contexto?")).toBe("recuper* OR context*");
  });

  it("does not build a query from stopwords alone", () => {
    expect(naturalLanguageFtsQuery("como eu e você?")).toBeUndefined();
    expect(naturalLanguageFtsQuery("how do you and I?")).toBeUndefined();
  });
});
