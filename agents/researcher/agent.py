import os
import re

from ddgs import DDGS
from google.adk.agents import Agent
from google.adk.agents.callback_context import CallbackContext
from google.adk.models import LlmRequest
from google.adk.models.lite_llm import LiteLlm


# Local Gemma served by Ollama (see OLLAMA_API_BASE in run_local.sh)
MODEL = LiteLlm(model=f"ollama_chat/{os.environ.get('OLLAMA_MODEL', 'gemma3:4b')}")

MAX_RESULTS = 6

# Other agents' output arrives as "For context:" followed by "[agent] said: ..." parts
OTHER_AGENT_PART = re.compile(r"^\[(\w+)\] said: ", re.DOTALL)


def web_search(query: str) -> str:
    """Searches the web with DuckDuckGo and returns the top results as text."""
    try:
        results = DDGS().text(query, max_results=MAX_RESULTS)
    except Exception as e:
        print(f"[researcher] DuckDuckGo search failed: {e}")
        return ""
    return "\n\n".join(
        f"[{i}] {r.get('title', '')}\n{r.get('href', '')}\n{r.get('body', '')}"
        for i, r in enumerate(results, start=1)
    )


def search_before_model(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> None:
    """Runs a DuckDuckGo search on the incoming request and adds the results
    to the prompt. Gemma 3 can't call tools in Ollama, so the search runs here
    instead of being chosen by the model."""
    # Messages from the orchestrator include other agents' output as a
    # "For context:" part followed by "[judge] said: ..." parts. Search for the
    # user's original request (the first plain user text in this session).
    texts = [
        p.text
        for e in callback_context.session.events
        if e.author == "user" and e.content and e.content.parts
        for p in e.content.parts
        if p.text and p.text != "For context:" and not OTHER_AGENT_PART.match(p.text)
    ]
    # DuckDuckGo works best with short queries
    query = " ".join(texts[0].split())[:200] if texts else ""
    if not query:
        return None
    print(f"[researcher] Searching DuckDuckGo for: {query!r}")
    results = web_search(query)
    if results:
        llm_request.append_instructions(
            ["Web search results for this request:\n\n" + results]
        )
    return None


# --- Researcher Agent ---
researcher = Agent(
    name="researcher",
    model=MODEL,
    description="Gathers information on a topic using DuckDuckGo web search.",
    instruction="""
    You are an expert researcher. Your goal is to find comprehensive and accurate information on the user's topic.
    Use the web search results provided to you, and cite the source URLs you relied on.
    Summarize your findings clearly.
    If you receive feedback that your research is insufficient, use the feedback to refine your research.
    Provide your research directly as text.
    """,
    before_model_callback=search_before_model,
)

root_agent = researcher
