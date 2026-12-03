# Narsil Idea

A Claude Code mod that turns a session into a proactive project facilitator. Start a project and Claude proposes ideas, asks one question at a time and keeps the project record on a live dashboard in your browser: brief, ideas, plan, next steps, attached files and a concept image.

It pairs well with [Narsil](https://github.com/davshn/narsil-pet): dictate your ideas with Narsil's voice and Narsil Idea keeps them organized.

## Installation

At the prompt of a terminal session:

```
/plugin install narsil-idea --marketplace davshn/narsil-idea
```

Answer `y` to add the marketplace, then pick a scope (the user scope loads it in every session).

From a shell:

```
claude plugin install narsil-idea --marketplace davshn/narsil-idea
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `davshn/narsil-idea`, then Add plugin.

## Usage

Ask in plain words, typed or dictated:

- "abre el modo idea para un proyecto llamado Estantería"
- "retoma el proyecto"
- "genera la imagen conceptual y descárgala"
- "cierra el modo idea"

Or use the command:

| Command | What it does |
| --- | --- |
| `/idea <project name>` | Starts a project in this folder and turns facilitator mode on. |
| `/idea` | Resumes the project saved in this folder. |
| `/idea imagen` | Asks Claude to generate the concept image in Gemini with Claude in Chrome and download it. |
| `/idea cerrar` | Turns facilitator mode off once the project has a plan and next steps; until then, Claude is asked to finish them. The record stays. |
| `/idea cerrar forzar` | Turns facilitator mode off even without a plan or next steps. |
| `/idea cerrar sin enviar` | Closes without sending anything to Anduril, for a test project; combines with `forzar`. A later close sends it. |

Claude works in stages: the brief, then ideas (proposed, chosen or discarded), then a plan built from the chosen ideas, then next steps. The project is not finished until the plan and next steps are saved.

While the mode is on, Claude records everything through the mod's tools: `save_brief`, `save_plan`, `add_idea`, `set_idea_status`, `set_next_steps`, `attach_file`, `save_concept_image` and `get_project`. Only `project_mode` is listed when the mode is off.

## Anduril

When the mode closes, the project goes to Anduril's to-do list ("Pendientes") as tasks of a project with the same name, most actionable first: the next steps, the plan steps in order, then every open or chosen idea, each with a description that says which it is. Discarded ideas are left out, and nothing is sent twice: a step whose text changes counts as a new task. Without Anduril connected the mode still closes, and the tasks are sent the next time it closes. To close without sending, say so or use `/idea cerrar sin enviar`.

## The dashboard

`/idea` starts a small local server (`dashboard/server.mjs`, on 127.0.0.1 only) and opens the project in your default browser: the concept image at the center, the brief, files, ideas, plan and next steps around it. The page redraws itself as Claude saves changes, and the server stops when the mode closes. The same folder gets the same address, so a page left open reconnects after a reload; run `/idea` to open it again.

## Where the record lives

`docs/project/project.json` is the source; `docs/project/PROJECT.md` is the same record for people and other sessions to read; `docs/project/concept.<ext>` is the concept image.

## Requirements

- The concept image needs Claude in Chrome and a signed-in Gemini web session.
- [Node.js](https://nodejs.org) on the PATH: it runs the dashboard and copies the concept image.
- Sending the project as tasks needs Anduril's MCP server (`mcp__anduril__save_task`); it is optional.

## Development

```
claude plugin validate .
claude plugin test .
node --test dashboard/server.test.mjs
```

## License

[GPL v3](LICENSE).
