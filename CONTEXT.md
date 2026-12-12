# Connectia RAG

Service that answers questions in Spanish, with citations, using only the institutional documentation the school publishes.

Each term keeps its original Spanish name in parentheses, because ADRs, code comments and older documents use it.

## Language

### Documentation

**Document** (Documento):
Logical unit of institutional information (e.g. «Matrícula Ciclos Formativos») that exists over time with different Versions.
_Avoid_: file

**Version** (Versión):
The concrete content of a Document at a given moment; it is what gets chunked and indexed.
_Avoid_: revision, copy

**Active Version** (Versión activa):
The only Version of a Document used to answer questions.
_Avoid_: published version, current version

**Candidate Version** (Versión candidata):
A Version already indexed that is not yet the Active Version, waiting to be activated automatically or after human review.
_Avoid_: draft, pending version

**Requires review** (Requiere revisión):
Property of a Source by which none of its Candidate Versions is activated without human approval.
_Avoid_: manual mode, mandatory approval

**Academic year** (Curso académico):
School year a Version refers to, always written as `YYYY-YYYY` with consecutive years (e.g. `2026-2027`); school staff set it on the Source, it is never inferred from the text.
_Avoid_: year, course, `26-27`, `26/27`

### Evaluation

**Reference set** (Conjunto de referencia):
Versioned collection of questions, each reviewed one by one by a person and carrying its expected outcome (found, with its Source and section, or not found); it decides whether a model or prompt change may reach production.
_Avoid_: test battery, dataset

**Trace** (Traza):
Record of how a question was answered: which model and which prompt version took part, the outcome and what each Phase cost; it never contains the text of the question or the answer.
_Avoid_: log, diagnostic (a diagnostic does keep the text and expires)

**Phase** (Fase):
Each step of answering a question that consumes resources and may use its own model: question embedding, retrieval, generation and, when citations do not validate, a generation retry.
_Avoid_: step, stage, run

**Cost per question** (Coste por pregunta):
What answering one question costs in euros: the server's hourly rate divided by the questions per hour it sustains at production concurrency.
_Avoid_: cost per query, price, GPU-seconds × rate (counts the same GPU several times under concurrency)

**GPU time per question** (Tiempo de GPU por pregunta):
Time each Phase occupies the GPU while answering a question with no others in parallel, excluding queue wait; it compares models and Phases, it does not compute euros.
_Avoid_: cost, latency (latency includes queue wait)

### Sources

**Source** (Fuente):
Public URL, registered, changed or removed through the Admin API, from which the RAG itself fetches the content of a Document (a Google Sites page or a Google Doc).
_Avoid_: origin, link, URL

**Audience** (Audiencia):
Lowest profile allowed to receive answers based on a Source: `guest` or `teacher`, in increasing order (`teacher` sees what `guest` sees). Whoever asks declares their Audience; if they don't, it is `guest`. It can never exceed the Maximum audience of their Consumer token.
_Avoid_: role, permission, visibility, "all users", "students", "teachers"

**Admin API** (API de administración):
Set of operations with which school staff manage Sources, trigger Checks, review chunks and approve Candidate Versions; consumers that only ask questions don't use it.
_Avoid_: panel, backoffice, admin

**Origin URL** (URL de origen):
Public URL a Version's content comes from; every found answer shows it for each citation.
_Avoid_: source (when talking about the URL), reference

**Related link** (Enlace relacionado):
Link that appears inside a chunk's text and points to another resource (form, Doc, PDF), whether or not it is a registered Source.
_Avoid_: reference, related URL

**Check** (Comprobación):
Periodic (hourly) or manual ("Update now") query of a Source to detect whether its content changed; only a change in the extracted text creates a new Version.
_Avoid_: sync, crawl, refresh

### Access

**Consumer** (Consumidor):
External system authorised to ask the RAG questions on behalf of its users (e.g. the Connectia backend); it authenticates people, the RAG does not.
_Avoid_: client, user, frontend

**Consumer token** (Token de consumidor):
Secret a Consumer identifies itself with when asking; each one carries a Maximum audience.
_Avoid_: API key, auth token, password

**Maximum audience** (Audiencia máxima):
Highest Audience a Consumer token allows to declare: a `guest` token only gets answers from `guest` Sources; a `teacher` token, from both.
_Avoid_: access level, scope, role
