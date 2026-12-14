# AI architecture

This review covers PR-091 through PR-102 in the local changes based on `068fcfc`. The web service owns authorization, spending policy and durable results. A separate LiveKit worker handles audio. Review [cost controls](../ai/AI_COST_MANAGEMENT.md) and [evaluation evidence](../ai/AI_EVALUATIONS.md) before enabling either service.

```mermaid
flowchart TD
    User[Signed-in candidate] --> Web[Next.js API]
    Web --> Access[Check active account and ownership]
    Access --> Hold[Reserve customer credits and hourly usage]
    Hold -->|Questions or grading| Text[Validate and bound text input]
    Hold -->|Voice attempt| Room[Room token scoped to candidate]
    Room --> Worker[LiveKit worker]
    Worker -->|Authenticated open with model and worker ID| Callback[Private web callback]
    Callback --> Gate[Postgres provider admission]
    Text --> Gate
    Gate -->|Text allowance| Provider[OpenAI or Gemini]
    Gate -->|Voice lease| Stream[Configured realtime session]
    Provider --> Validate[Validate JSON and evidence]
    Stream -->|Authenticated checkpoints and end| Save[Persist owned results and settle credit]
    Validate --> Save
    Provider --> Usage[Record provider attempt]
    Stream --> Usage
```

## Trust boundaries and outputs

- **Question generation** starts in `app/api/interviews/route.ts` or the assigned setup worker. `lib/interviews.ts` bounds the role, technologies, level, focus and requested count. `lib/ai.ts` sends these fields as JSON in user content, separate from fixed instructions. Text models have no tools. The service accepts 3–10 distinct, nonempty questions of at most 2,000 characters each, matching the request. It builds owner and interview IDs itself.
- **Practice** passes question strings as data in voice history. Spoken answers, prior messages and generated questions remain untrusted. Practice exposes no save tool. Setup exposes only a validated interview specification and shares a single save promise across tool calls. The worker asks for confirmation in its instructions. Spoken confirmation is model-mediated and has no independently verified consent event. A model cannot choose the account, grant credits, change permissions or alter the price. The web callback verifies its shared secret, worker, session mode and lease before saving.
- **Grading** follows an authenticated attempt lookup under row-level security or a verified worker callback. The service requires an ended practice attempt and a candidate answer. A lease serializes grading. Validation requires a contiguous quote containing a letter or number from a candidate turn, five bounded category scores and their rounded mean. The service labels the result as a practice estimate. A matching quote cannot establish that every comment is true.
- **Indirect content** includes stored questions replayed to the worker and transcript text returned for grading. The same boundaries apply on replay. No resume, uploaded document, browsing result or external retrieval corpus enters these prompts. Adding any such source requires a new privacy and injection review. Pattern checks cover specific unsafe examples and offer no general guarantee.

## Streaming and interruption

`agent/src/main.ts` requests a provider allowance before establishing the realtime session. Explicit provider names require the matching key. With no selection the worker prefers OpenAI when its key exists, otherwise Gemini. The requested model must equal the web policy's voice model. There is no mid-call provider switch.

On reconnect the worker retains the question list and the most recent whole turns that fit. It keeps the full transcript for persistence. It sends captions and progress separately from checkpoints. One checkpoint runs at a time, with a newer snapshot queued when turns arrive. On disconnection or shutdown it closes the session, waits for the pending checkpoint, sends the final snapshot and requests grading for practice with candidate responses. A rejected lease stops the worker. Checkpoint and end each allow two retries with jitter for connectivity or server failures. Open, setup and grade have no automatic callback retries.

Limits are 30 minutes from attempt creation, 2,048 turns, 32,000 characters per turn and 3,900,000 serialized transcript bytes in the worker. The smaller text grading limit can still reject a long voice session. A process crash can leave only the latest durable checkpoint and an uncertain cost. Verify partial speech, interruptions, reconnect, stale-worker denial and final usage in an approved isolated room before release. Deploy the web callback and worker as a compatible pair. Older workers lack the required model and provider fields on open.

## Retrieval and reuse

**PR-100 and PR-101.** The current flow needs the requested specification, ordered questions and one owned attempt. Exact identifiers already retrieve them. There is no curated corpus, resume matching workflow or measured ranking problem to justify embedding private conversations or adding a pgvector index. Revisit with a permissioned synthetic corpus and labeled queries. Compare exact or lexical search with pgvector on recall at five, latency, cost, cross-owner denial and deletion. Establish model/version metadata, chunking, re-indexing and deletion rules before adoption.

**PR-102.** Reuse is restricted to durable results of the same operation. `lib/practice.ts` checks an existing setup save by attempt and worker, and reads completed feedback by attempt when a grading lease cannot be claimed. The entry point establishes ownership first. Replays incur no second hold or provider call. A new interview or retake gets fresh generation. Deleting the underlying result removes that reuse path. No shared answer cache stores sensitive text.

If a reusable public question bank is approved, key it by owner or explicitly public scope, provider, model, prompt and safety revisions, canonical input hash, generation parameters, locale and knowledge revision. Require expiry, deletion and tests for version changes before enabling it. Existing saved reports are historical results and remain stable when a model changes.
