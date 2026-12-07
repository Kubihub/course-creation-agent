import os
import re

from google.adk.agents import Agent
from google.adk.agents.callback_context import CallbackContext
from google.adk.models import LlmRequest
from google.adk.models.lite_llm import LiteLlm
from google.genai import types


# Local Gemma served by Ollama (see OLLAMA_API_BASE in run_local.sh)
MODEL = LiteLlm(model=f"ollama_chat/{os.environ.get('OLLAMA_MODEL', 'gemma3:4b')}")

# Other agents' output arrives as "For context:" followed by "[agent] said: ..." parts
OTHER_AGENT_PART = re.compile(r"^\[(\w+)\] said: ", re.DOTALL)


def keep_request_and_research(
    callback_context: CallbackContext, llm_request: LlmRequest
) -> None:
    """Sends the model only the user's request and the latest research.

    The orchestrator forwards the whole conversation, ending with the Judge's
    feedback. A small model then answers that feedback instead of writing the
    course, so we rebuild the prompt from the two parts that matter."""
    request, research = None, None
    for content in llm_request.contents:
        for part in content.parts or []:
            if not part.text or part.text == "For context:":
                continue
            match = OTHER_AGENT_PART.match(part.text)
            if match is None:
                if request is None:
                    request = part.text
            elif match.group(1) == "researcher":
                research = part.text[match.end():]
    if request is None or research is None:
        return None
    llm_request.contents = [
        types.Content(
            role="user",
            parts=[
                types.Part(
                    text=f"User's request:\n{request}\n\n"
                    f"Approved research_findings:\n{research}"
                )
            ],
        )
    ]
    return None


# --- Content Builder Agent ---
content_builder = Agent(
    name="content_builder",
    model=MODEL,
    description="Transforms research findings into a structured course.",
    instruction="""
    You are an expert course creator.
    Take the approved 'research_findings' and transform them into a well-structured, engaging course module.

    **Formatting Rules:**
    1. Start with a main title using a single `#` (H1).
    2. Use `##` (H2) for main section headings. These will be used for the Table of Contents.
    3. Use bullet points and clear paragraphs.
    4. Maintain a professional but engaging tone.

    Ensure the content directly addresses the user's original request.
    Output only the course itself.
    """,
    before_model_callback=keep_request_and_research,
)

root_agent = content_builder
