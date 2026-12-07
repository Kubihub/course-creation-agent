# Course Creation Agent

A distributed multi-agent system built with Google's [Agent Development Kit (ADK)](https://google.github.io/adk-docs/) and the [Agent-to-Agent (A2A)](https://a2a-protocol.org/) protocol. Give it a topic, and a team of microservice agents researches it, judges the research, and writes a complete course. You can download the course as a PDF book.

This repository is based on **Lab 1 of Google's Production-Ready AI Roadshow** and was adapted to run **fully locally** with **Gemma 3 (4B) on [Ollama](https://ollama.com)**. It needs no Google Cloud project or billing. See [`docs/OLLAMA_GEMMA_CHANGES.md`](docs/OLLAMA_GEMMA_CHANGES.md) for every change.

| | Original lab | This repository (local) |
|---|---|---|
| Model | Gemini on Vertex AI | Gemma 3 4B on Ollama (via LiteLLM) |
| Search tool | ADK `google_search` | DuckDuckGo (`ddgs`) |
| Auth between services | Google identity tokens | Skipped for `localhost` |
| Tracing | Cloud Trace | Enabled only on Cloud Run |

## Architecture

This project uses a distributed microservices architecture where each agent runs in its own container and communicates via A2A:

*   **Orchestrator Service (`orchestrator`):** The main entry point. It manages the workflow using `LoopAgent` and `SequentialAgent`, and connects to other agents using `RemoteA2aAgent`.
*   **Researcher Service (`researcher`):** A standalone agent that gathers information using web search (DuckDuckGo locally).
*   **Judge Service (`judge`):** A standalone agent that evaluates research quality.
*   **Content Builder Service (`content_builder`):** A standalone agent that compiles the final course.
*   **Agent App (`app`):** A web application that queries the Orchestrator agent, displays progress and results.

## Project Structure

```
course-creation-agent/
├── agents/
    ├── orchestrator/        # Main Orchestrator agent, ADK API Service
    ├── researcher/          # Researcher agent, A2A microservice
    ├── judge/               # Judge agent, A2A microservice
    └── content_builder/     # Content Builder agent, A2A microservice
├── app/                     # Web App service application
    └── frontend/            # Frontend application
├── shared/                  # Files used by all agents
└── ...
```

### Shared files

There are some files in `shared` directory that are shared across all agents and the web app.
Upstream links them into each service as [symlinks](https://en.wikipedia.org/wiki/Symbolic_link). Git on Windows does not create symlinks by default, so this repository keeps **real copies** in each service folder. If you edit a file in `shared/`, copy it to the services too.

* `a2a_utils.py` - contains code for rewriting agent URLs in A2A AgentCard when deployed in Cloud Run.
* `adk_app.py` - ADK API Service implementation with additional A2A functionality.
* `authenticated_httpx.py` - [httpx](https://www.python-httpx.org/) client extension for [service-to-service requests](https://docs.cloud.google.com/run/docs/authenticating/service-to-service).

## Requirements

* **[uv](https://docs.astral.sh/uv/)**: Python package manager
* **[Ollama](https://ollama.com)** with the Gemma model: `ollama pull gemma3:4b` (about 3.3 GB)
* *(Only for Cloud Run deployment)* **Google Cloud SDK**

## Quick Start (local)

1. **Install dependencies.** Each service has its own `pyproject.toml`:
   ```bash
   for d in agents/researcher agents/judge agents/content_builder agents/orchestrator app; do
     (cd "$d" && uv sync)
   done
   ```

2. **Make sure Ollama is running** at `http://localhost:11434`.

3. **Start all services.**

   macOS / Linux:
   ```bash
   ./run_local.sh
   ```
   Windows (PowerShell):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .un_local.ps1
   ```

4. **Open http://localhost:8000** and enter a course topic.

| Service | Port |
|---|---|
| Web App | 8000 |
| Researcher | 8001 |
| Judge | 8002 |
| Content Builder | 8003 |
| Orchestrator | 8004 |

Logs go to `logs/`. A small local model is slow: one course can take several minutes.

## Deployment

To deploy to Google Cloud Run, you need to deploy each service individually and then configure the Orchestrator with the URLs of the other services.

1.  **Deploy Researcher, Judge, Content Builder, and Orchestrator:**
    Deploy each of these folders as a separate Cloud Run service. Note down their URLs (e.g., `https://researcher-xyz.a.run.app`).

2.  **Deploy Agent App:**
    Deploy the `app/` folder to Cloud Run.
    Set the following environment variables on the Agent App service:
    *   `RESEARCHER_AGENT_CARD_URL`: `https://<researcher-url>/a2a/agent/.well-known/agent.json`
    *   `JUDGE_AGENT_CARD_URL`: `https://<judge-url>/a2a/agent/.well-known/agent.json`
    *   `CONTENT_BUILDER_AGENT_CARD_URL`: `https://<content-builder-url>/a2a/agent/.well-known/agent.json`
    *   `AGENT_URL`: `https://<orchestrator-url>`

3.  **Access:**
    Open the App's URL in your browser.

## License

Licensed under the [Apache License 2.0](LICENSE). The original lab code is © Google LLC.
