"use client";

import { useEffect, useRef, useState } from "react";
import { askTheMatch } from "../lib/api";

const QUICK_PROMPTS = [
  "What is the current score?",
  "Who is the top scorer?",
  "Who is the best bowler?",
  "Over 1 summary",
  "Show the last 6 balls",
];

export default function AskAnalystPanel({ matchId }) {
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [error, setError] = useState("");
  const [qaHistory, setQaHistory] = useState([]);
  const recognitionRef = useRef(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const SpeechRec =
        window.SpeechRecognition || window.webkitSpeechRecognition;
      setVoiceSupported(Boolean(SpeechRec));
    }
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore cleanup errors.
        }
      }
    };
  }, []);

  async function submitQuestion(rawQuestion) {
    const trimmed = rawQuestion.trim();
    if (!trimmed || asking) return;
    setError("");
    setAsking(true);
    try {
      const data = await askTheMatch(matchId, trimmed);
      setQaHistory((prev) => [
        { q: trimmed, a: data.answer, ts: Date.now() },
        ...prev.slice(0, 7),
      ]);
      setQuestion("");
    } catch (err) {
      setError(err?.message || "Unable to reach Ask the Match analyst.");
    } finally {
      setAsking(false);
    }
  }

  function handleVoiceToggle() {
    if (typeof window === "undefined") return;
    const SpeechRec =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      setError("Voice input is not supported in this browser (try Chrome or Edge).");
      return;
    }

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    setError("");
    const recognition = new SpeechRec();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognitionRef.current = recognition;

    recognition.onstart = () => {
      setListening(true);
    };

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim() || "";
      if (transcript) {
        setQuestion(transcript);
        submitQuestion(transcript);
      }
    };

    recognition.onerror = (event) => {
      setListening(false);
      if (event.error !== "aborted") {
        setError(`Voice capture error: ${event.error}`);
      }
    };

    recognition.onend = () => {
      setListening(false);
    };

    try {
      recognition.start();
    } catch {
      setListening(false);
      setError("Could not start microphone capture.");
    }
  }

  return (
    <section className="card" aria-label="Ask the Match Grounded AI Analyst">
      <div className="card-header">
        <h2 className="card-title">Ask Umpire Uncle AI</h2>
        <span className="badge badge-live">Zero-Hallucination Grounded</span>
      </div>

      <div className="prompt-chips" role="group" aria-label="Suggested match questions">
        {QUICK_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            className="prompt-chip"
            disabled={asking}
            onClick={() => submitQuestion(prompt)}
          >
            {prompt}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitQuestion(question);
        }}
        className="input-row"
      >
        <label htmlFor="ask-match-input" style={{ position: "absolute", left: "-9999px" }}>
          Ask a question about this match
        </label>
        <input
          id="ask-match-input"
          type="text"
          maxLength={500}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={
            listening
              ? "Listening… speak your cricket question"
              : "Ask about score, top batter, bowler, overs…"
          }
          className="text-input"
          disabled={asking}
        />

        <button
          type="button"
          onClick={handleVoiceToggle}
          className={`btn mic-btn ${listening ? "listening" : ""}`}
          aria-pressed={listening}
          aria-label={listening ? "Stop voice input" : "Voice Ask the Match"}
          title={
            voiceSupported
              ? "Speak a question using Web Speech API"
              : "Voice recognition requires Chrome/Edge/Safari"
          }
        >
          🎤
        </button>

        <button
          type="submit"
          className="btn btn-amber"
          disabled={!question.trim() || asking}
        >
          {asking ? "…" : "Ask"}
        </button>
      </form>

      {error && (
        <div className="alert alert-crimson" role="alert" style={{ marginTop: "0.65rem" }}>
          <span>{error}</span>
        </div>
      )}

      {qaHistory.length > 0 && (
        <div
          style={{
            marginTop: "0.85rem",
            display: "flex",
            flexDirection: "column",
            gap: "0.55rem",
          }}
          aria-live="polite"
        >
          {qaHistory.map((item) => (
            <div
              key={item.ts}
              style={{
                padding: "0.68rem 0.8rem",
                background: "var(--bg-inset)",
                borderRadius: "var(--radius-md)",
                border: "1px solid var(--border-subtle)",
                fontSize: "0.86rem",
              }}
            >
              <div style={{ color: "var(--text-cream)", fontWeight: 700, marginBottom: "0.2rem" }}>
                Q: {item.q}
              </div>
              <div style={{ color: "var(--text-primary)" }}>{item.a}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
