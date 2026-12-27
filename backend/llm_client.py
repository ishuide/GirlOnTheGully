from __future__ import annotations

import logging
import os

import httpx

from config import (
    get_ai_gateway_api_key,
    get_gemini_api_key,
    get_gemini_model,
    get_groq_api_key,
    get_groq_model,
    get_llm_model,
)

logger = logging.getLogger(__name__)


def has_llm_credentials() -> bool:
    return bool(get_groq_api_key() or get_gemini_api_key() or get_ai_gateway_api_key())


async def generate_llm_text(
    system_prompt: str,
    user_prompt: str,
    timeout: float = 4.0,
) -> str | None:
    """Generate text via Groq, Gemini, or Vercel AI Gateway if configured.

    Returns ``None`` immediately when no API key is present or on any provider error,
    so callers always fall back cleanly to deterministic logic.
    """
    groq_key = get_groq_api_key()
    if groq_key:
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={
                        "Authorization": f"Bearer {groq_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": get_groq_model(),
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                        "temperature": 0.2,
                        "max_tokens": 220,
                    },
                )
                resp.raise_for_status()
                data = resp.json()
                content = (
                    data.get("choices", [{}])[0]
                    .get("message", {})
                    .get("content", "")
                    .strip()
                )
                if content:
                    return content
        except Exception:
            logger.debug("Groq LLM call failed; trying fallback", exc_info=True)

    gemini_key = get_gemini_api_key()
    if gemini_key:
        try:
            model = get_gemini_model()
            url = (
                f"https://generativelanguage.googleapis.com/v1beta/models/"
                f"{model}:generateContent"
            )
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(
                    url,
                    params={"key": gemini_key},
                    json={
                        "systemInstruction": {"parts": [{"text": system_prompt}]},
                        "contents": [{"parts": [{"text": user_prompt}]}],
                        "generationConfig": {
                            "temperature": 0.2,
                            "maxOutputTokens": 220,
                        },
                    },
                )
                resp.raise_for_status()
                data = resp.json()
                parts = (
                    data.get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [])
                )
                content = "".join(
                    p.get("text", "") for p in parts if isinstance(p, dict)
                ).strip()
                if content:
                    return content
        except Exception:
            logger.debug("Gemini LLM call failed; trying fallback", exc_info=True)

    gateway_key = get_ai_gateway_api_key()
    if gateway_key:
        try:
            import ai

            os.environ["AI_GATEWAY_API_KEY"] = gateway_key
            model = ai.get_model(get_llm_model())
            messages = [
                ai.system_message(system_prompt),
                ai.user_message(user_prompt),
            ]
            chunks: list[str] = []
            async with ai.stream(model, messages) as stream:
                async for event in stream:
                    if isinstance(event, ai.events.TextDelta):
                        chunks.append(event.chunk)
            content = "".join(chunks).strip()
            if content:
                return content
        except Exception:
            logger.debug("AI Gateway LLM call failed; falling back", exc_info=True)

    return None
