import { describe, expect, it } from "vitest";
import { answeredQuestions } from "../src/ui/chat/Transcript";

describe("ask_user result in the transcript", () => {
  it("reads each question and answer, marking skipped ones", () => {
    const text = "The user answered:\n\n1. Start the week on?\n   → Monday\n2. Anything else?\n   → (skipped)\n\nContinue with these answers in mind.";
    expect(answeredQuestions(text)).toEqual([
      { question: "Start the week on?", answer: "Monday" },
      { question: "Anything else?", answer: null },
    ]);
  });

  it("finds no answers in a skipped result", () => {
    expect(answeredQuestions("The user skipped these questions without answering.")).toEqual([]);
  });
});
