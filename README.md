# Council of Kangs

Ask a question. A council of AI personas answers it, argues about it and votes. Then the chair gives a ruling.

![The Council of Kangs in the middle of a debate, with lines showing who is answering whom](docs/chamber.png)

- **Bring your own model:** works with any OpenAI-compatible endpoint, such as Ollama, LM Studio, llama.cpp or a hosted API.
- **Two councils included:** Kangs for strategy, Ricks for tearing technical plans apart.
- **Add your own council:** each one is a single JSON file. No code needed.
- **Advice only:** the model gets no tools, so it can talk but not act.

| The ruling | The Ricks arrive |
|---|---|
| ![The verdict card with the decision, confidence, best dissent and what would change it](docs/verdict.png) | ![Council members flying out of a green portal](docs/portal.png) |

## Try it without a model

You need Docker with Compose. The replies in this demo are canned, whatever you ask.

```
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build
```

Open http://localhost:8000. To stop it, run the same command with `down` in place of `up -d --build`.

## Use it with your model

1. `cp .env.example .env`, then set `LLM_BASE_URL` and `LLM_MODEL`.
2. `docker compose up -d --build`
3. Open http://localhost:8000.

After a change to `.env`, run `docker compose up -d` again. If port 8000 is taken, set `PORT` in `.env`.

**Model on the same machine?** Use `host.docker.internal` in the URL, not `localhost`. The server must also listen on
more than `127.0.0.1`. For Ollama, set `OLLAMA_HOST=0.0.0.0` and keep the port closed to your network.

**Slow or overloaded model?** Set `MAX_PARALLEL=1`. A question takes 11 model calls with the Kangs and 16 with the Ricks.

## How a session works

1. **Answers:** every member replies without seeing the others.
2. **Rebuttals:** members read each other, respond and vote. The Kangs do this under code names, so votes follow the
   argument and not the name.
3. **Ruling:** the chair reads everything and decides. The votes inform the chair but do not bind it.

You can close the tab, because sessions run on the server. They are saved in `data/council.db`.

The page shows the debate as a **chamber**, where you select a seat to read that member, or as **cards** side by side.

## Command line

```
docker compose run --rm council list
docker compose run --rm council ask --council kangs "Should I switch jobs?"
docker compose run --rm council history
docker compose run --rm council show 1
```

Ctrl-C stops a session and keeps the replies that were finished.

## Add a council

Copy a file in `councils/`, for example to `councils/pirates.json`, and edit it. Reload the page to see it.

| Setting | Values |
|---|---|
| `members` | 2 to 8, each with `name`, `goal`, `blind_spot`, `voice` and an optional `question` they must answer |
| `chair` | same fields, but with an optional `instructions` in place of `question` |
| `emblem`, `color` | optional, for a member or the chair: an emblem name from `app/static/emblems.js` and a `#rrggbb` color |
| `house_rules` | optional text that every member and the chair gets |
| `rounds.rebuttals` | 0 to 3; votes are cast in the last one |
| `rounds.anonymous` | `true` hides names from the members, not from you or the chair |
| `rounds.vote` | `strongest`, `agree_disagree` or `none` |
| `rounds.self_vote`, `rounds.max_words` | default `false` and `200` |
| `theme` | optional `accent` and `base` colors as `#rrggbb`, `font`: `sans`, `serif` or `mono`, and `scene`: `branches`, `portal` or `none` |
| `verdict` | list of `key`, `ask` and an optional `"type": "percent"` |

## Security

- The page has no login, so it only answers on `127.0.0.1`. Do not expose it to a network as it is.
- The container runs without root, sees only `councils/` (read-only) and `data/`, and has a read-only file system.
- Your questions go to the endpoint you configure, and nowhere else.

## Tests

```
docker build --target test -t council-test .
docker run --rm council-test
```

## Fan project

This is an unofficial fan project. It is not affiliated with or endorsed by Marvel, Disney, Adult Swim or the makers of
*Rick and Morty*. Character names belong to their owners. The emblems and demo texts are original.
