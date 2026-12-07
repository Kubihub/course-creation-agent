 # Running the Course Creation Agent with Ollama + Gemma (no Google Cloud credit)

This guide explains every change made to the **Production-Ready AI Roadshow, Lab 1** starter
so the whole multi-agent system runs **locally on a laptop**, using **Gemma 3 (4B) in Ollama**
instead of **Gemini on Vertex AI**, and **DuckDuckGo** instead of **Google Search**.

The architecture of the lab is unchanged: four ADK agents that talk to each other over A2A,
plus a web app. Only the "engine" underneath is swapped.

---

## 1. Why these changes were needed

The original lab needs a Google Cloud project with **billing enabled** (from the event credit):

| Original lab piece | Needs billing? | Local replacement |
|---|---|---|
| `init.sh` + `billing-enablement.py` (create project, link billing) | Yes | **Skipped** — not needed |
| Gemini model via Vertex AI (`gemini-3-flash-preview`) | Yes | **Gemma 3 4B** in Ollama, via LiteLLM |
| ADK `google_search` tool (Gemini-only) | Yes (and Gemini-only) | **DuckDuckGo** search (`ddgs` package) |
| Cloud Trace exporter in the web app | Needs a project | Only enabled when running on Cloud Run |
| Identity tokens between services (`gcloud`) | Needs a Google login | Skipped for `localhost` URLs |
| `deploy.sh` (Cloud Run) | Yes | Not used — everything runs locally |

---

## 2. Prerequisites

1. **Ollama** installed and running: <https://ollama.com>
2. Pull the model (≈3.3 GB):
   ```
   ollama pull gemma3:4b
   ```
3. **uv** (Python package manager): <https://docs.astral.sh/uv/>
4. Install each service's dependencies (each folder has its own `pyproject.toml`):
   ```
   cd agents/researcher      && uv sync && cd ../..
   cd agents/judge           && uv sync && cd ../..
   cd agents/content_builder && uv sync && cd ../..
   cd agents/orchestrator    && uv sync && cd ../..
   cd app                    && uv sync && cd ..
   ```

---

## 3. The changes, one by one

### Change 1 — Fix the "shared" files on Windows

**Files:** `agents/*/a2a_utils.py`, `agents/*/adk_app.py`, `app/authenticated_httpx.py`

The repo shares some files (in `shared/`) with every service using **symlinks**. Git on
Windows doesn't create symlinks by default, so each "link" arrived as a tiny text file
containing only a path, e.g.:

```
../../shared/adk_app.py
```

Python can't run that, so no service would start. Fix: copy the real files over the stubs.

```bash
for d in agents/content_builder agents/judge agents/orchestrator agents/researcher; do
  cp shared/a2a_utils.py shared/adk_app.py $d/
done
cp shared/authenticated_httpx.py app/
```

> **Teaching point:** these are now *copies*. If you edit something in `shared/`, copy it
> again. (On macOS/Linux/Cloud Shell, or with `git config core.symlinks true` plus Windows
> Developer Mode, the symlinks work and this step isn't needed.)

---

### Change 2 — Use Gemma in Ollama through LiteLLM

**Files:** `agents/researcher/agent.py`, `agents/judge/agent.py`, `agents/content_builder/agent.py`

ADK talks to Gemini natively. For any other model provider, ADK has a `LiteLlm` wrapper
([LiteLLM](https://docs.litellm.ai/) supports 100+ providers, including Ollama).

**Before:**
```python
MODEL = "gemini-3-flash-preview"
```

**After:**
```python
import os
from google.adk.models.lite_llm import LiteLlm

# Local Gemma served by Ollama (see OLLAMA_API_BASE in run_local.sh)
MODEL = LiteLlm(model=f"ollama_chat/{os.environ.get('OLLAMA_MODEL', 'gemma3:4b')}")
```

The agents still use `model=MODEL`, so nothing else about the agent definitions changes.

> **Teaching points:**
> - Use the **`ollama_chat/`** prefix, not `ollama/`. ADK's docs recommend it; the plain
>   `ollama/` prefix uses the older completion API and can cause tool-call loops.
> - The model name comes from the `OLLAMA_MODEL` environment variable, so students can try
>   `gemma3:12b` (better quality, needs more RAM) without editing code.
> - LiteLLM finds Ollama via the `OLLAMA_API_BASE` environment variable
>   (`http://localhost:11434`).

---

### Change 3 — DuckDuckGo search instead of Google Search

**File:** `agents/researcher/agent.py` (dependency `ddgs` added to `agents/researcher/pyproject.toml`)

Two problems with the original Researcher:

1. ADK's built-in `google_search` tool **only works with Gemini models**.
2. **Gemma 3 can't call tools in Ollama.** We checked: `ollama show gemma3:4b` lists only
   `completion` and `vision` capabilities, and a request with tools returns:
   ```
   {"error":"registry.ollama.ai/library/gemma3:4b does not support tools"}
   ```

So instead of letting the model *decide* to call a search tool, the **code runs the search
before every model call** and adds the results to the prompt. This uses an ADK
**`before_model_callback`** — a hook that runs just before the request goes to the model and
can modify it.

```python
from ddgs import DDGS

def web_search(query: str) -> str:
    """Searches the web with DuckDuckGo and returns the top results as text."""
    results = DDGS().text(query, max_results=MAX_RESULTS)
    return "\n\n".join(
        f"[{i}] {r.get('title', '')}\n{r.get('href', '')}\n{r.get('body', '')}"
        for i, r in enumerate(results, start=1)
    )

def search_before_model(callback_context, llm_request):
    # Find the user's original request in this session. Skip the "For context:"
    # and "[judge] said: ..." parts: other agents' output forwarded by the orchestrator.
    texts = [
        p.text
        for e in callback_context.session.events
        if e.author == "user" and e.content and e.content.parts
        for p in e.content.parts
        if p.text and p.text != "For context:" and not OTHER_AGENT_PART.match(p.text)
    ]
    query = " ".join(texts[0].split())[:200] if texts else ""
    results = web_search(query)
    if results:
        llm_request.append_instructions(
            ["Web search results for this request:\n\n" + results]
        )

researcher = Agent(
    name="researcher",
    model=MODEL,
    instruction="... Use the web search results provided to you, and cite the source URLs ...",
    before_model_callback=search_before_model,
)
```

> **Teaching points:**
> - **Tool calling vs. "retrieval in code"**: with Gemini, the *model* chooses when and what
>   to search. Here, *our code* always searches. That's simpler and works with any model,
>   but the model can't refine its own queries.
> - **Why we search the original request, not the incoming message:** in the research loop,
>   the orchestrator forwards the Judge's feedback to the Researcher as
>   `For context: [judge] said: {"status": "fail", ...}`. In our first test the code searched
>   DuckDuckGo for that JSON. The fix reads the *first* user message from the Researcher's
>   session history instead.
> - **Exercise idea:** use a model that *does* support tools (check `ollama show <model>` for
>   `tools`, e.g. `qwen3`) and pass `tools=[web_search]` to the Agent instead of the
>   callback. ADK turns a plain Python function with a docstring into a tool automatically.

---

### Change 4 — Judge: structured JSON output with a small model

**File:** `agents/judge/agent.py`

The Judge keeps the lab's `output_schema=JudgeFeedback` (a Pydantic model with
`status: "pass" | "fail"` and `feedback`). LiteLLM passes the schema to Ollama, which supports
**structured outputs**, so Gemma's answer is forced into that JSON shape.

One line was added to the instructions, because small models sometimes wrap JSON in extra text:

```
Respond with only the JSON object.
```

---

### Change 4b — Content Builder: send the model only the request and the research

**File:** `agents/content_builder/agent.py`

**The problem we saw in testing:** the Orchestrator forwards the *whole conversation* to the
Content Builder, which ends with the Judge's feedback. Gemini copes with that, but Gemma 4B
answered the **last message** instead of writing the course:

> "You're absolutely right to call me out on that. My response was a purely mechanical
> regurgitation…"

**How other agents' messages arrive.** ADK presents another agent's output to an agent as a
user message with these parts:

```
For context:
[researcher] said: <research text>
```

**The fix** is another `before_model_callback`. It rebuilds the prompt so it contains only the
user's original request and the **latest** `[researcher] said:` part:

```python
OTHER_AGENT_PART = re.compile(r"^\[(\w+)\] said: ", re.DOTALL)

def keep_request_and_research(callback_context, llm_request):
    request, research = None, None
    for content in llm_request.contents:
        for part in content.parts or []:
            if not part.text or part.text == "For context:":
                continue
            match = OTHER_AGENT_PART.match(part.text)
            if match is None:
                if request is None:
                    request = part.text          # first plain text = user's request
            elif match.group(1) == "researcher":
                research = part.text[match.end():]   # keep the latest research
    if request is None or research is None:
        return None                              # unexpected shape: leave prompt as-is
    llm_request.contents = [types.Content(role="user", parts=[types.Part(
        text=f"User's request:\n{request}\n\nApproved research_findings:\n{research}")])]
```

The instructions also got one extra line: `Output only the course itself.`

> **Teaching points:**
> - **Context engineering:** what you *leave out* of a prompt matters as much as what you put
>   in. Small models are easily distracted by irrelevant history.
> - A `before_model_callback` can **rewrite** `llm_request.contents`, not just add to it.
> - The Researcher uses the same `OTHER_AGENT_PART` pattern to skip the Judge's messages when
>   choosing its search query.

---

### Change 5 — Orchestrator: fill in the lab TODOs

**File:** `agents/orchestrator/agent.py`

These are the lab's intended solution (matching Google's `prai-roadshow-lab-1-complete`),
with only the Researcher's description changed to mention DuckDuckGo:

- Three `RemoteA2aAgent`s (`researcher`, `judge`, `content_builder`) pointing at the agent
  card URLs from environment variables (defaulting to `http://localhost:800x/...`).
- An `EscalationChecker` (`BaseAgent`) that reads `judge_feedback` from session state and
  **escalates** (breaks the loop) when `status == "pass"`.
- `research_loop = LoopAgent([researcher, judge, escalation_checker], max_iterations=3)`
- `root_agent = SequentialAgent([research_loop, content_builder])`

**One fix on top of Google's solution:** when the Judge's reply doesn't parse as JSON, the
original checker looks for the exact text `'"status": "pass"'` (with a space). Gemma writes
`{"status":"pass", ...}` with **no space**, and in testing its replies often didn't parse
(e.g. raw line breaks inside the feedback string). So a "pass" could be missed and the loop
would always run all 3 rounds. The check now uses a regular expression that allows any spacing:

```python
# Small models may return JSON that doesn't parse, and with or without
# spaces, e.g. {"status":"pass", ...}, so match the text loosely.
elif isinstance(feedback, str) and re.search(r'"status"\s*:\s*"pass"', feedback):
```

> **Teaching point:** code that's fine with a large model can break with a small one. Parse
> model output defensively.

No model is used by the Orchestrator itself, so it doesn't need LiteLLM.

---

### Change 6 — Skip Google identity tokens for localhost

**Files:** `shared/authenticated_httpx.py`, `agents/orchestrator/authenticated_httpx.py`, `app/authenticated_httpx.py`

On Cloud Run, services require a Google identity token. The helper fetches one from the
metadata server or by running `gcloud`. Locally:
- nobody checks the token, and
- on Windows, Python's `subprocess` can't launch `gcloud` (it's a `.cmd` file), which raises
  an error the helper doesn't catch.

Added at the top of `create_authenticated_client`:

```python
# Local services (run_local.sh) don't check identity tokens,
# so skip fetching them when calling localhost.
if urlparse(remote_service_url).hostname in ("localhost", "127.0.0.1"):
    return httpx.AsyncClient(follow_redirects=True, timeout=timeout)
```

Deployed (non-localhost) URLs behave exactly as before.

---

### Change 7 — Cloud Trace only on Cloud Run

**File:** `app/main.py`

The web app always exported traces to Google Cloud Trace, which needs a project. It's now
only enabled on Cloud Run, which sets the `K_SERVICE` environment variable:

```python
if os.getenv("K_SERVICE"):
    provider = TracerProvider()
    ...
    trace.set_tracer_provider(provider)
```

---

### Change 8 — Start scripts

**`run_local.sh`** (macOS / Linux / Cloud Shell) — the Google Cloud variables were replaced:

```bash
# Before
export GOOGLE_CLOUD_PROJECT=$(gcloud config get-value project)
export GOOGLE_CLOUD_LOCATION="global"
export GOOGLE_GENAI_USE_VERTEXAI="True"
export GOOGLE_API_KEY="<your-key-here>"

# After
export GOOGLE_GENAI_USE_VERTEXAI="False"
export OLLAMA_API_BASE="http://localhost:11434"
export OLLAMA_MODEL="gemma3:4b"
```

**`run_local.ps1`** (new, Windows) — the bash script uses `lsof` and `&`, which Windows
doesn't have. The PowerShell version does the same job:
- frees ports 8000–8004,
- sets the same environment variables (plus `PYTHONUNBUFFERED=1` so `print()` output, such
  as the Escalation Checker's decisions, shows up in the logs immediately),
- starts the 3 worker agents, waits for them, then the Orchestrator, then the web app,
- writes each service's output to `logs\<service>.log` and `logs\<service>.out.log`,
- stops everything on **Ctrl+C**.

Run it with:
```
powershell -ExecutionPolicy Bypass -File .\run_local.ps1
```
Then open **http://localhost:8000**.

---

### Change 9 — Dependencies

| File | Added |
|---|---|
| `pyproject.toml` (root) | `litellm`, `ddgs` |
| `agents/researcher/pyproject.toml` | `litellm`, `ddgs` |
| `agents/judge/pyproject.toml` | `litellm` |
| `agents/content_builder/pyproject.toml` | `litellm` |

`logs/` was also added to `.gitignore`.

---

### Change 10 — Download the course as a PDF book

**Files:** `app/frontend/book.js` (new), `app/frontend/course.html`, `app/frontend/style.css`,
`app/frontend/app.js`, `app/main.py`

After a course is built, the course page has a **Download as PDF** button. The PDF is made
**in the browser**: no server code or extra Python packages.

```
Markdown ──marked──▶ HTML ──html-to-pdfmake──▶ pdfmake document ──pdfmake──▶ PDF
```

The book has:
- a **cover page** with the course title (the course's `#` heading) and the date,
- a **Contents page** with page numbers (every `##` section is a chapter),
- each **chapter on a new page**, the title at the top of each page, and page numbers,
- an **About this book** page saying it was written by AI agents and facts should be checked.

What `book.js` cleans up, because of how the small model writes:
- Text before the `#` title (“Okay, here’s a course…”) is dropped.
- The model’s own `## Table of Contents` section is dropped — the book makes a real one.
- Emoji are removed: pdfmake’s built-in font (Roboto) has none and would print empty boxes.
- A heading in the last 10% of a page moves to the next page, so it stays with its text.

**`app/main.py`:** the result sent to the page used to be the text of *every* event (all
research rounds, the Judge’s JSON and the course). It is now **only the Content Builder’s
output**, falling back to everything if the Content Builder returned no text. This makes both
the course page and the PDF show just the course.

> **Teaching points:**
> - Generating files in the browser keeps the server simple: the page already has the course.
> - Model output needs cleaning before it goes in front of readers (preamble, duplicate
>   contents, characters the font can’t show).

---

## 4. Summary of files changed

| File | Change |
|---|---|
| `agents/researcher/agent.py` | Gemma via LiteLLM; DuckDuckGo search in a `before_model_callback` |
| `agents/judge/agent.py` | Gemma via LiteLLM; `JudgeFeedback` schema + Judge agent; "JSON only" instruction |
| `agents/content_builder/agent.py` | Gemma via LiteLLM; Content Builder agent; prompt cleanup in a `before_model_callback` |
| `agents/orchestrator/agent.py` | Remote agents, `EscalationChecker` (tolerant "pass" check), `LoopAgent`, `SequentialAgent` |
| `shared/authenticated_httpx.py`, `agents/orchestrator/authenticated_httpx.py`, `app/authenticated_httpx.py` | No identity tokens for localhost |
| `agents/*/a2a_utils.py`, `agents/*/adk_app.py`, `app/authenticated_httpx.py` | Symlink stubs replaced with real copies |
| `app/main.py` | Cloud Trace only on Cloud Run; result is only the Content Builder’s course |
| `app/frontend/book.js` | **New** — builds the PDF book in the browser |
| `app/frontend/course.html`, `app/frontend/style.css`, `app/frontend/app.js` | **Download as PDF** button; topic saved as a fallback title |
| `run_local.sh` | Ollama env vars instead of Google Cloud ones |
| `run_local.ps1` | **New** — Windows start script |
| `pyproject.toml`, `agents/{researcher,judge,content_builder}/pyproject.toml` | `litellm` / `ddgs` dependencies |
| `.gitignore` | `logs/` |

**Not used:** `init.sh`, `billing-enablement.py`, `deploy.sh` (these are for Google Cloud).

---

## 5. Results from testing

Tested on Windows 11 with Ollama and `gemma3:4b`, prompt:
*"Create a short course on how solar panels work"*.

We ran the full pipeline three times, fixing problems in between:

| Run | What happened | Fix |
|---|---|---|
| 1 | Pipeline worked end to end, but round 2 searched DuckDuckGo for the Judge's JSON | Search the original request (Change 3) |
| 2 | Judge said "fail" 3 times; the Content Builder then *replied to the Judge* instead of writing a course | Content Builder prompt cleanup (Change 4b), tolerant "pass" check (Change 5) |
| 3 | Research → Judge **fail** → Research → Judge **pass** → loop stopped → Content Builder wrote a proper course (`# Advanced Understanding of Solar Panels: From Fundamentals to System Design`, with `##` sections) | — |

- In every run after the fix, each research round searched DuckDuckGo for
  `'Create a short course on how solar panels work'`.
- The Judge is strict and not fully consistent. Expect it to say "fail" at least once.
- **Speed:** each model step takes minutes on a laptop, not seconds: between about 1.5 and
  7 minutes per step in our tests. A full run took **roughly 10–25 minutes** (run 3: 2 research rounds + course, 23½ minutes).
  For a live demo, set `max_iterations=1` in `agents/orchestrator/agent.py` (one research
  round, then the course), or start a run before you begin explaining the code.

---

## 6. Limitations and discussion points

- **Quality:** a 4B model is far smaller than Gemini. Expect simpler courses, and a Judge that
  is less reliable (it may pass weak research or fail good research). Try `gemma3:12b` if
  the machine has enough RAM: set `OLLAMA_MODEL` in the start script.
- **Speed:** everything runs on your own CPU/GPU, one step at a time.
- **Search:** DuckDuckGo can rate-limit heavy use. If a search fails, the Researcher carries on
  without results (it prints `DuckDuckGo search failed` in `logs\researcher.out.log`).
- **No deployment:** `deploy.sh` still targets Cloud Run and would need billing. Ollama would
  also not be reachable from Cloud Run as configured here.
- **Final output:** the original lab's result joined the text of *every* event (research, judge
  JSON and the course). Change 10 now shows only the course.
- **PDF download needs internet:** the course page loads marked, pdfmake and html-to-pdfmake
  from CDNs, as the original page already did for marked.

### Suggested exercises

1. Swap in `gemma3:12b` or another model by changing only `OLLAMA_MODEL`.
2. Use a tool-capable model (e.g. `qwen3`) and turn `web_search` into a real tool
   (`tools=[web_search]`) instead of a callback. Compare the results.
3. Make the second search round smarter: build the query from the Judge's feedback.
4. Change `max_iterations` in the research loop and watch the Escalation Checker's messages in
   `logs\orchestrator.out.log`.
